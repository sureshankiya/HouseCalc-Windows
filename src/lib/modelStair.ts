/** Drawing a flight of stairs in the model by two clicks: a corner at its head or foot, then the way it runs. */

import { fmtFtIn, fmtInFraction } from "@/engine/core/fmt";
import { flight, risersFor } from "@/engine/members/stair";
import { designProject } from "@/engine/project/design";
import type { Project, StairSpec } from "@/engine/project/schema";
import { newMemberSpec } from "@/engine/project/templates";
import { passingSizes } from "./autosize";
import type { Vec } from "./model3d";
import { setLevelElevation, type LevelRow, type P2 } from "./modelEdit";
import { areaBox } from "./roof";
import { flightOn, type Corners } from "./stairs";

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface StairOptions {
  /** the corner clicked first: at the header of the opening above, or at the first riser */
  from: "top" | "bottom";
  /** ft; 0: up to the next level */
  rise: number;
  /** in */
  tread: number;
  /** ft */
  width: number;
  stringers: number;
}
/** the level a flight stands on */
type Row = Pick<LevelRow, "id" | "z" | "height">;

/** where a flight goes that starts at the corner a: q is toward its other end, and on the side it takes */
export function stairPlan(m: StairSpec, a: P2, q: P2, from: StairOptions["from"], angle = 0): Corners {
  const box = areaBox({ angle, dir: "X" }, a, a);
  const [p, e] = [box.of(a), box.of(q)];
  const [dx, dy] = [e[0] - p[0], e[1] - p[1]];
  const along = Math.abs(dx) >= Math.abs(dy);
  const sign = (v: number) => Math.sign(v) || 1;
  const [run, w] = [flight(m).run, m.width];
  const far = box.at(p[0] + sign(dx) * (along ? run : w), p[1] + sign(dy) * (along ? w : run));
  const [foot, head] = from === "bottom" ? [a, far] : [far, a];
  return {
    x1: r3(foot[0]),
    y1: r3(foot[1]),
    x2: r3(head[0]),
    y2: r3(head[1]),
    dir: along ? "X" : "Y",
    ...(angle ? { angle: r3(angle) } : {}),
  };
}

/** a new flight in its place: the fewest equal risers for its rise */
export function newStair(p: Project, row: Row, a: P2, q: P2, o: StairOptions, angle = 0) {
  const st = p.structures.find((s) => s.levels.some((l) => l.id === row.id)) ?? p.structures[0];
  const rise = r3(o.rise || row.height);
  const m: StairSpec = {
    ...(newMemberSpec(p, "stair", st.id, row.id) as StairSpec),
    description: "Drawn in the 3D model",
    rise,
    risers: risersFor(rise),
    treadDepth: o.tread,
    width: o.width,
    stringers: o.stringers,
  };
  return { ...m, plan: { ...stairPlan(m, a, q, o.from, angle), z: row.z } };
}

/** "14 R @ 7-11/16, 13 T @ 10, run 10′-10″" */
export function stairText(m: StairSpec): string {
  const { r, treads, run } = flight(m);
  return `${m.risers} R @ ${fmtInFraction(r)}, ${treads} T @ ${fmtInFraction(m.treadDepth)}, run ${fmtFtIn(run)}`;
}
/** the edges of its treads and its two sides, for the preview */
export function stairLines(m: ReturnType<typeof newStair>): Vec[][] {
  const { r, t } = flight(m);
  const on = flightOn(m.plan);
  const line = (s: [number, number], c: [number, number], z: [number, number]) =>
    [0, 1].map((i): Vec => [...on.at(s[i], c[i]), m.plan.z + z[i]]);
  return [
    ...[0, on.width].map((c) => line([0, on.run], [c, c], [0, m.rise])),
    ...Array.from({ length: m.risers }, (_, i) => {
      const [s, z] = [(i * t) / 12, ((i + 1) * r) / 12];
      return line([s, s], [0, on.width], [z, z]);
    }),
  ];
}

/** draw a flight; when the usual stringers do not pass, the lightest that do */
export function addStair(
  p: Project,
  row: Row,
  a: P2,
  q: P2,
  o: StairOptions,
  angle = 0,
): { project: Project; stair: StairSpec; failing: boolean } {
  if (Math.hypot(q[0] - a[0], q[1] - a[1]) < 0.25) throw new Error("Pick a second point at least 3 in. from the first");
  if (!(o.tread > 0 && o.width > 0.5 && o.stringers >= 2 && o.rise >= 0))
    throw new Error("A flight needs a width, a tread depth and two stringers or more");
  // the first member drawn on a level fixes its datum
  const open = p.structures.some((s) => s.levels.some((l) => l.id === row.id && l.elevation === undefined));
  const base = open ? setLevelElevation(p, row.id, row.z) : p;
  const m = newStair(base, row, a, q, o, angle);
  const withIt = (x: Project["members"][number]) => ({ ...base, members: [...base.members, x] });
  const passes = designProject({ ...base, members: [m] }).outcomes.get(m.id)?.result?.pass;
  const stair = passes ? m : (passingSizes(withIt(m), m, 1)[0]?.member as StairSpec | undefined);
  return { project: withIt(stair ?? m), stair: stair ?? m, failing: !stair };
}
