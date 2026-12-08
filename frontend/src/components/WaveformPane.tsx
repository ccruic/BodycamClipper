import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin, { type Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";
import { player, useApp, view } from "../store";
import { wordsInTime } from "../lib/selection";
import { selectionTimes, setCameraDialog } from "../lib/actions";
import SpeakerWaveform from "./SpeakerWaveform";

const MAX_PX_PER_SEC = 400;

function Magnifier({ plus }: { plus: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="6.5" cy="6.5" r="4.8" /><path d="M10.2 10.2 14.5 14.5" /><path d="M4.4 6.5h4.2" />
      {plus && <path d="M6.5 4.4v4.2" />}
    </svg>
  );
}

const SEL_COLOR = "rgba(255, 229, 138, 0.28)";

/**
 * Bottom pane (full width). Shares the <video> element, so playhead and seeking stay in sync.
 * Peaks come precomputed from the engine (no decoding of long audio here).
 *   click: seek · drag: select (mirrored in the transcript) · right-click: clip menu
 *   Ctrl/⌘ + scroll: zoom
 */
export default function WaveformPane() {
  const media = useApp((s) => s.media);
  const peaks = useApp((s) => s.peaks);
  const speakers = useApp((s) => s.transcript?.speakers ?? []);
  const box = useRef<HTMLDivElement>(null);
  const [ws, setWs] = useState<WaveSurfer | null>(null);
  const [waveH, setWaveH] = useState(100);
  const zoomRef = useRef<(factor: number) => void>(() => {});

  useEffect(() => {
    if (!media || !peaks || !player.el || !box.current || !peaks.data.length) return;
    const fit = () => box.current!.clientWidth / Math.max(media.duration, 1);
    const w = WaveSurfer.create({
      container: box.current, media: player.el, peaks: [Float32Array.from(peaks.data)], duration: media.duration,
      height: Math.max(40, box.current.clientHeight - 16), waveColor: "rgba(0,0,0,0)", progressColor: "rgba(0,0,0,0)", cursorColor: "#ffe58a", cursorWidth: 2,
      normalize: true, minPxPerSec: fit(), autoScroll: true, autoCenter: true, hideScrollbar: false, dragToSeek: false,
    });
    const timeline = w.registerPlugin(TimelinePlugin.create({ height: 14, style: { color: "#888", fontSize: "10px" } }));
    void timeline;
    const regions = w.registerPlugin(RegionsPlugin.create());
    regions.enableDragSelection({ color: SEL_COLOR });

    let programmatic = false;
    const fromRegion = (r: Region) => {
      if (programmatic) return;
      const st = useApp.getState();
      st.setSelection(wordsInTime(st.words, r.start, r.end), "waveform");
    };
    regions.on("region-created", (r) => {
      if (programmatic) return;
      regions.getRegions().forEach((o) => o !== r && o.remove());
      fromRegion(r);
    });
    regions.on("region-updated", fromRegion);

    // transcript selection -> region
    const show = () => {
      const st = useApp.getState();
      if (st.selectionSource === "waveform") return;
      programmatic = true;
      regions.clearRegions();
      const t = selectionTimes(st.selection);
      if (t) regions.addRegion({ start: t[0], end: t[1], color: SEL_COLOR, drag: true, resize: true });
      programmatic = false;
    };
    const unsub = useApp.subscribe((s, prev) => { if (s.selection !== prev.selection) show(); });
    w.on("ready", show);

    let px = fit();
    view.zoomPx = 0;
    const zoomTo = (target: number) => {
      px = Math.min(MAX_PX_PER_SEC, Math.max(fit(), target));
      w.zoom(px);
      view.zoomPx = px > fit() + 0.001 ? px : 0;    // 0 = whole file
    };
    const zoomBy = (factor: number) => zoomTo(px * factor);
    // reopening a case: put its zoom back once the waveform is ready
    w.on("ready", () => {
      if (view.restoreZoom) { const z = view.restoreZoom; view.restoreZoom = 0; zoomTo(z); }
    });
    zoomRef.current = zoomBy;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.25 : 0.8);
    };
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      if (useApp.getState().selection) useApp.setState({ menu: { x: e.clientX, y: e.clientY, kind: "selection" } });
    };
    const el = box.current;
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", onContext);
    setWaveH(Math.max(40, el.clientHeight - 16));
    const ro = new ResizeObserver(() => {
      const h = Math.max(40, el.clientHeight - 16);
      setWaveH(h);
      w.setOptions({ height: h });
      if (px < fit() + 0.001) { px = fit(); w.zoom(px); }
    });
    ro.observe(el);
    setWs(w);
    return () => {
      unsub(); ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", onContext);
      setWs(null);
      zoomRef.current = () => {};
      w.destroy();
    };
  }, [media, peaks]);

  const camera = useApp((s) => s.library?.find((i) => i.mediaId === s.media?.mediaId)?.camera ?? null);

  return (
    <section className="waveform pane">
      <div className="wave-head">
        <span className="legend">
          {speakers.map((s) => <span key={s.id}><i style={{ background: s.color }} />{s.name}</span>)}
          {media && <button className={"set-cam" + (camera ? " has" : "")} onClick={() => setCameraDialog([media.mediaId])}
            title={camera ? "Change this video's Bodyworn Camera #" : "Set this video's Bodyworn Camera #"}>
            {camera ? `Camera # ${camera}` : "Set Camera #…"}</button>}
        </span>
        <span className="wave-tools">
          <button className="icon" title="Zoom in" disabled={!ws} onClick={() => zoomRef.current(1.6)}><Magnifier plus /></button>
          <button className="icon" title="Zoom out" disabled={!ws} onClick={() => zoomRef.current(1 / 1.6)}><Magnifier plus={false} /></button>
        </span>
        <span className="hint">{media ? "Drag to select · right-click to export" : ""}</span>
      </div>
      <div className="wave-area">
        <SpeakerWaveform ws={ws} height={waveH} />
        <div ref={box} className="wave-box">
          {media && !peaks && <div className="wave-wait">Preparing waveform…</div>}
        </div>
      </div>
    </section>
  );
}
