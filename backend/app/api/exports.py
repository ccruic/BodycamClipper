from pathlib import Path

from fastapi import APIRouter, HTTPException

from app.api.transcripts import load
from app.models import ExportRequest, ExportResponse
from app.services import exporters

router = APIRouter(tags=["exports"])


@router.post("/exports", response_model=ExportResponse)
def export_transcript(req: ExportRequest) -> ExportResponse:
    t = load(req.media_id)
    out = Path(req.out_path).expanduser()
    if not out.parent.is_dir():
        raise HTTPException(400, f"Folder does not exist: {out.parent}")
    f = exporters.export(t, req.format, out, timestamps=req.timestamps, speakers=req.speakers)
    return ExportResponse(file=str(f))
