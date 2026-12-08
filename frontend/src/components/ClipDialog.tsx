import { useEffect, useRef } from "react";
import { useApp } from "../store";
import { exportSelection, selectionTimes } from "../lib/actions";
import { fmtTs } from "../lib/format";

/** Clip Video: shows the selected range and "Include transcript?" (remembered), then the save dialog. */
export default function ClipDialog() {
  const open = useApp((s) => s.clipOpen);
  const include = useApp((s) => s.options.clipTranscript);
  const setOptions = useApp((s) => s.setOptions);
  const hasVideo = useApp((s) => s.media?.hasVideo ?? true);
  const ready = useApp((s) => !!s.transcript);
  const saveBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) setTimeout(() => saveBtn.current?.focus()); }, [open]);
  if (!open) return null;
  const t = selectionTimes();
  const close = () => useApp.setState({ clipOpen: false });
  const save = () => { close(); exportSelection(include && ready); };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={(e) => e.key === "Escape" && close()}>
      <form className="modal clip" role="dialog" aria-label="Clip Video" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <h2>Clip Video</h2>
        {t && <p className="clip-range">{fmtTs(t[0])} – {fmtTs(t[1])} <span>({Math.max(1, Math.round(t[1] - t[0]))} s)</span></p>}
        {!hasVideo && <p className="clip-note top">This file has no picture, so the clip is saved as sound only.</p>}
        <label className="check">
          <input type="checkbox" checked={include && ready} disabled={!ready}
            onChange={(e) => setOptions({ clipTranscript: e.target.checked })} /> Include transcript?
        </label>
        <p className="clip-note">
          {ready ? "Saves a PDF with the same name next to the clip, with speakers and times that match the clip."
            : "The transcript isn't ready yet."}
        </p>
        <div className="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button ref={saveBtn} type="submit" className="primary">Save Clip…</button>
        </div>
      </form>
    </div>
  );
}
