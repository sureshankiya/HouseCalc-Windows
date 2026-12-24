/**
 * Rigid-diaphragm distribution of a story force to the wall lines by relative
 * stiffness, with inherent and accidental torsion (ASCE 7 §12.8.4.1 /
 * §12.8.4.2: centre of mass displaced ±0.05 of the plan dimension
 * perpendicular to the force).
 *
 *  - Line stiffness k_i = Σ (V_wall / δ_wall) of its shear walls (SDPWS
 *    Eq. 4.3-1 at the wall's strength-level demand, i.e. a secant stiffness)
 *  - Centre of rigidity: x_cr = Σ k_y x / Σ k_y, y_cr = Σ k_x y / Σ k_x
 *  - J = Σ k_x (y − y_cr)² + Σ k_y (x − x_cr)²
 *  - Force on a line resisting the direction of loading: F = V k/Σk + T k d / J,
 *    T = V (e ± e_a). Torsion that would reduce a line's direct share is not
 *    subtracted (conservative); lines perpendicular to the load take T k d / J
 *  - Walls at an angle to X and Y (`skew`) are springs along their own axis n: translation stiffness
 *    K = Σ k n nᵀ, direct force k n·(K⁻¹ V); the centre of rigidity is the point about which the
 *    diaphragm turns without a net force. With X and Y lines alone this is the case above
 *  - Wind: the force acts at the plan centre (no accidental torsion; light-frame
 *    buildings of two stories or less need only ASCE 7 Fig. 28.3-1 load cases
 *    without torsion)
 *  - Torsional irregularity check: δ_max / δ_avg of the edge lines (Table 12.3-1 Type 1a). Where it exceeds 1.2 the
 *    accidental torsion is multiplied by A_x = (δ_max / 1.2 δ_avg)², 1 ≤ A_x ≤ 3 (§12.8.4.3, SDC C to F)
 */

import type { Dir } from "./analysis";

export interface RigidLine {
  id: string;
  dir: Dir;
  pos: number;
  k: number;
  /** a wall at an angle: degrees from X, and a point on it, ft */
  skew?: { angle: number; at: { x: number; y: number } };
}

/** direction cosines of a line's force */
export const axisOf = (l: Pick<RigidLine, "dir" | "skew">): [number, number] =>
  l.skew
    ? [Math.cos((l.skew.angle * Math.PI) / 180), Math.sin((l.skew.angle * Math.PI) / 180)]
    : l.dir === "X"
      ? [1, 0]
      : [0, 1];

export interface RigidLineForce {
  id: string;
  direct: number;
  torsion: number;
  total: number;
  /** displacement at the line for the governing torsion case, in (F / k) */
  delta: number;
}

export interface RigidStoryResult {
  dir: Dir;
  V: number;
  cr: { x: number; y: number };
  cm: { x: number; y: number };
  e: number;
  ea: number;
  /** torsional amplification of e_a (§12.8.4.3) */
  Ax: number;
  J: number;
  lines: RigidLineForce[];
  /** δmax / δavg over the edge lines in the load direction */
  torsionRatio: number;
}

export function rigidDistribution(
  lines: RigidLine[],
  V: number,
  dir: Dir,
  cm: { x: number; y: number },
  plan: { Lx: number; Ly: number },
  accidental: boolean,
  Ax = 1,
): RigidStoryResult {
  // each line: its axis, and the moment arm of a unit force along it about the building corner
  const ls = lines.map((l) => {
    const n = axisOf(l);
    const at = l.skew?.at ?? { x: l.pos, y: l.pos };
    return { ...l, n, arm: at.x * n[1] - at.y * n[0] };
  });
  const sum = (f: (l: (typeof ls)[number]) => number) => ls.reduce((s, l) => s + l.k * f(l), 0);
  const [kX, kXY, kY] = [sum((l) => l.n[0] ** 2), sum((l) => l.n[0] * l.n[1]), sum((l) => l.n[1] ** 2)];
  const [qX, qY] = [sum((l) => l.n[0] * l.arm), sum((l) => l.n[1] * l.arm)];
  if (!((dir === "X" ? kX : kY) > 0)) throw new Error(`Rigid distribution: no line stiffness in the ${dir} direction`);
  // one direction without stiffness: nothing couples, and its centre is that of the plan
  const det = kX * kY - kXY ** 2;
  const coupled = det > 1e-9 * kX * kY;
  const ycr = coupled ? (kXY * qY - kY * qX) / det : kX > 0 ? -qX / kX : plan.Ly / 2;
  const xcr = coupled ? (kX * qY - kXY * qX) / det : kY > 0 ? qY / kY : plan.Lx / 2;
  const [uX, uY] =
    dir === "X"
      ? [coupled ? kY / det : 1 / kX, coupled ? -kXY / det : 0]
      : [coupled ? -kXY / det : 0, coupled ? kX / det : 1 / kY];
  const off = (l: (typeof ls)[number]) => l.arm - (xcr * l.n[1] - ycr * l.n[0]);
  const J = sum((l) => off(l) ** 2);
  // force along X acts at y_cm; torsion arm in y
  const e = dir === "X" ? cm.y - ycr : cm.x - xcr;
  const ea = accidental ? 0.05 * (dir === "X" ? plan.Ly : plan.Lx) * Ax : 0;
  const cases = accidental ? [e + ea, e - ea] : [e];
  const out = new Map<string, RigidLineForce>();
  for (const l of lines) out.set(l.id, { id: l.id, direct: 0, torsion: 0, total: 0, delta: 0 });
  let torsionRatio = 1;
  for (const ecc of cases) {
    const T = V * ecc;
    const disp: Array<{ pos: number; d: number }> = [];
    for (const l of ls) {
      // a line on the same side of the centre of rigidity as the eccentricity takes added force
      const tor = J > 0 ? ((dir === "X" ? -T : T) * l.k * off(l)) / J : 0;
      const direct = V * l.k * (uX * l.n[0] + uY * l.n[1]);
      const total =
        Math.abs(direct) > 1e-9 * Math.abs(V) ? Math.abs(direct) + Math.max(0, tor * Math.sign(direct)) : Math.abs(tor);
      const r = out.get(l.id)!;
      if (total > r.total) {
        r.direct = Math.abs(direct);
        r.torsion = total - Math.abs(direct);
        r.total = total;
        r.delta = l.k > 0 ? (direct + tor) / l.k : 0;
      }
      if (l.dir === dir && !l.skew) disp.push({ pos: l.pos, d: l.k > 0 ? (direct + tor) / l.k : 0 });
    }
    if (disp.length >= 2) {
      disp.sort((a, b) => a.pos - b.pos);
      const d1 = Math.abs(disp[0].d);
      const d2 = Math.abs(disp[disp.length - 1].d);
      const avg = (d1 + d2) / 2;
      if (avg > 0) torsionRatio = Math.max(torsionRatio, Math.max(d1, d2) / avg);
    }
  }
  return {
    dir,
    V,
    cr: { x: xcr, y: ycr },
    cm,
    e,
    ea,
    Ax,
    J,
    lines: [...out.values()],
    torsionRatio,
  };
}
