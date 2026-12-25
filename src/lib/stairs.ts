/**
 * Flights of stairs in the model. The plan box of a flight is as long as its treads and as wide as the stair: its
 * foot is the side of (x1, y1), its head the side of (x2, y2), up along plan.dir. In side view s is measured from
 * the first riser toward the head and z from the floor at the foot, ft.
 */

import { flight, risersFor } from "@/engine/members/stair";
import type { MemberSpec, Project, StairSpec } from "@/engine/project/schema";
import { FLOORS } from "./kinds";
import { IN, woodSection, type Panel, type Stick, type Vec } from "./model3d";
import { areaBox } from "./roof";

type P2 = [number, number];
type Plan = NonNullable<MemberSpec["plan"]>;
export type Corners = Pick<Plan, "x1" | "y1" | "x2" | "y2" | "dir" | "angle">;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** treads and risers drawn 1 in. thick; the notches are cut lower by the tread, so that the risers come out equal */
const BOARD = 1;

const cornersOf = (pl: Corners): [P2, P2] => [
  [pl.x1, pl.y1],
  [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1],
];

/** a flight on plan: s from its first riser toward its head, c across it, ft */
export function flightOn(pl: Corners) {
  const [a, b] = cornersOf(pl);
  const box = areaBox(pl, a, b);
  const foot = box.of(a)[0];
  const up = Math.sign(box.of(b)[0] - foot) || 1;
  return {
    run: box.s[1] - box.s[0],
    width: box.c[1] - box.c[0],
    u: [box.u[0] * up, box.u[1] * up] as P2,
    at: (s: number, c: number): P2 => box.at(foot + up * s, box.c[0] + c),
  };
}

/** the stringers of a flight in side view, ft */
export function stringersOf(m: StairSpec) {
  const g = flight(m);
  const { b, d } = woodSection(m.material);
  const slope = g.r / g.t;
  /** what is left under the notches; the whole of a solid stringer */
  const depth = Math.max(1, m.cut ? d - g.notch : d) * IN;
  const under = (s: number) => slope * s + (g.r - BOARD - d / g.cos) * IN;
  return {
    ...g,
    b: b * IN,
    depth,
    slope,
    sin: g.r / g.pitch,
    /** underside */
    under,
    /** middle of the depth that is left */
    mid: (s: number) => under(s) + depth / 2 / g.cos,
    /** length of the level cut on the floor */
    toe: Math.max(0, -under(0) / slope),
    /** their center lines across the flight */
    across: Array.from(
      { length: m.stringers },
      (_, i) => (b * IN) / 2 + ((m.width - b * IN) * i) / Math.max(1, m.stringers - 1),
    ),
  };
}

/** the pieces of a flight: stringers, treads, risers and the plate at its foot; the teeth of cut stringers as panels */
export function stairPieces(m: StairSpec, pl: Corners & { z: number }): { physical: Stick[]; panels: Panel[] } {
  const k = stringersOf(m);
  const on = flightOn(pl);
  const at = (s: number, c: number, z: number): Vec => [...on.at(s, c), pl.z + z];
  const own = m.material.kind === "sawn" ? ("wood" as const) : ("engineered" as const);
  const [r, t, th] = [k.r * IN, k.t * IN, BOARD * IN];
  const half = (k.depth / 2) * k.sin;
  // square ends: on the floor, and against the framing at the head
  const physical: Stick[] = k.across.map((c) => ({
    a: at(Math.max(0, k.toe - half), c, k.mid(Math.max(0, k.toe - half))),
    b: at(on.run - half, c, k.mid(on.run - half)),
    w: k.b,
    d: k.depth,
    mat: own,
  }));
  /** a board across the flight, from s1 to s2 and z1 to z2 */
  const inset = m.cut ? 0 : k.b;
  const board = (s1: number, s2: number, z1: number, z2: number, mat: Stick["mat"]) =>
    physical.push({
      a: at((s1 + s2) / 2, inset, (z1 + z2) / 2),
      b: at((s1 + s2) / 2, on.width - inset, (z1 + z2) / 2),
      w: s2 - s1,
      d: z2 - z1,
      mat,
    });
  const lumber = m.treads && woodSection({ kind: "sawn", ...m.treads, plies: 1 });
  for (let i = 1; i <= m.risers; i++) {
    const s = (i - 1) * t;
    if (i < m.risers) {
      if (lumber) board(s, s + Math.min(t, lumber.d * IN), i * r - lumber.b * IN, i * r, "wood");
      else board(s - th, s + t, i * r - th, i * r, "engineered");
    }
    if (!lumber) board(s - th, s, (i - 1) * r, i * r - th, "engineered");
  }
  // the 2x4 the stringers are notched over
  board(0.5 * IN, 4 * IN, 0, 1.5 * IN, "wood");
  const panels: Panel[] = [];
  if (m.cut)
    for (const c of k.across)
      for (const side of [-k.b / 2, k.b / 2])
        for (let i = 1; i < m.risers; i++) {
          const [s, z] = [(i - 1) * t, i * r - th];
          const tooth: [number, number][] = [
            ...((i === 1
              ? // cut level on the floor
                [
                  [Math.min(t, th / k.slope), 0],
                  [0, 0],
                ]
              : [[s, z - r]]) as [number, number][]),
            [s, z],
            [s + t, z],
          ];
          panels.push({ pts: tooth.map(([x, y]) => at(x, c + side, y)), mat: own });
        }
  return { physical, panels };
}

/** a flight as long as its treads and as wide as the stair, its corner at the head in place */
function fitted(m: StairSpec, pl: Corners): Corners {
  const [a, b] = cornersOf(pl);
  const box = areaBox(pl, a, b);
  const [p, q] = [box.of(a), box.of(b)];
  const sign = (v: number) => Math.sign(v) || 1;
  const foot = box.at(q[0] - sign(q[0] - p[0]) * flight(m).run, q[1] - sign(q[1] - p[1]) * m.width);
  return { ...pl, dir: box.dir, x1: r3(foot[0]), y1: r3(foot[1]) };
}

/** the flights on plan follow their risers, treads and width; a corner that was moved does too */
export function fitStairs(p: Project): Project {
  let moved = false;
  const members = p.members.map((m) => {
    if (m.kind !== "stair" || !m.plan) return m;
    const { also, ...own } = m.plan;
    const plan: Plan = { ...own, ...fitted(m, own) };
    if (also)
      plan.also = also.map((l) => {
        const { x1, y1 } = fitted(m, { ...l, dir: plan.dir, angle: plan.angle });
        return { ...l, x1, y1 };
      });
    if (JSON.stringify(plan) === JSON.stringify(m.plan)) return m;
    moved = true;
    return { ...m, plan };
  });
  return moved ? { ...p, members } : p;
}

/** the flight starts on framing: joists or a slab span at the floor it stands on; else on concrete on the ground */
export const footOnFraming = (p: Project, m: Pick<StairSpec, "levelId">): boolean =>
  p.members.some((x) => FLOORS.has(x.kind) && x.levelId === m.levelId);

/** another rise: about the same riser height, never over the limit */
export const withRise = (m: StairSpec, rise: number): StairSpec => ({
  ...m,
  rise: r3(rise),
  risers: Math.max(risersFor(rise), Math.round((rise / m.rise) * m.risers)),
});
