import os


MODEL_NAME = "DeepFilterNet3"
MODEL_SAMPLE_RATE = 48_000
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_AUDIO_DURATION_SECONDS = 180
MIN_SAMPLE_RATE = 8_000
MAX_SAMPLE_RATE = 192_000
ALLOWED_AUDIO_SUFFIXES = {".wav", ".mp3", ".flac", ".ogg"}

FRONTEND_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "AURAVOX_FRONTEND_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]
