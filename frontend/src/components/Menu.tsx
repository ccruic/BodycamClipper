import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label?: string;
  onClick?: () => void;
  disabled?: boolean;
  separator?: boolean;
  shortcut?: string;
  submenu?: MenuItem[];
  swatch?: string;
}

/** Floating menu at (x, y), kept on screen. Used for right-click menus and menu-bar dropdowns. */
export function Menu({ x, y, items, onClose, className = "" }:
  { x: number; y: number; items: MenuItem[]; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLUListElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<number | null>(null);

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ x: Math.min(x, innerWidth - r.width - 4), y: Math.min(y, innerHeight - r.height - 4) });
  }, [x, y]);

  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    setTimeout(() => { addEventListener("mousedown", close); addEventListener("contextmenu", close); });
    addEventListener("keydown", esc);
    addEventListener("blur", onClose);
    return () => {
      removeEventListener("mousedown", close); removeEventListener("contextmenu", close);
      removeEventListener("keydown", esc); removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <ul ref={ref} className={"menu " + className} style={{ left: pos.x, top: pos.y }} role="menu">
      {items.map((it, k) => it.separator ? <li key={k} className="sep" role="separator" /> : (
        <li key={k} role="menuitem" aria-disabled={it.disabled}
          className={(it.disabled ? "disabled " : "") + (it.submenu ? "has-sub" : "")}
          onMouseEnter={() => setOpen(it.submenu ? k : null)}
          onClick={() => { if (!it.disabled && it.onClick) { it.onClick(); onClose(); } }}>
          {it.swatch && <span className="swatch" style={{ background: it.swatch }} />}
          <span className="label">{it.label}</span>
          {it.shortcut && <span className="shortcut">{it.shortcut}</span>}
          {it.submenu && <span className="arrow">▸</span>}
          {it.submenu && open === k && !it.disabled && (
            <SubMenu items={it.submenu} onClose={onClose} />
          )}
        </li>
      ))}
    </ul>
  );
}

function SubMenu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <ul className="menu submenu" role="menu" onClick={(e) => e.stopPropagation()}>
      {items.map((it, k) => it.separator ? <li key={k} className="sep" /> : (
        <li key={k} className={it.disabled ? "disabled" : ""}
          onClick={() => { if (!it.disabled && it.onClick) { it.onClick(); onClose(); } }}>
          {it.swatch && <span className="swatch" style={{ background: it.swatch }} />}
          <span className="label">{it.label}</span>
        </li>
      ))}
    </ul>
  );
}
