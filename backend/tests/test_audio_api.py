from __future__ import annotations

import asyncio
from io import BytesIO
import wave

import numpy as np
import soundfile as sf
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.datastructures import UploadFile

from app import main
from app.audio_processor import EnhancementResult
from app.config import MAX_AUDIO_DURATION_SECONDS, MAX_UPLOAD_BYTES
from app.model_loader import ModelUnavailableError


def wav_bytes(samples: np.ndarray | None = None) -> bytes:
    if samples is None:
        samples = np.zeros(4800, dtype=np.float32)
    output = BytesIO()
    sf.write(output, samples, 48_000, format="WAV", subtype="PCM_16")
    return output.getvalue()


def test_audio_status_reports_backend_and_model():
    with TestClient(main.app) as client:
        response = client.get("/api/audio/status")
    assert response.status_code == 200
    assert response.json()["backend"] == "online"
    assert response.json()["model"]["name"] == "DeepFilterNet3"


def test_upload_returns_parsed_audio_metadata():
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/upload",
            files={"file": ("sample.wav", wav_bytes(), "audio/wav")},
        )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "accepted"
    assert data["duration_seconds"] == 0.1
    assert data["sample_rate"] == 48_000
    assert data["format"] == "WAV"


def test_rejects_unsupported_extension():
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/upload",
            files={"file": ("sample.exe", b"no audio", "application/octet-stream")},
        )
    assert response.status_code == 415


def test_rejects_malformed_audio_without_internal_error():
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/upload",
            files={"file": ("sample.wav", b"not a wave", "audio/wav")},
        )
    assert response.status_code == 415
    assert response.json()["detail"].startswith("The audio format")


def test_rejects_audio_over_duration_limit():
    output = BytesIO()
    with wave.open(output, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(8_000)
        file.writeframes(b"\0\0" * (8_000 * (MAX_AUDIO_DURATION_SECONDS + 1)))
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/upload",
            files={"file": ("long.wav", output.getvalue(), "audio/wav")},
        )
    assert response.status_code == 413
    assert "duration" in response.json()["detail"]


def test_rejects_declared_file_over_size_limit():
    upload = UploadFile(file=BytesIO(), filename="large.wav", size=MAX_UPLOAD_BYTES + 1)
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(main._read_limited(upload))
    assert exc_info.value.status_code == 413


def test_enhancement_returns_audio_and_measured_headers(monkeypatch):
    samples = np.zeros(4800, dtype=np.float32)
    expected_audio = wav_bytes(samples)
    monkeypatch.setattr(
        main,
        "enhance_audio",
        lambda _payload, _reference: EnhancementResult(
            wav_bytes=expected_audio,
            duration_seconds=0.1,
            processing_ms=45.2,
            model_load_ms=0.0,
            inference_ms=41.0,
            real_time_factor=0.41,
            metrics={
                "input_snr_db": None,
                "output_snr_db": None,
                "snr_improvement_db": None,
                "stoi": None,
                "pesq": None,
            },
        ),
    )
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/enhance",
            files={"file": ("sample.wav", expected_audio, "audio/wav")},
        )
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.headers["x-model-name"] == "DeepFilterNet3"
    assert response.headers["x-processing-ms"] == "45.20"
    assert response.headers["x-input-snr-db"] == "not-available"
    assert response.content == expected_audio


def test_missing_model_returns_service_unavailable(monkeypatch):
    def unavailable(_payload, _reference):
        raise ModelUnavailableError("private internal model error")

    monkeypatch.setattr(main, "enhance_audio", unavailable)
    with TestClient(main.app) as client:
        response = client.post(
            "/api/audio/enhance",
            files={"file": ("sample.wav", wav_bytes(), "audio/wav")},
        )
    assert response.status_code == 503
    assert "private internal model error" not in response.text


def test_snr_improvement_requires_and_uses_reference():
    from app.metrics import evaluate

    time = np.arange(48_000, dtype=np.float32) / 48_000
    clean = np.sin(2 * np.pi * 440 * time).astype(np.float32)
    noise = (0.1 * np.sin(2 * np.pi * 1200 * time)).astype(np.float32)
    result = evaluate(clean, clean + noise, clean + noise * 0.5, 48_000)
    assert result["input_snr_db"] is not None
    assert result["output_snr_db"] is not None
    assert result["snr_improvement_db"] > 5.9
    assert evaluate(None, clean, clean, 48_000)["input_snr_db"] is None
