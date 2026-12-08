"""Bodyworn Camera #: set/clear (one or many), belongs to the video (same in every case), saved in
and restored from the case file, searchable (also before transcription), in export headers."""
import shutil

from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.services import search as search_mod
from tests.test_cases import env, read_case  # noqa: F401  (fixture)
from tests.test_collection import library, wait_for


def cams(c):
    return {i["name"]: i["camera"] for i in library(c)["items"]}


def names(hits):
    return sorted(h["name"] for h in hits)


def test_camera_number(env):  # noqa: F811
    tmp, case_dir = env
    case_file = case_dir / "Case 118.case"
    with TestClient(app) as c:
        c.post("/api/library/import", json={"paths": [str(case_dir / "footage")]})
        ids = {i["name"]: i["media_id"] for i in library(c)["items"]}
        a, b = ids["a.m4a"], ids["b.m4a"]
        assert cams(c) == {"a.m4a": None, "b.m4a": None}

        # many at once, then one changed, one cleared; extra spaces tidied
        assert c.post("/api/library/camera", json={"ids": [a, b], "camera": "  BWC-1142 "}).json() == {"updated": 2}
        assert cams(c) == {"a.m4a": "BWC-1142", "b.m4a": "BWC-1142"}
        c.post("/api/library/camera", json={"ids": [b], "camera": "X 81234567"})
        c.post("/api/library/camera", json={"ids": [b], "camera": ""})
        assert cams(c) == {"a.m4a": "BWC-1142", "b.m4a": None}

        # search by camera # before anything is transcribed; punctuation, case and spaces don't matter
        for q in ("BWC-1142", "bwc 1142", "bwc1142"):
            r = c.get("/api/search", params={"q": q}).json()
            assert names(r["results"]) == ["a.m4a"] and r["results"][0]["camera_terms"] == [True], q
        assert c.get("/api/search", params={"q": "1142"}).json()["results"] == []       # whole number only

        # with transcripts: camera # combined with words
        c.post("/api/queue", json={"ids": [a, b]})
        wait_for(c, lambda l: all(i["status"] == "done" for i in l["items"]))
        r = c.get("/api/search", params={"q": "BWC-1142, lazy dog"}).json()
        assert names(r["results"]) == ["a.m4a"] and names(r["partial"]) == ["b.m4a"]
        hit = r["results"][0]
        assert hit["camera"] == "BWC-1142" and hit["camera_terms"] == [True, False] and hit["counts"][1] > 0

        # export headers
        for fmt in ("txt", "pdf"):
            assert c.post("/api/exports", json={"media_id": a, "format": fmt, "out_path": str(tmp / "t")}).status_code == 200
        assert (tmp / "t.txt").read_text().startswith("Bodyworn Camera # BWC-1142")
        assert c.post("/api/exports", json={"media_id": a, "format": "docx", "out_path": str(tmp / "t")}).status_code == 422
        r = c.post("/api/clips", json={"media_id": a, "start": 1, "end": 3, "kind": "audio", "transcript": True,
                                        "out_path": str(tmp / "clip")})
        assert r.status_code == 200 and r.json()["files"][1].endswith(".pdf")

        # saved in the case; per video: the same in another case
        c.post("/api/case/save", json={"path": str(case_file)})
        assert {f["media_id"]: f["meta"].get("camera") for f in read_case(case_file)["files"]} == {a: "BWC-1142", b: None}
        c.post("/api/case/new")
        c.post("/api/library/import", json={"paths": [str(case_dir / "footage" / "a.m4a")]})
        assert cams(c) == {"a.m4a": "BWC-1142"}
        c.post("/api/library/camera", json={"ids": [a], "camera": "BWC-2000"})       # changed in the other case
        c.post("/api/case/open", json={"path": str(case_file)})
        assert cams(c)["a.m4a"] == "BWC-2000"                                         # newer wins
        c.post("/api/case/save", json={})

    # another computer: cache wiped, the case brings the camera numbers back
    shutil.rmtree(config.DATA_DIR)
    search_mod._docs.clear()
    search_mod._disk_loaded = False
    with TestClient(app) as c:
        c.post("/api/case/open", json={"path": str(case_file)})
        assert cams(c) == {"a.m4a": "BWC-2000", "b.m4a": None}
        assert names(c.get("/api/search", params={"q": "BWC-2000"}).json()["results"]) == ["a.m4a"]
