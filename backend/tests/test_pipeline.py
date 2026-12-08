"""End to end through the HTTP API with fake engines: open -> job -> transcript -> peaks ->
speaker edit -> clips -> exports -> re-open finds the cached transcript."""
import json
import subprocess
import time

from fastapi.testclient import TestClient

from app.main import app


def wait_done(c, job_id, timeout=60):
    seen = set()
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = c.get(f"/api/jobs/{job_id}").json()
        seen.add(j["status"])
        if j["status"] in ("done", "error"):
            return j, seen
        time.sleep(0.1)
    raise TimeoutError(j)


def duration(p):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                 "-of", "csv=p=0", str(p)], capture_output=True, text=True).stdout)


def streams(p):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type",
                          "-of", "json", str(p)], capture_output=True, text=True).stdout
    return sorted(s["codec_type"] for s in json.loads(out)["streams"])


def test_full_pipeline(sample_video, tmp_path):
    with TestClient(app) as c:
        r = c.post("/api/media", json={"path": str(sample_video)})
        assert r.status_code == 200, r.text
        body = r.json()
        mid, job_id = body["media"]["media_id"], body["job_id"]
        assert body["media"]["has_video"] and abs(body["media"]["duration"] - 75) < 0.5
        job, seen = wait_done(c, job_id)
        assert job["status"] == "done", job
        assert job["progress"] == 1.0 and job["chunks_done"] == job["chunks_total"] == 3

        part = c.get(f"/api/jobs/{job_id}/partial").json()
        assert part["chunks_done"] == 3 and part["segments"][0]["speaker"] == ""

        t = c.get(f"/api/transcripts/{mid}").json()
        words = [w for s in t["segments"] for w in s["words"]]
        assert [w["i"] for w in words] == list(range(len(words)))
        starts = [w["start"] for w in words]
        assert starts == sorted(starts) and len(set(starts)) == len(starts)  # no duplicated words at chunk seams
        assert 170 < len(words) < 210                                         # ~0.35 s per word over 75 s
        assert {s["id"] for s in t["speakers"]} == {"SPEAKER_00", "SPEAKER_01"}
        assert any(w["crosstalk"] for w in words)

        pk = c.get(f"/api/media/{mid}/peaks").json()
        assert pk["per_second"] == 100 and abs(len(pk["data"]) - 75 * 100 * 2) <= 2

        r = c.patch(f"/api/transcripts/{mid}/speakers",
                    json={"op": "rename", "speaker_id": t["speakers"][0]["id"], "name": "Officer"})
        assert r.status_code == 200 and r.json()["speakers"][0]["name"] == "Officer"

        # clips: precise video (with sound), fast video, audio-only formats
        out = tmp_path / "clip one"
        r = c.post("/api/clips", json={"media_id": mid, "start": 10, "end": 14, "kind": "video",
                                        "out_path": str(out)})
        assert r.status_code == 200, r.text
        [mp4] = r.json()["files"]
        assert mp4.endswith(".mp4")
        assert abs(duration(mp4) - 4.3) < 0.15 and streams(mp4) == ["audio", "video"]
        r = c.post("/api/clips", json={"media_id": mid, "start": 10, "end": 14, "kind": "audio",
                                        "out_path": str(out)})
        [m4a] = r.json()["files"]
        assert abs(duration(m4a) - 4.3) < 0.15 and streams(m4a) == ["audio"]
        for fmt in ("wav", "mp3"):
            r = c.post("/api/clips", json={"media_id": mid, "start": 1, "end": 2, "kind": "audio",
                                            "audio_format": fmt, "out_path": str(tmp_path / "a")})
            assert r.json()["files"][0].endswith(f".{fmt}")
        # video clip with a matching transcript (PDF next to it, timed to the clip)
        r = c.post("/api/clips", json={"media_id": mid, "start": 10, "end": 14, "kind": "video",
                                        "transcript": True, "out_path": str(tmp_path / "with text")})
        assert r.status_code == 200, r.text
        mp4b, pdf = r.json()["files"]
        assert mp4b.endswith("with text.mp4") and pdf.endswith("with text.pdf")
        from app.services import exporters, store
        full = store.load_transcript(mid)
        part = exporters.clip_transcript(full, 9.85, 14.15)
        words = [w for s in part.segments for w in s.words]
        assert words and all(0 <= w.start <= 4.3 for w in words)
        assert len(words) == sum(1 for s in full.segments for w in s.words if 9.85 <= (w.start + w.end) / 2 <= 14.15)
        assert part.speakers[0].name in {sp.name for sp in full.speakers}
        r = c.post("/api/clips", json={"media_id": mid, "start": 30, "end": 35, "kind": "video",
                                        "mode": "fast", "out_path": str(tmp_path / "fast")})
        assert r.status_code == 200 and duration(r.json()["files"][0]) > 4
        r = c.post("/api/clips", json={"media_id": mid, "start": 5, "end": 5, "padding": 0,
                                        "out_path": str(tmp_path / "x")})
        assert r.status_code == 400

        for fmt in ("pdf", "txt"):
            r = c.post("/api/exports", json={"media_id": mid, "format": fmt,
                                              "out_path": str(tmp_path / "transcript")})
            assert r.status_code == 200, r.text
            assert r.json()["file"].endswith(f".{fmt}")
        assert "Officer:" in (tmp_path / "transcript.txt").read_text()

        # re-open: cached transcript, no new job
        again = c.post("/api/media", json={"path": str(sample_video)}).json()
        assert again["job_id"] is None
        # force: new job, completes again
        forced = c.post("/api/media", json={"path": str(sample_video), "force": True}).json()
        assert wait_done(c, forced["job_id"])[0]["status"] == "done"


def test_resume_skips_saved_chunks(sample_video):
    from app.services import store, workers

    with TestClient(app) as c:
        mid = c.post("/api/media", json={"path": str(sample_video), "force": True}).json()["media"]["media_id"]
        wait_done(c, mid)
        # simulate a crash after chunk 0: drop transcript, diarization and later chunks, mark chunk 0
        (store.media_dir(mid) / "transcript.json").unlink()
        (store.media_dir(mid) / "diar.json").unlink()
        for i in (1, 2):
            workers.chunk_file(mid, i).unlink()
        marker = workers.chunk_file(mid, 0)
        data = json.loads(marker.read_text())
        data["words"][0]["text"] = "RESUMED"
        marker.write_text(json.dumps(data))
        job = c.post("/api/media", json={"path": str(sample_video)}).json()
        assert job["job_id"] is not None
        assert wait_done(c, mid)[0]["status"] == "done"
        t = c.get(f"/api/transcripts/{mid}").json()
        assert t["segments"][0]["words"][0]["text"] == "RESUMED"   # chunk 0 reused, not redone


def test_errors(sample_audio, tmp_path):
    with TestClient(app) as c:
        assert c.post("/api/media", json={"path": "/nope.mp4"}).status_code == 404
        bad = tmp_path / "bad.mp4"
        bad.write_text("not a video")
        assert c.post("/api/media", json={"path": str(bad)}).status_code == 400
        r = c.post("/api/media", json={"path": str(sample_audio)}).json()
        assert r["media"]["has_video"] is False
        wait_done(c, r["job_id"])
        r2 = c.post("/api/clips", json={"media_id": r["media"]["media_id"], "start": 1, "end": 2,
                                         "kind": "video", "out_path": str(tmp_path / "v")})
        assert r2.status_code == 400 and "no video" in r2.json()["detail"]
        assert c.get("/api/transcripts/unknown").status_code == 404
        assert c.get("/api/jobs/unknown").status_code == 404
