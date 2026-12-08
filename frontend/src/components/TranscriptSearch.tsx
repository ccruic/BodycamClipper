import { useEffect, useMemo, useRef, useState } from "react";
import { dom, player, seek, useApp } from "../store";
import { findMatches } from "../lib/search";

/** Search box above the transcript (words or phrases; commas = several terms). Highlights every match; Enter / ↓ next, Shift+Enter / ↑ previous
 *  (jumps the video there too); Esc clears. ⌘F / Ctrl+F focuses it. */
export default function TranscriptSearch() {
  const words = useApp((s) => s.words);
  const segments = useApp((s) => s.transcript?.segments ?? s.partial);
  const query = useApp((s) => s.videoSearch);
  const setQuery = (q: string) => useApp.setState({ videoSearch: q });
  const [cur, setCur] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => findMatches(words, query), [words, query]);
  const focusN = useApp((s) => s.searchFocus?.n ?? 0);
  const usedFocus = useRef(0);

  // ⌘F / Ctrl+F
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useApp.getState().tab !== "video") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  // while typing: start from the first match at or after the playhead, and show it (no seeking).
  // Opened from a Collection search instance: start from that instance instead.
  useEffect(() => {
    if (!matches.length) { setCur(-1); return; }
    const f = useApp.getState().searchFocus;
    let t = player.el?.currentTime ?? 0;
    if (f && f.n !== usedFocus.current) { t = f.t; usedFocus.current = f.n; }
    const k = matches.findIndex(([a]) => words[a].start >= t - 0.05);
    const first = k < 0 ? 0 : k;
    setCur(first);
    dom.spans[matches[first][0]]?.scrollIntoView({ block: "center" });
  }, [matches, focusN]);   // eslint-disable-line react-hooks/exhaustive-deps

  // highlight (straight on the DOM, like the selection: no re-render of the transcript)
  useEffect(() => {
    const touched: HTMLElement[] = [];
    matches.forEach(([a, b], k) => {
      for (let i = a; i <= b; i++) {
        const el = dom.spans[i];
        if (!el) continue;
        el.classList.add("match");
        if (k === cur) el.classList.add("match-current");
        touched.push(el);
      }
    });
    return () => touched.forEach((el) => el.classList.remove("match", "match-current"));
  }, [matches, cur, segments]);

  const go = (dir: 1 | -1) => {
    if (!matches.length) return;
    const k = cur < 0 ? 0 : (cur + dir + matches.length) % matches.length;
    setCur(k);
    const a = matches[k][0];
    dom.spans[a]?.scrollIntoView({ block: "center" });
    seek(words[a].start);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(-1); }
    else if (e.key === "Escape") { setQuery(""); input.current?.blur(); }
  };

  const mod = window.desktop?.platform === "darwin" ? "⌘F" : "Ctrl+F";
  return (
    <div className="search-bar">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <circle cx="6.5" cy="6.5" r="4.8" /><path d="M10.2 10.2 14.5 14.5" />
      </svg>
      <input ref={input} type="search" value={query} placeholder={`Search transcript (${mod})`} spellCheck={false}
        disabled={!words.length} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown} />
      {query.trim() && (
        <span className="count">{matches.length ? `${cur + 1} of ${matches.length}` : "No matches"}</span>
      )}
      <button className="icon" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => go(-1)}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
      </button>
      <button className="icon" title="Next match (Enter)" disabled={!matches.length} onClick={() => go(1)}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </button>
    </div>
  );
}
