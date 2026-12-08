import { useEffect } from "react";
import { player, useApp } from "../store";
import { openDialog } from "../lib/actions";

/** Left pane. Plays the file in place via media:// (no copy, seeks with HTTP ranges). */
export default function VideoPlayer() {
  const media = useApp((s) => s.media);

  // "Play selection" stops at the end of the selection.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = player.el;
      if (v && player.stopAt != null && v.currentTime >= player.stopAt) {
        v.pause();
        player.stopAt = null;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <section className="video pane">
      {media ? (
        <video key={media.path} ref={(el) => { player.el = el; }} src={window.desktop.mediaUrl(media.path)}
          controls preload="auto" onSeeking={() => { player.stopAt = null; }}
          className={media.hasVideo ? "" : "audio-only"} />
      ) : (
        <div className="empty">
          <p>Drop a video anywhere in this window</p>
          <button onClick={openDialog}>Open video…</button>
        </div>
      )}
    </section>
  );
}
