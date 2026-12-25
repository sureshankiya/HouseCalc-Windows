/**
 * Member sheet diagrams in the manner of Tekla Tedds output (drafting kit in drafting.tsx):
 * the loading diagram (load blocks by case on the member, supports, span dimensions) and the
 * shear, moment and deflection diagrams from the analysis (envelopes where the live load is
 * pattern-loaded), one colour per quantity, with the extreme values and where they occur.
 */

import type React from "react";
import type { BeamLoad } from "@/engine/analysis/beam";
import { fmt } from "@/engine/core/fmt";
import { Dim, Hatches, INK, LW, PinSupport, T, TS } from "./drafting";
import { DC, LOAD_COLOR, loadColor } from "./diagramColors";

const W = 570;
const X0 = 80;
const X1 = W - 90;
/** filled arrowheads in each diagram colour (marker id = "ah-" + colour without #) */
const MARKER_COLORS = [...new Set([...Object.values(LOAD_COLOR), DC.shear, DC.moment, DC.defl])];
const mk = (c: string) => `url(#ah-${c.slice(1)})`;
function ColorMarkers() {
  return (
    <defs>
      {MARKER_COLORS.map((c) => (
        <marker
          key={c}
          id={`ah-${c.slice(1)}`}
          viewBox="0 0 10 10"
          refX="10"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill={c} />
        </marker>
      ))}
    </defs>
  );
}

function Frame({ title, height, children }: { title: string; height: number; children: React.ReactNode }) {
  const top = 14;
  return (
    <div className="avoid-break mb-1 block">
      <svg
        width="100%"
        viewBox={`0 ${-top} ${W} ${height + top}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={title}
      >
        <Hatches />
        <ColorMarkers />
        <text x={0} y={-4} style={{ ...T, fontSize: 9, fontWeight: 700 }}>
          {title}
        </text>
        {children}
      </svg>
    </div>
  );
}

export interface DiagramGeometry {
  total: number;
  supports: number[];
  /** support names, A, B, ... (or Plate / Ridge) */
  names: string[];
}

export function LoadingDiagram({
  g,
  loads,
  reactions,
  title = "Loading diagram",
  note,
}: {
  g: DiagramGeometry;
  loads: BeamLoad[];
  /** printed under each support, e.g. "R = 1,234 lb" */
  reactions?: string[];
  title?: string;
  note?: string;
}) {
  const sx = (x: number) => X0 + (x / g.total) * (X1 - X0);
  const dist = loads.filter((l) => l.kind !== "point");
  const points = loads.filter((l) => l.kind === "point");
  const band = 13;
  const top = 6 + (points.length ? 20 : 0);
  const beamY = top + dist.length * band + 6;
  const dimY = beamY + 40;
  const height = dimY + (reactions ? 26 : 14);
  const marks = [0, ...g.supports, g.total]
    .filter((v, i, a) => a.findIndex((u) => Math.abs(u - v) < 1e-6) === i)
    .sort((a, b) => a - b);
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 pb-2">
        <Frame title={title} height={height}>
          {dist.map((l, i) => {
            // blocks stack upward from the member, the first load nearest the member
            const y = beamY - 3 - (i + 1) * band;
            const a = sx(l.x1 ?? 0);
            const b = sx(l.x2 ?? g.total);
            const w1 = l.w1 ?? 0;
            const w2 = l.kind === "udl" ? w1 : (l.w2 ?? w1);
            const up = Math.max(w1, w2) < 0;
            const m = Math.max(Math.abs(w1), Math.abs(w2), 1e-9);
            const h1 = (band - 3) * (Math.abs(w1) / m);
            const h2 = (band - 3) * (Math.abs(w2) / m);
            const yb = y + band - 1;
            const n = Math.max(2, Math.min(16, Math.round((b - a) / 22) + 1));
            const value = Math.abs(w1 - w2) < 1e-6 ? fmt(w1, 1) : `${fmt(w1, 1)} – ${fmt(w2, 1)}`;
            const c = loadColor(l.type);
            return (
              <g key={`d${i}`}>
                <polygon
                  points={`${a},${yb} ${a},${yb - h1} ${b},${yb - h2} ${b},${yb}`}
                  fill={c}
                  fillOpacity={0.15}
                  stroke={c}
                  strokeWidth={LW.thin}
                />
                {Array.from({ length: n }, (_, k) => {
                  const x = a + ((b - a) * k) / (n - 1);
                  const hh = h1 + ((h2 - h1) * k) / (n - 1);
                  return (
                    <line
                      key={k}
                      x1={x}
                      y1={up ? yb : yb - hh}
                      x2={x}
                      y2={up ? yb - hh : yb}
                      stroke={c}
                      strokeWidth={LW.thin}
                      markerEnd={mk(c)}
                    />
                  );
                })}
                <text x={X0 - 6} y={yb - 2} textAnchor="end" style={{ ...TS, fill: c, fontWeight: 700 }}>
                  {l.type}
                </text>
                <text x={b + 5} y={yb - 2} style={{ ...TS, fill: c }}>
                  {value} lb/ft
                </text>
              </g>
            );
          })}
          {points.map((l, i) => {
            const x = sx(l.x ?? 0);
            const c = loadColor(l.type);
            return (
              <g key={`p${i}`}>
                <line x1={x} y1={4} x2={x} y2={beamY - 2} stroke={c} strokeWidth={1.2} markerEnd={mk(c)} />
                <text x={x + 3} y={8 + (i % 2) * 8} style={{ ...TS, fill: c, fontWeight: 700 }}>
                  {l.type}: {fmt(l.P ?? 0, 0)} lb
                </text>
              </g>
            );
          })}
          <line x1={X0} y1={beamY} x2={X1} y2={beamY} stroke={INK} strokeWidth={2.2} />
          {g.supports.map((xs, i) => (
            <g key={`s${i}`}>
              <PinSupport x={sx(xs)} y={beamY + 1.1} roller={i > 0} />
              <text x={sx(xs)} y={beamY + 25} textAnchor="middle" style={{ ...T, fontWeight: 700 }}>
                {g.names[i]}
              </text>
            </g>
          ))}
          {marks.slice(0, -1).map((m, i) => (
            <Dim
              key={`l${i}`}
              a={sx(m)}
              b={sx(marks[i + 1])}
              at={dimY}
              from={beamY + 29}
              label={`${fmt(marks[i + 1] - m, 2)} ft`}
            />
          ))}
          {reactions
            ? g.supports.map((xs, i) => (
                <text key={`r${i}`} x={sx(xs)} y={dimY + 20} textAnchor="middle" style={TS}>
                  {reactions[i]}
                </text>
              ))
            : null}
        </Frame>
        {note ? <div className="text-[8.5pt] italic">{note}</div> : null}
      </td>
    </tr>
  );
}

/** points of one curve, with the largest value on each side */
function extreme(xs: number[], ys: number[], sign: 1 | -1) {
  let best = 0;
  for (let i = 1; i < ys.length; i++) if (sign * ys[i] > sign * ys[best] + 1e-9) best = i;
  return ys.length ? { x: xs[best], y: ys[best] } : { x: 0, y: 0 };
}

/** ordinate of a curve at x (stations ascending; steps have two stations at one x) */
function ordinate(xs: number[], ys: number[], x: number) {
  const i = xs.findIndex((v) => v >= x);
  if (i <= 0) return ys[Math.max(i, 0)] ?? 0;
  const dx = xs[i] - xs[i - 1];
  return dx < 1e-9 ? ys[i] : ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / dx;
}

const PLOT_H = 58;

/** one analysis diagram: ordinates hatched and tinted in the quantity colour, extremes marked with value and position */
export function Plot({
  g,
  title,
  xs,
  hi,
  lo,
  color,
  up,
  digits,
  unit,
  dashLo,
}: {
  g: DiagramGeometry;
  title: string;
  xs: number[];
  /** the curve, or the upper envelope */
  hi: number[];
  /** the lower envelope, when it differs */
  lo?: number[];
  color: string;
  /** 1 = positive ordinates plot upward, -1 = downward */
  up: 1 | -1;
  digits: number;
  unit: string;
  dashLo?: boolean;
}) {
  const sx = (v: number) => X0 + (v / g.total) * (X1 - X0);
  const all = lo ? [...hi, ...lo] : hi;
  const top = Math.max(0, ...all.map((v) => v * up));
  const bot = Math.max(0, ...all.map((v) => -v * up));
  const range = top + bot || 1;
  // the side that is only numerical noise keeps no height
  const y0 = 16 + (top / range) * PLOT_H;
  const sy = (v: number) => y0 - ((v * up) / range) * PLOT_H;
  const tiny = 1e-3 * range;
  const grid = [top, top / 2, 0, -bot / 2, -bot].filter(
    (v, i, a) => a.indexOf(v) === i && (v === 0 || Math.abs(v) > 0.12 * range),
  );
  const curve = (ys: number[]) => xs.map((x, i) => `${sx(x)},${sy(ys[i])}`).join(" ");
  const curves = lo ? [hi, lo] : [hi];
  const n = 48;
  const peaks = [extreme(xs, hi, 1), extreme(xs, lo ?? hi, -1)].filter(
    (p, i) => (i ? -p.y : p.y) > Math.max(tiny, 0.004 * range),
  );
  const labelX = (x: number) => Math.min(Math.max(sx(x), X0 + 36), X1 - 36);
  // the support names go down where the value of a peak is over them
  const drop = peaks.some((p) => p.y * up <= 0 && g.supports.some((x) => Math.abs(sx(x) - labelX(p.x)) < 50)) ? 4 : 0;
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 pb-1">
        <Frame title={title} height={PLOT_H + 34 + drop}>
          <rect x={X0} y={16} width={X1 - X0} height={PLOT_H} fill="#f8fafc" />
          {grid.map((v) => (
            <g key={v}>
              <line x1={X0} y1={sy(v * up)} x2={X1} y2={sy(v * up)} stroke="#cbd5e1" strokeWidth={LW.hatch} />
              <text x={X0 - 5} y={sy(v * up) + 2.4} textAnchor="end" style={{ ...TS, fontSize: 6.5, fill: "#475569" }}>
                {fmt(v * up === 0 ? 0 : v * up, digits)}
              </text>
            </g>
          ))}
          {g.supports.map((x, i) => (
            <line
              key={i}
              x1={sx(x)}
              y1={16}
              x2={sx(x)}
              y2={16 + PLOT_H}
              stroke="#64748b"
              strokeWidth={LW.hatch}
              strokeDasharray="2 2"
            />
          ))}
          {xs.length
            ? curves.map((ys, k) => (
                <polygon
                  key={k}
                  points={`${sx(xs[0])},${y0} ${curve(ys)} ${sx(xs[xs.length - 1])},${y0}`}
                  fill={color}
                  fillOpacity={DC.tint}
                />
              ))
            : null}
          {Array.from({ length: n + 1 }, (_, i) => {
            const x = (g.total * i) / n;
            const a = Math.max(0, ...curves.map((ys) => ordinate(xs, ys, x)));
            const b = Math.min(0, ...curves.map((ys) => ordinate(xs, ys, x)));
            return (
              <line
                key={i}
                x1={sx(x)}
                y1={sy(a)}
                x2={sx(x)}
                y2={sy(b)}
                stroke={color}
                strokeOpacity={0.45}
                strokeWidth={LW.hatch}
              />
            );
          })}
          <line x1={X0} y1={y0} x2={X1} y2={y0} stroke={INK} strokeWidth={LW.object} />
          {curves.map((ys, k) => (
            <polyline
              key={k}
              points={curve(ys)}
              stroke={color}
              strokeWidth={k ? 0.9 : 1.6}
              strokeDasharray={k && dashLo ? "4 2" : undefined}
              strokeLinejoin="round"
              fill="none"
            />
          ))}
          {peaks.map((p, i) => {
            const above = p.y * up > 0;
            return (
              <g key={i}>
                <circle cx={sx(p.x)} cy={sy(p.y)} r={2.2} fill={color} stroke="#fff" strokeWidth={0.7} />
                <text
                  x={labelX(p.x)}
                  y={above ? sy(p.y) - 4.5 : sy(p.y) + 9.5}
                  textAnchor="middle"
                  style={{ ...TS, fontWeight: 700 }}
                >
                  {fmt(p.y, digits)} {unit}
                  <tspan style={{ fontWeight: 400, fill: "#475569" }}> at {fmt(p.x, 2)} ft</tspan>
                </text>
              </g>
            );
          })}
          {g.supports.map((x, i) => (
            <text key={i} x={sx(x)} y={PLOT_H + 32 + drop} textAnchor="middle" style={{ ...TS, fontWeight: 700 }}>
              {g.names[i]}
            </text>
          ))}
        </Frame>
      </td>
    </tr>
  );
}

export function ResultDiagrams({
  g,
  d,
  kip,
}: {
  g: DiagramGeometry;
  d: {
    x: number[];
    Mmax: number[];
    Mmin: number[];
    shearX: number[];
    Vmax: number[];
    Vmin: number[];
    defl: number[];
    deflMin?: number[];
    comboLabel: string;
    deflLabel: string;
    patterned: boolean;
  };
  /** print kips and kip-ft (steel sheets) */
  kip?: boolean;
}) {
  const k = (v: number[]) => (kip ? v.map((x) => x / 1000) : v);
  const digits = kip ? 2 : 0;
  const env = d.patterned ? ", envelope" : "";
  const hog = d.patterned || d.Mmin.some((v, i) => Math.abs(v - d.Mmax[i]) > 1e-3 * Math.max(1, Math.abs(v)));
  return (
    <>
      <Plot
        g={g}
        title={`Shear force V (${kip ? "kip" : "lb"}) — ${d.comboLabel}${env}`}
        xs={d.shearX}
        hi={k(d.Vmax)}
        lo={d.patterned ? k(d.Vmin) : undefined}
        color={DC.shear}
        up={1}
        digits={digits}
        unit={kip ? "kip" : "lb"}
        dashLo
      />
      <Plot
        g={g}
        title={`Bending moment M (${kip ? "kip-ft" : "lb-ft"}) — ${d.comboLabel}${env}`}
        xs={d.x}
        hi={k(d.Mmax)}
        lo={hog ? k(d.Mmin) : undefined}
        color={DC.moment}
        up={-1}
        digits={digits}
        unit={kip ? "kip-ft" : "lb-ft"}
        dashLo={d.patterned}
      />
      <Plot
        g={g}
        title={`Deflection Δ (in) — ${d.deflLabel}${d.deflMin ? env : ""}`}
        xs={d.x}
        hi={d.defl}
        lo={d.deflMin}
        color={DC.defl}
        up={-1}
        digits={3}
        unit="in"
        dashLo
      />
      <tr className="avoid-break">
        <td colSpan={2} className="px-1 pb-2 text-[8.5pt] italic">
          Sagging moment and downward deflection plotted below the axis.
          {d.patterned ? " Dashed line: minimum envelope under partial loading (ASCE 7 §4.3.3, §7.5)." : ""}
        </td>
      </tr>
    </>
  );
}
