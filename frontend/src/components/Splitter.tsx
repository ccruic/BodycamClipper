/** Draggable divider between panes. Sizes are remembered between sessions. */
export default function Splitter({ orientation }: { orientation: "vertical" | "horizontal" }) {
  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const app = (e.currentTarget as HTMLElement).closest<HTMLElement>(".app")!;
    const move = (ev: PointerEvent) => {
      const r = app.getBoundingClientRect();
      if (orientation === "vertical") {
        const f = Math.min(0.75, Math.max(0.25, (ev.clientX - r.left) / r.width));
        app.style.setProperty("--left", `${f * 100}fr`);
        app.style.setProperty("--right", `${(1 - f) * 100}fr`);
        localStorage.setItem("split-left", String(f));
      } else {
        const h = Math.min(r.height * 0.6, Math.max(120, r.bottom - ev.clientY));
        app.style.setProperty("--bottom", `${h}px`);
        localStorage.setItem("split-bottom", String(h));
      }
    };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); document.body.classList.remove("dragging"); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    document.body.classList.add("dragging");
  };
  return <div className={orientation === "vertical" ? "split-v" : "split-h"} onPointerDown={onPointerDown}
    role="separator" aria-orientation={orientation} />;
}

export function restoredSplits(): React.CSSProperties {
  const f = Number(localStorage.getItem("split-left"));
  const h = Number(localStorage.getItem("split-bottom"));
  return {
    ...(f ? { "--left": `${f * 100}fr`, "--right": `${(1 - f) * 100}fr` } : {}),
    ...(h ? { "--bottom": `${h}px` } : {}),
  } as React.CSSProperties;
}
