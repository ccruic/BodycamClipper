import { useEffect, useRef, useState } from "react";
import { useApp } from "../store";

/** Small text prompt (Electron has no window.prompt). */
export default function PromptDialog() {
  const p = useApp((s) => s.prompt);
  const [value, setValue] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p) {
      setValue(p.value);
      setTimeout(() => ref.current?.select());
    }
  }, [p]);
  if (!p) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.resolve(null)}>
      <form className="modal prompt" onSubmit={(e) => { e.preventDefault(); p.resolve(value); }}>
        <h2>{p.title}</h2>
        <input ref={ref} value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && p.resolve(null)} />
        <div className="buttons">
          <button type="button" onClick={() => p.resolve(null)}>Cancel</button>
          <button type="submit" className="primary">OK</button>
        </div>
      </form>
    </div>
  );
}
