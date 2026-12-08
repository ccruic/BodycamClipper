from fastapi import APIRouter, HTTPException

from app.models import Job, PartialTranscript
from app.services import jobs

router = APIRouter(tags=["jobs"])


@router.get("/jobs/{job_id}", response_model=Job)
def get_job(job_id: str) -> Job:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Unknown job")
    return job


@router.get("/jobs/{job_id}/partial", response_model=PartialTranscript)
def get_partial(job_id: str, after: int = 0) -> PartialTranscript:
    """Segments transcribed so far, so text streams into the UI while the job runs."""
    if jobs.get(job_id) is None:
        raise HTTPException(404, "Unknown job")
    return jobs.partial(job_id, after)
