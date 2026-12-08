"""Long-audio chunking. Windows overlap; each chunk keeps only the words whose start falls in
its own "core" range (overlap midpoint to overlap midpoint), so chunks never duplicate words
and each one can be saved and shown the moment it finishes."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Window:
    index: int
    start: float      # audio range fed to the model
    end: float
    keep_from: float  # words with keep_from <= start < keep_to belong to this chunk
    keep_to: float


def windows(duration: float, chunk_s: float, overlap_s: float) -> list[Window]:
    if duration <= 0:
        return []
    step = chunk_s - overlap_s
    spans = []
    t = 0.0
    while True:
        end = min(t + chunk_s, duration)
        spans.append((t, end))
        if end >= duration:
            break
        t += step
    out = []
    for i, (s, e) in enumerate(spans):
        keep_from = 0.0 if i == 0 else (s + spans[i - 1][1]) / 2
        keep_to = float("inf") if i == len(spans) - 1 else (spans[i + 1][0] + e) / 2
        out.append(Window(i, s, e, keep_from, keep_to))
    return out
