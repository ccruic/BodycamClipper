"""Speaker diarization ("who spoke when"). Default: pyannote speaker-diarization-community-1.
Future option: NVIDIA Sortformer behind the same interface."""
import os
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

from app import config

Turn = tuple[float, float, str]          # (start, end, "SPEAKER_00")
ProgressFn = Callable[[float], None]


class Diarizer(Protocol):
    name: str

    def diarize(self, wav: Path, num: int | None, lo: int | None, hi: int | None,
                on_progress: ProgressFn, fast: bool = False) -> dict:
        """Return {"turns": [...], "exclusive_turns": [...] | None}. Turns may overlap;
        exclusive turns (one speaker at a time) are preferred for matching words.
        fast: the "Faster" setting (about twice as quick, can mix up brief speakers)."""
        ...


def _turns(ann) -> list[Turn]:
    return sorted((round(float(s.start), 3), round(float(s.end), 3), str(lab))
                  for s, _, lab in ann.itertracks(yield_label=True))


FASTER_STEP_S = 2.0   # "Faster": analyse a 10 s window every 2 s instead of every 1 s


class SkipSilentSlots:
    """Wraps pyannote's voice-print (embedding) model so it skips silent speaker slots.

    For every 10 s window pyannote makes one voice print per possible speaker (3), including slots
    with no speech at all, which clustering then ignores. Those rows get NaN instead of being
    computed: the result is identical and speaker detection is about twice as fast."""

    def __init__(self, inner) -> None:
        self.inner = inner
        self.computed = self.skipped = 0

    def __getattr__(self, name):           # everything else (dimension, metric, ...) as before
        return getattr(self.inner, name)

    def __call__(self, waveforms, masks=None):
        import numpy as np
        keep = (masks.sum(dim=1) > 0).cpu()
        idx = keep.nonzero().flatten()
        rows = idx if len(idx) else keep.new_zeros(1, dtype=idx.dtype)   # all silent: compute one for the size
        emb = self.inner(waveforms[rows], masks=masks[rows])
        out = np.full((len(keep), emb.shape[1]), np.nan, dtype=emb.dtype)
        if len(idx):
            out[idx.numpy()] = emb
        self.computed += len(idx)
        self.skipped += len(keep) - len(idx)
        return out


# pyannote pipeline steps -> share of the progress bar
_STEPS = {"segmentation": (0.0, 0.3), "speaker_counting": (0.3, 0.33),
          "embeddings": (0.33, 0.95), "discrete_diarization": (0.95, 1.0)}


class PyannoteDiarizer:
    name = "pyannote/speaker-diarization-community-1"

    def __init__(self) -> None:
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        import warnings
        # audio is handed over in memory, so pyannote's file decoder (torchcodec, which needs
        # FFmpeg's libraries) isn't used: don't print its "not installed correctly" warning
        warnings.filterwarnings("ignore", message=r"(?s).*torchcodec")
        import torch
        from pyannote.audio import Pipeline

        local = config.MODELS_DIR / "speaker-diarization-community-1"
        source = str(local) if local.exists() else config.DIARIZATION_MODEL
        try:
            pipe = Pipeline.from_pretrained(source, token=config.HF_TOKEN)
        except TypeError:  # pyannote.audio 3.x
            pipe = Pipeline.from_pretrained(source, use_auth_token=config.HF_TOKEN)
        if pipe is None:
            raise RuntimeError("Could not load the speaker model. In development: accept its terms "
                               "on Hugging Face and set HF_TOKEN.")
        device = config.DIAR_DEVICE
        if device == "auto":
            device = ("mps" if torch.backends.mps.is_available()
                      else "cuda" if torch.cuda.is_available() else "cpu")
        pipe.to(torch.device(device))
        pipe._embedding = SkipSilentSlots(pipe._embedding)
        self.standard_step = pipe._segmentation.step
        self.pipe, self.torch, self.device = pipe, torch, device

    def diarize(self, wav, num, lo, hi, on_progress, fast=False):
        from app.services.media import load_wav

        audio = {"waveform": self.torch.from_numpy(load_wav(wav))[None],
                 "sample_rate": config.SAMPLE_RATE}

        def hook(step_name, step_artifact, file=None, total=None, completed=None):
            a, b = _STEPS.get(step_name, (None, None))
            if a is not None:
                frac = completed / total if total and completed is not None else 0.0
                on_progress(a + (b - a) * frac)

        kwargs = {k: v for k, v in {"num_speakers": num, "min_speakers": lo,
                                    "max_speakers": hi}.items() if v}
        self.pipe._segmentation.step = FASTER_STEP_S if fast else self.standard_step
        out = self.pipe(audio, hook=hook, **kwargs)
        regular = getattr(out, "speaker_diarization", out)          # pyannote 4 vs 3
        exclusive = getattr(out, "exclusive_speaker_diarization", None)
        on_progress(1.0)
        return {"turns": _turns(regular),
                "exclusive_turns": _turns(exclusive) if exclusive is not None else None}


class FakeDiarizer:
    """No ML: two speakers alternating every 6–11 s with brief overlaps. For dev and tests."""

    name = "fake"

    def diarize(self, wav, num, lo, hi, on_progress, fast=False):
        from app.services.media import load_wav
        dur = len(load_wav(wav)) / config.SAMPLE_RATE
        turns, excl, t, k = [], [], 0.0, 0
        while t < dur:
            length = 6 + (k * 37 % 6)
            end = min(t + length, dur)
            spk = f"SPEAKER_0{k % 2}"
            turns.append((round(t, 3), round(min(end + 0.6, dur), 3), spk))  # 0.6 s crosstalk
            excl.append((round(t, 3), round(end, 3), spk))
            t, k = end, k + 1
            on_progress(min(t / dur, 1.0))
            if os.getenv("TE_FAKE_DELAY"):                     # simulate model time (UI testing)
                import time
                time.sleep(float(os.environ["TE_FAKE_DELAY"]) / 4)
        return {"turns": turns, "exclusive_turns": excl}


def engine_name(engine: str | None = None) -> str:
    engine = engine or config.DIAR_ENGINE
    return "pyannote" if engine == "auto" else engine


def create_diarizer(engine: str | None = None) -> Diarizer:
    return {"pyannote": PyannoteDiarizer, "fake": FakeDiarizer}[engine_name(engine)]()
