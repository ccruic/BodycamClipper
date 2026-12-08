"""Run ASR and diarization concurrently, each in its own long-lived worker.

Default: separate processes (as in the benchmark): MLX and PyTorch stay isolated, and each
process keeps its model loaded between jobs. TE_WORKERS=thread runs them in threads instead
(used by tests and the fake engines).

Progress messages go through a queue as tuples:
  ("asr", chunks_done, chunks_total)   ("diar", fraction)
"""
import multiprocessing as mp
import os
import queue as queue_mod
from concurrent.futures import Executor, ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

from app import config
from app.services import chunking, store

_models: dict[str, object] = {}  # per worker process (or shared in thread mode)


def _model(kind: str, engine: str):
    key = f"{kind}:{engine}"
    if key not in _models:
        if kind == "asr":
            from app.services.transcriber import create_transcriber
            _models[key] = create_transcriber(engine)
        else:
            from app.services.diarizer import create_diarizer
            _models[key] = create_diarizer(engine)
    return _models[key]


def chunk_file(media_id: str, index: int) -> Path:
    return store.chunks_dir(media_id) / f"{index:05d}.json"


def asr_task(media_id: str, wav: str, engine: str, language: str, q) -> str | None:
    """Transcribe chunk by chunk. Each finished chunk is saved at once (partial results and
    resume: chunks already on disk are skipped)."""
    from app.services.media import load_wav, write_wav

    import wave

    samples, model, sr = None, None, config.SAMPLE_RATE
    with wave.open(wav, "rb") as w:
        duration = w.getnframes() / w.getframerate()
    wins = chunking.windows(duration, config.CHUNK_S, config.CHUNK_OVERLAP_S)
    q.put(("asr", sum(chunk_file(media_id, w.index).exists() for w in wins), len(wins)))
    tmp = store.chunks_dir(media_id) / "current.wav"
    for win in wins:
        out = chunk_file(media_id, win.index)
        if out.exists():
            continue
        if samples is None:
            samples = load_wav(Path(wav))
        if model is None:
            model = _model("asr", engine)
        write_wav(tmp, samples[int(win.start * sr): int(win.end * sr)])
        words = model.transcribe_file(tmp, language)
        kept = []
        for w in words:
            w = dict(w, start=round(w["start"] + win.start, 3), end=round(w["end"] + win.start, 3))
            if win.keep_from <= w["start"] < win.keep_to:
                w["sent"] = win.index * 100_000 + w["sent"]  # globally unique sentence ids
                kept.append(w)
        store.write_json(out, {"window": [win.start, win.end], "words": kept})
        q.put(("asr", win.index + 1, len(wins)))
    tmp.unlink(missing_ok=True)
    return model.name if model else None  # None: every chunk was already on disk


def diar_task(wav: str, engine: str, num, lo, hi, q, fast: bool = False) -> dict:
    model = _model("diar", engine)
    last = [-1.0]

    def progress(f: float) -> None:
        if f - last[0] >= 0.01 or f >= 1.0:
            last[0] = f
            q.put(("diar", round(f, 3)))

    result = model.diarize(Path(wav), num, lo, hi, progress, fast=fast)
    result["engine"] = model.name + (" (faster)" if fast else "")
    return result


def load_chunk_words(media_id: str, first: int = 0) -> tuple[list[dict], int]:
    """Words from saved chunks, in order, stopping at the first missing chunk."""
    words, i = [], first
    while chunk_file(media_id, i).exists():
        words += store.read_json(chunk_file(media_id, i))["words"]
        i += 1
    return words, i


class Workers:
    def __init__(self, mode: str | None = None) -> None:
        self.mode = mode or os.getenv("TE_WORKERS", "process")
        if self.mode == "thread":
            self.asr: Executor = ThreadPoolExecutor(1, thread_name_prefix="asr")
            self.diar: Executor = ThreadPoolExecutor(1, thread_name_prefix="diar")
            self._manager = None
        else:
            ctx = mp.get_context("spawn")
            self.asr = ProcessPoolExecutor(1, mp_context=ctx)
            self.diar = ProcessPoolExecutor(1, mp_context=ctx)
            self._manager = ctx.Manager()

    def queue(self):
        return queue_mod.Queue() if self._manager is None else self._manager.Queue()

    def kill(self) -> None:
        """Stop now, even mid-task (used to cancel the running job). Thread workers can't be
        killed; their task finishes in the background and its output is simply ignored."""
        for ex in (self.asr, self.diar):
            for p in list(getattr(ex, "_processes", {}) .values()):
                p.terminate()
            ex.shutdown(wait=False, cancel_futures=True)
        if self._manager:
            self._manager.shutdown()

    def shutdown(self) -> None:
        self.asr.shutdown(cancel_futures=True)
        self.diar.shutdown(cancel_futures=True)
        if self._manager:
            self._manager.shutdown()
