import { useEffect } from "react";
import { useApp } from "../store";
import { refreshLibrary } from "../lib/actions";

/** Keeps the Collection and the queue up to date (every second while something is processing or
 *  the Collection tab is open, otherwise every few seconds), and keeps the computer awake while the
 *  queue runs. */
export function useLibraryPoll() {
  useEffect(() => {
    let timer = 0, stopped = false;
    const tick = async () => {
      await refreshLibrary();
      if (stopped) return;
      const { queue, tab } = useApp.getState();
      const busy = !!queue && (!!queue.current || queue.pending.length > 0);
      timer = window.setTimeout(tick, busy || tab === "collection" ? 1000 : 3000);
    };
    tick();
    let awake = false;
    const unsub = useApp.subscribe((s) => {
      const busy = !!s.queue && (!!s.queue.current || s.queue.pending.length > 0);
      if (busy !== awake) {
        awake = busy;
        window.desktop.keepAwake?.(busy).catch(() => {});
      }
    });
    return () => { stopped = true; clearTimeout(timer); unsub(); };
  }, []);
}
