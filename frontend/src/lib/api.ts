/** Engine client. The engine speaks snake_case JSON; the app uses camelCase. */
import type {
  AudioFormat, ClipKind, ClipMode, ExportFormat, ImportResult, Job, LibraryItem, MediaInfo, PartialTranscript,
  CaseInfo, InstancesResult, Peaks, QueueInfo, SearchResult, TranscribeOptions, Transcript, WordRange,
} from "./types";

let base: Promise<string> | null = null;
const engine = () => (base ??= window.desktop.engineUrl());

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
function convert(v: unknown, f: (s: string) => string): unknown {
  if (Array.isArray(v)) return v.map((x) => convert(x, f));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [f(k), convert(x, f)]));
  }
  return v;
}

export class EngineError extends Error {}

async function call<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  const url = (await engine()) + "/api" + path;
  let r: Response;
  try {
    r = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(convert(body, snake)) : undefined,
      keepalive,
    });
  } catch (e) {
    throw new EngineError("Can't reach the transcription engine. Try restarting the app.");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const d = (data as { detail?: unknown }).detail;
    throw new EngineError(typeof d === "string" ? d : `Engine error (${r.status})`);
  }
  return convert(data, camel) as T;
}

export const openMedia = (path: string, options: TranscribeOptions, force = false, mediaId?: string) =>
  call<{ media: MediaInfo; jobId: string | null }>("POST", "/media", { path, options, force, mediaId });
export const getJob = (jobId: string) => call<Job>("GET", `/jobs/${jobId}`);
export const getPartial = (jobId: string, after: number) =>
  call<PartialTranscript>("GET", `/jobs/${jobId}/partial?after=${after}`);
export const getPeaks = (mediaId: string) => call<Peaks>("GET", `/media/${mediaId}/peaks`);
export const getTranscript = (mediaId: string) => call<Transcript>("GET", `/transcripts/${mediaId}`);

const speakers = (mediaId: string, patch: object) =>
  call<Transcript>("PATCH", `/transcripts/${mediaId}/speakers`, patch);
export const renameSpeaker = (mediaId: string, speakerId: string, name: string) =>
  speakers(mediaId, { op: "rename", speakerId, name });
export const recolorSpeaker = (mediaId: string, speakerId: string, color: string) =>
  speakers(mediaId, { op: "recolor", speakerId, color });
export const reassignSpeaker = (mediaId: string, range: WordRange, speakerId: string) =>
  speakers(mediaId, { op: "reassign", speakerId, wordRange: range });
export const createSpeaker = (mediaId: string, name: string, range?: WordRange) =>
  speakers(mediaId, { op: "create", name, wordRange: range });
export const mergeSpeakers = (mediaId: string, from: string, into: string) =>
  speakers(mediaId, { op: "merge", speakerId: from, intoSpeakerId: into });

export const exportClip = (req: {
  mediaId: string; start: number; end: number; kind: ClipKind; mode: ClipMode;
  audioFormat: AudioFormat; padding?: number; outPath: string; transcript?: boolean;
}) => call<{ files: string[] }>("POST", "/clips", req);
export const exportTranscript = (req: {
  mediaId: string; format: ExportFormat; timestamps: boolean; speakers: boolean; outPath: string;
}) => call<{ file: string }>("POST", "/exports", req);

// Collection
export const getLibrary = () => call<{ items: LibraryItem[]; queue: QueueInfo }>("GET", "/library");
export const importPaths = (paths: string[]) => call<ImportResult>("POST", "/library/import", { paths });
export const removeFromLibrary = (mediaId: string) => call<{ ok: boolean }>("DELETE", `/library/${mediaId}`);
export const queue = (ids: string[], options: TranscribeOptions, force = false) =>
  call<QueueInfo>("POST", "/queue", { ids, options, force });
export const setCamera = (ids: string[], camera: string | null) =>
  call<{ updated: number }>("POST", "/library/camera", { ids, camera });
export const locate = (folder: string, ids?: string[]) =>
  call<{ found: number; stillMissing: number }>("POST", "/library/locate", { folder, ids });
export const cancelQueued = (mediaId: string) => call<QueueInfo>("DELETE", `/queue/${mediaId}`);
export const searchAll = (q: string) => call<SearchResult>("GET", `/search?q=${encodeURIComponent(q)}`);
export const searchOne = (mediaId: string, q: string) => call<InstancesResult>("GET", `/search/${mediaId}?q=${encodeURIComponent(q)}`);

// Cases. UiState keys are plain lowercase words, so the snake/camel conversion leaves them as they are.
export const getCase = () => call<CaseInfo>("GET", "/case");
export const newCase = () => call<CaseInfo>("POST", "/case/new");
export const openCase = (path: string) => call<CaseInfo>("POST", "/case/open", { path });
export const saveCase = (path: string | null, ui: object) => call<CaseInfo>("POST", "/case/save", path ? { path, ui } : { ui });
export const setCaseState = (ui: object, keepalive = false) => call<{ ok: boolean }>("POST", "/case/state", { ui }, keepalive);
