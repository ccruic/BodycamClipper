from pathlib import Path

from fastapi import APIRouter, HTTPException

from app import config
from app.models import CameraRequest, ImportRequest, ImportResponse, InstancesResponse, LocateRequest, LibraryResponse, QueueInfo, QueueRequest, SearchResponse
from app.services import jobs, library, search, store

router = APIRouter(tags=["collection"])


def _queue_info() -> QueueInfo:
    q = jobs.queue_state()
    info = QueueInfo(current=q["current"], pending=q["pending"])
    eta = 0.0
    if q["current"]:
        job = jobs.get(q["current"])
        media = library.get_info(q["current"])
        info.progress = job.progress if job else 0.0
        if job and job.eta_seconds is not None:
            eta += job.eta_seconds
        elif media:
            eta += media.duration * config.PROCESS_RATIO * (1 - info.progress)
    for mid in q["pending"]:
        media = library.get_info(mid)
        if media:
            eta += media.duration * config.PROCESS_RATIO
    info.eta_seconds = round(eta) if (q["current"] or q["pending"]) else None
    return info


@router.get("/library", response_model=LibraryResponse)
def get_library() -> LibraryResponse:
    """The Collection, shortest first, with live status, plus the queue."""
    return LibraryResponse(items=library.items(), queue=_queue_info())


@router.post("/library/import", response_model=ImportResponse)
def import_media(req: ImportRequest) -> ImportResponse:
    """Add files and folders (with subfolders). Reads each file's length; doesn't transcribe."""
    return ImportResponse(**library.import_paths(req.paths))


@router.delete("/library/{media_id}")
def remove_media(media_id: str) -> dict:
    """Remove from the Collection. The file itself is never touched."""
    if not library.remove(media_id):
        raise HTTPException(404, "Not in the Collection")
    return {"ok": True}


@router.post("/library/camera")
def set_camera(req: CameraRequest) -> dict:
    """Set or clear the Bodyworn Camera # of one or more videos."""
    return {"updated": library.set_camera(req.ids, req.camera)}


@router.post("/library/locate")
def locate(req: LocateRequest) -> dict:
    """Reconnect missing files found in this folder (same name and size)."""
    return library.locate(req.folder, req.ids)


@router.get("/queue", response_model=QueueInfo)
def get_queue() -> QueueInfo:
    return _queue_info()


@router.post("/queue", response_model=QueueInfo)
def add_to_queue(req: QueueRequest) -> QueueInfo:
    """Queue these files for transcription. Finished, already queued and missing files are skipped."""
    todo = []
    for mid in req.ids:
        info = library.get_info(mid)
        if info and (req.force or not store.transcript_path(mid).exists()) and Path(info.path).is_file():
            todo.append(info)
    with jobs.batch():
        for info in todo:
            if not jobs.is_active(info.media_id):
                jobs.create(info, req.options, force=req.force)
    return _queue_info()


@router.delete("/queue/{media_id}", response_model=QueueInfo)
def cancel(media_id: str) -> QueueInfo:
    """Stop a queued or running transcription. What's done so far is kept, so it resumes later."""
    if not jobs.cancel(media_id):
        raise HTTPException(404, "Not queued")
    return _queue_info()


@router.get("/search", response_model=SearchResponse)
def search_all(q: str = "") -> SearchResponse:
    """Search every transcript. Commas separate terms; a match must contain every term."""
    return search.search(q)


@router.get("/search/{media_id}", response_model=InstancesResponse)
def search_one(media_id: str, q: str = "") -> InstancesResponse:
    """Every instance of the query in one file, with times (shown when a result is expanded)."""
    r = search.instances(media_id, q)
    if r is None:
        raise HTTPException(404, "Not transcribed")
    return r
