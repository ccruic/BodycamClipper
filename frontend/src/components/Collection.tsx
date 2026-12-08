import { useEffect, useRef, useState } from "react";
import { useApp } from "../store";
import * as A from "../lib/actions";
import * as api from "../lib/api";
import { fmtDuration, fmtTs } from "../lib/format";
import type { InstancesResult, LibraryItem, SearchHit, SearchResult } from "../lib/types";

const mod = window.desktop?.platform === "darwin" ? "⌘" : "Ctrl+";

/**
 * Collection tab.
 * ┌ [Transcribe All] [Transcribe Selected] [Add…] ┬──────────────────────────────┐
 * │ files, shortest first, with status           │  search across every transcript │
 * └───────────────────────────────────────────────┴──────────────────────────────┘
 * List: click / ⌘-click / Shift-click / checkbox to select, double-click to open in the Video tab,
 * right-click for more. Drop files or folders anywhere on this tab to add them.
 */
export default function Collection() {
  const tab = useApp((s) => s.tab);
  return (
    <section className="collection" hidden={tab !== "collection"}>
      <FileList />
      <SearchPane />
    </section>
  );
}

function StatusBadge({ item }: { item: LibraryItem }) {
  if (item.missing) return <span className="badge missing" title={item.path}>File missing</span>;
  switch (item.status) {
    case "done": return <span className="badge done">✓ Transcribed</span>;
    case "processing": return <span className="badge processing"><span className="spinner" />{Math.round(item.progress * 100)}%</span>;
    case "queued": return <span className="badge queued">Queued</span>;
    case "error": return <span className="badge error" title={item.error ?? ""}>Error</span>;
    default: return <span className="badge new">Not transcribed</span>;
  }
}

/** The Bodyworn Camera # cell: click to type it in (Enter or clicking away saves, Esc cancels). */
function CameraCell({ item }: { item: LibraryItem }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const done = useRef(false);
  const start = (e: React.MouseEvent) => {
    e.stopPropagation();
    done.current = false;
    setValue(item.camera ?? "");
    setEditing(true);
  };
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    if (save && value.trim() !== (item.camera ?? "")) A.setCamera([item.mediaId], value);
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  if (editing) {
    return (
      <input className="cam-input" autoFocus value={value} maxLength={80} spellCheck={false} placeholder="e.g. BWC-1142"
        aria-label={`Bodyworn Camera # for ${item.name}`}
        onChange={(e) => setValue(e.target.value)} onClick={stop} onDoubleClick={stop} onMouseDown={stop}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); }}
        onBlur={() => finish(true)} />
    );
  }
  return (
    <button className={"cam" + (item.camera ? "" : " empty")} onClick={start} onDoubleClick={stop}
      title={item.camera ? "Click to change the Bodyworn Camera #" : "Click to add the Bodyworn Camera #"}>
      {item.camera ?? "+ Add"}
    </button>
  );
}

function FileList() {
  const items = useApp((s) => s.library);
  const sel = useApp((s) => s.collectionSel);
  const openId = useApp((s) => s.media?.mediaId);
  const anchor = useRef<string | null>(null);
  const setSel = (ids: string[]) => useApp.setState({ collectionSel: ids });
  const list = items ?? [];
  const selSet = new Set(sel);
  const todo = list.filter((i) => !i.missing && (i.status === "new" || i.status === "error"));
  const selTodo = todo.filter((i) => selSet.has(i.mediaId));
  const total = list.reduce((a, i) => a + i.duration, 0);
  const done = list.filter((i) => i.status === "done").length;
  const missing = list.filter((i) => i.missing).length;

  const onRowClick = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchor.current) {
      const ids = list.map((i) => i.mediaId);
      const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(id)].sort((x, y) => x - y);
      if (a >= 0) return setSel(ids.slice(a, b + 1));
    }
    anchor.current = id;
    if (e.metaKey || e.ctrlKey) setSel(selSet.has(id) ? sel.filter((m) => m !== id) : [...sel, id]);
    else setSel([id]);
  };
  const toggle = (id: string) => {
    anchor.current = id;
    setSel(selSet.has(id) ? sel.filter((m) => m !== id) : [...sel, id]);
  };
  const onContext = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    const ids = selSet.has(id) ? sel : [id];
    if (!selSet.has(id)) setSel([id]);
    useApp.setState({ menu: { x: e.clientX, y: e.clientY, kind: "collection", ids } });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") { e.preventDefault(); setSel(list.map((i) => i.mediaId)); }
    else if (e.key === "Enter" && sel.length === 1) A.openFromCollection(sel[0]);
    else if (e.key === "Escape") setSel([]);
  };

  return (
    <div className="files">
      <div className="files-head">
        <button className="primary" disabled={!todo.length} onClick={A.transcribeAll}
          title="Transcribe every file that isn't transcribed yet, shortest first">Transcribe All{todo.length ? ` (${todo.length})` : ""}</button>
        <button disabled={!selTodo.length} onClick={A.transcribeSelected}
          title="Transcribe the selected files">Transcribe Selected{selTodo.length ? ` (${selTodo.length})` : ""}</button>
        <button className="add" onClick={A.importDialog} title={`Add video or audio files, or whole folders (${mod}⇧O)`}>Import Video…</button>
      </div>
      {missing > 0 && (
        <div className="missing-bar">
          <span>{missing} file{missing > 1 ? "s have" : " has"} been moved or can't be found.</span>
          <button onClick={() => A.locateMissing()}>Locate…</button>
        </div>
      )}
      {list.length > 0 && (
        <div className="file-cols">
          <input type="checkbox" checked={sel.length === list.length} aria-label="Select all"
            ref={(el) => { if (el) el.indeterminate = sel.length > 0 && sel.length < list.length; }}
            onChange={() => setSel(sel.length === list.length ? [] : list.map((i) => i.mediaId))} />
          <span />
          <span>Filename</span>
          <span>Bodyworn Camera #</span>
          <span>Length</span>
          <span className="st">Status</span>
        </div>
      )}
      {list.length > 0 ? (
        <div className="file-list" role="listbox" aria-multiselectable tabIndex={0} onKeyDown={onKeyDown}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setSel([]); }}>
          {list.map((it) => (
            <div key={it.mediaId} role="option" aria-selected={selSet.has(it.mediaId)} data-id={it.mediaId}
              className={"file-row" + (selSet.has(it.mediaId) ? " sel" : "") + (it.missing ? " missing" : "") + (it.mediaId === openId ? " open" : "")}
              onClick={(e) => onRowClick(e, it.mediaId)} onDoubleClick={() => A.openFromCollection(it.mediaId)}
              onContextMenu={(e) => onContext(e, it.mediaId)} title={it.path}>
              <input type="checkbox" checked={selSet.has(it.mediaId)} onChange={() => toggle(it.mediaId)}
                onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} aria-label={`Select ${it.name}`} />
              <span className="kind" title={it.hasVideo ? "" : "Audio only"}>{it.hasVideo ? "" : "♪"}</span>
              <span className="name">{it.name}</span>
              <CameraCell item={it} />
              <span className="dur">{fmtTs(it.duration)}</span>
              <StatusBadge item={it} />
            </div>
          ))}
        </div>
      ) : (
        <div className="file-empty">
          {items === null ? <p>Loading…</p> : (
            <>
              <div className="drop-icon">⇣</div>
              <h2>Drop videos or folders here</h2>
              <p>They're added to your collection. Transcribe them all at once, then search across every one.</p>
              <button onClick={A.importDialog}>Import Video…</button>
            </>
          )}
        </div>
      )}
      <div className="files-foot">
        {list.length > 0 && <>
          <span>{list.length} file{list.length > 1 ? "s" : ""} · {fmtDuration(total)}</span>
          <span>{done} transcribed</span>
          <span className="tip">Double-click to open</span>
        </>}
      </div>
    </div>
  );
}

function Counts({ hit, terms }: { hit: SearchHit; terms: string[] }) {
  return (
    <span className="counts">
      {terms.map((t, k) => (
        hit.cameraTerms[k] && !hit.counts[k]
          ? <span key={k} className="cam-term" title="Matches this video's Bodyworn Camera #">Camera # {hit.camera} <b>✓</b></span>
          : <span key={k} className={hit.counts[k] ? "" : "zero"}>{t} <b>×{hit.counts[k]}</b></span>
      ))}
    </span>
  );
}

function SearchPane() {
  const query = useApp((s) => s.collectionQuery);
  const tab = useApp((s) => s.tab);
  const doneCount = useApp((s) => s.library?.filter((i) => i.status === "done").length ?? 0);
  const cameras = useApp((s) => (s.library ?? []).map((i) => i.camera ?? "").join("\u0000"));
  const [res, setRes] = useState<SearchResult | null>(null);
  const [resQuery, setResQuery] = useState("");        // the query `res` answers
  const expandedIds = useApp((s) => s.collectionExpanded);
  const expanded = new Set(expandedIds);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // search as you type (debounced); again whenever another transcript finishes
  useEffect(() => {
    if (!query.trim()) { setRes(null); setError(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api.searchAll(query).then((r) => { if (live) { setRes(r); setResQuery(query); setError(null); } })
        .catch((e: Error) => live && setError(e.message));
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [query, doneCount, cameras]);

  // ⌘F on this tab focuses the big search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useApp.getState().tab !== "collection") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); input.current?.focus(); input.current?.select(); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (tab === "collection" && !useApp.getState().menu) input.current?.focus({ preventScroll: true }); }, [tab]);

  const pick = (id: string) => {
    useApp.setState({ collectionSel: [id] });
    document.querySelector(`.file-row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const toggle = (id: string) => useApp.setState({
    collectionExpanded: expanded.has(id) ? expandedIds.filter((m) => m !== id) : [...expandedIds, id] });
  const hitRow = (h: SearchHit, terms: string[]) => (
    <HitRow key={h.mediaId} hit={h} terms={terms} query={resQuery} open={expanded.has(h.mediaId)}
      onToggle={() => toggle(h.mediaId)} onPick={() => pick(h.mediaId)} />
  );

  return (
    <div className="search-all">
      <div className="search-big">
        <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="6.5" cy="6.5" r="4.8" /><path d="M10.2 10.2 14.5 14.5" />
        </svg>
        <input ref={input} type="search" value={query} spellCheck={false}
          placeholder="Search across footage"
          onChange={(e) => useApp.setState({ collectionQuery: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Escape") useApp.setState({ collectionQuery: "" }); }} />
      </div>
      <p className="search-help">
        Type a word or a phrase, like <code>Bob went to the store</code>. Separate terms with commas, like <code>Bob, store</code>, to find files that contain all of them. A Bodyworn Camera #, like <code>BWC-1142</code>, finds that camera's videos.
      </p>

      <div className="search-results">
        {error && <p className="search-note error">{error}</p>}
        {!query.trim() && !doneCount && <p className="search-note">Transcribe some files, then search them all here.</p>}
        {res && query.trim() && (
          <>
            <p className="search-summary">
              {res.results.length
                ? `${res.results.length} file${res.results.length > 1 ? "s" : ""} ${res.terms.length > 1 ? `contain${res.results.length > 1 ? "" : "s"} all ${res.terms.length} terms` : `contain${res.results.length > 1 ? "" : "s"} “${res.terms[0]}”`}`
                : res.terms.length ? "No files contain " + (res.terms.length > 1 ? "all of those terms" : `“${res.terms[0]}”`) : ""}
              {res.results.length > 0 && <span> · {res.results.reduce((a, h) => a + h.total, 0)} matches</span>}
            </p>
            <ul className="hits">{res.results.map((h) => hitRow(h, res.terms))}</ul>
            {res.partial.length > 0 && (
              <>
                <p className="search-summary partial">Partial matches: some terms missing ({res.partial.length})</p>
                <ul className="hits partial">{res.partial.map((h) => hitRow(h, res.terms))}</ul>
              </>
            )}
            {res.notSearched > 0 && (
              <p className="search-note">{res.notSearched} file{res.notSearched > 1 ? "s aren't" : " isn't"} transcribed yet, so {res.notSearched > 1 ? "they weren't" : "it wasn't"} searched.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const MAX_SHOWN = 500;

/** One search result. With more than one instance, a + button expands the list of every instance
 *  (time · speaker · context). Double-click an instance to jump to it in the Video tab; double-click
 *  the result itself to open the file with the search filled in. */
function HitRow({ hit, terms, query, open, onToggle, onPick }: {
  hit: SearchHit; terms: string[]; query: string; open: boolean; onToggle: () => void; onPick: () => void;
}) {
  const [data, setData] = useState<InstancesResult | null>(null);
  const [loadedFor, setLoadedFor] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState(-1);
  const many = hit.total > 1;

  useEffect(() => {
    if (!open || loadedFor === query) return;
    let live = true;
    api.searchOne(hit.mediaId, query)
      .then((r) => { if (live) { setData(r); setLoadedFor(query); setErr(null); setSel(-1); } })
      .catch((e: Error) => live && setErr(e.message));
    return () => { live = false; };
  }, [open, query, loadedFor, hit.mediaId]);

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const list = data && loadedFor === query ? data.instances : null;
  return (
    <li className={"hit" + (open ? " open" : "")} onClick={onPick}
      onDoubleClick={() => A.openFromCollection(hit.mediaId, query)} title="Double-click to open with this search">
      <div className="hit-main">
        {many ? (
          <button className="expand" aria-expanded={open} aria-label={open ? "Hide instances" : "Show all instances"}
            title={open ? "Hide instances" : `Show all ${hit.total} instances`}
            onClick={(e) => { stop(e); onToggle(); }} onDoubleClick={stop}>{open ? "−" : "+"}</button>
        ) : <span className="expand-space" />}
        <div className="hit-body">
          <div className="hit-top">
            <span className="name">{hit.name}</span>
            {hit.camera && <span className="hit-cam" title="Bodyworn Camera #">Camera # {hit.camera}</span>}
            <span className="dur">{fmtTs(hit.duration)}</span>
            <Counts hit={hit} terms={terms} />
          </div>
          {!open && hit.match && <div className="context">{hit.before} <mark>{hit.match}</mark> {hit.after}</div>}
        </div>
      </div>
      {open && (
        <div className="instances" onClick={stop} onDoubleClick={stop}>
          {err && <p className="search-note error">{err}</p>}
          {!list && !err && <p className="search-note">Loading…</p>}
          {list && (
            <ol>
              {list.slice(0, MAX_SHOWN).map((x, k) => (
                <li key={k} className={"inst" + (k === sel ? " sel" : "")} title="Double-click to go to this spot in the Video tab"
                  onClick={() => setSel(k)} onDoubleClick={() => A.openFromCollection(hit.mediaId, query, x.start)}>
                  <span className="t">{fmtTs(x.start)}</span>
                  <span className="who">{x.speaker}</span>
                  <span className="context">{x.before} <mark className={`term${x.term % 4}`}>{x.match}</mark> {x.after}</span>
                </li>
              ))}
            </ol>
          )}
          {list && list.length > MAX_SHOWN && <p className="search-note">Showing the first {MAX_SHOWN} of {list.length}. Open the file to see them all.</p>}
        </div>
      )}
    </li>
  );
}

/** Right-click menu entries for the Collection list (used by ContextMenu). */
export function collectionMenuItems(ids: string[]) {
  const s = useApp.getState();
  const items = (s.library ?? []).filter((i) => ids.includes(i.mediaId));
  const q = s.queue;
  const active = ids.filter((m) => q && (q.current === m || q.pending.includes(m)));
  const todo = items.filter((i) => !i.missing && (i.status === "new" || i.status === "error"));
  const doneItems = items.filter((i) => !i.missing && i.status === "done");
  const missingItems = items.filter((i) => i.missing);
  const one = items.length === 1 ? items[0] : null;
  return [
    { label: "Open", disabled: !one || one.missing, onClick: () => one && A.openFromCollection(one.mediaId) },
    { label: todo.length > 1 ? `Transcribe ${todo.length} files` : "Transcribe", disabled: !todo.length, onClick: () => A.transcribe(ids) },
    { label: active.length > 1 ? `Cancel ${active.length} transcriptions` : "Cancel transcription", disabled: !active.length,
      onClick: () => A.cancelTranscription(ids) },
    { label: doneItems.length > 1 ? `Transcribe ${doneItems.length} files again…` : "Transcribe again…", disabled: !doneItems.length,
      onClick: () => A.transcribeAgain(doneItems.map((i) => i.mediaId)) },
    { label: items.length > 1 ? `Set Bodyworn Camera # for ${items.length} videos…` : "Set Bodyworn Camera #…", disabled: !items.length,
      onClick: () => A.setCameraDialog(items.map((i) => i.mediaId)) },
    ...(missingItems.length ? [{ label: "Locate…", onClick: () => A.locateMissing(missingItems.map((i) => i.mediaId)) }] : []),
    { separator: true },
    { label: A.showInLabel(), disabled: !one || one.missing,
      onClick: () => one && window.desktop.showItemInFolder(one.path) },
    { label: items.length > 1 ? `Remove ${items.length} files from collection` : "Remove from collection", disabled: !items.length,
      onClick: () => A.removeFromCollection(ids) },
  ];
}

