/** Form controls in the JoistCalc / StudCalc sidebar style. */

import { createContext, useContext, useState, type ReactNode } from "react";
import { fmtFtIn } from "@/engine/core/fmt";
import { parseQuantity, unitOf, type Unit } from "@/lib/quantity";

/** unit of the value in the field, read from its label */
const UnitContext = createContext<Unit | undefined>(undefined);

export const inputCls =
  "w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground shadow-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export function Section({ title, children, right }: { title: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h2>
        {right}
      </div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

export function Collapsible({ title, children, open }: { title: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="rounded-lg border border-border bg-card p-3 shadow-sm" open={open}>
      <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

export function Field({
  label,
  children,
  error,
  hint,
}: {
  label: ReactNode;
  children: ReactNode;
  error?: string;
  hint?: ReactNode;
}) {
  return (
    <label className="field block space-y-1" data-invalid={error ? "true" : undefined}>
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      <div className={error ? "[&_input]:border-destructive [&_select]:border-destructive" : undefined}>
        <UnitContext.Provider value={unitOf(label)}>{children}</UnitContext.Provider>
      </div>
      {error ? (
        <span className="block text-[11px] font-medium text-destructive">{error}</span>
      ) : hint ? (
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      ) : null}
    </label>
  );
}

export function Grid({ cols = 2, children }: { cols?: 2 | 3 | 4; children: ReactNode }) {
  const c = cols === 2 ? "grid-cols-2" : cols === 3 ? "grid-cols-3" : "grid-cols-4";
  return <div className={`grid ${c} gap-3`}>{children}</div>;
}

export function TextInput({
  value,
  onChange,
  placeholder,
  type = "text",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <input
      className={inputCls}
      type={type}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

const EXAMPLE: Record<Unit, string> = {
  ft: `12'-6", 12.5 or (13.2 + 17.9) / 2`,
  in: `3 1/2, 3.5 or 1'-2"`,
  lb: "2500, 2.5k or 15 * 6",
  pitch: "4, 4:12 or 4/12",
};

/**
 * Numeric input that takes a value as it is written on drawings — feet-inches, fractions, kips — or as
 * arithmetic, in the unit of its field's label. The typed text stays while editing; a value is reported
 * whenever the text reads as one, and leaving the field shows the number. Arrow keys step it.
 */
export function NumberInput({
  value,
  onChange,
  step,
  min,
  max,
  allowEmpty,
  late,
}: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  step?: string;
  min?: number;
  max?: number;
  allowEmpty?: boolean;
  /** taken on Enter or on leaving the field: other members follow this value, and not one half typed */
  late?: boolean;
}) {
  const unit = useContext(UnitContext);
  const show = (v: number | undefined) => (v === undefined ? "" : String(Math.round(v * 1e4) / 1e4));
  /** the text being typed; undefined when the field shows its value */
  const [text, setText] = useState<string>();
  const parsed = text === undefined ? value : parseQuantity(text, unit);
  const plain = text === undefined || /^-?\d*\.?\d*$/.test(text.trim());
  const bad = !!text?.trim() && parsed === undefined;
  const out =
    parsed !== undefined && ((min !== undefined && parsed < min) || (max !== undefined && parsed > max))
      ? min !== undefined && parsed < min
        ? `At least ${min}`
        : `At most ${max}`
      : undefined;
  const take = (t: string) => {
    if (!t.trim()) {
      if (allowEmpty) onChange(undefined);
      return;
    }
    const v = parseQuantity(t, unit);
    if (v !== undefined) onChange(v);
  };
  const leave = () => {
    if (late && text !== undefined) take(text);
    setText(undefined);
  };
  const example = unit ? EXAMPLE[unit] : "12.5 or 3 * 4";
  return (
    <>
      <input
        className={inputCls}
        type="text"
        inputMode="text"
        value={text ?? show(value)}
        aria-invalid={bad || !!out || undefined}
        title={`${unit === "ft" && value ? `${fmtFtIn(value)} — ` : ""}Type ${example}`}
        onChange={(e) => {
          setText(e.target.value);
          if (!late) take(e.target.value);
        }}
        onBlur={leave}
        onKeyDown={(e) => {
          if (e.key === "Enter") leave();
          if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || value === undefined) return;
          e.preventDefault();
          const by = Number(step) || 1;
          const v = Math.round((value + (e.key === "ArrowUp" ? by : -by)) * 1e4) / 1e4;
          setText(undefined);
          onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)));
        }}
      />
      {bad ? (
        <span className="block text-[11px] text-destructive">Not a value yet: type {example}</span>
      ) : out ? (
        <span className="block text-[11px] text-destructive">{out}</span>
      ) : !plain && parsed !== undefined ? (
        <span className="block text-[11px] text-muted-foreground">
          = {show(parsed)}
          {unit === "ft" ? ` ft (${fmtFtIn(parsed)})` : unit === "in" ? " in" : ""}
        </span>
      ) : null}
    </>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }> | readonly T[];
}) {
  const opts = (options as ReadonlyArray<T | { value: T; label: string }>).map((o) =>
    typeof o === "string" ? { value: o, label: o } : o,
  );
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Check({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function SmallButton({
  children,
  onClick,
  title,
  tone,
}: {
  children: ReactNode;
  onClick: () => void;
  title?: string;
  tone?: "danger";
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`text-xs text-muted-foreground ${tone === "danger" ? "hover:text-destructive" : "hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}

export function AddButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground hover:border-primary hover:text-foreground"
    >
      {children}
    </button>
  );
}

export function Badge({ state }: { state: "PASS" | "FAIL" | "ERR" }) {
  const cls = state === "PASS" ? "text-emerald-700" : "text-destructive";
  return <span className={`text-[10px] font-bold ${cls}`}>{state}</span>;
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-[11px] text-muted-foreground">{children}</p>;
}
