"""Waveform peaks from the 16 kHz wav, so the renderer never decodes long audio."""
from pathlib import Path

import numpy as np

from app import config
from app.models import Peaks
from app.services.media import load_wav


def compute(wav: Path, per_second: int | None = None) -> Peaks:
    per_second = per_second or config.PEAKS_PER_SECOND
    x = load_wav(wav)
    win = config.SAMPLE_RATE // per_second
    n = len(x) // win
    if n == 0:
        return Peaks(per_second=per_second, data=[])
    frames = x[: n * win].reshape(n, win)
    pairs = np.empty(n * 2, dtype=np.float32)
    pairs[0::2], pairs[1::2] = frames.min(axis=1), frames.max(axis=1)
    peak = float(np.abs(pairs).max()) or 1.0
    return Peaks(per_second=per_second, data=np.round(pairs / peak, 3).tolist())
