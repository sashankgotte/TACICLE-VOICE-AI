from __future__ import annotations

import logging
from typing import Any

import numpy as np
from scipy.signal import resample_poly

logger = logging.getLogger(__name__)


def _snr_db(clean: np.ndarray, estimate: np.ndarray) -> float | None:
    sample_count = min(len(clean), len(estimate))
    if sample_count == 0:
        return None
    reference = clean[:sample_count].astype(np.float64, copy=False)
    error = estimate[:sample_count].astype(np.float64, copy=False) - reference
    signal_power = float(np.mean(reference * reference))
    error_power = float(np.mean(error * error))
    if signal_power <= 0 or error_power <= 0:
        return None
    return float(10.0 * np.log10(signal_power / error_power))


def _resample(audio: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return audio
    from math import gcd

    divisor = gcd(source_rate, target_rate)
    return resample_poly(audio, target_rate // divisor, source_rate // divisor)


def evaluate(
    clean: np.ndarray | None,
    noisy: np.ndarray,
    enhanced: np.ndarray,
    sample_rate: int,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "input_snr_db": None,
        "output_snr_db": None,
        "snr_improvement_db": None,
        "stoi": None,
        "pesq": None,
    }
    if clean is None:
        return result

    input_snr = _snr_db(clean, noisy)
    output_snr = _snr_db(clean, enhanced)
    result["input_snr_db"] = input_snr
    result["output_snr_db"] = output_snr
    if input_snr is not None and output_snr is not None:
        result["snr_improvement_db"] = output_snr - input_snr

    clean_16k = _resample(clean, sample_rate, 16_000)
    noisy_16k = _resample(noisy, sample_rate, 16_000)
    enhanced_16k = _resample(enhanced, sample_rate, 16_000)

    try:
        from pystoi import stoi

        result["stoi"] = float(stoi(clean_16k, enhanced_16k, 16_000, extended=False))
    except ImportError:
        logger.info("STOI unavailable; install the optional evaluation dependencies")
    except Exception:
        logger.exception("STOI evaluation failed")

    try:
        from pesq import pesq

        result["pesq"] = float(pesq(16_000, clean_16k, enhanced_16k, "wb"))
    except ImportError:
        logger.info("PESQ unavailable; install the optional evaluation dependencies")
    except Exception:
        logger.exception("PESQ evaluation failed")

    return result
