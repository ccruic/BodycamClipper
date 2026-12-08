import { useEffect, useState } from "react";
import { useApp } from "../store";
import { clipVideo, exportTranscript, runMenuAction } from "../lib/actions";
import { fileStem, fmtLeft } from "../lib/format";
import { Menu, type MenuItem } from "./Menu";

const mod = window.desktop?.platform === "darwin" ? "⌘" : "Ctrl+";

/** The top bar from the mockup: File · Options · Export, plus the open file's name. */
export default function MenuBar() {
  const media = useApp((s) => s.media);
  const hasTranscript = useApp((s) => !!s.transcript);
  const hasSelection = useApp((s) => !!s.selection);
  const [open, setOpen] = useState<{ name: string; x: number; y: number } | null>(null);
  const dialogOpen = useApp((s) => s.optionsOpen || s.clipOpen || !!s.prompt);
  useEffect(() => { if (dialogOpen) setOpen(null); }, [dialogOpen]);
  const act = (a: MenuAction) => () => runMenuAction(a);
  const tab = useApp((s) => s.tab);
  const recent = useApp((s) => s.caseInfo?.recent ?? []);
  // PROCESSING pill: whenever the queue is working (Collection jobs or the open video)
  const queue = useApp((s) => s.queue);
  const batch = useApp((s) => s.batch);
  const library = useApp((s) => s.library);
  const inQueue = queue ? (queue.current ? 1 : 0) + queue.pending.length : 0;
  const processing = inQueue > 0;
  const pct = Math.round((queue?.progress ?? 0) * 100);
  const nth = batch.length - inQueue + 1;
  const currentName = library?.find((i) => i.mediaId === queue?.current)?.name;

  const menus: Record<string, MenuItem[]> = {
    File: [
      { label: "New case", shortcut: `${mod}N`, onClick: act("case:new") },
      { label: "Open case…", shortcut: `${mod}O`, onClick: act("case:open") },
      { label: "Open recent", disabled: !recent.length,
        submenu: recent.map((r) => ({ label: r.name, onClick: act(`case:recent:${r.path}`) })) },
      { label: "Save case", shortcut: `${mod}S`, onClick: act("case:save") },
      { separator: true },
      { label: "Import video…", shortcut: `${mod}⇧O`, onClick: act("file:import") },
    ],
    Options: [{ label: "Settings…", shortcut: `${mod},`, onClick: act("options:open") }],
    Export: [
      { label: "Transcript as PDF…", shortcut: `${mod}E`, disabled: !hasTranscript, onClick: act("export:pdf") },
      { label: "Transcript as text (TXT)…", disabled: !hasTranscript, onClick: act("export:txt") },
      { separator: true },
      { label: "Clip video…", shortcut: `${mod}⇧E`, disabled: !hasSelection, onClick: act("export:clip-video") },
    ],
  };

  return (
    <nav className="menubar">
      {Object.keys(menus).map((name) => (
        <button key={name} className={open?.name === name ? "open" : ""}
          onMouseDown={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            setOpen(open?.name === name ? null : { name, x: r.left, y: r.bottom });
          }}
          onMouseEnter={(e) => {
            if (open && open.name !== name) {
              const r = e.currentTarget.getBoundingClientRect();
              setOpen({ name, x: r.left, y: r.bottom });
            }
          }}>
          {name}
        </button>
      ))}
      {tab === "video" && <span className="toolbar">
        <button className="tool" disabled={!hasSelection}
          title={hasSelection ? "Save the selected part as a video clip (with sound), optionally with its transcript" : "Select some words or drag on the waveform first"}
          onClick={clipVideo}>Clip Video</button>
        <button className="tool" disabled={!hasTranscript}
          title="Save the whole transcript as a PDF with speakers and timestamps"
          onClick={() => exportTranscript("pdf", true)}>Export Transcript</button>
      </span>}
      <span className="title">{tab === "video" && media ? fileStem(media.path) : ""}</span>
      {processing && (
        <span className="processing" role="status"
          title={`${currentName ? `Transcribing “${currentName}”. ` : ""}${fmtLeft(queue?.etaSeconds ?? null)}${fmtLeft(queue?.etaSeconds ?? null) ? " for everything queued. " : ""}You can keep working.`}>
          <span className="spinner" />PROCESSING
          {batch.length > 1 && <span className="pct">{Math.max(1, nth)} of {batch.length}</span>}
          <span className="pct">{queue?.current ? `${pct}%` : "waiting"}</span>
        </span>
      )}
      {open && <Menu key={open.name} x={open.x} y={open.y} items={menus[open.name]} onClose={() => setOpen(null)} />}
    </nav>
  );
}
