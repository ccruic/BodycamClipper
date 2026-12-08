"""Job registry, queue + pipeline. One job at a time (models are memory-heavy); others queue.

Queue order: videos opened in the Video tab go first (in the order opened), then the rest
shortest first. The queue is saved to QUEUE_FILE, so it carries on after a restart. A job can be
cancelled while queued or running (running: worker processes are killed; saved chunks are kept).

  extract audio + peaks ─┬─► ASR, chunk by chunk (each chunk saved: partial results + resume)
                         └─► diarization (concurrently; result saved as soon as it finishes)
                         ──► assemble (match words to speakers) ─► transcript.json

Everything is saved as it finishes, so a crash or quit resumes where it stopped.
"""
import json
import logging
import queue as queue_mod
import threading
import time
from concurrent.futures import wait, FIRST_COMPLETED
from pathlib import Path

from app import config
from app.models import STAGES, Job, JobStatus, MediaInfo, PartialTranscript, TranscribeOptions
from app.services import assemble, peaks, store, transcriber, diarizer
from app.services.media import extract_audio
from app.services.workers import Workers, asr_task, diar_task, load_chunk_words

log = logging.getLogger("engine.jobs")

# Overall progress weights; ASR and diarization overlap in time, so they share the middle.
WEIGHTS = {"extracting": 0.05, "transcribing": 0.35, "diarizing": 0.55, "assembling": 0.05}

_jobs: dict[str, Job] = {}
_lock = threading.Lock()
_workers: Workers | None = None

# queue state (guarded by _q)
_q = threading.Condition()
_pending: list[str] = []                 # waiting, in arrival order
_first: list[str] = []                   # subset of _pending opened in the Video tab: these go first
_meta: dict[str, tuple[MediaInfo, TranscribeOptions]] = {}
_current: str | None = None
_cancel: set[str] = set()
_thread: threading.Thread | None = None
_stop = False


class Cancelled(Exception):
    pass


class Stopped(Exception):
    """The engine is shutting down: leave the job as it is so it resumes next time."""


def workers() -> Workers:
    global _workers
    if _workers is None:
        _workers = Workers()
    return _workers


def _ensure_thread() -> None:
    global _thread, _stop
    if _thread is None or not _thread.is_alive():
        _stop = False
        _thread = threading.Thread(target=_loop, name="job-queue", daemon=True)
        _thread.start()


def shutdown() -> None:
    """Stop the queue thread and workers. Pending jobs stay in QUEUE_FILE for next time."""
    global _workers, _thread, _stop, _current
    with _q:
        _stop = True
        _q.notify_all()
    if _workers:
        _workers.shutdown() if _current is None else _workers.kill()
    _workers = None
    t = _thread
    if t and t is not threading.current_thread():
        t.join(timeout=5)
    with _q:
        _thread = None
        _pending.clear(); _first.clear(); _meta.clear(); _cancel.clear()
        _current = None
    with _lock:
        _jobs.clear()


def _persist() -> None:   # call with _q held
    order = ([_current] if _current else []) + _order()
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    store.write_json(config.QUEUE_FILE, {"order": order, "first": list(_first)})


def _order() -> list[str]:   # call with _q held: the order jobs will run in
    rest = sorted((m for m in _pending if m not in _first), key=lambda m: _meta[m][0].duration)
    return [m for m in _first if m in _pending] + rest


def batch():
    """`with jobs.batch(): create(...); create(...)` queues several at once, so the shortest one
    starts first (otherwise the first one added would start before the rest arrive)."""
    return _q   # re-entrant (Condition wraps an RLock), so create() can take it again


def queue_state() -> dict:
    """{current, pending (run order)} for the Collection tab and the PROCESSING pill."""
    with _q:
        return {"current": _current, "pending": _order()}


def restore() -> None:
    """Re-queue what was waiting (or running) when the app last quit."""
    try:
        data = json.loads(config.QUEUE_FILE.read_text())
    except (OSError, ValueError):
        return
    for mid in data.get("order", []):
        f = store.media_dir(mid) / "media.json"
        if store.transcript_path(mid).exists() or not f.exists():
            continue
        m = json.loads(f.read_text())
        try:
            create(MediaInfo(**m["media"]), TranscribeOptions(**m.get("options", {})),
                   first=mid in data.get("first", []))
        except Exception:  # noqa: BLE001 — a broken entry must not stop the engine starting
            log.exception("could not restore job %s", mid)


def _loop() -> None:
    global _current
    while True:
        with _q:
            while not _pending and not _stop:
                _q.wait()
            if _stop:
                return
            mid = _order()[0]
            _pending.remove(mid)
            if mid in _first:
                _first.remove(mid)
            _current = mid
            media, options = _meta[mid]
            _persist()
        try:
            _run_safe(mid, media, options)
        finally:
            with _q:
                _current = None
                _cancel.discard(mid)
                _meta.pop(mid, None)
                if not _stop:
                    _persist()


def cancel(media_id: str) -> bool:
    """Cancel a queued or running job. Returns False if it wasn't queued or running."""
    with _q:
        if media_id in _pending:
            _pending.remove(media_id)
            if media_id in _first:
                _first.remove(media_id)
            _meta.pop(media_id, None)
            _persist()
            running = False
        elif media_id == _current:
            _cancel.add(media_id)
            running = True
        else:
            return False
    if running:
        global _workers
        w, _workers = _workers, None     # kill the worker processes; a fresh set starts next job
        if w:
            w.kill()
    else:
        _update(media_id, status=JobStatus.cancelled, eta_seconds=None)
    return True


def _check_cancel(job_id: str) -> None:
    if _stop:
        raise Stopped()
    if job_id in _cancel:
        raise Cancelled()


def _job_file(media_id: str) -> Path:
    return store.media_dir(media_id) / "job.json"


def _save(job: Job) -> None:
    store.write_json(_job_file(job.media_id), job.model_dump(mode="json"))


def get(job_id: str) -> Job | None:
    with _lock:
        if job_id in _jobs:
            return _jobs[job_id].model_copy(deep=True)
    f = _job_file(job_id)
    return Job.model_validate_json(f.read_text()) if f.exists() else None


def is_active(job_id: str) -> bool:
    with _q:
        return job_id in _pending or job_id == _current


def create(media: MediaInfo, options: TranscribeOptions, force: bool = False, first: bool = False) -> Job:
    """Queue a transcription job (or return the one already queued/running for this media).
    first=True (opened in the Video tab) puts it ahead of Collection jobs, or moves it there."""
    mid = media.media_id
    if is_active(mid):
        with _q:
            if first and mid in _pending and mid not in _first:
                _first.append(mid)
                _persist()
        return get(mid)
    if force:
        _clear_results(mid)
    store.write_json(store.media_dir(mid) / "media.json",
                     {"media": media.model_dump(), "options": options.model_dump()})
    job = Job(id=mid, media_id=mid, stages={s: 0.0 for s in STAGES})
    with _lock:
        _jobs[job.id] = job
    _save(job)
    with _q:
        _meta[mid] = (media, options)
        _pending.append(mid)
        if first:
            _first.append(mid)
        _persist()
        _ensure_thread()
        _q.notify_all()
    return job.model_copy(deep=True)


def _clear_results(media_id: str) -> None:
    d = store.media_dir(media_id)
    for name in ("transcript.json", "diar.json", "job.json"):
        (d / name).unlink(missing_ok=True)
    for f in store.chunks_dir(media_id).glob("*"):
        f.unlink()


def _update(job_id: str, **changes) -> None:
    with _lock:
        job = _jobs[job_id]
        stages = dict(job.stages)
        stages.update(changes.pop("stages", {}))
        job = job.model_copy(update={**changes, "stages": stages})
        job.progress = round(sum(WEIGHTS[s] * stages.get(s, 0.0) for s in STAGES), 4)
        _jobs[job_id] = job
    _save(job)


def _run_safe(job_id: str, media: MediaInfo, options: TranscribeOptions) -> None:
    try:
        _run(job_id, media, options)
    except Stopped:
        log.info("job %s paused for shutdown", job_id)
    except Cancelled:
        log.info("job %s cancelled", job_id)
        _update(job_id, status=JobStatus.cancelled, eta_seconds=None)
    except Exception as e:  # noqa: BLE001 — surface any failure to the UI
        if _stop:
            return
        if job_id in _cancel:      # killed workers raise all sorts of errors: it was a cancel
            _update(job_id, status=JobStatus.cancelled, eta_seconds=None)
            return
        log.exception("job %s failed", job_id)
        _update(job_id, status=JobStatus.error, error=f"{type(e).__name__}: {e}")


def _run(job_id: str, media: MediaInfo, options: TranscribeOptions) -> None:
    mid = media.media_id
    d = store.media_dir(mid)
    wav = store.wav_path(mid)
    t0 = time.monotonic()

    # 1. audio + waveform peaks
    _update(job_id, status=JobStatus.extracting)
    if not wav.exists():
        extract_audio(Path(media.path), wav)
    if not (d / "peaks.json").exists():
        store.write_json(d / "peaks.json", peaks.compute(wav).model_dump())
    _update(job_id, stages={"extracting": 1.0})
    _check_cancel(job_id)

    # 2. ASR + diarization concurrently
    w = workers()
    q = w.queue()
    asr_engine = transcriber.engine_name()
    diar_file = d / "diar.json"
    f_asr = w.asr.submit(asr_task, mid, str(wav), asr_engine, options.language, q)
    f_diar = None
    if diar_file.exists():
        _update(job_id, stages={"diarizing": 1.0})
    else:
        f_diar = w.diar.submit(diar_task, str(wav), diarizer.engine_name(), options.num_speakers,
                               options.min_speakers, options.max_speakers, q,
                               options.speaker_detection == "faster")
    _update(job_id, status=JobStatus.transcribing)
    pipeline_start = time.monotonic()
    pending = {f for f in (f_asr, f_diar) if f}
    diar = None
    while pending:
        done, pending = wait(pending, timeout=0.5, return_when=FIRST_COMPLETED)
        _check_cancel(job_id)
        _drain(job_id, q, pipeline_start)
        for f in done:
            if f is f_diar:
                diar = f.result()
                store.write_json(diar_file, diar)       # saved immediately
                _update(job_id, stages={"diarizing": 1.0})
            else:
                f.result()                               # re-raise ASR errors
                _update(job_id, stages={"transcribing": 1.0})
        status = (JobStatus.diarizing if f_diar in pending and f_asr not in pending
                  else JobStatus.transcribing)
        if pending and get(job_id).status != status:
            _update(job_id, status=status)
    _drain(job_id, q, pipeline_start)
    if diar is None:
        diar = store.read_json(diar_file)

    _check_cancel(job_id)
    # 3. assemble
    _update(job_id, status=JobStatus.assembling, eta_seconds=None)
    words, _ = load_chunk_words(mid)
    engine = f"{transcriber.LABELS.get(asr_engine, asr_engine)} + {diar.get('engine', '')}".strip(" +")
    t = assemble.build_transcript(mid, media.path, options.language, media.duration, engine, words, diar)
    store.save_transcript(t)
    wav.unlink(missing_ok=True)  # only needed for processing; peaks are cached separately
    _update(job_id, status=JobStatus.done, stages={"assembling": 1.0}, eta_seconds=0)
    log.info("job %s done in %.1fs (%d words)", job_id, time.monotonic() - t0, len(words))


def _drain(job_id: str, q, pipeline_start: float) -> None:
    changes: dict = {}
    stages: dict = {}
    while True:
        try:
            msg = q.get_nowait()
        except queue_mod.Empty:
            break
        if msg[0] == "asr":
            _, done_, total = msg
            changes.update(chunks_done=done_, chunks_total=total)
            stages["transcribing"] = done_ / total if total else 1.0
        elif msg[0] == "diar":
            stages["diarizing"] = msg[1]
    if not stages and not changes:
        return
    with _lock:
        job = _jobs[job_id]
        merged = {**job.stages, **stages}
    # ETA from the slower of the two concurrent stages
    elapsed = time.monotonic() - pipeline_start
    slow = min(merged.get("transcribing", 0), merged.get("diarizing", 0))
    if slow > 0.03 and elapsed > 5:
        changes["eta_seconds"] = round(elapsed * (1 - slow) / slow)
    _update(job_id, stages=stages, **changes)


def partial(job_id: str, after_chunk: int = 0) -> PartialTranscript:
    """Words transcribed so far (from chunk `after_chunk` on), before speakers are known.
    Display only: word indexes are local to this response; the final transcript replaces it."""
    job = get(job_id)
    words, n = load_chunk_words(job_id, after_chunk)
    for w in words:
        w["speaker"] = ""
    segs = assemble.segments_from_words(assemble.to_words(words))
    return PartialTranscript(chunks_done=n, chunks_total=job.chunks_total if job else n, segments=segs)
