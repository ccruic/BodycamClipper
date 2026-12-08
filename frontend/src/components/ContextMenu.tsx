import { useApp } from "../store";
import * as A from "../lib/actions";
import { fmtTs } from "../lib/format";
import { PALETTE } from "../lib/palette";
import { Menu, type MenuItem } from "./Menu";
import { collectionMenuItems } from "./Collection";

/** Right-click menu: on a selection (transcript or waveform) or on a speaker name. */
export default function ContextMenu() {
  const menu = useApp((s) => s.menu);
  const transcript = useApp((s) => s.transcript);
  const media = useApp((s) => s.media);
  const selection = useApp((s) => s.selection);
  if (!menu) return null;
  const close = () => useApp.setState({ menu: null });
  const speakers = transcript?.speakers ?? [];
  let items: MenuItem[];

  if (menu.kind === "collection") {
    items = collectionMenuItems(menu.ids ?? []);
  } else if (menu.kind === "speaker" && menu.speakerId) {
    const sp = speakers.find((s) => s.id === menu.speakerId);
    const seg = transcript?.segments.find((s) => s.id === menu.segmentId);
    const segRange: [number, number] | null = seg ? [seg.words[0].i, seg.words[seg.words.length - 1].i] : null;
    const others = speakers.filter((s) => s.id !== menu.speakerId);
    items = [
      { label: `Rename “${sp?.name}”…`, onClick: () => A.renameSpeaker(menu.speakerId!) },
      { label: "Color", submenu: PALETTE.map((c) => ({ label: c === sp?.color ? "✓" : " ", swatch: c,
          onClick: () => A.recolorSpeaker(menu.speakerId!, c) })) },
      { label: `Merge “${sp?.name}” into`, disabled: !others.length,
        submenu: others.map((o) => ({ label: o.name, swatch: o.color, onClick: () => A.mergeSpeakers(menu.speakerId!, o.id) })) },
      { separator: true },
      { label: "This paragraph is spoken by", disabled: !segRange,
        submenu: [...others.map((o) => ({ label: o.name, swatch: o.color, onClick: () => A.assignSelection(o.id, segRange) })),
          { separator: true }, { label: "New speaker…", onClick: () => A.assignToNewSpeaker(segRange) }] },
    ];
  } else {
    const t = A.selectionTimes();
    const ready = !!transcript;
    items = [
      { label: t ? `Selection ${fmtTs(t[0])} – ${fmtTs(t[1])}` : "No selection", disabled: true },
      { separator: true },
      { label: "Clip video…", disabled: !t, onClick: A.clipVideo },
      { separator: true },
      { label: "Play selection", disabled: !t, onClick: A.playSelection },
      { label: "Copy", disabled: !t, onClick: () => A.copySelection(false) },
      { label: "Copy with Speakers", disabled: !t || !ready, onClick: () => A.copySelection(true) },
      { separator: true },
      { label: "Spoken by", disabled: !t || !ready,
        submenu: [...speakers.map((s) => ({ label: s.name, swatch: s.color, onClick: () => A.assignSelection(s.id, selection) })),
          { separator: true }, { label: "New speaker…", onClick: () => A.assignToNewSpeaker(selection) }] },
    ];
  }
  return <Menu x={menu.x} y={menu.y} items={items} onClose={close} />;
}
