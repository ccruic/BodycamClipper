import { memo } from "react";
import type { Segment, Speaker } from "../lib/types";
import { fmtTs } from "../lib/format";

/** One speaker turn: name + time + word spans. Memoized: long transcripts have hundreds. */
function SegmentView({ segment, speaker }: { segment: Segment; speaker?: Speaker }) {
  return (
    <div className="segment" data-seg={segment.id}>
      <div className="seg-head">
        {speaker ? (
          <button className="speaker-label" style={{ color: speaker.color }} data-speaker={speaker.id}
            title="Click to rename, merge or change color">{speaker.name}</button>
        ) : <span className="speaker-label pending">…</span>}
        <span className="timestamp" data-time={segment.start}>{fmtTs(segment.start)}</span>
      </div>
      <p>
        {segment.words.map((w) => (
          <span key={w.i} data-i={w.i}
            className={"word" + (w.confidence != null && w.confidence < 0.5 ? " low-confidence" : "") + (w.crosstalk ? " crosstalk" : "")}>
            {w.text}{" "}
          </span>
        ))}
      </p>
    </div>
  );
}

export default memo(SegmentView);
