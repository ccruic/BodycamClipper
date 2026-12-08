import { useEffect, useState } from "react";
import { importPaths, openPath } from "../lib/actions";
import { useApp } from "../store";

const OK = /\.(mp4|mov|m4v|mkv|webm|avi|mp3|wav|m4a|aac)$/i;

/** Window-wide drop target. Gets the real file path via the desktop bridge (no upload). */
export default function DropOverlay() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) { depth++; setOver(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const overFn = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      const paths = files.map((f) => window.desktop.getPathForFile(f));
      const st = useApp.getState();
      // Collection tab, several items, or a folder: add to the Collection. Video tab + one file: open it.
      if (st.tab === "collection" || files.length > 1 || !OK.test(files[0].name)) {
        st.setTab("collection");
        importPaths(paths);
      } else {
        openPath(paths[0]);
      }
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", overFn);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter); removeEventListener("dragleave", leave);
      removeEventListener("dragover", overFn); removeEventListener("drop", drop);
    };
  }, []);
  const tab = useApp((s) => s.tab);
  return over ? <div className="drop-overlay"><div>{tab === "collection" ? "Drop to add to the collection" : "Drop to open and transcribe"}</div></div> : null;
}
