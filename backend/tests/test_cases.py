"""Cases: save (then autosave), new, open, reopen after restart, portability (case + footage moved
together; cache wiped as on another computer), Locate… for moved files, newer transcript wins,
Transcribe again."""
import json
import os
import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.services import cases, search as search_mod
from tests.test_collection import make_audio, wait_for, library


@pytest.fixture
def env(tmp_path, monkeypatch):
    data = tmp_path / "data"
    for name, value in {"DATA_DIR": data, "JOBS_DIR": data / "jobs", "LIBRARY_FILE": data / "library.json",
                        "QUEUE_FILE": data / "queue.json", "SEARCH_CACHE": data / "search-index.json"}.items():
        monkeypatch.setattr(config, name, value)
    monkeypatch.setattr(cases, "AUTOSAVE_DELAY_S", 0.2)
    search_mod._docs.clear()
    monkeypatch.setattr(search_mod, "_disk_loaded", False)
    case_dir = tmp_path / "Case 118"
    make_audio(case_dir / "footage" / "a.m4a", 8)
    make_audio(case_dir / "footage" / "b.m4a", 12)
    return tmp_path, case_dir


def statuses(c):
    return {i["name"]: i["status"] for i in library(c)["items"]}


def read_case(p: Path) -> dict:
    return json.loads(p.read_text())


def wait_file(p: Path, cond, timeout=10):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            d = read_case(p)
            if cond(d):
                return d
        except (OSError, ValueError):
            pass
        time.sleep(0.1)
    raise TimeoutError(p)


def build_case(c, case_dir):
    """Import the footage, transcribe it, rename a speaker, save as Case 118.case."""
    c.post("/api/library/import", json={"paths": [str(case_dir / "footage")]})
    ids = [i["media_id"] for i in library(c)["items"]]
    c.post("/api/queue", json={"ids": ids})
    wait_for(c, lambda l: all(i["status"] == "done" for i in l["items"]))
    sp = c.get(f"/api/transcripts/{ids[0]}").json()["speakers"][0]["id"]
    c.patch(f"/api/transcripts/{ids[0]}/speakers", json={"op": "rename", "speaker_id": sp, "name": "Officer"})
    info = c.post("/api/case/save", json={"path": str(case_dir / "Case 118"), "ui": {"tab": "video", "open": ids[0]}}).json()
    return ids, info


def test_save_autosave_new_open_restart(env):
    tmp, case_dir = env
    case_file = case_dir / "Case 118.case"
    with TestClient(app) as c:
        info = c.get("/api/case").json()
        assert info["untitled"] and info["name"] == "Untitled case" and info["file_count"] == 0
        assert c.post("/api/case/save", json={}).status_code == 400          # untitled: needs a path

        ids, info = build_case(c, case_dir)
        assert info["path"] == str(case_file) and info["name"] == "Case 118" and not info["untitled"]
        d = read_case(case_file)
        assert d["format"] == "transcript-editor-case" and d["version"] == 1
        assert {f["rel_path"] for f in d["files"]} == {os.path.join("footage", "a.m4a"), os.path.join("footage", "b.m4a")}
        assert set(d["transcripts"]) == set(ids) and d["ui"] == {"tab": "video", "open": ids[0]}
        assert d["transcripts"][ids[0]]["transcript"]["speakers"][0]["name"] == "Officer"

        # autosave: app state, a newly imported file, a speaker rename
        c.post("/api/case/state", json={"ui": {"tab": "collection", "query": "dog"}})
        wait_file(case_file, lambda d: d["ui"] == {"tab": "collection", "query": "dog"})
        extra = make_audio(case_dir / "footage" / "c.m4a", 5)
        c.post("/api/library/import", json={"paths": [str(extra)]})
        wait_file(case_file, lambda d: len(d["files"]) == 3)
        sp = c.get(f"/api/transcripts/{ids[1]}").json()["speakers"][0]["id"]
        c.patch(f"/api/transcripts/{ids[1]}/speakers", json={"op": "rename", "speaker_id": sp, "name": "Driver"})
        wait_file(case_file, lambda d: d["transcripts"][ids[1]]["transcript"]["speakers"][0]["name"] == "Driver")

        # New Case: empty and untitled; Case 118 is in Open Recent
        info = c.post("/api/case/new").json()
        assert info["untitled"] and info["file_count"] == 0 and info["ui"] == {}
        assert info["recent"] == [{"path": str(case_file), "name": "Case 118"}]
        assert library(c)["items"] == []
        other = make_audio(tmp / "elsewhere" / "z.m4a", 4)
        c.post("/api/library/import", json={"paths": [str(other)]})
        assert read_case(case_file)["ui"] == {"tab": "collection", "query": "dog"}   # untouched by the new case

        # Open Case 118 again: Collection, statuses and app state are back
        info = c.post("/api/case/open", json={"path": str(case_file)}).json()
        assert info["name"] == "Case 118" and info["ui"] == {"tab": "collection", "query": "dog"}
        assert statuses(c) == {"a.m4a": "done", "b.m4a": "done", "c.m4a": "new"}
        assert len(c.get("/api/search", params={"q": "lazy dog"}).json()["results"]) == 2   # search: this case only

    # restart: the same case reopens with its state
    with TestClient(app) as c:
        info = c.get("/api/case").json()
        assert info["path"] == str(case_file) and info["ui"] == {"tab": "collection", "query": "dog"}
        assert statuses(c) == {"a.m4a": "done", "b.m4a": "done", "c.m4a": "new"}


def test_portable_and_locate(env):
    tmp, case_dir = env
    with TestClient(app) as c:
        ids, _ = build_case(c, case_dir)
        c.post("/api/case/new")

    # "another computer": the case folder (case file + footage) moved, the cache gone
    moved = tmp / "USB drive" / "Case 118"
    shutil.move(str(case_dir), str(moved))
    shutil.rmtree(config.DATA_DIR)
    search_mod._docs.clear()
    search_mod._disk_loaded = False
    with TestClient(app) as c:
        info = c.post("/api/case/open", json={"path": str(moved / "Case 118.case")}).json()
        assert info["file_count"] == 2
        items = library(c)["items"]
        assert all(not i["missing"] and i["path"].startswith(str(moved)) for i in items)
        assert all(i["status"] == "done" for i in items)                     # transcripts came with the case
        t = c.get(f"/api/transcripts/{ids[0]}").json()
        assert t["speakers"][0]["name"] == "Officer"                         # speaker names too
        pk = c.get(f"/api/media/{ids[0]}/peaks")                              # waveform rebuilt from the file
        assert pk.status_code == 200 and len(pk.json()["data"]) > 100
        r = c.post("/api/media", json={"path": items[0]["path"], "media_id": items[0]["media_id"]}).json()
        assert r["job_id"] is None                                            # opens without transcribing again
        assert len(c.get("/api/search", params={"q": "lazy dog"}).json()["results"]) == 2

        # footage moved on its own (case file stays): missing until Locate… finds it
        c.post("/api/case/save", json={})
        shutil.move(str(moved / "footage"), str(tmp / "new place"))
        c.post("/api/case/open", json={"path": str(moved / "Case 118.case")})
        assert all(i["missing"] for i in library(c)["items"])
        r = c.post("/api/library/locate", json={"folder": str(tmp / "nowhere")}).json()
        assert r == {"found": 0, "still_missing": 2}
        r = c.post("/api/library/locate", json={"folder": str(tmp)}).json()
        assert r == {"found": 2, "still_missing": 0}
        assert all(i["path"].startswith(str(tmp / "new place")) for i in library(c)["items"])
        assert c.post("/api/media", json={"path": library(c)["items"][0]["path"],
                                          "media_id": library(c)["items"][0]["media_id"]}).json()["job_id"] is None


def test_newer_transcript_wins_and_transcribe_again(env):
    tmp, case_dir = env
    case_file = case_dir / "Case 118.case"
    with TestClient(app) as c:
        ids, _ = build_case(c, case_dir)
        c.post("/api/case/new")
        # a later edit made outside this case (same file in another case): the cache is newer
        sp = c.get(f"/api/transcripts/{ids[0]}").json()["speakers"][0]["id"]
        time.sleep(0.05)
        c.patch(f"/api/transcripts/{ids[0]}/speakers", json={"op": "rename", "speaker_id": sp, "name": "Sgt. Lee"})
        c.post("/api/case/open", json={"path": str(case_file)})
        assert c.get(f"/api/transcripts/{ids[0]}").json()["speakers"][0]["name"] == "Sgt. Lee"
        wait_file(case_file, lambda d: d["transcripts"][ids[0]]["transcript"]["speakers"][0]["name"] == "Sgt. Lee")

        # Transcribe again replaces the transcript (speaker names reset)
        q = c.post("/api/queue", json={"ids": [ids[0]], "force": True}).json()
        assert ids[0] in ([q["current"]] + q["pending"])
        wait_for(c, lambda l: l["queue"]["current"] is None and not l["queue"]["pending"]
                 and all(i["status"] == "done" for i in l["items"]))
        assert c.get(f"/api/transcripts/{ids[0]}").json()["speakers"][0]["name"].startswith("Speaker")
        # without force, done files are skipped
        assert c.post("/api/queue", json={"ids": ids}).json()["pending"] == []


def test_bad_case_files(env):
    tmp, _ = env
    bad = tmp / "notes.case"
    bad.write_text("hello")
    other = tmp / "other.case"
    other.write_text(json.dumps({"format": "something-else"}))
    newer = tmp / "newer.case"
    newer.write_text(json.dumps({"format": "transcript-editor-case", "version": 99}))
    with TestClient(app) as c:
        assert "isn't a readable case file" in c.post("/api/case/open", json={"path": str(bad)}).json()["detail"]
        assert "isn't a case file" in c.post("/api/case/open", json={"path": str(other)}).json()["detail"]
        assert "newer version" in c.post("/api/case/open", json={"path": str(newer)}).json()["detail"]
        assert c.post("/api/case/open", json={"path": str(tmp / "missing.case")}).status_code == 400
        assert c.get("/api/case").json()["untitled"]
