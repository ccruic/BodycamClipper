"""Speech-to-text engines. Each transcribes one audio file (a chunk) into words with times
relative to that file. Chunking, saving and progress live in services/workers.py.

Default: NVIDIA Parakeet TDT 0.6B v3 (English + Spanish + 23 more EU languages, native word
timestamps). MLX on Apple Silicon when parakeet-mlx is installed (development); ONNX Runtime otherwise
(the Windows and Mac installers).
"""
import logging
import platform
import sys
from pathlib import Path
from typing import Protocol

from app import config

log = logging.getLogger("engine.asr")

# A word: {"text", "start", "end", "confidence" (float | None), "sent" (sentence index in file)}
WordDict = dict


class Transcriber(Protocol):
    name: str

    def transcribe_file(self, wav: Path, language: str) -> list[WordDict]: ...


def tokens_to_words(tokens: list[tuple[str, float, float, float | None]], sent: int) -> list[WordDict]:
    """Join sub-word tokens into words. A token starting with whitespace (or '▁') starts a word."""
    words: list[dict] = []
    for text, start, end, conf in tokens:
        text = text.replace("▁", " ")
        piece = text.strip()
        if not piece:
            continue
        if text[0].isspace() or not words:
            words.append({"text": piece, "start": start, "end": end, "_c": [conf]})
        else:
            w = words[-1]
            w["text"] += piece
            w["end"] = end
            w["_c"].append(conf)
    for w in words:
        confs = [c for c in w.pop("_c") if c is not None]
        w["confidence"] = round(min(confs), 3) if confs else None
        w["start"], w["end"], w["sent"] = round(w["start"], 3), round(w["end"], 3), sent
    return words


class ParakeetMLXTranscriber:
    """macOS / Apple Silicon (parakeet-mlx)."""

    name = "parakeet-tdt-0.6b-v3/mlx"

    def __init__(self) -> None:
        from parakeet_mlx import from_pretrained
        self.model = from_pretrained(config.PARAKEET_MLX_MODEL)

    def transcribe_file(self, wav: Path, language: str) -> list[WordDict]:
        # Our chunks are already short, so disable parakeet-mlx's own chunking.
        try:
            result = self.model.transcribe(str(wav), chunk_duration=None)
        except TypeError:
            result = self.model.transcribe(str(wav))
        words: list[WordDict] = []
        for k, s in enumerate(result.sentences):
            words += tokens_to_words(
                [(t.text, float(t.start), float(t.end), getattr(t, "confidence", None))
                 for t in s.tokens], k)
        return words


class ParakeetONNXTranscriber:
    """Windows (and Intel Macs): Parakeet through ONNX Runtime (onnx-asr), int8.

    Uses the graphics card when ONNX Runtime has one to offer: DirectML on Windows (any card:
    integrated, NVIDIA, AMD, Intel), CUDA where installed. A short test run decides; if the card
    fails it falls back to the processor, which works on every PC. TE_ASR_DEVICE=cpu forces it."""

    name = "parakeet-tdt-0.6b-v3/onnx"
    GPU_PROVIDERS = ("DmlExecutionProvider", "CUDAExecutionProvider", "CoreMLExecutionProvider")

    def __init__(self) -> None:
        import numpy as np
        import onnx_asr
        import onnxruntime as rt

        local = config.MODELS_DIR / "parakeet-tdt-0.6b-v3-onnx"
        path = str(local) if local.exists() else None          # bundled in the installer
        gpus = [p for p in rt.get_available_providers() if p in self.GPU_PROVIDERS]
        if sys.platform == "darwin":
            gpus = []   # CoreML is slower than the CPU for this int8 model; Apple CPUs are fast
        tries = ([[g, "CPUExecutionProvider"] for g in gpus] if config.ASR_DEVICE != "cpu" else []) \
            + [["CPUExecutionProvider"]]
        last = None
        for providers in tries:
            try:
                model = onnx_asr.load_model(config.PARAKEET_ONNX_MODEL, path, quantization="int8",
                                            providers=providers).with_timestamps()
                model.recognize(np.zeros(16_000, dtype=np.float32), sample_rate=16_000)   # test run
                # ONNX Runtime quietly drops to the CPU when a graphics card has no usable device
                # (e.g. no DirectX 12 adapter), so report where it actually runs
                self.model, self.device = model, _session_provider(model) or providers[0]
                log.info("speech-to-text on %s", self.device)
                return
            except Exception as e:  # noqa: BLE001 - a card that can't run it: try the next option
                log.warning("speech-to-text: %s failed (%s), trying the next option", providers[0], e)
                last = e
        raise RuntimeError(f"Could not load the speech model: {last}")

    def transcribe_file(self, wav: Path, language: str) -> list[WordDict]:
        res = self.model.recognize(str(wav))
        starts = [float(t) for t in res.timestamps]
        tokens, sent, out = [], 0, []
        for j, tok in enumerate(res.tokens):
            end = starts[j + 1] if j + 1 < len(starts) else starts[j] + 0.1
            tokens.append((tok, starts[j], end, None))
            if tok.strip().endswith((".", "?", "!")):
                out += tokens_to_words(tokens, sent)
                tokens, sent = [], sent + 1
        return out + tokens_to_words(tokens, sent)


def _session_provider(obj, depth: int = 0, seen: set | None = None) -> str | None:
    """The first execution provider of the first ONNX Runtime session found inside an onnx-asr model."""
    import onnxruntime as rt
    seen = set() if seen is None else seen
    if id(obj) in seen or depth > 4:
        return None
    seen.add(id(obj))
    if isinstance(obj, rt.InferenceSession):
        return obj.get_providers()[0]
    for v in getattr(obj, "__dict__", {}).values():
        if (found := _session_provider(v, depth + 1, seen)):
            return found
    return None


class FakeTranscriber:
    """No ML: a word every 0.35 s, sentences of ~10 words, a pause every 20 s. For dev and tests."""

    name = "fake"
    TEXT = ("the quick brown fox jumps over the lazy dog while the camera keeps rolling and "
            "everyone waits for the next question to be asked clearly").split()

    def transcribe_file(self, wav: Path, language: str) -> list[WordDict]:
        import os
        import time
        from app.services.media import load_wav
        time.sleep(float(os.getenv("TE_FAKE_DELAY", "0")))  # simulate model time (UI testing)
        dur = len(load_wav(wav)) / config.SAMPLE_RATE
        words, t, n = [], 0.2, 0
        while t + 0.3 < dur:
            if int(t) % 20 == 19:      # leave a short silence each 20 s
                t = int(t) + 1.2
                continue
            text = self.TEXT[n % len(self.TEXT)]
            if n % 10 == 9:
                text += "."
            words.append({"text": text, "start": round(t, 3), "end": round(t + 0.3, 3),
                          "confidence": 0.95, "sent": n // 10})
            t += 0.35
            n += 1
        return words


def engine_name(engine: str | None = None) -> str:
    engine = engine or config.ASR_ENGINE
    if engine == "auto":
        if sys.platform == "darwin" and platform.machine() == "arm64":
            import importlib.util
            if importlib.util.find_spec("parakeet_mlx"):   # development setup (start.sh)
                return "parakeet-mlx"
        return "parakeet-onnx"                              # Windows, and the Mac installer
    return engine


LABELS = {"parakeet-mlx": ParakeetMLXTranscriber.name, "parakeet-onnx": ParakeetONNXTranscriber.name,
          "fake": FakeTranscriber.name}


def create_transcriber(engine: str | None = None) -> Transcriber:
    return {"parakeet-mlx": ParakeetMLXTranscriber, "parakeet-onnx": ParakeetONNXTranscriber,
            "fake": FakeTranscriber}[engine_name(engine)]()
