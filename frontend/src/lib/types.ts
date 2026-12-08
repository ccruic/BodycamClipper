// Mirrors backend/app/models.py — keep in sync. (api.ts converts snake_case <-> camelCase.)
export interface Word {
  i: number; text: string; start: number; end: number;
  confidence: number | null;
  speaker: string;            // Speaker.id ("" until diarization finishes)
  crosstalk: boolean;         // spoken while 2+ speakers were talking
}
export interface Segment { id: number; start: number; end: number; speaker: string; words: Word[] }
export interface Speaker { id: string; name: string; color: string }
export interface Transcript {
  mediaId: string; mediaPath: string; language: string; duration: number; engine: string;
  speakers: Speaker[]; segments: Segment[];
}
export interface MediaInfo {
  mediaId: string; path: string; duration: number; hasVideo: boolean;
  videoCodec: string | null; audioCodec: string | null;
}
export type JobStatus = "queued" | "extracting" | "transcribing" | "diarizing" | "assembling" | "done" | "error" | "cancelled";
export type Stage = "extracting" | "transcribing" | "diarizing" | "assembling";
export interface Job {
  id: string; mediaId: string; status: JobStatus; progress: number;
  stages: Partial<Record<Stage, number>>;   // transcribing + diarizing run concurrently
  etaSeconds: number | null; chunksDone: number; chunksTotal: number; error: string | null;
}
export interface PartialTranscript { chunksDone: number; chunksTotal: number; segments: Segment[] }
export type Language = "en" | "es";
export interface TranscribeOptions { language?: Language; numSpeakers?: number; minSpeakers?: number; maxSpeakers?: number;
  speakerDetection?: "standard" | "faster" }
export interface Peaks { perSecond: number; data: number[] }   // [min0, max0, min1, max1, …]
export type ClipKind = "video" | "audio";   // video clips always include the sound
export type ClipMode = "fast" | "precise";
export type AudioFormat = "m4a" | "wav" | "mp3";
export type ExportFormat = "pdf" | "txt";
export type WordRange = [number, number];

// ── Collection ──
export type LibraryStatus = "new" | "queued" | "processing" | "done" | "error";
export interface LibraryItem {
  mediaId: string; path: string; name: string; duration: number; hasVideo: boolean; addedAt: number;
  status: LibraryStatus; progress: number; error: string | null; missing: boolean;
  camera: string | null;       // Bodyworn Camera # (belongs to the video)
}
export interface QueueInfo { current: string | null; pending: string[]; progress: number; etaSeconds: number | null }
export interface ImportResult { added: number; skipped: number; failed: { path: string; error: string }[] }
export interface SearchHit {
  mediaId: string; name: string; duration: number;
  counts: number[];            // per term (same order as SearchResult.terms)
  total: number; before: string; match: string; after: string;
  camera: string | null;       // the video's Bodyworn Camera #
  cameraTerms: boolean[];      // per term: matched the camera number (not the transcript)
}
export interface SearchResult { terms: string[]; results: SearchHit[]; partial: SearchHit[]; searched: number; notSearched: number }
export interface SearchInstance {
  term: number; word: number; start: number; end: number; speaker: string;
  before: string; match: string; after: string;
}
export interface InstancesResult { mediaId: string; terms: string[]; instances: SearchInstance[] }

// ── Cases ──
export interface CaseInfo {
  path: string | null;          // the .case file; null = untitled (never saved)
  name: string; untitled: boolean;
  ui: Partial<UiState>;         // where it was left (restored on open)
  recent: { path: string; name: string }[];
  fileCount: number;
}
/** "Where you left it", saved in the case. Keys are short: it's sent often. */
export interface UiState {
  open: string | null;          // media id of the last video (put back when it is next opened)
  t: number;                    // playback position (s)
  playing: boolean;
  vq: string;                   // Video tab search
  scroll: number;               // transcript scroll position (px)
  sel: [number, number] | null; // selected words
  zoom: number;                 // waveform px per second (0 = whole file)
  cq: string;                   // Collection search
  csel: string[];               // selected files
  cexp: string[];               // expanded search results
}
