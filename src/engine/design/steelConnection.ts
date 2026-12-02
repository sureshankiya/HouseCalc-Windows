/**
 * AISC 360 Chapter J / K connection limit states (kip, in, ksi). Each returns the nominal
 * strength R_n with its resistance factor and the printed expression; `available()` in
 * ./steel converts to φR_n (LRFD) or R_n / Ω (ASD).
 *
 *  - Bolts: Table J3.2 nominal stresses; shear J3.6; bearing / tearout at bolt holes J3.10
 *  - Holes: Table J3.3 standard holes; minimum edge distance Table J3.4; spacing J3.3
 *  - Elements: tension yield / rupture J4.1, shear yield / rupture J4.2, block shear J4.3
 *  - Fillet welds J2.4 with the directional increase (Eq. J2-5); minimum size Table J2.4
 *  - Concentrated forces on W flanges / webs: J10.1, J10.2, J10.3, panel zone J10.6
 *  - Eccentric bolt group: elastic method (AISC Manual Part 7, conservative)
 */

import type { ResistanceFactor } from "./steel";

export interface Limit {
  name: string;
  Rn: number;
  f: ResistanceFactor;
  expr: string;
  ref: string;
}

const F75: ResistanceFactor = { phi: 0.75, omega: 2.0 };
const F90: ResistanceFactor = { phi: 0.9, omega: 1.67 };
const F100: ResistanceFactor = { phi: 1.0, omega: 1.5 };

export type BoltGrade = "A307" | "A325-N" | "A325-X" | "A490-N" | "A490-X";

/** Table J3.2 nominal tensile and shear stresses, ksi (Group A = A325 / F3125 A325, Group B = A490). */
export const BOLT_GRADES: Record<BoltGrade, { label: string; Fnt: number; Fnv: number }> = {
  A307: { label: "ASTM A307", Fnt: 45, Fnv: 27 },
  "A325-N": { label: "ASTM F3125 Gr. A325, threads included (N)", Fnt: 90, Fnv: 54 },
  "A325-X": { label: "ASTM F3125 Gr. A325, threads excluded (X)", Fnt: 90, Fnv: 68 },
  "A490-N": { label: "ASTM F3125 Gr. A490, threads included (N)", Fnt: 113, Fnv: 68 },
  "A490-X": { label: "ASTM F3125 Gr. A490, threads excluded (X)", Fnt: 113, Fnv: 84 },
};

/** Standard hole diameter (Table J3.3), in. */
export const holeDia = (d: number) => (d < 1 ? d + 1 / 16 : d + 1 / 8);

/** Minimum edge distance, standard hole (Table J3.4 of AISC 360-16 / J3.4 of 360-22), in. */
export function minEdge(d: number): number {
  const t: Array<[number, number]> = [
    [0.5, 0.75],
    [0.625, 0.875],
    [0.75, 1],
    [0.875, 1.125],
    [1, 1.25],
    [1.125, 1.5],
    [1.25, 1.625],
  ];
  const row = t.find(([db]) => Math.abs(db - d) < 1e-6);
  return row ? row[1] : 1.25 * d;
}

/** Minimum fillet weld size for the thinner part joined (Table J2.4), in. */
export function minFillet(t: number): number {
  if (t <= 0.25) return 0.125;
  if (t <= 0.5) return 0.1875;
  if (t <= 0.75) return 0.25;
  return 0.3125;
}

/** Bolt shear, per bolt per shear plane: R_n = F_nv A_b (J3-1). */
export function boltShear(d: number, grade: BoltGrade, planes = 1): Limit {
  const Ab = (Math.PI * d * d) / 4;
  const g = BOLT_GRADES[grade];
  return {
    name: "Bolt shear",
    Rn: g.Fnv * Ab * planes,
    f: F75,
    expr: `R_n = F_nv A_b n_s = ${g.Fnv} × ${Ab.toFixed(4)} × ${planes} = ${(g.Fnv * Ab * planes).toFixed(2)} kip/bolt`,
    ref: "J3.6, Table J3.2",
  };
}

/**
 * Bearing and tearout at one bolt hole (J3.10, deformation at service load a design
 * consideration): R_n = min(1.2 l_c t F_u, 2.4 d t F_u).
 */
export function boltBearing(d: number, t: number, Fu: number, lc: number): Limit {
  const tear = 1.2 * lc * t * Fu;
  const bear = 2.4 * d * t * Fu;
  return {
    name: "Bolt bearing / tearout",
    Rn: Math.min(tear, bear),
    f: F75,
    expr: `R_n = min(1.2 l_c t F_u, 2.4 d t F_u) = min(1.2 × ${lc.toFixed(3)} × ${t.toFixed(3)} × ${Fu}, 2.4 × ${d.toFixed(3)} × ${t.toFixed(3)} × ${Fu}) = ${Math.min(tear, bear).toFixed(2)} kip`,
    ref: "J3.10",
  };
}

/**
 * Bearing / tearout of a single vertical line of n bolts loaded parallel to the line:
 * the end bolt uses l_c = L_e − d_h / 2, the others l_c = s − d_h.
 */
export function boltLineBearing(n: number, d: number, s: number, Le: number, t: number, Fu: number): Limit {
  const dh = holeDia(d);
  const end = boltBearing(d, t, Fu, Le - dh / 2);
  const inner = boltBearing(d, t, Fu, s - dh);
  const Rn = end.Rn + (n - 1) * inner.Rn;
  return {
    name: "Bolt bearing / tearout (bolt line)",
    Rn,
    f: F75,
    expr: `end bolt ${end.Rn.toFixed(2)} kip (l_c = ${(Le - dh / 2).toFixed(3)} in) + ${n - 1} × ${inner.Rn.toFixed(2)} kip (l_c = ${(s - dh).toFixed(3)} in) = ${Rn.toFixed(2)} kip`,
    ref: "J3.10",
  };
}

export function shearYield(Agv: number, Fy: number): Limit {
  return {
    name: "Shear yielding",
    Rn: 0.6 * Fy * Agv,
    f: F100,
    expr: `R_n = 0.60 F_y A_gv = 0.60 × ${Fy} × ${Agv.toFixed(3)} = ${(0.6 * Fy * Agv).toFixed(2)} kip`,
    ref: "J4.2(a)",
  };
}

export function shearRupture(Anv: number, Fu: number): Limit {
  return {
    name: "Shear rupture",
    Rn: 0.6 * Fu * Anv,
    f: F75,
    expr: `R_n = 0.60 F_u A_nv = 0.60 × ${Fu} × ${Anv.toFixed(3)} = ${(0.6 * Fu * Anv).toFixed(2)} kip`,
    ref: "J4.2(b)",
  };
}

export function tensionYield(Ag: number, Fy: number): Limit {
  return {
    name: "Tensile yielding",
    Rn: Fy * Ag,
    f: F90,
    expr: `R_n = F_y A_g = ${Fy} × ${Ag.toFixed(3)} = ${(Fy * Ag).toFixed(2)} kip`,
    ref: "J4.1(a)",
  };
}

export function tensionRupture(Ae: number, Fu: number): Limit {
  return {
    name: "Tensile rupture",
    Rn: Fu * Ae,
    f: F75,
    expr: `R_n = F_u A_e = ${Fu} × ${Ae.toFixed(3)} = ${(Fu * Ae).toFixed(2)} kip`,
    ref: "J4.1(b)",
  };
}

/** Block shear (J4-5): R_n = 0.60 F_u A_nv + U_bs F_u A_nt ≤ 0.60 F_y A_gv + U_bs F_u A_nt. */
export function blockShear(Agv: number, Anv: number, Ant: number, Fy: number, Fu: number, Ubs = 1): Limit {
  const a = 0.6 * Fu * Anv + Ubs * Fu * Ant;
  const b = 0.6 * Fy * Agv + Ubs * Fu * Ant;
  return {
    name: "Block shear",
    Rn: Math.min(a, b),
    f: F75,
    expr: `R_n = min(0.60 F_u A_nv, 0.60 F_y A_gv) + U_bs F_u A_nt = min(${(0.6 * Fu * Anv).toFixed(2)}, ${(0.6 * Fy * Agv).toFixed(2)}) + ${(Ubs * Fu * Ant).toFixed(2)} = ${Math.min(a, b).toFixed(2)} kip (A_gv = ${Agv.toFixed(3)}, A_nv = ${Anv.toFixed(3)}, A_nt = ${Ant.toFixed(3)} in²)`,
    ref: "J4.3",
  };
}

/** Fillet weld, total length L (in) of size w (in): R_n = 0.60 F_EXX (1 + 0.5 sin^1.5 θ) × 0.707 w L. */
export function filletWeld(w: number, L: number, FEXX = 70, thetaDeg = 0): Limit {
  const kds = 1 + 0.5 * Math.sin((thetaDeg * Math.PI) / 180) ** 1.5;
  const Rn = 0.6 * FEXX * kds * 0.707 * w * L;
  return {
    name: "Fillet weld",
    Rn,
    f: F75,
    expr: `R_n = 0.60 F_EXX (1.0 + 0.50 sin^1.5 θ) × 0.707 w L = 0.60 × ${FEXX} × ${kds.toFixed(3)} × 0.707 × ${w.toFixed(4)} × ${L.toFixed(2)} = ${Rn.toFixed(2)} kip (θ = ${thetaDeg}°)`,
    ref: "J2.4, Eq. J2-4 / J2-5",
  };
}

/** Flexural yielding / rupture of a rectangular plate on its strong axis (AISC Manual Part 9). */
export function plateFlexure(t: number, L: number, Fy: number, Fu: number, holes: number, pitch: number, dh: number) {
  const Z = (t * L * L) / 4;
  const Znet = Z - t * dh * holeArmSum(holes, pitch);
  return {
    yield: {
      name: "Plate flexural yielding",
      Rn: Fy * Z,
      f: F90,
      expr: `M_n = F_y Z = ${Fy} × ${Z.toFixed(3)} = ${(Fy * Z).toFixed(2)} kip-in`,
      ref: "Manual Part 9, Eq. 9-3",
    } as Limit,
    rupture: {
      name: "Plate flexural rupture",
      Rn: Fu * Znet,
      f: F75,
      expr: `M_n = F_u Z_net = ${Fu} × ${Znet.toFixed(3)} = ${(Fu * Znet).toFixed(2)} kip-in`,
      ref: "Manual Part 9, Eq. 9-4",
    } as Limit,
  };
}

/** Σ|y_i| of a line of n holes at pitch s about its centre (in): Z_net = Z − t d_h Σ|y_i|. */
function holeArmSum(n: number, s: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs((i - (n - 1) / 2) * s);
  return sum;
}

/** Elastic method, one vertical line of n bolts at pitch s, shear P at eccentricity e: C = P / r_max. */
export function eccentricBoltLine(n: number, s: number, e: number) {
  const ys = Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * s);
  const Ip = ys.reduce((a, y) => a + y * y, 0);
  const ymax = Math.max(...ys.map(Math.abs));
  // per unit P: direct n⁻¹ vertical; moment e·P gives horizontal e·y_max / I_p
  const rv = 1 / n;
  const rh = Ip > 0 ? (e * ymax) / Ip : 0;
  const C = 1 / Math.hypot(rv, rh);
  return {
    C,
    Ip,
    ymax,
    expr: `I_p = Σy² = ${Ip.toFixed(2)} in²; r = P √((1/n)² + (e y_max / I_p)²) → C = ${C.toFixed(3)} (elastic method, e = ${e.toFixed(2)} in)`,
  };
}

/* ------------------------- concentrated forces on a W column ------------------------- */

export function flangeLocalBending(Fyf: number, tf: number): Limit {
  return {
    name: "Flange local bending",
    Rn: 6.25 * Fyf * tf * tf,
    f: F90,
    expr: `R_n = 6.25 F_yf t_f² = 6.25 × ${Fyf} × ${tf.toFixed(3)}² = ${(6.25 * Fyf * tf * tf).toFixed(2)} kip`,
    ref: "J10.1, Eq. J10-1",
  };
}

/** Web local yielding: interior (force > d from the member end) or at the end. */
export function webLocalYielding(Fyw: number, tw: number, k: number, lb: number, atEnd: boolean): Limit {
  const Rn = Fyw * tw * ((atEnd ? 2.5 : 5) * k + lb);
  return {
    name: "Web local yielding",
    Rn,
    f: F100,
    expr: `R_n = F_yw t_w (${atEnd ? "2.5" : "5"}k + l_b) = ${Fyw} × ${tw.toFixed(3)} × (${atEnd ? "2.5" : "5"} × ${k.toFixed(3)} + ${lb.toFixed(3)}) = ${Rn.toFixed(2)} kip`,
    ref: atEnd ? "J10.2, Eq. J10-3" : "J10.2, Eq. J10-2",
  };
}

/** Web crippling, force applied ≥ d/2 from the member end (J10-4). */
export function webCripplingInterior(tw: number, tf: number, d: number, lb: number, Fyw: number, E = 29000): Limit {
  const Rn = 0.8 * tw * tw * (1 + 3 * (lb / d) * (tw / tf) ** 1.5) * Math.sqrt((E * Fyw * tf) / tw);
  return {
    name: "Web crippling",
    Rn,
    f: F75,
    expr: `R_n = 0.80 t_w² [1 + 3(l_b/d)(t_w/t_f)^1.5] √(E F_yw t_f / t_w) = ${Rn.toFixed(2)} kip`,
    ref: "J10.3, Eq. J10-4",
  };
}

/** Panel zone web shear, frame stability not affected by panel deformation, P_r ≤ 0.4 P_c (J10-9). */
export function panelZoneShear(Fy: number, dc: number, tw: number): Limit {
  const Rn = 0.6 * Fy * dc * tw;
  return {
    name: "Panel zone web shear",
    Rn,
    f: F90,
    expr: `R_n = 0.60 F_y d_c t_w = 0.60 × ${Fy} × ${dc.toFixed(2)} × ${tw.toFixed(3)} = ${Rn.toFixed(2)} kip`,
    ref: "J10.6, Eq. J10-9",
  };
}

/** Concrete bearing under a plate (J8): P_p = 0.85 f'c A_1 √(A_2/A_1) ≤ 1.7 f'c A_1; φ = 0.65, Ω = 2.31. */
export function concreteBearing(fcKsi: number, A1: number, A2overA1 = 1): Limit {
  const r = Math.min(Math.sqrt(Math.max(A2overA1, 1)), 2);
  const Rn = 0.85 * fcKsi * A1 * r;
  return {
    name: "Concrete bearing",
    Rn,
    f: { phi: 0.65, omega: 2.31 },
    expr: `P_p = 0.85 f'c A_1 √(A_2/A_1) = 0.85 × ${fcKsi.toFixed(2)} × ${A1.toFixed(2)} × ${r.toFixed(3)} = ${Rn.toFixed(2)} kip`,
    ref: "J8, Eq. J8-2",
  };
}
