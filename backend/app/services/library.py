"""The Collection: every file the user imported, saved in LIBRARY_FILE.

Importing only probes the file (length, video or not); transcription is queued separately.
Status is worked out live from the cache and the job queue, never stored here.
"""
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from app import config
from app.models import Job, JobStatus, LibraryItem, MediaInfo
from app.services import jobs, store
from app.services.media import MediaError, probe

MEDIA_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts", ".m2ts", ".ts", ".wmv", ".mpg",
              ".mpeg", ".3gp", ".flv", ".mxf", ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus"}

_lock = threading.RLock()


def _load() -> dict:
    with _lock:
        if config.LIBRARY_FILE.exists():
            return store.read_json(config.LIBRARY_FILE)
        # first run with a Collection: adopt every file opened before (they're cached already)
        items = {}
        if config.JOBS_DIR.exists():
            for f in config.JOBS_DIR.glob("*/info.json"):
                try:
                    info = MediaInfo.model_validate_json(f.read_text())
                except ValueError:
                    continue
                items[info.media_id] = _entry(info, f.stat().st_mtime)
        data = {"items": items}
        _save(data)
        return data


def _save(data: dict) -> None:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    store.write_json(config.LIBRARY_FILE, data)
    store.changed()                       # the open case autosaves


def entries() -> dict:
    """{media_id: {"media": MediaInfo dict, "added_at": float}} for the open case."""
    return _load()["items"]


def replace_all(items: dict) -> None:
    """Swap in another case's Collection (or an empty one for New Case)."""
    with _lock:
        _save({"items": items})
    for mid, e in items.items():
        store.write_json(store.media_dir(mid) / "info.json", e["media"])


def set_path(media_id: str, path: str) -> None:
    """The file was found somewhere else (moved footage): point the Collection and cache at it."""
    with _lock:
        data = _load()
        e = data["items"].get(media_id)
        if not e:
            return
        e["media"]["path"] = path
        _save(data)
    store.write_json(store.media_dir(media_id) / "info.json", e["media"])
    f = store.media_dir(media_id) / "media.json"
    if f.exists():
        m = store.read_json(f)
        m["media"]["path"] = path
        store.write_json(f, m)


def locate(folder: str, only: list[str] | None = None) -> dict:
    """Reconnect missing files: look in `folder` (and its subfolders) for files with the same
    name and size."""
    root = Path(folder).expanduser()
    if not root.is_dir():
        return {"found": 0, "still_missing": len([i for i in items() if i.missing])}
    missing = {i.media_id: i for i in items() if i.missing and (only is None or i.media_id in only)}
    by_name: dict[str, list[Path]] = {}
    for dirpath, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for n in names:
            by_name.setdefault(n.lower(), []).append(Path(dirpath) / n)
    found = 0
    for mid, it in missing.items():
        size = _load()["items"][mid].get("size")
        for cand in by_name.get(it.name.lower(), []):
            try:
                if size is None or cand.stat().st_size == size:
                    set_path(mid, str(cand))
                    found += 1
                    break
            except OSError:
                continue
    return {"found": found, "still_missing": len([i for i in items() if i.missing])}


def _entry(info: MediaInfo, added_at: float | None = None) -> dict:
    try:
        size = Path(info.path).stat().st_size     # used to recognise the file if it moves
    except OSError:
        size = None
    return {"media": info.model_dump(), "added_at": added_at or time.time(), "size": size}


def add(info: MediaInfo) -> bool:
    """Add one probed file. Returns False if it was already in the Collection."""
    with _lock:
        data = _load()
        if info.media_id in data["items"]:
            return False
        data["items"][info.media_id] = _entry(info)
        _save(data)
    store.write_json(store.media_dir(info.media_id) / "info.json", info.model_dump())
    return True


def remove(media_id: str) -> bool:
    """Take a file out of the Collection (never deletes the file; keeps its cached transcript)."""
    jobs.cancel(media_id)
    with _lock:
        data = _load()
        if data["items"].pop(media_id, None) is None:
            return False
        _save(data)
    return True


def set_camera(ids: list[str], camera: str | None) -> int:
    """Set (or clear) the Bodyworn Camera # of these videos. Returns how many were in the Collection."""
    known = _load()["items"]
    n = 0
    for mid in ids:
        if mid in known:
            store.set_camera(mid, camera)
            n += 1
    return n


def get_info(media_id: str) -> MediaInfo | None:
    e = _load()["items"].get(media_id)
    return MediaInfo(**e["media"]) if e else None


def ids() -> list[str]:
    return list(_load()["items"])


def _expand(paths: list[str]) -> tuple[list[Path], list[dict]]:
    files, failed = [], []
    for raw in paths:
        p = Path(raw).expanduser()
        if p.is_dir():
            for root, dirs, names in os.walk(p):
                dirs[:] = sorted(d for d in dirs if not d.startswith("."))
                files += [Path(root) / n for n in sorted(names)
                          if not n.startswith(".") and Path(n).suffix.lower() in MEDIA_EXTS]
        elif p.is_file():
            files.append(p)
        else:
            failed.append({"path": raw, "error": "Not found"})
    return files, failed


def import_paths(paths: list[str]) -> dict:
    """Import files and folders (folders include all their subfolders)."""
    files, failed = _expand(paths)

    def one(f: Path):
        try:
            return f, probe(f), None
        except MediaError as e:
            return f, None, str(e)
        except Exception as e:  # noqa: BLE001
            return f, None, f"{type(e).__name__}: {e}"

    added = skipped = 0
    with ThreadPoolExecutor(4) as ex:
        for f, info, err in ex.map(one, files):
            if err:
                failed.append({"path": str(f), "error": err})
            elif add(info):
                added += 1
            else:
                skipped += 1
    return {"added": added, "skipped": skipped, "failed": failed}


def _status(mid: str, q: dict) -> tuple[str, float, str | None]:
    if store.transcript_path(mid).exists():
        return "done", 1.0, None
    job: Job | None = jobs.get(mid)
    if mid == q["current"]:
        return "processing", job.progress if job else 0.0, None
    if mid in q["pending"]:
        return "queued", 0.0, None
    if job and job.status == JobStatus.error:
        return "error", job.progress, job.error
    return "new", 0.0, None


def items() -> list[LibraryItem]:
    """Every file, shortest first, with its live status."""
    q = jobs.queue_state()
    out = []
    for mid, e in _load()["items"].items():
        info = MediaInfo(**e["media"])
        status, progress, error = _status(mid, q)
        out.append(LibraryItem(media_id=mid, path=info.path, name=Path(info.path).name, duration=info.duration,
                               has_video=info.has_video, added_at=e["added_at"], status=status,
                               progress=progress, error=error, missing=not Path(info.path).is_file(),
                               camera=store.camera(mid)))
    out.sort(key=lambda i: (i.duration, i.name.lower()))
    return out
