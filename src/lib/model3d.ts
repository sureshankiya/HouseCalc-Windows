/**
 * 3D building model. Two sources, drawn together:
 *  - the lateral model: plan Lx × Ly, stories stacked by height, wall lines with their openings,
 *    shear-wall segments placed on their lines, and the gable roof;
 *  - every member with a plan location (`plan` on the member): posts, beams, walls, framing areas
 *    (each joist / truss at its spacing), footings — as straight sticks and boxes.
 * Coordinates in ft: X east, Y north, Z up.
 */

import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";

export type CheckState = "PASS" | "FAIL" | "ERR";
export type Vec = [number, number, number];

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

/** a straight prismatic piece from a to b (centroid line), w wide and d deep across it, ft */
export interface Stick {
  a: Vec;
  b: Vec;
  w: number;
  d: number;
}

export interface ModelMember {
  id: string;
  label: string;
  kind: MemberSpec["kind"];
  parts: Stick[];
  /** label anchor */
  at: Vec;
  state?: CheckState;
  ratio?: number;
}

export interface Model3D {
  Lx: number;
  Ly: number;
  levels: { name: string; z: number }[];
  lines: ModelWall[];
  shearWalls: ModelWall[];
  roof?: { ridge: "X" | "Y"; eave: number; rise: number };
  members: ModelMember[];
  bounds: { min: Vec; max: Vec };
  /** shear walls whose line is missing (listed so the engineer can fix the input) */
  unplaced: string[];
}

/** actual dressed section of a nominal sawn size, in (NDS Supplement Table 1A / 1B) */
export function dressed(size: string): { b: number; d: number } | undefined {
  const m = size.match(/^(\d+)x(\d+)$/);
  if (!m) return undefined;
  const t = Number(m[1]);
  const w = Number(m[2]);
  return { b: t - 0.5, d: t >= 5 || w <= 6 ? w - 0.5 : w - 0.75 };
}

/** member cross-section b × d, in (fallbacks keep an unparsed size visible) */
function section(m: MemberSpec): { b: number; d: number } {
  const wood = (mat: Extract<MemberSpec, { kind: "beam" }>["material"]) =>
    mat.kind === "sawn"
      ? { b: (dressed(mat.size)?.b ?? 1.5) * mat.plies, d: dressed(mat.size)?.d ?? 9.25 }
      : mat.kind === "glulam"
        ? { b: mat.b, d: mat.d }
        : { b: mat.plies * mat.plyWidth, d: mat.d };
  switch (m.kind) {
    case "beam":
    case "post":
      return wood(m.material);
    case "joist":
    case "rafter":
    case "ceilingJoist":
      return dressed(m.size) ?? { b: 1.5, d: 9.25 };
    case "ijoist":
      return { b: 2.0625, d: parseFloat(m.depth.replace("-1/2", ".5").replace("-7/8", ".875")) };
    case "wall":
      return { b: dressed(m.size)?.d ?? 5.5, d: 0 };
    case "shearWall":
      return { b: dressed(m.stud.size)?.d ?? 5.5, d: 0 };
    default:
      return { b: 3.5, d: 3.5 };
  }
}

const AREA_KINDS = new Set<MemberSpec["kind"]>(["joist", "rafter", "ceilingJoist", "ijoist", "truss", "woodTruss"]);
const MAX_PARTS = 300;

/** the pieces of one placed member, or [] when its kind is not drawn */
export function memberParts(m: MemberSpec): Stick[] {
  const pl = m.plan;
  if (!pl) return [];
  const { x1, y1, z } = pl;
  const x2 = pl.x2 ?? x1;
  const y2 = pl.y2 ?? y1;
  const sec = section(m);
  const b = sec.b / 12;
  const d = sec.d / 12;
  if (m.kind === "post") return [{ a: [x1, y1, z], b: [x1, y1, z + m.height], w: b, d: (sec.d || sec.b) / 12 }];
  if (m.kind === "footing") {
    const h = m.h / 12;
    if (m.type === "pad") {
      const parts: Stick[] = [{ a: [x1, y1, z - h], b: [x1, y1, z], w: m.B, d: m.L ?? m.B }];
      if (m.pier)
        parts.push({ a: [x1, y1, z], b: [x1, y1, z + m.pier.height / 12], w: m.c1 / 12, d: (m.c2 ?? m.c1) / 12 });
      return parts;
    }
    return [{ a: [x1, y1, z - h / 2], b: [x2, y2, z - h / 2], w: m.B, d: h }];
  }
  if (m.kind === "wall" || m.kind === "shearWall") {
    const h = m.kind === "wall" ? m.plateHeight : m.h;
    return [{ a: [x1, y1, z + h / 2], b: [x2, y2, z + h / 2], w: b, d: h }];
  }
  if (m.kind === "beam") return [{ a: [x1, y1, z - d / 2], b: [x2, y2, z - d / 2], w: b, d }];
  if (!AREA_KINDS.has(m.kind)) return [];

  // framing area: one piece per member at its spacing across the rectangle, spanning along dir
  const dir = pl.dir ?? (Math.abs(x2 - x1) >= Math.abs(y2 - y1) ? "X" : "Y");
  const spacingIn = "spacing" in m && m.spacing > 0 ? m.spacing : 24;
  const [s0, s1] = dir === "X" ? [Math.min(x1, x2), Math.max(x1, x2)] : [Math.min(y1, y2), Math.max(y1, y2)];
  const [c0, c1] = dir === "X" ? [Math.min(y1, y2), Math.max(y1, y2)] : [Math.min(x1, x2), Math.max(x1, x2)];
  const at = (s: number, c: number, zz: number): Vec => (dir === "X" ? [s, c, zz] : [c, s, zz]);
  const n = Math.min(MAX_PARTS, Math.floor((c1 - c0) / (spacingIn / 12) + 1e-6) + 1);
  const rise = pl.rise ?? 0;
  const truss = m.kind === "truss" || m.kind === "woodTruss";
  const chord = truss ? 3.5 / 12 : d;
  const w = truss ? 1.5 / 12 : b;
  const parts: Stick[] = [];
  for (let i = 0; i < n && parts.length < MAX_PARTS; i++) {
    const c = Math.min(c0 + (i * spacingIn) / 12, c1);
    if (rise > 0) {
      const mid = (s0 + s1) / 2;
      parts.push({ a: at(s0, c, z + chord / 2), b: at(mid, c, z + rise + chord / 2), w, d: chord });
      parts.push({ a: at(mid, c, z + rise + chord / 2), b: at(s1, c, z + chord / 2), w, d: chord });
      if (truss) parts.push({ a: at(s0, c, z + chord / 2), b: at(s1, c, z + chord / 2), w, d: chord });
    } else parts.push({ a: at(s0, c, z - chord / 2), b: at(s1, c, z - chord / 2), w, d: chord });
  }
  return parts;
}

export function buildModel3D(p: Project, design?: ProjectDesign): Model3D | undefined {
  const check = (id: string) => {
    const o = design?.outcomes.get(id);
    return {
      state: (o?.error ? "ERR" : o?.result?.pass ? "PASS" : o?.result ? "FAIL" : undefined) as CheckState | undefined,
      ratio: o?.result?.governing.ratio,
    };
  };

  const members: ModelMember[] = [];
  for (const m of p.members) {
    const parts = memberParts(m);
    if (!parts.length) continue;
    const pts = parts.flatMap((s) => [s.a, s.b]);
    const at: Vec = [
      pts.reduce((s, v) => s + v[0], 0) / pts.length,
      pts.reduce((s, v) => s + v[1], 0) / pts.length,
      Math.max(...pts.map((v) => v[2])),
    ];
    members.push({ id: m.id, label: m.mark, kind: m.kind, parts, at, ...check(m.id) });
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

    // shortcut: a wall line starts at the plan origin of its axis (the schema stores no start); upgrade when lines get a start coordinate
    for (const l of lat.lines) {
      const st = base.get(l.storyId);
      if (!st) continue;
      const pos = l.pos ?? 0;
      lines.push({
        id: l.id,
        label: l.name,
        dir: l.dir,
        x0: l.dir === "X" ? 0 : pos,
        y0: l.dir === "X" ? pos : 0,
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
      const start = m.x ?? 0;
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
        ...check(m.id),
      });
    }
  }
  if (!members.length && !levels.length) return undefined;

  const pts: Vec[] = members.flatMap((m) => m.parts.flatMap((s) => [s.a, s.b]));
  if (lat?.stories.length && roof) pts.push([0, 0, 0], [lat.Lx, lat.Ly, roof.eave + roof.rise]);
  const min: Vec = [0, 1, 2].map((i) => Math.min(...pts.map((v) => v[i]))) as Vec;
  const max: Vec = [0, 1, 2].map((i) => Math.max(...pts.map((v) => v[i]))) as Vec;
  return {
    Lx: lat?.Lx ?? max[0] - min[0],
    Ly: lat?.Ly ?? max[1] - min[1],
    levels,
    lines,
    shearWalls,
    roof,
    members,
    bounds: { min, max },
    unplaced,
  };
}
