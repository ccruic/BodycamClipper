"""Cases: one set of footage plus everything about how it was left.

The open case's Collection is library.json (the working copy). A saved case also lives in a
`.case` file chosen by the user, which holds:
  - the files, with paths relative to the case file (moving the case together with its footage
    keeps working) plus the absolute path as a fallback;
  - the app's "where you left it" state (`ui`: opaque to the engine, owned by the app);
  - each video's details (Bodyworn Camera #), newer wins as for transcripts;
  - a copy of every transcript, so the case opens on another computer (or after the cache was
    cleared) without transcribing again. When both have a copy, the newer one wins.

Once saved, the case autosaves: anything that changes it (Collection, transcripts, speaker
names, app state) marks it dirty and a background thread writes it a moment later.
session.json remembers the open case, its app state and the recent cases, so the app reopens
where it was, including an untitled case.
"""
import json
import logging
import os
import threading
import time
from pathlib import Path

from app import config
from app.services import library, store

log = logging.getLogger("engine.cases")

FORMAT = "transcript-editor-case"
VERSION = 1
SESSION = lambda: config.DATA_DIR / "session.json"   # noqa: E731
AUTOSAVE_DELAY_S = float(os.getenv("TE_AUTOSAVE_DELAY", "2"))
MAX_RECENT = 10

_lock = threading.RLock()
_dirty = False
_last_change = 0.0
_suspend = 0          # >0 while opening/creating (their own writes aren't user changes)
_writer: threading.Thread | None = None
_stop = threading.Event()
_tcache: dict[str, tuple[float, str]] = {}   # media_id -> (mtime, transcript json text)


class CaseError(Exception):
    pass


# ── session ──────────────────────────────────────────────────────────────────

def _session() -> dict:
    try:
        return json.loads(SESSION().read_text())
    except (OSError, ValueError):
        return {"path": None, "ui": {}, "recent": []}


def _write_session(s: dict) -> None:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    store.write_json(SESSION(), s)


def _name(path: str | None) -> str:
    return Path(path).stem if path else "Untitled case"


def info() -> dict:
    s = _session()
    path = s.get("path")
    if path and not Path(path).exists():
        path = None   # case file deleted/moved: carry on as untitled (the working copy is intact)
    recent = [p for p in s.get("recent", []) if Path(p).exists() and p != path]
    return {"path": path, "name": _name(path), "untitled": path is None, "ui": s.get("ui", {}),
            "recent": [{"path": p, "name": _name(p)} for p in recent], "file_count": len(library.entries())}


def _remember(path: str | None, ui: dict | None = None) -> None:
    s = _session()
    s["path"] = path
    if ui is not None:
        s["ui"] = ui
    if path:
        s["recent"] = [path] + [p for p in s.get("recent", []) if p != path][: MAX_RECENT - 1]
    _write_session(s)


def set_ui(ui: dict) -> None:
    """The app's 'where you left it' state changed."""
    s = _session()
    if s.get("ui") == ui:
        return
    s["ui"] = ui
    _write_session(s)
    _touch()


# ── autosave ─────────────────────────────────────────────────────────────────

def _touch() -> None:
    global _dirty, _last_change
    if _suspend:
        return
    with _lock:
        _dirty = True
        _last_change = time.monotonic()


def start() -> None:
    global _writer
    if _touch not in store._listeners:
        store.on_change(_touch)
    _stop.clear()
    if _writer is None or not _writer.is_alive():
        _writer = threading.Thread(target=_autosave_loop, name="case-autosave", daemon=True)
        _writer.start()


def stop() -> None:
    flush()
    _stop.set()


def _autosave_loop() -> None:
    while not _stop.wait(0.5):
        with _lock:
            due = _dirty and time.monotonic() - _last_change >= AUTOSAVE_DELAY_S
        if due:
            try:
                flush()
            except Exception:  # noqa: BLE001 — keep autosaving; the app shows the error on next save
                log.exception("autosave failed")


def flush() -> None:
    """Write the open case now if it has unsaved changes (and a file)."""
    global _dirty
    with _lock:
        if not _dirty:
            return
        path = info()["path"]
        if path:
            _write_case(path, _session().get("ui", {}))
        _dirty = False


# ── writing / reading case files ─────────────────────────────────────────────

def _transcript_text(mid: str) -> tuple[float, str] | None:
    p = store.transcript_path(mid)
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return None
    c = _tcache.get(mid)
    if not c or c[0] != mtime:
        c = (mtime, p.read_text())
        _tcache[mid] = c
    return c


def _write_case(path: str, ui: dict) -> None:
    case_dir = Path(path).parent
    files, tparts = [], []
    for mid, e in library.entries().items():
        abs_path = e["media"]["path"]
        try:
            rel = os.path.relpath(abs_path, case_dir)
        except ValueError:          # other drive (Windows)
            rel = None
        files.append({"media_id": mid, "rel_path": rel, "abs_path": abs_path, "size": e.get("size"),
                      "added_at": e["added_at"], "media": e["media"], "meta": store.load_meta(mid)})
        t = _transcript_text(mid)
        if t:
            tparts.append(f'{json.dumps(mid)}: {{"mtime": {t[0]!r}, "transcript": {t[1]}}}')
    head = json.dumps({"format": FORMAT, "version": VERSION, "saved_at": time.time(), "files": files, "ui": ui},
                      indent=1)
    # transcripts are spliced in as raw text (no re-encoding of megabytes on every autosave)
    text = head[:-2] + ',\n "transcripts": {' + ",\n".join(tparts) + "}\n}"
    tmp = Path(path).with_name(Path(path).name + ".saving")
    tmp.write_text(text)
    os.replace(tmp, path)


def save(path: str | None, ui: dict | None) -> dict:
    """Save Case. `path` is given the first time (the user picked it); afterwards autosave keeps it
    up to date. Raises CaseError if the file can't be written."""
    global _dirty
    with _lock:
        if ui is not None:
            s = _session()
            s["ui"] = ui
            _write_session(s)
        target = path or info()["path"]
        if not target:
            raise CaseError("Choose where to save the case")
        if not target.endswith(".case"):
            target += ".case"
        try:
            _write_case(target, _session().get("ui", {}))
        except OSError as e:
            raise CaseError(f"Couldn't save the case: {e.strerror or e}") from e
        _remember(target)
        _dirty = False
    return info()


def new() -> dict:
    """New Case: an empty, untitled Collection. (The open case is saved first if it has a file.)"""
    global _suspend, _dirty
    flush()
    with _lock:
        _suspend += 1
        try:
            library.replace_all({})
            s = _session()
            s.update(path=None, ui={})
            _write_session(s)
        finally:
            _suspend -= 1
        _dirty = False
    return info()


def open_case(path: str) -> dict:
    """Open a .case file: its Collection, its app state, and any transcripts the cache lacks
    (or has older copies of). Files are found next to the case first (relative paths)."""
    global _suspend, _dirty
    p = Path(path).expanduser()
    try:
        data = json.loads(p.read_text())
    except (OSError, ValueError) as e:
        raise CaseError(f"Couldn't open “{p.name}”: it isn't a readable case file") from e
    if data.get("format") != FORMAT:
        raise CaseError(f"“{p.name}” isn't a case file from this app")
    if data.get("version", 0) > VERSION:
        raise CaseError(f"“{p.name}” was saved by a newer version of the app")
    flush()
    with _lock:
        _suspend += 1
        try:
            items = {}
            for f in data.get("files", []):
                media = dict(f["media"])
                media["path"] = _resolve(p.parent, f)
                items[f["media_id"]] = {"media": media, "added_at": f.get("added_at", time.time()), "size": f.get("size")}
            stale = False     # the cache has newer transcripts/details than the case file: update the file
            for f in data.get("files", []):
                stale |= _restore_meta(f["media_id"], f.get("meta") or {})
            for mid, t in data.get("transcripts", {}).items():
                stale |= _restore_transcript(mid, t, items.get(mid))
            library.replace_all(items)
            _remember(str(p.resolve()), data.get("ui", {}))
        finally:
            _suspend -= 1
        _dirty = False
    if stale:
        _touch()
    return info()


def _resolve(case_dir: Path, f: dict) -> str:
    """Where the file is now: next to the case (relative path) if it's there with the same size,
    else the absolute path it was saved with (shown as missing if that's gone too)."""
    def ok(c: Path) -> bool:
        try:
            return c.is_file() and (f.get("size") is None or c.stat().st_size == f["size"])
        except OSError:
            return False
    if f.get("rel_path"):
        c = (case_dir / f["rel_path"]).resolve()
        if ok(c):
            return str(c)
    return f["abs_path"]


def _restore_meta(mid: str, meta: dict) -> bool:
    """The case's copy of a video's details (camera #) unless the cache's is as new. True if the cache's is newer."""
    have = store.load_meta(mid)
    case_t, have_t = float(meta.get("updated_at", 0)), float(have.get("updated_at", 0))
    if meta and case_t > have_t:
        store.write_meta(mid, meta)
        return False
    return have_t > case_t


def _restore_transcript(mid: str, t: dict, item: dict | None) -> bool:
    """Put the case's copy in the cache unless the cache's is as new. True if the cache's is newer."""
    dest = store.transcript_path(mid)
    case_mtime = float(t.get("mtime", 0))
    try:
        if dest.exists() and dest.stat().st_mtime >= case_mtime:
            return dest.stat().st_mtime > case_mtime
    except OSError:
        pass
    store.write_json(dest, t["transcript"])
    os.utime(dest, (case_mtime, case_mtime))
    if item:
        store.write_json(store.media_dir(mid) / "info.json", item["media"])
    return False
