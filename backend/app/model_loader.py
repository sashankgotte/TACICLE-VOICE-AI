from __future__ import annotations

import importlib.util
import logging
import threading
from typing import Any

from app.config import MODEL_NAME

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_loaded: tuple[Any, Any, Any] | None = None
_load_failed = False


class ModelUnavailableError(RuntimeError):
    """Raised when the pretrained speech enhancement runtime cannot be loaded."""


def load_model() -> tuple[Any, Any, Any]:
    global _loaded, _load_failed
    if _loaded is not None:
        return _loaded

    with _lock:
        if _loaded is not None:
            return _loaded
        try:
            from df.enhance import enhance, init_df

            model, df_state, _ = init_df(
                model_base_dir=MODEL_NAME,
                post_filter=True,
                log_level="ERROR",
                log_file=None,
            )
            _loaded = (model, df_state, enhance)
            _load_failed = False
            logger.info("Loaded pretrained %s speech enhancement model", MODEL_NAME)
            return _loaded
        except Exception as exc:
            _load_failed = True
            logger.exception("Could not load pretrained %s model", MODEL_NAME)
            raise ModelUnavailableError(
                "The pretrained DeepFilterNet model could not be loaded. "
                "Check the backend logs and model download access."
            ) from exc


def get_model_status() -> dict[str, object]:
    dependencies_installed = (
        importlib.util.find_spec("torch") is not None
        and importlib.util.find_spec("df") is not None
        and importlib.util.find_spec("libdf") is not None
    )
    if _loaded is not None:
        return {
            "name": MODEL_NAME,
            "available": True,
            "loaded": True,
            "status": "ready",
        }
    if not dependencies_installed:
        return {
            "name": MODEL_NAME,
            "available": False,
            "loaded": False,
            "status": "dependencies_missing",
        }
    return {
        "name": MODEL_NAME,
        "available": not _load_failed,
        "loaded": False,
        "status": "load_failed" if _load_failed else "not_loaded",
    }
