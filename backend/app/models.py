"""Shared data model. Mirrors frontend/src/lib/types.ts — keep in sync."""
from enum import Enum
from typing import Literal

from pydantic import BaseModel


class Word(BaseModel):
    i: int                         # global word index across the transcript
    text: str
    start: float                   # seconds
    end: float
    confidence: float | None = None
    speaker: str                   # Speaker.id ("" until diarization finishes)
    crosstalk: bool = False        # spoken while 2+ speakers were talking


class Segment(BaseModel):
    id: int
    start: float
    end: float
    speaker: str                   # segments split on speaker change and long pauses
    words: list[Word]


class Speaker(BaseModel):
    id: str                        # "SPEAKER_00"
    name: str                      # user-editable display name
    color: str                     # hex, used in transcript, speaker lane, exports


class Transcript(BaseModel):
    media_id: str
    media_path: str
    language: str
    duration: float
    engine: str                    # e.g. "parakeet-tdt-0.6b-v3/mlx + pyannote/…"
    speakers: list[Speaker]
    segments: list[Segment]


class JobStatus(str, Enum):
    queued = "queued"
    extracting = "extracting"
    transcribing = "transcribing"  # transcribing + diarizing run concurrently;
    diarizing = "diarizing"        # status shows whichever is still running
    assembling = "assembling"
    done = "done"
    error = "error"
    cancelled = "cancelled"     # stopped by the user; saved chunks are kept, so it resumes


STAGES = ("extracting", "transcribing", "diarizing", "assembling")


class Job(BaseModel):
    id: str                        # == media_id (one job per media file)
    media_id: str
    status: JobStatus = JobStatus.queued
    progress: float = 0.0          # overall 0..1
    stages: dict[str, float] = {}  # per stage 0..1
    eta_seconds: float | None = None
    chunks_done: int = 0
    chunks_total: int = 0
    error: str | None = None


class TranscribeOptions(BaseModel):
    language: str = "en"           # "en" now, "es" later
    num_speakers: int | None = None
    min_speakers: int | None = None
    max_speakers: int | None = None
    speaker_detection: Literal["standard", "faster"] = "standard"   # faster: window step 2 s


class MediaRequest(BaseModel):
    path: str                      # absolute path from Electron (no upload)
    options: TranscribeOptions = TranscribeOptions()
    force: bool = False            # re-transcribe even if a transcript exists
    media_id: str | None = None    # opening from the Collection: use its record (the file may have
                                   # moved, or the case came from another computer) instead of re-probing


class MediaInfo(BaseModel):
    media_id: str
    path: str
    duration: float
    has_video: bool
    video_codec: str | None = None
    audio_codec: str | None = None


class MediaResponse(BaseModel):
    media: MediaInfo
    job_id: str | None             # None if a finished transcript already exists


class PartialTranscript(BaseModel):
    chunks_done: int
    chunks_total: int
    segments: list[Segment]        # speaker = "" until diarization finishes


class Peaks(BaseModel):
    per_second: int                # min/max pairs per second
    data: list[float]              # [min0, max0, min1, max1, …], -1..1


class ClipRequest(BaseModel):
    media_id: str
    start: float
    end: float
    kind: Literal["video", "audio"] = "video"   # video = .mp4 with sound; audio = sound only
    mode: Literal["fast", "precise"] = "precise"
    audio_format: Literal["m4a", "wav", "mp3"] = "m4a"
    padding: float | None = None   # None -> config default
    out_path: str                  # from the save dialog; extension set per kind
    transcript: bool = False       # also save a matching transcript (PDF, timed to the clip) next to it


class ClipResponse(BaseModel):
    files: list[str]


class SpeakerPatch(BaseModel):
    op: Literal["rename", "recolor", "merge", "reassign", "create"]
    speaker_id: str | None = None
    name: str | None = None
    color: str | None = None
    into_speaker_id: str | None = None         # merge: speaker_id -> into_speaker_id
    word_range: tuple[int, int] | None = None  # reassign [iStart, iEnd] -> speaker_id


ExportFormat = Literal["pdf", "txt"]


class ExportRequest(BaseModel):
    media_id: str
    format: ExportFormat
    timestamps: bool = True
    speakers: bool = True
    out_path: str


class ExportResponse(BaseModel):
    file: str


# ── Collection ──────────────────────────────────────────────────────────────

LibraryStatus = Literal["new", "queued", "processing", "done", "error"]


class LibraryItem(BaseModel):
    media_id: str
    path: str
    name: str
    duration: float
    has_video: bool
    added_at: float
    status: LibraryStatus
    progress: float = 0.0          # 0..1 while processing
    error: str | None = None
    missing: bool = False          # the file was moved or deleted
    camera: str | None = None      # Bodyworn Camera # (typed in by the user; belongs to the video)


class QueueInfo(BaseModel):
    current: str | None            # media_id being processed
    pending: list[str]             # waiting, in the order they'll run
    progress: float = 0.0          # current job 0..1
    eta_seconds: float | None = None   # whole queue, rough


class LibraryResponse(BaseModel):
    items: list[LibraryItem]       # shortest first
    queue: QueueInfo


class ImportRequest(BaseModel):
    paths: list[str]               # files and/or folders (folders include subfolders)


class ImportResponse(BaseModel):
    added: int
    skipped: int                   # already in the Collection
    failed: list[dict]             # [{path, error}]


class QueueRequest(BaseModel):
    ids: list[str]
    options: TranscribeOptions = TranscribeOptions()
    force: bool = False            # "Transcribe again": replace existing transcripts


class SearchHit(BaseModel):
    media_id: str
    name: str
    duration: float
    counts: list[int]              # per term, same order as SearchResponse.terms
    total: int
    camera: str | None = None      # the video's Bodyworn Camera #
    camera_terms: list[bool] = []  # per term: matched the camera number (not the transcript)
    before: str                    # context line around the first match: before · match · after
    match: str
    after: str


class SearchResponse(BaseModel):
    terms: list[str]
    results: list[SearchHit]       # contain every term
    partial: list[SearchHit]       # contain some of the terms
    searched: int                  # transcribed videos searched
    not_searched: int              # not transcribed yet


class SearchInstance(BaseModel):
    term: int                      # index into terms
    word: int                      # index of the first matching word (Word.i)
    start: float                   # seconds
    end: float
    speaker: str                   # speaker's display name
    before: str
    match: str
    after: str


class InstancesResponse(BaseModel):
    media_id: str
    terms: list[str]
    instances: list[SearchInstance]   # in time order


# ── Cases ───────────────────────────────────────────────────────────────────

class RecentCase(BaseModel):
    path: str
    name: str


class CaseInfo(BaseModel):
    path: str | None               # the .case file; None = untitled (never saved)
    name: str
    untitled: bool
    ui: dict                       # the app's "where you left it" state (owned by the app)
    recent: list[RecentCase]
    file_count: int


class CaseOpenRequest(BaseModel):
    path: str


class CaseSaveRequest(BaseModel):
    path: str | None = None        # first save: where the user chose; afterwards omitted
    ui: dict | None = None


class CaseStateRequest(BaseModel):
    ui: dict


class CameraRequest(BaseModel):
    ids: list[str]
    camera: str | None = None      # empty / None clears it


class LocateRequest(BaseModel):
    folder: str
    ids: list[str] | None = None   # only these (default: every missing file)
