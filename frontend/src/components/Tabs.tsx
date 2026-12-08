import { useApp } from "../store";
import { fileStem } from "../lib/format";

const mod = window.desktop?.platform === "darwin" ? "⌘" : "Ctrl+";

/** The two workspaces: Collection (all files + search) and Video (the open file). */
export default function Tabs() {
  const tab = useApp((s) => s.tab);
  const media = useApp((s) => s.media);
  const count = useApp((s) => s.library?.length ?? 0);
  const caseName = useApp((s) => s.caseInfo?.name);
  const setTab = useApp((s) => s.setTab);
  return (
    <nav className="tabs" role="tablist">
      <button role="tab" aria-selected={tab === "collection"} className={tab === "collection" ? "on" : ""}
        title={`Collection (${mod}1)`} onClick={() => setTab("collection")}>
        Collection{caseName ? <span className="file"> · {caseName}</span> : null}{count ? <span className="n">{count}</span> : null}
      </button>
      <button role="tab" aria-selected={tab === "video"} className={tab === "video" ? "on" : ""} disabled={!media}
        title={media ? `Video (${mod}2)` : "Open a video from the Collection first"} onClick={() => setTab("video")}>
        Video{media ? <span className="file"> · {fileStem(media.path)}</span> : null}
      </button>
    </nav>
  );
}
