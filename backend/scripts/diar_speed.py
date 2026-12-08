"""Speed vs accuracy of pyannote community-1 settings on CPU.
configs: baseline | skip (skip silent speaker slots) | skip+step N (window step N seconds)"""
import json, sys, time, glob, os
import numpy as np, soundfile as sf, torch
from pyannote.audio import Pipeline
from pyannote.core import Annotation, Segment
from pyannote.metrics.diarization import DiarizationErrorRate

D, MODEL = sys.argv[1], sys.argv[2]
configs = sys.argv[3].split(",")          # e.g. base,skip1,skip2,skip3,skip5
torch.set_num_threads(os.cpu_count())

class SkipSilent:
    """Wraps the voice-print model: only computes rows whose mask has speech; silent rows -> NaN
    (those are dropped before clustering and carry no speech in the result)."""
    def __init__(self, inner): self.inner, self.done, self.skipped = inner, 0, 0
    def __getattr__(self, k): return getattr(self.inner, k)
    def __call__(self, waveforms, masks=None):
        keep = (masks.sum(dim=1) > 0)
        out = None
        if keep.any():
            e = self.inner(waveforms[keep], masks=masks[keep])
            out = np.full((len(keep), e.shape[1]), np.nan, dtype=e.dtype); out[keep.numpy()] = e
        else:
            out = np.full((len(keep), self.inner.dimension), np.nan, dtype=np.float32)
        self.done += int(keep.sum()); self.skipped += int((~keep).sum())
        return out

class Count:
    def __init__(self, inner): self.inner, self.done, self.nan_from_silent = inner, 0, 0
    def __getattr__(self, k): return getattr(self.inner, k)
    def __call__(self, waveforms, masks=None):
        e = self.inner(waveforms, masks=masks); self.done += len(e)
        silent = (masks.sum(dim=1) == 0).numpy()
        self.nan_from_silent += int(np.isnan(e[silent]).any(axis=1).sum()) if silent.any() else 0
        self.silent = getattr(self, "silent", 0) + int(silent.sum())
        return e

def ann(turns):
    a = Annotation()
    for s, e, k in turns: a[Segment(s, e)] = k
    return a

pipe = Pipeline.from_pretrained(MODEL)
base_inner = pipe._embedding
results = {}
files = sorted(glob.glob(f"{D}/clips/*.wav"))
for cfg in configs:
    step = 1.0 if cfg == "base" else float(cfg[4:])
    pipe._segmentation.step = step                     # seconds (window 10 s; default 1 s)
    pipe._embedding = Count(base_inner) if cfg == "base" else SkipSilent(base_inner)
    for f in files:
        name = os.path.basename(f)[:-4]
        audio, sr = sf.read(f, dtype="float32")
        stages = {}; last = [time.time(), None]
        def hook(step_name, *a, **k):
            if step_name != last[1]:
                now = time.time()
                if last[1]: stages[last[1]] = stages.get(last[1], 0) + now - last[0]
                last[0], last[1] = now, step_name
        t0 = time.time()
        out = pipe({"waveform": torch.from_numpy(audio)[None], "sample_rate": sr}, hook=hook)
        el = time.time() - t0
        if last[1]: stages[last[1]] = stages.get(last[1], 0) + time.time() - last[0]
        a = out.speaker_diarization if hasattr(out, "speaker_diarization") else out
        turns = [(s.start, s.end, k) for s, _, k in a.itertracks(yield_label=True)]
        ref = ann(json.load(open(f"{D}/clips/{name}.json")))
        der = DiarizationErrorRate(collar=0.25)(ref, ann(turns))
        der0 = DiarizationErrorRate(collar=0.0)(ref, ann(turns))
        e = pipe._embedding
        r = dict(cfg=cfg, file=name, audio_s=len(audio)/sr, time_s=el, der=der, der0=der0,
                 nspk=len(a.labels()), nref=len(ref.labels()), embeds=e.done,
                 skipped=getattr(e, "skipped", 0), silent_nan=getattr(e, "nan_from_silent", None),
                 silent=getattr(e, "silent", None),
                 stages={k: round(v, 1) for k, v in stages.items()}, turns=turns)
        results[f"{cfg}/{name}"] = r
        print(json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items() if k != "turns"}), flush=True)
        json.dump(results, open(f"{D}/results.json", "w"))
