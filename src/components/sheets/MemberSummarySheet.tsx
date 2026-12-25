/** Summary report: one result card per member — size, spans, analysis diagrams, governing checks, reactions. */

import { fmt } from "@/engine/core/fmt";
import type { AnyResult, ProjectDesign } from "@/engine/project";
import { analysisOf } from "@/lib/model3d";
import { DC } from "../report/diagramColors";
import { INK, T, TS } from "../report/drafting";
import { Expr } from "../report/math";
import { Flag, Sheet, SheetTitle, Status } from "../report/primitives";
import { fmtCapacity, fmtDemand } from "./blocks";
import { f3, footers, titleFields, type SheetMeta } from "./common";
import { spansText } from "./PackageSheets";

/** checks printed on a card; the full report prints them all */
const TOP = 4;

function DiagramStrip({ r }: { r: AnyResult }) {
  const a = analysisOf(r);
  const d = a?.diagrams;
  if (!a || !d) return null;
  const L = a.analysis.totalLength;
  const strips = [
    { name: "V", unit: "lb", xs: d.shearX, ys: [d.Vmax, d.Vmin], c: DC.shear, up: 1, dp: 0 },
    { name: "M", unit: "lb-ft", xs: d.x, ys: [d.Mmax, d.Mmin], c: DC.moment, up: -1, dp: 0 },
    {
      name: "Δ",
      unit: "in",
      xs: d.x,
      ys: d.deflMin ? [d.defl, d.deflMin] : [d.defl],
      c: DC.defl,
      up: -1,
      dp: 3,
    },
  ];
  const w = 144;
  return (
    <svg viewBox="0 0 470 58" width="100%" role="img" aria-label={`${r.mark}: shear, moment and deflection`}>
      {strips.map((s, k) => {
        const x0 = 6 + k * (w + 13);
        const all = s.ys.flat().map((v) => v * s.up);
        const top = Math.max(0, ...all);
        const range = top + Math.max(0, ...all.map((v) => -v)) || 1;
        const y0 = 14 + (top / range) * 36;
        const sx = (x: number) => x0 + (x / L) * w;
        const sy = (v: number) => y0 - ((v * s.up) / range) * 36;
        const peak = s.ys.flat().reduce((p, v) => (Math.abs(v) > Math.abs(p) ? v : p), 0);
        const pts = (ys: number[]) => s.xs.map((x, i) => `${sx(x)},${sy(ys[i])}`).join(" ");
        return (
          <g key={s.name}>
            <text x={x0} y={8} style={T}>
              <tspan fontWeight={700}>{s.name}</tspan>
              <tspan style={TS}>
                {" "}
                max {fmt(Math.abs(peak), s.dp)} {s.unit}
              </tspan>
            </text>
            {s.ys.map((ys, i) => (
              <g key={i}>
                <polygon points={`${sx(s.xs[0])},${y0} ${pts(ys)} ${sx(L)},${y0}`} fill={s.c} fillOpacity={DC.tint} />
                <polyline points={pts(ys)} fill="none" stroke={s.c} strokeWidth={1.2} strokeLinejoin="round" />
              </g>
            ))}
            <line x1={x0} y1={y0} x2={x0 + w} y2={y0} stroke={INK} strokeWidth={0.7} />
            {a.analysis.supports.map((x) => (
              <path key={x} d={`M ${sx(x)} ${y0} l -2.6 4.4 h 5.2 z`} fill="#fff" stroke={INK} strokeWidth={0.6} />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

function Card({ r }: { r: AnyResult }) {
  const checks = [...r.checks].sort(
    (a, b) => Number(b === r.governing) - Number(a === r.governing) || b.ratio - a.ratio,
  );
  const shown = checks.slice(0, TOP);
  const cell = "border border-black px-2 py-[2px] text-left";
  return (
    <div className="border border-black">
      <table className="w-full border-collapse text-[9.5pt] leading-snug">
        <tbody>
          <tr className="border-b border-black">
            <td className="px-2 py-1 font-bold">
              {r.mark} — {r.title}
            </td>
            <td className="px-2 py-1 text-right">
              Governing D/C <b>{f3(r.governing.ratio)}</b> <Status pass={r.pass} />
            </td>
          </tr>
          <tr>
            <td colSpan={2} className="px-2 pt-1">
              <b>{r.callout}</b>
              {spansText(r) === "—" ? "" : ` — ${spansText(r)}`}
            </td>
          </tr>
        </tbody>
      </table>
      <div className="px-2 pt-1">
        <DiagramStrip r={r} />
      </div>
      <div className="px-2 pt-1 pb-2">
        <table className="w-full border-collapse text-[8.5pt] leading-snug">
          <thead>
            <tr>
              {["Check", "Demand", "Capacity", "D/C"].map((h) => (
                <th key={h} className={`${cell} font-bold`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((c, i) => (
              <tr key={i}>
                <td className={cell}>
                  <Expr inline>{c.name}</Expr>
                  {c.combo && c.combo !== "—" ? ` [${c.combo}]` : ""}
                </td>
                <td className={cell}>{fmtDemand(c)}</td>
                <td className={cell}>{fmtCapacity(c)}</td>
                <td className={cell}>{Number.isFinite(c.ratio) ? f3(c.ratio) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="pt-1 text-[8.5pt]">
          {checks.length > TOP ? `${checks.length - TOP} further checks, all D/C ≤ ${f3(checks[TOP].ratio)}. ` : ""}
          {r.reactions.length
            ? `Reactions (max down, ASD): ${r.reactions.map((x) => `${x.name} ${fmt(x.maxDown, 0)} lb`).join(", ")}.`
            : ""}
        </div>
      </div>
    </div>
  );
}

export function MemberSummarySheet({
  m,
  design,
  ids,
  level,
}: {
  m: SheetMeta;
  design: ProjectDesign;
  ids: string[];
  level: string;
}) {
  const ft = footers(m);
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first}>
      <SheetTitle
        title={`Member results — ${level}`}
        subtitle={<>Governing combination diagrams and highest-utilization checks; {m.cycle.label}</>}
      />
      {ids.map((id) => {
        const o = design.outcomes.get(id);
        return (
          <tr key={id} className="avoid-break keep-whole">
            <td colSpan={2} className="px-1 pt-2 pb-2">
              {o?.result ? (
                <Card r={o.result} />
              ) : (
                <div className="border border-black px-2 py-1 text-[9.5pt]">
                  <Flag>
                    {o?.spec.mark ?? "?"} — not designed: {o?.error}
                  </Flag>
                </div>
              )}
            </td>
          </tr>
        );
      })}
    </Sheet>
  );
}
