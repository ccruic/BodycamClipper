"""Search across every transcript in the Collection.

Query: terms separated by commas; each term is a word or a phrase (words together, in order).
A video matches when it contains EVERY term; videos with only some terms come back as partial
matches. Exact whole words, ignoring case and punctuation (same rules as the Video tab's search).

Each transcript's words are kept in memory with a word -> positions map, refreshed when its
transcript.json changes, and cached on disk (SEARCH_CACHE) so the first search after a restart
doesn't have to parse every transcript.
"""
import json
import re
import threading
from pathlib import Path

from app import config
from app.models import InstancesResponse, SearchHit, SearchInstance, SearchResponse
from app.services import library, store

_PUNCT = re.compile(r"[^\w']|_")
_lock = threading.Lock()
_docs: dict[str, dict] = {}      # media_id -> {mtime, words: [original text], pos: {norm: [i…]}}
_disk_loaded = False
CONTEXT_WORDS = 7


def norm(s: str) -> str:
    return _PUNCT.sub("", s.lower().replace("’", "'"))


def parse(query: str) -> list[list[str]]:
    terms = []
    for part in query.split(","):
        toks = [t for t in (norm(x) for x in part.split()) if t]
        if toks and toks not in terms:
            terms.append(toks)
    return terms


def _index(words: list[str]) -> dict[str, list[int]]:
    pos: dict[str, list[int]] = {}
    for i, w in enumerate(words):
        n = norm(w)
        if n:
            pos.setdefault(n, []).append(i)
    return pos


def _load_disk() -> None:
    global _disk_loaded
    _disk_loaded = True
    try:
        data = json.loads(config.SEARCH_CACHE.read_text())
    except (OSError, ValueError):
        return
    for mid, d in data.items():
        _docs[mid] = {"mtime": d["mtime"], "words": d["words"], "pos": _index(d["words"])}


def _save_disk() -> None:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    store.write_json(config.SEARCH_CACHE, {m: {"mtime": d["mtime"], "words": d["words"]} for m, d in _docs.items()})


def _refresh(mids: list[str]) -> None:
    """Bring the index up to date for these files (call with _lock held)."""
    if not _disk_loaded:
        _load_disk()
    changed = False
    for mid in mids:
        p = store.transcript_path(mid)
        try:
            mtime = p.stat().st_mtime
        except OSError:
            if _docs.pop(mid, None) is not None:
                changed = True
            continue
        d = _docs.get(mid)
        if d and d["mtime"] == mtime:
            continue
        t = json.loads(p.read_text())
        words = [w["text"] for s in t["segments"] for w in s["words"]]
        _docs[mid] = {"mtime": mtime, "words": words, "pos": _index(words)}
        changed = True
    if changed:
        _save_disk()


def _find(doc: dict, term: list[str]) -> list[int]:
    """Start positions of every occurrence of the phrase `term`."""
    words, pos = doc["words"], doc["pos"]
    starts = pos.get(term[0], [])
    if len(term) == 1:
        return starts
    out = []
    for i in starts:
        if i + len(term) <= len(words) and all(norm(words[i + k]) == term[k] for k in range(1, len(term))):
            out.append(i)
    return out


def _context(words: list[str], i: int, n: int) -> tuple[str, str, str]:
    a = max(0, i - CONTEXT_WORDS)
    b = min(len(words), i + n + CONTEXT_WORDS)
    before = ("…" if a > 0 else "") + " ".join(words[a:i])
    after = " ".join(words[i + n:b]) + ("…" if b < len(words) else "")
    return before, " ".join(words[i:i + n]), after


def camera_key(camera: str | None) -> str:
    """A camera number as a search term compares: "BWC-1142", "bwc 1142" and "BWC1142" all -> "bwc1142"."""
    return "".join(norm(x) for x in (camera or "").split())


def search(query: str) -> SearchResponse:
    """A term matches a video if its transcript contains it, or if it is the video's Bodyworn
    Camera # (so a camera number lists that camera's videos, transcribed or not)."""
    terms = parse(query)
    items = library.items()
    done = [it for it in items if it.status == "done"]
    resp = SearchResponse(terms=[" ".join(t) for t in terms], searched=len(done),
                          not_searched=len(items) - len(done), results=[], partial=[])
    if not terms:
        return resp
    with _lock:
        _refresh([it.media_id for it in done])
        for it in items:
            doc = _docs.get(it.media_id) if it.status == "done" else None
            cam = camera_key(it.camera)
            cam_terms = [bool(cam) and "".join(t) == cam for t in terms]
            if not doc and not any(cam_terms):
                continue
            hits = [_find(doc, t) if doc else [] for t in terms]
            counts = [len(h) for h in hits]
            if not any(counts) and not any(cam_terms):
                continue
            before = match = after = ""
            if any(counts):
                k = next(j for j, c in enumerate(counts) if c)      # context from the first term found
                before, match, after = _context(doc["words"], hits[k][0], len(terms[k]))
            hit = SearchHit(media_id=it.media_id, name=it.name, duration=it.duration, counts=counts,
                            total=sum(counts), before=before, match=match, after=after,
                            camera=it.camera, camera_terms=cam_terms)
            full = all(c or m for c, m in zip(counts, cam_terms))
            (resp.results if full else resp.partial).append(hit)
    for lst in (resp.results, resp.partial):
        lst.sort(key=lambda h: (-sum(1 for c, m in zip(h.counts, h.camera_terms) if c or m), -h.total, h.name.lower()))
    return resp


def instances(media_id: str, query: str) -> InstancesResponse | None:
    """Every match of the query in one file, in time order, with its time and speaker
    (for expanding a search result). None if the file has no transcript."""
    t = store.load_transcript(media_id)
    if t is None:
        return None
    terms = parse(query)
    words = [w for seg in t.segments for w in seg.words]
    texts = [w.text for w in words]
    doc = {"words": texts, "pos": _index(texts)}
    names = {sp.id: sp.name for sp in t.speakers}
    found = []
    for k, term in enumerate(terms):
        for i in _find(doc, term):
            before, match, after = _context(texts, i, len(term))
            last = words[i + len(term) - 1]
            found.append(SearchInstance(term=k, word=i, start=words[i].start, end=last.end,
                                        speaker=names.get(words[i].speaker, words[i].speaker),
                                        before=before, match=match, after=after))
    found.sort(key=lambda x: (x.start, x.term))
    return InstancesResponse(media_id=media_id, terms=[" ".join(x) for x in terms], instances=found)
