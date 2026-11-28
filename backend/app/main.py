from __future__ import annotations

import logging
from pathlib import PurePath
from typing import Annotated

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request

from app.audio_processor import InvalidAudioError, enhance_audio, inspect_audio
from app.config import (
    ALLOWED_AUDIO_SUFFIXES,
    FRONTEND_ORIGINS,
    MAX_AUDIO_DURATION_SECONDS,
    MAX_UPLOAD_BYTES,
    MODEL_NAME,
)
from app.model_loader import ModelUnavailableError, get_model_status

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("auravox.api")

app = FastAPI(title="TACICLE Voice AI Audio API", version="2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=FRONTEND_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

@app.middleware("http")
async def enforce_request_size_limit(request: Request, call_next):
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            request_size = int(content_length)
        except ValueError:
            return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
        if request_size > (2 * MAX_UPLOAD_BYTES + 1024 * 1024):
            return JSONResponse(status_code=413, content={"detail": "Request exceeds the upload size limit."})
    return await call_next(request)


def _validate_suffix(upload: UploadFile) -> str:
    filename = upload.filename or ""
    suffix = PurePath(filename.replace("\\", "/")).suffix.lower()
    if suffix not in ALLOWED_AUDIO_SUFFIXES:
        raise HTTPException(
            status_code=415,
            detail="Unsupported audio format. Upload WAV, MP3, FLAC, OGG, or M4A audio.",
        )
    return suffix


async def _read_limited(upload: UploadFile) -> bytes:
    if upload.size is not None and upload.size > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Audio file exceeds the 25 MB size limit.")
    chunks: list[bytes] = []
    total = 0
    while chunk := await upload.read(1024 * 1024):
        total += len(chunk)
        if total > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Audio file exceeds the 25 MB size limit.")
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(status_code=400, detail="The uploaded audio file is empty.")
    return b"".join(chunks)


async def _read_audio_upload(upload: UploadFile) -> bytes:
    try:
        _validate_suffix(upload)
        return await _read_limited(upload)
    finally:
        await upload.close()


@app.get("/api/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "model": get_model_status(),
    }


@app.get("/api/audio/status")
async def audio_status() -> dict[str, object]:
    return {
        "backend": "online",
        "model": get_model_status(),
        "limits": {
            "max_upload_bytes": MAX_UPLOAD_BYTES,
            "max_audio_seconds": MAX_AUDIO_DURATION_SECONDS,
            "formats": sorted(ALLOWED_AUDIO_SUFFIXES),
        },
    }


@app.post("/api/audio/upload")
async def upload_audio(file: Annotated[UploadFile, File()]) -> dict[str, object]:
    payload = await _read_audio_upload(file)
    try:
        info = await run_in_threadpool(inspect_audio, payload)
    except InvalidAudioError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    return {
        "status": "accepted",
        "filename": PurePath((file.filename or "").replace("\\", "/")).name,
        "size_bytes": len(payload),
        "duration_seconds": info.duration_seconds,
        "sample_rate": info.sample_rate,
        "channels": info.channels,
        "format": info.format,
        "subtype": info.subtype,
    }


@app.post("/api/audio/enhance")
@app.post("/api/enhance", include_in_schema=False)
async def enhance_audio_endpoint(
    file: Annotated[UploadFile, File()],
    clean_reference: Annotated[UploadFile | None, File()] = None,
) -> Response:
    payload = await _read_audio_upload(file)
    reference_payload = None
    if clean_reference is not None:
        reference_payload = await _read_audio_upload(clean_reference)

    try:
        result = await run_in_threadpool(enhance_audio, payload, reference_payload)
    except InvalidAudioError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail="Pretrained speech enhancement model unavailable. Check backend logs.",
        ) from exc
    except Exception as exc:
        logger.exception("Audio enhancement request failed")
        raise HTTPException(
            status_code=500,
            detail="Audio enhancement failed. Check backend logs for details.",
        ) from exc

    headers = {
        "Content-Disposition": 'attachment; filename="tacicle-enhanced.wav"',
        "X-Processing-Ms": f"{result.processing_ms:.2f}",
        "X-Model-Load-Ms": f"{result.model_load_ms:.2f}",
        "X-Inference-Ms": f"{result.inference_ms:.2f}",
        "X-Audio-Duration-S": f"{result.duration_seconds:.4f}",
        "X-Real-Time-Factor": f"{result.real_time_factor:.6f}",
        "X-Model-Name": MODEL_NAME,
    }
    for metric, header in (
        ("input_snr_db", "X-Input-SNR-dB"),
        ("output_snr_db", "X-Output-SNR-dB"),
        ("snr_improvement_db", "X-SNR-Improvement-dB"),
        ("stoi", "X-STOI"),
        ("pesq", "X-PESQ"),
    ):
        value = result.metrics[metric]
        headers[header] = "not-available" if value is None else f"{value:.5f}"
    return Response(
        content=result.wav_bytes,
        media_type="audio/wav",
        headers=headers,
    )


@app.exception_handler(HTTPException)
async def http_error_handler(request, exc: HTTPException) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
