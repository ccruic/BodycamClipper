import { useEffect } from "react";
import * as api from "../lib/api";
import { currentUi, isRestoring, startup } from "../lib/actions";
import { useApp } from "../store";

/** Reopens the last case on startup, then keeps the engine told about "where you left it" so the
 *  case autosaves it. Most changes are sent within a second; the playback position and transcript
 *  scroll (which change constantly while playing) at most every 10 s, and straight away on pause. */
export function useCaseAutosave() {
  useEffect(() => {
    startup();
    let lastMain = "", lastPos = "", lastPosSent = 0;
    const timer = setInterval(() => {
      if (isRestoring() || !useApp.getState().caseInfo) return;
      const { t, scroll, ...main } = currentUi();
      const m = JSON.stringify(main), p = JSON.stringify([t, scroll]);
      const now = Date.now();
      if (m !== lastMain || (p !== lastPos && now - lastPosSent > 10000)) {
        lastMain = m; lastPos = p; lastPosSent = now;
        api.setCaseState({ ...main, t, scroll }).catch(() => {});
      }
    }, 1000);
    // closing the window: send the very latest state (keepalive lets the request outlive the page)
    const onClose = () => { if (!isRestoring() && useApp.getState().caseInfo) api.setCaseState(currentUi(), true).catch(() => {}); };
    addEventListener("beforeunload", onClose);
    return () => { clearInterval(timer); removeEventListener("beforeunload", onClose); };
  }, []);

  // window title: the open case
  const name = useApp((s) => s.caseInfo?.name);
  useEffect(() => { document.title = name ? `${name} — Bodycam Clipper` : "Bodycam Clipper"; }, [name]);
}
