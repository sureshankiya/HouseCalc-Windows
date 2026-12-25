/** Ribbon of the workbench: tabs, labelled groups, large and small icon commands. */

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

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
    <div role="tablist" aria-label="Ribbon" className="flex items-end gap-0.5 overflow-x-auto bg-[#16243a] px-2">
      {tabs.map(([k, name]) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={tab === k}
          className={`whitespace-nowrap rounded-t px-3.5 py-1.5 text-xs font-medium ${tab === k ? "bg-card text-foreground" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}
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
      className={`shrink-0 flex-col border-r border-border px-1.5 last:border-r-0 ${extra ? "hidden min-[1540px]:flex" : "flex"}`}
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

/** a large command: icon over its label */
export function Command({ icon: Icon, label, title, onClick, disabled, on }: CommandProps) {
  return (
    <button
      type="button"
      title={title ?? label}
      disabled={disabled}
      aria-pressed={on}
      onClick={onClick}
      className={`flex w-[58px] flex-col items-center justify-start gap-1 rounded px-0.5 pt-1.5 text-[11px] leading-[1.15] disabled:opacity-40 ${on ? "bg-primary/12 text-primary ring-1 ring-primary/40" : "hover:bg-muted"}`}
    >
      <Icon className="h-5 w-5 shrink-0" strokeWidth={1.6} aria-hidden />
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
      className={`flex h-[21px] items-center gap-1.5 whitespace-nowrap rounded px-1.5 text-[11px] disabled:opacity-40 ${on ? "bg-primary/12 text-primary" : "hover:bg-muted"}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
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
