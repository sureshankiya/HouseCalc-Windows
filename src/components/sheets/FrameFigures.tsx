/**
 * Isometric figures of the 3D model for the frame-analysis sheet, drawn as SVG in the report diagram colours, status colours for D/C
 * (prints and exports like the rest of the sheet, no WebGL): physical model, analytical model, deflected
 * shape, shear, bending moment and axial force diagrams and footing reactions. Faces are drawn far to near (painter's order),
 * so walls and members in front hide what is behind them.
 */

import { maxOf, minOf } from "@/lib/extent";
import type React from "react";
import type { Project } from "@/engine/project";
import { combineCases, vectorOf, type FrameCombo, type LateralCase } from "@/lib/frameLateral";
import type { FrameResult } from "@/lib/frameModel";
import { AREAS, BEAMS, POSTS } from "@/lib/kinds";
import { areaBox, areaCorners, type Model3D, type ModelMember, type Stick } from "@/lib/model3d";
import { DC } from "../report/diagramColors";
import { STATUS } from "../report/primitives";

type P3 = [number, number, number];
interface Prim {
  pts: P3[];
  close?: boolean;
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  w?: number;
  dash?: string;
  text?: string;
  color?: string;
  /** larger and bold, for a label on top of the model */
  halo?: boolean;
  /** text anchor point offset in screen px */
  dy?: number;
  /** labels with the larger value are placed first; one that finds no room is left out */
  rank?: number;
  /** drawing order key (larger = nearer = later); default from the points */
  depth?: number;
}

const C30 = Math.cos(Math.PI / 6);
const S30 = Math.sin(Math.PI / 6);
/** isometric view from +X +Y +Z: X to the right and down, Y to the left and down, Z up */
const proj = (v: P3): [number, number] => [(v[0] - v[1]) * C30, (v[0] + v[1]) * S30 - v[2]];
/** nearer on plan is in front; at the same place on plan, the higher */
const depthOf = (pts: P3[]) => pts.reduce((s, v) => s + v[0] + v[1] + 0.02 * v[2], 0) / pts.length;
const add = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];
const unit = (a: P3): P3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const k1 = (v: number) => `${(Math.round(v / 100) / 10).toFixed(1)}`;

/** model in its material colours, results in the diagram colours, status colours for D/C and added supports */
export const COL = {
  wood: "#e6c993",
  engineered: "#c99a5b",
  steel: "#8ea3b8",
  concrete: "#cfd3d8",
  masonry: "#c8b49a",
  wall: "#f6ecd8",
  wallEdge: "#a08a5f",
  shearWall: "#e8a98c",
  shearWallEdge: "#9a3c17",
  framing: "#b98d4f",
  beam: "#1a1a1a",
  post: "#1a1a1a",
  plate: "#8c8c8c",
  pier: "#b4b4b4",
  area: "#9e9e9e",
  added: STATUS.warn,
  light: "#cfcfcf",
  deformed: DC.defl,
  sag: DC.moment,
  hog: DC.axial,
  react: DC.shear,
};
/** D/C in the status colours: OK green, 0.90 – 1.00 orange, over capacity red */
export const dcColor = (r: number) => (r > 1 ? STATUS.fail : r > 0.9 ? STATUS.warn : STATUS.pass);

const W = 720;
const FONT = 8.5;
const MARK = 9; // member marks on the 3D model figures

/** 370 high at most: two figures share a page */
function Iso({ prims, height = 370, sort = false }: { prims: Prim[]; height?: number; sort?: boolean }) {
  const all = prims.flatMap((p) => p.pts.map(proj));
  if (!all.length) return null;
  const x0 = minOf(all.map((p) => p[0]));
  const x1 = maxOf(all.map((p) => p[0]));
  const y0 = minOf(all.map((p) => p[1]));
  const y1 = maxOf(all.map((p) => p[1]));
  const pad = 18;
  const s = Math.min((W - 2 * pad) / (x1 - x0 || 1), (height - 2 * pad) / (y1 - y0 || 1));
  const H = Math.min(height, (y1 - y0) * s + 2 * pad);
  const left = (W - (x1 - x0) * s) / 2;
  const sx = (p: [number, number]) => `${((p[0] - x0) * s + left).toFixed(1)},${((p[1] - y0) * s + pad).toFixed(1)}`;
  // labels, on top of the lines: each clear of the ones before it, moved up or down by whole lines
  const taken: { x: number; y: number; hw: number }[] = [];
  const clear = (x: number, y: number, text: string, size: number, must: boolean) => {
    const hw = text.length * size * 0.3;
    const free = (yy: number) => taken.every((t) => Math.abs(t.y - yy) >= size || Math.abs(t.x - x) >= t.hw + hw);
    const k = [0, 1, -1, 2, -2, 3, -3].find((n) => free(y + n * (size + 1))) ?? (must ? 0 : undefined);
    if (k === undefined) return undefined;
    taken.push({ x, y: y + k * (size + 1), hw });
    return y + k * (size + 1);
  };
  const drawn = sort ? [...prims].sort((a, b) => (a.depth ?? depthOf(a.pts)) - (b.depth ?? depthOf(b.pts))) : prims;
  const list = [
    ...drawn.filter((p) => !p.text),
    ...drawn.filter((p) => p.text).sort((a, b) => (a.rank === b.rank ? 0 : (b.rank ?? 1e12) - (a.rank ?? 1e12))),
  ];
  return (
    <svg viewBox={`0 0 ${W} ${H.toFixed(0)}`} width="100%" style={{ display: "block" }}>
      {list.map((p, i) => {
        if (p.text) {
          const [x, y0] = sx(proj(p.pts[0])).split(",").map(Number);
          const size = p.halo ? MARK : FONT;
          const y = clear(x, y0 + (p.dy ?? -2), p.text, size, p.rank === undefined);
          if (y === undefined) return null;
          return (
            <text
              key={i}
              x={x}
              y={y}
              fontSize={size}
              textAnchor="middle"
              fontFamily="Arial"
              fill={p.color ?? "#000"}
              stroke="#fff"
              strokeWidth={p.halo ? 2 : 1.5}
              paintOrder="stroke"
              fontWeight={p.halo ? "bold" : undefined}
            >
              {p.text}
            </text>
          );
        }
        const d = p.pts.map((v) => sx(proj(v))).join(" ");
        const style = {
          fill: p.close ? (p.fill ?? "none") : "none",
          fillOpacity: p.fillOpacity,
          stroke: p.stroke ?? "#000",
          strokeWidth: p.w ?? 0.5,
          strokeDasharray: p.dash,
          strokeLinejoin: "round" as const,
        };
        return p.close ? <polygon key={i} points={d} style={style} /> : <polyline key={i} points={d} style={style} />;
      })}
      <Triad x={pad + 4} y={H - pad - 4} />
    </svg>
  );
}

/** global axes X, Y, Z at the lower left, as analysis programs draw them */
function Triad({ x, y }: { x: number; y: number }) {
  const L = 16;
  const ax: [string, P3][] = [
    ["X", [1, 0, 0]],
    ["Y", [0, 1, 0]],
    ["Z", [0, 0, 1]],
  ];
  return (
    <g fontFamily="Arial" fontSize={FONT}>
      {ax.map(([n, v]) => {
        const [px, py] = proj(v);
        const k = L / Math.hypot(px, py);
        const ex = x + px * k;
        const ey = y + py * k;
        return (
          <g key={n}>
            <line x1={x} y1={y} x2={ex} y2={ey} stroke="#1a1a1a" strokeWidth={0.7} />
            <text
              x={ex + (px * 6) / Math.hypot(px, py)}
              y={ey + (py * 6) / Math.hypot(px, py) + 2.5}
              textAnchor="middle"
            >
              {n}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function Figure({
  n,
  title,
  note,
  children,
}: {
  n: number | string;
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <tr className="avoid-break keep-whole">
      <td colSpan={2} className="px-1 pb-3 pt-1">
        <div className="border border-black p-1">{children}</div>
        <div className="pt-1 text-center text-[9pt] font-bold">
          Figure {n} — {title}
        </div>
        {note ? <div className="text-center text-[8pt]">{note}</div> : null}
      </td>
    </tr>
  );
}

/** the 8 corners of a stick, as 6 faces */
function boxFaces(st: Stick): P3[][] {
  const a = st.a as P3;
  const b = st.b as P3;
  const u = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const vertical = Math.abs(u[2]) > 0.99;
  const h: P3 = vertical ? [Math.cos(st.yaw ?? 0), Math.sin(st.yaw ?? 0), 0] : unit(cross(u, [0, 0, 1]));
  const v: P3 = vertical ? cross([0, 0, 1], h) : cross(h, u);
  const [hw, hd] = [st.w / 2, st.d / 2];
  const c = (p: P3, i: number, j: number) => add(add(p, mul(h, i * hw)), mul(v, j * hd));
  const ring = (p: P3) => [c(p, -1, -1), c(p, 1, -1), c(p, 1, 1), c(p, -1, 1)];
  const A = ring(a);
  const B = ring(b);
  return [A, B, ...[0, 1, 2, 3].map((k) => [A[k], A[(k + 1) % 4], B[(k + 1) % 4], B[k]])];
}

const centre = (pts: P3[]) => mul(pts.reduce(add), 1 / pts.length);
/** the faces of a stick that look toward the viewer (+X +Y +Z), with the index they have in boxFaces */
const seen = (st: Stick): { f: P3[]; j: number }[] => {
  const c = centre([st.a as P3, st.b as P3]);
  return boxFaces(st)
    .map((f, j) => ({ f, j, n: centre(f) }))
    .filter(({ n }) => n[0] + n[1] + n[2] - c[0] - c[1] - c[2] > 1e-6);
};

const SKIN = new Set(["sheathing", "gypsum", "rebar"]);
const BIG = new Set<string>([...BEAMS, ...POSTS, "footing", "masonryWall", "retainingWall"]);

const WALLS = new Set(["wall", "shearWall", "cfsWall"]);
const CHUNK = 4; // ft: pieces long walls and footings are cut into, so the drawing order stays right along them

/**
 * One wall as an elevation: cut at its openings and at the shear walls inside it, so doors and windows are open and
 * the shear walls are filled in their own colour.
 */
function wallPrims(m: ModelMember, shear: ModelMember[], state?: string): Prim[] {
  const out: Prim[] = [];
  for (const s of m.analytical.surfaces as P3[][]) {
    const [a, b, , d] = s;
    const u = unit([b[0] - a[0], b[1] - a[1], 0]);
    const at = (q: P3) => (q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1];
    const pt = (x: number, z: number): P3 => [a[0] + u[0] * x, a[1] + u[1] * x, z];
    const L = at(b);
    const holes = ((m.analytical.openings ?? []) as P3[][]).map((o) => ({
      x1: at(o[0]),
      x2: at(o[1]),
      z1: o[0][2],
      z2: o[2][2],
    }));
    const braced =
      m.kind === "shearWall"
        ? [{ x1: 0, x2: L }]
        : shear.map((w) => {
            const [p, q] = (w.analytical.surfaces[0] as P3[]).map(at);
            return { x1: Math.min(p, q), x2: Math.max(p, q) };
          });
    const cuts = [0, L, ...holes.flatMap((o) => [o.x1, o.x2]), ...braced.flatMap((o) => [o.x1, o.x2])];
    for (let x = CHUNK; x < L; x += CHUNK) cuts.push(x);
    const xs = [...new Set(cuts.map((x) => Math.round(Math.min(L, Math.max(0, x)) * 1e3) / 1e3))].sort((p, q) => p - q);
    const kind = (x: number) => ({
      hole: holes.find((o) => x > o.x1 && x < o.x2),
      sw: braced.some((o) => x > o.x1 && x < o.x2),
    });
    const line = (p: P3, q: P3, sw: boolean, depth: number) =>
      out.push({ pts: [p, q], stroke: state ?? (sw ? COL.shearWallEdge : COL.wallEdge), w: sw ? 0.7 : 0.5, depth });
    for (let i = 0; i + 1 < xs.length; i++) {
      const [x1, x2] = [xs[i], xs[i + 1]];
      const { hole, sw } = kind((x1 + x2) / 2);
      const fill = state ?? (sw ? COL.shearWall : COL.wall);
      // one drawing depth for the strip, so its outline stays on it
      const depth = depthOf([pt(x1, a[2]), pt(x2, d[2])]);
      const bands = hole
        ? [
            [a[2], hole.z1],
            [hole.z2, d[2]],
          ]
        : [[a[2], d[2]]];
      for (const [z1, z2] of bands)
        if (z2 - z1 > 0.05) {
          const pts = [pt(x1, z1), pt(x2, z1), pt(x2, z2), pt(x1, z2)];
          // the edge in the fill colour closes the hairline between the pieces
          out.push({
            pts,
            close: true,
            fill,
            fillOpacity: state ? 0.25 : undefined,
            stroke: state ? "none" : fill,
            w: 0.4,
            depth,
          });
          line(pts[0], pts[1], sw, depth + 0.01);
          line(pts[3], pts[2], sw, depth + 0.01);
        }
      const end = (x: number, next: ReturnType<typeof kind> | undefined) => {
        if (!next || next.sw !== sw) line(pt(x, a[2]), pt(x, d[2]), sw || !!next?.sw, depth + 0.02);
        else if (hole && next.hole !== hole) line(pt(x, hole.z1), pt(x, hole.z2), false, depth + 0.02);
      };
      end(x1, i ? kind((xs[i - 1] + x1) / 2) : undefined);
      end(x2, i + 2 < xs.length ? kind((x2 + xs[i + 2]) / 2) : undefined);
    }
  }
  return out;
}

/** a long horizontal piece (strip footing) in short ones */
const chunks = (st: Stick): Stick[] => {
  const L = Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]);
  const n = Math.max(1, Math.ceil(L / CHUNK));
  const at = (k: number) => st.a.map((v, i) => v + ((st.b[i] - v) * k) / n) as P3;
  return Array.from({ length: n }, (_, k) => ({ ...st, a: at(k), b: at(k + 1) }));
};

const zMid = (m: ModelMember) => {
  const z = m.physical.flatMap((s) => [s.a[2], s.b[2]]);
  return z.length ? (Math.min(...z) + Math.max(...z)) / 2 : 0;
};
/** the elevation a member is drawn at: a story's walls, posts, headers and beams together, by the foot of its walls */
const tierOf = (m: ModelMember, all: ModelMember[]) => {
  const foot = (w: ModelMember) => (w.analytical.surfaces[0] as P3[])[0][2];
  if (WALLS.has(m.kind)) return foot(m) + 1;
  const z = zMid(m);
  const wall =
    BIG.has(m.kind) &&
    all.find((w) => WALLS.has(w.kind) && z > foot(w) && z < (w.analytical.surfaces[0] as P3[])[2][2]);
  return wall ? foot(wall) + 1 : z;
};

/**
 * Figure: the physical model, by material or (dc) by governing D/C — walls with their openings, shear walls in their
 * own colour, beams, posts, steel and footings as solids, framing as lines. `show` limits it to some of the members,
 * `label` writes a mark on a member.
 */
export function PhysicalFigure({
  model,
  dc,
  show,
  label,
  height = 520,
}: {
  model: Model3D;
  dc?: boolean;
  show?: (m: ModelMember) => boolean;
  label?: (m: ModelMember) => string | undefined;
  height?: number;
}) {
  const prims: Prim[] = [];
  const members = show ? model.members.filter(show) : model.members;
  const shear = members.filter((m) => m.kind === "shearWall");
  const walls = members.filter((m) => m.kind === "wall");
  const hostOf = new Map(shear.map((s) => [s, walls.find((w) => inWall(s, w))]));
  for (const m of members) {
    const state = dc && m.ratio !== undefined ? dcColor(m.ratio) : undefined;
    const own: Prim[] = [];
    // coloured by D/C a shear wall is its own panel; else it is part of the bearing wall it is in
    if (WALLS.has(m.kind)) {
      if (dc || !hostOf.get(m)) own.push(...wallPrims(m, dc ? [] : shear.filter((s) => hostOf.get(s) === m), state));
    } else
      for (const st of m.physical) {
        if (st.mat && SKIN.has(st.mat)) continue;
        const solid = BIG.has(m.kind) || st.mat === "steel" || st.mat === "concrete" || st.mat === "masonry";
        const fill = state ?? COL[(st.mat ?? "wood") as "wood"] ?? COL.wood;
        const edge = solid ? "#333" : COL.framing;
        const parts = solid && st.a[2] === st.b[2] ? chunks(st) : [st];
        parts.forEach((part, k) => {
          for (const { f, j } of seen(part)) {
            // no end faces inside a long piece
            if ((j === 0 && k > 0) || (j === 1 && k < parts.length - 1)) continue;
            const depth = depthOf(f);
            if (parts.length === 1 || j < 2) own.push({ pts: f, close: true, fill, stroke: edge, w: 0.3, depth });
            else {
              // its long edges only: the pieces read as one member
              own.push({ pts: f, close: true, fill, stroke: fill, w: 0.3, depth });
              for (const e of [
                [f[0], f[3]],
                [f[1], f[2]],
              ])
                own.push({ pts: e, stroke: edge, w: 0.3, depth: depth + 0.01 });
            }
          }
        });
      }
    // seen from above: what stands higher is in front, then the nearer
    const tier = Math.round(tierOf(m, members) * 2) * 500;
    // a header is in front of the wall pieces it sits among
    const lift = m.kind === "beam" && walls.some((w) => inWall(m, w)) ? CHUNK : 0;
    for (const q of own) prims.push({ ...q, depth: tier + lift + (q.depth ?? depthOf(q.pts)) });
    const text = label?.(m);
    if (text) prims.push({ pts: [labelAt(m)], text, halo: true, dy: 2.5, depth: 1e9 });
  }
  for (const g of model.grids) {
    const z = model.datums[0]?.z ?? 0;
    prims.push({
      pts: [
        [g.a[0], g.a[1], z],
        [g.b[0], g.b[1], z],
      ],
      stroke: "#000",
      w: 0.3,
      dash: "6 2 1 2",
      depth: -1e9,
    });
    // named at the end toward the viewer, clear of the building
    const [end] = [g.a, g.b].sort((p, q) => q[0] + q[1] - p[0] - p[1]);
    prims.push({ pts: [[end[0], end[1], z]], text: g.name, dy: 8, depth: 1e9 });
  }
  return <Iso prims={prims} sort height={height} />;
}

/** a shear wall or header drawn inside a bearing wall */
function inWall(s: ModelMember, w: ModelMember) {
  const [a, b, { 2: top }] = w.analytical.surfaces[0] as P3[];
  const u = unit([b[0] - a[0], b[1] - a[1], 0]);
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const surface = s.analytical.surfaces[0] as P3[] | undefined;
  const ends = surface ? surface.slice(0, 2) : ((s.analytical.lines[0] ?? []) as P3[]);
  return ends.every((q) => {
    const x = (q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1];
    const off = Math.abs((q[0] - a[0]) * u[1] - (q[1] - a[1]) * u[0]);
    const inside = surface ? Math.abs(q[2] - a[2]) < 0.1 : q[2] > a[2] && q[2] < top;
    return inside && off < 0.5 && x > -0.5 && x < L + 0.5;
  });
}

/** shear walls at the middle of the panel, other walls at the middle of the top plate, the rest at mid-length */
function labelAt(m: ModelMember): P3 {
  const s = m.analytical.surfaces[0] as P3[] | undefined;
  if (!s) return m.at as P3;
  const mid = mul(add(s[2], s[3]), 0.5);
  return m.kind === "shearWall" ? [mid[0], mid[1], (s[0][2] + s[2][2]) / 2] : mid;
}

/** frame elements by role, with styles */
function frameLines(r: FrameResult, opts: { piers?: boolean; light?: boolean } = {}): Prim[] {
  const md = r.model;
  const out: Prim[] = [];
  md.els.forEach((e, k) => {
    const role = md.info[k].role;
    if (role === "pier" && !opts.piers) return;
    const a = md.nodes[e.i];
    const b = md.nodes[e.j];
    const main = role === "beam" || role === "post";
    out.push({
      pts: [
        [a.x, a.y, a.z],
        [b.x, b.y, b.z],
      ],
      stroke: opts.light
        ? COL.light
        : role === "beam"
          ? COL.beam
          : role === "post"
            ? COL.post
            : role === "plate"
              ? COL.plate
              : role === "footing"
                ? DC.concrete
                : COL.pier,
      w: opts.light ? 0.4 : role === "footing" ? 3 : main ? 1.3 : role === "plate" ? 0.6 : 0.3,
    });
  });
  return out;
}

/** joist / rafter / truss areas: their outline at the framing elevation, and the span direction */
function areaOutlines(p: Project): Prim[] {
  const out: Prim[] = [];
  for (const m of p.members) {
    if (!m.plan || !AREAS.has(m.kind)) continue;
    const { x1, y1, z } = m.plan;
    const x2 = m.plan.x2 ?? x1;
    const y2 = m.plan.y2 ?? y1;
    const locs = [
      { x1, y1, x2, y2 },
      ...(m.plan.also ?? []).map((c) => ({ x1: c.x1, y1: c.y1, x2: c.x2 ?? c.x1, y2: c.y2 ?? c.y1 })),
    ];
    for (const q of locs) {
      const box = areaBox(m.plan, [q.x1, q.y1], [q.x2, q.y2]);
      out.push({
        pts: areaCorners(box).map((v): P3 => [...v, z]),
        close: true,
        stroke: COL.area,
        w: 0.5,
        dash: "3 2",
      });
      const cx = (q.x1 + q.x2) / 2;
      const cy = (q.y1 + q.y2) / 2;
      const h = ((box.s[1] - box.s[0]) / 2) * 0.6;
      // one-way span arrow
      out.push({
        pts: [
          [cx - h * box.u[0], cy - h * box.u[1], z],
          [cx + h * box.u[0], cy + h * box.u[1], z],
        ],
        stroke: COL.area,
        w: 0.5,
      });
      out.push({ pts: [[cx, cy, z]], text: m.mark, dy: -2, color: COL.area });
    }
  }
  return out;
}

const objMid = (o: FrameResult["model"]["objs"][number]): P3 =>
  o.role === "post" ? add(o.a, [0, 0, o.L]) : add(o.a, mul(o.u, o.L / 2));

/** Figure: the analytical model — frame members, wall piers, one-way areas, supports, member marks */
export function AnalyticalFigure({ r, p }: { r: FrameResult; p: Project }) {
  const md = r.model;
  const prims: Prim[] = [...areaOutlines(p), ...frameLines(r, { piers: true })];
  for (const s of md.supports) {
    // a strip on soil springs is drawn itself
    if (s.src && md.soil?.strips.some((q) => q.nodes.includes(s.node))) continue;
    const n = md.nodes[s.node];
    const t = 0.35;
    prims.push({
      pts: [
        [n.x, n.y, n.z],
        [n.x - t, n.y, n.z - t * 1.4],
        [n.x + t, n.y, n.z - t * 1.4],
      ],
      close: true,
      fill: s.why === "footing" ? "#000" : COL.added,
      stroke: s.why === "footing" ? "#000" : COL.added,
      w: 0.4,
    });
  }
  for (const o of md.objs)
    if ((o.role === "beam" || o.role === "post" || o.role === "footing") && o.inst.k === 0)
      prims.push({
        pts: [objMid(o)],
        text: o.inst.m.mark,
        rank: o.inst.m.kind === "beam" && o.inst.m.role === "header" ? 0 : o.L,
      });
  return <Iso prims={prims} height={520} />;
}

/** one value of every solved case, combined */
const combined = (r: FrameResult, f: (i: number) => number, c: FrameCombo) => combineCases(vectorOf(r.ix, f), c);

/** the gravity combination with the largest vertical node displacement */
export function deflCombo(r: FrameResult): { combo: FrameCombo; max: number; node: number } | undefined {
  let best: { combo: FrameCombo; max: number; node: number } | undefined;
  for (const c of r.gravity)
    r.model.nodes.forEach((_, n) => {
      const v = combined(r, (i) => r.sol.cases[i].d[n][2], c);
      if (!best || Math.abs(v) > Math.abs(best.max)) best = { combo: c, max: v, node: n };
    });
  return best;
}

/** Figure: deflected shape under the combination with the largest deflection, exaggerated */
export function DeflectedFigure({ r, combo, scale }: { r: FrameResult; combo: FrameCombo; scale: number }) {
  const md = r.model;
  const prims: Prim[] = frameLines(r, { light: true });
  md.els.forEach((e, k) => {
    const role = md.info[k].role;
    // beams and posts; wall plates between piers would only show the plate sag between studs
    if (role === "pier" || role === "plate") return;
    const ax = r.sol.axes[k];
    const f0 = r.forces[k][0];
    const a: P3 = [md.nodes[e.i].x, md.nodes[e.i].y, md.nodes[e.i].z];
    const di: P3 = [0, 1, 2].map((q) => combined(r, (i) => r.sol.cases[i].d[e.i][q], combo)) as P3;
    const dj: P3 = [0, 1, 2].map((q) => combined(r, (i) => r.sol.cases[i].d[e.j][q], combo)) as P3;
    const ux = (x: number) => {
      const s = x / ax.L;
      return (
        (di[0] * (1 - s) + dj[0] * s) * ax.ex[0] +
        (di[1] * (1 - s) + dj[1] * s) * ax.ex[1] +
        (di[2] * (1 - s) + dj[2] * s) * ax.ex[2]
      );
    };
    const pts = f0.x.map((x, j) => {
      const dy = combined(r, (i) => r.forces[k][i].dy[j], combo);
      const dz = combined(r, (i) => r.forces[k][i].dz[j], combo);
      const disp = add(add(mul(ax.ex as P3, ux(x)), mul(ax.ey as P3, dy)), mul(ax.ez as P3, dz));
      return add(add(a, mul(ax.ex as P3, x)), mul(disp, scale / 12));
    });
    prims.push({ pts, stroke: COL.deformed, w: 1.1 });
  });
  return <Iso prims={prims} />;
}

/** the beams with their results; the strip footings have figures of their own */
const beamsOf = (r: FrameResult) =>
  r.model.objs.flatMap((o) => {
    const e = o.role === "beam" ? r.elements.get(o.key) : undefined;
    return e ? [{ o, e }] : [];
  });

/** Figure: largest gross soil pressure under each strip footing (ASD), drawn below it */
export function PressureFigure({ r }: { r: FrameResult }) {
  const prims: Prim[] = frameLines(r, { light: true });
  const strips = r.soil?.strips ?? [];
  const qRef = maxOf(
    strips.flatMap((s) => s.q),
    1,
  );
  const k = (0.14 * Math.max(1, ...strips.map((s) => s.L))) / qRef;
  for (const s of strips) {
    const o = r.model.objs.find((x) => x.key === s.key)!;
    const at = (i: number, q: number): P3 => add(add(o.a, mul(o.u, s.x[i])), [0, 0, -q * k]);
    const last = s.x.length - 1;
    prims.push({
      pts: [at(0, 0), ...s.q.map((q, i) => at(i, q)), at(last, 0)],
      ...{ close: true, fill: DC.pressure, fillOpacity: 0.25, stroke: DC.pressure, w: 0.6 },
    });
    prims.push({ pts: [at(0, 0), at(last, 0)], stroke: DC.concrete, w: 2 });
    const j = s.q.reduce((b, q, i) => (q > s.q[b] ? i : b), 0);
    prims.push({ pts: [at(j, s.q[j])], text: `${s.mark} ${Math.round(s.q[j])}`, dy: 8, rank: s.q[j] });
  }
  return <Iso prims={prims} />;
}

/** Figure: bending moment (ASD envelope) on the beams, drawn in their vertical plane, sagging below */
export function MomentFigure({ r }: { r: FrameResult }) {
  const prims: Prim[] = frameLines(r, { light: true });
  const all = beamsOf(r).flatMap(({ e }) => [...e.Mmax, ...e.Mmin].map(Math.abs));
  const Mref = maxOf(all, 1);
  const span = Math.max(...r.model.objs.map((o) => (o.role === "beam" ? o.L : 0)), 1);
  const k = (0.18 * span) / Mref; // ft per lb-ft: the largest moment drawn at 18% of the longest beam
  for (const { o, e } of beamsOf(r)) {
    const at = (x: number, M: number): P3 => add(add(o.a, mul(o.u, x)), [0, 0, -M * k]);
    // sagging and hogging parts of the envelope in their own colours
    for (const [M, sign, col] of [
      [e.Mmax, 1, COL.sag],
      [e.Mmin, -1, COL.hog],
    ] as const) {
      const part = M.map((v) => (sign * v > 0 ? v : 0));
      if (Math.max(...part.map(Math.abs)) < 1) continue;
      prims.push({
        pts: [at(e.x[0], 0), ...e.x.map((x, j) => at(x, part[j])), at(e.x[e.x.length - 1], 0)],
        close: true,
        fill: col,
        fillOpacity: 0.3,
        stroke: col,
        w: 0.6,
      });
    }
    const j = e.Mmax.reduce((b, v, i) => (v > e.Mmax[b] ? i : b), 0);
    if (e.Mmax[j] > 50)
      prims.push({
        pts: [at(e.x[j], e.Mmax[j])],
        text: `${o.inst.m.mark} ${k1(e.Mmax[j])}`,
        dy: 8,
        rank: e.Mmax[j],
      });
  }
  return <Iso prims={prims} />;
}

/** Figure: shear force (ASD envelope) on the beams, drawn in their vertical plane; maximum |V| labelled */
export function ShearFigure({ r }: { r: FrameResult }) {
  const prims: Prim[] = frameLines(r, { light: true });
  const all = beamsOf(r).flatMap(({ e }) => [...e.Vmax, ...e.Vmin].map(Math.abs));
  const Vref = maxOf(all, 1);
  const span = Math.max(...r.model.objs.map((o) => (o.role === "beam" ? o.L : 0)), 1);
  const k = (0.15 * span) / Vref; // ft per lb: the largest shear drawn at 15% of the longest beam
  for (const { o, e } of beamsOf(r)) {
    const x = e.shearX;
    const at = (xx: number, V: number): P3 => add(add(o.a, mul(o.u, xx)), [0, 0, V * k]);
    for (const V of [e.Vmax, e.Vmin]) {
      if (Math.max(...V.map(Math.abs)) < 1) continue;
      prims.push({
        pts: [at(x[0], 0), ...x.map((xx, j) => at(xx, V[j])), at(x[x.length - 1], 0)],
        close: true,
        fill: DC.shear,
        fillOpacity: 0.25,
        stroke: DC.shear,
        w: 0.6,
      });
    }
    const abs = x.map((_, j) => Math.max(Math.abs(e.Vmax[j]), Math.abs(e.Vmin[j])));
    const j = abs.reduce((b, v, i) => (v > abs[b] ? i : b), 0);
    if (abs[j] > 50) {
      const v = Math.abs(e.Vmax[j]) >= Math.abs(e.Vmin[j]) ? e.Vmax[j] : e.Vmin[j];
      prims.push({ pts: [at(x[j], v)], text: `${o.inst.m.mark} ${k1(abs[j])}`, dy: v > 0 ? -2 : 8, rank: abs[j] });
    }
  }
  return <Iso prims={prims} />;
}

/** maximum compression of each vertical element over the combinations, lb */
function axialCompression(r: FrameResult): Map<number, { P: number; combo: string }> {
  const out = new Map<number, { P: number; combo: string }>();
  r.model.els.forEach((_, k) => {
    const role = r.model.info[k].role;
    if (role !== "post" && role !== "pier") return;
    for (const c of r.combos) {
      // N at the bottom end (largest compression on a member loaded along its height)
      const P = -combined(r, (i) => r.forces[k][i].N.at(-1)!, c);
      if (!out.has(k) || P > out.get(k)!.P) out.set(k, { P, combo: c.label });
    }
  });
  return out;
}

/** Figure: axial compression in posts, wall piers and cripples (ASD envelope): line weight by the force */
export function AxialFigure({ r }: { r: FrameResult }) {
  const md = r.model;
  const prims: Prim[] = frameLines(r, { light: true });
  const P = axialCompression(r);
  const Pref = Math.max(1, ...[...P.values()].map((v) => v.P));
  for (const [k, v] of P) {
    if (v.P < 1) continue;
    const e = md.els[k];
    const a = md.nodes[e.i];
    const b = md.nodes[e.j];
    prims.push({
      pts: [
        [a.x, a.y, a.z],
        [b.x, b.y, b.z],
      ],
      stroke: DC.axial,
      w: 0.4 + (2.6 * v.P) / Pref,
    });
    // label the posts and the more heavily loaded piers
    if (md.info[k].role === "post" || v.P >= 0.4 * Pref)
      prims.push({ pts: [[(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2]], text: k1(v.P), dy: 3, rank: v.P });
  }
  return <Iso prims={prims} />;
}

/** Figure: footing reactions (max down ASD), kips, at each footing */
export function ReactionFigure({ r }: { r: FrameResult }) {
  const md = r.model;
  const prims: Prim[] = frameLines(r, { light: true, piers: true });
  for (const f of r.footings) {
    const nodes = md.supports
      .filter((s) => s.memberId === f.memberId && (s.k ?? 0) === f.k && s.why === "footing")
      .map((s) => md.nodes[s.node]);
    if (!nodes.length) continue;
    for (const n of nodes)
      prims.push({
        pts: [
          [n.x, n.y, n.z - 1.2],
          [n.x, n.y, n.z],
        ],
        stroke: COL.react,
        w: 0.8,
      });
    const c: P3 = [
      nodes.reduce((s, n) => s + n.x, 0) / nodes.length,
      nodes.reduce((s, n) => s + n.y, 0) / nodes.length,
      Math.min(...nodes.map((n) => n.z)) - 1.2,
    ];
    prims.push({ pts: [c], text: `${f.mark} ${k1(f.all.max)} k`, dy: 8, rank: f.all.max });
  }
  return <Iso prims={prims} />;
}

/** Figure: one lateral case, strength level: the shear walls that take it, the force along each and its chord forces */
export function OverturningFigure({ r, id }: { r: FrameResult; id: LateralCase }) {
  const md = r.model;
  const prims: Prim[] = frameLines(r, { light: true });
  const walls = md.shear.filter((w) => w.P[id]);
  const Pmax = Math.max(1, ...walls.map((w) => Math.abs(w.P[id]!)));
  const size = Math.max(...md.nodes.map((n) => n.x)) - Math.min(...md.nodes.map((n) => n.x));
  for (const w of walls) {
    const [b0, b1] = w.base.map((n): P3 => [md.nodes[n].x, md.nodes[n].y, md.nodes[n].z]);
    const top = w.host.top;
    const up = (q: P3): P3 => [q[0], q[1], top];
    const pts = [b0, b1, up(b1), up(b0)];
    prims.push({ pts, close: true, fill: COL.shearWall, fillOpacity: 0.55, stroke: COL.shearWallEdge, w: 0.8 });
    // arrows at the base: the wall lifts one end and presses on the other
    [b0, b1].forEach((q, i) => {
      const down = i ? w.P[id]! > 0 : w.P[id]! < 0;
      const L = Math.max(1, (0.09 * size * Math.abs(w.P[id]!)) / Pmax);
      const col = down ? DC.compression : DC.tension;
      const [tail, head]: P3[] = down ? [add(q, [0, 0, L]), q] : [q, add(q, [0, 0, L])];
      const s = (down ? 1 : -1) * 0.35;
      const u = unit([b1[0] - b0[0], b1[1] - b0[1], 0]);
      prims.push({ pts: [tail, head], stroke: col, w: 1.4 });
      prims.push({
        pts: [head, add(add(head, mul(u, 0.25)), [0, 0, s]), add(add(head, mul(u, -0.25)), [0, 0, s])],
        close: true,
        fill: col,
        stroke: col,
        w: 0.4,
      });
    });
    prims.push({
      pts: [mul(pts.reduce(add), 1 / 4)],
      text: `${w.mark} ${k1(w.V[id]!)}, ±${k1(Math.abs(w.P[id]!))}`,
      halo: true,
    });
  }
  return <Iso prims={prims} />;
}

/** Figure: members coloured by their final D/C with the frame forces (beams, posts), D/C labelled */
export function RatioFigure({ r, dc }: { r: FrameResult; dc: Map<string, number> }) {
  const md = r.model;
  const prims: Prim[] = frameLines(r, { light: true });
  md.els.forEach((e, k) => {
    const info = md.info[k];
    const v = dc.get(info.memberId);
    if (v === undefined || (info.role !== "beam" && info.role !== "post")) return;
    const a = md.nodes[e.i];
    const b = md.nodes[e.j];
    prims.push({
      pts: [
        [a.x, a.y, a.z],
        [b.x, b.y, b.z],
      ],
      stroke: dcColor(v),
      w: 2.2,
    });
  });
  for (const o of md.objs) {
    const v = dc.get(o.inst.m.id);
    if (v === undefined || o.inst.k !== 0 || (o.role !== "beam" && o.role !== "post")) continue;
    prims.push({
      pts: [objMid(o)],
      text: `${o.inst.m.mark} ${v.toFixed(2)}`,
      color: v > 1 ? dcColor(v) : "#000",
      rank: v,
    });
  }
  return <Iso prims={prims} />;
}

/** the D/C colour bands, for the figure note */
export function RatioLegend() {
  const bands: [string, number][] = [
    ["≤ 0.90 OK", 0.5],
    ["0.90 – 1.00 near capacity", 0.95],
    ["> 1.00 over capacity", 1.2],
  ];
  return (
    <span className="inline-flex gap-3">
      {bands.map(([t, v]) => (
        <span key={t} className="inline-flex items-center gap-1">
          <span style={{ display: "inline-block", width: 18, height: 4, background: dcColor(v) }} />
          {t}
        </span>
      ))}
    </span>
  );
}
