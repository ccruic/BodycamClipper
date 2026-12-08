import { useEffect, useLayoutEffect, useRef } from "react";
import { dom, seek, useApp } from "../store";
import { getSelectionWordRange, selectWordRange } from "../lib/selection";
import { useActiveWord } from "../hooks/useActiveWord";
import SegmentView from "./SegmentView";
import ProgressPanel from "./ProgressPanel";
import TranscriptSearch from "./TranscriptSearch";

/**
 * Right pane. Delegated handlers on the container:
 *   click a word           -> jump the video there
 *   drag across words      -> select (persists, mirrored on the waveform)
 *   right-click            -> selection menu (or speaker menu on a name)
 *   click a speaker name   -> speaker menu (rename / color / merge / reassign paragraph)
 */
export default function TranscriptPane() {
  const transcript = useApp((s) => s.transcript);
  const partial = useApp((s) => s.partial);
  const media = useApp((s) => s.media);
  const selection = useApp((s) => s.selection);
  const source = useApp((s) => s.selectionSource);
  const ref = useRef<HTMLDivElement>(null);
  const segments = transcript?.segments ?? partial;
  const speakers = Object.fromEntries((transcript?.speakers ?? []).map((s) => [s.id, s]));

  // Index word spans after each render of the text (used for highlight + selection).
  useLayoutEffect(() => {
    dom.container = ref.current;
    dom.spans = [];
    ref.current?.querySelectorAll<HTMLElement>("[data-i]").forEach((el) => { dom.spans[Number(el.dataset.i)] = el; });
  }, [segments]);

  useActiveWord();

  // Persistent selection highlight (survives clicking elsewhere, e.g. on the video).
  useEffect(() => {
    if (!selection) return;
    const [a, b] = selection;
    for (let i = a; i <= b; i++) dom.spans[i]?.classList.add("selected");
    if (source === "waveform") {
      selectWordRange(dom.spans, selection);
      dom.spans[a]?.scrollIntoView({ block: "nearest" });
    }
    return () => { for (let i = a; i <= b; i++) dom.spans[i]?.classList.remove("selected"); };
  }, [selection, source, segments]);

  const wordOf = (t: EventTarget) => (t as HTMLElement).closest<HTMLElement>("[data-i]");

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const range = getSelectionWordRange(ref.current!);
    const { words, setSelection } = useApp.getState();
    if (range) {
      setSelection(range, "transcript");
      return;
    }
    const w = wordOf(e.target);
    const ts = (e.target as HTMLElement).closest<HTMLElement>("[data-time]");
    if (w) {
      setSelection(null);
      seek(words[Number(w.dataset.i)].start);
    } else if (ts) {
      seek(Number(ts.dataset.time));
    } else if (!(e.target as HTMLElement).closest(".speaker-label")) {
      setSelection(null);
    }
  };

  const onClick = (e: React.MouseEvent) => {
    const label = (e.target as HTMLElement).closest<HTMLElement>("[data-speaker]");
    if (label) openSpeakerMenu(e, label);
  };

  const openSpeakerMenu = (e: React.MouseEvent, label: HTMLElement) => {
    const seg = label.closest<HTMLElement>("[data-seg]");
    useApp.setState({ menu: { x: e.clientX, y: e.clientY, kind: "speaker", speakerId: label.dataset.speaker,
      segmentId: seg ? Number(seg.dataset.seg) : undefined } });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const label = (e.target as HTMLElement).closest<HTMLElement>("[data-speaker]");
    if (label) return openSpeakerMenu(e, label);
    const st = useApp.getState();
    const w = wordOf(e.target);
    if (w) {
      const i = Number(w.dataset.i);
      if (!st.selection || i < st.selection[0] || i > st.selection[1]) st.setSelection([i, i], "transcript");
    }
    useApp.setState({ menu: { x: e.clientX, y: e.clientY, kind: "selection" } });
  };

  return (
    <div className="transcript-col pane">
    <TranscriptSearch />
    <section ref={ref} className="transcript" onMouseUp={onMouseUp} onClick={onClick} onContextMenu={onContextMenu}>
      <ProgressPanel />
      {!media && (
        <div className="empty">
          <h2>No video open</h2>
          <p>Drop a video into the window, or use File → Open video. The transcript appears here, with speaker names.</p>
          <p className="hint">Click any word to jump the video to it. Select words and right-click to export a clip.</p>
        </div>
      )}
      {segments.map((seg) => <SegmentView key={`${transcript ? "t" : "p"}${seg.id}`} segment={seg} speaker={speakers[seg.speaker]} />)}
      {!transcript && partial.length > 0 && <p className="streaming">Transcribing… speaker names appear when it’s finished.</p>}
    </section>
    </div>
  );
}
