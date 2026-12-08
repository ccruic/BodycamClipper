import { useEffect } from "react";
import { player, seek, useApp } from "../store";
import { copyText, runMenuAction } from "../lib/actions";

/** ⌘1 / ⌘2: Collection / Video tab. On the Video tab: Space play/pause · ←/→ back/forward 5 s
 *  (Shift: 1 s) · Esc clear selection · ⌘C / Ctrl+C copies the selected words with the camera number
 *  and time range in front (copyText). Also wires up the native menu. */
export function useGlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const st = useApp.getState();
      if ((e.metaKey || e.ctrlKey) && (e.key === "1" || e.key === "2") && !st.prompt) {
        e.preventDefault();
        st.setTab(e.key === "1" ? "collection" : "video");
        return;
      }
      if (t.closest("input, textarea, select, [contenteditable]") || st.prompt || st.tab !== "video") return;
      const v = player.el;
      if (e.key === " " && v) {
        e.preventDefault();
        if (v.paused) v.play(); else v.pause();
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && v && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        seek(v.currentTime + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 5));
      } else if (e.key === "Escape") {
        useApp.getState().setSelection(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    // ⌘C / Ctrl+C (and Edit → Copy): on the Video tab with words selected (in the transcript or by
    // dragging on the waveform), copy them with "[camera start-end]" in front. Text boxes copy as usual.
    const onCopy = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      const st = useApp.getState();
      if (t?.closest?.("input, textarea, select, [contenteditable]") || st.prompt || st.tab !== "video") return;
      const text = copyText();
      if (!text || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", text);
    };
    addEventListener("keydown", onKey);
    document.addEventListener("copy", onCopy);
    const off = window.desktop?.onMenu(runMenuAction);
    return () => { removeEventListener("keydown", onKey); document.removeEventListener("copy", onCopy); off?.(); };
  }, []);
}
