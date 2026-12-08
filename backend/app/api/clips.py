from pathlib import Path

from fastapi import APIRouter, HTTPException

from app.api.media import media_info
from app.api.transcripts import load
from app.models import ClipRequest, ClipResponse
from app.services import clipper, exporters

router = APIRouter(tags=["clips"])


@router.post("/clips", response_model=ClipResponse)
def create_clip(req: ClipRequest) -> ClipResponse:
    """Cut [start - padding, end + padding] as video with sound (.mp4) or audio only, at out_path."""
    info = media_info(req.media_id)
    if req.kind == "video" and not info.has_video:
        raise HTTPException(400, "This file has no video track; export audio instead")
    out = Path(req.out_path).expanduser()
    if not out.parent.is_dir():
        raise HTTPException(400, f"Folder does not exist: {out.parent}")
    t = load(req.media_id) if req.transcript else None     # fails before cutting if not transcribed
    try:
        files = clipper.export(Path(info.path), req.start, req.end, info.duration, out,
                               req.kind, req.mode, req.audio_format, req.padding)
        if t:
            s, e = clipper.clip_range(req.start, req.end, info.duration, req.padding)
            files.append(exporters.export_clip_pdf(t, s, e, files[0].with_suffix(".pdf")))
    except (ValueError, RuntimeError) as e:
        raise HTTPException(400, str(e)) from e
    return ClipResponse(files=[str(f) for f in files])
