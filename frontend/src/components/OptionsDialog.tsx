import { useApp, type Options } from "../store";

/** Options from the mockup's menu bar. Transcription settings apply to the next transcription. */
export default function OptionsDialog() {
  const open = useApp((s) => s.optionsOpen);
  const o = useApp((s) => s.options);
  const set = useApp((s) => s.setOptions);
  if (!open) return null;
  const close = () => useApp.setState({ optionsOpen: false });
  const num = (k: keyof Options) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set({ [k]: Math.max(1, Math.min(10, Number(e.target.value) || 1)) } as Partial<Options>);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal options" role="dialog" aria-label="Settings">
        <h2>Settings</h2>
        <h3>Transcription <small>applies the next time a video is transcribed</small></h3>
        <label>Language
          <select value={o.language} onChange={(e) => set({ language: e.target.value as Options["language"] })}>
            <option value="en">English</option>
            <option value="es" disabled>Spanish (coming later)</option>
          </select>
        </label>
        <label>Number of speakers
          <select value={o.speakerMode} onChange={(e) => set({ speakerMode: e.target.value as Options["speakerMode"] })}>
            <option value="auto">Detect automatically</option>
            <option value="exact">Exactly…</option>
            <option value="range">Between…</option>
          </select>
          {o.speakerMode === "exact" && <input type="number" min={1} max={10} value={o.numSpeakers} onChange={num("numSpeakers")} />}
          {o.speakerMode === "range" && <>
            <input type="number" min={1} max={10} value={o.minSpeakers} onChange={num("minSpeakers")} /> and
            <input type="number" min={1} max={10} value={o.maxSpeakers} onChange={num("maxSpeakers")} />
          </>}
        </label>
        <label>Speaker detection
          <select value={o.speakerDetection} onChange={(e) => set({ speakerDetection: e.target.value as Options["speakerDetection"] })}>
            <option value="standard">Standard (most accurate)</option>
            <option value="faster">Faster (about twice as quick)</option>
          </select>
        </label>
        {o.speakerDetection === "faster" && <p className="note">Good for slower computers. Can mix up speakers
          when many different people each talk briefly.</p>}
        <h3>Clips</h3>
        <label>Cut accuracy
          <select value={o.clipMode} onChange={(e) => set({ clipMode: e.target.value as Options["clipMode"] })}>
            <option value="precise">Precise (re-encodes, exact frames)</option>
            <option value="fast">Fast (instant, may start up to a few seconds early)</option>
          </select>
        </label>
        <label>Padding before and after
          <select value={o.clipPaddingS} onChange={(e) => set({ clipPaddingS: Number(e.target.value) })}>
            {[0, 0.15, 0.25, 0.5, 1].map((v) => <option key={v} value={v}>{v} s</option>)}
          </select>
        </label>
        <h3>Transcript export</h3>
        <label className="check"><input type="checkbox" checked={o.exportSpeakers}
          onChange={(e) => set({ exportSpeakers: e.target.checked })} /> Include speaker names</label>
        <label className="check"><input type="checkbox" checked={o.exportTimestamps}
          onChange={(e) => set({ exportTimestamps: e.target.checked })} /> Include timestamps</label>
        <div className="buttons"><button className="primary" onClick={close}>Done</button></div>
      </div>
    </div>
  );
}
