/**
 * The building lateral model of a project (lateral/building.ts), built from:
 *  - the lateral analysis: story heights and weights, ELF and wind story forces, centre of mass;
 *  - the designed shear walls: secant line stiffness Σ Q_E / δ_xe;
 *  - wall-line plan positions: entered, or from a shear wall placed on plan.
 * P-delta gravity load per level: the seismic weight, plus the floor live load over the plan
 * area at the floor levels (unfactored).
 */

import { liveLoad } from "../loads/live";
import { Cu, driftLimitFactor } from "../loads/seismic";
import { analyseBuilding, type BuildingResult } from "../lateral/building";
import { storyPlan, type Dir } from "../lateral/analysis";
import { bothWays, onLine } from "./skew";
import { wallLineStiffness, wallStiffness, type ProjectDesign } from "./design";
import type { Project, ShearWallSpec } from "./schema";

export interface LineCompare {
  id: string;
  name: string;
  storyId: string;
  dir: Dir;
  /** strength level, lb: Q_E (without ρ) and W used in design, and the 3D-model envelopes */
  designE: number;
  designW: number;
  modelE: number;
  modelW: number;
}

export interface ProjectBuilding extends BuildingResult {
  Ta: number;
  CuTa: number;
  /** first-mode periods in X and Y (the mode of largest X / Y mass ratio) */
  T: Record<Dir, number>;
  floorLive: { psf: number; ref: string };
  compare: LineCompare[];
  storyNames: Record<string, string>;
  /** lines left out (no designed shear wall or no plan position) */
  skipped: string[];
}

/** Plan position of a wall line: entered, else from a shear wall on it placed on plan. */
function linePos(p: Project, id: string, dir: Dir, pos?: number): number | undefined {
  if (pos !== undefined) return pos;
  const w = p.members.find((m) => m.kind === "shearWall" && m.lineId === id && m.plan);
  return w?.plan ? (dir === "X" ? w.plan.y1 : w.plan.x1) : undefined;
}

export function analyseProjectBuilding(p: Project, d: ProjectDesign): ProjectBuilding {
  const lat = p.lateral;
  const L = d.lateral;
  if (!lat?.enabled || !L) throw new Error("Building analysis needs the lateral analysis (Lateral tab)");
  const k = wallLineStiffness(d.outcomes);
  const angled = p.members.flatMap((m) => {
    const o = d.outcomes.get(m.id);
    const line = m.kind === "shearWall" && m.skew ? lat.lines.find((l) => l.id === m.lineId) : undefined;
    const kw = o && wallStiffness(o);
    if (!line || !kw || o.result?.kind !== "shearWall") return [];
    const { mark, skew } = m as ShearWallSpec;
    const name = `${mark} at ${Math.round(skew!.angle * 10) / 10}°`;
    return [{ id: m.id, name, storyId: line.storyId, dir: line.dir, pos: 0, k: kw, skew, demand: o.result.demand }];
  });
  const floorLive = liveLoad("living", p.criteria.liveBasis);
  const n = lat.stories.length;
  const stories = lat.stories.map((s, i) => {
    const f = L.stories.find((x) => x.storyId === s.id)!;
    const plan = storyPlan(lat, s.id);
    return {
      id: s.id,
      name: s.name,
      h: s.height,
      W: f.w,
      plan,
      cm: lat.com ?? { x: plan.x + plan.Lx / 2, y: plan.y + plan.Ly / 2 },
      Fx: f.Fx,
      wind: f.windF,
      P: f.w + (i < n - 1 ? floorLive.psf * plan.Lx * plan.Ly : 0),
    };
  });
  const skipped: string[] = [];
  const lines = lat.lines.flatMap((l) => {
    const pos = linePos(p, l.id, l.dir, l.pos);
    const kl = k.get(l.id) ?? 0;
    if (pos === undefined || !(kl > 0)) {
      // all its walls are at an angle
      if (p.members.some((m) => m.kind === "shearWall" && m.skew && onLine(m, l.id))) return [];
      skipped.push(`${l.name} (${pos === undefined ? "no plan position" : "no designed shear wall"})`);
      return [];
    }
    return [{ id: l.id, name: l.name, storyId: l.storyId, dir: l.dir, pos, k: kl }];
  });
  const r = analyseBuilding({
    stories,
    lines: [...lines, ...angled.map(({ demand: _, ...l }) => l)],
    plan: { Lx: lat.Lx, Ly: lat.Ly },
    Cd: L.system.Cd,
    Ie: L.Ie,
    driftFactor: driftLimitFactor(p.criteria.riskCategory, lat.driftLowRise),
  });
  const T = (dir: Dir) => r.modes.reduce((b, m) => (m.mass[dir] > b.mass[dir] ? m : b)).T;
  const env = (kind: "seismic" | "wind", id: string) => {
    const [x, y] = (["X", "Y"] as const).map((dir) =>
      Math.max(0, ...r.cases.filter((c) => c.kind === kind && c.dir === dir).map((c) => Math.abs(c.lines[id] ?? 0))),
    );
    return bothWays(kind, x, y, angled.length > 0);
  };
  const compare = lines.map((l): LineCompare => {
    const lf = L.lines.find((x) => x.line.id === l.id);
    return {
      id: l.id,
      name: l.name,
      storyId: l.storyId,
      dir: l.dir,
      designE: lf ? lf.Eh / L.rho : 0,
      designW: lf?.W ?? 0,
      modelE: env("seismic", l.id),
      modelW: env("wind", l.id),
    };
  });
  for (const { demand: q, ...l } of angled)
    compare.push({ ...l, designE: q.QE, designW: q.W, modelE: env("seismic", l.id), modelW: env("wind", l.id) });
  return {
    ...r,
    Ta: L.cs.Ta,
    CuTa: Cu(p.criteria.seismic.SD1) * L.cs.Ta,
    T: { X: T("X"), Y: T("Y") },
    floorLive,
    compare,
    storyNames: Object.fromEntries(lat.stories.map((s) => [s.id, s.name])),
    skipped,
  };
}
