/** Ribbon of the workbench: File menu, tabs, labelled groups, large and small icon commands. */

import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export type MenuEntry =
  | { icon: LucideIcon; label: string; keys?: string; onClick: () => void }
  /** a heading over the entries after it; without text: a rule */
  | { heading: string };

/** the File tab: a menu, not a page of commands */
export function FileMenu({ entries }: { entries: MenuEntry[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        className="h-full bg-primary px-4 text-xs text-primary-foreground hover:brightness-110"
        onClick={() => setOpen(!open)}
      >
        File
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="File"
          className="absolute left-0 top-full z-50 max-h-[calc(100dvh-70px)] w-72 overflow-auto border border-[#7a8794] bg-white py-1 shadow-[0_6px_20px_rgba(0,0,0,0.3)]"
        >
          {entries.map((e, i) =>
            "heading" in e ? (
              <div key={i} className="mt-1 border-t border-border px-3 pb-0.5 pt-1.5 text-[11px] text-muted-foreground">
                {e.heading}
              </div>
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-3 px-3 py-1 text-left text-xs hover:bg-[#d5e6f9]"
                onClick={() => {
                  setOpen(false);
                  e.onClick();
                }}
              >
                <e.icon className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.6} aria-hidden />
                <span className="flex-1">{e.label}</span>
                {e.keys ? <span className="text-muted-foreground">{e.keys}</span> : null}
              </button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

export function RibbonTabs<K extends string>({
  tabs,
  tab,
  onTab,
}: {
  tabs: [K, string][];
  tab: K;
  onTab: (k: K) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Ribbon"
      className="flex min-w-0 items-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
    >
      {tabs.map(([k, name]) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={tab === k}
          className={`whitespace-nowrap border border-b-0 px-3.5 text-xs ${tab === k ? "border-border bg-card" : "border-transparent hover:bg-white/70"}`}
          onClick={() => onTab(k)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function RibbonGroup({
  name,
  children,
  extra,
}: {
  name: string;
  children: ReactNode;
  /** its commands are elsewhere on the screen too: left out where the ribbon would not fit */
  extra?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={name}
      className={`shrink-0 flex-col border-r border-border px-0.5 ${extra ? "hidden min-[1540px]:flex" : "flex"}`}
    >
      <div className="flex flex-1 items-stretch gap-0.5">{children}</div>
      <div className="pt-0.5 text-center text-[10px] leading-none text-muted-foreground">{name}</div>
    </div>
  );
}

interface CommandProps {
  icon: LucideIcon;
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  /** pressed state of a toggle / a selected view */
  on?: boolean;
}

const ON = "border-[#7fb0e4] bg-[#cfe3fa]";
const OFF = "border-transparent enabled:hover:border-[#9cc3ee] enabled:hover:bg-[#e3edf9]";
const ICON = "fill-[#d9e6f5] text-[#1f4e87]";

/** a large command: icon over its label */
export function Command({ icon: Icon, label, title, onClick, disabled, on }: CommandProps) {
  return (
    <button
      type="button"
      title={title ?? label}
      disabled={disabled}
      aria-pressed={on}
      onClick={onClick}
      className={`flex min-w-[50px] max-w-[72px] flex-col items-center justify-start gap-0.5 border px-0.5 pt-1 text-[11px] leading-[1.15] disabled:opacity-40 ${on ? ON : OFF}`}
    >
      <Icon className={`h-6 w-6 shrink-0 ${ICON}`} strokeWidth={1.3} aria-hidden />
      <span className="text-center">{label}</span>
    </button>
  );
}

/** small commands stacked in a column, up to three */
export const Stack = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col justify-start">{children}</div>
);

export function SmallCommand({ icon: Icon, label, title, onClick, disabled, on }: CommandProps) {
  return (
    <button
      type="button"
      title={title ?? label}
      disabled={disabled}
      aria-pressed={on}
      onClick={onClick}
      className={`flex h-[21px] items-center gap-1 whitespace-nowrap border px-1 text-[11px] disabled:opacity-40 ${on ? ON : OFF}`}
    >
      <Icon className={`h-4 w-4 shrink-0 ${ICON}`} strokeWidth={1.4} aria-hidden />
      {label}
    </button>
  );
}

export function CheckCommand({
  label,
  title,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  title: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      title={title}
      className={`flex h-[21px] items-center gap-1.5 whitespace-nowrap px-1.5 text-[11px] ${disabled ? "text-muted-foreground" : ""}`}
    >
      <input type="checkbox" disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
