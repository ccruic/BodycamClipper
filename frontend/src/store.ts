import { create } from "zustand";
import type { CaseInfo, Job, LibraryItem, MediaInfo, Peaks, QueueInfo, Segment, Transcript, Word, WordRange } from "./lib/types";

export interface Options {
  language: "en" | "es";
  speakerMode: "auto" | "exact" | "range";
  numSpeakers: number;
  minSpeakers: number;
  maxSpeakers: number;
  speakerDetection: "standard" | "faster";   // faster: about twice as quick
  clipPaddingS: number;
  clipMode: "fast" | "precise";
  clipTranscript: boolean;       // Clip Video: "Include transcript?"
  exportTimestamps: boolean;
  exportSpeakers: boolean;
}

const DEFAULT_OPTIONS: Options = {
  language: "en", speakerMode: "auto", numSpeakers: 2, minSpeakers: 2, maxSpeakers: 4, speakerDetection: "standard",
  clipPaddingS: 0.15, clipMode: "precise", clipTranscript: false, exportTimestamps: true, exportSpeakers: true,
};

function loadOptions(): Options {
  try {
    return { ...DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem("options") ?? "{}") };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

export interface Toast { id: number; text: string; kind: "info" | "error"; action?: { label: string; run: () => void } }
export interface MenuState { x: number; y: number; kind: "selection" | "speaker" | "collection"; speakerId?: string; segmentId?: number; ids?: string[] }
export type Tab = "collection" | "video";
export interface PromptState { title: string; value: string; resolve: (v: string | null) => void }

interface AppState {
  engineError: string | null;
  tab: Tab;
  // Collection tab
  library: LibraryItem[] | null;      // null until first loaded
  queue: QueueInfo | null;
  batch: string[];                    // every file seen in the queue since it was last empty (for "2 of 5")
  collectionSel: string[];            // selected media ids in the list
  collectionQuery: string;
  collectionExpanded: string[];       // search results showing all their instances
  caseInfo: CaseInfo | null;          // the open case
  // Video tab
  videoSearch: string;                // the transcript search box (prefilled when opened from a Collection search)
  searchFocus: { t: number; n: number } | null;   // make the search's current match the one at time t (n: new request)
  media: MediaInfo | null;
  job: Job | null;
  loadError: string | null;
  transcript: Transcript | null;
  partial: Segment[];                 // streamed text while transcribing (no speakers yet)
  words: Word[];                      // flattened; index === Word.i (final or partial)
  peaks: Peaks | null;
  selection: WordRange | null;
  selectionSource: "transcript" | "waveform" | null;
  options: Options;
  menu: MenuState | null;
  optionsOpen: boolean;
  clipOpen: boolean;             // the Clip Video dialog
  prompt: PromptState | null;
  toasts: Toast[];

  setTab(tab: Tab): void;
  reset(media: MediaInfo | null): void;
  setJob(job: Job | null): void;
  appendPartial(segs: Segment[]): void;
  setTranscript(t: Transcript): void;
  setSelection(r: WordRange | null, source?: "transcript" | "waveform"): void;
  setOptions(o: Partial<Options>): void;
  toast(text: string, kind?: Toast["kind"], action?: Toast["action"]): number;
  dismiss(id: number): void;
  ask(title: string, value?: string): Promise<string | null>;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => ({
  engineError: null,
  tab: "collection",
  library: null,
  queue: null,
  batch: [],
  collectionSel: [],
  collectionQuery: "",
  collectionExpanded: [],
  caseInfo: null,
  videoSearch: "",
  searchFocus: null,
  media: null,
  job: null,
  loadError: null,
  transcript: null,
  partial: [],
  words: [],
  peaks: null,
  selection: null,
  selectionSource: null,
  options: loadOptions(),
  menu: null,
  optionsOpen: false,
  clipOpen: false,
  prompt: null,
  toasts: [],

  setTab: (tab) => {
    if (tab === "video" && !get().media) return;
    if (tab === "collection") player.el?.pause();
    set({ tab, menu: null });
  },
  reset: (media) => set({ optionsOpen: false, clipOpen: false, media, videoSearch: "", job: null, loadError: null, transcript: null, partial: [], words: [],
    peaks: null, selection: null, selectionSource: null, menu: null }),
  setJob: (job) => set({ job }),
  appendPartial: (segs) => {
    // Partial responses number words from 0; renumber so Word.i stays a global index.
    const offset = get().words.length;
    let k = offset;
    const fixed = segs.map((s, n) => ({ ...s, id: get().partial.length + n,
      words: s.words.map((w) => ({ ...w, i: k++ })) }));
    set({ partial: [...get().partial, ...fixed], words: [...get().words, ...fixed.flatMap((s) => s.words)] });
  },
  setTranscript: (t) => set({ transcript: t, partial: [], words: t.segments.flatMap((s) => s.words) }),
  setSelection: (selection, source = "transcript") => set({ selection, selectionSource: selection ? source : null }),
  setOptions: (o) => {
    const options = { ...get().options, ...o };
    localStorage.setItem("options", JSON.stringify(options));
    set({ options });
  },
  toast: (text, kind = "info", action) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, text, kind, action }].slice(-3) });
    setTimeout(() => get().dismiss(id), kind === "error" ? 10000 : 6000);
    return id;
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  ask: (title, value = "") => new Promise((resolve) => set({ prompt: { title, value, resolve: (v) => {
    set({ prompt: null });
    resolve(v);
  } } })),
}));

/** The <video> element, shared so any component can seek or play. */
export const player: { el: HTMLVideoElement | null; stopAt: number | null } = { el: null, stopAt: null };

export function seek(t: number) {
  if (player.el) player.el.currentTime = Math.max(0, t);
}

let pendingSeek = 0;
/** Seek once the video for `mediaId` is loaded (it may still be opening). */
export function seekWhenReady(t: number, mediaId: string) {
  const token = ++pendingSeek;
  const t0 = Date.now();
  const tryIt = () => {
    if (token !== pendingSeek || Date.now() - t0 > 15000) return;
    const v = player.el, m = useApp.getState().media;
    // the <video> is replaced when another file opens: wait for the new one, not the old one
    if (v && m?.mediaId === mediaId && v.getAttribute("src") === window.desktop.mediaUrl(m.path) && v.readyState >= 1) {
      v.currentTime = Math.max(0, t);
      return;
    }
    setTimeout(tryIt, 50);
  };
  tryIt();
}

/** Waveform view: current zoom (px per second, 0 = whole file), and a zoom to put back when the
 *  next waveform is ready (reopening a case). */
export const view: { zoomPx: number; restoreZoom: number } = { zoomPx: 0, restoreZoom: 0 };

/** Word spans by index, rebuilt after each transcript render (DOM-level updates skip React). */
export const dom: { spans: HTMLElement[]; container: HTMLElement | null } = { spans: [], container: null };
