from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
from math import gcd
from pathlib import Path
import time
from typing import Any

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly

from app.config import (
    MAX_AUDIO_DURATION_SECONDS,
    MAX_SAMPLE_RATE,
    MIN_SAMPLE_RATE,
    MODEL_SAMPLE_RATE,
)
from app.metrics import evaluate
from app.model_loader import load_model


class InvalidAudioError(ValueError):
    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass
class AudioInfo:
    duration_seconds: float
    sample_rate: int
    channels: int
    format: str
    subtype: str


@dataclass
class EnhancementResult:
    wav_bytes: bytes
    duration_seconds: float
    processing_ms: float
    model_load_ms: float
    inference_ms: float
    real_time_factor: float
    metrics: dict[str, Any]


def _decode(payload: bytes) -> tuple[np.ndarray, int, AudioInfo]:
    if not payload:
        raise InvalidAudioError("The uploaded audio file is empty.", 400)

    try:
        info = sf.info(BytesIO(payload))
        if info.frames <= 0 or info.samplerate <= 0:
            raise InvalidAudioError("The audio file contains no samples.")
        duration = info.frames / info.samplerate
        if duration > MAX_AUDIO_DURATION_SECONDS:
            raise InvalidAudioError(
                f"Audio duration exceeds the {MAX_AUDIO_DURATION_SECONDS}-second limit.",
                413,
            )
        if not MIN_SAMPLE_RATE <= info.samplerate <= MAX_SAMPLE_RATE:
            raise InvalidAudioError("Audio sample rate must be between 8 kHz and 192 kHz.")
        if info.channels < 1 or info.channels > 8:
            raise InvalidAudioError("Audio must contain between 1 and 8 channels.")

        audio, sample_rate = sf.read(
            BytesIO(payload),
            dtype="float32",
            always_2d=True,
        )
    except InvalidAudioError:
        raise
    except (RuntimeError, sf.SoundFileRuntimeError, ValueError) as exc:
        raise InvalidAudioError(
            "The audio format is unsupported or the file is invalid. Use a valid WAV or MP3 file.",
            415,
        ) from exc

    if not np.isfinite(audio).all():
        raise InvalidAudioError("Audio contains invalid numeric samples.")
    metadata = AudioInfo(
        duration_seconds=duration,
        sample_rate=int(sample_rate),
        channels=int(audio.shape[1]),
        format=info.format,
        subtype=info.subtype,
    )
    return audio, int(sample_rate), metadata


def inspect_audio(payload: bytes) -> AudioInfo:
    _, _, info = _decode(payload)
    return info


def _resample(audio: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return audio
    divisor = gcd(source_rate, target_rate)
    return resample_poly(
        audio,
        target_rate // divisor,
        source_rate // divisor,
    ).astype(np.float32, copy=False)


def enhance_audio(payload: bytes, reference_payload: bytes | None = None) -> EnhancementResult:
    started = time.perf_counter()
    audio, sample_rate, info = _decode(payload)
    mono = audio.mean(axis=1, dtype=np.float32)
    model_input = _resample(mono, sample_rate, MODEL_SAMPLE_RATE)

    clean_reference: np.ndarray | None = None
    if reference_payload is not None:
        reference, reference_rate, reference_info = _decode(reference_payload)
        if abs(reference_info.duration_seconds - info.duration_seconds) > 0.1:
            raise InvalidAudioError(
                "Clean reference audio must be within 100 ms of the noisy recording."
            )
        clean_reference = reference.mean(axis=1, dtype=np.float32)
        clean_reference = _resample(
            clean_reference,
            reference_rate,
            MODEL_SAMPLE_RATE,
        )
        sample_count = min(len(model_input), len(clean_reference))
        model_input = model_input[:sample_count]
        clean_reference = clean_reference[:sample_count]

    model_load_started = time.perf_counter()
    model, df_state, enhance = load_model()
    model_load_ms = (time.perf_counter() - model_load_started) * 1000

    tensor = torch.from_numpy(np.ascontiguousarray(model_input)).unsqueeze(0)
    inference_started = time.perf_counter()
    with torch.inference_mode():
        result = enhance(model, df_state, tensor)
    inference_ms = (time.perf_counter() - inference_started) * 1000

    if isinstance(result, tuple):
        result = result[0]
    enhanced = result.detach().to(device="cpu", dtype=torch.float32).numpy()
    enhanced = np.squeeze(enhanced)
    if enhanced.ndim != 1 or enhanced.size == 0 or not np.isfinite(enhanced).all():
        raise RuntimeError("The speech enhancement model returned invalid audio.")

    metrics = evaluate(clean_reference, model_input, enhanced, MODEL_SAMPLE_RATE)
    output = BytesIO()
    sf.write(output, enhanced, MODEL_SAMPLE_RATE, format="WAV", subtype="PCM_16")
    processing_ms = (time.perf_counter() - started) * 1000
    duration_seconds = len(enhanced) / MODEL_SAMPLE_RATE
    inference_seconds = inference_ms / 1000
    return EnhancementResult(
        wav_bytes=output.getvalue(),
        duration_seconds=duration_seconds,
        processing_ms=processing_ms,
        model_load_ms=model_load_ms,
        inference_ms=inference_ms,
        real_time_factor=inference_seconds / duration_seconds,
        metrics=metrics,
    )
