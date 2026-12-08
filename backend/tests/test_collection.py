"""Collection: import (files + folders), queue (shortest first, opened-first, cancel, restore after
restart), search across transcripts (phrases, comma = every term, partial matches, context)."""
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.services import search as search_mod


def make_audio(path: Path, seconds: float) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300",
                    "-t", str(seconds), "-c:a", "aac", str(path)], check=True)
    return path


@pytest.fixture
def fresh(tmp_path, monkeypatch):
    """Own data folder per test, so the Collection starts empty."""
    data = tmp_path / "data"
    for name, value in {"DATA_DIR": data, "JOBS_DIR": data / "jobs", "LIBRARY_FILE": data / "library.json",
                        "QUEUE_FILE": data / "queue.json", "SEARCH_CACHE": data / "search-index.json"}.items():
        monkeypatch.setattr(config, name, value)
    search_mod._docs.clear()
    monkeypatch.setattr(search_mod, "_disk_loaded", False)
    return tmp_path


@pytest.fixture
def folder(fresh):
    """A folder with three recordings (one in a subfolder) and a file that isn't media."""
    root = fresh / "case files"
    make_audio(root / "long one.m4a", 24)
    make_audio(root / "short.m4a", 6)
    make_audio(root / "sub" / "medium.m4a", 14)
    (root / "notes.txt").write_text("not media")
    return root


def library(c):
    r = c.get("/api/library")
    assert r.status_code == 200, r.text
    return r.json()


def wait_for(c, cond, timeout=60):
    t0 = time.time()
    while time.time() - t0 < timeout:
        lib = library(c)
        if cond(lib):
            return lib
        time.sleep(0.1)
    raise TimeoutError(lib)


def test_import_queue_search(folder):
    with TestClient(app) as c:
        r = c.post("/api/library/import", json={"paths": [str(folder)]}).json()
        assert (r["added"], r["skipped"], r["failed"]) == (3, 0, [])
        r = c.post("/api/library/import", json={"paths": [str(folder), str(folder / "nope.mp4")]}).json()
        assert r["added"] == 0 and r["skipped"] == 3 and r["failed"][0]["error"] == "Not found"

        lib = library(c)
        assert [i["name"] for i in lib["items"]] == ["short.m4a", "medium.m4a", "long one.m4a"]   # shortest first
        assert {i["status"] for i in lib["items"]} == {"new"} and lib["queue"]["current"] is None
        ids = [i["media_id"] for i in lib["items"]]

        # nothing transcribed yet: search says so
        s = c.get("/api/search", params={"q": "lazy dog"}).json()
        assert s["searched"] == 0 and s["not_searched"] == 3 and s["results"] == []

        # Transcribe All, given longest first: runs shortest first
        q = c.post("/api/queue", json={"ids": list(reversed(ids))}).json()
        assert ([q["current"]] if q["current"] else []) + q["pending"] == ids
        assert q["eta_seconds"] is not None
        lib = wait_for(c, lambda l: all(i["status"] == "done" for i in l["items"]))
        assert lib["queue"] == {"current": None, "pending": [], "progress": 0.0, "eta_seconds": None}

        # search
        s = c.get("/api/search", params={"q": "lazy dog"}).json()
        assert s["terms"] == ["lazy dog"] and s["searched"] == 3 and s["not_searched"] == 0
        assert len(s["results"]) == 3 and s["partial"] == []
        texts = {mid: [w["text"] for seg in c.get(f"/api/transcripts/{mid}").json()["segments"] for w in seg["words"]]
                 for mid in ids}
        for h in s["results"]:
            words = [w.strip(".,").lower() for w in texts[h["media_id"]]]
            expected = sum(1 for k in range(len(words) - 1) if words[k:k + 2] == ["lazy", "dog"])
            assert h["counts"] == [expected] and expected > 0
            assert h["match"].lower().startswith("lazy dog") and h["before"] and h["after"]
        assert [h["name"] for h in s["results"]][0] == "long one.m4a"   # most matches first

        # case and punctuation ignored; words must be in order and whole
        assert c.get("/api/search", params={"q": "LAZY Dog!"}).json()["results"][0]["counts"] == \
            s["results"][0]["counts"]
        assert c.get("/api/search", params={"q": "dog lazy"}).json()["results"] == []
        assert c.get("/api/search", params={"q": "laz"}).json()["results"] == []

        # comma = every term must be there; videos with only some of them are partial matches
        both = c.get("/api/search", params={"q": "lazy dog, camera"}).json()
        assert both["terms"] == ["lazy dog", "camera"] and len(both["results"]) == 3
        assert all(len(h["counts"]) == 2 and all(h["counts"]) for h in both["results"])
        some = c.get("/api/search", params={"q": "lazy dog, zebra"}).json()
        assert some["results"] == [] and len(some["partial"]) == 3
        assert all(h["counts"][0] > 0 and h["counts"][1] == 0 for h in some["partial"])
        assert c.get("/api/search", params={"q": " , "}).json()["terms"] == []

        # expanding a result: every instance in that file, in time order, with times and speakers
        long_id = next(h["media_id"] for h in both["results"] if h["name"] == "long one.m4a")
        hit = next(h for h in both["results"] if h["media_id"] == long_id)
        inst = c.get(f"/api/search/{long_id}", params={"q": "lazy dog, camera"}).json()
        assert inst["terms"] == ["lazy dog", "camera"]
        xs = inst["instances"]
        assert len(xs) == sum(hit["counts"])
        assert [x["start"] for x in xs] == sorted(x["start"] for x in xs)
        assert {x["term"] for x in xs} == {0, 1} and all(x["end"] > x["start"] for x in xs)
        t_words = [w for seg in c.get(f"/api/transcripts/{long_id}").json()["segments"] for w in seg["words"]]
        for x in xs:
            assert t_words[x["word"]]["start"] == x["start"]
            assert x["match"].lower().strip(".,") .startswith(["lazy", "camera"][x["term"]])
            assert x["speaker"].startswith("Speaker")
        assert c.get(f"/api/search/{ids[0]}x", params={"q": "dog"}).status_code == 404

        # a new, untranscribed file is counted as not searched
        extra = make_audio(folder.parent / "later.m4a", 4)
        c.post("/api/library/import", json={"paths": [str(extra)]})
        s = c.get("/api/search", params={"q": "camera"}).json()
        assert s["searched"] == 3 and s["not_searched"] == 1

        # remove: gone from the Collection, the file itself is untouched
        assert c.delete(f"/api/library/{ids[0]}").status_code == 200
        assert ids[0] not in [i["media_id"] for i in library(c)["items"]]
        assert (folder / "short.m4a").exists()
        assert c.delete(f"/api/library/{ids[0]}").status_code == 404

    # the search index is cached on disk and reused after a restart
    assert config.SEARCH_CACHE.exists()
    search_mod._docs.clear()
    search_mod._disk_loaded = False
    with TestClient(app) as c:
        assert len(c.get("/api/search", params={"q": "camera"}).json()["results"]) == 2


def test_cancel_open_first_and_restore(folder, monkeypatch):
    monkeypatch.setenv("TE_FAKE_DELAY", "1.5")          # each chunk "takes" 1.5 s
    with TestClient(app) as c:
        c.post("/api/library/import", json={"paths": [str(folder)]})
        ids = [i["media_id"] for i in library(c)["items"]]          # short, medium, long
        short, medium, long_ = ids
        c.post("/api/queue", json={"ids": [medium, long_]})
        lib = wait_for(c, lambda l: l["queue"]["current"] == medium)
        assert lib["queue"]["pending"] == [long_]
        st = {i["media_id"]: i["status"] for i in lib["items"]}
        assert st == {short: "new", medium: "processing", long_: "queued"}

        # opening a file in the Video tab puts it ahead of the Collection's queue
        r = c.post("/api/media", json={"path": str(folder / "short.m4a")}).json()
        assert r["job_id"] == short
        assert library(c)["queue"]["pending"] == [short, long_]

        # cancel a queued one and the running one
        assert c.delete(f"/api/queue/{long_}").status_code == 200
        assert c.delete(f"/api/queue/{medium}").status_code == 200
        lib = wait_for(c, lambda l: l["queue"]["current"] in (None, short))
        st = {i["media_id"]: i["status"] for i in lib["items"]}
        assert st[long_] == "new" and st[medium] == "new"
        assert c.get(f"/api/jobs/{medium}").json()["status"] == "cancelled"
        assert c.delete(f"/api/queue/{long_}").status_code == 404
        wait_for(c, lambda l: l["queue"]["current"] is None and not l["queue"]["pending"])

        # queue one, then quit while it's running…
        c.post("/api/queue", json={"ids": [long_]})
        wait_for(c, lambda l: l["queue"]["current"] == long_)
    # …and it carries on after a restart
    monkeypatch.setenv("TE_FAKE_DELAY", "0")
    with TestClient(app) as c:
        lib = library(c)
        assert long_ in ([lib["queue"]["current"]] + lib["queue"]["pending"])
        lib = wait_for(c, lambda l: {i["media_id"]: i["status"] for i in l["items"]}[long_] == "done")
        # the cancelled one resumes too when queued again
        c.post("/api/queue", json={"ids": [medium]})
        wait_for(c, lambda l: {i["media_id"]: i["status"] for i in l["items"]}[medium] == "done")


def test_existing_cache_is_adopted(fresh, monkeypatch):
    """Files opened before the Collection existed show up in it, already done."""
    f = make_audio(fresh / "old.m4a", 5)
    with TestClient(app) as c:
        mid = c.post("/api/media", json={"path": str(f)}).json()["media"]["media_id"]
        wait_for(c, lambda l: l["items"] and l["items"][0]["status"] == "done")
    config.LIBRARY_FILE.unlink()          # as if upgrading from a version without a Collection
    with TestClient(app) as c:
        items = library(c)["items"]
        assert [(i["media_id"], i["status"]) for i in items] == [(mid, "done")]
        f.unlink()
        assert library(c)["items"][0]["missing"] is True
        assert c.post("/api/queue", json={"ids": [mid]}).json()["pending"] == []
