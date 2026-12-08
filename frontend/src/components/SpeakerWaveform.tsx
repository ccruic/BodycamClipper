import { useEffect, useRef } from "react";
import type WaveSurfer from "wavesurfer.js";
import { player, useApp } from "../store";
import type { Segment } from "../lib/types";

const SILENCE = "#555";
const DEFAULT = "#4f7cff";    // before speakers are known
const BAR = 2, GAP = 1;       // css px

/** Draws the waveform with each stretch colored by who is speaking (played part brighter).
 *  Sits underneath wavesurfer, which stays on top (transparent) for the cursor, timeline,
 *  regions, clicking and zoom. Follows wavesurfer's zoom and scroll. */
export default function SpeakerWaveform({ ws, height }: { ws: WaveSurfer | null; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const peaks = useApp((s) => s.peaks);
  const transcript = useApp((s) => s.transcript);
  const duration = useApp((s) => s.media?.duration ?? 0);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !ws || !peaks || !peaks.data.length || !duration) return;
    const data = peaks.data, pps = peaks.perSecond;
    let max = 0;
    for (let k = 0; k < data.length; k++) max = Math.max(max, Math.abs(data[k]));
    max = max || 1;
    const segs: Segment[] = transcript?.segments ?? [];
    const starts = segs.map((s) => s.start);
    const colors = Object.fromEntries((transcript?.speakers ?? []).map((s) => [s.id, s.color]));

    const colorAt = (t: number) => {
      if (!transcript) return DEFAULT;
      let lo = 0, hi = starts.length - 1, k = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (starts[m] <= t) { k = m; lo = m + 1; } else hi = m - 1; }
      if (k < 0) return SILENCE;
      const s = segs[k];
      if (t > s.end + 0.25) return SILENCE;
      // inside a segment but in a pause between its words -> still that speaker
      return colors[s.speaker] ?? DEFAULT;
    };

    let raf = 0;
    const draw = () => {
      raf = 0;
      const w = c.clientWidth, h = c.clientHeight;
      if (!w || !h) return;
      const dpr = devicePixelRatio || 1;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      const g = c.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const wrapper = ws.getWrapper();
      const total = Math.max(wrapper.scrollWidth, w);
      const scroll = ws.getScroll();
      const t0 = (scroll / total) * duration, t1 = ((scroll + w) / total) * duration;
      const now = player.el?.currentTime ?? 0;
      const mid = h / 2;
      for (let x = 0; x < w; x += BAR + GAP) {
        const a = t0 + (x / w) * (t1 - t0), b = t0 + ((x + BAR + GAP) / w) * (t1 - t0);
        const i0 = Math.max(0, Math.floor(a * pps)), i1 = Math.min(data.length / 2, Math.max(i0 + 1, Math.ceil(b * pps)));
        let amp = 0;
        for (let i = i0; i < i1; i++) amp = Math.max(amp, Math.abs(data[2 * i]), Math.abs(data[2 * i + 1]));
        const bh = Math.max(1, (amp / max) * (h - 4));
        g.globalAlpha = b <= now ? 1 : 0.5;
        g.fillStyle = colorAt((a + b) / 2);
        g.fillRect(x, mid - bh / 2, BAR, bh);
      }
      g.globalAlpha = 1;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
    draw();
    const subs = [ws.on("scroll", schedule), ws.on("zoom", schedule), ws.on("redraw", schedule),
      ws.on("timeupdate", schedule), ws.on("seeking", schedule)];
    const ro = new ResizeObserver(schedule);
    ro.observe(c);
    return () => { subs.forEach((u) => u()); ro.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [ws, peaks, transcript, duration]);

  return <canvas ref={canvas} className="speaker-wave" style={{ height }} />;
}
