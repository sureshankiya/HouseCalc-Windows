/**
 * SW-# — segmented wood shear walls (SDPWS-2021 §4.3, NDS-ASD), one full-height
 * segment per wall, with demand taken from the lateral analysis (the wall's
 * share of its wall line) — never entered directly (plan §2B Q1).
 *
 * Checks:
 *  - unit shear vs v_s / 2.0 (seismic) and v_w / 2.0 (wind), aspect-ratio factor
 *    1.25 − 0.125 h/b_s for WSP walls with h/b_s > 2 (SDPWS-2021 4.3.3.2), or 2 b_s / h where the line
 *    force is shared by capacity between different walls (4.3.5.5.1 exception 1); two-sided walls:
 *    same material added, dissimilar materials max(2 × smaller, larger) (4.3.5.4)
 *  - framing of a lower specific gravity, 10d nails with a hold-down on the end post (Table 4.3A footnotes 3, 10)
 *  - aspect ratio limit (Table 4.3.3)
 *  - chord forces: overturning T and C for every ASCE 7 §2.4 lateral combination;
 *    end-post tension (NDS 3.8, net area) and compression with C_P (NDS 3.7)
 *  - hold-down device (catalogue allowable tension) incl. uplift from a wall stacked above
 *  - hold-down anchor in concrete, strength level (ACI 318-19 Ch. 17), seismic Ω0 option
 *  - sill anchor bolts: NDS 12.3 bolt in the sill, ACI 318 breakout parallel to the edge
 *  - FTAO walls (one opening, SDPWS 4.3.2.2, rational analysis by the Diekmann method):
 *    pier unit shear v_p = V / (L1 + L2); hold-down H = V h / L; unit shear above and below the
 *    opening v_ab = H / (h_a + h_b); strap force at the opening corners F = (v_p − v) L_i;
 *    pier aspect h_o / L_i ≤ 3.5 and L_i ≥ 2 ft; aspect factor on the piers
 *  - perforated shear walls (SDPWS-2021 4.3.2.3): C_o = A_wall / (3 A_o + A_fhs) ≤ 1 (Eq. 4.3-6);
 *    v_max = V / (C_o Σb_i) (Eq. 4.3-9) and chords T = C = V h / (C_o Σb_i) (Eq. 4.3-8), Σb_i with the
 *    segments over 2:1 multiplied by 2 b_i / h (4.3.3.4); uplift between hold-downs t = v_max
 *    (4.3.6.4.2.1); nominal shear limit (4.3.2.3(4)); deflection with v_max and b = Σb_i (4.3.4.2)
 *  - seismic drift: SDPWS Eq. 4.3-1 δ_sw at strength level, δ_x = C_d δ_xe / I_e (ASCE 7
 *    Eq. 12.8-15) vs Δ_a (Table 12.12-1); wind deflection at a service factor
 */

import { asdCombinations, combine, type Combination } from "../core/combos";
import { fmt, fmtFtIn, fmtInFraction as fmtInFrac } from "../core/fmt";
import { loadVector, type LoadVector } from "../core/loads";
import { fromDefault, fromOverride, type AssumptionEntry } from "../core/provenance";
import {
  ANCHOR_STEELS,
  anchorShearParallel,
  anchorTension,
  boltInConcrete,
  type ConcreteTension,
} from "../design/anchors";
import { designColumn, type ColumnResult } from "../design/column";
import { governingCheck, resolveWood, type Check, type ResolvedWood } from "../design/wood";
import { aspectFactor, gravityFactor, panel1532Shear, sideValues, type SheathingRow } from "../data/sdpws";
import { defaultHardware, holdownRow, spfHf, type HardwareItem, type HoldownPost } from "../data/hardware";
import type { Grade, Species } from "../data/sawn";
import { SPECIFIC_GRAVITY } from "../data/sawn";
import { ndsOf, resolveDead, type DeadRef, type DesignContext, type LoadLine, asce7Of } from "./common";
import type { MemberResultBase } from "./types";

export interface ShearWallSide {
  key: string;
  /** panel edge nail spacing, in */
  spacing: number;
  /** 3/8 or 7/16 in. panels: use the 15/32 in. shear values (SDPWS Table 4.3A footnote; studs ≤ 16 in. o.c. or panels across studs) */
  panel1532?: boolean;
  /** nominal values entered over the table (override, flagged) */
  vsOverride?: number;
  GaOverride?: number;
}

export interface SillAnchor {
  /** framing: sole plate on wood floor framing (upper story); no anchor check here */
  type: "cast-in" | "post-installed" | "framing";
  d: number;
  /** spacing, in */
  spacing: number;
  /** embedment, in */
  embed: number;
  /** edge distance to the concrete edge (perpendicular to the wall), in */
  edge: number;
  /** post-installed anchors: allowable shear per anchor (ASD, from the ESR), lb */
  allowShear?: number;
  label?: string;
}

export interface HoldownAnchor {
  d: number;
  steel: string;
  hef: number;
  edges: [number, number, number, number];
  /** square bearing plate side, in (A_brg = side² − hole) */
  plate: number;
  cracked: boolean;
  omega: boolean;
  /** in place of Ω0 in SDC C to F: another option of ACI 318-19 17.10.5.3 (a), (b) or (c), and the reason */
  omegaAlt?: { clause: "a" | "b" | "c"; reason: string };
  /** hooked vertical bars beside the anchor, in place of concrete breakout (ACI 318-19 17.5.2.1) */
  reinf?: { bar: string; n: number; s: number; clrTop: number };
}

export interface ContinuousRod {
  /** rod diameter, in */
  d: number;
  /** rod steel (ANCHOR_STEELS label) */
  steel: string;
  /** bearing plate on the top plates, in (width across the wall, length along it) */
  plate: { w: number; l: number };
  /** take-up / shrinkage-compensating device deflection at its rated load, in (manufacturer) */
  takeUp: number;
  /** wood shrinkage between bearing plates in this story, in */
  shrinkage: number;
}

/** UNC threads per inch by diameter (ASME B1.1), for the tensile stress area. */
const UNC_TPI: Record<string, number> = {
  "0.5": 13,
  "0.625": 11,
  "0.75": 10,
  "0.875": 9,
  "1": 8,
  "1.125": 7,
  "1.25": 7,
};

/** Tensile stress area A_t = 0.7854 (d − 0.9743 / n)², in². */
export function rodTensileArea(d: number): number {
  const n = UNC_TPI[String(d)];
  if (!n) throw new Error(`Rod diameter ${d} in.: use 1/2 to 1-1/4 in.`);
  return 0.7854 * (d - 0.9743 / n) ** 2;
}

/** ICC-ES AC316 displacement limit for continuous rod systems, in per story (rod + device + shrinkage) */
export const ROD_STORY_LIMIT = 0.2;

export interface ShearWallInput {
  id: string;
  mark: string;
  description: string;
  lineId: string;
  /** segment length b_s, ft */
  b: number;
  /** wall height (plate height), ft */
  h: number;
  sides: ShearWallSide[];
  stud: { species: Species; grade: Grade; size: string; spacing: number };
  /** outside: thickness of studs beyond the end post at each end, in */
  endPost: { size: string; plies: number; holeDia: number; outside?: number };
  /** gravity on top of the wall, plf, by type (entered or from links) */
  top: { D: number; L: number; Lr: number; S: number };
  self: DeadRef;
  overturning: "full" | "endpost";
  holdownId?: string;
  upliftFrom?: string;
  sill: SillAnchor;
  sillSize: string;
  /** sill plate species under the end post (bearing); default Hem-Fir */
  sillSpecies?: Species;
  holdownAnchor?: HoldownAnchor;
  /** continuous rod tie-down at each end in place of a hold-down device (multi-story) */
  rod?: ContinuousRod;
  /** vertical anchor stiffness k_a, lb/in, when no hold-down device is selected */
  ka?: number;
  windService: { factor: number; limitN: number };
  /** force transfer around one opening (FTAO): pier lengths and opening, ft; strap from the hardware list */
  opening?: { L1: number; Lo: number; L2: number; ha: number; hb: number; strapId?: string };
  /** perforated shear wall: full-height segments (one at each end) with the openings between them, ft */
  perforated?: { segments: number[]; openings: Array<{ width: number; height: number }> };
}

export interface PswResult {
  /** f: 2 L / h over 2:1 (4.3.3.4) */
  segments: Array<{ L: number; aspect: number; f: number }>;
  openings: Array<{ width: number; height: number }>;
  sumL: number;
  sumLadj: number;
  Ao: number;
  Co: number;
  /** limit of the nominal unit shear v_n, one or two sides, plf (4.3.2.3(4)) */
  limit: number;
  /** uplift between hold-downs t = v_max, ASD plf */
  t: { s: number; w: number };
}

/** SDPWS-2021 Eq. 4.3-6: opening adjustment factor C_o = A_wall / (3 A_o + A_fhs) ≤ 1, on the actual lengths. */
export const perforatedCo = (Ltot: number, h: number, sumL: number, Ao: number) =>
  Math.min(1, (Ltot * h) / (3 * Ao + h * sumL));

/** Factor 2 b / h on walls over 2:1 (4.3.3.4 perforated wall segments; 4.3.5.5.1 exception 1 walls sharing a line). */
const twoBoverH = (hOverB: number) => (hOverB > 2 ? 2 / hOverB : 1);

export interface FtaoResult {
  L1: number;
  L2: number;
  Lo: number;
  ho: number;
  ha: number;
  hb: number;
  pierAspect: number;
  v: { s: number; w: number };
  vp: { s: number; w: number };
  H: { s: number; w: number };
  vab: { s: number; w: number };
  F: { s: number; w: number };
  strap?: { item: HardwareItem; F: number; ratio: number };
}

export interface ShearWallDemand {
  lineName: string;
  /** wall share of the line force */
  share: number;
  /** strength-level forces on this wall, lb: Eh = ρ Q_E, Q_E, W */
  Eh: number;
  QE: number;
  W: number;
  rho: number;
  SDS: number;
  Cd: number;
  Ie: number;
  Omega0: number;
  /** story height for Δa, ft */
  hsx: number;
  driftFactor: number;
  seismicSDC: string;
  /**
   * the other walls of the line: "equal" the same as this one, "similar" of other lengths or nailing, "mixed" of
   * another material or prefabricated; none: the only wall
   */
  mates?: "equal" | "similar" | "mixed";
  /**
   * a wall at an angle to X and Y (degrees from X): the lines it works along, its share of each, the cosine between
   * them and the force along the wall from each, lb; `spring`: the force a rigid diaphragm gives it
   */
  skew?: {
    angle: number;
    lines: Array<{ name: string; dir: "X" | "Y"; cos: number; share: number; Eh: number; W: number }>;
    spring?: { Eh: number; W: number };
  };
  /**
   * the wall above: the force of its overturning in each of its chords, lb (strength: E = ρQ_E, Q_E, W; no dead
   * load), at its own arm (ft), and its hold-down force (ASD) for the increment of this story. The dead load on
   * top of this wall holds down both walls, so it is counted once, here.
   */
  stacked?: { mark: string; arm: number; E: number; QE: number; W: number; Ts: number; Tw: number };
  /**
   * flexible share: the push F tan θ of walls at an angle (marks) onto this wall, lb (strength), combined with the
   * wall's own force 100 % + 30 % (seismic) or 75 % of both (wind) into Eh and W
   */
  push?: { from: string[]; Eh: number; W: number };
}

export interface ChordRow {
  combo: string;
  kind: "seismic" | "wind";
  V: number;
  wG: number;
  T: number;
  C: number;
}

export interface ShearWallResult extends MemberResultBase {
  kind: "shearWall";
  input: ShearWallInput;
  demand: ShearWallDemand;
  sides: Array<{
    row: SheathingRow;
    vs: number;
    vw: number;
    Ga: number;
    spacing: number;
    override: boolean;
    /** reductions already in v_s and v_w (Table 4.3A footnotes 3, 10) */
    factors: Array<{ f: number; why: string }>;
  }>;
  vsc: number;
  vwc: number;
  /** wind: WSP + gypsum wallboard on opposite faces combined additively (SDPWS-2021 4.3.5.4.2 exception) */
  windSum: boolean;
  /** seismic ASD unit shear before C_ar (gypsum v / 2.8, wood-based v / 2.0, combined per SDPWS) */
  asdS: number;
  /** two-sided combination rule applied */
  comboRule: "single" | "same" | "kmin" | "dissimilar";
  Gac: number;
  aspect: number;
  maxAspect: number;
  Car: number;
  vAllowS: number;
  vAllowW: number;
  vS: number;
  vW: number;
  selfPlf: number;
  arm: number;
  /** lever arm parts, in: L, studs outside the post (each end), post thickness, anchor centerline, half the far post */
  armParts: { L: number; out: number; post: number; cl: number; half: number };
  /** end post bearing on the sill plate (NDS 3.10.4, C_b = 1.0 at the end of the plate) */
  sillBearing: { C: number; A: number; fc: number; Fcperp: number; species: Species; ratio: number };
  chord: ChordRow[];
  Tmax: { seismic: number; wind: number };
  post: ResolvedWood;
  Aen: number;
  tension: { T: number; ft: number; Ft: number; ratio: number; combo: string };
  compression: { C: number; col: ColumnResult; combo: string };
  /** cap: allowable for the end post species and size; row: the catalog row used (none: post not listed) */
  holdown?: {
    item: HardwareItem;
    T: number;
    ratio: number;
    cap: number;
    defl?: number;
    group: "DF/SP" | "SPF/HF";
    post: string;
    row?: HoldownPost;
  };
  hdAnchor?: { Tu: number; basis: string; t: ConcreteTension; ratio: number; omegaAlt?: HoldownAnchor["omegaAlt"] };
  rod?: {
    At: number;
    Ab: number;
    Ta: number;
    T: number;
    dT: number;
    Abrg: number;
    fcperp: number;
    Fcperp: number;
    delta: { rod: number; device: number; shrink: number; total: number };
  };
  sill: {
    perBolt: number;
    Z?: number;
    Zprime: number;
    mode?: string;
    ratio: number;
    concrete?: { Vu: number; phiVn: number; ratio: number; governs: string; omega: number };
    /** wood sill plate limits that let the sill bolt shear skip Ω0 (ACI 318-19 17.10.6) */
    limits?: Array<{ text: string; ok: boolean }>;
  };
  drift: {
    v: number;
    Td: number;
    da: number;
    ka: number;
    bend: number;
    shear: number;
    slip: number;
    dxe: number;
    dx: number;
    allow: number;
    ratio: number;
  };
  windDefl: { v: number; d: number; allow: number; ratio: number };
  ftao?: FtaoResult;
  psw?: PswResult;
}

/** SDPWS-2021 ASD reduction for seismic: 2.0 wood-based panels (v_s = v_n / 1.4), 2.8 gypsum / plaster (Table 4.3C). */
export const seismicAsdDivisor = (row: SheathingRow) => (row.family === "gypsum" ? 2.8 : 2.0);

/**
 * Two-sided walls (SDPWS-2021 4.3.5.4; 2015 4.3.3.2):
 *  - same construction and materials both faces: additive;
 *  - same material, different capacity (e.g. different nailing): v_c = K_min ΣG_a, K_min = min(v_i / G_ai);
 *  - dissimilar materials: the greater of twice the smaller and the larger, taken on the ASD
 *    values (gypsum seismic v_n / 2.8, wood-based v_s / 2.0); wind exception — wood structural
 *    panels (Table 4.3A) on one face and gypsum wallboard on the other are additive.
 * Returns the nominal combinations (v_sc, v_wc) and the seismic ASD unit shear asdS.
 */
function combineSides(sides: Array<{ row: SheathingRow; vs: number; vw: number; Ga: number }>) {
  const allow = (x: { row: SheathingRow; vs: number }) => x.vs / seismicAsdDivisor(x.row);
  if (sides.length === 1) {
    const a = sides[0];
    return { vsc: a.vs, vwc: a.vw, Gac: a.Ga, windSum: false, asdS: allow(a), rule: "single" as const };
  }
  const [a, b] = sides;
  const same = a.row.key === b.row.key && a.vs === b.vs;
  if (same) {
    const Gac = a.Ga + b.Ga;
    return {
      vsc: a.vs + b.vs,
      vwc: a.vw + b.vw,
      Gac,
      windSum: false,
      asdS: (a.vs + b.vs) / seismicAsdDivisor(a.row),
      rule: "same" as const,
    };
  }
  if (a.row.family === b.row.family && isParticleboard(a.row) === isParticleboard(b.row)) {
    const Gac = a.Ga + b.Ga;
    const vsc = Math.min(a.vs / a.Ga, b.vs / b.Ga) * Gac;
    const vwc = Math.min(a.vw / a.Ga, b.vw / b.Ga) * Gac;
    return { vsc, vwc, Gac, windSum: false, asdS: vsc / seismicAsdDivisor(a.row), rule: "kmin" as const };
  }
  const wspGwb = (x: SheathingRow, y: SheathingRow) =>
    x.family === "wsp" && !isParticleboard(x) && y.key.startsWith("GWB");
  // stiffness that goes with the capacity used: twice the weaker side or the stronger side (v_w = v_n)
  const [weak, strong] = a.vw <= b.vw ? [a, b] : [b, a];
  const Gac = 2 * weak.vw >= strong.vw ? 2 * weak.Ga : strong.Ga;
  const windSum = wspGwb(a.row, b.row) || wspGwb(b.row, a.row);
  const aS = allow(a);
  const bS = allow(b);
  return {
    vsc: Math.max(2 * Math.min(a.vs, b.vs), a.vs, b.vs),
    vwc: windSum ? a.vw + b.vw : Math.max(2 * Math.min(a.vw, b.vw), a.vw, b.vw),
    Gac,
    windSum,
    asdS: Math.max(2 * Math.min(aS, bS), aS, bS),
    rule: "dissimilar" as const,
  };
}

const isParticleboard = (row: SheathingRow) => row.key.startsWith("PB");

/** Nominal values of the sheathed sides, adjusted by the footnotes of Table 4.3A unless entered by the user. */
function wallSides(s: Pick<ShearWallInput, "sides" | "stud" | "holdownId">) {
  return s.sides.map((x) => {
    const table = sideValues(x.key, x.spacing);
    const { row } = table;
    const alt = x.panel1532 ? panel1532Shear(x.key, x.spacing) : undefined;
    if (x.panel1532 && !alt)
      throw new Error(`${row.label}: no 15/32 in. row with the same nailing (SDPWS Table 4.3A footnote 2)`);
    if (alt && s.stud.spacing > 16 && !x.key.endsWith("-across"))
      throw new Error(`${row.label}: 15/32 in. values need studs at 16 in. o.c. or less, or panels across studs`);
    if (row.maxStud && s.stud.spacing > row.maxStud)
      throw new Error(`${row.label}: the values need studs at ${row.maxStud} in. o.c. or less (SDPWS Table 4.3C)`);
    const G = SPECIFIC_GRAVITY[s.stud.species];
    const factors: Array<{ f: number; why: string }> = [];
    if (row.family === "wsp" && x.vsOverride === undefined) {
      if (gravityFactor(G) < 1) factors.push({ f: gravityFactor(G), why: `${s.stud.species} framing, G = ${G}` });
      if (!isParticleboard(row) && row.nail === "10d common" && s.holdownId)
        factors.push({ f: 0.92, why: "10d common nails, hold-down on the inside face of the end post" });
    }
    const f = factors.reduce((a, y) => a * y.f, 1);
    const vs = x.vsOverride ?? alt?.vs ?? table.vs;
    const vw = row.family === "wsp" ? Math.round((1.4 * vs) / 5) * 5 : vs;
    return { row, table, alt, factors, vs: vs * f, vw: vw * f, Ga: x.GaOverride ?? table.Ga, spacing: x.spacing, x };
  });
}

/** Capacity weight used to share a wall line between its walls: allowable seismic capacity of the segment, lb. */
export function shearWallWeight(
  s: Pick<ShearWallInput, "sides" | "stud" | "holdownId" | "b" | "h" | "opening" | "perforated">,
): number {
  const sides = wallSides(s);
  const { asdS } = combineSides(sides);
  const fam = sides.some((x) => x.row.family === "gypsum") ? "gypsum" : "wsp";
  if (s.opening) {
    const ho = s.h - s.opening.ha - s.opening.hb;
    const Lp = s.opening.L1 + s.opening.L2;
    return asdS * aspectFactor(fam, ho / Math.min(s.opening.L1, s.opening.L2)) * Lp;
  }
  if (s.perforated) {
    const { segments, openings } = s.perforated;
    const sumL = segments.reduce((a, L) => a + L, 0);
    const Co = perforatedCo(
      s.b,
      s.h,
      sumL,
      openings.reduce((a, o) => a + o.width * o.height, 0),
    );
    return asdS * Co * segments.reduce((a, L) => a + L * twoBoverH(s.h / L), 0);
  }
  return asdS * twoBoverH(s.h / s.b) * s.b;
}

export function designShearWall(ctx: DesignContext, s: ShearWallInput, dem: ShearWallDemand): ShearWallResult {
  const nds = ndsOf(ctx);
  if (!s.sides.length) throw new Error("Select the sheathing for at least one side");
  if (s.sides.length > 2) throw new Error("A wall has at most two sheathed sides");
  const assumptions: AssumptionEntry[] = [];
  const flags: string[] = [];
  const sides = wallSides(s).map(({ row, table: v, alt, factors, x, ...values }) => {
    if (alt)
      assumptions.push(
        fromDefault(
          `Sheathing values — ${row.label}`,
          `15/32 in. panel shear v_s = ${fmt(alt.vs, 0)} plf (studs ${fmt(s.stud.spacing, 0)} in. o.c.); G_a of the ${row.label}`,
          "SDPWS-2021 Table 4.3A footnote 2",
        ),
      );
    const override = x.vsOverride !== undefined || x.GaOverride !== undefined;
    if (override)
      assumptions.push(
        fromOverride(
          `Sheathing values — ${row.label}`,
          `v_s = ${fmt(x.vsOverride ?? v.vs, 0)} plf, G_a = ${fmt(x.GaOverride ?? v.Ga, 1)} kips/in`,
          `SDPWS Table ${row.table}: v_s = ${fmt(v.vs, 0)} plf, G_a = ${fmt(v.Ga, 1)}`,
        ),
      );
    return { ...values, row, factors, override };
  });
  const { vsc, vwc, Gac, windSum, asdS, rule: comboRule } = combineSides(sides);
  const family = sides.some((x) => x.row.family === "gypsum") ? "gypsum" : "wsp";
  let aspect = s.h / s.b;
  let maxAspect = Math.min(...sides.map((x) => x.row.maxAspect));
  const byCapacity = aspect > 2 && (dem.mates === "similar" || dem.mates === "mixed");
  let Car = byCapacity ? twoBoverH(aspect) : aspectFactor(family, aspect);
  let vS = (0.7 * dem.Eh) / s.b;
  let vW = (0.6 * dem.W) / s.b;
  let ftao: FtaoResult | undefined;
  if (s.opening) {
    const o = s.opening;
    if (Math.abs(o.L1 + o.Lo + o.L2 - s.b) > 0.01)
      throw new Error(
        `FTAO: L1 + opening + L2 = ${fmt(o.L1 + o.Lo + o.L2, 2)} ft must equal the wall length ${fmt(s.b, 2)} ft`,
      );
    const ho = s.h - o.ha - o.hb;
    if (!(ho > 0) || !(o.ha > 0) || !(o.hb >= 0))
      throw new Error("FTAO: check the heights above and below the opening");
    const Lp = o.L1 + o.L2;
    const Lmin = Math.min(o.L1, o.L2);
    const v = { s: vS, w: vW };
    const vp = { s: (0.7 * dem.Eh) / Lp, w: (0.6 * dem.W) / Lp };
    const H = { s: (0.7 * dem.Eh * s.h) / s.b, w: (0.6 * dem.W * s.h) / s.b };
    const vab = { s: H.s / (o.ha + o.hb), w: H.w / (o.ha + o.hb) };
    const Lmax = Math.max(o.L1, o.L2);
    const F = { s: (vp.s - v.s) * Lmax, w: (vp.w - v.w) * Lmax };
    const pierAspect = ho / Lmin;
    aspect = Math.max(pierAspect, aspect);
    maxAspect = Math.min(3.5, maxAspect);
    Car = aspectFactor(family, pierAspect);
    vS = Math.max(vp.s, vab.s);
    vW = Math.max(vp.w, vab.w);
    ftao = { L1: o.L1, L2: o.L2, Lo: o.Lo, ho, ha: o.ha, hb: o.hb, pierAspect, v, vp, H, vab, F };
    if (o.strapId) {
      const item = ctx.hardware?.find((x) => x.id === o.strapId);
      if (!item) throw new Error(`FTAO strap ${o.strapId} not in the project hardware list`);
      if (item.tension === undefined) throw new Error(`${item.model}: allowable tension not entered`);
      const Fm = Math.max(F.s, F.w);
      ftao.strap = { item, F: Fm, ratio: Fm / item.tension };
      if (!item.checked)
        assumptions.push(fromDefault("Strap capacity", `${item.model} ${fmt(item.tension, 0)} lb`, item.source, true));
    } else flags.push("FTAO: select a strap for the corner forces at the head and sill of the opening");
    assumptions.push(
      fromDefault(
        "FTAO method",
        "Force transfer around the opening by the Diekmann rational method (equal unit shear in the panels above and below the opening, pier shear by length, straps at head and sill continuous over the piers); the deflection uses Eq. 4.3-1 over the full wall with the larger of v_p and v_ab — VERIFY method with the EOR",
        "SDPWS 4.3.2.2 (rational analysis)",
        true,
      ),
    );
  }
  let psw: PswResult | undefined;
  if (s.perforated) {
    if (s.opening) throw new Error("Choose either FTAO or the perforated shear wall method, not both");
    const { segments, openings } = s.perforated;
    if (segments.length < 2 || openings.length !== segments.length - 1)
      throw new Error(
        "Perforated shear wall: a full-height segment at each end, with one opening between each pair of segments (SDPWS 4.3.2.3)",
      );
    if (!sides.some((x) => x.row.family === "wsp" && !isParticleboard(x.row)) || s.h > 20)
      throw new Error("Perforated shear wall: wood structural panels and a height of 20 ft at most (SDPWS 4.3.2.3)");
    const sumL = segments.reduce((a, L) => a + L, 0);
    const sumO = openings.reduce((a, o) => a + o.width, 0);
    if (Math.abs(sumL + sumO - s.b) > 0.01)
      throw new Error(
        `Perforated shear wall: ΣL_i + Σ openings = ${fmt(sumL + sumO, 2)} ft must equal the wall length ${fmt(s.b, 2)} ft`,
      );
    if (openings.some((o) => o.height > s.h))
      throw new Error("Perforated shear wall: an opening is taller than the wall");
    const Ao = openings.reduce((a, o) => a + o.width * o.height, 0);
    const Co = perforatedCo(s.b, s.h, sumL, Ao);
    const segs = segments.map((L) => ({ L, aspect: s.h / L, f: twoBoverH(s.h / L) }));
    const sumLadj = segs.reduce((a, x) => a + x.L * x.f, 0);
    aspect = Math.max(...segs.map((x) => x.aspect));
    Car = 1;
    vS = (0.7 * dem.Eh) / (Co * sumLadj);
    vW = (0.6 * dem.W) / (Co * sumLadj);
    psw = {
      segments: segs,
      openings,
      sumL,
      sumLadj,
      Ao,
      Co,
      limit: 2435,
      t: { s: vS, w: vW },
    };
    assumptions.push(
      fromDefault(
        "Perforated shear wall",
        "Segments over 2:1 enter Σb_i at b_i × 2 b_i / h (4.3.3.4); chord forces from Eq. 4.3-8 with the end-post tributary dead load; deflection per 4.3.4.2",
        "SDPWS-2021 4.3.2.3, 4.3.5.6",
      ),
    );
    flags.push(
      `Perforated shear wall: hold-downs at each end; top plate continuous over the openings; bottom plate of each full-height segment anchored for uplift t = v_max (${fmt(Math.max(vS, vW), 0)} plf ASD) and shear (SDPWS 4.3.6.4.2.1)`,
    );
  }
  const vAllowS = asdS * Car;
  const vAllowW = (vwc * Car) / 2;

  // gravity per foot on the wall
  const self = resolveDead(ctx, s.self);
  const selfPlf = self.psf * s.h;
  const g: LoadVector = loadVector({ D: s.top.D + selfPlf, L: s.top.L, Lr: s.top.Lr, S: s.top.S });
  const lines: LoadLine[] = [
    { type: "D", label: "Dead load on top of wall", expr: "entered / from load path", value: s.top.D, unit: "plf" },
    {
      type: "D",
      label: `Wall self weight — ${self.label}`,
      expr: `${fmt(self.psf, 1)} psf × ${fmt(s.h, 2)} ft`,
      value: selfPlf,
      unit: "plf",
    },
  ];
  if (s.top.L)
    lines.push({
      type: "L",
      label: "Floor live load on top of wall",
      expr: "entered / from load path",
      value: s.top.L,
      unit: "plf",
    });
  if (s.top.Lr)
    lines.push({
      type: "Lr",
      label: "Roof live load on top of wall",
      expr: "entered / from load path",
      value: s.top.Lr,
      unit: "plf",
    });
  if (s.top.S)
    lines.push({
      type: "S",
      label: "Snow load on top of wall",
      expr: "entered / from load path",
      value: s.top.S,
      unit: "plf",
    });
  const part = dem.skew
    ? `${dem.lineName}, along the wall at ${fmt(dem.skew.angle, 1)}°`
    : `${dem.lineName} share ${fmt(dem.share * 100, 1)} %`;
  lines.push({
    type: "E",
    label: `Seismic — ${part} (E_h = ρ Q_E)`,
    expr: `${fmt(dem.rho, 2)} × ${fmt(dem.QE, 0)} lb`,
    value: dem.Eh,
    unit: "lb",
  });
  lines.push({
    type: "W",
    label: `Wind — ${part}`,
    expr: dem.skew ? "MWFRS story shear × line share / cos θ" : "MWFRS story shear × line share",
    value: dem.W,
    unit: "lb",
  });

  // chord forces, ASD lateral combinations
  const post = resolveWood(
    { kind: "sawn", species: s.stud.species, grade: s.stud.grade, size: s.endPost.size, plies: s.endPost.plies },
    nds,
  );
  // lever arm: anchor centerline at the tension end to the middle of the far post
  const hdItem0 = s.holdownId ? ctx.hardware?.find((x) => x.id === s.holdownId) : undefined;
  const out = s.endPost.outside ?? 0;
  const cl = s.rod ? -post.b / 2 : (hdItem0?.cl ?? 0);
  const armParts = { L: s.b * 12, out, post: post.b, cl, half: post.b / 2 };
  // the Tedds method (end-post dead load only) keeps its arm b, so it matches Tedds output
  const arm = s.overturning === "full" ? (armParts.L - 2 * out - post.b - cl - post.b / 2) / 12 : s.b;
  if (!(arm > 0)) throw new Error(`Hold-down lever arm ${fmt(arm, 2)} ft: check the wall length and end posts`);
  /** dead load moment about the middle of the far post, lb-ft */
  const xc = (out + post.b / 2) / 12;
  const resist = (wd: number) => wd * s.b * (s.b / 2 - xc);
  const tribEnd = s.stud.spacing / 12 / 2;
  const up = dem.stacked ?? { E: 0, QE: 0, W: 0, Ts: 0, Tw: 0 };
  const combos = asdCombinations({ asce7: asce7Of(ctx), SDS: dem.SDS, includeWind: true, includeSeismic: true }).filter(
    (c) => (c.factors.E ?? 0) !== 0 || (c.factors.W ?? 0) !== 0,
  );
  const all: ChordRow[] = combos.map((c: Combination) => {
    const kind = (c.factors.E ?? 0) !== 0 ? "seismic" : "wind";
    const V = kind === "seismic" ? (c.factors.E ?? 0) * dem.Eh : (c.factors.W ?? 0) * dem.W;
    const wG =
      (c.factors.D ?? 0) * g.D + (c.factors.L ?? 0) * g.L + (c.factors.Lr ?? 0) * g.Lr + (c.factors.S ?? 0) * g.S;
    const wD = (c.factors.D ?? 0) * g.D;
    const above = kind === "seismic" ? (c.factors.E ?? 0) * up.E : (c.factors.W ?? 0) * up.W;
    const ot = (psw ? (V * s.h) / (psw.Co * psw.sumLadj) : (V * s.h) / arm) + above;
    const T = !psw && s.overturning === "full" ? ot - resist(wD) / arm : ot - wD * tribEnd;
    const C = ot + wG * tribEnd;
    return { combo: c.label, kind, V, wG, T, C };
  });
  // a row another row of the same kind matches or exceeds in V, T and C is left out (a snow row with no snow)
  const over = (b: ChordRow, r: ChordRow) => b !== r && b.kind === r.kind && b.V >= r.V && b.T >= r.T && b.C >= r.C;
  const chord = all.filter((r, i) => !all.some((b, j) => over(b, r) && (!over(r, b) || j < i)));
  const Ts = Math.max(0, ...chord.filter((r) => r.kind === "seismic").map((r) => r.T));
  const Tw = Math.max(0, ...chord.filter((r) => r.kind === "wind").map((r) => r.T));
  const tRow = chord.reduce((a, b) => (b.T > a.T ? b : a));
  const cRow = chord.reduce((a, b) => (b.C > a.C ? b : a));

  // end post tension (net section) and compression
  const Aen = s.endPost.plies * post.bPly * (post.d - s.endPost.holeDia);
  const Ft = post.Ft * 1.6 * post.CFt;
  const ft = Math.max(0, tRow.T) / Aen;
  // end post buckling in the plane of the wall over the full wall height (conservative; Tedds method)
  const studLen = s.h * 12;
  const comboC = combos.find((c) => c.label === cRow.combo)!;
  const col = designColumn({
    mat: post,
    cond: { wetService: false, incised: false, repetitive: false },
    length: studLen,
    le1: studLen,
    le2: 0,
    builtUp: s.endPost.plies > 1 ? "nailed" : undefined,
    P: loadVector({ D: cRow.C }),
    combos: [
      { ...comboC, factors: { D: 1, ...(comboC.factors.E ? { E: comboC.factors.E } : { W: comboC.factors.W }) } },
    ],
    present: { D: true, E: !!comboC.factors.E, W: !!comboC.factors.W },
  });

  const checks: Check[] = [];
  if (ftao?.strap)
    checks.push({
      name: `FTAO strap ${ftao.strap.item.model} at opening corners (catalog allowable)`,
      demand: ftao.strap.F,
      capacity: ftao.strap.item.tension!,
      ratio: ftao.strap.ratio,
      pass: ftao.strap.ratio <= 1,
      combo: ftao.F.s >= ftao.F.w ? "0.7E" : "0.6W",
      CD: 1.6,
      unit: "lb",
    });
  if (psw)
    checks.push({
      name: "Perforated wall: nominal unit shear v_n ≤ 2,435 plf (SDPWS 4.3.2.3)",
      category: "detailing",
      demand: vwc,
      capacity: psw.limit,
      ratio: vwc / psw.limit,
      pass: vwc <= psw.limit,
      combo: "—",
      CD: 1,
      unit: "plf",
    });
  if (ftao) {
    const Lmin = Math.min(ftao.L1, ftao.L2);
    checks.push({
      name: "Shortest wall pier ≥ 2 ft (SDPWS 4.3.2.2)",
      category: "detailing",
      demand: 2,
      capacity: Lmin,
      ratio: 2 / Lmin,
      pass: Lmin >= 2,
      combo: "—",
      CD: 1,
      unit: "ft",
    });
  }
  // materials that may not resist seismic forces in this SDC (4.3.7.3, 4.3.7.5)
  const barred = sides.filter((x) =>
    (isParticleboard(x.row) ? /[DEF]/ : x.row.family === "gypsum" ? /[EF]/ : /^$/).test(dem.seismicSDC),
  );
  if (barred.length && dem.Eh > 0) {
    const text = `${barred[0].row.label}: not permitted for seismic forces in SDC ${dem.seismicSDC} (SDPWS ${isParticleboard(barred[0].row) ? "4.3.7.3" : "4.3.7.5"})`;
    if (barred.length < sides.length) flags.push(text);
    else
      checks.push({
        name: text,
        demand: 0.7 * dem.Eh,
        capacity: 0,
        ratio: Infinity,
        pass: false,
        combo: "0.7E",
        CD: 1.6,
        unit: "lb",
      });
  }
  checks.push({
    name: ftao
      ? "Aspect ratio h_o / L_pier and h / b (SDPWS-2021 4.3.3.3)"
      : psw
        ? "Segment aspect ratio h / L_i, largest (SDPWS-2021 Table 4.3.3)"
        : "Aspect ratio h/b_s (SDPWS-2021 Table 4.3.3)",
    category: "detailing",
    demand: aspect,
    capacity: maxAspect,
    ratio: aspect / maxAspect,
    pass: aspect <= maxAspect,
    combo: "—",
    CD: 1,
    unit: "",
  });
  checks.push({
    name: ftao
      ? "Unit shear, seismic — max(pier, above / below opening) (ASD v_s / 2.0)"
      : psw
        ? "Unit shear, seismic v_max = V / (C_o ΣL_i) (SDPWS Eq. 4.3-9, ASD)"
        : "Unit shear, seismic (SDPWS-2021 Table 4.3A–4.3C, ASD)",
    demand: vS,
    capacity: vAllowS,
    ratio: vS / vAllowS,
    pass: vS <= vAllowS,
    combo: "0.7E",
    CD: 1.6,
    unit: "plf",
  });
  checks.push({
    name: ftao
      ? "Unit shear, wind — max(pier, above / below opening) (ASD v_w / 2.0)"
      : psw
        ? "Unit shear, wind v_max = V / (C_o ΣL_i) (SDPWS Eq. 4.3-9, ASD v_w / 2.0)"
        : "Unit shear, wind (SDPWS-2021 Table 4.3A–4.3C, ASD v_w / 2.0)",
    demand: vW,
    capacity: vAllowW,
    ratio: vW / vAllowW,
    pass: vW <= vAllowW,
    combo: "0.6W",
    CD: 1.6,
    unit: "plf",
  });
  checks.push({
    name: `End post tension, net section (NDS 3.8)`,
    demand: ft,
    capacity: Ft,
    ratio: ft / Ft,
    pass: ft <= Ft,
    combo: tRow.combo,
    CD: 1.6,
    unit: "psi",
  });
  const cg = col.governing;
  checks.push({
    name: "End post compression with C_P (NDS 3.7)",
    demand: cg.fc,
    capacity: cg.FcPrime,
    ratio: cg.axial,
    pass: cg.axial <= 1,
    combo: cRow.combo,
    CD: 1.6,
    unit: "psi",
  });
  const sillSpecies = s.sillSpecies ?? "HF";
  const sillWood = resolveWood({ kind: "sawn", species: sillSpecies, grade: "No.2", size: s.sillSize, plies: 1 }, nds);
  const Abear = s.endPost.plies * post.bPly * post.d;
  const fcSill = Math.max(0, cRow.C) / Abear;
  const sillBearing = {
    C: Math.max(0, cRow.C),
    A: Abear,
    fc: fcSill,
    Fcperp: sillWood.Fcperp,
    species: sillSpecies,
    ratio: fcSill / sillWood.Fcperp,
  };
  checks.push({
    name: `End post bearing on the ${s.sillSize} ${sillSpecies} sill plate, f_c⊥ ≤ F_c⊥ C_b, C_b = 1.0 (NDS 3.10.4)`,
    demand: fcSill,
    capacity: sillWood.Fcperp,
    ratio: sillBearing.ratio,
    pass: sillBearing.ratio <= 1,
    combo: cRow.combo,
    CD: 1,
    unit: "psi",
  });
  if (!s.sillSpecies)
    assumptions.push(
      fromDefault(
        "Sill plate species",
        "Hem-Fir (pressure treated), F_c⊥ of No.2",
        "engineer — show the sill species on the drawings",
      ),
    );

  // hold-down
  let holdown: ShearWallResult["holdown"];
  /** hold-down stiffness k_a = allowable / deflection, lb/in */
  let hdStiff: number | undefined;
  const Tmax = Math.max(Ts, Tw);
  let rod: ShearWallResult["rod"];
  if (s.rod) {
    if (s.holdownId) throw new Error("Choose a hold-down device or a continuous rod, not both");
    const rd = s.rod;
    const steel = ANCHOR_STEELS.find((x) => x.label === rd.steel) ?? ANCHOR_STEELS[0];
    const Ab = (Math.PI * rd.d * rd.d) / 4;
    const At = rodTensileArea(rd.d);
    // AISC 360 J3.6: R_n = F_nt A_b, F_nt = 0.75 F_u, Ω = 2.00
    const Ta = (0.75 * steel.futa * Ab) / 2;
    const dT = Math.max(Ts - up.Ts, Tw - up.Tw, 0);
    const plateWood = resolveWood(
      { kind: "sawn", species: s.stud.species, grade: s.stud.grade, size: s.stud.size, plies: 1 },
      nds,
    );
    const Abrg = rd.plate.w * rd.plate.l - (Math.PI * (rd.d + 1 / 8) ** 2) / 4;
    const fcperp = dT / Abrg;
    const L = dem.hsx * 12;
    const dRod = (Tmax * L) / (At * 29_000_000);
    const delta = { rod: dRod, device: rd.takeUp, shrink: rd.shrinkage, total: dRod + rd.takeUp + rd.shrinkage };
    rod = { At, Ab, Ta, T: Tmax, dT, Abrg, fcperp, Fcperp: plateWood.Fcperp, delta };
    checks.push(
      {
        name: `Continuous rod ${fmt(rd.d, 3)} in. ${steel.label} — tension (AISC 360 J3.6, Ω = 2.00)`,
        demand: Tmax,
        capacity: Ta,
        ratio: Tmax / Ta,
        pass: Tmax <= Ta,
        combo: Ts >= Tw ? "seismic" : "wind",
        CD: 1,
        unit: "lb",
      },
      {
        name: `Rod bearing plate ${fmt(rd.plate.w, 2)} × ${fmt(rd.plate.l, 2)} in. on the top plates — this story's increment (NDS 3.10.2)`,
        demand: fcperp,
        capacity: plateWood.Fcperp,
        ratio: fcperp / plateWood.Fcperp,
        pass: fcperp <= plateWood.Fcperp,
        combo: Ts >= Tw ? "seismic" : "wind",
        CD: 1,
        unit: "psi",
      },
      {
        name: `Rod system displacement per story ≤ ${ROD_STORY_LIMIT} in. (rod + take-up device + shrinkage; ICC-ES AC316)`,
        category: "serviceability",
        demand: delta.total,
        capacity: ROD_STORY_LIMIT,
        ratio: delta.total / ROD_STORY_LIMIT,
        pass: delta.total <= ROD_STORY_LIMIT,
        combo: Ts >= Tw ? "seismic" : "wind",
        CD: 1,
        unit: "in",
      },
    );
    assumptions.push(
      fromDefault(
        "Continuous rod",
        `A_b = ${fmt(Ab, 3)} in², A_t = ${fmt(At, 3)} in² (UNC); T_a = 0.75 F_u A_b / 2.00 = ${fmt(Ta, 0)} lb; elongation T L / (A_t E) = ${fmt(Tmax, 0)} × ${fmt(L, 1)} / (${fmt(At, 3)} × 29,000,000) = ${fmt(dRod, 4)} in; take-up device ${fmt(rd.takeUp, 3)} in, shrinkage ${fmt(rd.shrinkage, 3)} in (entered); plate bearing ΔT = ${fmt(dT, 0)} lb (this story) on ${fmt(Abrg, 2)} in²`,
        "AISC 360 J3.6; ICC-ES AC316 (0.20 in. per story) — confirm the system's evaluation report",
        true,
      ),
    );
    flags.push(
      `Continuous rod tie-down at each end of ${s.mark}: ${fmt(rd.d, 3)} in. ${steel.label} rod with coupler at each floor, ${fmt(rd.plate.w, 2)} × ${fmt(rd.plate.l, 2)} in. bearing plate and take-up device at this level; install per the system's evaluation report`,
    );
  } else if (s.holdownId) {
    const item = hdItem0;
    if (!item) throw new Error(`Hold-down ${s.holdownId} not in the project hardware list`);
    const group = spfHf(s.stud.species) ? "SPF/HF" : "DF/SP";
    const postText = `${s.endPost.plies > 1 ? `(${s.endPost.plies}) ` : ""}${s.endPost.size} (${fmt(post.b, 2)} × ${fmt(post.d, 2)} in.)`;
    // a project saved before the per-post rows: take them from the built-in catalogue
    const posts = item.posts ?? defaultHardware().find((x) => x.id === item.id)?.posts;
    let cap: number;
    let defl: number | undefined;
    let row: HoldownPost | undefined;
    let stiff: HoldownPost | undefined;
    if (posts) {
      if (!item.posts)
        assumptions.push(
          fromDefault(
            "Hold-down capacity by post",
            `${item.model}: per-post DF/SP and SPF/HF values from the built-in catalogue (the project hardware list has one value only)`,
            defaultHardware().find((x) => x.id === item.id)!.source,
          ),
        );
      row = holdownRow({ ...item, posts }, post.b, post.d);
      cap = row ? (group === "SPF/HF" ? row.spf : row.df) : 0;
      // post not listed: the check fails; the smallest row still gives the stiffness, so the line shares do not jump
      stiff = row ?? posts[0];
      defl = row?.defl;
    } else {
      if (item.tension === undefined)
        throw new Error(`${item.model}: allowable tension not entered in the hardware list`);
      cap = item.minPost && post.b < item.minPost - 1e-6 ? 0 : item.tension;
      defl = item.deflection;
      if (group === "SPF/HF")
        assumptions.push(
          fromDefault(
            "Hold-down capacity",
            `${item.model} ${fmt(item.tension, 0)} lb is the DF/SP value; the end post is ${s.stud.species} — enter the SPF/HF value`,
            item.source,
            true,
          ),
        );
    }
    const listed = cap > 0;
    holdown = { item, T: Tmax, ratio: listed ? Tmax / cap : Infinity, cap, defl, group, post: postText, row };
    if (stiff) hdStiff = (group === "SPF/HF" ? stiff.spf : stiff.df) / stiff.defl;
    else if (item.tension && item.deflection) hdStiff = item.tension / item.deflection;
    checks.push({
      name: listed
        ? `Hold-down ${item.model}, ${group} ${postText} (catalog allowable, C_D = 1.6)`
        : `Hold-down ${item.model}: post size not listed — ${postText}${item.minPost ? `, at least ${fmt(item.minPost, 2)} in. thick` : ""}`,
      demand: Tmax,
      capacity: cap,
      ratio: holdown.ratio,
      pass: listed && Tmax <= cap,
      combo: Ts >= Tw ? "seismic" : "wind",
      CD: 1.6,
      unit: "lb",
    });
    if (!item.checked)
      assumptions.push(fromDefault("Hold-down capacity", `${item.model} ${fmt(cap, 0)} lb`, item.source, true));
  } else if (Tmax > 0) {
    checks.push({
      name: "Net overturning tension — hold-down required",
      demand: Tmax,
      capacity: 0,
      ratio: Infinity,
      pass: false,
      combo: Ts >= Tw ? "seismic" : "wind",
      CD: 1.6,
      unit: "lb",
    });
  }

  // hold-down anchor, strength level
  let hdAnchor: ShearWallResult["hdAnchor"];
  if (s.holdownAnchor && Tmax > 0) {
    const a = s.holdownAnchor;
    const steel = ANCHOR_STEELS.find((x) => x.label === a.steel) ?? ANCHOR_STEELS[0];
    const seismicSDC = /[CDEF]/.test(dem.seismicSDC);
    const wD9 = 0.9 * g.D;
    const wDs = (0.9 - 0.2 * dem.SDS) * g.D;
    const QEh = a.omega ? dem.Omega0 * dem.QE : dem.Eh;
    const net = (V: number, wd: number) =>
      psw
        ? (V * s.h) / (psw.Co * psw.sumLadj) - wd * tribEnd
        : s.overturning === "full"
          ? (V * s.h - resist(wd)) / arm
          : (V * s.h) / arm - wd * tribEnd;
    const Tu_s = net(QEh, wDs) + (a.omega ? dem.Omega0 * up.QE : up.E);
    const Tu_w = net(dem.W, wD9) + up.W;
    const Tu = Math.max(Tu_s, Tu_w, 0);
    const basis =
      Tu_s >= Tu_w ? `(0.9 − 0.2S_DS)D + ${a.omega ? "Ω0 Q_E (ACI 318 17.10.5.3d)" : "ρ Q_E"}` : "0.9D + 1.0W";
    const t = anchorTension({
      d: a.d,
      steel,
      hef: a.hef,
      edges: a.edges,
      Abrg: Math.max(0.01, a.plate * a.plate - (Math.PI * (a.d + 1 / 16) ** 2) / 4),
      fc: ctx.concrete?.fc ?? 2500,
      cracked: a.cracked,
      reinf: a.reinf && { ...a.reinf, fy: ctx.concrete?.fy ?? 60000 },
      seismic: seismicSDC && Tu_s >= Tu_w,
    });
    hdAnchor = { Tu, basis, t, ratio: Tu / t.phiNn, omegaAlt: a.omegaAlt };
    if (seismicSDC && !a.omega && dem.Eh > 0) {
      const why = a.omegaAlt?.reason.trim();
      if (why)
        assumptions.push(
          fromOverride(
            "Hold-down anchor without Ω0",
            `ACI 318-19 17.10.5.3(${a.omegaAlt!.clause}): ${why}`,
            `17.10.5.3(d): Ω0 Q_E = ${fmt(dem.Omega0, 1)} × ${fmt(dem.QE, 0)} lb in SDC ${dem.seismicSDC}`,
          ),
        );
      else
        checks.push({
          name: `Hold-down anchor: Ω0 required in SDC ${dem.seismicSDC} — tick Ω0 or choose option (a), (b) or (c) and give the reason (ACI 318-19 17.10.5.3)`,
          demand: Tu,
          capacity: 0,
          ratio: Infinity,
          pass: false,
          combo: basis,
          CD: 1,
          unit: "lb",
        });
    }
    checks.push({
      name: `Hold-down anchor, ${fmt(a.d, 3)} in. — ${t.governs} (ACI 318-19 Ch. 17)`,
      demand: Tu,
      capacity: t.phiNn,
      ratio: Tu / t.phiNn,
      pass: Tu <= t.phiNn,
      combo: basis,
      CD: 1,
      unit: "lb",
    });
  }

  // sill anchors
  const perBolt = Math.max(vS, vW) * (s.sill.spacing / 12);
  let sill: ShearWallResult["sill"];
  if (s.sill.type === "cast-in") {
    const ts = Number(s.sillSize.split("x")[0]) >= 3 ? 2.5 : 1.5;
    const bz = boltInConcrete(s.sill.d, ts, SPECIFIC_GRAVITY[s.stud.species], s.sill.embed);
    const Zprime = bz.Z * 1.6;
    // governing unit shear (FTAO pier / perforated / full wall), as for the bolt check above
    const vStrength = vS / 0.7;
    // light-frame wood sill plates: Ω0 need not apply within these limits (ACI 318-19 17.10.6)
    const nominal = Number(s.sillSize.split("x")[0]);
    const limits = [
      { text: `anchor diameter ${fmtInFrac(s.sill.d)} in. ≤ 5/8 in.`, ok: s.sill.d <= 0.625 + 1e-6 },
      { text: `embedment ${fmt(s.sill.embed, 2)} in. ≥ 7 in.`, ok: s.sill.embed >= 7 - 1e-6 },
      { text: `edge distance ${fmt(s.sill.edge, 2)} in. ≥ 1-3/4 in.`, ok: s.sill.edge >= 1.75 - 1e-6 },
      { text: `sill plate ${s.sillSize}, 2 in. or 3 in. nominal`, ok: nominal === 2 || nominal === 3 },
    ];
    const seismicCF = /[CDEF]/.test(dem.seismicSDC) && dem.Eh > 0;
    const omegaSill = seismicCF && !limits.every((x) => x.ok) ? (dem.Omega0 * dem.QE) / dem.Eh : 1;
    const Vu = vStrength * (s.sill.spacing / 12) * omegaSill;
    const t = anchorTension({
      d: s.sill.d,
      steel: ANCHOR_STEELS[0],
      hef: s.sill.embed,
      edges: [s.sill.edge, 99, 99, 99],
      Abrg: 1,
      fc: ctx.concrete?.fc ?? 2500,
      cracked: true,
      seismic: false,
    });
    const sp = anchorShearParallel({
      d: s.sill.d,
      steel: ANCHOR_STEELS[0],
      hef: s.sill.embed,
      ca1: s.sill.edge,
      ha: Math.max(s.sill.embed + 2, 12),
      fc: ctx.concrete?.fc ?? 2500,
      cracked: true,
      Ncb: t.Ncb,
    });
    sill = {
      perBolt,
      Z: bz.Z,
      Zprime,
      mode: bz.mode,
      ratio: perBolt / Zprime,
      concrete: { Vu, phiVn: sp.phiVn, ratio: Vu / sp.phiVn, governs: sp.governs, omega: omegaSill },
      limits,
    };
    checks.push({
      name: `Sill anchor ${fmt(s.sill.d, 3)} in. @ ${fmt(s.sill.spacing, 0)} in. — bolt in ${s.sillSize} sill (NDS 12.3, mode ${bz.mode})`,
      demand: perBolt,
      capacity: Zprime,
      ratio: perBolt / Zprime,
      pass: perBolt <= Zprime,
      combo: vS >= vW ? "0.7E" : "0.6W",
      CD: 1.6,
      unit: "lb",
    });
    checks.push({
      name: `Sill anchor — concrete, ${sp.governs} (ACI 318-19 17.7)`,
      demand: Vu,
      capacity: sp.phiVn,
      ratio: Vu / sp.phiVn,
      pass: Vu <= sp.phiVn,
      combo: omegaSill > 1 ? "Ω0 Q_E (strength)" : "ρQ_E (strength)",
      CD: 1,
      unit: "lb",
    });
    if (psw) {
      // uplift between hold-downs t = v_max at the bottom plate, strength level (ρQ_E / 0.7 or W / 0.6)
      const Nu = Math.max(psw.t.s / 0.7, psw.t.w / 0.6) * (s.sill.spacing / 12);
      checks.push({
        name: `Sill anchor — uplift t = v_max between hold-downs, concrete ${t.governs} (SDPWS 4.3.6.4.2.1; ACI 318-19 17.6)`,
        demand: Nu,
        capacity: t.phiNn,
        ratio: Nu / t.phiNn,
        pass: Nu <= t.phiNn,
        combo: psw.t.s / 0.7 >= psw.t.w / 0.6 ? "ρQ_E (strength)" : "W (strength)",
        CD: 1,
        unit: "lb",
      });
    }
    assumptions.push(
      fromDefault(
        "Sill bolt in concrete",
        `NDS 12.3 yield equations with concrete dowel bearing strength F_e = 7,500 psi; concrete shear at strength level ${
          !seismicCF
            ? `without Ω0 (SDC ${dem.seismicSDC})`
            : omegaSill > 1
              ? `with Ω0 = ${fmt(dem.Omega0, 1)}: not within the wood sill plate limits (${limits
                  .filter((x) => !x.ok)
                  .map((x) => x.text)
                  .join("; ")})`
              : `without Ω0, within the wood sill plate limits: ${limits.map((x) => x.text).join("; ")}; anchors at least 15 d = ${fmt(15 * s.sill.d, 2)} in. from the end of the concrete (show on the foundation plan)`
        }`,
        "NDS 12.3; ACI 318-19 17.10.6",
        true,
      ),
    );
    flags.push(
      "Plate washers 3 in. × 3 in. × 0.229 in. at each sill anchor (SDPWS shear wall anchorage); anchors within 12 in. of each end of each sill piece",
    );
  } else if (s.sill.type === "framing") {
    sill = { perBolt, Zprime: 0, ratio: 0 };
    flags.push(
      "Sole plate on wood floor framing: the shear transfer to the framing below is checked as a sole-plate shear transfer connection (ST); uplift by the hold-downs / straps to the story below",
    );
  } else {
    if (!s.sill.allowShear)
      throw new Error("Post-installed sill anchor: enter the allowable shear from the anchor's ESR");
    sill = { perBolt, Zprime: s.sill.allowShear, ratio: perBolt / s.sill.allowShear };
    checks.push({
      name: `Sill anchor ${s.sill.label ?? "post-installed"} @ ${fmt(s.sill.spacing, 0)} in. (ESR allowable)`,
      demand: perBolt,
      capacity: s.sill.allowShear,
      ratio: perBolt / s.sill.allowShear,
      pass: perBolt <= s.sill.allowShear,
      combo: vS >= vW ? "0.7E" : "0.6W",
      CD: 1.6,
      unit: "lb",
    });
    assumptions.push(
      fromDefault(
        "Post-installed anchor",
        `${s.sill.label ?? "anchor"}: ${fmt(s.sill.allowShear, 0)} lb allowable shear`,
        "ICC-ES ESR (entered)",
        true,
      ),
    );
  }

  // seismic drift (strength level, ρ = 1.0, §12.12.1)
  const E = post.E;
  const A = post.A;
  const hdItem = holdown?.item;
  const ka = hdStiff ?? s.ka ?? 30000;
  if (!hdStiff && !rod)
    assumptions.push(
      fromDefault("Anchor stiffness", `k_a = ${fmt(ka, 0)} lb/in`, s.ka ? "entered" : "default (Tedds default)", !s.ka),
    );
  // perforated: v = v_max, b = Σb_i (SDPWS 4.3.4.2)
  const bD = psw ? psw.sumLadj : s.b;
  const coD = psw ? psw.Co : 1;
  const vd = dem.QE / (coD * bD);
  const wDd = (0.6 - 0.2 * dem.SDS) * g.D;
  const Td = Math.max(
    0,
    !psw && s.overturning === "full" ? up.QE + (dem.QE * s.h - resist(wDd)) / arm : up.QE + vd * s.h - wDd * tribEnd,
  );
  // rod: elongation at T_δ plus the device and shrinkage (SDPWS Δ_a)
  const da = rod ? (Td * dem.hsx * 12) / (rod.At * 29_000_000) + rod.delta.device + rod.delta.shrink : Td / ka;
  const bend = (8 * vd * s.h ** 3) / (E * A * bD);
  const vdShear = ftao ? Math.max(dem.QE / (ftao.L1 + ftao.L2), (dem.QE * s.h) / s.b / (ftao.ha + ftao.hb)) : vd;
  const shear = (vdShear * s.h) / (1000 * Gac);
  const slip = (s.h * da) / bD;
  const dxe = bend + shear + slip;
  const dx = (dem.Cd * dxe) / dem.Ie;
  const allow = dem.driftFactor * dem.hsx * 12;
  checks.push({
    name: `Seismic drift δ_x = C_d δ_xe / I_e (ASCE 7 Eq. 12.8-15, Table 12.12-1)`,
    category: "serviceability",
    demand: dx,
    capacity: allow,
    ratio: dx / allow,
    pass: dx <= allow,
    combo: "Q_E",
    CD: 1,
    unit: "in",
  });
  const vwd = (s.windService.factor * dem.W) / (coD * bD);
  const Tw0 = Math.max(
    0,
    s.overturning === "full" && !psw
      ? s.windService.factor * up.W + (s.windService.factor * dem.W * s.h - resist(0.6 * g.D)) / arm
      : s.windService.factor * up.W + vwd * s.h - 0.6 * g.D * tribEnd,
  );
  const dw = (8 * vwd * s.h ** 3) / (E * A * bD) + (vwd * s.h) / (1000 * Gac) + (s.h * (Tw0 / ka)) / bD;
  const allowW = (s.h * 12) / s.windService.limitN;
  checks.push({
    name: `Wind deflection (${fmt(s.windService.factor, 2)}W) ≤ h/${fmt(s.windService.limitN, 0)}`,
    category: "serviceability",
    demand: dw,
    capacity: allowW,
    ratio: dw / allowW,
    pass: dw <= allowW,
    combo: `${fmt(s.windService.factor, 2)}W`,
    CD: 1,
    unit: "in",
  });

  const panels = sides.filter((x) => x.row.family === "wsp");
  const wide = [
    panels.some((x) => x.spacing <= 2) && "edge nails at 2 in. o.c.",
    panels.some((x) => x.row.nail === "10d common" && x.spacing <= 3) && "10d nails at 3 in. o.c. or less",
    panels.some((x) => !isParticleboard(x.row) && x.vw > 980) &&
      /[DEF]/.test(dem.seismicSDC) &&
      `v_n over 980 plf in SDC ${dem.seismicSDC}`,
  ].filter(Boolean);
  if (wide.length)
    flags.push(
      `3x nominal framing, or two 2x fastened together, at adjoining panel edges with the edge nails staggered: ${wide.join("; ")} (SDPWS 4.3.7.1, 4.3.6.1.1)`,
    );
  if (panels.length === 2 && panels.some((x) => x.spacing < 6))
    flags.push(
      "Panels on both faces: offset the panel joints to fall on different framing members, or 3x framing with staggered nails at the joints (SDPWS Table 4.3A footnote 6)",
    );
  if (dem.mates === "mixed")
    flags.push(
      `${dem.lineName} has walls of different materials: SDPWS 4.3.5.5 shares the force of a line between walls of the same sheathing material only`,
    );
  flags.push(
    `Blocked panels; edge nailing at all panel edges, ${sides.map((x) => `${x.row.nail} @ ${x.spacing} in. edge / 12 in. field`).join("; ")}`,
  );
  if (dem.stacked) flags.push(`Overturning of ${dem.stacked.mark} above carried down through this wall`);
  if (dem.push)
    assumptions.push(
      fromDefault(
        "Push of walls at an angle",
        `${dem.push.from.join(", ")}: F tan θ shared to the wall lines either side by distance; on this wall E_h ${fmt(dem.push.Eh, 0)} lb, W ${fmt(dem.push.W, 0)} lb, combined with its own force — seismic max(100 % + 30 %), wind max(one direction, 75 % of both)`,
        "ASCE 7 §12.5.3.1; Fig. 27.3-8 Case 3",
      ),
    );
  if (dem.skew)
    assumptions.push(
      fromDefault(
        "Wall at an angle",
        `At ${fmt(dem.skew.angle, 1)}° to X the wall works along ${dem.skew.lines.map((l) => `${l.name} by b cos θ = ${fmt(s.b * l.cos, 2)} ft`).join(" and ")}. ${dem.skew.lines.length > 1 || dem.skew.spring ? "Seismic: 100 % of one direction with 30 % of the other; wind: one direction, or 75 % of both" : "The other direction is carried by the wall lines square to it"}`,
        "ASCE 7 Table 12.3-1 Type 5, §12.5.3.1; Fig. 27.3-8 Case 3",
      ),
    );
  assumptions.push(
    fromDefault(
      "Distribution",
      `${dem.lineName}: line force shared between its walls in proportion to their allowable capacity (equal construction → by length); walls over 2:1 at 2 b / h`,
      "SDPWS-2021 4.3.5.5.1 exception 1",
    ),
    fromDefault(
      "Overturning",
      s.overturning === "full"
        ? "Dead load of the whole segment resists overturning about the middle of the far end post (rigid body); arm from the hold-down anchor to the middle of the far post"
        : "Dead load tributary to the end post only (s / 2) resists overturning; arm = b (Tedds method)",
      "statics",
    ),
  );

  const governing = governingCheck(checks);
  const sideText = sides.map((x) => `${x.row.label}, ${x.row.nail} @ ${x.spacing} in.`).join(" + ");
  return {
    id: s.id,
    mark: s.mark,
    kind: "shearWall",
    title: ftao
      ? "Wood shear wall — force transfer around opening"
      : psw
        ? "Wood shear wall — perforated (SDPWS 4.3.2.3)"
        : "Wood shear wall",
    callout: `${fmtFtIn(s.b)} × ${fmtFtIn(s.h)}: ${sideText}${hdItem ? `; ${hdItem.model}` : ""}`,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [gravityBase(g, s.b, asdCombinations({ asce7: asce7Of(ctx), includeWind: false }))],
    loadLines: lines,
    assumptions,
    flags,
    input: s,
    demand: dem,
    sides,
    vsc,
    vwc,
    windSum,
    asdS,
    comboRule,
    Gac,
    aspect,
    maxAspect,
    Car,
    vAllowS,
    vAllowW,
    vS,
    vW,
    selfPlf,
    arm,
    armParts,
    sillBearing,
    chord,
    Tmax: { seismic: Ts, wind: Tw },
    post,
    Aen,
    tension: { T: Math.max(0, tRow.T), ft, Ft, ratio: ft / Ft, combo: tRow.combo },
    compression: { C: cRow.C, col, combo: cRow.combo },
    holdown,
    hdAnchor,
    rod,
    sill,
    drift: { v: vd, Td, da, ka, bend, shear, slip, dxe, dx, allow, ratio: dx / allow },
    windDefl: { v: vwd, d: dw, allow: allowW, ratio: dw / allowW },
    ftao,
    psw,
  };
}

/** gravity at the base of the segment (bearing wall in the load path): a line reaction, plf, ASD gravity combinations */
function gravityBase(g: LoadVector, b: number, combos: Combination[]) {
  const byType = loadVector(Object.fromEntries(Object.entries(g).map(([t, w]) => [t, w * b])));
  const sums = combos.map((c) => ({ v: combine(g, c), c: c.label }));
  const max = sums.reduce((a, x) => (x.v > a.v ? x : a));
  const min = sums.reduce((a, x) => (x.v < a.v ? x : a));
  return {
    support: 0,
    name: "Base (line, gravity)",
    x: 0,
    byType,
    perFoot: g,
    maxDown: max.v,
    maxDownCombo: max.c,
    minNet: min.v,
    minNetCombo: min.c,
  };
}
