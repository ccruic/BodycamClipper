import { useApp } from "../store";
import { retry } from "../lib/actions";
import { fmtEta } from "../lib/format";
import type { Stage } from "../lib/types";

const STAGES: { key: Stage; label: string }[] = [
  { key: "extracting", label: "Reading audio" },
  { key: "transcribing", label: "Transcribing" },
  { key: "diarizing", label: "Identifying speakers" },
  { key: "assembling", label: "Putting it together" },
];

/** Shown at the top of the transcript pane while a job runs (text streams in below it). */
export default function ProgressPanel() {
  const job = useApp((s) => s.job);
  const err = useApp((s) => s.loadError);
  if (err) {
    return (
      <div className="progress-panel error">
        <strong>Transcription stopped</strong>
        <p>{err}</p>
        <button onClick={retry}>Try again</button> <small>(continues from where it stopped)</small>
      </div>
    );
  }
  if (!job || job.status === "done") return null;
  if (job.status === "queued") {
    return (
      <div className="progress-panel">
        <div className="overall"><strong>Waiting</strong> <span>another file is being transcribed. This one is next.</span></div>
        <small>You can play the video meanwhile. Progress shows here once it starts.</small>
      </div>
    );
  }
  return (
    <div className="progress-panel">
      <div className="overall">
        <strong>{Math.round(job.progress * 100)}%</strong> <span>{fmtEta(job.etaSeconds)}</span>
      </div>
      {STAGES.map(({ key, label }) => {
        const v = job.stages[key] ?? 0;
        return (
          <div key={key} className={"stage" + (v >= 1 ? " done" : v > 0 ? " running" : "")}>
            <span>{label}{key === "transcribing" && job.chunksTotal ? ` (part ${Math.min(job.chunksDone + 1, job.chunksTotal)} of ${job.chunksTotal})` : ""}</span>
            <div className="bar"><div style={{ width: `${v * 100}%` }} /></div>
          </div>
        );
      })}
      <small>Transcription and speaker identification run at the same time. You can play the video meanwhile.</small>
    </div>
  );
}
