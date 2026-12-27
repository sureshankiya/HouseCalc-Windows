/**
 * Wind loads — ASCE 7 Ch. 26 velocity pressure, Ch. 28 Part 1 envelope
 * procedure (MWFRS, low-rise buildings) and Ch. 30 Part 1 wall components and
 * cladding (h ≤ 60 ft).
 *
 *  - Kz = 2.01 (z / zg)^(2/α) (7-16) or 2.41 (z / zg)^(2/α) (7-22), z ≥ 15 ft; Exposure B, Ch. 28,
 *    z < 30 ft: Kz = 0.70 (Table 26.10-1 note a)
 *  - ASCE 7-16: qz = 0.00256 Kz Kzt Kd Ke V²     (Eq. 26.10-1)
 *    ASCE 7-22: qz = 0.00256 Kz Kzt Ke V², p uses qh Kd (Eq. 26.10-1, 28.3-1)
 *  - MWFRS: p = qh [(GCpf) − (GCpi)] (Eq. 28.3-1); horizontal force from windward minus
 *    leeward surfaces (GCpi cancels), Fig. 28.3-1 Load Cases A and B; minimum 16 psf
 *    on walls and 8 psf on the roof vertical projection (§28.3.4)
 *  - MWFRS, Ch. 27 Part 1 directional procedure (option): p = q G Cp − qi (GCpi) (Eq. 27.3-1), G = 0.85
 *    (rigid, §26.11.1); windward wall Cp = 0.8 at qz, leeward wall Cp by L/B at qh, roof Cp
 *    (Fig. 27.3-1, wind normal to the ridge, θ ≥ 10°) windward — larger value — and leeward at qh;
 *    horizontal force = windward minus leeward (GCpi cancels); §27.1.5 minimum 16 / 8 psf
 *  - C&C walls: p = qh [(GCp) − (GCpi)], Fig. 30.3-1 zones 4 / 5, GCpi = ±0.18
 * Strength-level pressures (ASD combinations use 0.6W).
 */

import type { Asce7Edition } from "./snow";

export type Exposure = "B" | "C" | "D";

/** ASCE 7-16 Table 26.11-1 with Kz = 2.01 (z / zg)^(2/α); ASCE 7-22 Table 26.11-1 with Kz = 2.41 (z / zg)^(2/α). */
const EXPOSURE_CONST: Record<Asce7Edition, { c: number } & Record<Exposure, { alpha: number; zg: number }>> = {
  "ASCE 7-16": { c: 2.01, B: { alpha: 7.0, zg: 1200 }, C: { alpha: 9.5, zg: 900 }, D: { alpha: 11.5, zg: 700 } },
  "ASCE 7-22": { c: 2.41, B: { alpha: 7.5, zg: 3280 }, C: { alpha: 9.8, zg: 2460 }, D: { alpha: 11.5, zg: 1935 } },
};

export const KD_BUILDING = 0.85;

/** Velocity pressure exposure coefficient (Table 26.10-1 note: z < 15 ft taken as 15 ft). */
export function Kz(z: number, exposure: Exposure, mwfrsCh28 = false, edition: Asce7Edition = "ASCE 7-16"): number {
  const t = EXPOSURE_CONST[edition];
  const { alpha, zg } = t[exposure];
  const zz = Math.max(z, 15);
  const k = t.c * Math.pow(zz / zg, 2 / alpha);
  if (mwfrsCh28 && exposure === "B" && z < 30) return Math.max(k, 0.7);
  return k;
}

export interface VelocityPressure {
  edition: Asce7Edition;
  V: number;
  Kz: number;
  Kzt: number;
  Kd: number;
  Ke: number;
  /** qh as defined by the edition's Eq. 26.10-1, psf */
  q: number;
  /** pressure multiplier: qh·Kd for ASCE 7-22, qh for ASCE 7-16 (Kd inside qh) */
  qEff: number;
  expr: string;
}

export function velocityPressure(
  edition: Asce7Edition,
  V: number,
  z: number,
  exposure: Exposure,
  Kzt: number,
  Ke: number,
  mwfrsCh28: boolean,
): VelocityPressure {
  const kz = Kz(z, exposure, mwfrsCh28, edition);
  const Kd = KD_BUILDING;
  if (edition === "ASCE 7-16") {
    const q = 0.00256 * kz * Kzt * Kd * Ke * V * V;
    return {
      edition,
      V,
      Kz: kz,
      Kzt,
      Kd,
      Ke,
      q,
      qEff: q,
      expr: `qh = 0.00256 Kh Kzt Kd Ke V² = 0.00256 × ${kz.toFixed(3)} × ${Kzt.toFixed(2)} × ${Kd.toFixed(2)} × ${Ke.toFixed(2)} × ${V.toFixed(0)}²`,
    };
  }
  const q = 0.00256 * kz * Kzt * Ke * V * V;
  return {
    edition,
    V,
    Kz: kz,
    Kzt,
    Kd,
    Ke,
    q,
    qEff: q * Kd,
    expr: `qh = 0.00256 Kh Kzt Ke V² = 0.00256 × ${kz.toFixed(3)} × ${Kzt.toFixed(2)} × ${Ke.toFixed(2)} × ${V.toFixed(0)}²`,
  };
}

type ZoneA = "1" | "2" | "3" | "4" | "1E" | "2E" | "3E" | "4E";
type ZoneB = "1" | "2" | "3" | "4" | "5" | "6" | "1E" | "2E" | "3E" | "4E" | "5E" | "6E";

const CASE_A: Array<[number, Record<ZoneA, number>]> = [
  [0, { "1": 0.4, "2": -0.69, "3": -0.37, "4": -0.29, "1E": 0.61, "2E": -1.07, "3E": -0.53, "4E": -0.43 }],
  [5, { "1": 0.4, "2": -0.69, "3": -0.37, "4": -0.29, "1E": 0.61, "2E": -1.07, "3E": -0.53, "4E": -0.43 }],
  [20, { "1": 0.53, "2": -0.69, "3": -0.48, "4": -0.43, "1E": 0.8, "2E": -1.07, "3E": -0.69, "4E": -0.64 }],
  [30, { "1": 0.56, "2": 0.21, "3": -0.43, "4": -0.37, "1E": 0.69, "2E": 0.27, "3E": -0.53, "4E": -0.48 }],
  [45, { "1": 0.56, "2": 0.21, "3": -0.43, "4": -0.37, "1E": 0.69, "2E": 0.27, "3E": -0.53, "4E": -0.48 }],
  [90, { "1": 0.56, "2": 0.56, "3": -0.37, "4": -0.37, "1E": 0.69, "2E": 0.69, "3E": -0.48, "4E": -0.48 }],
];

export const CASE_B: Record<ZoneB, number> = {
  "1": -0.45,
  "2": -0.69,
  "3": -0.37,
  "4": -0.45,
  "5": 0.4,
  "6": -0.29,
  "1E": -0.48,
  "2E": -1.07,
  "3E": -0.53,
  "4E": -0.48,
  "5E": 0.61,
  "6E": -0.43,
};

/** Fig. 28.3-1 Load Case A GCpf at roof angle θ (deg), linear interpolation. */
export function gcpfCaseA(thetaDeg: number): Record<ZoneA, number> {
  const t = Math.min(Math.max(thetaDeg, 0), 90);
  for (let i = 1; i < CASE_A.length; i++) {
    const [t0, a] = CASE_A[i - 1];
    const [t1, b] = CASE_A[i];
    if (t <= t1) {
      const f = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
      const out = {} as Record<ZoneA, number>;
      for (const k of Object.keys(a) as ZoneA[]) out[k] = a[k] + f * (b[k] - a[k]);
      return out;
    }
  }
  return CASE_A[CASE_A.length - 1][1];
}

/** End-zone dimension a (Fig. 28.3-1 note 9): min(0.1 least dim, 0.4h) ≥ max(0.04 least dim, 3 ft). */
export function endZoneA(leastDim: number, h: number): number {
  return Math.max(Math.min(0.1 * leastDim, 0.4 * h), 0.04 * leastDim, 3);
}

export interface WindBand {
  /** face width normal to the wind, ft */
  width: number;
  /** tributary wall height in this band, ft */
  wallHeight: number;
  /** roof vertical projection in this band, ft (top level only) */
  roofHeight: number;
}

export interface WindForce {
  case: "A" | "B";
  /** net horizontal GCpf, interior and end zones (walls) */
  wallInt: number;
  wallEnd: number;
  roofInt: number;
  roofEnd: number;
  a: number;
  /** horizontal force, lb (strength level) */
  F: number;
  /** §28.3.4 (Ch. 28) / §27.1.5 (Ch. 27) minimum force, lb */
  Fmin: number;
  governs: "envelope" | "minimum";
  /** Ch. 27 directional procedure: coefficients and pressures used */
  directional?: {
    G: number;
    qz: number;
    qh: number;
    z: number;
    LB: number;
    hL: number;
    CpWall: { ww: number; lw: number };
    CpRoof?: { ww: number; lw: number };
    /** net horizontal pressures, psf: walls (qz G 0.8 − qh G Cp_lw), roof projection */
    pWall: number;
    pRoof: number;
  };
}

/** Fig. 27.3-1 leeward wall Cp by L/B (0–1: −0.5, 2: −0.3, ≥ 4: −0.2). */
export function leewardWallCp(LB: number): number {
  if (LB <= 1) return -0.5;
  if (LB <= 2) return -0.5 + 0.2 * (LB - 1);
  if (LB <= 4) return -0.3 + (0.1 * (LB - 2)) / 2;
  return -0.2;
}

// Fig. 27.3-1 roof, wind normal to ridge, θ ≥ 10°: windward (larger of the two values) and leeward Cp,
// by h/L (≤ 0.25, 0.5, ≥ 1.0); θ = 60° row: 0.01 θ
const ROOF_THETA = [10, 15, 20, 25, 30, 35, 45, 60];
const ROOF_WW: Record<string, number[]> = {
  "0.25": [-0.18, 0.0, 0.2, 0.3, 0.3, 0.4, 0.4, 0.6],
  "0.5": [-0.18, -0.18, 0.0, 0.2, 0.2, 0.3, 0.4, 0.6],
  "1": [-0.18, -0.18, -0.18, 0.0, 0.2, 0.2, 0.3, 0.6],
};
const ROOF_LW: Record<string, number[]> = {
  "0.25": [-0.3, -0.5, -0.6, -0.6, -0.6, -0.6, -0.6, -0.6],
  "0.5": [-0.5, -0.5, -0.6, -0.6, -0.6, -0.6, -0.6, -0.6],
  "1": [-0.7, -0.6, -0.6, -0.6, -0.6, -0.6, -0.6, -0.6],
};

const interp = (xs: number[], ys: number[], x: number) => {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++)
    if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
};

/** Fig. 27.3-1 roof Cp (θ ≥ 10°, wind normal to ridge), linear in θ and h/L. */
export function roofCp27(thetaDeg: number, hL: number): { ww: number; lw: number } {
  const t = Math.min(Math.max(thetaDeg, 10), 60);
  const row = (tab: Record<string, number[]>) => {
    const at = (k: string) => interp(ROOF_THETA, tab[k], t);
    return interp([0.25, 0.5, 1], [at("0.25"), at("0.5"), at("1")], hL);
  };
  return { ww: row(ROOF_WW), lw: row(ROOF_LW) };
}

export const G_RIGID = 0.85;

/**
 * Horizontal MWFRS force on a band by the Ch. 27 directional procedure, strength level.
 * qzEff / qhEff: pressure multipliers (qz Kd / qh Kd for ASCE 7-22) at the band top and at h.
 * L = plan dimension parallel to the wind; band.width = B, normal to the wind.
 */
export function directionalBandForce(
  qzEff: number,
  qhEff: number,
  z: number,
  band: WindBand,
  thetaDeg: number,
  transverse: boolean,
  L: number,
  h: number,
): WindForce {
  const G = G_RIGID;
  const LB = L / band.width;
  const hL = h / L;
  const lw = leewardWallCp(LB);
  const pWall = G * (qzEff * 0.8 - qhEff * lw);
  const roofCp = transverse && thetaDeg >= 10 ? roofCp27(thetaDeg, hL) : undefined;
  const pRoof = roofCp ? G * qhEff * (roofCp.ww - roofCp.lw) : 0;
  // wind parallel to the ridge: the gable-end triangle (band.roofHeight) acts as end wall
  const wallH = transverse ? band.wallHeight : band.wallHeight + band.roofHeight;
  const F = pWall * wallH * band.width + (transverse ? pRoof * band.roofHeight * band.width : 0);
  const Fmin = transverse
    ? 16 * band.wallHeight * band.width + 8 * band.roofHeight * band.width
    : 16 * (band.wallHeight + band.roofHeight) * band.width;
  return {
    case: transverse ? "A" : "B",
    wallInt: 0,
    wallEnd: 0,
    roofInt: 0,
    roofEnd: 0,
    a: 0,
    F: Math.max(F, 0),
    Fmin,
    governs: F >= Fmin ? "envelope" : "minimum",
    directional: {
      G,
      qz: qzEff,
      qh: qhEff,
      z,
      LB,
      hL,
      CpWall: { ww: 0.8, lw },
      CpRoof: roofCp,
      pWall,
      pRoof,
    },
  };
}

/**
 * Horizontal MWFRS force on a band of the building, strength level.
 * transverse = wind normal to the ridge (Load Case A); otherwise Load Case B
 * (wind parallel to the ridge; roof planes carry no horizontal component).
 */
export function mwfrsBandForce(
  qEff: number,
  band: WindBand,
  thetaDeg: number,
  transverse: boolean,
  a: number,
): WindForce {
  const end = Math.min(2 * a, band.width);
  const rest = Math.max(0, band.width - end);
  let wallInt: number;
  let wallEnd: number;
  let roofInt = 0;
  let roofEnd = 0;
  if (transverse) {
    const g = gcpfCaseA(thetaDeg);
    wallInt = g["1"] - g["4"];
    wallEnd = g["1E"] - g["4E"];
    roofInt = g["2"] - g["3"];
    roofEnd = g["2E"] - g["3E"];
  } else {
    wallInt = CASE_B["5"] - CASE_B["6"];
    wallEnd = CASE_B["5E"] - CASE_B["6E"];
  }
  // Load Case B: the gable-end / hip-end triangle (band.roofHeight = equivalent height) acts as end wall
  const wallH = transverse ? band.wallHeight : band.wallHeight + band.roofHeight;
  const walls = qEff * wallH * (wallEnd * end + wallInt * rest);
  // the total shear is not less than that without the wind on the roof (Fig. 28.3-1 notes)
  const roof = transverse ? Math.max(0, qEff * band.roofHeight * (roofEnd * end + roofInt * rest)) : 0;
  const F = walls + roof;
  const Fmin = transverse
    ? 16 * band.wallHeight * band.width + 8 * band.roofHeight * band.width
    : 16 * (band.wallHeight + band.roofHeight) * band.width;
  return {
    case: transverse ? "A" : "B",
    wallInt,
    wallEnd,
    roofInt,
    roofEnd,
    a,
    F: Math.max(F, 0),
    Fmin,
    governs: F >= Fmin ? "envelope" : "minimum",
  };
}

/** Fig. 30.3-1 wall GCp (zones 4 / 5) for effective wind area A (ft²); 10 % reduction for θ ≤ 10°. */
export function wallGCp(A: number, zone: 4 | 5, thetaDeg: number): { pos: number; neg: number } {
  const lerp = (a10: number, a500: number) => {
    if (A <= 10) return a10;
    if (A >= 500) return a500;
    return a10 + ((a500 - a10) * Math.log10(A / 10)) / Math.log10(50);
  };
  const red = thetaDeg <= 10 ? 0.9 : 1;
  const pos = lerp(1.0, 0.7) * red;
  const neg = (zone === 4 ? lerp(-1.1, -0.8) : lerp(-1.4, -0.8)) * red;
  return { pos, neg };
}

export const GCPI_ENCLOSED = 0.18;
/** Table 26.13-1: enclosed ±0.18, partially enclosed ±0.55. */
export const GCPI = { enclosed: 0.18, partial: 0.55 } as const;
/** §30.2.2 minimum C&C pressure, psf (either direction). */
export const CC_MIN = 16;

const logLerp = (A: number, A1: number, v1: number, A2: number, v2: number) =>
  A <= A1 ? v1 : A >= A2 ? v2 : v1 + ((v2 - v1) * Math.log10(A / A1)) / Math.log10(A2 / A1);

/** ASCE 7-16 splits zones 2 and 3 of a pitched roof by edge: e eave, n gable end, r ridge or hip; 2' and 3': one slope */
export type RoofZone = "1'" | "1" | "2" | "2'" | "2e" | "2n" | "2r" | "3" | "3'" | "3e" | "3r";
/** mono: one slope */
export type RoofShape = "gable" | "hip" | "mono";

/** [A1, GCp at A ≤ A1, A2, GCp at A ≥ A2], log-linear between */
type Curve = [number, number, number, number];
interface RoofFigure {
  fig: string;
  /** roof overhang figure, where it is another one */
  ohFig?: string;
  pos: Curve;
  neg: Partial<Record<RoofZone, Curve>>;
  /** overhang: top and bottom surface together (ASCE 7-22 above 7°: roof plus adjacent wall instead) */
  overhang?: Partial<Record<RoofZone, Curve>>;
}
type Slope = "low" | "20" | "27" | "45";

const LOW: RoofFigure = {
  fig: "30.3-2A",
  pos: [10, 0.3, 100, 0.2],
  neg: {
    "1'": [100, -0.9, 1000, -0.4],
    "1": [10, -1.7, 500, -1.0],
    "2": [10, -2.3, 500, -1.4],
    "3": [10, -3.2, 500, -1.4],
  },
  overhang: {
    "1'": [100, -1.7, 500, -1.1],
    "1": [100, -1.7, 500, -1.1],
    "2": [10, -2.3, 500, -1.1],
    "3": [10, -3.2, 500, -1.1],
  },
};
const same = <Z extends RoofZone>(zones: Z[], c: Curve) =>
  Object.fromEntries(zones.map((z) => [z, c])) as Partial<Record<RoofZone, Curve>>;

/**
 * ASCE 7-16 Fig. 30.3-2B to 2I, h ≤ 60 ft. Curves read from the figures and matched to 2021 IRC Table R301.2.1(1).
 * Hip roofs 7° to 20° use the h/B ≥ 0.8 curves (the larger ones), as the IRC table does.
 */
const ROOF_16: Record<"gable" | "hip", Record<Exclude<Slope, "low">, RoofFigure>> = {
  gable: {
    "20": {
      fig: "30.3-2B",
      pos: [2, 0.7, 100, 0.3],
      neg: {
        ...same(["1", "2e"], [20, -2.0, 100, -0.5]),
        ...same(["2n", "2r", "3e"], [10, -3.0, 250, -1.0]),
        "3r": [10, -3.6, 100, -1.8],
      },
      overhang: {
        ...same(["1", "2e"], [20, -2.5, 100, -1.5]),
        ...same(["2n", "2r"], [10, -3.5, 250, -2.0]),
        "3e": [10, -4.1, 250, -1.5],
        "3r": [10, -4.7, 100, -2.3],
      },
    },
    "27": {
      fig: "30.3-2C",
      pos: [2, 0.7, 100, 0.3],
      neg: {
        ...same(["1", "2e"], [20, -1.5, 300, -0.8]),
        ...same(["2n", "2r", "3e"], [10, -2.5, 150, -1.2]),
        "3r": [4.5, -3.6, 50, -1.8],
      },
      overhang: {
        ...same(["1", "2e"], [20, -2.0, 350, -1.8]),
        ...same(["2n", "2r"], [10, -3.0, 150, -2.2]),
        "3e": [10, -3.6, 150, -1.7],
        "3r": [4.5, -4.7, 50, -2.4],
      },
    },
    "45": {
      fig: "30.3-2D",
      pos: [10, 0.9, 100, 0.5],
      neg: {
        ...same(["1", "2e", "2r"], [10, -1.8, 100, -0.8]),
        ...same(["2n", "3r"], [10, -2.0, 200, -1.0]),
        "3e": [2, -3.2, 300, -1.0],
      },
      overhang: {
        ...same(["1", "2e", "2r"], [10, -2.6, 100, -1.6]),
        ...same(["2n", "3r"], [10, -2.8, 200, -1.8]),
        "3e": [2, -4.0, 300, -1.8],
      },
    },
  },
  hip: {
    "20": {
      fig: "30.3-2E",
      ohFig: "30.3-2F",
      pos: [10, 0.7, 100, 0.3],
      neg: {
        "1": [20, -1.8, 100, -1.0],
        "2r": [10, -2.4, 200, -1.3],
        ...same(["2e", "3"], [10, -2.6, 200, -1.4]),
      },
      overhang: {
        "1": [20, -2.3, 100, -2.0],
        ...same(["2e", "2r"], [10, -3.1, 200, -2.4]),
        "3": [10, -3.7, 200, -1.9],
      },
    },
    "27": {
      fig: "30.3-2G",
      pos: [10, 0.7, 100, 0.3],
      neg: { "1": [10, -1.4, 100, -0.8], ...same(["2e", "2r", "3"], [10, -2.0, 200, -1.0]) },
      overhang: {
        "1": [10, -1.9, 200, -1.8],
        ...same(["2e", "2r"], [10, -2.5, 200, -2.0]),
        "3": [7, -3.1, 200, -1.5],
      },
    },
    "45": {
      fig: "30.3-2H",
      ohFig: "30.3-2I",
      pos: [2, 0.9, 100, 0.3],
      neg: {
        "1": [10, -1.5, 200, -0.7],
        "2e": [2, -2.8, 55, -0.8],
        "2r": [6, -2.7, 100, -1.0],
        "3": [3.2, -3.6, 50, -1.0],
      },
      overhang: {
        "1": [10, -2.3, 200, -1.5],
        "2e": [2, -3.6, 55, -1.6],
        "2r": [6, -3.5, 100, -1.8],
        "3": [3.2, -4.4, 50, -1.8],
      },
    },
  },
};

/** ASCE 7-22 Fig. 30.3-2B to 2G, h ≤ 60 ft: three zones. Curves matched to 2024 IRC Table R301.2.1(1). */
const ROOF_22: typeof ROOF_16 = {
  gable: {
    "20": {
      fig: "30.3-2B",
      pos: [10, 0.6, 200, 0.3],
      neg: { "1": [10, -2.0, 300, -0.5], "2": [10, -2.7, 200, -1.0], "3": [10, -3.6, 100, -1.8] },
    },
    "27": {
      fig: "30.3-2C",
      pos: [10, 0.6, 200, 0.3],
      neg: { "1": [10, -1.5, 200, -0.8], "2": [10, -2.5, 100, -1.2], "3": [10, -3.0, 100, -1.4] },
    },
    "45": {
      fig: "30.3-2D",
      pos: [10, 0.9, 200, 0.5],
      neg: { "1": [10, -1.8, 100, -0.8], "2": [10, -2.0, 200, -1.0], "3": [10, -2.5, 200, -1.0] },
    },
  },
  hip: {
    "20": {
      fig: "30.3-2E",
      pos: [10, 0.7, 100, 0.3],
      neg: { "1": [10, -1.8, 200, -0.8], "2": [10, -2.4, 200, -1.3], "3": [10, -2.6, 200, -1.4] },
    },
    "27": {
      fig: "30.3-2F",
      pos: [10, 0.7, 100, 0.3],
      neg: { "1": [10, -1.4, 100, -0.8], ...same(["2", "3"], [10, -2.0, 100, -1.0]) },
    },
    "45": {
      fig: "30.3-2G",
      pos: [10, 0.7, 100, 0.3],
      neg: { "1": [10, -1.5, 100, -0.7], "2": [10, -1.8, 100, -0.8], "3": [10, -2.4, 100, -1.0] },
    },
  },
};

/** One slope, h ≤ 60 ft: Fig. 30.3-5A (3° to 10°) and 30.3-5B (10° to 30°), the same curves in ASCE 7-16 and 7-22. */
const MONO_10: RoofFigure = {
  fig: "30.3-5A",
  pos: [10, 0.3, 100, 0.2],
  neg: {
    "1": [10, -1.1, 100, -1.1],
    "2": [10, -1.3, 100, -1.2],
    "2'": [10, -1.6, 100, -1.5],
    "3": [10, -1.8, 100, -1.2],
    "3'": [10, -2.6, 100, -1.6],
  },
};
const MONO_30: RoofFigure = {
  fig: "30.3-5B",
  pos: [10, 0.4, 100, 0.3],
  neg: { "1": [10, -1.3, 100, -1.1], "2": [10, -1.6, 100, -1.2], "3": [10, -2.9, 100, -2.0] },
};

/** steepest roof of the figures, degrees */
const MAX_SLOPE: Record<RoofShape, number> = { gable: 45, hip: 45, mono: 30 };

/** Between 27° and 45° a hip roof takes the larger of the 20°–27° and 45° curves (the standard interpolates). */
function roofFigures(asce7: Asce7Edition, shape: RoofShape, thetaDeg: number): RoofFigure[] {
  if (shape === "mono" && thetaDeg > 3) {
    if (thetaDeg > MAX_SLOPE.mono + 0.01)
      throw new Error(
        `Roof wind: ASCE 7 Fig. 30.3-5 stops at 30° for a single-slope roof; this roof is ${thetaDeg.toFixed(1)}°. Type the pressure instead`,
      );
    return [thetaDeg <= 10 ? MONO_10 : MONO_30];
  }
  if (thetaDeg <= 7) return [LOW];
  if (thetaDeg > 45.01)
    throw new Error(
      `Roof wind: ASCE 7 Fig. 30.3-2 stops at 45° (12:12); this roof is ${thetaDeg.toFixed(1)}°. Type the pressure instead`,
    );
  const f = (asce7 === "ASCE 7-22" ? ROOF_22 : ROOF_16)[shape === "hip" ? "hip" : "gable"];
  if (thetaDeg <= 20) return [f["20"]];
  if (thetaDeg <= 27) return [f["27"]];
  return shape === "hip" && thetaDeg < 44.99 ? [f["27"], f["45"]] : [f["45"]];
}

/** Most negative GCp of a zone; plain 2 or 3 covers the lettered zones of ASCE 7-16, and 1' is 1 above 7°. */
function negGCp(figs: RoofFigure[], zone: RoofZone, A: number, overhang = false): number {
  return Math.min(
    ...figs.flatMap((f) => {
      const t = (overhang && f.overhang) || f.neg;
      const own = t[zone] ?? (zone === "1'" ? t["1"] : undefined);
      const curves = own ? [own] : (Object.keys(t) as RoofZone[]).filter((z) => z[0] === zone).map((z) => t[z]!);
      return curves.map((c) => logLerp(A, ...c));
    }),
  );
}

export interface RoofBasis {
  asce7: Asce7Edition;
  shape: RoofShape;
}
const GABLE_22: RoofBasis = { asce7: "ASCE 7-22", shape: "gable" };

/** ASCE 7 Fig. 30.3-2 and 30.3-5 roof GCp for effective wind area A (ft²), h ≤ 60 ft. */
export function roofGCp(A: number, zone: RoofZone, thetaDeg: number, roof = GABLE_22): { pos: number; neg: number } {
  const figs = roofFigures(roof.asce7, roof.shape, thetaDeg);
  return { pos: Math.max(...figs.map((f) => logLerp(A, ...f.pos))), neg: negGCp(figs, zone, A) };
}

/** p = q_h K_d [(GCp) − (GCpi)] for a wall (4, 5) or roof zone, both directions, with the 16 psf minimum (§30.2.2). */
export function ccPressure(
  qEff: number,
  A: number,
  zone: 4 | 5 | RoofZone,
  thetaDeg: number,
  GCpi = GCPI_ENCLOSED,
  roof = GABLE_22,
) {
  const g = zone === 4 || zone === 5 ? wallGCp(A, zone, thetaDeg) : roofGCp(A, zone, thetaDeg, roof);
  const pPos = Math.max(qEff * (g.pos + GCpi), CC_MIN);
  const pNeg = Math.max(qEff * (-g.neg + GCpi), CC_MIN);
  return { ...g, GCpi, pPos, pNeg, p: Math.max(pPos, pNeg) };
}

/** Net C&C wall pressure magnitude (strength level), psf. */
export function wallCCPressure(qEff: number, A: number, zone: 4 | 5, thetaDeg: number, GCpi = GCPI_ENCLOSED) {
  return ccPressure(qEff, A, zone, thetaDeg, GCpi);
}

/** Roof zones of the figures for this roof (none above their steepest slope). */
function roofZones(roof: RoofBasis, thetaDeg: number): RoofZone[] {
  return thetaDeg > MAX_SLOPE[roof.shape] + 0.01
    ? []
    : (Object.keys(roofFigures(roof.asce7, roof.shape, thetaDeg)[0].neg) as RoofZone[]);
}

/** C&C pressures for every wall and roof zone at one effective wind area (S-0 table). */
export function ccTable(qEff: number, A: number, thetaDeg: number, GCpi = GCPI_ENCLOSED, roof = GABLE_22) {
  const zones: Array<4 | 5 | RoofZone> = [4, 5, ...roofZones(roof, thetaDeg)];
  return zones.map((zone) => ({
    zone,
    surface: zone === 4 || zone === 5 ? ("wall" as const) : ("roof" as const),
    ...ccPressure(qEff, A, zone, thetaDeg, GCpi, roof),
  }));
}

// ---------------------------------------------------------------- wind along a rafter or truss top chord

/** where the member sits: "End" = at a gable end or beside a hip, which covers every member of the roof */
export type RoofWindAt = "gableEnd" | "gable" | "hipEnd" | "hip";
export const ROOF_WIND_AT: Record<RoofWindAt, string> = {
  gableEnd: "Gable roof: every rafter, gable ends included",
  gable: "Gable roof: only away from the gable ends",
  hipEnd: "Hip roof: every rafter, next to the hips included",
  hip: "Hip roof: only away from the hips",
};
/** the same on a roof of one slope */
export const MONO_WIND_AT = {
  gableEnd: "Single slope: every rafter, side edges included",
  gable: "Single slope: only away from the side edges",
};
const atEnd = (at: RoofWindAt) => at === "gableEnd" || at === "hipEnd";
export const monoWindAt = (at: RoofWindAt) => (atEnd(at) ? "gableEnd" : "gable");

/** the choice for a new rafter that covers its whole roof; none for a single slope over 30°, whose pressure is typed */
export const roofWindOf = (rise: number, roof?: "gable" | "hip" | "shed"): RoofWindAt | undefined =>
  roof === "hip"
    ? "hipEnd"
    : roof === "shed" && Math.atan(rise / 12) > (MAX_SLOPE.mono * Math.PI) / 180
      ? undefined
      : "gableEnd";

/** eave, field and ridge (one slope: low edge, field and high edge) zones met going up (Fig. 30.3-2 and 30.3-5 plans) */
function zonesAlong(
  asce7: Asce7Edition,
  thetaDeg: number,
  at: RoofWindAt,
  mono = false,
): [RoofZone, RoofZone, RoofZone] {
  const end = atEnd(at);
  if (mono && thetaDeg > 10) return end ? ["2", "2", "3"] : ["2", "1", "2"];
  if (mono && thetaDeg > 3) return end ? ["3", "2'", "3'"] : ["2", "1", "2'"];
  if (mono) return end ? ["3", "2", "3"] : ["2", "1", "2"];
  if (thetaDeg <= 7) return end ? ["3", "2", "2"] : ["2", "1", "1"];
  const hip = at === "hip" || at === "hipEnd";
  if (asce7 === "ASCE 7-22") {
    if (hip) return end ? ["3", "2", "2"] : ["3", "1", "2"];
    if (thetaDeg <= 27) return end ? ["2", "2", "3"] : ["1", "1", "2"];
    return end ? ["3", "2", "2"] : ["1", "1", "1"];
  }
  if (hip) return end ? ["3", "2r", "2r"] : ["2e", "1", "2r"];
  return end ? ["3e", "2n", "3r"] : ["2e", "1", "2r"];
}

export interface RoofWindPart {
  /** horizontal distance from the edge of the overhang, ft */
  x1: number;
  x2: number;
  zone: RoofZone;
  overhang: boolean;
  /** net coefficient (overhang: top and bottom surface together) */
  GCp: number;
  /** uplift normal to the roof, strength level, psf */
  p: number;
}

export interface RoofWind {
  /** effective wind area, ft² */
  A: number;
  /** width of the eave and ridge zones, ft (a, or 0.6h up to 7°) */
  width: number;
  /** width of the zone at the high edge of a single slope, ft */
  topWidth: number;
  figure: string;
  GCpi: number;
  /** wall GCp on the underside, within the overhang values (ASCE 7-22 without an overhang curve; the curves include it) */
  soffit: number;
  up: RoofWindPart[];
  down: { GCp: number; p: number };
}

/**
 * C&C wind on a rafter or on half a truss, from the edge of the overhang up to the ridge: p = q_h K_d [(GCp) − (GCpi)]
 * ≥ 16 psf by zone. Overhangs: the overhang curves (ASCE 7-16, and up to 7°), else roof plus adjacent wall (ASCE 7-22).
 * mono: one slope, whose high end is an edge too. Its figures have no overhang curve: ASCE 7-16 §30.9 sends its
 * overhang to Fig. 30.3-2 with the zones of that figure.
 */
export function roofWind(
  site: { qEff: number; h: number; a?: number; GCpi?: number },
  asce7: Asce7Edition,
  position: RoofWindAt,
  o: { thetaDeg: number; A: number; run: number; overhang: number; mono?: boolean },
): RoofWind {
  const { thetaDeg, A } = o;
  const at = o.mono ? monoWindAt(position) : position;
  if (site.h > 60)
    throw new Error("Roof wind: ASCE 7 §30.3 covers mean roof heights up to 60 ft. Type the pressure instead");
  const a = site.a ?? Math.max(0.4 * site.h, 3);
  /** figures, zones and widths of the edge zones, of the roof or of an overhang with figures of its own */
  const plan = (mono: boolean) => {
    const shape = mono ? "mono" : at === "hip" || at === "hipEnd" ? "hip" : "gable";
    const sloped = mono && thetaDeg > 3;
    const w = thetaDeg <= 7 && !sloped ? 0.6 * site.h : a;
    return {
      figs: roofFigures(asce7, shape, thetaDeg),
      zones: zonesAlong(asce7, thetaDeg, at, mono),
      width: sloped && thetaDeg <= 10 && atEnd(at) ? 2 * a : w,
      topWidth: sloped ? 2 * a : w,
    };
  };
  const roof = plan(!!o.mono);
  const eaves = o.mono && asce7 === "ASCE 7-16" ? plan(thetaDeg <= 3) : roof;
  const GCpi = site.GCpi ?? GCPI_ENCLOSED;
  const { figs, width, topWidth } = roof;
  const total = o.overhang + o.run;
  const soffit = eaves.figs[0].overhang ? 0 : wallGCp(A, 4, thetaDeg).pos;
  const cuts = [0, o.overhang, width, total - topWidth, total, ...(eaves.width < o.overhang ? [eaves.width] : [])]
    .filter((x) => x >= 0 && x <= total)
    .sort((x, y) => x - y);
  const up: RoofWindPart[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [x1, x2] = [cuts[i - 1], cuts[i]];
    if (x2 - x1 < 1e-6) continue;
    const m = (x1 + x2) / 2;
    const overhang = m < o.overhang;
    const on = overhang ? eaves : roof;
    const [eave, field, ridge] = on.zones;
    const here = [...(m < on.width ? [eave] : []), ...(m > total - on.topWidth ? [ridge] : [])];
    const [zone, GCp] = (here.length ? here : [field])
      .map((z): [RoofZone, number] => [z, negGCp(on.figs, z, A, overhang) - (overhang ? soffit : 0)])
      .reduce((a, b) => (b[1] < a[1] ? b : a));
    const last = up[up.length - 1];
    if (last && last.zone === zone && last.overhang === overhang) last.x2 = x2;
    else up.push({ x1, x2, zone, overhang, GCp, p: Math.max(site.qEff * (GCpi - GCp), CC_MIN) });
  }
  const pos = Math.max(...[...figs, ...(o.overhang > 0 ? eaves.figs : [])].map((f) => logLerp(A, ...f.pos)));
  const oh = o.overhang > 0 ? eaves.figs.map((f) => f.ohFig ?? f.fig) : [];
  return {
    A,
    width,
    topWidth,
    figure: `${asce7} Fig. ${[...new Set([...figs.map((f) => f.fig), ...oh])].join(", ")}`,
    GCpi,
    soffit: o.overhang > 0 ? soffit : 0,
    up,
    down: { GCp: pos, p: Math.max(site.qEff * (pos + GCpi), CC_MIN) },
  };
}

/** Mean uplift over x1..x2 (horizontal ft from the edge of the overhang), psf. */
export function meanUplift(w: RoofWind, x1: number, x2: number): number {
  const sum = w.up.reduce((s, k) => s + k.p * Math.max(0, Math.min(k.x2, x2) - Math.max(k.x1, x1)), 0);
  return sum / Math.max(x2 - x1, 1e-9);
}
