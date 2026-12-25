/** Right-click menu of the 3D view: commands for the member under the pointer. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  /** keyboard shortcut shown at the right */
  keys?: string;
  off?: boolean;
  go: () => void;
}
export interface MenuGroup {
  /** short items side by side, after this name ("" for none); without it the items are under each other */
  row?: string;
  items: MenuItem[];
}

export function ContextMenu({
  at,
  title,
  groups,
  onClose,
}: {
  /** px in the view */
  at: { x: number; y: number };
  title?: string;
  groups: MenuGroup[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  // inside the view, wherever the click was
  useLayoutEffect(() => {
    const el = box.current;
    const view = el?.offsetParent;
    if (!el || !view) return;
    setPos({
      x: Math.max(0, Math.min(at.x, view.clientWidth - el.offsetWidth - 4)),
      y: Math.max(0, Math.min(at.y, view.clientHeight - el.offsetHeight - 4)),
    });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [at]);
  useEffect(() => {
    const out = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", out, true);
    window.addEventListener("wheel", out, true);
    return () => {
      window.removeEventListener("pointerdown", out, true);
      window.removeEventListener("wheel", out, true);
    };
  }, [onClose]);
  const item = (i: MenuItem, side: boolean) => (
    <button
      key={i.label}
      type="button"
      role="menuitem"
      disabled={i.off}
      className={`flex items-center justify-between gap-4 rounded px-2 py-1 text-left hover:bg-muted focus:bg-muted focus:outline-none disabled:opacity-40 ${side ? "" : "w-full"}`}
      onClick={() => {
        onClose();
        i.go();
      }}
    >
      {i.label}
      {i.keys ? <span className="text-[10px] text-muted-foreground">{i.keys}</span> : null}
    </button>
  );
  return (
    <div
      ref={box}
      role="menu"
      aria-label={title ?? "Model"}
      className="absolute z-20 max-h-full w-72 overflow-y-auto rounded-md border border-border bg-card p-1 text-xs shadow-lg"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // the keys of the 3D view (Esc, Delete, Ctrl+C) are not for the menu
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") onClose();
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
      }}
    >
      {title ? <div className="truncate px-2 py-1 font-semibold">{title}</div> : null}
      {groups
        .filter((g) => g.items.length)
        .map((g, n) => (
          <div key={n} className={n || title ? "mt-1 border-t border-border pt-1" : ""}>
            {g.row !== undefined ? (
              <div className="flex items-center">
                {g.row ? <span className="px-2 text-muted-foreground">{g.row}</span> : null}
                {g.items.map((i) => item(i, true))}
              </div>
            ) : (
              g.items.map((i) => item(i, false))
            )}
          </div>
        ))}
    </div>
  );
}
