from fastapi import APIRouter, HTTPException

from app.models import SpeakerPatch, Transcript
from app.services import store
from app.services.speakers import SpeakerEditError, apply

router = APIRouter(tags=["transcripts"])


def load(media_id: str) -> Transcript:
    t = store.load_transcript(media_id)
    if t is None:
        raise HTTPException(404, "No transcript for this media yet")
    return t


@router.get("/transcripts/{media_id}", response_model=Transcript)
def get_transcript(media_id: str) -> Transcript:
    return load(media_id)


@router.put("/transcripts/{media_id}", response_model=Transcript)
def save_transcript(media_id: str, transcript: Transcript) -> Transcript:
    """Save an edited transcript (text corrections, phase 2)."""
    if transcript.media_id != media_id:
        raise HTTPException(400, "media_id mismatch")
    load(media_id)
    store.save_transcript(transcript)
    return transcript


@router.patch("/transcripts/{media_id}/speakers", response_model=Transcript)
def patch_speakers(media_id: str, patch: SpeakerPatch) -> Transcript:
    """Rename / recolor / merge / reassign a word range / create a speaker."""
    t = load(media_id)
    try:
        t = apply(t, patch)
    except SpeakerEditError as e:
        raise HTTPException(400, str(e)) from e
    store.save_transcript(t)
    return t
