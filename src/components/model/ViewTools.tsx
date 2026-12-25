/** Overlays and toolbar parts of the 3D view: view cube, axis triad, contour legend, popover menus. */

import type { LucideIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

export type View = "iso" | "plan" | "bottom" | "front" | "back" | "left" | "side";

const FACES: [View, string, string][] = [
  ["plan", "TOP", "rotateX(90deg)"],
  ["bottom", "BOTTOM", "rotateX(-90deg)"],
  ["front", "FRONT", ""],
  ["back", "BACK", "rotateY(180deg)"],
  ["side", "RIGHT", "rotateY(90deg)"],
  ["left", "LEFT", "rotateY(-90deg)"],
];

/** the cube turns with the camera (its transform is set on every frame); a face sets that view */
export function ViewCube({ cube, onView }: { cube: RefObject<HTMLDivElement | null>; onView: (v: View) => void }) {
  return (
    <div className="absolute right-6 top-5 h-14 w-14" aria-label="View cube" role="group">
      <div ref={cube} className="relative h-full w-full" style={{ transformStyle: "preserve-3d" }}>
        {FACES.map(([v, name, rot]) => (
          <button
            key={v}
            type="button"
            title={`${name.toLowerCase()} view`}
            onClick={() => onView(v)}
            className="absolute inset-0 border border-slate-400 bg-white/90 text-[10px] font-semibold text-slate-600 hover:bg-sky-200"
            style={{ transform: `${rot} translateZ(28px)`, backfaceVisibility: "hidden" }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

const AXES = [
  ["X", "#dc2626"],
  ["Y", "#16a34a"],
  ["Z", "#2563eb"],
] as const;

/** global axes X, Y (plan) and Z (up): line ends set on every frame */
export function Triad({ svg }: { svg: RefObject<SVGSVGElement | null> }) {
  return (
    <svg
      ref={svg}
      viewBox="-34 -34 68 68"
      className="pointer-events-none absolute bottom-2 left-2 h-[68px] w-[68px]"
      aria-hidden
    >
      {AXES.map(([k, c]) => (
        <g key={k} stroke={c} fill={c}>
          <line x1={0} y1={0} x2={0} y2={0} strokeWidth={2} />
          <text stroke="none" fontSize={10} fontWeight={700} textAnchor="middle" dominantBaseline="central">
            {k}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** what the colors of the model stand for */
export function KeyLegend({ items }: { items: [name: string, color: string][] }) {
  return (
    <div className="pointer-events-none absolute bottom-2 right-2 space-y-0.5 rounded border border-border bg-white/95 p-1.5 text-[10px]">
      {items.map(([name, color]) => (
        <div key={name} className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 border border-neutral-400" style={{ background: color }} />
          {name}
        </div>
      ))}
    </div>
  );
}

/** contour scale of the results */
export function Legend({ title, colors, ticks }: { title: string; colors: string[]; ticks: string[] }) {
  return (
    <div className="pointer-events-none absolute bottom-2 right-2 rounded border border-border bg-white/95 p-2 text-[10px]">
      <div className="mb-1 font-semibold">{title}</div>
      <div className="h-2.5 w-48" style={{ background: `linear-gradient(to right, ${colors.join(", ")})` }} />
      <div className="flex w-48 justify-between tabular-nums">
        {ticks.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
    </div>
  );
}

export function IconButton({
  icon: Icon,
  title,
  onClick,
  on,
  disabled,
}: {
  icon: LucideIcon;
  title: string;
  onClick: () => void;
  on?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`rounded p-1.5 disabled:opacity-35 ${on ? "bg-primary/12 text-primary" : "hover:bg-muted"}`}
    >
      <Icon className="h-4 w-4" strokeWidth={1.7} aria-hidden />
    </button>
  );
}

/** a menu of options under its button; closes when focus leaves it */
export function Popover({ label, children, right }: { label: string; children: ReactNode; right?: boolean }) {
  return (
    <details
      className="relative shrink-0 text-xs"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
    >
      <summary className="cursor-pointer select-none block rounded px-2 py-1 hover:bg-muted">{label}</summary>
      <div
        className={`absolute ${right ? "right-0" : "left-0"} top-full z-20 mt-1 flex w-60 flex-col gap-2 rounded-md border border-border bg-card p-3 shadow-lg`}
      >
        {children}
      </div>
    </details>
  );
}
