"""On-disk layout for one media file: JOBS_DIR/<media_id>/…"""
import json
import os
import tempfile
import time
from pathlib import Path

from app import config
from app.models import Transcript


def media_dir(media_id: str) -> Path:
    d = config.JOBS_DIR / media_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def wav_path(media_id: str) -> Path:
    return media_dir(media_id) / "audio.wav"


def chunks_dir(media_id: str) -> Path:
    d = media_dir(media_id) / "chunks"
    d.mkdir(exist_ok=True)
    return d


def write_json(path: Path, data) -> None:
    """Atomic write, so a crash never leaves a half-written file."""
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def read_json(path: Path):
    return json.loads(path.read_text())


def transcript_path(media_id: str) -> Path:
    return media_dir(media_id) / "transcript.json"


def load_transcript(media_id: str) -> Transcript | None:
    p = transcript_path(media_id)
    return Transcript.model_validate_json(p.read_text()) if p.exists() else None


# ── per-video details the user types in (Bodyworn Camera #): belong to the video, in every case ──

_meta_cache: dict[str, tuple[float, dict]] = {}


def meta_path(media_id: str) -> Path:
    return media_dir(media_id) / "meta.json"


def load_meta(media_id: str) -> dict:
    """{"camera": str | None, "updated_at": float}; empty if nothing was ever set."""
    p = config.JOBS_DIR / media_id / "meta.json"
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return {}
    c = _meta_cache.get(media_id)
    if not c or c[0] != mtime:
        try:
            c = (mtime, read_json(p))
        except (OSError, ValueError):
            return {}
        _meta_cache[media_id] = c
    return c[1]


def write_meta(media_id: str, meta: dict) -> None:
    write_json(meta_path(media_id), meta)
    _meta_cache.pop(media_id, None)


def set_camera(media_id: str, camera: str | None) -> None:
    camera = " ".join((camera or "").split())[:80] or None
    write_meta(media_id, {**load_meta(media_id), "camera": camera, "updated_at": time.time()})
    changed()


def camera(media_id: str) -> str | None:
    return load_meta(media_id).get("camera")


_listeners: list = []


def on_change(fn) -> None:
    """Call fn() whenever a transcript is saved (used by cases to autosave)."""
    _listeners.append(fn)


def changed() -> None:
    for fn in _listeners:
        fn()


def save_transcript(t: Transcript) -> None:
    write_json(transcript_path(t.media_id), t.model_dump())
    changed()
