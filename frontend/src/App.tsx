import { useEffect } from "react";
import MenuBar from "./components/MenuBar";
import VideoPlayer from "./components/VideoPlayer";
import TranscriptPane from "./components/TranscriptPane";
import WaveformPane from "./components/WaveformPane";
import Splitter, { restoredSplits } from "./components/Splitter";
import DropOverlay from "./components/DropOverlay";
import ContextMenu from "./components/ContextMenu";
import OptionsDialog from "./components/OptionsDialog";
import PromptDialog from "./components/PromptDialog";
import ClipDialog from "./components/ClipDialog";
import Toasts from "./components/Toasts";
import Tabs from "./components/Tabs";
import Collection from "./components/Collection";
import { useLibraryPoll } from "./hooks/useLibraryPoll";
import { useCaseAutosave } from "./hooks/useCaseAutosave";
import { useGlobalKeys } from "./hooks/useGlobalKeys";
import { useApp } from "./store";

/**
 * ┌──────────── MenuBar ────────────┐
 * │ Tabs: Collection | Video        │
 * ├─────────────┬───────────────────┤   Video tab
 * │ VideoPlayer │ TranscriptPane    │
 * ├─────────────┴───────────────────┤
 * │ WaveformPane (speaker colors)   │
 * └─────────────────────────────────┘
 * The Collection tab covers the Video tab's area. The Video tab stays mounted underneath, so
 * switching tabs keeps the video, waveform, selection and scroll exactly as they were.
 */
export default function App() {
  const engineError = useApp((s) => s.engineError);
  const tab = useApp((s) => s.tab);
  useGlobalKeys();
  useLibraryPoll();
  useCaseAutosave();
  useEffect(() => {
    window.desktop.engineUrl().catch((e: Error) =>
      useApp.setState({ engineError: e.message.replace(/^Error invoking remote method 'engine-url': (Error: )?/, "") }));
  }, []);

  return (
    <div className={`app tab-${tab}`} style={restoredSplits()}>
      <MenuBar />
      <Tabs />
      <Collection />
      <VideoPlayer />
      <Splitter orientation="vertical" />
      <TranscriptPane />
      <Splitter orientation="horizontal" />
      <WaveformPane />
      <DropOverlay />
      <ContextMenu />
      <OptionsDialog />
      <PromptDialog />
      <ClipDialog />
      <Toasts />
      {engineError && (
        <div className="engine-error">
          <strong>The transcription engine couldn't start.</strong>
          <pre>{engineError}</pre>
        </div>
      )}
    </div>
  );
}
