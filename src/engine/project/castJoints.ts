/**
 * Concrete beams cast with the concrete columns under them (project option rigidConcrete): the beam is designed with
 * the rotational stiffness of the columns at its supports, the column with the couples that this gives it. Joints are
 * found on the plan: a support of a beam over a column that ends at its underside.
 *
 * Stiffness of a column with its base pinned: k = 3 E I / H / (1 + φ/4), φ = 12 E I / (G A_s H²), with 0.70 I_g, H from
 * the base to mid-depth of the beam; the beam has 0.35 I_g (ACI 318-19 Table 6.6.3.1.1(a)) and is analyzed with I_g, so
 * k is given to it divided by 0.35.
 * shortcut: columns that go on above the joint, and other beams that turn with it, are left out; the 3D frame has them.
 */

import type { LoadVector } from "../core/loads";
import { LOAD_TYPES, zeroLoads } from "../core/loads";
import { concreteE, type ConcreteColumnInput } from "../members/concreteFrame";
import type { ConcreteBeamSpec, ConcreteColumnSpec, MemberSpec, Project } from "./schema";

interface Joint {
  beam: ConcreteBeamSpec;
  /** location of the beam, its support there, and the column with its location */
  k: number;
  support: number;
  column: ConcreteColumnSpec;
  at: number;
  /** direction of the beam on plan */
  u: [number, number];
  /** base of the column to mid-depth of the beam, ft */
  H: number;
}

/** plan distance between a support and its column, and gap between the column and the beam, ft */
const NEAR = 0.75;
const GAP = 1.5;

const placesOf = (m: MemberSpec) => {
  if (!m.plan) return [];
  const { also, ...plan } = m.plan;
  return [plan, ...(also ?? []).map((q) => ({ ...plan, ...q, z: q.z ?? plan.z }))];
};

const found = new WeakMap<Project["members"], Joint[]>();
function jointsOf(p: Project): Joint[] {
  if (!p.rigidConcrete) return [];
  const known = found.get(p.members);
  if (known) return known;
  const columns = p.members.flatMap((m) =>
    m.kind === "concreteColumn" ? placesOf(m).map((q, at) => ({ m, at, x: q.x1, y: q.y1, base: q.z })) : [],
  );
  const out = p.members.flatMap((beam) =>
    beam.kind !== "concreteBeam"
      ? []
      : placesOf(beam).flatMap((q, k) => {
          const d = [(q.x2 ?? q.x1) - q.x1, (q.y2 ?? q.y1) - q.y1];
          const L = Math.hypot(d[0], d[1]);
          if (!L) return [];
          const u: [number, number] = [d[0] / L, d[1] / L];
          const total =
            (beam.leftCantilever ?? 0) + beam.spans.reduce((a, b) => a + b, 0) + (beam.rightCantilever ?? 0);
          let s =
            (q.s0 !== undefined ? q.s0 - (beam.leftCantilever ?? 0) : (L - total) / 2) + (beam.leftCantilever ?? 0);
          return [0, ...beam.spans].flatMap((span, support) => {
            s += span;
            const under = q.z - beam.h / 12;
            const c = columns.find(
              (x) =>
                Math.hypot(q.x1 + u[0] * s - x.x, q.y1 + u[1] * s - x.y) <= NEAR &&
                Math.abs(x.base + x.m.height - under) <= GAP,
            );
            return c ? [{ beam, k, support, column: c.m, at: c.at, u, H: q.z - beam.h / 24 - c.base }] : [];
          });
        }),
  );
  found.set(p.members, out);
  return out;
}

/** the beams cast with a column, and the columns cast with a beam */
export const castWith = (p: Project, m: MemberSpec): string[] =>
  m.kind === "concreteColumn" || m.kind === "concreteBeam"
    ? [
        ...new Set(
          jointsOf(p).flatMap((j) => (j.column.id === m.id ? [j.beam.id] : j.beam.id === m.id ? [j.column.id] : [])),
        ),
      ]
    : [];

/** rotational stiffness at the supports of a beam, lb-in per radian, for its gross section; undefined: none */
export function restraintOf(p: Project, m: ConcreteBeamSpec): number[] | undefined {
  const mine = jointsOf(p).filter((j) => j.beam.id === m.id);
  if (!mine.length) return undefined;
  return [0, ...m.spans].map((_, support) =>
    // one design covers all locations of the beam: the least restraint of them
    placesOf(m).reduce((least, _, k) => {
      const j = mine.find((x) => x.k === k && x.support === support);
      if (!j) return 0;
      const { b, h, fc } = j.column;
      const EI = (concreteE(fc) * 0.7 * (j.u[0] ** 2 * h * b ** 3 + j.u[1] ** 2 * b * h ** 3)) / 12;
      const H = j.H * 12;
      const phi = (12 * EI) / ((concreteE(fc) / 2.4) * (5 / 6) * b * h * H * H);
      return Math.min(least, (3 * EI) / H / (1 + phi / 4) / 0.35);
    }, Infinity),
  );
}

/** the couples of the beams on a column, at each of its locations; coupleAt: that of a beam at a support */
export function jointCouples(
  p: Project,
  m: ConcreteColumnSpec,
  coupleAt: (beamId: string, support: number) => { hi: LoadVector; lo: LoadVector } | undefined,
): ConcreteColumnInput["joints"] {
  const none = () => ({ hi: zeroLoads(), lo: zeroLoads() });
  const at = new Map<number, NonNullable<ConcreteColumnInput["joints"]>[number]>();
  for (const j of jointsOf(p)) {
    const c = j.column.id === m.id ? coupleAt(j.beam.id, j.support) : undefined;
    if (!c) continue;
    const q = at.get(j.at) ?? { H: j.H, x: none(), y: none() };
    at.set(j.at, q);
    q.H = Math.min(q.H, j.H);
    // a beam along X bends the column about y
    for (const [to, u] of [
      [q.y, j.u[0]],
      [q.x, j.u[1]],
    ] as const)
      for (const t of LOAD_TYPES) {
        to.hi[t] += u * (u < 0 ? c.lo : c.hi)[t];
        to.lo[t] += u * (u < 0 ? c.hi : c.lo)[t];
      }
  }
  // locations with the same couples count once
  const seen = new Map([...at.values()].map((q) => [JSON.stringify(q), q]));
  return seen.size ? [...seen.values()] : undefined;
}
