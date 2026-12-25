/**
 * 3D model editing — the Model tab's tools as pure project edits:
 *  - structural grids from bay spacings, level datums (elevations), snapping on a work plane;
 *  - members drawn on a level: a new member (template + plan location + its design length taken from
 *    the drawn geometry) or one more location of an existing typical member;
 *  - move / copy / delete of one member location; a copy keeps the mark (one design covers both
 *    locations) or takes the next mark (its own design);
 *  - drawn length against design length (span, length, run): listed, and set from the model only on
 *    request — a design length is never changed silently.
 */

import { roofWindOf } from "@/engine/loads/wind";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { duplicateMember, newMemberSpec, type NewMemberKind } from "@/engine/project/templates";
import { AREAS, BEAMS, FLOORS, isBeam, isPost, ON_GRADE, STANDING, WALLS } from "./kinds";
import { instances, isPartition, liftAt, MAX_GAP, PLAN_TOL, topAt, underAt, type Inst } from "./loadPath";
import { areaBox, dressed } from "./model3d";
import { parseQuantity } from "./quantity";
import { fitStairs, flightOn, withRise } from "./stairs";

export type P2 = [number, number];
type Plan = NonNullable<MemberSpec["plan"]>;
type Loc = { x1: number; y1: number; x2?: number; y2?: number; z?: number };
/** one location of a member: k = 0 its plan, k ≥ 1 plan.also[k − 1] */
export interface LocRef {
  id: string;
  k: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------- grids

/** bay spacings, ft: "12 12 10", "3@12, 10", "12'-6\" 10'" */
export function parseSpacings(s: string): number[] {
  const out: number[] = [];
  for (const tok of s.split(/[\s,;]+/).filter(Boolean)) {
    const rep = tok.match(/^(\d+)[@*x](.+)$/i);
    const n = rep ? Number(rep[1]) : 1;
    const v = parseLength(rep ? rep[2] : tok);
    if (!(v > 0) || !(n >= 1) || n > 200) throw new Error(`Bay spacing "${tok}" is not a length`);
    for (let i = 0; i < n; i++) out.push(v);
  }
  return out;
}

/** a length in ft as on drawings: 12, 12.5, 12', 12'-6 1/2", 6", 13.2 / 2 */
export const parseLength = (s: string): number => parseQuantity(s, "ft") ?? NaN;

/** grid letters as on drawings: A … Z without I and O, then AA, AB … */
export const gridLetter = (i: number): string => {
  const L = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  return i < L.length ? L[i] : gridLetter(Math.floor(i / L.length) - 1) + L[i % L.length];
};

/**
 * Orthogonal grid: numbered lines 1, 2 … across X at the X bay spacings, lettered lines A, B … across Y
 * at the Y spacings, from the origin; each line runs `ext` ft past the outer lines.
 */
export function gridsFromSpacings(
  xs: number[],
  ys: number[],
  origin: P2 = [0, 0],
  ext = 4,
): NonNullable<Project["grids"]> {
  const cum = (v: number[], o: number) => v.reduce((a, s) => [...a, r3(a[a.length - 1] + s)], [o]);
  const X = cum(xs, origin[0]);
  const Y = cum(ys, origin[1]);
  const [x0, x1] = [X[0] - ext, X[X.length - 1] + ext];
  const [y0, y1] = [Y[0] - ext, Y[Y.length - 1] + ext];
  return [
    ...X.map((x, i) => ({ name: String(i + 1), x1: x, y1: y0, x2: x, y2: y1 })),
    ...Y.map((y, i) => ({ name: gridLetter(i), x1: x0, y1: y, x2: x1, y2: y })),
  ];
}

/** the bay spacings of an orthogonal grid (inverse of gridsFromSpacings), for editing */
export function spacingsOf(grids: Project["grids"]): { xs: number[]; ys: number[]; origin: P2 } | undefined {
  if (!grids?.length) return undefined;
  const X = [...new Set(grids.filter((g) => Math.abs(g.x1 - g.x2) < 1e-6).map((g) => g.x1))].sort((a, b) => a - b);
  const Y = [...new Set(grids.filter((g) => Math.abs(g.y1 - g.y2) < 1e-6).map((g) => g.y1))].sort((a, b) => a - b);
  if (!X.length || !Y.length) return undefined;
  const bays = (v: number[]) => v.slice(1).map((x, i) => r3(x - v[i]));
  return { xs: bays(X), ys: bays(Y), origin: [X[0], Y[0]] };
}

/** intersections of the grid lines (within their extents) */
export function gridPoints(grids: Project["grids"]): { at: P2; name: string }[] {
  const g = grids ?? [];
  const out: { at: P2; name: string }[] = [];
  for (let i = 0; i < g.length; i++)
    for (let j = i + 1; j < g.length; j++) {
      const a = g[i];
      const b = g[j];
      const d1: P2 = [a.x2 - a.x1, a.y2 - a.y1];
      const d2: P2 = [b.x2 - b.x1, b.y2 - b.y1];
      const den = d1[0] * d2[1] - d1[1] * d2[0];
      if (Math.abs(den) < 1e-9) continue;
      const t = ((b.x1 - a.x1) * d2[1] - (b.y1 - a.y1) * d2[0]) / den;
      const u = ((b.x1 - a.x1) * d1[1] - (b.y1 - a.y1) * d1[0]) / den;
      if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) continue;
      const numeric = /^\d/.test(a.name);
      out.push({
        at: [r3(a.x1 + t * d1[0]), r3(a.y1 + t * d1[1])],
        name: numeric ? `${b.name}-${a.name}` : `${a.name}-${b.name}`,
      });
    }
  return out;
}

// ---------------------------------------------------------------- levels

export interface LevelRow {
  id: string;
  name: string;
  structureId: string;
  number: number;
  /** datum: elevation the level's walls and posts stand on, ft */
  z: number;
  /** entered in the project (else from the placed members, else 10 ft per level number above the lowest) */
  set: boolean;
  /** to the next level of the same structure (top level: 9 ft), ft */
  height: number;
}

/** the levels with their datums: entered, else inferred from the model, else 10 ft per level */
export function levelRows(p: Project, inferred: { id: string; z: number }[] = []): LevelRow[] {
  return p.structures.flatMap((st) => {
    const lv = [...st.levels].sort((a, b) => a.number - b.number);
    const n0 = lv[0]?.number ?? 0;
    const zs = lv.map((l) => l.elevation ?? inferred.find((d) => d.id === l.id)?.z ?? (l.number - n0) * 10);
    return lv.map((l, i) => ({
      id: l.id,
      name: l.name,
      structureId: st.id,
      number: l.number,
      z: zs[i],
      set: l.elevation !== undefined,
      height: i + 1 < lv.length && zs[i + 1] > zs[i] ? r3(zs[i + 1] - zs[i]) : 9,
    }));
  });
}

/** set (or clear, z undefined) a level's datum */
export function setLevelElevation(p: Project, levelId: string, z: number | undefined): Project {
  return {
    ...p,
    structures: p.structures.map((st) => ({
      ...st,
      levels: st.levels.map((l) => (l.id === levelId ? { ...l, elevation: z } : l)),
    })),
  };
}

// ---------------------------------------------------------------- snapping

export type SnapKind =
  | "grid"
  | "end"
  | "mid"
  | "on grid"
  | "increment"
  // the plan under the level (src/lib/underlay.ts)
  | "wall corner"
  | "wall end"
  | "wall center"
  | "plan point";
export interface Snap {
  at: P2;
  kind: SnapKind;
  name?: string;
}

export type Located = LocRef & { m: MemberSpec; a: P2; b: P2; z: number };
/** every placed location of every member, plan coordinates */
export function locations(p: Project): Located[] {
  return p.members.flatMap((m) => {
    const pl = m.plan;
    if (!pl) return [];
    const all: Loc[] = [pl, ...(pl.also ?? [])];
    return all.map((c, k) => ({
      id: m.id,
      k,
      m,
      a: [c.x1, c.y1] as P2,
      b: [c.x2 ?? c.x1, c.y2 ?? c.y1] as P2,
      z: c.z ?? pl.z,
    }));
  });
}

/**
 * Snap a plan point: grid intersections, member ends, member midpoints (within tol, ft), then a point on
 * a grid line, then the increment. ortho: from that point, keep the larger of dx, dy only. plan: what the plan
 * under the level has near the point, taken before the grid lines, and before a grid point it is nearer than.
 */
export function snapPoint(
  p: Project,
  q: P2,
  tol: number,
  opts: { inc?: number; from?: P2; ortho?: boolean; plan?: (q: P2) => Snap | undefined } = {},
): Snap {
  const inc = opts.inc ?? 0.5;
  let pt: P2 = q;
  if (opts.from && opts.ortho) {
    const [fx, fy] = opts.from;
    pt = Math.abs(q[0] - fx) >= Math.abs(q[1] - fy) ? [q[0], fy] : [fx, q[1]];
  }
  const near: Snap[] = [
    ...gridPoints(p.grids).map((g) => ({ at: g.at, kind: "grid" as const, name: g.name })),
    ...locations(p).flatMap((l) =>
      dist(l.a, l.b) > 1e-6
        ? [
            { at: l.a, kind: "end" as const, name: l.m.mark },
            { at: l.b, kind: "end" as const, name: l.m.mark },
            { at: [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2] as P2, kind: "mid" as const, name: l.m.mark },
          ]
        : [{ at: l.a, kind: "end" as const, name: l.m.mark }],
    ),
  ];
  // with ortho on, a snap point must keep the line orthogonal
  const keeps = (s: Snap) =>
    !(opts.from && opts.ortho) || Math.abs(s.at[0] - opts.from[0]) < 1e-6 || Math.abs(s.at[1] - opts.from[1]) < 1e-6;
  const best = near.filter(keeps).sort((a, b) => dist(a.at, pt) - dist(b.at, pt))[0];
  const under = opts.plan?.(q);
  if (under) {
    // square to the last point: as far along as the point of the plan
    if (opts.from && opts.ortho) under.at = pt[1] === opts.from[1] ? [under.at[0], pt[1]] : [pt[0], under.at[1]];
    const d = dist(under.at, pt);
    // a wall near a grid line is on it: the plan comes first only where it is half a foot nearer
    const first = under.kind !== "wall center" && best && d + 0.5 < dist(best.at, pt);
    if (d <= tol && (first || !best || dist(best.at, pt) > tol)) return under;
  }
  if (best && dist(best.at, pt) <= tol) return { ...best, at: [r3(best.at[0]), r3(best.at[1])] };
  const round = (v: number) => r3(Math.round(v / inc) * inc);
  for (const g of p.grids ?? []) {
    const d: P2 = [g.x2 - g.x1, g.y2 - g.y1];
    const L = Math.hypot(...d);
    if (L < 1e-9) continue;
    const t = ((pt[0] - g.x1) * d[0] + (pt[1] - g.y1) * d[1]) / (L * L);
    const on: P2 = [g.x1 + t * d[0], g.y1 + t * d[1]];
    if (t < 0 || t > 1 || dist(on, pt) > tol) continue;
    // along the line at the increment
    const vertical = Math.abs(d[0]) < 1e-9;
    const horizontal = Math.abs(d[1]) < 1e-9;
    const at: P2 = vertical ? [r3(g.x1), round(on[1])] : horizontal ? [round(on[0]), r3(g.y1)] : [r3(on[0]), r3(on[1])];
    if (keeps({ at, kind: "on grid" })) return { at, kind: "on grid", name: g.name };
  }
  return { at: [round(pt[0]), round(pt[1])], kind: "increment" };
}

// ---------------------------------------------------------------- drawing members

export type DrawKind =
  | "beam"
  | "header"
  | "ridge"
  | "steelBeam"
  | "post"
  | "steelColumn"
  | "wall"
  | "shearWall"
  | "cmuWall"
  | "concreteWall"
  | "pad"
  | "footing"
  | "joist"
  | "ijoist"
  | "ceilingJoist"
  | "rafter"
  | "woodTruss"
  | "truss"
  | "concreteBeam"
  | "concreteColumn"
  | "concreteSlab"
  | "slabOnGrade"
  | "partition"
  | "cfsWall"
  | "cfsOpening"
  | "purlin"
  | "steelTruss"
  | "ledger"
  | "lintel"
  | "retainingWall"
  | "guardPost"
  | "angleBrace"
  | "crawlSpace";

export const DRAW_SHAPE: Record<DrawKind, "point" | "line" | "area"> = {
  beam: "line",
  header: "line",
  ridge: "line",
  steelBeam: "line",
  post: "point",
  steelColumn: "point",
  wall: "line",
  shearWall: "line",
  cmuWall: "line",
  concreteWall: "line",
  pad: "point",
  footing: "line",
  joist: "area",
  ijoist: "area",
  ceilingJoist: "area",
  rafter: "area",
  woodTruss: "area",
  truss: "area",
  concreteBeam: "line",
  concreteColumn: "point",
  concreteSlab: "area",
  slabOnGrade: "area",
  partition: "line",
  cfsWall: "line",
  cfsOpening: "line",
  purlin: "area",
  steelTruss: "area",
  ledger: "line",
  lintel: "line",
  retainingWall: "line",
  guardPost: "point",
  angleBrace: "line",
  crawlSpace: "area",
};

export const DRAW_LABEL: Record<DrawKind, string> = {
  beam: "Beam",
  header: "Header",
  ridge: "Ridge beam",
  steelBeam: "Steel beam",
  post: "Post",
  steelColumn: "Steel column",
  wall: "Stud bearing wall",
  shearWall: "Shear wall",
  cmuWall: "CMU wall",
  concreteWall: "Concrete wall",
  pad: "Pad footing",
  footing: "Strip footing",
  joist: "Floor joists (area)",
  ijoist: "I-joists (area)",
  ceilingJoist: "Ceiling joists (area)",
  rafter: "Rafters (area)",
  woodTruss: "Trusses — designed (area)",
  truss: "Trusses — by manufacturer (area)",
  concreteBeam: "Concrete beam",
  concreteColumn: "Concrete column",
  concreteSlab: "Concrete floor slab (area)",
  slabOnGrade: "Slab on grade (area)",
  partition: "Non-bearing stud wall",
  cfsWall: "Cold-formed steel stud wall",
  cfsOpening: "Opening in a steel stud wall",
  purlin: "Steel purlins (area)",
  steelTruss: "Steel trusses (area)",
  ledger: "Ledger",
  lintel: "Opening with lintel in a concrete wall",
  retainingWall: "Retaining wall",
  guardPost: "Guard post",
  angleBrace: "Steel angle bracing",
  crawlSpace: "Crawl space (area)",
};

export interface DrawOptions {
  /** work plane: the level datum, ft */
  z: number;
  /** story height above the datum (walls, posts, columns), ft */
  height: number;
  /** area framing: span direction (default: the shorter side, as joists span) */
  dir?: "X" | "Y";
  /** area framing: its sides turned from X and Y, degrees counter-clockwise */
  angle?: number;
  /** rafters: one slope up from the first corner, or four; default two */
  roof?: "hip" | "shed";
  /** beams, framing areas, footings: top (truss / rafter: bearing) this far above the datum, ft (− below) */
  offset?: number;
}

/** nominal depth of the member's typical piece, ft (top of framing to its bearing) */
function depthFt(m: MemberSpec): number {
  if ("size" in m && typeof m.size === "string") return (dressed(m.size)?.d ?? 7.25) / 12;
  if (m.kind === "ijoist") return parseFloat(m.depth.replace("-", ".")) / 12 || 1;
  if (m.kind === "concreteSlab") return m.h / 12;
  return 0;
}

/** length of a framing area along its members, ft */
const spanOf = (pl: Partial<Plan> | undefined, a: P2, b: P2) => {
  const { s } = areaBox(pl, a, b);
  return s[1] - s[0];
};

/** the design lengths of a member set from a drawn location (a single span; others kept) */
function sized(m: MemberSpec, a: P2, b: P2, pl: Partial<Plan> | undefined, height?: number): MemberSpec {
  const L = r3(dist(a, b));
  const ext = spanOf(pl, a, b);
  switch (m.kind) {
    case "beam":
    case "steelBeam":
    case "joist":
    case "ijoist":
    case "ceilingJoist": {
      const span = m.kind === "beam" || m.kind === "steelBeam" ? L : r3(ext);
      if (!(span > 0)) return m;
      return {
        ...m,
        spans: [span],
        bearing: [m.bearing[0], m.bearing[m.bearing.length - 1] ?? m.bearing[0]],
      } as MemberSpec;
    }
    case "concreteBeam":
      return L > 0 ? { ...m, spans: [L] } : m;
    case "concreteSlab":
    case "purlin":
      return ext > 0 ? { ...m, spans: [r3(ext)] } : m;
    case "steelTruss":
      return ext > 0 ? { ...m, span: r3(ext) } : m;
    case "lintel":
      return L > 0 ? { ...m, opening: L } : m;
    case "cfsOpening":
      return L > 0 ? { ...m, width: L, ...(height ? { wallHeight: r3(height) } : {}) } : m;
    case "angleBrace":
      return L > 0 ? { ...m, length: r3(Math.hypot(L, pl?.rise ?? height ?? 0)) } : m;
    case "crawlSpace": {
      const { s, c } = areaBox(pl, a, b);
      return { ...m, area: r3((s[1] - s[0]) * (c[1] - c[0])) };
    }
    case "rafter":
      return ext > 0 ? { ...m, run: r3(pl?.roof === "shed" ? ext : ext / 2) } : m;
    case "woodTruss":
    case "truss":
      if (!(ext > 0)) return m;
      return m.kind === "truss"
        ? {
            ...m,
            span: r3(ext),
            bearings: [
              { ...m.bearings[0], x: 0 },
              { ...m.bearings[m.bearings.length - 1], x: r3(ext) },
            ],
          }
        : { ...m, span: r3(ext) };
    case "wall":
      return { ...m, length: L, ...(height ? { plateHeight: r3(height) } : {}) };
    case "shearWall":
      return { ...m, b: L, ...(height ? { h: r3(height) } : {}) };
    case "masonryWall":
      return { ...m, L, ...(height ? { h: r3(height) } : {}) };
    case "post":
    case "steelColumn":
    case "concreteColumn":
    case "cfsWall":
      return height ? { ...m, height: r3(height) } : m;
    default:
      return m;
  }
}

/** plan z of a member drawn on a work plane at datum z: base of walls and posts, else top + offset */
function planZ(m: MemberSpec, o: DrawOptions): number {
  if (STANDING.has(m.kind)) return o.z;
  // a lintel over a 6'-8" opening, unless its top is given
  if (m.kind === "lintel") return r3(o.z + (o.offset || 6.667 + m.h / 12));
  // rafters: plan z is the top of the rafter over its plate bearing
  return r3(o.z + (o.offset ?? 0) + (m.kind === "rafter" ? depthFt(m) : 0));
}

/** distance from a point to a segment, plan */
export function toSeg(q: P2, a: P2, b: P2): number {
  const d: P2 = [b[0] - a[0], b[1] - a[1]];
  const L2 = d[0] * d[0] + d[1] * d[1];
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / L2)) : 0;
  return dist(q, [a[0] + t * d[0], a[1] + t * d[1]]);
}

/** a plan point within a drawn framing area, or tol (ft) outside it */
export function inArea({ m, a, b }: { m: MemberSpec; a: P2; b: P2 }, q: P2, tol = 0): boolean {
  const box = areaBox(m.plan, a, b);
  const [s, c] = box.of(q);
  return s >= box.s[0] - tol && s <= box.s[1] + tol && c >= box.c[0] - tol && c <= box.c[1] + tol;
}

/**
 * Clear height from a base elevation at a plan point up to the underside of the lowest member drawn
 * above it (a beam or wall over the point, a framing area over it, a post standing on it), ft; undefined
 * when nothing is drawn above. `skip`: the member being measured. `eave`: roofs whose rafters are taken at
 * their eave all over.
 */
export function clearHeight(
  p: Project,
  at: P2,
  z: number,
  skip?: string,
  all: Inst[] = instances(p),
  eave: (roof: Inst) => boolean = () => false,
): number | undefined {
  let lo = Infinity;
  for (const i of all) {
    if (i.m.id === skip || i.bottom < z + 1 || i.m.kind === "stair") continue;
    const pl = i.m.plan!;
    const over = AREAS.has(i.m.kind) ? inArea(i, at, PLAN_TOL) : toSeg(at, i.a, i.b) <= PLAN_TOL;
    // a member standing above starts at its base; anything else at the underside of its pieces
    if (over) lo = Math.min(lo, STANDING.has(i.m.kind) ? pl.z : eave(i) ? i.bottom + liftAt(i, at) : underAt(i, at));
  }
  return Number.isFinite(lo) ? r3(lo - z) : undefined;
}

/**
 * Clear height over a wall: the one along most of it. A beam that lands on the wall or crosses it goes into
 * a pocket on its stud pack; the top plate stays at the framing along the wall. Under a gable or hip roof a
 * wall ends at the plate, unless it is `now` higher: then it goes up to the rafters.
 */
function clearOver(
  p: Project,
  a: P2,
  b: P2,
  z: number,
  skip?: string,
  all: Inst[] = instances(p),
  now = 0,
): number | undefined {
  if (dist(a, b) < 0.1) return clearHeight(p, a, z, skip, all);
  const eave = (i: Inst) => z + now < i.bottom + SEAT || Math.abs(underAt(i, a) - underAt(i, b)) > 0.1;
  const n = new Map<number, number>();
  for (let i = 0; i < 16; i++) {
    const t = (i + 0.5) / 16;
    const h = clearHeight(p, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], z, skip, all, eave);
    if (h !== undefined) n.set(h, (n.get(h) ?? 0) + 1);
  }
  return [...n].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0];
}

/**
 * Draw a new member on a level: template, plan location and the design length from the drawn geometry.
 * b: the end (lines) or opposite corner (areas); unused for points.
 */
export function drawMember(
  p: Project,
  kind: DrawKind,
  levelId: string,
  a: P2,
  b: P2 | undefined,
  o: DrawOptions,
): { project: Project; id: string } {
  const structureId = p.structures.find((s) => s.levels.some((l) => l.id === levelId))?.id ?? p.structures[0].id;
  // the first member drawn on a level fixes its datum: an inferred datum would move as members are added
  const lv = p.structures.flatMap((s) => s.levels).find((l) => l.id === levelId);
  if (lv && lv.elevation === undefined) p = setLevelElevation(p, levelId, o.z);
  const base = newMemberSpec(p, kind as NewMemberKind, structureId, levelId);
  const shape = DRAW_SHAPE[kind];
  const end = shape === "point" ? a : (b ?? a);
  if (shape !== "point" && dist(a, end) < 0.25) throw new Error("Pick a second point at least 3 in. from the first");
  const angle = (shape === "area" && o.angle) || undefined;
  const box = shape === "area" ? areaBox({ angle }, a, end) : undefined;
  if (box && (box.s[1] - box.s[0] < 0.25 || box.c[1] - box.c[0] < 0.25))
    throw new Error("An area needs two opposite corners");
  const roof = base.kind === "rafter" ? o.roof : undefined;
  // no direction chosen: joists span the shorter side (box: the longer; X for a square)
  const short = box && (box.s[1] - box.s[0] - (box.c[1] - box.c[0]) < 1e-9 ? "X" : box.dir === "X" ? "Y" : "X");
  const area = box ? { dir: o.dir ?? short, angle, roof } : undefined;
  // walls and posts: up to what is drawn above them, else the story height less the floor framing above
  const tall = STANDING.has(base.kind) || base.kind === "angleBrace" || base.kind === "cfsOpening";
  const h = tall ? (clearOver(p, a, end, o.z) ?? o.height - floorAbove(p, levelId)) : undefined;
  let m = sized(base, a, end, area, h);
  if (m.kind === "footing" && shape === "line") m = { ...m, type: "strip" };
  // roof framing: peak rise from the pitch over half the width (gable), trusses over the span
  const ext = spanOf(area, a, end);
  if (m.kind === "rafter") m = { ...m, windRoof: roofWindOf(m.rise, roof) };
  // a shed roof bears on a beam or wall at its high side
  if (m.kind === "rafter" && roof === "shed") m = { ...m, ridge: "beam", gable: false };
  const rise =
    m.kind === "rafter"
      ? r3((m.rise / 12) * m.run)
      : m.kind === "woodTruss"
        ? r3((m.pitch / 12) * (ext / 2))
        : m.kind === "truss"
          ? r3((4 / 12) * (ext / 2))
          : m.kind === "steelTruss"
            ? m.rise
            : m.kind === "angleBrace"
              ? h
              : undefined;
  const plan: Plan = {
    x1: r3(a[0]),
    y1: r3(a[1]),
    ...(shape === "point" ? {} : { x2: r3(end[0]), y2: r3(end[1]) }),
    z: planZ(m, o),
    ...(area?.dir ? { dir: area.dir } : {}),
    ...(angle ? { angle: r3(angle) } : {}),
    ...(roof ? { roof } : {}),
    ...(rise !== undefined ? { rise } : {}),
  };
  m = { ...m, plan, description: m.description || `Drawn in the 3D model` } as MemberSpec;
  return { project: { ...p, members: [...p.members, m] }, id: m.id };
}

/** depth of the floor framing on the level above (to stop walls and posts under it), ft */
function floorAbove(p: Project, levelId: string): number {
  const rows = levelRows(p);
  const me = rows.find((r) => r.id === levelId);
  const up = rows.find((r) => r.structureId === me?.structureId && r.number > (me?.number ?? 0));
  if (!up) return 0;
  const fl = p.members.find((m) => m.levelId === up.id && m.plan && FLOORS.has(m.kind));
  return fl ? r3(depthFt(fl)) : 0;
}

const LINE_MEMBERS = new Set<MemberSpec["kind"]>([
  ...BEAMS,
  ...WALLS,
  "retainingWall",
  "ledger",
  "lintel",
  "angleBrace",
  "cfsOpening",
]);
/** what an existing member's next location needs: one point, two ends or two corners */
export function shapeOfMember(p: Project, id: string): "point" | "line" | "area" {
  const m = p.members.find((x) => x.id === id);
  if (!m) return "point";
  if (AREAS.has(m.kind) || ON_GRADE.has(m.kind) || m.kind === "stair") return "area";
  if (LINE_MEMBERS.has(m.kind) || (m.kind === "footing" && m.type === "strip")) return "line";
  return "point";
}

/** one more location of an existing member (a typical member: one design covers every location) */
export function addLocation(p: Project, id: string, a: P2, b: P2 | undefined, z?: number): Project {
  return mapMember(p, id, (m) => {
    const loc: Loc = { x1: r3(a[0]), y1: r3(a[1]), ...(b ? { x2: r3(b[0]), y2: r3(b[1]) } : {}) };
    if (!m.plan) return { ...m, plan: { ...loc, z: z ?? 0 } } as MemberSpec;
    return {
      ...m,
      plan: {
        ...m.plan,
        also: [...(m.plan.also ?? []), { ...loc, ...(z !== undefined && z !== m.plan.z ? { z } : {}) }],
      },
    } as MemberSpec;
  });
}

// ---------------------------------------------------------------- move / copy / delete

const mapMember = (p: Project, id: string, fn: (m: MemberSpec) => MemberSpec): Project => ({
  ...p,
  members: p.members.map((m) => (m.id === id ? fn(m) : m)),
});

function getLoc(m: MemberSpec, k: number): Loc | undefined {
  const pl = m.plan;
  if (!pl) return undefined;
  return k === 0 ? pl : pl.also?.[k - 1];
}

const shift = (c: Loc, d: [number, number, number], baseZ: number): Loc => ({
  ...c,
  x1: r3(c.x1 + d[0]),
  y1: r3(c.y1 + d[1]),
  ...(c.x2 !== undefined ? { x2: r3(c.x2 + d[0]) } : {}),
  ...(c.y2 !== undefined ? { y2: r3(c.y2 + d[1]) } : {}),
  ...(d[2] || c.z !== undefined ? { z: r3((c.z ?? baseZ) + d[2]) } : {}),
});

/** move one location by (dx, dy, dz), ft */
export function moveLocation(p: Project, ref: LocRef, d: [number, number, number]): Project {
  return mapMember(p, ref.id, (m) => {
    const pl = m.plan;
    const c = getLoc(m, ref.k);
    if (!pl || !c) return m;
    if (ref.k === 0) {
      const { also, ...rest } = pl;
      const moved = shift({ ...rest, z: pl.z }, d, pl.z);
      // the other locations keep their own elevation when the first one moves up or down
      const keep = d[2] ? also?.map((x) => ({ ...x, z: x.z ?? pl.z })) : also;
      return { ...m, plan: { ...rest, ...moved, z: moved.z ?? pl.z, ...(keep ? { also: keep } : {}) } } as MemberSpec;
    }
    const also = pl.also!.map((x, i) => (i === ref.k - 1 ? shift(x, d, pl.z) : x));
    return { ...m, plan: { ...pl, also } } as MemberSpec;
  });
}

/** put one location at exact coordinates: ends (or corners) and elevation, ft */
export function setLocation(p: Project, ref: LocRef, a: P2, b: P2, z: number): Project {
  const old = locations(p).find((l) => l.id === ref.id && l.k === ref.k);
  if (!old) return p;
  // the rise goes through moveLocation, which keeps the elevation of the other locations
  return mapMember(moveLocation(p, ref, [0, 0, z - old.z]), ref.id, (m) => {
    const set = <L extends { x1: number; y1: number; x2?: number; y2?: number }>(l: L): L => ({
      ...l,
      x1: a[0],
      y1: a[1],
      ...(l.x2 === undefined ? {} : { x2: b[0], y2: b[1] }),
    });
    const pl = m.plan!;
    const plan = ref.k === 0 ? set(pl) : { ...pl, also: pl.also!.map((x, i) => (i === ref.k - 1 ? set(x) : x)) };
    return { ...m, plan } as MemberSpec;
  });
}

/**
 * Copy one location by (dx, dy, dz): "typical" adds a location to the same member (same mark, one
 * design); "new" adds a member with the next mark and its own design (load-path links not copied).
 */
export function copyLocation(
  p: Project,
  ref: LocRef,
  d: [number, number, number],
  mode: "typical" | "new",
): { project: Project; id: string } {
  const m = p.members.find((x) => x.id === ref.id);
  const c = m && getLoc(m, ref.k);
  if (!m?.plan || !c) return { project: p, id: ref.id };
  const at = shift(c, d, m.plan.z);
  // a shear wall has the force of its own line and place: its copy is a mark of its own
  if (mode === "typical" && m.kind !== "shearWall") {
    const { z, ...loc } = at;
    return {
      project: addLocation(
        p,
        m.id,
        [loc.x1, loc.y1],
        loc.x2 !== undefined ? [loc.x2, loc.y2 ?? loc.y1] : undefined,
        z ?? m.plan.z,
      ),
      id: m.id,
    };
  }
  const { also: _also, ...plan } = m.plan;
  void _also;
  const copy = { ...duplicateMember(p, m), links: [], plan: { ...plan, ...at, z: at.z ?? plan.z } } as MemberSpec;
  return { project: { ...p, members: [...p.members, copy] }, id: copy.id };
}

/** `count` copies at equal steps (dx, dy, dz): the first at one step from the original */
export function arrayLocation(
  p: Project,
  ref: LocRef,
  d: [number, number, number],
  count: number,
  mode: "typical" | "new",
): { project: Project; id: string } {
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error("Array: 1 to 100 copies");
  if (Math.hypot(...d) < 0.25) throw new Error("Array: a step of at least 3 in.");
  let r = { project: p, id: ref.id };
  for (let i = 1; i <= count; i++) r = copyLocation(r.project, ref, [d[0] * i, d[1] * i, d[2] * i], mode);
  return r;
}

/** how far a line is turned from the nearer of X and Y, degrees counter-clockwise */
export const skewOf = (a: P2, b: P2): number => {
  const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return r3(deg - 90 * Math.round(deg / 90)) || 0;
};

/** span direction and angle of a framing area whose own X is turned to `deg`: within 45 degrees of X or Y */
export function turned(pl: Pick<Plan, "dir" | "angle">, deg: number): Pick<Plan, "dir" | "angle"> {
  const q = Math.round(deg / 90);
  const swap = q % 2 !== 0 && pl.dir;
  return { dir: swap ? (pl.dir === "X" ? "Y" : "X") : pl.dir, angle: r3(deg - 90 * q) || undefined };
}

/** mirrored copy of one location about the plan line a–b */
export function mirrorLocation(
  p: Project,
  ref: LocRef,
  a: P2,
  b: P2,
  mode: "typical" | "new",
): { project: Project; id: string } {
  const len = dist(a, b);
  if (len < 0.25) throw new Error("Mirror line: two points at least 3 in. apart");
  const u: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const m = p.members.find((x) => x.id === ref.id);
  const c = m && getLoc(m, ref.k);
  if (!m || !c) return { project: p, id: ref.id };
  // a line at φ takes a direction α to 2φ − α
  const turn =
    m.plan && shapeOfMember(p, ref.id) === "area"
      ? turned(m.plan, (2 * Math.atan2(u[1], u[0]) * 180) / Math.PI - (m.plan.angle ?? 0))
      : {};
  if (
    mode === "typical" &&
    m.plan &&
    (turn.dir !== m.plan.dir || (turn.angle ?? 0) !== (m.plan.angle ?? 0)) &&
    "dir" in turn
  )
    throw new Error(`The span of ${m.mark} turns too: use new marks for the copies`);
  const flip = (x: number, y: number): P2 => {
    const t = (x - a[0]) * u[0] + (y - a[1]) * u[1];
    return [r3(2 * (a[0] + t * u[0]) - x), r3(2 * (a[1] + t * u[1]) - y)];
  };
  let q1 = flip(c.x1, c.y1);
  let q2 = c.x2 !== undefined ? flip(c.x2, c.y2 ?? c.y1) : undefined;
  // the retained side follows from the direction of the wall, which a reflection reverses
  if (q2 && m.kind === "retainingWall") [q1, q2] = [q2, q1];
  const r = copyLocation(p, ref, [0, 0, 0], mode);
  const set = (x: Loc): Loc => ({ ...x, x1: q1[0], y1: q1[1], ...(q2 ? { x2: q2[0], y2: q2[1] } : {}) });
  return {
    id: r.id,
    project: mapMember(r.project, r.id, (x) => {
      const pl = x.plan!;
      const also = pl.also ?? [];
      return {
        ...x,
        plan:
          r.id !== ref.id
            ? { ...pl, ...set(pl), ...turn }
            : { ...pl, also: [...also.slice(0, -1), set(also[also.length - 1])] },
      } as MemberSpec;
    }),
  };
}

/** a typed plan point: "12, 16'-6\"" from the origin, "@4, 0" from the last picked point; undefined if not one */
export function parsePoint(s: string, from?: P2): P2 | undefined {
  const rel = s.trim().startsWith("@");
  const v = s.trim().replace(/^@/, "").split(",").map(parseLength);
  if (v.length !== 2 || v.some((x) => !Number.isFinite(x)) || (rel && !from)) return undefined;
  return rel ? [r3(from![0] + v[0]), r3(from![1] + v[1])] : [v[0], v[1]];
}

/**
 * Delete one location. The member's last location: "unplace" keeps the member (its design and
 * sheet) off the model; "member" deletes it and the load-path links that come from it.
 */
export function deleteLocation(p: Project, ref: LocRef, last: "unplace" | "member" = "unplace"): Project {
  const m = p.members.find((x) => x.id === ref.id);
  const pl = m?.plan;
  if (!m || !pl) return p;
  const also = pl.also ?? [];
  if (ref.k > 0)
    return mapMember(
      p,
      m.id,
      (x) => ({ ...x, plan: { ...pl, also: also.filter((_, i) => i !== ref.k - 1) } }) as MemberSpec,
    );
  if (also.length) {
    const [next, ...rest] = also;
    return mapMember(
      p,
      m.id,
      (x) =>
        ({
          ...x,
          plan: { ...pl, ...next, z: next.z ?? pl.z, ...(rest.length ? { also: rest } : { also: undefined }) },
        }) as MemberSpec,
    );
  }
  if (last === "unplace") return mapMember(p, m.id, (x) => ({ ...x, plan: undefined }) as MemberSpec);
  return removeMember(p, m.id);
}

/** delete a member and every reference to it (links, tension ties, uplift sources, base plates) */
export function removeMember(p: Project, id: string): Project {
  return {
    ...p,
    members: p.members
      .filter((m) => m.id !== id)
      .map((m) => ({
        ...m,
        links: m.links.filter((l) => l.sourceId !== id),
        ...(m.kind === "ceilingJoist" && m.tensionFrom === id ? { tensionFrom: undefined } : {}),
        ...(m.kind === "shearWall" && m.upliftFrom === id ? { upliftFrom: undefined } : {}),
        ...(m.kind === "shearWall" && m.topFrom?.id === id ? { topFrom: undefined } : {}),
        ...(m.kind === "basePlate" && m.sourceId === id ? { sourceId: undefined } : {}),
        ...(m.kind === "holdownFooting" && m.alsoIds ? { alsoIds: m.alsoIds.filter((x) => x !== id) } : {}),
        ...(m.kind === "footing" && m.locations
          ? { locations: m.locations.map((x) => ({ ...x, links: x.links.filter((l) => l.sourceId !== id) })) }
          : {}),
      })) as MemberSpec[],
  };
}

// ---------------------------------------------------------------- drawn vs design length

export interface LengthCheck {
  id: string;
  mark: string;
  /**
   * the design field: "span", "length", "run", "b", "height", "rise"; "spans": supports the beam or the rafters are
   * not designed for
   */
  field: string;
  drawn: number;
  design: number;
  /** the spans of the design, where `layout` has others */
  now?: number[];
  /** a beam's spans between the supports drawn under it, set together with the drawn length */
  layout?: BeamLayout;
  /** a single span / length the model can set; multi-span members are listed only */
  settable: boolean;
}

export interface BeamLayout {
  spans: number[];
  left: number;
  right: number;
}

/** a beam within the depth of the joists: they hang from its sides and cannot run through it */
export const isFlush = (beam: Inst, joists: Inst) => beam.top > joists.bottom + 0.1 && beam.bottom < joists.top - 0.1;

/** the line through the middle of a framing area along its members (no direction entered: the longer side) */
export function centreline({ m, a, b }: Inst): { a: P2; b: P2 } {
  const { s, c, at } = areaBox(m.plan, a, b);
  const mid = (c[0] + c[1]) / 2;
  return { a: at(s[0], mid), b: at(s[1], mid) };
}

/**
 * Spans of a drawn beam between the posts, columns, walls and lower beams under its line (a bearing
 * within 6 in. of an end is the end); undefined with fewer than two supports. A flush beam that runs past an end
 * carries it. A framing area is read along its centreline: the walls and dropped beams under the joists, and a
 * flush beam at an end.
 */
export function beamLayout(m: MemberSpec, all: Inst[]): BeamLayout | undefined {
  const inst = all.find((i) => i.m.id === m.id && i.k === 0);
  if (!inst) return undefined;
  const area = AREAS.has(m.kind);
  const me = area ? { ...inst, ...centreline(inst) } : inst;
  const L = dist(me.a, me.b);
  const u: P2 = [(me.b[0] - me.a[0]) / L, (me.b[1] - me.a[1]) / L];
  const along = (q: P2) => (q[0] - me.a[0]) * u[0] + (q[1] - me.a[1]) * u[1];
  const off = (q: P2) => (q[0] - me.a[0]) * u[1] - (q[1] - me.a[1]) * u[0];
  const gable = m.kind === "beam" && (m.role === "ridge" || m.role === "purlin");
  const ts: number[] = [];
  for (const i of all) {
    if (i.m.id === m.id || (i.m.kind === "wall" && i.m.nonBearing)) continue;
    if (isPost(i.m)) {
      if (area || i.top < me.bottom + liftAt(me, i.a) - MAX_GAP) continue;
      // a post drawn to the story height still carries the beam it reaches
      if (i.bottom < me.bottom - 1 && Math.abs(off(i.a)) <= PLAN_TOL) ts.push(along(i.a));
      continue;
    }
    const [o1, o2] = [off(i.a), off(i.b)];
    // it crosses the line, or ends on it, at an angle
    if (Math.abs(o1 - o2) < 0.2 * dist(i.a, i.b) || Math.min(o1, o2) > PLAN_TOL || Math.max(o1, o2) < -PLAN_TOL)
      continue;
    const t = Math.max(0, Math.min(1, o1 / (o1 - o2)));
    const x = along(i.a) + t * (along(i.b) - along(i.a));
    const beam = isBeam(i.m) || i.m.kind === "ledger";
    const end = x < 0.5 || x > L - 0.5;
    // ridge and purlin beams end on a post in the gable wall
    if (gable && WALLS.has(i.m.kind) && i.bottom < me.bottom - 1 && i.top < me.bottom && end) {
      ts.push(x);
      continue;
    }
    // where they cross: either one may slope
    const here: P2 = [me.a[0] + u[0] * x, me.a[1] + u[1] * x];
    const [mine, top] = [me.bottom + liftAt(me, here), topAt(i, here)];
    // a slab is cast over the beams under it
    const seat = m.kind === "concreteSlab" ? me.top : mine;
    const below =
      STANDING.has(i.m.kind) || i.m.kind === "retainingWall" ? i.bottom < me.bottom - 1 : beam && top <= seat + 0.1;
    const past = area || (o1 * o2 < 0 && Math.min(Math.abs(o1), Math.abs(o2)) > 0.5);
    const flush = beam && past && top > mine + 0.1 && underAt(i, here) < topAt(me, here) - 0.1;
    if (top < mine - MAX_GAP || (!below && !(flush && end))) continue;
    ts.push(x);
  }
  const at: number[] = [];
  for (const t of ts.filter((x) => x > -PLAN_TOL && x < L + PLAN_TOL).sort((a, b) => a - b)) {
    const x = t < 0.5 ? 0 : t > L - 0.5 ? L : t;
    if (!at.length || x - at[at.length - 1] > 0.5) at.push(x);
  }
  if (at.length < 2) return undefined;
  return { spans: at.slice(1).map((x, i) => r3(x - at[i])), left: r3(at[0]), right: r3(L - at[at.length - 1]) };
}

/** a wall or beam carries the rafters over it when its top is this close to their underside, ft */
const SEAT = 0.25;
/**
 * The walls and beams drawn under the rafters of a roof between the plate and the ridge, along the eave. `at`:
 * horizontal distances from the plate the rafters are designed for: supports over the whole width, under both slopes
 * of a gable. `odd`: the others, and why the rafters are not designed on them.
 */
export function supportsUnder(me: Inst, all: Inst[]): { at: number[]; on: Inst[]; odd: { on: Inst[]; why: string }[] } {
  const pl = me.m.plan!;
  if (me.m.kind !== "rafter" || !((pl.rise ?? 0) > 0)) return { at: [], on: [], odd: [] };
  const { s, c, of, at } = areaBox(pl, me.a, me.b);
  const mid = (s[0] + s[1]) / 2;
  const shed = pl.roof === "shed";
  const run = shed ? s[1] - s[0] : mid - s[0];
  const low = of(me.a)[0];
  const lines: { side: boolean; x: number; on: Inst[]; part: P2[] }[] = [];
  for (const i of all) {
    if (!isBeam(i.m) && (!WALLS.has(i.m.kind) || isPartition(i.m))) continue;
    const [p, q] = [of(i.a), of(i.b)];
    if (Math.abs(p[0] - q[0]) > 0.1 * Math.abs(p[1] - q[1])) continue;
    const v = (p[0] + q[0]) / 2;
    const part: P2 = [Math.max(c[0], Math.min(p[1], q[1])), Math.min(c[1], Math.max(p[1], q[1]))];
    const side = !shed && v > mid;
    const x = shed ? Math.abs(v - low) : side ? s[1] - v : v - s[0];
    if (v < s[0] || v > s[1] || x < 0.5 || x > run - 0.5 || part[1] - part[0] < 0.5) continue;
    const here = at(v, (part[0] + part[1]) / 2);
    if (Math.abs(topAt(i, here) - underAt(me, here)) > SEAT) continue;
    const line = lines.find((l) => l.side === side && Math.abs(l.x - x) < 0.5);
    if (line) {
      line.on.push(i);
      line.part.push(part);
    } else lines.push({ side, x, on: [i], part: [part] });
  }
  lines.sort((l, r) => l.x - r.x);
  const gap = (l: (typeof lines)[number]) => {
    let [end, most] = [c[0], 0];
    for (const [x, y] of [...l.part.sort((a, b) => a[0] - b[0]), [c[1], c[1]]]) {
      most = Math.max(most, x - end);
      end = Math.max(end, y);
    }
    return most;
  };
  const why = (l: (typeof lines)[number]) =>
    me.m.slopes
      ? "the rafters of hip roofs and of roofs that join are designed from the plate to the ridge, hip or valley"
      : gap(l) > 1
        ? "it carries the rafters over a part of the roof only: draw that part of the roof by itself"
        : !shed && !lines.some((o) => o.side !== l.side && Math.abs(o.x - l.x) < 0.5 && gap(o) <= 1)
          ? "it is under one slope only: draw one under the other slope too, or each slope as a roof of one slope"
          : "";
  const good = lines.filter((l) => !why(l));
  const one = good.filter((l) => !l.side);
  const many = one.length > 2 ? "the rafters are designed for two supports between the plate and the ridge" : "";
  const other = (x: number) =>
    shed ? x : good.reduce((a, l) => (l.side && Math.abs(l.x - x) < Math.abs(a - x) ? l.x : a), 1e3);
  return {
    at: many ? [] : one.map((l) => r3((l.x + other(l.x)) / 2)),
    on: lines.flatMap((l) => l.on),
    odd: lines.flatMap((l) => {
      const w = why(l) || many;
      return w ? [{ on: l.on, why: w }] : [];
    }),
  };
}

/**
 * Members whose drawn length differs from the design length by more than tol (ft): beams (span total
 * unless the design span is placed on the line by s0), framing areas (span total along the span
 * direction), rafters (run: half the width; the supports under them), trusses, walls, shear walls, masonry walls.
 */
export function lengthChecks(p: Project, tol = 0.5): LengthCheck[] {
  const out: LengthCheck[] = [];
  const all = instances(p);
  for (const m of p.members) {
    const pl = m.plan;
    if (pl && STANDING.has(m.kind) && m.kind !== "masonryWall") {
      const h = m.kind === "wall" ? m.plateHeight : m.kind === "shearWall" ? m.h : "height" in m ? m.height : undefined;
      const clear = clearOver(p, [pl.x1, pl.y1], [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1], pl.z, m.id, all, h);
      if (clear !== undefined && h !== undefined && Math.abs(clear - h) > tol)
        out.push({ id: m.id, mark: m.mark, field: "height", drawn: clear, design: r3(h), settable: true });
    }
    if (!pl || pl.x2 === undefined) continue;
    const a: P2 = [pl.x1, pl.y1];
    const b: P2 = [pl.x2, pl.y2 ?? pl.y1];
    const L = dist(a, b);
    const ext = spanOf(pl, a, b);
    const add = (field: string, drawn: number, design: number, settable: boolean) => {
      if (Math.abs(drawn - design) > tol)
        out.push({ id: m.id, mark: m.mark, field, drawn: r3(drawn), design: r3(design), settable });
    };
    type Spanning = { spans: number[]; leftCantilever?: number; rightCantilever?: number };
    const total = (x: Spanning) =>
      x.spans.reduce((s, v) => s + v, 0) + (x.leftCantilever ?? 0) + (x.rightCantilever ?? 0);
    switch (m.kind) {
      case "joist":
      case "ijoist":
      case "ceilingJoist":
      case "beam":
      case "concreteBeam":
      case "concreteSlab":
      case "purlin":
      case "steelBeam": {
        const area = AREAS.has(m.kind);
        const mm: Spanning = m;
        const found = pl.s0 === undefined ? beamLayout(m, all) : undefined;
        // the ceiling-joist and purlin designs have no cantilevers
        const fixed = m.kind === "ceilingJoist" || m.kind === "purlin";
        const layout = fixed && (found?.left || found?.right) ? undefined : found;
        const now = [mm.leftCantilever ?? 0, ...m.spans, mm.rightCantilever ?? 0];
        const drawn = layout && [layout.left, ...layout.spans, layout.right];
        if (drawn && (drawn.length !== now.length || drawn.some((v, i) => Math.abs(v - now[i]) > tol))) {
          const one = drawn.length === 3 && !layout.left && !layout.right && now.length === 3 && !now[0] && !now[2];
          out.push({
            id: m.id,
            mark: m.mark,
            field: one ? "span" : "spans",
            drawn: r3(area ? ext : L),
            design: r3(total(m)),
            now: now.filter(Boolean),
            layout,
            // shortcut: 3 continuous spans at most, as the beam design; divide a longer line at a support
            settable: layout.spans.length <= 3,
          });
          break;
        }
        if (drawn) break;
        // a beam drawn longer than its span on purpose carries s0; only a shorter line is wrong then
        if (area || pl.s0 === undefined || L < total(m) - tol)
          add("span", area ? ext : L, total(m), m.spans.length === 1 && !mm.leftCantilever && !mm.rightCantilever);
        break;
      }
      case "rafter":
        if ((pl.rise ?? 0) > 0) {
          const run = pl.roof === "shed" ? ext : ext / 2;
          add("run", run, m.run, true);
          const parts = (to: number, xs: number[]) => [...xs, to].map((x, i) => r3(x - (xs[i - 1] ?? 0)));
          const now = [...(m.supports ?? [])].sort((x, y) => x - y);
          const { at } = supportsUnder(
            all.find((i) => i.m.id === m.id)!,
            all,
          );
          if (at.length !== now.length || at.some((x, i) => Math.abs(x - now[i]) > tol))
            out.push({
              id: m.id,
              mark: m.mark,
              field: "spans",
              drawn: r3(run),
              design: r3(m.run),
              now: parts(m.run, now),
              layout: { spans: parts(run, at), left: 0, right: 0 },
              settable: true,
            });
        }
        break;
      case "woodTruss":
      case "truss":
      case "steelTruss":
        add("span", ext, m.span, true);
        break;
      case "wall":
        add("length", L, m.length, true);
        break;
      case "shearWall":
        add("b", L, m.b, true);
        break;
      case "masonryWall":
        add("length", L, m.L, true);
        break;
      case "lintel":
        add("opening", L, m.opening, true);
        break;
      case "stair": {
        // up to the top of the beam at its head
        const on = flightOn(pl);
        const head = on.at(on.run, on.width / 2);
        const tops = all
          .filter((i) => (isBeam(i.m) || i.m.kind === "ledger") && toSeg(head, i.a, i.b) <= PLAN_TOL)
          .map((i) => topAt(i, head) - pl.z)
          .filter((h) => h > 1);
        const top = tops.reduce((x, h) => (Math.abs(h - m.rise) < Math.abs(x - m.rise) ? h : x), tops[0]);
        // the finished floors are up to 3 in. over the framing
        if (top !== undefined && Math.abs(top - m.rise) > 0.25) add("rise", top, m.rise, true);
        break;
      }
    }
  }
  return out;
}

/** set a member's design length from its drawn location (one settable LengthCheck) */
export function setLengthFromModel(p: Project, c: LengthCheck): Project {
  if (!c.settable) return p;
  if (c.layout) {
    const { spans, left, right } = c.layout;
    return mapMember(p, c.id, (m) => {
      if (m.kind === "rafter") {
        const supports = spans.slice(0, -1).map((_, i) => r3(spans.slice(0, i + 1).reduce((s, v) => s + v, 0)));
        return { ...m, supports: supports.length ? supports : undefined };
      }
      if (!("spans" in m)) return m;
      const ends = { leftCantilever: left || undefined, rightCantilever: right || undefined };
      if (!("bearing" in m)) return { ...m, spans, ...(m.kind === "purlin" ? {} : ends) } as MemberSpec;
      const b = m.bearing as unknown[];
      const bearing =
        b.length === spans.length + 1 ? b : [b[0], ...spans.slice(1).map(() => b[1] ?? b[0]), b[b.length - 1]];
      return {
        ...m,
        spans,
        ...ends,
        bearing,
      } as MemberSpec;
    });
  }
  if (c.field === "rise") return fitStairs(mapMember(p, c.id, (m) => (m.kind === "stair" ? withRise(m, c.drawn) : m)));
  if (c.field === "height")
    return mapMember(p, c.id, (m) => {
      const pl = m.plan!;
      return sized(m, [pl.x1, pl.y1], [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1], undefined, c.drawn);
    });
  return mapMember(p, c.id, (m) => {
    const pl = m.plan!;
    const a: P2 = [pl.x1, pl.y1];
    const b: P2 = [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1];
    return sized(m, a, b, pl);
  });
}
