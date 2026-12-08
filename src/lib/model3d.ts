/**
 * 3D building model from the lateral model: plan Lx × Ly, stories stacked by height, wall lines
 * with their openings, shear-wall segments placed on their lines, and the gable roof.
 * Coordinates in ft: X along Lx, Y along Ly, Z up from the top of the first-floor slab.
 * Members other than shear walls carry no plan position in the project, so they are not drawn.
 */

import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";

export type CheckState = "PASS" | "FAIL" | "ERR";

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

export interface Model3D {
  Lx: number;
  Ly: number;
  levels: { name: string; z: number }[];
  lines: ModelWall[];
  shearWalls: ModelWall[];
  roof: { ridge: "X" | "Y"; eave: number; rise: number };
  /** shear walls whose line is missing (listed so the engineer can fix the input) */
  unplaced: string[];
}

export function buildModel3D(p: Project, design?: ProjectDesign): Model3D | undefined {
  const lat = p.lateral;
  if (!lat || !lat.stories.length) return undefined;
  const base = new Map<string, { z: number; h: number }>();
  let z = 0;
  const levels: Model3D["levels"] = [];
  for (const s of lat.stories) {
    base.set(s.id, { z, h: s.height });
    levels.push({ name: s.name, z });
    z += s.height;
  }
  const eave = z;
  levels.push({ name: "Roof plate", z: eave });

  // shortcut: a wall line starts at the plan origin of its axis (the schema stores no start); upgrade when lines get a start coordinate
  const lineWall = (l: (typeof lat.lines)[number]): ModelWall | undefined => {
    const st = base.get(l.storyId);
    if (!st) return undefined;
    const pos = l.pos ?? 0;
    return {
      id: l.id,
      label: l.name,
      dir: l.dir,
      x0: l.dir === "X" ? 0 : pos,
      y0: l.dir === "X" ? pos : 0,
      z0: st.z,
      length: l.length ?? (l.dir === "X" ? lat.Lx : lat.Ly),
      height: st.h,
      openings: (l.openings ?? []).map((o) => ({ x: o.x, w: o.w, sill: o.sill, h: o.h, type: o.type })),
    };
  };
  const lines = lat.lines.map(lineWall).filter((w): w is ModelWall => !!w);
  const byId = new Map(lines.map((w) => [w.id, w]));

  const shearWalls: ModelWall[] = [];
  const unplaced: string[] = [];
  for (const m of p.members) {
    if (m.kind !== "shearWall") continue;
    const line = byId.get(m.lineId);
    if (!line) {
      unplaced.push(m.mark);
      continue;
    }
    const o = design?.outcomes.get(m.id);
    const start = m.x ?? 0;
    const at = (d: number) => (line.dir === "X" ? { x0: line.x0 + d, y0: line.y0 } : { x0: line.x0, y0: line.y0 + d });
    shearWalls.push({
      id: m.id,
      label: m.mark,
      dir: line.dir,
      ...at(start),
      z0: line.z0,
      length: m.b,
      height: Math.min(m.h, line.height),
      openings: line.openings
        .filter((op) => op.x < start + m.b && op.x + op.w > start)
        .map((op) => ({ ...op, x: op.x - start })),
      memberId: m.id,
      state: o?.error ? "ERR" : o?.result?.pass ? "PASS" : o?.result ? "FAIL" : undefined,
      ratio: o?.result?.governing.ratio,
    });
  }

  const span = lat.ridge === "X" ? lat.Ly : lat.Lx;
  const rise = lat.roofRise > 0 ? lat.roofRise : (span / 2) * (lat.pitch / 12);
  return { Lx: lat.Lx, Ly: lat.Ly, levels, lines, shearWalls, roof: { ridge: lat.ridge, eave, rise }, unplaced };
}
