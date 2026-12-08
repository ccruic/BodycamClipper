from pathlib import Path

from fastapi import APIRouter, HTTPException

from app.models import MediaInfo, MediaRequest, MediaResponse, Peaks
from app.services import jobs, library, peaks, store
from app.services.media import MediaError, extract_audio, probe

router = APIRouter(tags=["media"])


@router.post("/media", response_model=MediaResponse)
def open_media(req: MediaRequest) -> MediaResponse:
    """Register a local file by path (no upload). Starts transcription unless a finished
    transcript exists (then job_id is None and the app loads it straight away)."""
    path = Path(req.path).expanduser()
    if not path.is_file():
        raise HTTPException(404, f"File not found: {req.path}")
    info = library.get_info(req.media_id) if req.media_id else None
    if info is None:
        try:
            info = probe(path)
        except MediaError as e:
            raise HTTPException(400, str(e)) from e
    store.write_json(store.media_dir(info.media_id) / "info.json", info.model_dump())
    library.add(info)                       # anything opened also appears in the Collection
    if not req.force and store.transcript_path(info.media_id).exists():
        return MediaResponse(media=info, job_id=None)
    job = jobs.create(info, req.options, force=req.force, first=True)   # opened: goes first
    return MediaResponse(media=info, job_id=job.id)


def media_info(media_id: str) -> MediaInfo:
    f = store.media_dir(media_id) / "info.json"
    if not f.exists():
        raise HTTPException(404, "Unknown media")
    return MediaInfo.model_validate_json(f.read_text())


@router.get("/media/{media_id}", response_model=MediaInfo)
def get_media(media_id: str) -> MediaInfo:
    return media_info(media_id)


@router.get("/media/{media_id}/peaks", response_model=Peaks)
def get_peaks(media_id: str) -> Peaks:
    f = store.media_dir(media_id) / "peaks.json"
    if f.exists():
        return Peaks.model_validate_json(f.read_text())
    wav = store.wav_path(media_id)
    if wav.exists():
        p = peaks.compute(wav)
        store.write_json(f, p.model_dump())
        return p
    # finished transcript but no waveform data (e.g. a case from another computer): rebuild it
    info_f = store.media_dir(media_id) / "info.json"
    if store.transcript_path(media_id).exists() and info_f.exists():
        src = Path(MediaInfo.model_validate_json(info_f.read_text()).path)
        if src.is_file():
            tmp = store.media_dir(media_id) / "peaks-audio.wav"
            try:
                extract_audio(src, tmp)
                p = peaks.compute(tmp)
            finally:
                tmp.unlink(missing_ok=True)
            store.write_json(f, p.model_dump())
            return p
    raise HTTPException(404, "Peaks not ready yet")
