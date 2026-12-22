/**
 * A detail from src/lib/details.ts drawn on a calculation sheet: the same primitives the DXF
 * detail sheets use (full-size inches, y up), scaled into a figure with the callouts in a column
 * on the right, leaders to their points, and the footnotes underneath.
 */

import type React from "react";
import type { Detail, Pt } from "@/lib/details";
import { Figure, FIG_W, INK, LW, T, TS } from "./drafting";

const wrap = (s: string, n: number) => {
  const out: string[] = [];
  let line = "";
  for (const w of s.split(" ")) {
    if (line && (line + " " + w).length > n) {
      out.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out;
};

export function DetailFigure({ d }: { d: Detail }) {
  const pts: Pt[] = [];
  for (const p of d.prims) {
    if (p.t === "line") pts.push(p.a, p.b);
    else if (p.t === "dim") {
      // dimension line sits off the measured points: include it and its text
      const len = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) || 1;
      const n = [-(p.b[1] - p.a[1]) / len, (p.b[0] - p.a[0]) / len];
      const o = (p.off || 1) * 1.15;
      pts.push(p.a, p.b, [p.a[0] + n[0] * o, p.a[1] + n[1] * o], [p.b[0] + n[0] * o, p.b[1] + n[1] * o]);
    } else if (p.t === "circle") pts.push([p.c[0] - p.r, p.c[1] - p.r], [p.c[0] + p.r, p.c[1] + p.r]);
    else if (p.t === "earth") pts.push([p.x1, p.y], [p.x2, p.y]);
    else pts.push([p.x, p.y], [p.x + p.w, p.y + p.h]);
  }
  const x0 = Math.min(...pts.map((p) => p[0])) - 4;
  const x1 = Math.max(...pts.map((p) => p[0])) + 4;
  const y0 = Math.min(...pts.map((p) => p[1])) - 4;
  const y1 = Math.max(...pts.map((p) => p[1])) + 4;
  const drawW = FIG_W * 0.58;
  const k = Math.min(drawW / (x1 - x0), 250 / (y1 - y0));
  const H = (y1 - y0) * k;
  const X = (x: number) => (x - x0) * k;
  const Y = (y: number) => (y1 - y) * k;
  const out: React.ReactNode[] = [];
  const ln = (a: Pt, b: Pt, key: string, dash = false, w: number = LW.object) =>
    out.push(
      <line
        key={key}
        x1={X(a[0])}
        y1={Y(a[1])}
        x2={X(b[0])}
        y2={Y(b[1])}
        stroke={INK}
        strokeWidth={w}
        strokeDasharray={dash ? "4 2" : undefined}
      />,
    );
  d.prims.forEach((p, i) => {
    const key = `p${i}`;
    if (p.t === "line") ln(p.a, p.b, key, p.hidden, LW.thin);
    else if (p.t === "rect" || p.t === "wood" || p.t === "conc") {
      out.push(
        <rect
          key={key}
          x={X(p.x)}
          y={Y(p.y + p.h)}
          width={p.w * k}
          height={p.h * k}
          fill={p.t === "conc" ? "url(#h-conc)" : "none"}
          stroke={INK}
          strokeWidth={LW.object}
        />,
      );
      if (p.t === "wood") {
        ln([p.x, p.y], [p.x + p.w, p.y + p.h], `${key}a`, false, LW.thin);
        ln([p.x, p.y + p.h], [p.x + p.w, p.y], `${key}b`, false, LW.thin);
      }
    } else if (p.t === "earth") ln([p.x1, p.y], [p.x2, p.y], key);
    else if (p.t === "circle")
      out.push(
        <circle
          key={key}
          cx={X(p.c[0])}
          cy={Y(p.c[1])}
          r={Math.max(0.8, p.r * k)}
          fill={p.r <= 0.5 ? INK : "none"}
          stroke={INK}
          strokeWidth={LW.thin}
        />,
      );
    else if (p.t === "dim" && p.text) {
      const len = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]);
      if (len < 1e-6) return;
      const u = [(p.b[0] - p.a[0]) / len, (p.b[1] - p.a[1]) / len];
      const n = [-u[1], u[0]];
      const o = p.off || 1;
      const A: Pt = [p.a[0] + n[0] * o, p.a[1] + n[1] * o];
      const B: Pt = [p.b[0] + n[0] * o, p.b[1] + n[1] * o];
      ln(p.a, A, `${key}e1`, false, LW.hatch);
      ln(p.b, B, `${key}e2`, false, LW.hatch);
      ln(A, B, `${key}d`, false, LW.thin);
      for (const [q, j] of [
        [A, 1],
        [B, 2],
      ] as const)
        out.push(
          <line
            key={`${key}t${j}`}
            x1={X(q[0]) - 2.5}
            y1={Y(q[1]) + 2.5}
            x2={X(q[0]) + 2.5}
            y2={Y(q[1]) - 2.5}
            stroke={INK}
            strokeWidth={LW.object}
          />,
        );
      const vertical = Math.abs(u[1]) > Math.abs(u[0]);
      const mx = X((A[0] + B[0]) / 2);
      const my = Y((A[1] + B[1]) / 2);
      out.push(
        <text
          key={`${key}x`}
          x={vertical ? mx - 3 * Math.sign(o || 1) : mx}
          y={vertical ? my : my - 2.5}
          textAnchor="middle"
          transform={vertical ? `rotate(-90 ${mx - 3 * Math.sign(o || 1)} ${my})` : undefined}
          style={TS}
        >
          {p.text}
        </text>,
      );
    }
  });
  // callouts: right-hand column, level with their target where room allows
  const colX = drawW + 18;
  const chars = 44;
  const lh = 8.5;
  const items = d.notes
    .map((nt) => ({ ...nt, lines: wrap(nt.text, chars), py: Y(nt.at[1]), px: X(nt.at[0]) }))
    .sort((a, b) => a.py - b.py);
  let floor = 6;
  for (const it of items) {
    const top = Math.max(floor, it.py - lh / 2);
    it.lines.forEach((l, j) =>
      out.push(
        <text key={`n${it.text}${j}`} x={colX} y={top + j * lh} style={TS}>
          {l}
        </text>,
      ),
    );
    out.push(
      <line
        key={`l${it.text}`}
        x1={colX - 3}
        y1={top - 2.5}
        x2={it.px}
        y2={it.py}
        stroke={INK}
        strokeWidth={LW.hatch}
        markerEnd="url(#ah)"
      />,
    );
    floor = top + it.lines.length * lh + 3;
  }
  const foot = (d.foot ?? []).flatMap((f) => wrap(`* ${f}`, 110));
  const top = Math.max(H, floor) + 12;
  foot.forEach((l, j) =>
    out.push(
      <text key={`f${j}`} x={0} y={top + j * 8} style={TS}>
        {l}
      </text>,
    ),
  );
  return (
    <Figure title={`Detail — ${d.title} (${d.marks.join(", ")})`} height={top + foot.length * 8 + 4}>
      <g style={T}>{out}</g>
    </Figure>
  );
}
