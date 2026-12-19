/**
 * AISC 360-22 Chapter J connection limit states, each returned as a record
 * { key, label, ref, nominal, phi, factor, design, demand, ratio, lines } (kips, in., ksi).
 *
 *  - Bolts: nominal shear F_nv A_b per plane (J3.6, Table J3.2); bearing 2.4 d t F_u and
 *    tear-out 1.2 l_c t F_u per bolt (J3.10, deformation at service load a consideration)
 *  - Hole: standard, Table J3.3 (d + 1/16 in. up to 7/8 in., d + 1/8 in. from 1 in.);
 *    net area with 1/16 in. added to the hole (B4.3b)
 *  - Tension yield / rupture (J4.1, D2), shear yield / rupture (J4.2), block shear (J4.3),
 *    compression J4.4 (L_c/r ≤ 25: F_y A_g, otherwise Chapter E)
 *  - Fillet welds: F_nw = 0.60 F_EXX (1.0 + 0.50 sin^1.5 θ), A_we = 0.707 w L (J2.4)
 *  - Whitmore section: l_w = g + 2 l tan 30° (AISC Manual Part 9)
 */

import { fmt } from "../core/fmt";
import type { SteelMethod } from "./steel";

export interface LimitState {
  key: string;
  label: string;
  ref: string;
  nominal: number;
  phi: number;
  /** applied factor: φ (LRFD) or 1/Ω (ASD) */
  factor: number;
  design: number;
  demand: number;
  ratio: number;
  lines: string[];
}

export interface BoltSpec {
  /** diameter, in */
  d: number;
  /** ASTM group */
  group: "A" | "B" | "A307";
  /** threads included in (N) or excluded from (X) the shear planes */
  threads: "N" | "X";
}

/** Table J3.2, ksi */
export function boltStresses(b: BoltSpec): { Fnt: number; Fnv: number; label: string } {
  if (b.group === "A307") return { Fnt: 45, Fnv: 27, label: "ASTM A307" };
  if (b.group === "A") return { Fnt: 90, Fnv: b.threads === "X" ? 68 : 54, label: `Group A (F3125 A325)-${b.threads}` };
  return { Fnt: 113, Fnv: b.threads === "X" ? 84 : 68, label: `Group B (F3125 A490)-${b.threads}` };
}

/** standard hole diameter, Table J3.3 */
export const stdHole = (d: number) => (d < 1 - 1e-9 ? d + 1 / 16 : d + 1 / 8);
/** hole width for net area, B4.3b */
export const netHole = (d: number) => stdHole(d) + 1 / 16;

const F = {
  bolt: { phi: 0.75, omega: 2.0 },
  yieldT: { phi: 0.9, omega: 1.67 },
  rupture: { phi: 0.75, omega: 2.0 },
  yieldV: { phi: 1.0, omega: 1.5 },
  weld: { phi: 0.75, omega: 2.0 },
  comp: { phi: 0.9, omega: 1.67 },
};

export function rec(
  key: string,
  label: string,
  ref: string,
  nominal: number,
  f: { phi: number; omega: number },
  m: SteelMethod,
  demand: number,
  lines: string[],
): LimitState {
  const factor = m === "LRFD" ? f.phi : 1 / f.omega;
  const design = nominal * factor;
  const ft = m === "LRFD" ? `φ = ${f.phi}` : `Ω = ${f.omega}`;
  return {
    key,
    label,
    ref,
    nominal,
    phi: f.phi,
    factor,
    design,
    demand,
    ratio: design > 0 ? demand / design : Infinity,
    lines: [...lines, `${m === "LRFD" ? "φR_n" : "R_n/Ω"} = ${fmt(design, 2)} k (${ft}) vs ${fmt(demand, 2)} k`],
  };
}

export function boltShear(b: BoltSpec, n: number, planes: number, demand: number, m: SteelMethod): LimitState {
  const { Fnv, label } = boltStresses(b);
  const Ab = (Math.PI * b.d * b.d) / 4;
  const Rn = Fnv * Ab * planes * n;
  return rec("bolt-shear", "Bolt shear", "J3.6", Rn, F.bolt, m, demand, [
    `${label}: F_nv = ${Fnv} ksi, A_b = π d² / 4 = ${fmt(Ab, 4)} in²`,
    `R_n = n F_nv A_b n_s = ${n} × ${Fnv} × ${fmt(Ab, 4)} × ${planes} = ${fmt(Rn, 2)} k`,
  ]);
}

/**
 * Bearing / tear-out on a ply of thickness t (J3.10(a)(1) and (b)): per bolt min(1.2 l_c t F_u, 2.4 d t F_u).
 * Bolts in lines along the force: per line, one end bolt with l_c = l_e − d_h / 2 and (n − 1) with l_c = s − d_h.
 */
export function boltBearing(
  d: number,
  t: number,
  Fu: number,
  g: { nLines: number; nPerLine: number; s: number; le: number },
  demand: number,
  m: SteelMethod,
  ply: string,
): LimitState {
  const dh = stdHole(d);
  const lcEnd = Math.max(0, g.le - dh / 2);
  const lcIn = Math.max(0, g.s - dh);
  const br = 2.4 * d * t * Fu;
  const end = Math.min(1.2 * lcEnd * t * Fu, br);
  const inner = Math.min(1.2 * lcIn * t * Fu, br);
  const Rn = g.nLines * (end + (g.nPerLine - 1) * inner);
  return rec(`bearing-${ply}`, `Bolt bearing / tear-out on ${ply}`, "J3.10", Rn, F.bolt, m, demand, [
    `d_h = ${fmt(dh, 4)} in; t = ${fmt(t, 4)} in; F_u = ${fmt(Fu, 0)} ksi; 2.4 d t F_u = ${fmt(br, 2)} k`,
    `End bolt: l_c = l_e − d_h/2 = ${fmt(lcEnd, 3)} in → min(1.2 l_c t F_u, 2.4 d t F_u) = ${fmt(end, 2)} k`,
    g.nPerLine > 1 ? `Inner bolts: l_c = s − d_h = ${fmt(lcIn, 3)} in → ${fmt(inner, 2)} k` : "Single bolt per line",
    `R_n = ${g.nLines} × [${fmt(end, 2)} + ${g.nPerLine - 1} × ${fmt(inner, 2)}] = ${fmt(Rn, 2)} k`,
  ]);
}

export function tensionYield(Ag: number, Fy: number, demand: number, m: SteelMethod, what: string): LimitState {
  const Rn = Fy * Ag;
  return rec(`ty-${what}`, `Tension yielding, ${what}`, "J4.1(a) / D2(a)", Rn, F.yieldT, m, demand, [
    `R_n = F_y A_g = ${fmt(Fy, 0)} × ${fmt(Ag, 4)} = ${fmt(Rn, 2)} k`,
  ]);
}

export function tensionRupture(
  Ae: number,
  Fu: number,
  demand: number,
  m: SteelMethod,
  what: string,
  how: string,
): LimitState {
  const Rn = Fu * Ae;
  return rec(`tr-${what}`, `Tension rupture, ${what}`, "J4.1(b) / D2(b)", Rn, F.rupture, m, demand, [
    how,
    `R_n = F_u A_e = ${fmt(Fu, 0)} × ${fmt(Ae, 4)} = ${fmt(Rn, 2)} k`,
  ]);
}

export function shearYield(Agv: number, Fy: number, demand: number, m: SteelMethod, what: string): LimitState {
  const Rn = 0.6 * Fy * Agv;
  return rec(`vy-${what}`, `Shear yielding, ${what}`, "J4.2(a)", Rn, F.yieldV, m, demand, [
    `R_n = 0.60 F_y A_gv = 0.60 × ${fmt(Fy, 0)} × ${fmt(Agv, 4)} = ${fmt(Rn, 2)} k`,
  ]);
}

export function shearRupture(Anv: number, Fu: number, demand: number, m: SteelMethod, what: string): LimitState {
  const Rn = 0.6 * Fu * Anv;
  return rec(`vr-${what}`, `Shear rupture, ${what}`, "J4.2(b)", Rn, F.rupture, m, demand, [
    `R_n = 0.60 F_u A_nv = 0.60 × ${fmt(Fu, 0)} × ${fmt(Anv, 4)} = ${fmt(Rn, 2)} k`,
  ]);
}

/**
 * Block shear (J4.3) for bolts in one line along the force on a ply of thickness t:
 * shear plane l_gv = l_e + (n − 1) s with (n − 0.5) holes; tension plane l_t with 0.5 hole (one line)
 * or (lines − 1) gages with (lines − 1) holes (several lines, shear planes on both outer lines).
 */
export function blockShear(
  i: {
    t: number;
    Fy: number;
    Fu: number;
    d: number;
    n: number;
    s: number;
    le: number;
    /** tension-plane length to the edge (one shear plane) or between the outer lines (two shear planes), in */
    lt: number;
    /** shear planes: 1 (e.g. angle leg, tension plane to the edge) or 2 (tension plane between lines) */
    planes: 1 | 2;
    /** holes along the tension plane */
    holesT: number;
    Ubs?: number;
  },
  demand: number,
  m: SteelMethod,
  ply: string,
): LimitState {
  const dn = netHole(i.d);
  const Ubs = i.Ubs ?? 1;
  const lgv = i.le + (i.n - 1) * i.s;
  const Agv = i.planes * lgv * i.t;
  const Anv = i.planes * (lgv - (i.n - 0.5) * dn) * i.t;
  const Ant = (i.lt - i.holesT * dn) * i.t;
  const rup = 0.6 * i.Fu * Anv + Ubs * i.Fu * Ant;
  const yl = 0.6 * i.Fy * Agv + Ubs * i.Fu * Ant;
  const Rn = Math.min(rup, yl);
  return rec(`bs-${ply}`, `Block shear, ${ply}`, "J4.3", Rn, F.rupture, m, demand, [
    `Hole for net area d_h + 1/16 = ${fmt(dn, 4)} in; U_bs = ${Ubs}`,
    `A_gv = ${i.planes} × (${fmt(i.le, 3)} + ${i.n - 1} × ${fmt(i.s, 3)}) × ${fmt(i.t, 4)} = ${fmt(Agv, 4)} in²`,
    `A_nv = A_gv − ${i.planes} × ${fmt(i.n - 0.5, 1)} × ${fmt(dn, 4)} × ${fmt(i.t, 4)} = ${fmt(Anv, 4)} in²`,
    `A_nt = (${fmt(i.lt, 3)} − ${fmt(i.holesT, 1)} × ${fmt(dn, 4)}) × ${fmt(i.t, 4)} = ${fmt(Ant, 4)} in²`,
    `R_n = min(0.60 F_u A_nv, 0.60 F_y A_gv) + U_bs F_u A_nt = min(${fmt(0.6 * i.Fu * Anv, 2)}, ${fmt(0.6 * i.Fy * Agv, 2)}) + ${fmt(Ubs * i.Fu * Ant, 2)} = ${fmt(Rn, 2)} k`,
  ]);
}

/** fillet weld group of total length L, size w, angle θ (deg) between the force and the weld axis */
export function filletWeld(
  w: number,
  L: number,
  FEXX: number,
  thetaDeg: number,
  demand: number,
  m: SteelMethod,
  what: string,
): LimitState {
  const th = (thetaDeg * Math.PI) / 180;
  const Fnw = 0.6 * FEXX * (1 + 0.5 * Math.sin(th) ** 1.5);
  const Awe = 0.707 * w * L;
  const Rn = Fnw * Awe;
  return rec(`weld-${what}`, `Fillet weld, ${what}`, "J2.4", Rn, F.weld, m, demand, [
    `F_nw = 0.60 F_EXX (1.0 + 0.50 sin^1.5 θ) = 0.60 × ${FEXX} × (1 + 0.5 sin^1.5 ${fmt(thetaDeg, 0)}°) = ${fmt(Fnw, 2)} ksi`,
    `A_we = 0.707 w L = 0.707 × ${fmt(w, 4)} × ${fmt(L, 2)} = ${fmt(Awe, 4)} in²; R_n = ${fmt(Rn, 2)} k`,
  ]);
}

/** Whitmore section from a bolt group: l_w = g + 2 (n − 1) s tan 30° (g = 0 for a single line) */
export const whitmoreWidth = (g: number, n: number, s: number) => g + 2 * (n - 1) * s * Math.tan(Math.PI / 6);

/** compression on a plate element of width b, thickness t, length l, effective length factor K (J4.4 / Ch. E) */
export function plateCompression(
  b: number,
  t: number,
  l: number,
  K: number,
  Fy: number,
  demand: number,
  m: SteelMethod,
  what: string,
): LimitState {
  const Ag = b * t;
  const r = t / Math.sqrt(12);
  const SR = (K * l) / r;
  let Fcr: number;
  let how: string;
  if (SR <= 25) {
    Fcr = Fy;
    how = `K l / r = ${fmt(K, 2)} × ${fmt(l, 2)} / ${fmt(r, 4)} = ${fmt(SR, 1)} ≤ 25 → P_n = F_y A_g (J4.4(a))`;
  } else {
    const Fe = (Math.PI ** 2 * 29000) / (SR * SR);
    Fcr = Fy / Fe <= 2.25 ? 0.658 ** (Fy / Fe) * Fy : 0.877 * Fe;
    how = `K l / r = ${fmt(SR, 1)} > 25 → Chapter E: F_e = ${fmt(Fe, 2)} ksi, F_cr = ${fmt(Fcr, 2)} ksi (E3)`;
  }
  const Rn = Fcr * Ag;
  return rec(`pc-${what}`, `Compression, ${what}`, "J4.4", Rn, F.comp, m, demand, [
    `b = ${fmt(b, 3)} in, t = ${fmt(t, 4)} in, r = t/√12 = ${fmt(r, 4)} in`,
    how,
    `P_n = F_cr A_g = ${fmt(Fcr, 2)} × ${fmt(Ag, 4)} = ${fmt(Rn, 2)} k`,
  ]);
}

/** governing (largest ratio) limit state */
export const governingLS = (ls: LimitState[]) => ls.reduce((a, b) => (b.ratio > a.ratio ? b : a));
