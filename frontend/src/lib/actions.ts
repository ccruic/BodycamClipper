/** Everything the menus, context menu and keyboard can do. Plain functions on the store, so the
 *  in-app menu bar, the native menu and the right-click menu all share one implementation. */
import * as api from "./api";
import { fileStem, fileTs, fmtDuration, fmtTs } from "./format";
import type { CaseInfo, ClipKind, ExportFormat, TranscribeOptions, UiState, WordRange } from "./types";
import { dom, player, seek, seekWhenReady, useApp, view } from "../store";

const st = () => useApp.getState();
const fail = (e: unknown) => st().toast(e instanceof Error ? e.message : String(e), "error");

function transcribeOptions(): TranscribeOptions {
  const o = st().options;
  return {
    language: o.language,
    numSpeakers: o.speakerMode === "exact" ? o.numSpeakers : undefined,
    minSpeakers: o.speakerMode === "range" ? o.minSpeakers : undefined,
    maxSpeakers: o.speakerMode === "range" ? o.maxSpeakers : undefined,
    speakerDetection: o.speakerDetection,
  };
}

// ── opening + background job ───────────────────────────────────────────────

let loadToken = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface OpenOptions {
  force?: boolean;          // transcribe again
  mediaId?: string;         // the Collection's record for it (finds its transcript even if the file moved)
  search?: string;          // prefill the Video tab's search
  at?: number;              // jump to this time (and make the search match there current)
  stay?: boolean;           // don't switch to the Video tab
  restore?: Partial<UiState>;   // reopening a case: selection, scroll, zoom
  onReady?: () => void;     // called once the transcript (or the partial one) is showing
}

/** Open a file in the Video tab (and switch to it). It's added to the Collection too; if it has no
 *  transcript yet it's transcribed, ahead of anything queued in the Collection. */
export async function openPath(path: string, o: OpenOptions = {}): Promise<void> {
  const token = ++loadToken;
  const { reset, setJob, appendPartial, setTranscript } = st();
  let ready = false;
  const done = () => { if (!ready) { ready = true; o.onReady?.(); } };
  let res;
  try {
    res = await api.openMedia(path, transcribeOptions(), o.force ?? false, o.mediaId);
  } catch (e) {
    fail(e);
    done();
    return;
  }
  if (token !== loadToken) return done();
  reset(res.media);
  useApp.setState({ videoSearch: o.search ?? "", ...(o.stay ? {} : { tab: "video" as const }) });
  if (o.at != null) focusAt(o.at, res.media.mediaId);
  if (o.restore?.zoom) view.restoreZoom = o.restore.zoom;
  refreshLibrary();
  const mid = res.media.mediaId;
  const loadPeaks = () => api.getPeaks(mid).then((p) => token === loadToken && useApp.setState({ peaks: p })).catch(() => {});

  if (!res.jobId) {                       // already transcribed: load straight away
    await Promise.all([api.getTranscript(mid).then((t) => {
      if (token !== loadToken) return;
      setTranscript(t);
      if (o.restore) restoreVideoView(o.restore);
    }), loadPeaks()]).catch(fail);
    done();
    return;
  }
  done();
  let chunksShown = 0, peaksLoaded = false;
  while (token === loadToken) {
    let job;
    try {
      job = await api.getJob(res.jobId);
    } catch (e) {
      useApp.setState({ loadError: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (token !== loadToken) return;
    setJob(job);
    if (!peaksLoaded && (job.stages.extracting ?? 0) >= 1) {
      peaksLoaded = true;
      loadPeaks();
    }
    if (job.chunksDone > chunksShown && job.status !== "done") {
      const p = await api.getPartial(res.jobId, chunksShown).catch(() => null);
      if (token !== loadToken) return;
      if (p && p.chunksDone > chunksShown) {
        appendPartial(p.segments);
        chunksShown = p.chunksDone;
      }
    }
    if (job.status === "done") {
      try {
        setTranscript(await api.getTranscript(mid));
      } catch (e) {
        fail(e);
      }
      return;
    }
    if (job.status === "error" || job.status === "cancelled") {
      useApp.setState({ loadError: job.status === "cancelled" ? "Transcription was cancelled." : job.error ?? "Transcription failed" });
      return;
    }
    await sleep(1000);
  }
}

/** Put back the selection and transcript scroll saved in a case (after the transcript renders). */
function restoreVideoView(r: Partial<UiState>) {
  const n = st().words.length;
  if (r.sel && r.sel[1] < n) st().setSelection(r.sel, "transcript");
  if (r.scroll != null) {
    const scroll = r.scroll;
    // after the jump to the playback position has scrolled the transcript, put the saved scroll back
    setTimeout(() => { if (dom.container) dom.container.scrollTop = scroll; }, 600);
  }
}

/** Close the Video tab's file (another case is opening). */
export function closeVideo() {
  loadToken++;
  st().reset(null);
  useApp.setState({ tab: "collection" });
}

// ── Collection ─────────────────────────────────────────────────────────────

let libraryBusy = false;
/** Fetch the Collection + queue. Polled by useLibraryPoll; call it after changing anything. */
export async function refreshLibrary(): Promise<void> {
  if (libraryBusy) return;
  libraryBusy = true;
  try {
    const { items, queue } = await api.getLibrary();
    const s = st();
    const inQueue = [...(queue.current ? [queue.current] : []), ...queue.pending];
    const batch = inQueue.length ? [...s.batch, ...inQueue.filter((m) => !s.batch.includes(m))] : [];
    const ids = new Set(items.map((i) => i.mediaId));
    useApp.setState({ library: items, queue, batch, collectionSel: s.collectionSel.filter((m) => ids.has(m)) });
  } catch {
    /* engine not up yet: the next poll tries again */
  } finally {
    libraryBusy = false;
  }
}

function importSummary(r: import("./types").ImportResult) {
  const parts = [];
  if (r.added) parts.push(`Added ${r.added} file${r.added > 1 ? "s" : ""}`);
  if (r.skipped) parts.push(`${r.skipped} already in the collection`);
  if (r.failed.length) {
    const names = r.failed.slice(0, 3).map((f) => f.path.split(/[\\/]/).pop()).join(", ");
    parts.push(`${r.failed.length} couldn't be added (${names}${r.failed.length > 3 ? "…" : ""})`);
  }
  if (!parts.length) parts.push("No video or audio files found there");
  st().toast(parts.join(" · "), r.failed.length && !r.added ? "error" : "info");
}

/** Add files and folders (with subfolders) to the Collection. Doesn't transcribe. */
export async function importPaths(paths: string[]) {
  if (!paths.length) return;
  const busy = st().toast(`Adding ${paths.length > 1 ? `${paths.length} items` : paths[0].split(/[\\/]/).pop()}…`);
  try {
    const r = await api.importPaths(paths).finally(() => st().dismiss(busy));
    await refreshLibrary();
    importSummary(r);
  } catch (e) {
    fail(e);
  }
}

export async function importDialog() {
  st().setTab("collection");
  importPaths(await window.desktop.openManyDialog());
}

/** Queue files for transcription (finished, queued and missing ones are skipped by the engine). */
export async function transcribe(ids: string[]) {
  const lib = st().library ?? [];
  const todo = lib.filter((i) => ids.includes(i.mediaId) && !i.missing && (i.status === "new" || i.status === "error"));
  if (!todo.length) {
    st().toast(ids.length ? "Those are already transcribed or queued." : "Nothing selected.");
    return;
  }
  try {
    await api.queue(todo.map((i) => i.mediaId), transcribeOptions());
    await refreshLibrary();
    const total = todo.reduce((a, i) => a + i.duration, 0);
    st().toast(`Queued ${todo.length} file${todo.length > 1 ? "s" : ""} (${fmtDuration(total)} of recordings)`);
  } catch (e) {
    fail(e);
  }
}

export const transcribeAll = () => transcribe((st().library ?? []).map((i) => i.mediaId));
export const transcribeSelected = () => transcribe(st().collectionSel);

export async function cancelTranscription(ids: string[]) {
  const q = st().queue;
  const active = ids.filter((m) => q && (q.current === m || q.pending.includes(m)));
  for (const m of active) await api.cancelQueued(m).catch(() => {});
  await refreshLibrary();
  if (active.length) st().toast(`Cancelled ${active.length > 1 ? `${active.length} transcriptions` : "transcription"} (progress so far is kept)`);
}

export async function removeFromCollection(ids: string[]) {
  for (const m of ids) await api.removeFromLibrary(m).catch(() => {});
  await refreshLibrary();
  st().toast(`Removed ${ids.length > 1 ? `${ids.length} files` : "1 file"} from the collection (the files themselves are untouched)`);
}

/** Set (or, with an empty value, clear) the Bodyworn Camera # of these videos. */
export async function setCamera(ids: string[], camera: string) {
  try {
    await api.setCamera(ids, camera.trim() || null);
    await refreshLibrary();
  } catch (e) {
    fail(e);
  }
}

/** "Set Camera #…" (button and right-click): one number for every selected video. */
export async function setCameraDialog(ids: string[]) {
  const items = (st().library ?? []).filter((i) => ids.includes(i.mediaId));
  if (!items.length) return;
  const current = new Set(items.map((i) => i.camera ?? ""));
  const title = items.length > 1 ? `Bodyworn Camera # for ${items.length} videos` : `Bodyworn Camera # for “${items[0].name}”`;
  const v = await st().ask(title, current.size === 1 ? [...current][0] : "");
  if (v === null) return;
  await setCamera(items.map((i) => i.mediaId), v);
  st().toast(v.trim() ? `Bodyworn Camera # ${v.trim()} set for ${items.length > 1 ? `${items.length} videos` : items[0].name}`
    : `Bodyworn Camera # cleared for ${items.length > 1 ? `${items.length} videos` : items[0].name}`);
}

let focusN = 0;
/** Jump the open video to `t` and make the search match there the current one. */
function focusAt(t: number, mediaId: string) {
  useApp.setState({ searchFocus: { t, n: ++focusN } });
  seekWhenReady(t, mediaId);
}

/** Double-click in the Collection: open in the Video tab (same file: just switch tabs).
 *  `search` prefills the Video tab's search; `at` jumps to that time (a search instance). */
export function openFromCollection(mediaId: string, search = "", at?: number) {
  const it = st().library?.find((i) => i.mediaId === mediaId);
  if (!it) return;
  if (it.missing) {
    st().toast(`“${it.name}” has been moved or deleted, so it can't be opened.`, "error");
    return;
  }
  if (st().media?.mediaId === mediaId) {
    useApp.setState({ tab: "video", ...(search ? { videoSearch: search } : {}) });
    if (at != null) focusAt(at, mediaId);
    return;
  }
  // the last video of the case: back where it was left (unless jumping to a search instance)
  const r = resume?.open === mediaId ? resume : null;
  resume = null;
  if (r && at == null) {
    openPath(it.path, { mediaId, search: search || r.vq || "", at: r.t || undefined, restore: r });
    return;
  }
  openPath(it.path, { mediaId, search, at });
}

export async function openDialog() {
  const p = await window.desktop.openVideoDialog();
  if (p) openPath(p);
}


export function retry() {
  const m = st().media;
  if (m) openPath(m.path, { mediaId: m.mediaId });   // resumes from saved chunks
}

// ── selection helpers ──────────────────────────────────────────────────────

export function selectionTimes(r: WordRange | null = st().selection): [number, number] | null {
  const w = st().words;
  if (!r || !w[r[0]] || !w[r[1]]) return null;
  return [w[r[0]].start, w[r[1]].end];
}

export function selectionText(withMeta: boolean, r: WordRange | null = st().selection): string {
  const { words, transcript } = st();
  if (!r) return "";
  const names = Object.fromEntries((transcript?.speakers ?? []).map((s) => [s.id, s.name]));
  if (!withMeta) return words.slice(r[0], r[1] + 1).map((w) => w.text).join(" ");
  const lines: string[] = [];
  let cur = "", spk: string | null = null;
  for (const w of words.slice(r[0], r[1] + 1)) {
    if (w.speaker !== spk) {
      if (cur) lines.push(cur);
      spk = w.speaker;
      cur = `[${fmtTs(w.start)}] ${names[w.speaker] ?? "Unknown"}: ${w.text}`;
    } else cur += " " + w.text;
  }
  if (cur) lines.push(cur);
  return lines.join("\n");
}

/** The open video's Bodyworn Camera # (from the Collection), or null. */
export function currentCamera(): string | null {
  const { library, media } = st();
  return library?.find((i) => i.mediaId === media?.mediaId)?.camera || null;
}

/** What Copy (⌘C / Ctrl+C, right-click → Copy) puts on the clipboard: the selected words with the
 *  camera number and time range in front, e.g. "[BWC-09278 05:13-06:29] lazy brown dog".
 *  Without a camera number: "[05:13-06:29] lazy brown dog". */
export function copyText(r: WordRange | null = st().selection): string {
  const t = selectionTimes(r);
  const text = selectionText(false, r);
  if (!t || !text) return "";
  const cam = currentCamera();
  return `[${cam ? cam + " " : ""}${fmtTs(t[0])}-${fmtTs(t[1])}] ${text}`;
}

export async function copySelection(withMeta = false) {
  const text = withMeta ? selectionText(true) : copyText();
  if (!text) return;
  await navigator.clipboard.writeText(text);
  st().toast("Copied");
}

export function playSelection() {
  const t = selectionTimes();
  if (!t || !player.el) return;
  seek(t[0]);
  player.stopAt = t[1];
  player.el.play();
}

// ── exports ────────────────────────────────────────────────────────────────

/** "Show in Finder" (Mac) / "Show in Explorer" (Windows) / "Show in folder". */
export const showInLabel = () => ({ darwin: "Show in Finder", win32: "Show in Explorer" } as Record<string, string>)[window.desktop?.platform] ?? "Show in folder";

const shown = (file: string) => ({ label: showInLabel(),
  run: () => window.desktop.showItemInFolder(file) });

/** Clip Video (toolbar, menus, right-click): opens the dialog with "Include transcript?". */
export function clipVideo() {
  if (!st().media || !selectionTimes()) {
    st().toast("Select some words in the transcript (or drag on the waveform) first.");
    return;
  }
  useApp.setState({ clipOpen: true, menu: null });
}

/** Save the selection as a clip: .mp4 with sound (sound only, .m4a, for a file with no picture).
 *  With `withTranscript`, a matching PDF transcript (speakers + times, timed to the clip) is saved next to it. */
export async function exportSelection(withTranscript = false) {
  const { media, options } = st();
  const t = selectionTimes();
  if (!media || !t) {
    st().toast("Select some words in the transcript (or drag on the waveform) first.");
    return;
  }
  const kind: ClipKind = media.hasVideo ? "video" : "audio";
  const ext = kind === "audio" ? "m4a" : "mp4";
  const out = await window.desktop.saveDialog({
    defaultName: `${fileStem(media.path)} ${fileTs(t[0])}-${fileTs(t[1])}.${ext}`,
    filters: kind === "audio" ? [{ name: "Audio", extensions: [ext] }]
      : [{ name: "Video", extensions: ["mp4"] }],
  });
  if (!out) return;
  const busy = st().toast("Saving clip…");
  try {
    const r = await api.exportClip({ mediaId: media.mediaId, start: t[0], end: t[1], kind,
      mode: options.clipMode, audioFormat: "m4a", padding: options.clipPaddingS, outPath: out,
      transcript: withTranscript && !!st().transcript })
      .finally(() => st().dismiss(busy));
    const names = r.files.map((f) => f.split(/[\\/]/).pop());
    st().toast(`Saved ${names.join(" and ")}`, "info", shown(r.files[0]));
  } catch (e) {
    fail(e);
  }
}

const FORMAT_NAMES: Record<ExportFormat, string> = {
  pdf: "PDF", txt: "Plain text" };

/** `full` = always include timestamps and speakers (the toolbar button), ignoring Settings. */
export async function exportTranscript(format: ExportFormat, full = false) {
  const { media, transcript, options } = st();
  if (!media || !transcript) {
    st().toast("The transcript isn't ready yet.");
    return;
  }
  const out = await window.desktop.saveDialog({ defaultName: `${fileStem(media.path)}.${format}`,
    filters: [{ name: FORMAT_NAMES[format], extensions: [format] }] });
  if (!out) return;
  try {
    const r = await api.exportTranscript({ mediaId: media.mediaId, format, outPath: out,
      timestamps: full || options.exportTimestamps, speakers: full || options.exportSpeakers });
    st().toast(`Saved ${r.file.split(/[\\/]/).pop()}`, "info", shown(r.file));
  } catch (e) {
    fail(e);
  }
}

// ── speakers ───────────────────────────────────────────────────────────────

async function speakerEdit(fn: (mediaId: string) => Promise<import("./types").Transcript>) {
  const m = st().media;
  if (!m) return;
  try {
    st().setTranscript(await fn(m.mediaId));
  } catch (e) {
    fail(e);
  }
}

export async function renameSpeaker(id: string) {
  const s = st().transcript?.speakers.find((x) => x.id === id);
  const name = await st().ask("Rename speaker", s?.name ?? "");
  if (name && name.trim()) await speakerEdit((m) => api.renameSpeaker(m, id, name.trim()));
}

export const recolorSpeaker = (id: string, color: string) => speakerEdit((m) => api.recolorSpeaker(m, id, color));

export const mergeSpeakers = (from: string, into: string) => speakerEdit((m) => api.mergeSpeakers(m, from, into));

export async function assignSelection(speakerId: string, range: WordRange | null = st().selection) {
  if (range) await speakerEdit((m) => api.reassignSpeaker(m, range, speakerId));
}

export async function assignToNewSpeaker(range: WordRange | null = st().selection) {
  if (!range) return;
  const name = await st().ask("New speaker name", `Speaker ${(st().transcript?.speakers.length ?? 0) + 1}`);
  if (name && name.trim()) await speakerEdit((m) => api.createSpeaker(m, name.trim(), range));
}

// ── menu dispatch (native menu + in-app menu bar) ──────────────────────────

export function runMenuAction(a: MenuAction) {
  switch (a) {
    case "file:open": return openDialog();
    case "file:import": return importDialog();
    case "case:new": return newCase();
    case "case:open": return openCaseDialog();
    case "case:save": return saveCase();
    case "options:open": return useApp.setState({ optionsOpen: true, menu: null });
    case "export:clip-video": return clipVideo();
    default:
      if (a.startsWith("case:recent:")) return openCase(a.slice("case:recent:".length));
      return exportTranscript(a.replace("export:", "") as ExportFormat);
  }
}

// ── Collection: Transcribe again, Locate… ──────────────────────────────────

/** Replace finished transcripts (e.g. after changing the speaker count in Settings). Asks first. */
export async function transcribeAgain(ids: string[]) {
  const items = (st().library ?? []).filter((i) => ids.includes(i.mediaId) && i.status === "done" && !i.missing);
  if (!items.length) return;
  const which = items.length > 1 ? `${items.length} files` : `“${items[0].name}”`;
  const ok = await window.desktop.ask({
    message: `Transcribe ${which} again?`,
    detail: "The current transcript is replaced, including any speaker names you've changed. This can't be undone.",
    buttons: ["Transcribe Again", "Cancel"], cancelId: 1, defaultId: 1,
  });
  if (ok !== 0) return;
  const open = st().media;
  const rest = items.filter((i) => i.mediaId !== open?.mediaId);
  try {
    if (rest.length) await api.queue(rest.map((i) => i.mediaId), transcribeOptions(), true);
    // the open file: reload it in the Video tab so its progress and new transcript show there
    if (open && items.some((i) => i.mediaId === open.mediaId)) openPath(open.path, { force: true, mediaId: open.mediaId, stay: st().tab !== "video" });
    await refreshLibrary();
    st().toast(`Transcribing ${which} again`);
  } catch (e) {
    fail(e);
  }
}

/** Reconnect moved files: pick the folder they're in now (searched with its subfolders). */
export async function locateMissing(ids?: string[]) {
  const folder = await window.desktop.openFolderDialog("Locate missing files: choose the folder they're in");
  if (!folder) return;
  try {
    const r = await api.locate(folder, ids);
    await refreshLibrary();
    st().toast(r.found
      ? `Found ${r.found} file${r.found > 1 ? "s" : ""}${r.stillMissing ? ` · ${r.stillMissing} still missing` : ""}`
      : "None of the missing files are in that folder.", r.found ? "info" : "error");
  } catch (e) {
    fail(e);
  }
}

// ── Cases ──────────────────────────────────────────────────────────────────

/** The current "where you left it" state, saved in the case. Which tab is showing isn't saved:
 *  a case always opens on the Collection, with no video loaded. */
export function currentUi(): UiState {
  const s = st();
  const v = player.el;
  const coll = { cq: s.collectionQuery, csel: s.collectionSel, cexp: s.collectionExpanded };
  // the last video hasn't been opened since the case was opened: keep remembering its place
  if (!s.media && resume) return { ...resume, ...coll, playing: false } as UiState;
  return {
    open: s.media?.mediaId ?? null,
    t: v && s.media ? Math.round(v.currentTime * 10) / 10 : 0, playing: !!v && !v.paused,
    vq: s.videoSearch, scroll: Math.round(dom.container?.scrollTop ?? 0), sel: s.selection,
    zoom: Math.round(view.zoomPx * 1000) / 1000, ...coll,
  };
}

/** The last video's place in the case just opened, put back when that video is next opened. */
let resume: Partial<UiState> | null = null;

let restoring = false;
export const isRestoring = () => restoring;

/** Put a case back the way it was left: the Collection (search, selection, expanded results).
 *  The last video isn't loaded until it's opened again (saves memory and time). */
async function restoreUi(ui: Partial<UiState>) {
  restoring = true;
  try {
    await refreshLibrary();
    useApp.setState({ tab: "collection", collectionQuery: ui.cq ?? "", collectionSel: ui.csel ?? [], collectionExpanded: ui.cexp ?? [] });
    resume = ui.open ? { open: ui.open, t: ui.t, vq: ui.vq, scroll: ui.scroll, sel: ui.sel, zoom: ui.zoom } : null;
  } finally {
    // let the restored state settle before autosave starts watching again
    setTimeout(() => { restoring = false; }, 1500);
  }
}

function applyCase(c: CaseInfo) {
  useApp.setState({ caseInfo: c });
  window.desktop.setRecent?.(c.recent).catch(() => {});
}

/** On startup: reopen the case that was open last time, as it was left. */
export async function startup() {
  for (let i = 0; i < 600; i++) {          // the engine may still be starting (slow first start after installing)
    try {
      const c = await api.getCase();
      applyCase(c);
      await restoreUi(c.ui);
      break;
    } catch {
      await sleep(500);
    }
  }
  // opened by double-clicking a .case file in Explorer / Finder
  const launch = await window.desktop.launchCase?.().catch(() => null);
  if (launch) await openCase(launch);
}

/** An untitled case with files in it would be lost by New/Open: offer to save it first.
 *  Returns false if the user cancelled. (A saved case autosaves, so it never asks.) */
async function okToLeaveCase(): Promise<boolean> {
  const c = st().caseInfo;
  if (!c?.untitled || !(st().library?.length)) return true;
  const r = await window.desktop.ask({
    message: "Save this case before closing it?",
    detail: `It has ${st().library!.length} file${st().library!.length > 1 ? "s" : ""}. If you don't save, you can't come back to it.`,
    buttons: ["Save…", "Don't Save", "Cancel"], cancelId: 2, defaultId: 0,
  });
  if (r === 2) return false;
  if (r === 0) return saveCase();
  return true;
}

async function switchCase(load: () => Promise<CaseInfo>) {
  if (!(await okToLeaveCase())) return;
  try {
    await api.setCaseState(currentUi()).catch(() => {});   // the case being left keeps its last state
    const c = await load();
    closeVideo();
    useApp.setState({ library: null, collectionSel: [], collectionQuery: "", collectionExpanded: [] });
    applyCase(c);
    await restoreUi(c.ui);
  } catch (e) {
    fail(e);
  }
}

export const newCase = () => switchCase(api.newCase);

export async function openCaseDialog() {
  const p = await window.desktop.openCaseDialog();
  if (p) openCase(p);
}

export function openCase(path: string) {
  if (st().caseInfo?.path === path) return;
  return switchCase(() => api.openCase(path));
}

/** Save Case: asks where the first time; afterwards the case saves itself as it changes.
 *  Returns false if the user cancelled the save dialog. */
export async function saveCase(): Promise<boolean> {
  const c = st().caseInfo;
  let path: string | null = null;
  if (!c || c.untitled) {
    path = await window.desktop.saveDialog({ defaultName: "Untitled case.case", filters: [{ name: "Case", extensions: ["case"] }] });
    if (!path) return false;
  }
  try {
    const saved = await api.saveCase(path, currentUi());
    applyCase(saved);
    st().toast(c?.untitled ? `Saved “${saved.name}”. From now on it saves itself as you work.` : `Saved “${saved.name}”`);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}
