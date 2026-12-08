#!/usr/bin/env python3
"""Go/no-go benchmark: Parakeet TDT 0.6B v3 (MLX) + pyannote community-1 on a long video.

Runs the planned pipeline end to end on an Apple Silicon Mac and reports speed, memory,
speaker/crosstalk stats, and writes a clickable review page for checking timing and speakers by ear.

Setup (once, macOS Apple Silicon):
    brew install ffmpeg python@3.12
    cd backend/scripts
    python3.12 -m venv .venv-bench && source .venv-bench/bin/activate
    pip install -r requirements-benchmark.txt
    # pyannote's model is gated (dev only — the shipped app will bundle it):
    #   1. accept the terms at https://hf.co/pyannote/speaker-diarization-community-1
    #   2. create a read token at https://hf.co/settings/tokens
    export HF_TOKEN=hf_...

Run:
    python benchmark.py ~/Movies/interview.mp4                 # full file
    python benchmark.py ~/Movies/interview.mp4 --max-minutes 5 # quick smoke test first
    python benchmark.py ~/Movies/interview.mp4 --speakers 2    # if you know the count

Outputs (in ./bench_out/<video name>/):
    report.json       timings, memory, speaker + crosstalk stats
    transcript.json   words with timestamps, speaker, crosstalk flag (app data model)
    transcript.txt    readable transcript with speakers and timestamps
    review.html       open in Safari/Chrome: click words to seek; crosstalk words are underlined
"""
from __future__ import annotations

import argparse
import bisect
import json
import multiprocessing as mp
import os
import platform
import resource
import subprocess
import sys
import time
import wave
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

PARAKEET_MODEL = "mlx-community/parakeet-tdt-0.6b-v3"
DIAR_MODEL = "pyannote/speaker-diarization-community-1"
SAMPLE_RATE = 16_000
SEGMENT_GAP_S = 1.5  # also split segments on pauses longer than this
COLORS = ["#4F7CFF", "#E5484D", "#30A46C", "#F5A524", "#8E4EC6", "#12A594", "#D6409F", "#7C6F64"]


# ───────────────────────────── helpers ─────────────────────────────

def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def peak_rss_mb() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return r / 1e6 if sys.platform == "darwin" else r / 1e3  # bytes on macOS, KiB on Linux


def fmt_ts(s: float) -> str:
    h, rem = divmod(int(s), 3600)
    m, sec = divmod(rem, 60)
    return f"{h}:{m:02d}:{sec:02d}" if h else f"{m:02d}:{sec:02d}"


def fmt_dur(s: float) -> str:
    return f"{s / 60:.1f} min" if s >= 90 else f"{s:.1f} s"


def probe_duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    return float(out)


def extract_audio(src: Path, wav: Path, max_minutes: float | None) -> None:
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(src)]
    if max_minutes:
        cmd += ["-t", str(max_minutes * 60)]
    cmd += ["-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le", str(wav)]
    subprocess.run(cmd, check=True)


def load_wav(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        assert w.getframerate() == SAMPLE_RATE and w.getnchannels() == 1 and w.getsampwidth() == 2
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    return pcm.astype(np.float32) / 32768.0


# ───────────────────────────── ASR (runs in its own process) ─────────────────────────────

def tokens_to_words(tokens: list[tuple[str, float, float, float | None]]) -> list[dict]:
    """Join sub-word tokens into words. A token starting with whitespace (or '▁') starts a new word."""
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
        w["start"], w["end"] = round(w["start"], 3), round(w["end"], 3)
    return words


def mlx_peak_mb() -> float | None:
    try:
        import mlx.core as mx
        fn = getattr(mx, "get_peak_memory", None) or mx.metal.get_peak_memory
        return fn() / 1e6
    except Exception:
        return None


def run_asr(wav: str, local_attn: bool, chunk_s: float, overlap_s: float) -> dict:
    t0 = time.perf_counter()
    from parakeet_mlx import from_pretrained

    model = from_pretrained(PARAKEET_MODEL)
    load_s = time.perf_counter() - t0
    if local_attn:
        model.encoder.set_attention_model("rel_pos_local_attn", (256, 256))
    log(f"ASR: model loaded in {load_s:.1f}s, transcribing…")

    last = [0.0]

    def on_chunk(*args):  # signature varies across parakeet-mlx versions: (current, total) typical
        now = time.perf_counter()
        if now - last[0] > 10 and len(args) >= 2 and args[1]:
            last[0] = now
            log(f"ASR: {100 * args[0] / args[1]:.0f}%")

    t1 = time.perf_counter()
    kwargs = {"chunk_duration": chunk_s, "overlap_duration": overlap_s}
    try:
        result = model.transcribe(wav, chunk_callback=on_chunk, **kwargs)
    except TypeError:
        result = model.transcribe(wav, **kwargs)
    run_s = time.perf_counter() - t1

    words = []
    for k, sent in enumerate(result.sentences):  # keep sentence boundaries for speaker voting
        sw = tokens_to_words([(t.text, float(t.start), float(t.end), getattr(t, "confidence", None))
                              for t in sent.tokens])
        for w in sw:
            w["sent"] = k
        words += sw
    log(f"ASR: done in {fmt_dur(run_s)} ({len(words)} words)")
    return {"words": words, "load_s": load_s, "run_s": run_s,
            "peak_rss_mb": peak_rss_mb(), "peak_gpu_mb": mlx_peak_mb()}


# ───────────────────────────── Diarization (runs in its own process) ─────────────────────────────

def annotation_to_turns(ann) -> list[tuple[float, float, str]]:
    return sorted((float(seg.start), float(seg.end), str(label))
                  for seg, _, label in ann.itertracks(yield_label=True))


def run_diar(wav: str, device: str, num: int | None, lo: int | None, hi: int | None,
             show_progress: bool) -> dict:
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    t0 = time.perf_counter()
    import torch
    from pyannote.audio import Pipeline

    token = os.environ.get("HF_TOKEN")
    try:
        pipe = Pipeline.from_pretrained(DIAR_MODEL, token=token)
    except TypeError:  # pyannote.audio 3.x
        pipe = Pipeline.from_pretrained(DIAR_MODEL, use_auth_token=token)
    if pipe is None:
        raise RuntimeError(f"Could not load {DIAR_MODEL}. Accept its terms on Hugging Face and set HF_TOKEN.")
    if device == "mps" and not torch.backends.mps.is_available():
        device = "cpu"
    pipe.to(torch.device(device))
    load_s = time.perf_counter() - t0
    log(f"Diarization: pipeline loaded in {load_s:.1f}s on {device}, running…")

    audio = {"waveform": torch.from_numpy(load_wav(Path(wav)))[None], "sample_rate": SAMPLE_RATE}
    kwargs = {k: v for k, v in
              {"num_speakers": num, "min_speakers": lo, "max_speakers": hi}.items() if v}
    t1 = time.perf_counter()
    last = [0.0, ""]

    def hook(step_name, step_artifact, file=None, total=None, completed=None):
        """Log a progress line at most every 15 s (or when the step changes)."""
        now = time.perf_counter()
        if step_name != last[1] or (now - last[0] > 15 and total):
            last[0], last[1] = now, step_name
            pct = f" {100 * completed / total:.0f}%" if total and completed is not None else ""
            log(f"Diarization: {step_name}{pct} ({fmt_dur(now - t1)} elapsed)")

    out = pipe(audio, hook=hook, **kwargs)
    run_s = time.perf_counter() - t1

    regular = getattr(out, "speaker_diarization", out)         # pyannote 4 vs 3
    exclusive = getattr(out, "exclusive_speaker_diarization", None)
    turns = annotation_to_turns(regular)
    log(f"Diarization: done in {fmt_dur(run_s)} ({len({t[2] for t in turns})} speakers)")
    return {"turns": turns,
            "exclusive_turns": annotation_to_turns(exclusive) if exclusive is not None else None,
            "load_s": load_s, "run_s": run_s, "device": device, "peak_rss_mb": peak_rss_mb()}


# ───────────────────────────── merge + stats ─────────────────────────────

def overlap_regions(turns: list[tuple[float, float, str]]) -> list[tuple[float, float]]:
    """Time ranges where 2+ speakers talk at once (crosstalk)."""
    events = sorted([(s, 1) for s, _, _ in turns] + [(e, -1) for _, e, _ in turns])
    regions, active, start = [], 0, 0.0
    for t, d in events:
        if active < 2 <= active + d:
            start = t
        elif active >= 2 > active + d and t > start:
            regions.append((start, t))
        active += d
    return regions


def union_length(turns: list[tuple[float, float, str]]) -> float:
    total, cur_s, cur_e = 0.0, None, None
    for s, e, _ in sorted(turns):
        if cur_e is None or s > cur_e:
            if cur_e is not None:
                total += cur_e - cur_s
            cur_s, cur_e = s, e
        else:
            cur_e = max(cur_e, e)
    return total + ((cur_e - cur_s) if cur_e is not None else 0.0)


def assign_speakers(words: list[dict], turns: list[tuple[float, float, str]],
                    crosstalk: list[tuple[float, float]]) -> None:
    """Each word -> speaker with max time overlap (nearest turn if none). Flags crosstalk words."""
    if not turns:
        for w in words:
            w["speaker"], w["crosstalk"] = "SPEAKER_00", False
        return
    starts = np.array([t[0] for t in turns])
    ends = np.array([t[1] for t in turns])
    labels = [t[2] for t in turns]
    ct_starts = [r[0] for r in crosstalk]
    for w in words:
        ov = np.minimum(ends, w["end"]) - np.maximum(starts, w["start"])
        k = int(np.argmax(ov))
        if ov[k] <= 0:
            k = int(np.argmin(np.maximum(starts - w["end"], w["start"] - ends)))
        w["speaker"] = labels[k]
        mid = (w["start"] + w["end"]) / 2
        j = bisect.bisect_right(ct_starts, mid) - 1
        w["crosstalk"] = j >= 0 and crosstalk[j][1] > mid


def filter_short_turns(turns, min_turn: float):
    """Drop diarization blips shorter than min_turn seconds (a common source of flicker)."""
    kept = [t for t in turns if t[1] - t[0] >= min_turn]
    return kept or turns


def phrase_groups(words: list[dict], max_gap: float = 0.5) -> list[list[dict]]:
    """Group words into phrases: same ASR sentence and no pause longer than max_gap."""
    groups: list[list[dict]] = []
    for w in words:
        g = groups[-1] if groups else None
        if g and w.get("sent") == g[-1].get("sent") and w.get("sent") is not None \
                and w["start"] - g[-1]["end"] <= max_gap:
            g.append(w)
        else:
            groups.append([w])
    return groups


def vote_speakers(words: list[dict], turns: list[tuple[float, float, str]]) -> None:
    """Phrase-level majority vote: each phrase goes to the speaker covering most of its words' time.
    Removes the mid-sentence speaker flips caused by imprecise diarization turn edges."""
    if not turns:
        return
    starts = np.array([t[0] for t in turns])
    ends = np.array([t[1] for t in turns])
    labels = np.array([t[2] for t in turns])
    for g in phrase_groups(words):
        score: dict[str, float] = {}
        for w in g:
            ov = np.clip(np.minimum(ends, w["end"]) - np.maximum(starts, w["start"]), 0, None)
            for lab in set(labels[ov > 0]):
                score[str(lab)] = score.get(str(lab), 0.0) + float(ov[labels == lab].sum())
        if score:
            winner = str(max(score, key=score.get))
            for w in g:
                w["speaker"] = winner


def build_transcript(words: list[dict], media: Path, duration: float) -> dict:
    order: list[str] = []
    for w in words:
        if w["speaker"] not in order:
            order.append(w["speaker"])
    speakers = [{"id": sid, "name": f"Speaker {n + 1}", "color": COLORS[n % len(COLORS)]}
                for n, sid in enumerate(order)]
    segments: list[dict] = []
    for i, w in enumerate(words):
        w["i"] = i
        prev = segments[-1] if segments else None
        if prev and prev["speaker"] == w["speaker"] and w["start"] - prev["end"] <= SEGMENT_GAP_S:
            prev["words"].append(w)
            prev["end"] = w["end"]
        else:
            segments.append({"id": len(segments), "start": w["start"], "end": w["end"],
                             "speaker": w["speaker"], "words": [w]})
    return {"mediaPath": str(media), "language": "en", "duration": duration,
            "engine": f"{PARAKEET_MODEL} + {DIAR_MODEL}", "speakers": speakers, "segments": segments}


def speaker_stats(turns, transcript) -> list[dict]:
    names = {s["id"]: s["name"] for s in transcript["speakers"]}
    talk: dict[str, float] = {}
    for s, e, label in turns:
        talk[label] = talk.get(label, 0.0) + (e - s)
    nwords: dict[str, int] = {}
    for seg in transcript["segments"]:
        nwords[seg["speaker"]] = nwords.get(seg["speaker"], 0) + len(seg["words"])
    return [{"id": sid, "name": names.get(sid, sid), "talk_time_s": round(t, 1),
             "words": nwords.get(sid, 0)} for sid, t in sorted(talk.items(), key=lambda x: -x[1])]


# ───────────────────────────── outputs ─────────────────────────────

def write_txt(transcript: dict, path: Path) -> None:
    names = {s["id"]: s["name"] for s in transcript["speakers"]}
    lines = []
    for seg in transcript["segments"]:
        text = " ".join(("~" + w["text"]) if w.get("crosstalk") else w["text"] for w in seg["words"])
        lines.append(f"[{fmt_ts(seg['start'])}] {names[seg['speaker']]}: {text}\n")
    path.write_text("~word = spoken during crosstalk (2+ speakers at once)\n\n" + "\n".join(lines))


REVIEW_HTML = """<!doctype html><html><head><meta charset="utf-8"><title>Review: __TITLE__</title>
<style>
 body{margin:0;font:15px/1.6 -apple-system,system-ui,sans-serif;background:#111;color:#eee;
      display:grid;grid-template-columns:48% 52%;height:100vh}
 #left{display:flex;flex-direction:column;background:#000}
 video{width:100%;flex:1;min-height:0}
 #bar{padding:8px 12px;background:#1b1b1b;font-size:13px;color:#aaa}
 #t{overflow-y:auto;padding:16px 24px}
 .seg{margin-bottom:14px;content-visibility:auto;contain-intrinsic-size:auto 80px}
 .who{font-weight:600;margin-right:8px}.ts{color:#888;font-size:12px}
 .w{cursor:pointer;border-radius:2px}.w:hover{background:#333}
 .w.on{background:#ffe58a;color:#111}
 .w.x{text-decoration:underline wavy #e5484d}
 .w.low{color:#bbb;border-bottom:1px dotted #888}
</style></head><body>
<div id="left"><video id="v" src="__SRC__" controls></video>
<div id="bar"><button id="prev">◀ prev speaker change</button> <button id="next">next speaker change ▶</button>
 (keys: , and .) · <label><input type="checkbox" id="follow" checked> auto-scroll</label> ·
 click a word to seek · <span style="text-decoration:underline wavy #e5484d">wavy</span> = crosstalk ·
 <span style="border-bottom:1px dotted #888">dotted</span> = low confidence</div></div>
<div id="t"></div>
<script>
const D = __DATA__;
const sp = Object.fromEntries(D.speakers.map(s => [s.id, s]));
const words = [], spans = [];
const t = document.getElementById("t"), v = document.getElementById("v");
const pad = n => String(Math.floor(n)).padStart(2, "0");
const fmt = s => (s >= 3600 ? Math.floor(s / 3600) + ":" : "") + pad(s % 3600 / 60) + ":" + pad(s % 60);
const frag = document.createDocumentFragment();
for (const seg of D.segments) {
  const d = document.createElement("div"); d.className = "seg";
  const s = sp[seg.speaker];
  d.innerHTML = `<div><span class="who" style="color:${s.color}">${s.name}</span><span class="ts">${fmt(seg.start)}</span></div>`;
  const p = document.createElement("p"); p.style.margin = "2px 0";
  for (const w of seg.words) {
    const e = document.createElement("span");
    e.className = "w" + (w.crosstalk ? " x" : "") + (w.confidence != null && w.confidence < 0.5 ? " low" : "");
    e.textContent = w.text; e.dataset.i = words.length;
    e.title = `${w.start.toFixed(2)}–${w.end.toFixed(2)}s` + (w.confidence != null ? ` · conf ${w.confidence}` : "");
    words.push(w); spans.push(e); p.append(e, " ");
  }
  d.append(p); frag.append(d);
}
t.append(frag);
t.addEventListener("click", e => { const i = e.target.dataset?.i; if (i != null) { v.currentTime = words[i].start; v.play(); } });
let active = -1, userScroll = 0;
t.addEventListener("wheel", () => userScroll = Date.now());
function find(time) { let lo = 0, hi = words.length - 1, a = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (words[m].start <= time) { a = m; lo = m + 1; } else hi = m - 1; } return a; }
function tick() {
  const i = find(v.currentTime);
  if (i !== active) {
    spans[active]?.classList.remove("on"); spans[i]?.classList.add("on"); active = i;
    if (i >= 0 && document.getElementById("follow").checked && Date.now() - userScroll > 3000)
      spans[i].scrollIntoView({ block: "center", behavior: "smooth" });
  }
  v.requestVideoFrameCallback ? v.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
}
tick();
// Jump between speaker changes (segment starts where the speaker differs from the previous segment)
const changes = D.segments.filter((s, k) => k > 0 && s.speaker !== D.segments[k - 1].speaker).map(s => s.start);
function jump(dir) {
  const now = v.currentTime + (dir > 0 ? 0.5 : -1.5);
  const t2 = dir > 0 ? changes.find(c => c > now) : [...changes].reverse().find(c => c < now);
  if (t2 != null) { v.currentTime = Math.max(0, t2 - 2); userScroll = 0; v.play(); }  // start 2 s before the change
}
document.getElementById("next").onclick = () => jump(1);
document.getElementById("prev").onclick = () => jump(-1);
addEventListener("keydown", e => { if (e.key === ".") jump(1); if (e.key === ",") jump(-1); });
</script></body></html>"""


def write_review_html(transcript: dict, media: Path, path: Path) -> None:
    data = json.dumps(transcript, separators=(",", ":")).replace("</", "<\\/")
    html = (REVIEW_HTML.replace("__TITLE__", media.name)
            .replace("__SRC__", media.resolve().as_uri()).replace("__DATA__", data))
    path.write_text(html, encoding="utf-8")


def postprocess(asr: dict, diar: dict | None, media: Path, duration: float, out: Path,
                assign: str = "phrase", min_turn: float = 0.3) -> dict:
    words = [dict(w) for w in asr["words"]]
    if diar:
        crosstalk = overlap_regions(diar["turns"])
        # The exclusive output (one speaker at a time) is designed for matching to ASR words.
        turns = filter_short_turns(diar["exclusive_turns"] or diar["turns"], min_turn)
        assign_speakers(words, turns, crosstalk)
        if assign == "phrase":
            vote_speakers(words, turns)
    else:
        crosstalk = []
        assign_speakers(words, [], [])
    transcript = build_transcript(words, media, duration)
    (out / "transcript.json").write_text(json.dumps(transcript, indent=1))
    write_txt(transcript, out / "transcript.txt")
    write_review_html(transcript, media, out / "review.html")

    stats: dict = {"words": len(words), "words_per_min": round(len(words) / (duration / 60), 1)}
    lows = [w for w in words if w.get("confidence") is not None and w["confidence"] < 0.5]
    stats["low_confidence_words_pct"] = round(100 * len(lows) / max(1, len(words)), 1)
    if diar:
        speech = union_length(diar["turns"])
        ct = sum(e - s for s, e in crosstalk)
        stats.update({
            "speakers_found": len(transcript["speakers"]),
            "speakers": speaker_stats(diar["turns"], transcript),
            "speech_s": round(speech, 1),
            "crosstalk_s": round(ct, 1),
            "crosstalk_pct_of_speech": round(100 * ct / max(speech, 1e-9), 1),
            "crosstalk_regions": len(crosstalk),
            "words_in_crosstalk": sum(w["crosstalk"] for w in words),
            "segments": len(transcript["segments"]),
        })
    return stats


# ───────────────────────────── main ─────────────────────────────

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("media", type=Path, nargs="?")
    ap.add_argument("--out", type=Path, help="output folder (default ./bench_out/<name>)")
    ap.add_argument("--max-minutes", type=float, help="only process the first N minutes")
    ap.add_argument("--speakers", type=int, help="exact speaker count, if known")
    ap.add_argument("--min-speakers", type=int)
    ap.add_argument("--max-speakers", type=int)
    ap.add_argument("--sequential", action="store_true", help="run ASR then diarization (default: concurrent)")
    ap.add_argument("--no-diarization", action="store_true")
    ap.add_argument("--diar-device", choices=["mps", "cpu"], default="mps")
    ap.add_argument("--local-attn", action="store_true", help="Parakeet local attention (lower memory)")
    ap.add_argument("--chunk", type=float, default=120.0, help="ASR chunk seconds")
    ap.add_argument("--overlap", type=float, default=15.0, help="ASR chunk overlap seconds")
    ap.add_argument("--keep-audio", action="store_true")
    ap.add_argument("--reuse-asr", action="store_true",
                    help="skip speech-to-text and reuse asr.json from a previous run of the same video")
    ap.add_argument("--assign", choices=["phrase", "word"], default="phrase",
                    help="speaker per phrase (majority vote, default) or per individual word")
    ap.add_argument("--min-turn", type=float, default=0.3,
                    help="ignore diarization turns shorter than this many seconds")
    ap.add_argument("--from-raw", type=Path,
                    help="re-do only the speaker matching from a previous run's raw.json (seconds)")
    a = ap.parse_args()

    if a.from_raw:
        raw = json.loads(a.from_raw.expanduser().read_text())
        diar = raw["diar"]
        if diar:
            for k in ("turns", "exclusive_turns"):
                if diar.get(k):
                    diar[k] = [tuple(t) for t in diar[k]]
        out = (a.out or a.from_raw.expanduser().resolve().parent / f"assign-{a.assign}-{a.min_turn}")
        out.mkdir(parents=True, exist_ok=True)
        stats = postprocess(raw["asr"], diar, Path(raw["media"]), raw["duration"], out,
                            a.assign, a.min_turn)
        (out / "stats.json").write_text(json.dumps(stats, indent=2))
        print(f"Speakers found: {stats.get('speakers_found')}, segments: {stats.get('segments')}")
        print(f"Review: open {out / 'review.html'}")
        return

    if a.media is None:
        ap.error("give a video file (or --from-raw)")
    media = a.media.expanduser().resolve()
    if not media.exists():
        sys.exit(f"Not found: {media}")
    out = (a.out or Path("bench_out") / media.stem).resolve()
    out.mkdir(parents=True, exist_ok=True)
    wav = out / "audio.wav"

    log(f"{media.name} → {out}")
    t_all = time.perf_counter()
    extract_audio(media, wav, a.max_minutes)
    extract_s = time.perf_counter() - t_all
    duration = probe_duration(wav)
    log(f"Audio extracted in {extract_s:.1f}s ({fmt_dur(duration)} of audio)")

    asr_args = (str(wav), a.local_attn, a.chunk, a.overlap)
    diar_args = (str(wav), a.diar_device, a.speakers, a.min_speakers, a.max_speakers, a.sequential)
    t_pipe = time.perf_counter()
    ctx = mp.get_context("spawn")  # separate processes: isolates MLX/PyTorch, gives per-engine memory
    asr_file = out / "asr.json"
    with ProcessPoolExecutor(max_workers=1 if a.sequential else 2, mp_context=ctx) as pool:
        if a.reuse_asr and asr_file.exists():
            log(f"ASR: reusing saved result from {asr_file}")
            f_asr = None
        else:
            f_asr = pool.submit(run_asr, *asr_args)
        f_diar = None if a.no_diarization else pool.submit(run_diar, *diar_args)
        if f_asr:
            asr = f_asr.result()
            asr_file.write_text(json.dumps(asr))  # saved now, so a diarization failure doesn't lose it
            if f_diar and not f_diar.done():
                log("ASR result saved. Waiting for diarization to finish (results are written after)…")
        else:
            asr = json.loads(asr_file.read_text())
        diar = f_diar.result() if f_diar else None
    pipeline_s = time.perf_counter() - t_pipe

    t_post = time.perf_counter()
    (out / "raw.json").write_text(json.dumps(
        {"media": str(media), "duration": duration, "asr": asr, "diar": diar}))
    stats = postprocess(asr, diar, media, duration, out, a.assign, a.min_turn)
    post_s = time.perf_counter() - t_post
    total_s = time.perf_counter() - t_all
    if not a.keep_audio:
        wav.unlink(missing_ok=True)

    report = {
        "media": str(media), "audio_duration_s": round(duration, 1),
        "machine": {"platform": platform.platform(), "processor": platform.processor(),
                    "python": platform.python_version()},
        "mode": "sequential" if a.sequential else "concurrent",
        "timings_s": {
            "extract_audio": round(extract_s, 1),
            "asr_model_load": round(asr["load_s"], 1), "asr": round(asr["run_s"], 1),
            "diar_model_load": round(diar["load_s"], 1) if diar else None,
            "diarization": round(diar["run_s"], 1) if diar else None,
            "pipeline_wall": round(pipeline_s, 1), "merge_and_write": round(post_s, 2),
            "total": round(total_s, 1),
        },
        "speed_x_realtime": {
            "asr": round(duration / asr["run_s"], 1),
            "diarization": round(duration / diar["run_s"], 1) if diar else None,
            "total": round(duration / total_s, 1),
        },
        "memory_mb": {
            "asr_process_peak_rss": round(asr["peak_rss_mb"]),
            "asr_mlx_peak": round(asr["peak_gpu_mb"]) if asr["peak_gpu_mb"] else None,
            "diar_process_peak_rss": round(diar["peak_rss_mb"]) if diar else None,
        },
        "diar_device": diar["device"] if diar else None,
        "options": {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(a).items()},
        "stats": stats,
    }
    (out / "report.json").write_text(json.dumps(report, indent=2))

    tm, sx, mem = report["timings_s"], report["speed_x_realtime"], report["memory_mb"]
    print("\n" + "─" * 64)
    print(f" {media.name}: {fmt_dur(duration)} of audio, {report['mode']} run")
    print("─" * 64)
    print(f" Extract audio      {fmt_dur(tm['extract_audio']):>10}")
    print(f" ASR (Parakeet)     {fmt_dur(tm['asr']):>10}   {sx['asr']}x real time  (+{tm['asr_model_load']}s load)")
    if diar:
        print(f" Diarization        {fmt_dur(tm['diarization']):>10}   {sx['diarization']}x real time  "
              f"(+{tm['diar_model_load']}s load, {diar['device']})")
    print(f" TOTAL              {fmt_dur(tm['total']):>10}   {sx['total']}x real time")
    print(f" Memory peak        ASR {mem['asr_process_peak_rss']} MB RSS"
          + (f" / {mem['asr_mlx_peak']} MB MLX" if mem["asr_mlx_peak"] else "")
          + (f" · diarization {mem['diar_process_peak_rss']} MB RSS" if diar else ""))
    print(f" Words              {stats['words']} ({stats['words_per_min']}/min, "
          f"{stats['low_confidence_words_pct']}% low confidence)")
    if diar:
        print(f" Speakers           {stats['speakers_found']} found")
        for s in stats["speakers"]:
            print(f"   {s['name']:<14} {fmt_dur(s['talk_time_s']):>10} talk time, {s['words']} words")
        print(f" Crosstalk          {fmt_dur(stats['crosstalk_s'])} = {stats['crosstalk_pct_of_speech']}% of speech, "
              f"{stats['words_in_crosstalk']} words affected")
    print("─" * 64)
    print(f" Review: open {out / 'review.html'}")
    print(f" Report: {out / 'report.json'}\n")


if __name__ == "__main__":
    main()
