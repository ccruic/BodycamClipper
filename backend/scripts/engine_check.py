#!/usr/bin/env python3
"""Run the real engine end to end on one video, without the app window.

    python scripts/engine_check.py ~/Downloads/video.mp4 [--speakers 2] [--force]

Shows live progress, then writes to ./engine_check_out/<video name>/:
    review.html        click words to seek (same viewer as the benchmark)
    transcript.docx    Word export
    transcript.pdf     PDF export
    clip.mp4 / .m4a    the first ~3 sentences as a video clip and an audio clip
Stop it with Control+C at any time: running it again resumes from the last saved chunk.
"""
import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))       # backend/
sys.path.insert(0, str(Path(__file__).resolve().parent))           # scripts/ (review page)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("media", type=Path)
    ap.add_argument("--speakers", type=int)
    ap.add_argument("--force", action="store_true", help="transcribe again even if cached")
    a = ap.parse_args()

    from fastapi.testclient import TestClient
    from app.main import app
    from benchmark import write_review_html

    media = a.media.expanduser().resolve()
    out = Path("engine_check_out") / media.stem
    out.mkdir(parents=True, exist_ok=True)

    with TestClient(app) as c:
        h = c.get("/api/health").json()
        print(f"Engines: speech-to-text = {h['asr_engine']}, speakers = {h['diar_engine']}")
        r = c.post("/api/media", json={"path": str(media), "force": a.force,
                                       "options": {"num_speakers": a.speakers}})
        if r.status_code != 200:
            sys.exit(f"Error: {r.json().get('detail', r.text)}")
        info, job_id = r.json()["media"], r.json()["job_id"]
        mid = info["media_id"]
        print(f"{media.name}: {info['duration'] / 60:.1f} min")
        t0 = time.time()
        if job_id is None:
            print("Already transcribed (cached). Use --force to redo it.")
        else:
            last = ""
            while True:
                j = c.get(f"/api/jobs/{job_id}").json()
                eta = f", about {round(j['eta_seconds'] / 60) or '<1'} min left" if j.get("eta_seconds") else ""
                line = (f"{j['status']:<12} {j['progress'] * 100:5.1f}%  "
                        f"text {j['stages'].get('transcribing', 0) * 100:3.0f}% "
                        f"(chunk {j['chunks_done']}/{j['chunks_total']})  "
                        f"speakers {j['stages'].get('diarizing', 0) * 100:3.0f}%{eta}")
                if line != last:
                    print(f"[{time.strftime('%H:%M:%S')}] {line}", flush=True)
                    last = line
                if j["status"] == "done":
                    break
                if j["status"] == "error":
                    sys.exit(f"Failed: {j['error']}")
                time.sleep(5)
            print(f"Done in {(time.time() - t0) / 60:.1f} min")

        t = c.get(f"/api/transcripts/{mid}").json()
        words = [w for s in t["segments"] for w in s["words"]]
        print(f"{len(words)} words, {len(t['segments'])} paragraphs, "
              f"speakers: {', '.join(s['name'] for s in t['speakers'])}")

        write_review_html(t, media, out / "review.html")
        for fmt in ("docx", "pdf"):
            c.post("/api/exports", json={"media_id": mid, "format": fmt,
                                         "out_path": str((out / "transcript").resolve())})
        first = t["segments"][0]["words"]
        end_word = next((w for w in words[:60] if w["text"].endswith((".", "?", "!")) and w["i"] > 20),
                        words[min(len(words) - 1, 40)])
        r = c.post("/api/clips", json={"media_id": mid, "start": first[0]["start"], "end": end_word["end"],
                                       "kind": "video" if info["has_video"] else "audio",
                                       "out_path": str((out / "clip").resolve())})
        clips = r.json().get("files", []) if r.status_code == 200 else []
        print(f"\nOutputs in {out.resolve()}:")
        for f in ["review.html", "transcript.docx", "transcript.pdf", *[Path(x).name for x in clips]]:
            print(f"  {f}")


if __name__ == "__main__":
    main()
