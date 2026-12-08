import { useEffect } from "react";
import { dom, player, useApp } from "../store";
import { findWordAt } from "../lib/selection";

/** Highlights the word being spoken and keeps it in view. Runs every video frame but touches
 *  the DOM only when the word changes (no React re-render), so hour-long transcripts stay smooth.
 *  - while playing: follows along (pauses for a few seconds after you scroll the transcript yourself)
 *  - after any jump (clicking the waveform, the video's time bar, a word, arrow keys…), playing or
 *    paused: brings that spot into view straight away */
export function useActiveWord() {
  const words = useApp((s) => s.words);
  useEffect(() => {
    let active = -1, raf = 0, userScrollAt = 0, jumped = false;
    // looked up live: the transcript element can be replaced between renders
    const onUserScroll = (e: Event) => { if (dom.container?.contains(e.target as Node)) userScrollAt = Date.now(); };
    // media events don't bubble, but they can be caught on the way down (capture)
    const onSeek = (e: Event) => { if (e.target === player.el) { jumped = true; userScrollAt = 0; } };
    document.addEventListener("wheel", onUserScroll, { passive: true });
    document.addEventListener("touchmove", onUserScroll, { passive: true });
    document.addEventListener("seeked", onSeek, true);

    const reveal = (el: HTMLElement | undefined, smooth: boolean) => {
      const c = dom.container;
      if (!el || !c) return;
      const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
      if (r.top < cr.top + 40 || r.bottom > cr.bottom - 40)
        el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    };

    const tick = () => {
      const v = player.el;
      if (v && words.length) {
        const t = v.currentTime;
        const near = findWordAt(words, t);                       // last word that started before t
        const i = near >= 0 && t > words[near].end + 1.0 ? -1 : near;   // -1 in silence
        if (i !== active) {
          dom.spans[active]?.classList.remove("active");
          dom.spans[i]?.classList.add("active");
          active = i;
          if (!jumped && !v.paused && Date.now() - userScrollAt > 4000) reveal(dom.spans[i], true);
        }
        if (jumped) {
          jumped = false;
          // in a pause between words, show the nearest word so the spot is still visible
          reveal(dom.spans[i >= 0 ? i : Math.max(0, near)], false);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      dom.spans[active]?.classList.remove("active");
      document.removeEventListener("wheel", onUserScroll);
      document.removeEventListener("touchmove", onUserScroll);
      document.removeEventListener("seeked", onSeek, true);
    };
  }, [words]);
}
