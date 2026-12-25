/**
 * 3D building model, physical and analytical.
 *
 * Sources, drawn together:
 *  - the lateral model: plan Lx × Ly, stories, wall lines with openings, shear-wall segments
 *    on their lines and the gable roof (projects without member plan locations);
 *  - every member with a plan location (`plan` on the member).
 *
 * Physical model (Revit-like): each member as built — wall plates, studs at spacing, headers
 * and sheathing; joists, rim boards and subfloor; I-joist flanges and web; Fink trusses with
 * webs and roof sheathing; posts and girders; pads with pedestals and reinforcement.
 *
 * Analytical model (STAAD-like): member centrelines, nodes merged at connections and
 * numbered, supports and moment releases, applied loads by load type, and the HouseCalc
 * analysis results (moment, shear, deflection, reactions, utilisation) on the members.
 *
 * Coordinates in ft: X east, Y north, Z up.
 */

import { fmtInFraction } from "@/engine/core/fmt";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import type { BeamAnalysis, BeamLoad } from "@/engine/analysis/beam";
import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project, WallSpec } from "@/engine/project/schema";
import { steelShape, type SteelShape } from "@/engine/data/steel";
import { AREAS, BEAMS, isTruss, POSTS, ROOF, STANDING } from "./kinds";
import { buildOther, voidOf, voidsIn, wallParts } from "./memberShapes";
import { areaBox, rafterLines, roofShapes, type RoofShape } from "./roof";
export { areaBox, areaCorners } from "./roof";

export type CheckState = "PASS" | "FAIL" | "ERR";
export type Vec = [number, number, number];
export type Mat = "wood" | "engineered" | "sheathing" | "gypsum" | "concrete" | "rebar" | "steel" | "masonry";

/** a flat panel (sheathing of a hip or joined roof, side wall of a dormer), a convex polygon */
export interface Panel {
  pts: Vec[];
  mat: Mat;
}

export interface ModelOpening {
  /** start along the wall, width, sill height and opening height, ft */
  x: number;
  w: number;
  sill: number;
  h: number;
  type: "door" | "window";
}

export interface ModelWall {
  id: string;
  label: string;
  dir: "X" | "Y";
  /** start point of the wall (plan X, plan Y, base elevation), ft */
  x0: number;
  y0: number;
  z0: number;
  length: number;
  height: number;
  openings: ModelOpening[];
  /** shear-wall segment: the member drawn and its check state */
  memberId?: string;
  state?: CheckState;
  ratio?: number;
}

/**
 * A straight prismatic piece from a to b (centroid line), w wide (horizontal, across the axis)
 * and d deep (perpendicular to the axis in its vertical plane), ft. A vertical piece is w along
 * the yaw direction (radians from +X) and d across it.
 */
export interface Stick {
  a: Vec;
  b: Vec;
  w: number;
  d: number;
  yaw?: number;
  mat?: Mat;
}

export type SupportKind = "pin" | "roller" | "fixed" | "line";

/** analysis results along one analytical element, x from `a` toward `b`, ft */
export interface ElementResult {
  a: Vec;
  b: Vec;
  total: number;
  /** support positions along the element, ft */
  supports: number[];
  x: number[];
  Mmax: number[];
  Mmin: number[];
  shearX: number[];
  Vmax: number[];
  Vmin: number[];
  /** in, down + */
  defl: number[];
  basis: string;
  /** applied loads by load type, along the element */
  loads: Partial<Record<LoadType, BeamLoad[]>>;
  /** this element stands for every member of a framing area (typical) */
  typical: boolean;
}

export interface Analytical {
  lines: [Vec, Vec][];
  /** wall / panel surfaces (closed polygons) */
  surfaces: Vec[][];
  /** door and window openings in a wall surface: bottom corners, then top corners */
  openings?: Vec[][];
  supports: { at: Vec; kind: SupportKind; dir?: Vec }[];
  /** moment releases (pinned member ends) */
  releases: Vec[];
  element?: ElementResult;
  /** support reactions, lb (plf with perFoot), down + */
  reactions: { at: Vec; value: number; unit: "lb" | "plf"; combo: string }[];
}

export interface ModelMember {
  id: string;
  /** placed location (0: the member's own plan location, then its repeats) */
  k: number;
  label: string;
  kind: MemberSpec["kind"];
  levelId: string;
  /** detailed physical pieces */
  physical: Stick[];
  panels: Panel[];
  /** size as tagged on the drawings, e.g. "2x10 DF-L No.2 @ 16 in. o.c." */
  tag: string;
  analytical: Analytical;
  /** label anchor */
  at: Vec;
  state?: CheckState;
  ratio?: number;
  /** callout of the result, e.g. "2x10 DF-L No.2 @ 16 in. o.c." */
  callout?: string;
}

/** two footings drawn on the same piece of concrete: the strip, and the same strip checked under the shear walls */
export const sameFooting = (a: ModelMember, b: ModelMember) =>
  (["a", "b"] as const).every((e) => [0, 1].every((i) => Math.abs(a.physical[0][e][i] - b.physical[0][e][i]) < 0.5));

export interface ModelNode {
  n: number;
  at: Vec;
}

export interface Model3D {
  Lx: number;
  Ly: number;
  levels: { name: string; z: number }[];
  lines: ModelWall[];
  shearWalls: ModelWall[];
  roof?: { ridge: "X" | "Y"; eave: number; rise: number };
  members: ModelMember[];
  /** analytical nodes, merged within NODE_TOL and numbered bottom-up */
  nodes: ModelNode[];
  /** the project's levels (structure levels), bottom up, for isolating members by level */
  memberLevels: { id: string; name: string }[];
  /** structural grid lines (plan), from the column, wall and beam lines: numbers along X, letters along Y */
  grids: { name: string; a: [number, number]; b: [number, number] }[];
  /** level datums: the elevation each level's walls / posts stand on */
  datums: { id: string; name: string; z: number }[];
  bounds: { min: Vec; max: Vec };
  /** shear walls whose line is missing (listed so the engineer can fix the input) */
  unplaced: string[];
  /**
   * framing drawn from the lateral model and the members not placed on plan (physical view only, not
   * analysed): shear walls framed on their lines, the rest of each line as stud walls, the roof framing
   * from the rafter / truss member and ceiling joists over the plan, the strip footing under the perimeter
   */
  framing: ModelMember[];
}

export const NODE_TOL = 0.6; // ft: analytical ends closer than this are one node (eccentric seats, plate offsets)
export const IN = 1 / 12;
export const MAX_PARTS = 2000;

/** actual dressed section of a nominal sawn size, in (NDS Supplement Table 1A / 1B) */
export function dressed(size: string): { b: number; d: number } | undefined {
  const m = size.match(/^(\d+)x(\d+)$/);
  if (!m) return undefined;
  const t = Number(m[1]);
  const w = Number(m[2]);
  return { b: t - 0.5, d: t >= 5 || w <= 6 ? w - 0.5 : w - 0.75 };
}

/** nominal bar diameter, in (#3 … #11) */
export const barDia = (size: string) => {
  const n = Number(size.replace("#", ""));
  return n > 0 ? n / 8 : 0.5;
};

type WoodMat = Extract<MemberSpec, { kind: "beam" }>["material"];
export const woodSection = (mat: WoodMat) =>
  mat.kind === "sawn"
    ? { b: (dressed(mat.size)?.b ?? 1.5) * mat.plies, d: dressed(mat.size)?.d ?? 9.25 }
    : mat.kind === "glulam"
      ? { b: mat.b, d: mat.d }
      : { b: mat.plies * mat.plyWidth, d: mat.d };

const TJI_FLANGE: Record<string, number> = {
  "TJI 110": 1.75,
  "TJI 210": 2.0625,
  "TJI 230": 2.3125,
  "TJI 360": 2.3125,
  "TJI 560": 3.5,
};
export const ijoistDepth = (depth: string) => parseFloat(depth.replace("-1/2", ".5").replace("-7/8", ".875"));

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
/** depth of a sloped piece straight up over its depth square to the slope: sheathing sits on the rafters */
const steepness = (run: number, rise: number) => (run > 0 ? Math.hypot(run, rise) / run : 1);
const lerp = (a: Vec, b: Vec, t: number): Vec => add(a, mul([b[0] - a[0], b[1] - a[1], b[2] - a[2]], t));

/** how far end 2 of a sloped beam is above end 1, ft */
export const beamRise = (m: MemberSpec, length: number) => (m.kind === "beam" ? ((m.pitch ?? 0) * length) / 12 : 0);

/** the beam analysis and governing diagrams a member result carries, if any */
export function analysisOf(result: unknown): { analysis: BeamAnalysis; diagrams?: ElementDiagrams } | undefined {
  const r = result as {
    analysis?: BeamAnalysis;
    diagrams?: ElementDiagrams;
    design?: { analysis?: BeamAnalysis; diagrams?: ElementDiagrams };
  };
  if (r?.design?.analysis) return { analysis: r.design.analysis, diagrams: r.design.diagrams };
  if (r?.analysis?.byType) return { analysis: r.analysis, diagrams: r.diagrams };
  return undefined;
}

interface ElementDiagrams {
  x: number[];
  Mmax: number[];
  Mmin: number[];
  shearX: number[];
  Vmax: number[];
  Vmin: number[];
  defl: number[];
  deflMin?: number[];
  comboLabel: string;
}

/** diagrams on the element: the governing-combination envelopes, else the unfactored sum of the load types */
export function elementResult(
  analysis: BeamAnalysis,
  diagrams: ElementDiagrams | undefined,
  a: Vec,
  b: Vec,
  typical: boolean,
): ElementResult {
  const loads: ElementResult["loads"] = {};
  for (const t of LOAD_TYPES) {
    const ls = analysis.byType[t]?.loads ?? [];
    if (ls.length) loads[t] = ls;
  }
  if (diagrams)
    return {
      a,
      b,
      total: analysis.totalLength,
      supports: analysis.supports,
      ...diagrams,
      basis: `governing combination: ${diagrams.comboLabel}`,
      loads,
      typical,
    };
  const n = analysis.x.length;
  const sum = (f: (t: LoadType, i: number) => number) =>
    Array.from({ length: n }, (_, i) => LOAD_TYPES.reduce((s, t) => s + (analysis.byType[t] ? f(t, i) : 0), 0));
  const M = sum((t, i) => analysis.byType[t].M[i]);
  const VL = sum((t, i) => analysis.byType[t].VL[i]);
  const VR = sum((t, i) => analysis.byType[t].VR[i]);
  const shearX = analysis.x.flatMap((x) => [x, x]);
  const V = VL.flatMap((v, i) => [v, VR[i]]);
  return {
    a,
    b,
    total: analysis.totalLength,
    supports: analysis.supports,
    x: analysis.x,
    Mmax: M,
    Mmin: M,
    shearX,
    Vmax: V,
    Vmin: V,
    defl: sum((t, i) => analysis.byType[t].defl[i]),
    basis: "unfactored sum of the load types (D + L + Lr + S)",
    loads,
    typical,
  };
}

export interface Built {
  physical: Stick[];
  panels?: Panel[];
  analytical: Analytical;
}

const fr = (v: number) => `${Math.round(v * 100) / 100}`;
/** member size as tagged on the plans */
export function sizeTag(m: MemberSpec): string {
  const wood = (mat: WoodMat) =>
    mat.kind === "sawn"
      ? `${mat.plies > 1 ? `(${mat.plies}) ` : ""}${mat.size} ${mat.species} ${mat.grade}`
      : mat.kind === "glulam"
        ? `${fmtInFraction(mat.b)}x${fmtInFraction(mat.d)} GLB ${mat.combo}`
        : `${mat.plies > 1 ? `(${mat.plies}) ` : ""}${fmtInFraction(mat.plyWidth)}x${fmtInFraction(mat.d)} ${mat.product}`;
  switch (m.kind) {
    case "joist":
    case "rafter":
    case "ceilingJoist":
      return `${m.size} ${m.species} ${m.grade} @ ${m.spacing}" o.c.`;
    case "ijoist":
      return `${m.depth} ${m.series} @ ${m.spacing}" o.c.`;
    case "wall":
      return `${m.size} ${m.species} ${m.grade} @ ${m.spacing}" o.c.`;
    case "beam":
    case "post":
      return wood(m.material);
    case "woodTruss":
    case "truss":
      return `Truss @ ${"spacing" in m ? m.spacing : 24}" o.c.`;
    case "steelBeam":
    case "steelColumn":
      return m.shape;
    case "shearWall":
      return `${m.sides.length > 1 ? "2 sides " : ""}${m.sides[0]?.key ?? ""} @ ${m.sides[0]?.spacing ?? ""}" edge`;
    case "footing":
      return m.type === "pad" ? `${fr(m.B)}'x${fr(m.L ?? m.B)}'x${m.h}" pad` : `${fr(m.B)}' wide x ${m.h}" strip`;
    case "holdownFooting":
      return `${fr(m.B)}' wide x ${m.h}" strip`;
    case "masonryWall":
      return m.material === "cmu" ? `${Math.ceil(m.t)}" CMU wall` : `${fmtInFraction(m.t)}" concrete wall`;
    case "retainingWall":
      return `${m.stem.material === "cmu" ? `${Math.ceil(m.stem.t)}" CMU` : `${fmtInFraction(m.stem.t)}" concrete`} stem, H = ${fr(m.Hr)}'`;
    case "concreteBeam":
      return `${fr(m.b)}x${fr(m.h)} conc. (${m.bottom.count}) ${m.bottom.size} bot., (${m.top.count}) ${m.top.size} top`;
    case "concreteColumn":
      return `${fr(m.b)}x${fr(m.h)} conc. (${2 * (m.bars.nb + m.bars.nh) - 4}) ${m.bars.size}`;
    case "concreteSlab":
      return `${fr(m.h)}" conc. slab, ${m.bottom.size} @ ${m.bottom.spacing}" o.c.`;
    case "slabOnGrade":
      return `${fr(m.h)}" slab on grade, ${m.bars.size} @ ${m.bars.spacing}" o.c. e.w.`;
    case "cfsWall":
      return `${m.designation} @ ${m.spacing}" o.c.`;
    case "cfsOpening":
      return `${m.head.build === "single" ? "" : "(2) "}${m.head.designation} header`;
    case "purlin":
      return `${fr(m.D)}${m.shape}${fr(m.B)}x${m.t.toFixed(3)} @ ${fr(m.spacing)}' o.c.`;
    case "steelTruss":
      return `Steel truss @ ${fr(m.spacing)}' o.c.`;
    case "ledger":
      return `${m.ledger.size} ${m.ledger.species} ${m.ledger.grade} ledger, ${fmtInFraction(m.fastener.D)}" ${m.fastener.type === "bolt" ? "bolts" : "lags"} @ ${m.fastener.spacing}" o.c.`;
    case "lintel":
      return `${fr(m.b)}x${fr(m.h)} conc. lintel, (${m.bars.count}) ${m.bars.size}`;
    case "guardPost":
      return `${m.post.size} ${m.post.species} ${m.post.grade} guard post`;
    case "angleBrace":
      return `${m.shape} brace`;
    case "crawlSpace":
      return `Crawl space, ${fr(m.area)} sf`;
    case "stair":
      return `(${m.stringers}) ${wood(m.material)} ${m.cut ? "cut " : ""}stringers`;
    default:
      return "";
  }
}

/** pieces of a steel section between a and b (centroid line); `side` the horizontal across-axis direction */
function steelPieces(sh: SteelShape, a: Vec, b: Vec, vertical: boolean, side: Vec): Stick[] {
  const D = sh.d * IN;
  const B = sh.bf * IN;
  const tw = Math.max(sh.tw * IN, 0.02);
  const tf = Math.max(sh.tf * IN, 0.02);
  const up: Vec = vertical ? side : [0, 0, 1];
  const lat: Vec = vertical ? [-side[1], side[0], 0] : side;
  const off = (v: Vec, k: number): [Vec, Vec] => [add(a, mul(v, k)), add(b, mul(v, k))];
  // vertical pieces: w along the yaw direction (lat), d across (up)
  const yaw = Math.atan2(lat[1], lat[0]);
  const piece = (p: [Vec, Vec], w: number, d: number): Stick => ({ a: p[0], b: p[1], w, d, yaw, mat: "steel" });
  if (sh.family === "HSSR") return [piece([a, b], D, D)];
  if (sh.family === "HSS")
    return [
      piece(off(up, (D - tf) / 2), B, tf),
      piece(off(up, -(D - tf) / 2), B, tf),
      piece(off(lat, (B - tw) / 2), tw, D - 2 * tf),
      piece(off(lat, -(B - tw) / 2), tw, D - 2 * tf),
    ];
  const web = sh.family === "C" ? off(lat, -(B - tw) / 2) : ([a, b] as [Vec, Vec]);
  return [piece(off(up, (D - tf) / 2), B, tf), piece(off(up, -(D - tf) / 2), B, tf), piece(web, tw, D - 2 * tf)];
}

export const emptyAnalytical = (): Analytical => ({
  lines: [],
  surfaces: [],
  supports: [],
  releases: [],
  reactions: [],
});

/** placed beams and bearing walls, so walls do not draw a header a beam member already is and shear walls on a bearing wall are not framed twice */
export interface PlanContext {
  beams: { a: [number, number]; b: [number, number]; top: number; depth: number }[];
  walls: { a: [number, number]; b: [number, number]; z: number; top?: number; t?: number; stud?: boolean }[];
  /** openings a lintel or a framed opening makes in a wall; z0 open: down to the base of the wall */
  voids?: { a: [number, number]; b: [number, number]; z0?: number; z1: number }[];
}

/** distance of p from the line through a, b and its position along it, ft */
const onLine = (p: [number, number], a: [number, number], b: [number, number]) => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const dx = p[0] - a[0];
  const dy = p[1] - a[1];
  return { off: Math.abs(dx * u[1] - dy * u[0]), s: dx * u[0] + dy * u[1], len };
};

/**
 * One placed member, physical and analytical. `center` is the plan centre of the model (walls put
 * their sheathing on the face away from it).
 */
export function buildMember(
  m: Placed,
  result: unknown,
  center: [number, number],
  ctx: PlanContext = { beams: [], walls: [] },
  /** a shear wall drawn from its wall line: the line's openings within it */
  opts: { openings?: WallSpec["openings"] } = {},
): Built | undefined {
  const pl = m.plan;
  if (!pl) return undefined;
  const { x1, y1, z } = pl;
  const x2 = pl.x2 ?? x1;
  const y2 = pl.y2 ?? y1;
  const an = emptyAnalytical();
  const physical: Stick[] = [];
  const res = result as
    { reactions?: { x: number; maxDown: number; maxDownCombo: string; perFoot?: unknown }[] } | undefined;
  const rx = res?.reactions ?? [];
  const other = buildOther(m, result, ctx);
  if (other) return other;

  if (m.kind === "post") {
    const s = woodSection(m.material);
    physical.push({ a: [x1, y1, z], b: [x1, y1, z + m.height], w: s.b * IN, d: s.d * IN, mat: "wood" });
    an.lines.push([
      [x1, y1, z],
      [x1, y1, z + m.height],
    ]);
    an.supports.push({ at: [x1, y1, z], kind: "pin" });
    an.releases.push([x1, y1, z + m.height]);
    if (rx[0]) an.reactions.push({ at: [x1, y1, z], value: rx[0].maxDown, unit: "lb", combo: rx[0].maxDownCombo });
    return { physical, analytical: an };
  }

  if (m.kind === "footing" || m.kind === "holdownFooting") {
    const h = m.h * IN;
    const cover = 3 * IN;
    if (m.kind === "footing" && m.type === "pad") {
      const db = m.rebar ? barDia(m.rebar.size) * IN : 0;
      const B = m.B;
      const L = m.L ?? m.B;
      physical.push({ a: [x1, y1, z - h], b: [x1, y1, z], w: B, d: L, mat: "concrete" });
      if (m.rebar?.count) {
        const n = m.rebar.count;
        const zb = z - h + cover + db / 2;
        for (let i = 0; i < n; i++) {
          const ty = -L / 2 + cover + ((L - 2 * cover) * i) / Math.max(1, n - 1);
          const tx = -B / 2 + cover + ((B - 2 * cover) * i) / Math.max(1, n - 1);
          physical.push({
            a: [x1 - B / 2 + cover, y1 + ty, zb],
            b: [x1 + B / 2 - cover, y1 + ty, zb],
            w: db,
            d: db,
            mat: "rebar",
          });
          physical.push({
            a: [x1 + tx, y1 - L / 2 + cover, zb + db],
            b: [x1 + tx, y1 + L / 2 - cover, zb + db],
            w: db,
            d: db,
            mat: "rebar",
          });
        }
      }
      if (m.pier) {
        const c1 = m.c1 * IN;
        const c2 = (m.c2 ?? m.c1) * IN;
        const top = z + m.pier.height * IN;
        physical.push({ a: [x1, y1, z], b: [x1, y1, top], w: c1, d: c2, mat: "concrete" });
        const bars = m.pier.bars;
        if (bars) {
          const pd = barDia(bars.size) * IN;
          const ox = c1 / 2 - 1.5 * IN - pd / 2;
          const oy = c2 / 2 - 1.5 * IN - pd / 2;
          // corners first, then the face midpoints (ties: 1-1/2 in. cover)
          const spots: [number, number][] = [
            [-ox, -oy],
            [ox, -oy],
            [ox, oy],
            [-ox, oy],
            [0, -oy],
            [ox, 0],
            [0, oy],
            [-ox, 0],
          ];
          for (const [px, py] of spots.slice(0, Math.min(bars.count, spots.length)))
            physical.push({
              a: [x1 + px, y1 + py, z - h + cover],
              b: [x1 + px, y1 + py, top - 1.5 * IN],
              w: pd,
              d: pd,
              mat: "rebar",
            });
        }
      }
      an.supports.push({ at: [x1, y1, z - h], kind: "fixed" });
      return { physical, analytical: an };
    }
    // strip footing (and stem wall) along the plan line
    physical.push({ a: [x1, y1, z - h / 2], b: [x2, y2, z - h / 2], w: m.B, d: h, mat: "concrete" });
    if (m.stem) {
      const sh = m.stem.height * IN;
      physical.push({ a: [x1, y1, z + sh / 2], b: [x2, y2, z + sh / 2], w: m.stem.width * IN, d: sh, mat: "concrete" });
    }
    if (m.longitudinal) {
      const ld = barDia(m.longitudinal.size) * IN;
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const nx = -(y2 - y1) / len;
      const ny = (x2 - x1) / len;
      const row = (count: number, zz: number) => {
        for (let i = 0; i < count; i++) {
          const t = count === 1 ? 0 : -m.B / 2 + cover + ((m.B - 2 * cover) * i) / (count - 1);
          physical.push({
            a: [x1 + nx * t, y1 + ny * t, zz],
            b: [x2 + nx * t, y2 + ny * t, zz],
            w: ld,
            d: ld,
            mat: "rebar",
          });
        }
      };
      row(m.longitudinal.bottom, z - h + cover + ld / 2);
      row(m.longitudinal.top, z - cover - ld / 2);
    }
    an.supports.push({ at: [(x1 + x2) / 2, (y1 + y2) / 2, z - h], kind: "line" });
    return { physical, analytical: an };
  }

  if (m.kind === "wall" || m.kind === "shearWall") {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 1e-6) return undefined;
    const u: [number, number] = [(x2 - x1) / len, (y2 - y1) / len];
    const nrm: [number, number] = [-u[1], u[0]];
    const mid: [number, number] = [(x1 + x2) / 2, (y1 + y2) / 2];
    const out = (center[0] - mid[0]) * nrm[0] + (center[1] - mid[1]) * nrm[1] > 0 ? -1 : 1;
    const studSize = m.kind === "wall" ? m.size : m.stud.size;
    const spacing = (m.kind === "wall" ? m.spacing : m.stud.spacing) * IN;
    const H = m.kind === "wall" ? m.plateHeight : m.h;
    const t = (dressed(studSize)?.d ?? 5.5) * IN;
    const nb = m.kind === "wall" ? m.bottomPlates : 1;
    const nt = m.kind === "wall" ? m.topPlates : 2;
    const P = 1.5 * IN;
    const yaw = Math.atan2(u[1], u[0]);
    const at = (s: number, zz: number, off = 0): Vec => [
      x1 + u[0] * s + nrm[0] * off,
      y1 + u[1] * s + nrm[1] * off,
      zz,
    ];
    for (let i = 0; i < nb; i++)
      physical.push({ a: at(0, z + P * (i + 0.5)), b: at(len, z + P * (i + 0.5)), w: t, d: P, mat: "wood" });
    for (let i = 0; i < nt; i++)
      physical.push({ a: at(0, z + H - P * (i + 0.5)), b: at(len, z + H - P * (i + 0.5)), w: t, d: P, mat: "wood" });
    const zs0 = z + nb * P;
    const zs1 = z + H - nt * P;
    // a shear-wall segment in a bearing wall drawn as a member: only its end posts and panels here
    const host =
      m.kind === "shearWall" &&
      ctx.walls.find((w) => {
        if (!w.stud || Math.abs(w.z - z) > 0.1) return false;
        const p1 = onLine([x1, y1], w.a, w.b);
        const p2 = onLine([x2, y2], w.a, w.b);
        return p1.off < 0.5 && p2.off < 0.5 && Math.min(p1.s, p2.s) > -0.5 && Math.max(p1.s, p2.s) < p1.len + 0.5;
      });
    if (host) physical.length = 0;
    const openings = m.kind === "wall" ? m.openings : (opts.openings ?? []);
    const inOpening = (s: number) => openings.some((o) => s > o.x1 + 1e-6 && s < o.x2 - 1e-6);
    const studAt = (s: number, top = zs1, bot = zs0) =>
      physical.push({ a: at(s, bot), b: at(s, top), w: P, d: t, yaw, mat: "wood" });
    const stations = new Set<number>([P / 2, len - P / 2]);
    for (let s = P / 2; s < len - P / 2; s += spacing) stations.add(s);
    for (const o of openings) stations.add(Math.max(P / 2, o.x1 - P / 2)).add(Math.min(len - P / 2, o.x2 + P / 2));
    if (host && m.kind === "shearWall") {
      const plies = m.endPost.plies;
      for (const s0 of [0, len])
        for (let i = 0; i < plies; i++) {
          const s = s0 === 0 ? P * (i + 0.5) : len - P * (i + 0.5);
          studAt(s);
        }
    } else for (const s of [...stations].sort((a, b) => a - b)) if (!inOpening(s)) studAt(s);
    for (const o of openings) {
      // a placed beam in the opening is the header: cripples stop under it
      const beam = ctx.beams.find((bm) => {
        const p1 = onLine(bm.a, [x1, y1], [x2, y2]);
        const p2 = onLine(bm.b, [x1, y1], [x2, y2]);
        // of this story: a header over the same opening in the wall above or below is not this one's
        const inHeight = bm.top > z + 0.5 && bm.top < z + H + 0.5;
        return inHeight && p1.off < 0.5 && p2.off < 0.5 && Math.min(p1.s, p2.s) < o.x2 && Math.max(p1.s, p2.s) > o.x1;
      });
      const hd = beam ? beam.depth : (dressed(o.header ?? "4x8")?.d ?? 7.25) * IN;
      const head = beam ? beam.top - beam.depth : z + nb * P + (o.head ?? 6.833);
      const base = o.type === "window" ? z + nb * P + (o.sill ?? 0) : z;
      (an.openings ??= []).push([at(o.x1, base), at(o.x2, base), at(o.x2, head), at(o.x1, head)]);
      if (!beam) physical.push({ a: at(o.x1, head + hd / 2), b: at(o.x2, head + hd / 2), w: t, d: hd, mat: "wood" });
      for (let s = o.x1 + spacing; s < o.x2; s += spacing) if (head + hd < zs1 - 0.1) studAt(s, zs1, head + hd);
      if (o.type === "window" && (o.sill ?? 0) > 0) {
        const sill = z + nb * P + (o.sill ?? 0);
        physical.push({ a: at(o.x1, sill - P / 2), b: at(o.x2, sill - P / 2), w: t, d: P, mat: "wood" });
        for (let s = o.x1 + spacing; s < o.x2; s += spacing) studAt(s, sill - P, zs0);
      }
    }
    if (m.kind === "shearWall") {
      // hold-downs at the end posts (body on the inside face of the post, anchor rod into the foundation)
      const steel = (a: Vec, b: Vec, w: number, d: number) => physical.push({ a, b, w, d, yaw, mat: "steel" });
      const plies = m.endPost.plies;
      if (m.holdownId || m.rod) {
        const rd = (m.rod?.d ?? m.holdownAnchor?.d ?? 0.625) * IN;
        const emb = (m.holdownAnchor?.hef ?? 12) * IN;
        for (const s of [plies * P + 1.25 * IN, len - plies * P - 1.25 * IN]) {
          if (m.rod) steel(at(s, z - emb), at(s, z + H), rd, rd);
          else {
            steel(at(s, zs0), at(s, zs0 + 12 * IN), 2.5 * IN, 3 * IN);
            steel(at(s, z - emb), at(s, zs0 + 2 * IN), rd, rd);
          }
        }
      }
      // sill anchor bolts: within 12 in. of the ends, then at their spacing (none in a door opening)
      if (m.sill.type !== "framing") {
        const bd = m.sill.d * IN;
        const sp = m.sill.spacing * IN;
        const ends = [9 * IN, len - 9 * IN];
        const n = Math.max(1, Math.ceil((ends[1] - ends[0]) / sp));
        for (let i = 0; i <= n; i++) {
          const s = ends[0] + ((ends[1] - ends[0]) * i) / n;
          if (openings.some((o) => o.type === "door" && s > o.x1 && s < o.x2)) continue;
          steel(at(s, z - m.sill.embed * IN), at(s, z + nb * P + 0.5 * IN), bd, bd);
          steel(at(s, z + nb * P), at(s, z + nb * P + 0.25 * IN), 3 * IN, 3 * IN);
        }
      }
    }
    // sheathing: exterior face (structural panel); a shear wall's second side as listed
    const faces: { side: number; mat: Mat }[] =
      m.kind === "wall"
        ? m.sheathing === "none"
          ? []
          : m.sheathing === "both"
            ? [
                { side: out, mat: "sheathing" },
                { side: -out, mat: "gypsum" },
              ]
            : [{ side: out, mat: "sheathing" }]
        : m.sides.map((s, i) => ({ side: i === 0 ? out : -out, mat: s.key.includes("GWB") ? "gypsum" : "sheathing" }));
    for (const f of faces) {
      const th = (f.mat === "gypsum" ? 0.625 : 0.5) * IN;
      const off = t / 2 + th / 2 + (host ? 0.75 * IN : 0);
      physical.push({
        a: at(0, z + H / 2, f.side * off),
        b: at(len, z + H / 2, f.side * off),
        w: th,
        d: H,
        mat: f.mat,
      });
    }
    an.surfaces.push([at(0, z), at(len, z), at(len, z + H), at(0, z + H)]);
    an.lines.push([at(0, z + H), at(len, z + H)]);
    an.supports.push({ at: at(len / 2, z), kind: "line", dir: [u[0], u[1], 0] });
    const r0 = rx[0];
    if (r0)
      an.reactions.push({
        at: at(len / 2, z),
        value: r0.maxDown,
        unit: r0.perFoot ? "plf" : "lb",
        combo: r0.maxDownCombo,
      });
    return { physical, analytical: an };
  }

  const ana = analysisOf(result);

  if (m.kind === "steelColumn") {
    let sh: SteelShape;
    try {
      sh = steelShape(m.shape);
    } catch {
      return undefined;
    }
    const a: Vec = [x1, y1, z];
    const b: Vec = [x1, y1, z + m.height];
    physical.push(...steelPieces(sh, a, b, true, [0, 1, 0]));
    an.lines.push([a, b]);
    an.supports.push({ at: a, kind: "pin" });
    an.releases.push(b);
    if (rx[0]) an.reactions.push({ at: a, value: rx[0].maxDown, unit: "lb", combo: rx[0].maxDownCombo });
    return { physical, analytical: an };
  }

  if (m.kind === "steelBeam") {
    let sh: SteelShape;
    try {
      sh = steelShape(m.shape);
    } catch {
      return undefined;
    }
    const len = Math.hypot(x2 - x1, y2 - y1);
    const u: Vec = len > 0 ? [(x2 - x1) / len, (y2 - y1) / len, 0] : [1, 0, 0];
    const zc = z - (sh.d * IN) / 2;
    const r = result as {
      totalLength?: number;
      supports?: number[];
    };
    const total = r?.totalLength ?? len;
    const c: Vec = [(x1 + x2) / 2, (y1 + y2) / 2, zc];
    // the design span starts at s0 along the plan line when given, else it is centred on the line
    const a = pl.s0 !== undefined ? add([x1, y1, zc], mul(u, pl.s0)) : add(c, mul(u, -total / 2));
    const e = add(a, mul(u, total));
    physical.push(...steelPieces(sh, a, e, false, [-u[1], u[0], 0]));
    an.lines.push([a, e]);
    const sup = r?.supports ?? [0, total];
    sup.forEach((sx, i) => an.supports.push({ at: add(a, mul(u, sx)), kind: i === 0 ? "pin" : "roller", dir: u }));
    if (ana) an.element = elementResult(ana.analysis, ana.diagrams, a, e, false);
    rx.forEach((rr) =>
      an.reactions.push({ at: add(a, mul(u, rr.x)), value: rr.maxDown, unit: "lb", combo: rr.maxDownCombo }),
    );
    an.releases.push(a, e);
    return { physical, analytical: an };
  }

  if (m.kind === "masonryWall" || m.kind === "retainingWall") {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 1e-6) return undefined;
    const u: [number, number] = [(x2 - x1) / len, (y2 - y1) / len];
    const nrm: [number, number] = [-u[1], u[0]];
    const at = (s: number, zz: number, off = 0): Vec => [
      x1 + u[0] * s + nrm[0] * off,
      y1 + u[1] * s + nrm[1] * off,
      zz,
    ];
    const yaw = Math.atan2(u[1], u[0]);
    const vert = m.kind === "masonryWall" ? m.vertical : m.stem.vertical;
    const t = (m.kind === "masonryWall" ? m.t : m.stem.t) * IN;
    const H = m.kind === "masonryWall" ? m.h + (m.parapet ?? 0) : m.stem.height;
    const mat: Mat = (m.kind === "masonryWall" ? m.material : m.stem.material) === "cmu" ? "masonry" : "concrete";
    const voids = voidsIn(ctx, [x1, y1], u, len, z, H);
    for (const [s0, s1, z0, z1] of wallParts(len, H, voids))
      physical.push({ a: at(s0, z + (z0 + z1) / 2), b: at(s1, z + (z0 + z1) / 2), w: t, d: z1 - z0, mat });
    for (const v of voids)
      (an.openings ??= []).push([at(v.s0, z + v.z0), at(v.s1, z + v.z0), at(v.s1, z + v.z1), at(v.s0, z + v.z1)]);
    // vertical bars (a retaining wall's toward the soil face when offset)
    const vd = barDia(vert.size) * IN;
    const faces =
      vert.layout === "each-face"
        ? [t / 2 - 2 * IN, -(t / 2 - 2 * IN)]
        : vert.layout === "offset"
          ? [m.kind === "retainingWall" ? t / 2 - 2 * IN : 0]
          : [0];
    const zb = m.kind === "retainingWall" ? z - m.footing.h * IN + m.footing.coverBottom * IN : z;
    for (let s = (vert.spacing * IN) / 2; s < len && physical.length < MAX_PARTS; s += vert.spacing * IN)
      for (const f of faces)
        for (const [s0, s1, z0, z1] of voids.length ? wallParts(len, H, voids) : [[0, len, 0, H]])
          if (s >= s0 && s < s1)
            physical.push({
              a: at(s, z0 ? z + z0 + 2 * IN : zb, f),
              b: at(s, z + z1 - 2 * IN, f),
              w: vd,
              d: vd,
              yaw,
              mat: "rebar",
            });
    an.surfaces.push([at(0, z), at(len, z), at(len, z + H), at(0, z + H)]);
    an.lines.push([at(len / 2, z), at(len / 2, z + H)]);
    if (m.kind === "retainingWall") {
      // footing: heel under the soil (left of the line), toe in front
      const f = m.footing;
      const h = f.h * IN;
      const mid = (f.heel - f.toe) / 2;
      physical.push({
        a: at(0, z - h / 2, mid),
        b: at(len, z - h / 2, mid),
        w: f.toe + t + f.heel,
        d: h,
        mat: "concrete",
      });
      const bd = barDia(f.bottom.size) * IN;
      for (let s = (f.bottom.spacing * IN) / 2; s < len && physical.length < MAX_PARTS; s += f.bottom.spacing * IN)
        physical.push({
          a: at(s, z - h + f.coverBottom * IN + bd / 2, -f.toe - t / 2 + 3 * IN),
          b: at(s, z - h + f.coverBottom * IN + bd / 2, f.heel + t / 2 - 3 * IN),
          w: bd,
          d: bd,
          mat: "rebar",
        });
      const ld = barDia(f.longitudinal.size) * IN;
      const n = f.longitudinal.count;
      for (let i = 0; i < n; i++) {
        const off = -f.toe - t / 2 + 3 * IN + ((f.toe + t + f.heel - 6 * IN) * i) / Math.max(1, n - 1);
        physical.push({
          a: at(0, z - h + f.coverBottom * IN + bd + ld / 2, off),
          b: at(len, z - h + f.coverBottom * IN + bd + ld / 2, off),
          w: ld,
          d: ld,
          mat: "rebar",
        });
      }
      an.supports.push({ at: at(len / 2, z - h, mid), kind: "fixed" });
    } else an.supports.push({ at: at(len / 2, z), kind: "line", dir: [u[0], u[1], 0] });
    return { physical, analytical: an };
  }

  if (m.kind === "beam") {
    const s = woodSection(m.material);
    const b = s.b * IN;
    const d = s.d * IN;
    const zc = z - d / 2;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const up = beamRise(m, len);
    physical.push({
      a: [x1, y1, zc],
      b: [x2, y2, zc + up],
      w: b,
      d,
      mat: m.material.kind === "sawn" ? "wood" : "engineered",
    });
    const total = ana?.analysis.totalLength ?? len;
    const c: Vec = [(x1 + x2) / 2, (y1 + y2) / 2, zc + up / 2];
    // per horizontal ft: the design span of a sloped beam is its horizontal projection
    const u: Vec = len > 0 ? [(x2 - x1) / len, (y2 - y1) / len, up / len] : [1, 0, 0];
    // the design span starts at s0 along the plan line when given, else it is centred on the line
    const a = pl.s0 !== undefined ? add([x1, y1, zc], mul(u, pl.s0)) : add(c, mul(u, -total / 2));
    const e = add(a, mul(u, total));
    an.lines.push([a, e]);
    if (ana) {
      an.element = elementResult(ana.analysis, ana.diagrams, a, e, false);
      ana.analysis.supports.forEach((sx, i) =>
        an.supports.push({ at: add(a, mul(u, sx)), kind: i === 0 ? "pin" : "roller", dir: u }),
      );
      rx.forEach((r) =>
        an.reactions.push({ at: add(a, mul(u, r.x)), value: r.maxDown, unit: "lb", combo: r.maxDownCombo }),
      );
    }
    an.releases.push(a, e);
    return { physical, analytical: an };
  }

  if (!AREAS.has(m.kind)) return undefined;

  // framing area: one member at each spacing across the rectangle, spanning along dir
  const box = areaBox(pl, [x1, y1], [x2, y2]);
  const spacingIn = "spacing" in m && m.spacing > 0 ? m.spacing : 24;
  const [s0, s1] = box.s;
  const [c0, c1] = box.c;
  const P3 = (s: number, c: number, zz: number): Vec => [...box.at(s, c), zz];
  const n = Math.min(400, Math.floor((c1 - c0) / (spacingIn * IN) + 1e-6) + 1);
  const cs = Array.from({ length: n }, (_, i) => Math.min(c0 + i * spacingIn * IN, c1));
  const rep = cs[Math.floor((n - 1) / 2)];
  const rise = pl.rise ?? 0;
  /** eave overhang drawn past the plate, ft (the analytical line stays plate to ridge) */
  const eave = rise > 0 && (m.kind === "rafter" || m.kind === "woodTruss") ? m.overhang : 0;
  const mid = (s0 + s1) / 2;
  const span = s1 - s0;

  if (isTruss(m)) {
    const ch = 3.5 * IN;
    const w = 1.5 * IN;
    const top = (s: number) => z + rise * (1 - Math.abs(s - mid) / (span / 2));
    for (const c of cs) {
      if (physical.length > MAX_PARTS) break;
      const pt = (s: number, zz: number) => P3(s, c, zz);
      const heelL = pt(s0, z + ch / 2);
      const heelR = pt(s1, z + ch / 2);
      const peak = pt(mid, z + rise + ch / 2);
      const q1 = pt(s0 + span / 4, top(s0 + span / 4) + ch / 2);
      const q3 = pt(s0 + (3 * span) / 4, top(s0 + (3 * span) / 4) + ch / 2);
      const b1 = pt(s0 + span / 3, z + ch / 2);
      const b2 = pt(s0 + (2 * span) / 3, z + ch / 2);
      // Fink (W) web pattern: quarter-point top-chord panels, third-point bottom-chord panels
      const members: [Vec, Vec][] = [
        [heelL, peak],
        [peak, heelR],
        [heelL, heelR],
        [q1, b1],
        [b1, peak],
        [peak, b2],
        [b2, q3],
      ];
      // the top chords run on over the eaves
      const tail = (heel: Vec) => (eave ? lerp(heel, peak, -eave / (span / 2)) : heel);
      const drawn: [Vec, Vec][] = [[tail(heelL), peak], [peak, tail(heelR)], ...members.slice(2)];
      drawn.forEach(([a, b], i) => physical.push({ a, b, w, d: i < 3 ? ch : 2.5 * IN, mat: "wood" }));
      if (c === rep || n <= 3) an.lines.push(...members);
      else an.lines.push([heelL, peak], [peak, heelR], [heelL, heelR]);
    }
    // roof sheathing on the two slopes
    const cm = (c0 + c1) / 2;
    const th = 0.625 * IN;
    const over = (ch / 2) * (1 + steepness(span / 2, rise)) + th;
    if (rise > 0)
      for (const [sa, sb] of [
        [s0 - eave, mid],
        [mid, s1 + eave],
      ])
        physical.push({
          a: P3(sa, cm, top(sa) + over),
          b: P3(sb, cm, top(sb) + over),
          w: c1 - c0,
          d: th,
          mat: "sheathing",
        });
    const bearings = (result as { input?: { bearings?: { x: number }[] } })?.input?.bearings;
    const rs = rx.length ? rx : [];
    an.supports.push({ at: P3(s0, rep, z), kind: "pin" }, { at: P3(s1, rep, z), kind: "roller" });
    rs.forEach((r, i) => {
      const s = bearings?.[i] ? s0 + Math.min(span, bearings[i].x) : i === 0 ? s0 : s1;
      an.reactions.push({ at: P3(s, rep, z), value: r.maxDown, unit: "lb", combo: r.maxDownCombo });
    });
    return { physical, analytical: an };
  }

  if (m.slopes) {
    // a hip roof, or one joined to another: the rafters of each piece of its slopes, hips and ridge of a ridge
    // board roof (beams are members of their own), sheathing, side walls of a dormer
    const sec = dressed((m as { size: string }).size) ?? { b: 1.5, d: 7.25 };
    const [b, d] = [sec.b * IN, sec.d * IN];
    const down = (v: Vec, by = d / 2): Vec => [v[0], v[1], v[2] - by];
    const piece = (a: Vec, e: Vec, dd = d, from = a) => {
      if (physical.length < MAX_PARTS) physical.push({ a: down(from), b: down(e), w: b, d: dd, mat: "wood" });
      an.lines.push([down(a), down(e)]);
    };
    /** a point at the plate carried out over the eave along a piece rising from it, `run` ft across the slope */
    const past = (lo: Vec, hi: Vec, run: number): Vec => (run > 0.01 ? lerp(lo, hi, -oh / run) : lo);
    const oh = m.kind === "rafter" ? m.overhang : 0;
    const flat = (p: Vec, q: Vec) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const eaves = m.slopes.cells.filter((c) => oh && c.lower === "eave" && c.seat === undefined);
    const panels: Panel[] = [];
    const panel = (pts: Vec[]) => {
      const q = pts.filter((v, i) => Math.hypot(...v.map((x, k) => x - pts.at(i - 1)![k])) > 0.01);
      if (q.length > 2) panels.push({ pts: q, mat: "sheathing" });
    };
    const th = 0.625 * IN;
    const boards = m.kind === "rafter" && m.ridge === "board";
    const drawn = new Set<string>();
    for (const [a, e] of rafterLines(m.slopes.cells, spacingIn / 12)) {
      const atEave = eaves.some(({ lo: [p, q] }) => Math.abs(flat(p, a) + flat(a, q) - flat(p, q)) < 0.02);
      piece(a, e, d, atEave ? past(a, e, flat(a, e)) : a);
    }
    for (const c of m.slopes.cells) {
      const { lo, hi, lower, upper, len } = c;
      const i = len[0] > len[1] ? 0 : 1;
      // shortcut: the sheathing of two eaves overlaps by a triangle at an inside corner; clip it at the valley if areas must be exact
      const foot = eaves.includes(c)
        ? ([0, 1] as const).map((k) => {
            // a hip comes down to this corner: the edge runs out along it
            if (len[k] < 0.05) return past(lo[k], hi[1 - k], len[1 - k]);
            return past(lo[k], hi[k], len[k]);
          })
        : lo;
      if (boards)
        for (const [edge, q] of [
          [lower, lo],
          [upper, hi],
        ] as const) {
          const id = [...q]
            .map((e) => e.map((x) => Math.round(x * 100)).join())
            .sort()
            .join();
          if (!["hip", "ridge", "valley"].includes(edge) || drawn.has(id)) continue;
          drawn.add(id);
          const k = edge === "hip" && eaves.includes(c) ? len.findIndex((v) => v < 0.05) : -1;
          if (k < 0) piece(...q, d + 2 * IN);
          else piece(q[k], q[1 - k], d + 2 * IN, foot[k]);
        }
      const over = th + (d / 2) * (steepness(len[i], hi[i][2] - lo[i][2]) - 1);
      panel([foot[0], foot[1], hi[1], hi[0]].map((q) => down(q, -over)));
      if (lower === "eave") an.supports.push({ at: down(lerp(lo[0], lo[1], 0.5), d), kind: "pin" });
    }
    m.slopes.walls.forEach(panel);
    return { physical, panels, analytical: an };
  }

  // joists, I-joists, rafters, ceiling joists
  const ij = m.kind === "ijoist";
  const sec = ij
    ? { b: TJI_FLANGE[m.series] ?? 2.0625, d: ijoistDepth(m.depth) }
    : (dressed((m as { size: string }).size) ?? { b: 1.5, d: 9.25 });
  const b = sec.b * IN;
  const d = sec.d * IN;
  const zc = z - d / 2;
  const shed = m.kind === "rafter" && rise > 0 && pl.roof === "shed";
  const lowIsS0 = Math.abs(box.of([x1, y1])[0] - s0) < 0.01;
  const slopeZ = (s: number) =>
    shed
      ? zc + (rise * (lowIsS0 ? s - s0 : s1 - s)) / span
      : rise > 0
        ? zc + rise * (1 - Math.abs(s - mid) / (span / 2))
        : zc;
  const slopes: [number, number][] =
    rise > 0 && !shed
      ? [
          [s0, mid],
          [mid, s1],
        ]
      : [[s0, s1]];
  /** a slope with its eave overhang: at the plates, never at the ridge or the high side of a shed */
  const out = (sa: number, sb: number) => {
    const at = (s: number, by: number) => ((shed ? (s === s0) === lowIsS0 : s !== mid) ? s + by : s);
    return [at(sa, -eave), at(sb, eave)];
  };
  for (const c of cs) {
    if (physical.length > MAX_PARTS) break;
    for (const [sa, sb] of slopes) {
      const a = P3(sa, c, slopeZ(sa));
      const e = P3(sb, c, slopeZ(sb));
      const [ta, tb] = out(sa, sb);
      if (ij) {
        const fl = 1.375 * IN;
        const off: Vec = [0, 0, d / 2 - fl / 2];
        physical.push({ a: add(a, off), b: add(e, off), w: b, d: fl, mat: "engineered" });
        physical.push({ a: add(a, mul(off, -1)), b: add(e, mul(off, -1)), w: b, d: fl, mat: "engineered" });
        physical.push({ a, b: e, w: 0.375 * IN, d: d - 2 * fl, mat: "sheathing" });
      } else physical.push({ a: P3(ta, c, slopeZ(ta)), b: P3(tb, c, slopeZ(tb)), w: b, d, mat: "wood" });
      an.lines.push([a, e]);
    }
  }
  const floor = m.kind === "joist" || m.kind === "ijoist";
  if (floor && rise === 0) {
    // rim boards at both ends and the subfloor
    const cm = (c0 + c1) / 2;
    for (const s of [s0 + 0.75 * IN, s1 - 0.75 * IN])
      physical.push({ a: P3(s, c0, zc), b: P3(s, c1, zc), w: 1.5 * IN, d, mat: ij ? "engineered" : "wood" });
    const th = 0.75 * IN;
    physical.push({ a: P3(s0, cm, z + th / 2), b: P3(s1, cm, z + th / 2), w: c1 - c0, d: th, mat: "sheathing" });
  }
  if (rise > 0) {
    const cm = (c0 + c1) / 2;
    const th = 0.625 * IN;
    if (m.kind === "rafter" && m.ridge === "board" && !shed)
      physical.push({
        a: P3(mid, c0, slopeZ(mid)),
        b: P3(mid, c1, slopeZ(mid)),
        w: 1.5 * IN,
        d: d + 2 * IN,
        mat: "wood",
      });
    const over = (d / 2) * steepness(slopes[0][1] - slopes[0][0], rise) + th;
    for (const [sa, sb] of slopes.map((q) => out(...q)))
      physical.push({
        a: P3(sa, cm, slopeZ(sa) + over),
        b: P3(sb, cm, slopeZ(sb) + over),
        w: c1 - c0,
        d: th,
        mat: "sheathing",
      });
  }
  if (ana && rise === 0) {
    const total = ana.analysis.totalLength;
    const a = P3(mid - total / 2, rep, zc);
    const e = P3(mid + total / 2, rep, zc);
    const u: Vec = [...box.u, 0];
    an.element = elementResult(ana.analysis, ana.diagrams, a, e, true);
    ana.analysis.supports.forEach((sx, i) =>
      an.supports.push({ at: add(a, mul(u, sx)), kind: i === 0 ? "pin" : "roller", dir: u }),
    );
    rx.forEach((r) =>
      an.reactions.push({ at: add(a, mul(u, r.x)), value: r.maxDown, unit: "lb", combo: r.maxDownCombo }),
    );
    an.releases.push(a, e);
  }
  return { physical, analytical: an };
}

/** analytical nodes: element ends and supports merged within NODE_TOL, numbered by elevation, then Y, then X */
export function mergeNodes(points: Vec[]): ModelNode[] {
  const reps: Vec[] = [];
  // grid of NODE_TOL cells: a point only compares with the representatives in its 27 neighbour cells
  const grid = new Map<string, Vec[]>();
  const cell = (v: number) => Math.floor(v / NODE_TOL);
  for (const p of points) {
    const [i, j, k] = [cell(p[0]), cell(p[1]), cell(p[2])];
    let near = false;
    for (let a = -1; a <= 1 && !near; a++)
      for (let b = -1; b <= 1 && !near; b++)
        for (let c = -1; c <= 1 && !near; c++)
          near = (grid.get(`${i + a},${j + b},${k + c}`) ?? []).some(
            (q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < NODE_TOL,
          );
    if (near) continue;
    reps.push(p);
    const key = `${i},${j},${k}`;
    grid.set(key, [...(grid.get(key) ?? []), p]);
  }
  reps.sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]);
  return reps.map((at, i) => ({ n: i + 1, at }));
}

/** a member at one location; a hip roof or one joined to another with the pieces of its slopes */
export type Placed = MemberSpec & { slopes?: RoofShape };

/** every placed member, then each further location of a typical member as a copy carrying the same id */
export function placedMembers(p: Project): Placed[] {
  const shapes = roofShapes(p);
  return p.members
    .filter((m) => m.plan)
    .flatMap((m) =>
      [
        m,
        ...(m.plan!.also ?? []).map((c) => ({
          ...m,
          plan: { ...m.plan!, x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, z: c.z ?? m.plan!.z, also: undefined },
        })),
      ].map((x, k): Placed => {
        const slopes = shapes.get(`${m.id}#${k}`);
        return slopes ? { ...x, slopes } : x;
      }),
    );
}

export function buildModel3D(p: Project, design?: ProjectDesign): Model3D | undefined {
  const check = (id: string) => {
    const o = design?.outcomes.get(id);
    return {
      state: (o?.error ? "ERR" : o?.result?.pass ? "PASS" : o?.result ? "FAIL" : undefined) as CheckState | undefined,
      ratio: o?.result?.governing.ratio,
      callout: o?.result?.callout,
    };
  };

  const placed = placedMembers(p);
  const xs = placed.flatMap((m) => [m.plan!.x1, m.plan!.x2 ?? m.plan!.x1]);
  const ys = placed.flatMap((m) => [m.plan!.y1, m.plan!.y2 ?? m.plan!.y1]);
  const center: [number, number] = xs.length
    ? [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
    : [0, 0];

  const ctx: PlanContext = { beams: [], walls: [], voids: [] };
  for (const m of placed) {
    const pl = m.plan!;
    const a: [number, number] = [pl.x1, pl.y1];
    const b: [number, number] = [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1];
    if (m.kind === "beam") ctx.beams.push({ a, b, top: pl.z, depth: woodSection(m.material).d * IN });
    if (m.kind === "steelBeam") {
      try {
        ctx.beams.push({ a, b, top: pl.z, depth: steelShape(m.shape).d * IN });
      } catch {
        /* unknown shape: not drawn */
      }
    }
    if (m.kind === "wall")
      ctx.walls.push({ a, b, z: pl.z, top: pl.z + m.plateHeight, t: (dressed(m.size)?.d ?? 5.5) * IN, stud: true });
    if (m.kind === "masonryWall") ctx.walls.push({ a, b, z: pl.z, top: pl.z + m.h, t: m.t * IN });
    const v = voidOf(m);
    if (v) ctx.voids!.push(v);
  }
  const members: ModelMember[] = [];
  const seen = new Map<string, number>();
  for (const m of placed) {
    const k = seen.get(m.id) ?? 0;
    seen.set(m.id, k + 1);
    const built = buildMember(m, design?.outcomes.get(m.id)?.result, center, ctx);
    if (!built || !built.physical.length) continue;
    const pts = [...built.physical.flatMap((s) => [s.a, s.b]), ...(built.panels ?? []).flatMap((q) => q.pts)];
    const at: Vec = [
      pts.reduce((s, v) => s + v[0], 0) / pts.length,
      pts.reduce((s, v) => s + v[1], 0) / pts.length,
      pts.reduce((s, v) => Math.max(s, v[2]), -Infinity),
    ];
    members.push({
      id: m.id,
      k,
      label: m.mark,
      kind: m.kind,
      levelId: m.levelId,
      ...built,
      panels: built.panels ?? [],
      tag: sizeTag(m),
      at,
      ...check(m.id),
    });
  }

  const lat = p.lateral;
  const lines: ModelWall[] = [];
  const shearWalls: ModelWall[] = [];
  const unplaced: string[] = [];
  const levels: Model3D["levels"] = [];
  let roof: Model3D["roof"];
  if (lat?.stories.length) {
    const base = new Map<string, { z: number; h: number }>();
    let z = 0;
    for (const s of lat.stories) {
      base.set(s.id, { z, h: s.height });
      levels.push({ name: s.name, z });
      z += s.height;
    }
    levels.push({ name: "Roof plate", z });
    const span = lat.ridge === "X" ? lat.Ly : lat.Lx;
    roof = { ridge: lat.ridge, eave: z, rise: lat.roofRise > 0 ? lat.roofRise : (span / 2) * (lat.pitch / 12) };

    const { x: ox, y: oy } = lat.origin ?? { x: 0, y: 0 };
    for (const l of lat.lines) {
      const st = base.get(l.storyId);
      if (!st) continue;
      const [pos, start] = [l.pos ?? 0, l.start ?? 0];
      lines.push({
        id: l.id,
        label: l.name,
        dir: l.dir,
        x0: ox + (l.dir === "X" ? start : pos),
        y0: oy + (l.dir === "X" ? pos : start),
        z0: st.z,
        length: l.length ?? (l.dir === "X" ? lat.Lx : lat.Ly),
        height: st.h,
        openings: (l.openings ?? []).map((o) => ({ x: o.x, w: o.w, sill: o.sill, h: o.h, type: o.type })),
      });
    }
    const byId = new Map(lines.map((w) => [w.id, w]));
    for (const m of p.members) {
      if (m.kind !== "shearWall" || m.plan) continue; // placed members are drawn from their own plan location
      const line = byId.get(m.lineId);
      if (!line) {
        unplaced.push(m.mark);
        continue;
      }
      const start = (m.x ?? 0) - (lat.lines.find((l) => l.id === line.id)!.start ?? 0);
      const c = check(m.id);
      shearWalls.push({
        id: m.id,
        label: m.mark,
        dir: line.dir,
        x0: line.dir === "X" ? line.x0 + start : line.x0,
        y0: line.dir === "X" ? line.y0 : line.y0 + start,
        z0: line.z0,
        length: m.b,
        height: Math.min(m.h, line.height),
        openings: line.openings
          .filter((op) => op.x < start + m.b && op.x + op.w > start)
          .map((op) => ({ ...op, x: op.x - start })),
        memberId: m.id,
        state: c.state,
        ratio: c.ratio,
      });
    }
  }
  if (!members.length && !levels.length && !p.grids?.length && !p.underlays?.length) return undefined;
  // a lateral model taken from the drawn members adds nothing to them
  const framing =
    lat?.stories.length && roof && !lat.fromModel ? frameLateral(p, design, lines, shearWalls, roof, placed, ctx) : [];

  const nodes = mergeNodes(
    members.flatMap((m) => [...m.analytical.lines.flat(), ...m.analytical.supports.map((s) => s.at)]),
  );

  const pts: Vec[] = members.flatMap((m) => m.physical.flatMap((s) => [s.a, s.b]));
  // the lateral model's extents only where it is drawn
  if (lat?.stories.length && roof && (framing.length || !members.length))
    pts.push(
      [lat.origin?.x ?? 0, lat.origin?.y ?? 0, 0],
      [(lat.origin?.x ?? 0) + lat.Lx, (lat.origin?.y ?? 0) + lat.Ly, roof.eave + roof.rise],
    );
  // grids only (a model being set up): the grid extents, one story high
  if (!pts.length) for (const g of p.grids ?? []) pts.push([g.x1, g.y1, 0], [g.x2, g.y2, MIN_HEIGHT]);
  // a plan to trace and no grid yet: a story over its corner (the size of the sheet is in its file)
  if (!pts.length) for (const u of p.underlays ?? []) pts.push([u.x, u.y, 0], [u.x + 40, u.y + 30, MIN_HEIGHT]);
  const min: Vec = [0, 1, 2].map((i) => pts.reduce((s, v) => Math.min(s, v[i]), Infinity)) as Vec;
  const max: Vec = [0, 1, 2].map((i) => pts.reduce((s, v) => Math.max(s, v[i]), -Infinity)) as Vec;
  const memberLevels = p.structures.flatMap((st) =>
    [...st.levels]
      .sort((a, b) => a.number - b.number)
      .map((l) => ({ id: l.id, name: p.structures.length > 1 ? `${st.name}: ${l.name}` : l.name })),
  );
  return {
    grids: p.grids?.length
      ? p.grids.map((g) => ({ name: g.name, a: [g.x1, g.y1] as [number, number], b: [g.x2, g.y2] as [number, number] }))
      : gridLines(placed, min, max),
    datums: memberLevels.flatMap((l) => {
      const set = p.structures.flatMap((st) => st.levels).find((x) => x.id === l.id)?.elevation;
      if (set !== undefined) return [{ id: l.id, name: l.name, z: set }];
      const on = placed.filter((m) => m.levelId === l.id);
      const base = on.filter((m) => STANDING.has(m.kind)).map((m) => m.plan!.z);
      // no walls or posts: the underside of the level's framing (top of plate), by its typical piece depth
      const bottoms = members
        .filter((b) => b.levelId === l.id && AREAS.has(b.kind))
        .map((b) => {
          const pcs = b.physical.filter((st) => st.mat !== "sheathing");
          const count = new Map<number, number>();
          for (const st of pcs) count.set(st.d, (count.get(st.d) ?? 0) + 1);
          const d = [...count].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
          // rafters and trusses at the plate, not at the end of their eave overhang
          const ends = ROOF.has(b.kind) ? b.analytical.lines.flat() : pcs.flatMap((st) => [st.a, st.b]);
          return ends.reduce((lo, v) => Math.min(lo, v[2]), Infinity) - d / 2;
        })
        .filter(Number.isFinite);
      const zs = base.length ? base : bottoms.length ? [Math.round(Math.min(...bottoms) * 1000) / 1000] : [];
      // the most common base (walls outnumber the odd deck post), lowest on a tie
      const tally = new Map<number, number>();
      for (const v of zs) tally.set(v, (tally.get(v) ?? 0) + 1);
      const z = [...tally].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
      return z !== undefined ? [{ id: l.id, name: l.name, z }] : [];
    }),
    Lx: lat?.Lx ?? max[0] - min[0],
    Ly: lat?.Ly ?? max[1] - min[1],
    levels,
    lines,
    shearWalls,
    roof,
    members,
    nodes,
    memberLevels,
    bounds: { min, max },
    unplaced,
    framing,
  };
}

/** framing for the physical view from the lateral model (see Model3D.framing) */
function frameLateral(
  p: Project,
  design: ProjectDesign | undefined,
  lines: ModelWall[],
  shearWalls: ModelWall[],
  roof: NonNullable<Model3D["roof"]>,
  placed: MemberSpec[],
  ctx: PlanContext,
): ModelMember[] {
  const lat = p.lateral!;
  const { x: ox, y: oy } = lat.origin ?? { x: 0, y: 0 };
  const center: [number, number] = [ox + lat.Lx / 2, oy + lat.Ly / 2];
  const out: ModelMember[] = [];
  const add = (m: MemberSpec, label: string, opts?: Parameters<typeof buildMember>[4]) => {
    const o = design?.outcomes.get(m.id);
    const built = buildMember(m, o?.result, center, ctx, opts);
    if (!built?.physical.length && !built?.panels?.length) return;
    const pts = [...built.physical.flatMap((q) => [q.a, q.b]), ...(built.panels ?? []).flatMap((q) => q.pts)];
    out.push({
      id: m.id,
      k: 0,
      label,
      kind: m.kind,
      levelId: m.levelId,
      ...built,
      panels: built.panels ?? [],
      tag: sizeTag(m),
      at: [
        pts.reduce((q, v) => q + v[0], 0) / pts.length,
        pts.reduce((q, v) => q + v[1], 0) / pts.length,
        pts.reduce((q, v) => Math.max(q, v[2]), -Infinity),
      ],
      state: o?.error ? "ERR" : o?.result?.pass ? "PASS" : o?.result ? "FAIL" : undefined,
      ratio: o?.result?.governing.ratio,
      callout: o?.result?.callout,
    });
  };
  const end = (w: ModelWall, s: number): [number, number] => (w.dir === "X" ? [w.x0 + s, w.y0] : [w.x0, w.y0 + s]);
  const opening = (o: ModelOpening, from: number, label: string): WallSpec["openings"][number] => ({
    label,
    x1: Math.max(0, o.x - from),
    x2: o.x + o.w - from,
    kings: 1,
    type: o.type,
    head: o.sill + o.h,
    sill: o.sill,
  });

  // shear walls on their lines: framed, with the line's openings within them
  for (const w of shearWalls) {
    const m = p.members.find((x) => x.id === w.memberId);
    if (m?.kind !== "shearWall") continue;
    const [x1, y1] = end(w, 0);
    const [x2, y2] = end(w, w.length);
    add({ ...m, plan: { x1, y1, x2, y2, z: w.z0 } }, `${m.mark}${w.ratio !== undefined ? `  ${fmtR(w.ratio)}` : ""}`, {
      openings: w.openings.map((o) => opening(o, 0, m.mark)),
    });
  }

  // the rest of each line: stud walls (stud of the shear walls on the line, else 2x4 @ 16 in.)
  const along = (w: ModelWall, a: [number, number], b: [number, number]) => {
    const ax = w.dir === "X" ? 0 : 1;
    const off = Math.max(
      Math.abs(a[1 - ax] - (w.dir === "X" ? w.y0 : w.x0)),
      Math.abs(b[1 - ax] - (w.dir === "X" ? w.y0 : w.x0)),
    );
    const base = w.dir === "X" ? w.x0 : w.y0;
    return off < 0.75
      ? ([Math.min(a[ax], b[ax]) - base, Math.max(a[ax], b[ax]) - base] as [number, number])
      : undefined;
  };
  for (const w of lines) {
    const covered: [number, number][] = [];
    for (const sw of shearWalls)
      if (sw.dir === w.dir && Math.abs(sw.z0 - w.z0) < 0.1) {
        const c = along(w, end(sw, 0), end(sw, sw.length));
        if (c) covered.push(c);
      }
    for (const m of placed)
      if (
        (m.kind === "wall" || m.kind === "shearWall" || m.kind === "masonryWall") &&
        Math.abs(m.plan!.z - w.z0) < 0.5
      ) {
        const c = along(w, [m.plan!.x1, m.plan!.y1], [m.plan!.x2 ?? m.plan!.x1, m.plan!.y2 ?? m.plan!.y1]);
        if (c) covered.push(c);
      }
    covered.sort((a, b) => a[0] - b[0]);
    const free: [number, number][] = [];
    let x = 0;
    for (const [a, b] of covered) {
      if (a - x > 1) free.push([x, a]);
      x = Math.max(x, b);
    }
    if (w.length - x > 1) free.push([x, w.length]);
    const sw = p.members.find(
      (m) => m.kind === "shearWall" && shearWalls.some((q) => q.memberId === m.id && q.dir === w.dir && q.z0 === w.z0),
    );
    const stud = sw?.kind === "shearWall" ? sw.stud : { size: "2x4", spacing: 16 };
    free.forEach(([a, b], i) => {
      const [x1, y1] = end(w, a);
      const [x2, y2] = end(w, b);
      const spec = {
        kind: "wall",
        id: `frame-${w.id}-${i}`,
        mark: w.label,
        levelId: "",
        size: stud.size,
        spacing: stud.spacing,
        plateHeight: w.height,
        topPlates: 2,
        bottomPlates: 1,
        sheathing: "both",
        openings: w.openings
          .filter((o) => o.x < b && o.x + o.w > a)
          .map((o) => {
            const q = opening(o, a, w.label);
            return { ...q, x1: Math.max(0, q.x1), x2: Math.min(b - a, q.x2) };
          }),
        plan: { x1, y1, x2, y2, z: w.z0 },
      } as unknown as MemberSpec;
      add(spec, "");
    });
  }

  // roof framing over the plan from the rafter / truss member, and the ceiling joists, when none is placed
  const top = Math.max(...lines.map((w) => w.z0 + w.height), roof.eave);
  const area = { x1: ox, y1: oy, x2: ox + lat.Lx, y2: oy + lat.Ly, dir: (roof.ridge === "X" ? "Y" : "X") as "X" | "Y" };
  const depth = (size: string) => (dressed(size)?.d ?? 7.25) * IN;
  if (!placed.some((m) => ROOF.has(m.kind))) {
    const rf = p.members.find((m) => ROOF.has(m.kind) && m.status !== "existing");
    if (rf?.kind === "rafter") add({ ...rf, plan: { ...area, z: top + depth(rf.size), rise: roof.rise } }, rf.mark);
    else if (rf) add({ ...rf, plan: { ...area, z: top, rise: roof.rise } }, rf.mark);
  }
  // ridge beam along the ridge, top flush with the rafters
  const rb = p.members.find((m) => m.kind === "beam" && m.role === "ridge" && !m.plan);
  const rr = p.members.find((m) => m.kind === "rafter");
  if (rb?.kind === "beam" && rr?.kind === "rafter" && !placed.some((m) => m.kind === "beam" && m.role === "ridge")) {
    const zt = top + depth(rr.size) + roof.rise;
    const along: [number, number, number, number] =
      roof.ridge === "X" ? [ox, center[1], ox + lat.Lx, center[1]] : [center[0], oy, center[0], oy + lat.Ly];
    add({ ...rb, plan: { x1: along[0], y1: along[1], x2: along[2], y2: along[3], z: zt } }, rb.mark);
  }
  if (!placed.some((m) => m.kind === "ceilingJoist")) {
    const cj = p.members.find((m) => m.kind === "ceilingJoist" && m.status !== "existing");
    if (cj?.kind === "ceilingJoist")
      add({ ...cj, plan: { ...area, x1: ox + 0.125, z: top + depth(cj.size) } }, cj.mark);
  }

  // strip footing under the perimeter lines of the lowest story, when no footing is placed
  if (!placed.some((m) => m.kind === "footing")) {
    const ft = p.members.find((m) => m.kind === "footing" && m.type === "strip" && m.status !== "existing");
    const z0 = Math.min(...lines.map((w) => w.z0));
    if (ft?.kind === "footing")
      for (const w of lines.filter((q) => q.z0 === z0)) {
        const pos = w.dir === "X" ? w.y0 - oy : w.x0 - ox;
        if (pos > 0.01 && pos < (w.dir === "X" ? lat.Ly : lat.Lx) - 0.01) continue;
        const [x1, y1] = end(w, 0);
        const [x2, y2] = end(w, w.length);
        add({ ...ft, plan: { x1, y1, x2, y2, z: z0 } }, "");
      }
  }
  return out;
}

/** height of the empty box drawn around a grid-only model, ft */
const MIN_HEIGHT = 10;

const fmtR = (v: number) => (Math.round(v * 100) / 100).toFixed(2);

/** a point along an element, x ft from its start */
export const alongElement = (e: ElementResult, x: number): Vec => lerp(e.a, e.b, e.total > 0 ? x / e.total : 0);

const LINE_KINDS = new Set<MemberSpec["kind"]>([
  ...BEAMS,
  "wall",
  "shearWall",
  "footing",
  "masonryWall",
  "cfsWall",
  "retainingWall",
]);
const POINT_KINDS = new Set<MemberSpec["kind"]>([...POSTS, "footing"]);

/** grid lines through the column points and the axis-parallel wall / beam lines (merged within 1 ft) */
export function gridLines(placed: MemberSpec[], min: Vec, max: Vec): Model3D["grids"] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const m of placed) {
    const pl = m.plan!;
    const line = pl.x2 !== undefined || pl.y2 !== undefined;
    if (line && LINE_KINDS.has(m.kind)) {
      const x2 = pl.x2 ?? pl.x1;
      const y2 = pl.y2 ?? pl.y1;
      if (Math.abs(x2 - pl.x1) < 0.01) xs.push(pl.x1);
      else if (Math.abs(y2 - pl.y1) < 0.01) ys.push(pl.y1);
    } else if (!line && POINT_KINDS.has(m.kind)) {
      xs.push(pl.x1);
      ys.push(pl.y1);
    }
  }
  const merge = (v: number[]) =>
    [...v]
      .sort((a, b) => a - b)
      .reduce<number[][]>((g, x) => {
        const last = g[g.length - 1];
        if (last && x - last[last.length - 1] < 1) last.push(x);
        else g.push([x]);
        return g;
      }, [])
      .map((g) => Math.round((g.reduce((s, x) => s + x, 0) / g.length) * 1000) / 1000)
      .slice(0, 26);
  const ext = 4;
  return [
    ...merge(xs).map((x, i) => ({
      name: String(i + 1),
      a: [x, min[1] - ext] as [number, number],
      b: [x, max[1] + ext] as [number, number],
    })),
    ...merge(ys).map((y, i) => ({
      name: String.fromCharCode(65 + i),
      a: [min[0] - ext, y] as [number, number],
      b: [max[0] + ext, y] as [number, number],
    })),
  ];
}
