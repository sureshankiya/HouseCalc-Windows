/**
 * WC-# — bolted or lag-screwed wood connection (NDS-2018 / 2024 Ch. 11–12, ASD): a wood main
 * member with wood or steel side member(s), single or double shear, a rectangular fastener group.
 *
 *  - Z by the yield limit equations (NDS 12.3.1, Table 12.3.1A), F_e by NDS Table 12.3.3 /
 *    Eq. 12.3-11 (Hankinson); steel side plate F_es = 1.5 F_u (t ≥ 1/4 in.), 1.375 F_u thinner
 *  - Z' = Z C_D C_M C_t C_g C_Δ (NDS Table 11.3.1); C_g by NDS 11.3.6 (Eq. 11.3-1);
 *    C_Δ and minimum spacing / end / edge distances by NDS 12.5.1 (Tables 12.5.1A–D)
 *  - member loaded perpendicular to grain: shear at the connection V'_r (NDS 3.4.3.3)
 *  - member in tension parallel to grain: net section (NDS 3.8.1) and row / group tear-out
 *    (NDS Appendix E)
 *  - steel side plates: bolt bearing / tear-out and plate tension (AISC 360 J3, J4, ASD)
 *
 * Geometry is entered once for the fastener group: n fasteners per row at s along the load,
 * rows at g across the load; each member's end / edge distances follow from its own grain
 * direction (rows run with the load, NDS 12.5.1 terminology).
 */

import { asdCombinations, combine, loadDurationFactor, relevantCombinations } from "../core/combos";
import { fmt, fmtInFraction } from "../core/fmt";
import { LOAD_TYPES, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import type { Grade, Species } from "../data/sawn";
import { E_STEEL, steelGrade } from "../data/steel";
import { dowelBearingAngle, dowelYieldDouble, dowelYieldSingle } from "../design/dowel";
import { governingCheck, resolveWood, type Check, type ResolvedWood } from "../design/wood";
import { getCycle } from "../core/codes";
import { asce7Of, ndsOf, type DesignContext } from "./common";
import type { MemberResultBase } from "./types";

export interface WoodPiece {
  species: Species;
  grade: Grade;
  size: string;
  plies: number;
  /** angle of load to grain, 0 (parallel) or 90 (perpendicular) */
  theta: 0 | 90;
  /** distance along the grain from the member end to the nearest fastener (θ = 0) or row (θ = 90), in */
  end: number;
  /** θ = 90: distance from the loaded edge to the nearest fastener, in */
  loadedEdge?: number;
  /** θ = 90 bending member: connection within 5d of the member end (NDS 3.4.3.3(a)) */
  nearEnd?: boolean;
}

export interface SteelSide {
  kind: "steel";
  /** plate thickness, in */
  t: number;
  /** plate width across the load, in */
  w: number;
  /** distance along the load from the plate end to the nearest bolt, in */
  end: number;
  grade: string;
}

export type CalcStep = { head: string } | { desc: string; expr: string; pass?: boolean };

export interface WoodConnectionInput {
  id: string;
  mark: string;
  description: string;
  fastener: { type: "bolt" | "lag"; D: number; /** lag screw length under the head, in */ length?: number };
  main: WoodPiece;
  side: ({ kind: "wood" } & WoodPiece) | SteelSide;
  shear: "single" | "double";
  /** fasteners per row (along the load) and their spacing; rows across the load and their spacing */
  n: number;
  s: number;
  rows: number;
  g: number;
  /** sense of the load on the main member when θ_m = 0 */
  sense: "tension" | "compression";
  wet: boolean;
  /** load by type on the connection, lb; positive in the design sense */
  R: LoadVector;
  source: string;
}

export interface WoodConnectionRow {
  combo: string;
  CD: number;
  P: number;
  capacity: number;
  ratio: number;
}

export interface WoodConnectionResult extends MemberResultBase {
  kind: "woodConnection";
  input: WoodConnectionInput;
  /** diameter used in the yield equations (lag screws: root diameter D_r) */
  Dy: number;
  Z: number;
  mode: string;
  Cg: number;
  CDelta: number;
  nf: number;
  rows: WoodConnectionRow[];
  steps: CalcStep[];
  /** minimum distances for the detail */
  req: { member: string; end: number; edge: number; loadedEdge?: number; s: number; g: number }[];
  mainSize: { b: number; d: number };
  sideSize: { b: number; d: number };
}

/** NDS Appendix L Table L2 (lag screws): root diameter D_r and tapered tip length E, in. */
const LAG: Record<string, { Dr: number; E: number }> = {
  "0.375": { Dr: 0.265, E: 7 / 32 },
  "0.5": { Dr: 0.371, E: 5 / 16 },
  "0.625": { Dr: 0.471, E: 13 / 32 },
  "0.75": { Dr: 0.579, E: 1 / 2 },
  "0.875": { Dr: 0.683, E: 19 / 32 },
  "1": { Dr: 0.78, E: 11 / 16 },
};
export const LAG_DIAMETERS = Object.keys(LAG).map(Number);
export const BOLT_DIAMETERS = [0.5, 0.625, 0.75, 0.875, 1];

const inch = (v: number) => `${fmtInFraction(v)} in.`;

/** Group action factor C_g, NDS 11.3.6 (Eq. 11.3-1). EA in lb; s in in.; γ in lb/in. */
export function groupActionFactor(n: number, s: number, EmAm: number, EsAs: number, gamma: number): number {
  if (n <= 1) return 1;
  const u = 1 + gamma * (s / 2) * (1 / EmAm + 1 / EsAs);
  const m = u - Math.sqrt(u * u - 1);
  const REA = Math.min(EsAs / EmAm, EmAm / EsAs);
  return ((m * (1 - m ** (2 * n))) / (n * ((1 + REA * m ** n) * (1 + m) - 1 + m ** (2 * n)))) * ((1 + REA) / (1 - m));
}

/** NDS 12.5.1 minimums for one member (θ = 0 / 90), D ≥ 1/4 in. */
function requirements(theta: 0 | 90, sense: "tension" | "compression", D: number, lD: number) {
  if (theta === 0)
    return {
      endFull: sense === "tension" ? 7 * D : 4 * D,
      endMin: sense === "tension" ? 3.5 * D : 2 * D,
      edge: (g: number) => (lD <= 6 ? 1.5 * D : Math.max(1.5 * D, g / 2)),
      sFull: 4 * D,
      sMin: 3 * D,
      g: 1.5 * D,
    };
  return {
    endFull: 4 * D,
    endMin: 2 * D,
    edge: () => 1.5 * D,
    loadedEdge: 4 * D,
    sFull: 0,
    sMin: 0,
    g: lD <= 2 ? 2.5 * D : lD < 6 ? (5 * lD * D + 10 * D) / 8 : 5 * D,
  };
}

export function designWoodConnection(ctx: DesignContext, c: WoodConnectionInput): WoodConnectionResult {
  const nds = ndsOf(ctx);
  const lag = c.fastener.type === "lag";
  const D = c.fastener.D;
  if (lag && c.shear === "double") throw new Error("Lag screws are single shear only");
  if (lag && !LAG[String(D)]) throw new Error(`Lag screw diameter ${D} in.: use 3/8 to 1 in.`);
  if (!lag && D < 0.5) throw new Error("Bolts smaller than 1/2 in. are not covered");
  const Dy = lag ? LAG[String(D)].Dr : D;
  const Fyb = 45000; // bolts and lag screws D ≥ 3/8 in. (NDS Table 12A–12K footnotes)
  const steps: CalcStep[] = [];
  const checks: Check[] = [];
  const flags: string[] = [];
  const nf = c.n * c.rows;
  const wood = (p: WoodPiece) =>
    resolveWood({ kind: "sawn", species: p.species, grade: p.grade, size: p.size, plies: p.plies }, nds);
  const main = wood(c.main);
  const sideWood = c.side.kind === "wood" ? c.side : undefined;
  const sideW = sideWood ? wood(sideWood) : undefined;
  const plate = c.side.kind === "steel" ? c.side : undefined;
  const pg = plate ? steelGrade(plate.grade) : undefined;
  const nSide = c.shear === "double" ? 2 : 1;

  /* --------------------------------------------------------------- bearing */
  steps.push({ head: "Dowel bearing strength" });
  const theta = Math.max(c.main.theta, sideWood?.theta ?? 0);
  // F_e⊥ with the shank diameter (lower, conservative); D_r in the yield equations for lag screws
  const fm = dowelBearingAngle(main.G, D, c.main.theta);
  steps.push({
    desc: `Main member (θ_m = ${c.main.theta}°)`,
    expr: `G = ${fmt(main.G, 2)}; F_e∥ = 11200 G = ${fmt(fm.Fpar, 0)} psi; F_e⊥ = 6100 G^1.45/√D = ${fmt(fm.Fperp, 0)} psi; F_em = ${fmt(fm.Fe, 0)} psi (NDS Table 12.3.3)`,
  });
  let Fes: number;
  let ls: number;
  if (sideWood && sideW) {
    const fs = dowelBearingAngle(sideW.G, D, sideWood.theta);
    Fes = fs.Fe;
    ls = sideW.b;
    steps.push({
      desc: `Side member (θ_s = ${sideWood.theta}°)`,
      expr: `G = ${fmt(sideW.G, 2)}; F_es = ${fmt(Fes, 0)} psi; l_s = ${fmt(ls, 3)} in`,
    });
  } else {
    const Fu = pg!.Fu * 1000;
    Fes = (plate!.t >= 0.25 ? 1.5 : 1.375) * Fu;
    ls = plate!.t;
    steps.push({
      desc: "Steel side plate",
      expr: `${pg!.label}, t = ${fmt(ls, 3)} in; F_es = ${plate!.t >= 0.25 ? "1.5" : "1.375"} F_u = ${fmt(Fes, 0)} psi`,
    });
  }
  let lm = main.b;
  if (lag) {
    const L = c.fastener.length ?? 0;
    const E = LAG[String(D)].E;
    const p = L - ls - E;
    lm = Math.min(main.b, p);
    steps.push({
      desc: "Lag screw penetration",
      expr: `p = L − l_s − E = ${fmt(L, 3)} − ${fmt(ls, 3)} − ${fmt(E, 3)} = ${fmt(p, 3)} in ≥ 4D = ${fmt(4 * D, 3)} in; l_m = ${fmt(lm, 3)} in; D_r = ${fmt(Dy, 3)} in (NDS Table L2)`,
      pass: p >= 4 * D,
    });
    checks.push({
      name: "Lag screw thread penetration p ≥ 4D (NDS 12.1.4)",
      category: "detailing",
      demand: 4 * D,
      capacity: p,
      ratio: (4 * D) / Math.max(p, 1e-6),
      pass: p >= 4 * D,
      combo: "—",
      CD: 1,
      unit: "in",
    });
    if (L - ls > main.b)
      flags.push(`Lag screw ${inch(L)} long passes through the main member: use a shorter lag or a bolt`);
  }

  /* --------------------------------------------------------------- yield */
  steps.push({ head: `Yield limit equations (NDS 12.3.1, ${c.shear} shear)` });
  const yi = { D: Dy, Fyb, ls, Fes, lm, Fem: fm.Fe, thetaDeg: theta };
  const y = c.shear === "double" ? dowelYieldDouble(yi) : dowelYieldSingle(yi);
  steps.push({
    desc: "Inputs",
    expr: `D = ${fmt(Dy, 3)} in; F_yb = ${fmt(Fyb, 0)} psi; l_m = ${fmt(lm, 3)} in; l_s = ${fmt(ls, 3)} in; R_e = F_em/F_es = ${fmt(y.Re, 3)}; K_θ = 1 + 0.25(θ/90) = ${fmt(y.Ktheta, 3)} (θ = ${theta}°)`,
  });
  steps.push({
    desc: "Modes",
    expr: Object.entries(y.modes)
      .map(([k, v]) => `Z_${k} = ${fmt(v, 0)}`)
      .join("; "),
  });
  steps.push({ desc: "Nominal lateral design value", expr: `Z = ${fmt(y.Z, 0)} lb per fastener (mode ${y.mode})` });

  /* --------------------------------------------------------------- group action */
  steps.push({ head: "Group action factor (NDS 11.3.6)" });
  const gamma = (plate ? 270000 : 180000) * D ** 1.5;
  const groupWidth = Math.max((c.rows - 1) * c.g, 4 * D);
  const areaOf = (theta0: 0 | 90, b: number, d: number) => (theta0 === 0 ? b * d : b * groupWidth);
  const EmAm = main.E * areaOf(c.main.theta, main.b, main.d);
  const EsAs = sideW
    ? nSide * sideW.E * areaOf(sideWood!.theta, sideW.b, sideW.d)
    : nSide * E_STEEL * 1000 * plate!.t * plate!.w;
  const Cg = groupActionFactor(c.n, c.s, EmAm, EsAs, gamma);
  steps.push({
    desc: "C_g",
    expr:
      c.n > 1
        ? `γ = ${plate ? "270,000" : "180,000"} D^1.5 = ${fmt(gamma, 0)} lb/in; E_m A_m = ${fmt(EmAm / 1e6, 1)} × 10⁶ lb; E_s A_s = ${fmt(EsAs / 1e6, 1)} × 10⁶ lb; n = ${c.n}, s = ${fmt(c.s, 2)} in → C_g = ${fmt(Cg, 3)}`
        : "one fastener per row: C_g = 1.00",
  });

  /* --------------------------------------------------------------- geometry */
  steps.push({ head: "Spacing, end and edge distance (NDS 12.5.1)" });
  const lD = Math.min(lm, nSide * ls) / D;
  const req: WoodConnectionResult["req"] = [];
  let CDelta = 1;
  const geo = (name: string, p: WoodPiece, r: ResolvedWood, attached: "wood0" | "wood90" | "steel") => {
    const q = requirements(p.theta, c.sense, D, lD);
    const add = (what: string, ref: string, need: number, have: number, min?: number) => {
      const ok = have >= (min ?? need) - 1e-9;
      checks.push({
        name: `${name}: ${what} (NDS ${ref})`,
        category: "detailing",
        demand: min ?? need,
        capacity: have,
        ratio: (min ?? need) / Math.max(have, 1e-6),
        pass: ok,
        combo: "—",
        CD: 1,
        unit: "in",
      });
      steps.push({
        desc: `${name}: ${what}`,
        expr: `${fmt(have, 2)} in ${ok ? "≥" : "<"} ${min !== undefined && min < need ? `${fmt(min, 2)} in (full value ${fmt(need, 2)} in)` : `${fmt(need, 2)} in`}`,
        pass: ok,
      });
    };
    const delta = (have: number, full: number) => (have >= full ? 1 : have / full);
    add("end distance", "Table 12.5.1B", q.endFull, p.end, q.endMin);
    CDelta = Math.min(CDelta, delta(p.end, q.endFull));
    if (p.theta === 0) {
      if (c.n > 1) {
        add("spacing in a row", "Table 12.5.1C", q.sFull, c.s, q.sMin);
        CDelta = Math.min(CDelta, delta(c.s, q.sFull));
      }
      const edge = (r.d - (c.rows - 1) * c.g) / 2;
      add("edge distance", "Table 12.5.1A", q.edge(c.g), edge);
      if (c.rows > 1) add("spacing between rows", "Table 12.5.1D", q.g, c.g);
      req.push({ member: name, end: q.endFull, edge: q.edge(c.g), s: q.sFull, g: q.g });
    } else {
      const eL = p.loadedEdge ?? 0;
      const eU = r.d - eL - (c.n - 1) * c.s;
      add("loaded edge distance", "Table 12.5.1A", q.loadedEdge!, eL);
      add("unloaded edge distance", "Table 12.5.1A", q.edge(c.g), eU);
      if (c.n > 1) {
        // spacing in a row: as required for the attached member
        if (attached === "wood0") {
          add("spacing in a row (attached member)", "Table 12.5.1C", 4 * D, c.s, 3 * D);
          CDelta = Math.min(CDelta, delta(c.s, 4 * D));
        } else if (attached === "steel")
          add("spacing in a row (steel plate, AISC 360 J3.3)", "Table 12.5.1C", (8 / 3) * D, c.s);
      }
      if (c.rows > 1) add("spacing between rows", "Table 12.5.1D", q.g, c.g);
      req.push({ member: name, end: q.endFull, edge: q.edge(c.g), loadedEdge: q.loadedEdge, s: 4 * D, g: q.g });
    }
  };
  geo("Main member", c.main, main, plate ? "steel" : sideWood!.theta === 0 ? "wood0" : "wood90");
  if (sideWood && sideW) geo("Side member", sideWood, sideW, c.main.theta === 0 ? "wood0" : "wood90");
  if (plate) {
    const minEdge = D <= 0.5 ? 0.75 : D <= 0.625 ? 0.875 : D <= 0.75 ? 1 : D <= 0.875 ? 1.125 : 1.25;
    checks.push({
      name: "Steel plate: end distance ≥ minimum edge distance (AISC 360 Table J3.4)",
      category: "detailing",
      demand: minEdge,
      capacity: plate.end,
      ratio: minEdge / plate.end,
      pass: plate.end >= minEdge,
      combo: "—",
      CD: 1,
      unit: "in",
    });
    steps.push({
      desc: "Steel plate: end distance",
      expr: `${fmt(plate.end, 2)} in ≥ ${fmt(minEdge, 3)} in (AISC 360 Table J3.4)`,
      pass: plate.end >= minEdge,
    });
  }
  steps.push({ desc: "Geometry factor", expr: `C_Δ = ${fmt(CDelta, 3)} (smallest of end and in-row spacing ratios)` });

  /* --------------------------------------------------------------- demand and capacity */
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(c.R[t]) > 1e-9) present[t] = true;
  const combos = relevantCombinations(
    asdCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E }),
    present,
  );
  const CM = c.wet ? 0.7 : 1;
  const Zbase = y.Z * CM * Cg * CDelta * nf;
  const rows: WoodConnectionRow[] = combos.map((k) => {
    const CD = loadDurationFactor(k, present);
    const P = combine(c.R, k);
    const capacity = Zbase * CD;
    return { combo: k.label, CD, P, capacity, ratio: Math.abs(P) / capacity };
  });
  const gov = rows.reduce((a, r) => (r.ratio > a.ratio ? r : a), rows[0]);
  steps.push({ head: "Connection capacity (ASD)" });
  steps.push({
    desc: "Adjusted value",
    expr: `Z' = Z C_D C_M C_t C_g C_Δ = ${fmt(y.Z, 0)} × C_D × ${CM} × 1.00 × ${fmt(Cg, 3)} × ${fmt(CDelta, 3)} = ${fmt(Zbase / nf, 0)} C_D lb per fastener`,
  });
  steps.push({
    desc: `Governing (${gov.combo})`,
    expr: `P = ${fmt(Math.abs(gov.P), 0)} lb ≤ n_f Z' = ${nf} × ${fmt(gov.capacity / nf, 0)} = ${fmt(gov.capacity, 0)} lb (C_D = ${fmt(gov.CD, 2)})`,
    pass: gov.ratio <= 1,
  });
  checks.unshift({
    name: `Fastener group lateral capacity, ${nf} ${lag ? "lag screws" : "bolts"} (NDS 12.3.1, mode ${y.mode})`,
    demand: Math.abs(gov.P),
    capacity: gov.capacity,
    ratio: gov.ratio,
    pass: gov.ratio <= 1,
    combo: gov.combo,
    CD: gov.CD,
    unit: "lb",
  });

  /* --------------------------------------------------------------- members */
  const memberChecks = (name: string, p: WoodPiece, r: ResolvedWood) => {
    const worst = (sign: 1 | -1) =>
      rows.reduce<{ P: number; CD: number; combo: string } | undefined>((a, k) => {
        const v = sign * k.P;
        return v > 0 && (!a || v / k.CD > a.P / a.CD) ? { P: v, CD: k.CD, combo: k.combo } : a;
      }, undefined);
    if (p.theta === 90) {
      steps.push({ head: `${name}: shear at the connection (NDS 3.4.3.3)` });
      const Fv = r.Fv * (c.wet ? r.CM.Fv : 1);
      for (const [sign, edge] of [
        [1, p.loadedEdge ?? 0],
        [-1, r.d - (p.loadedEdge ?? 0) - (c.n - 1) * c.s],
      ] as const) {
        const w = worst(sign);
        if (!w) continue;
        const de = edge + (c.n - 1) * c.s;
        const k = p.nearEnd === false ? 1 : (de / r.d) ** 2;
        const Vr = (2 / 3) * Fv * w.CD * r.b * de * k;
        const ratio = w.P / Vr;
        steps.push({
          desc: sign === 1 ? "Design load" : "Reversed load",
          expr: `d_e = ${fmt(de, 2)} in; V'_r = (2/3) F'_v b d_e${p.nearEnd === false ? "" : "(d_e/d)²"} = (2/3)(${fmt(Fv * w.CD, 0)})(${fmt(r.b, 2)})(${fmt(de, 2)})${p.nearEnd === false ? "" : `(${fmt(de / r.d, 3)})²`} = ${fmt(Vr, 0)} lb ≥ V = ${fmt(w.P, 0)} lb [${w.combo}]`,
          pass: ratio <= 1,
        });
        checks.push({
          name: `${name}: shear at connection${sign === -1 ? " (reversed load)" : ""}, d_e = ${fmt(de, 2)} in (NDS 3.4.3.3)`,
          demand: w.P,
          capacity: Vr,
          ratio,
          pass: ratio <= 1,
          combo: w.combo,
          CD: w.CD,
          unit: "lb",
        });
      }
      return;
    }
    const w = worst(c.sense === "tension" ? 1 : -1);
    if (!w) return;
    steps.push({ head: `${name}: tension parallel to grain at the fasteners` });
    const dh = D + 1 / 16;
    const Ft = r.Ft * r.CFt * (c.wet ? r.CM.Ft : 1) * w.CD;
    const Fv = r.Fv * (c.wet ? r.CM.Fv : 1) * w.CD;
    const An = r.b * (r.d - c.rows * dh);
    const Tn = Ft * An;
    const scrit = c.n > 1 ? Math.min(p.end, c.s) : p.end;
    const ZRT1 = c.n * Fv * r.b * scrit;
    const ZRT = c.rows * ZRT1;
    const items: Array<[string, string, number, string]> = [
      [
        "Net section",
        "NDS 3.8.1",
        Tn,
        `A_n = b(d − n_rows d_h) = ${fmt(r.b, 2)}(${fmt(r.d, 2)} − ${c.rows} × ${fmt(dh, 3)}) = ${fmt(An, 2)} in²; F'_t A_n = ${fmt(Ft, 0)} × ${fmt(An, 2)} = ${fmt(Tn, 0)} lb`,
      ],
      [
        "Row tear-out",
        "NDS Appendix E",
        ZRT,
        `Z'_RT = n_rows n F'_v t s_crit = ${c.rows} × ${c.n} × ${fmt(Fv, 0)} × ${fmt(r.b, 2)} × ${fmt(scrit, 2)} = ${fmt(ZRT, 0)} lb`,
      ],
    ];
    if (c.rows > 1) {
      const Agn = r.b * ((c.rows - 1) * c.g - (c.rows - 1) * dh);
      const ZGT = ZRT1 / 2 + ZRT1 / 2 + Ft * Agn;
      items.push([
        "Group tear-out",
        "NDS Appendix E",
        ZGT,
        `Z'_GT = Z'_RT1/2 + Z'_RTn/2 + F'_t A_group,net = ${fmt(ZRT1, 0)} + ${fmt(Ft, 0)} × ${fmt(Agn, 2)} = ${fmt(ZGT, 0)} lb`,
      ]);
    }
    for (const [what, ref, cap, expr] of items) {
      const ratio = w.P / cap;
      steps.push({ desc: what, expr: `${expr} ≥ T = ${fmt(w.P, 0)} lb [${w.combo}]`, pass: ratio <= 1 });
      checks.push({
        name: `${name}: ${what.toLowerCase()} (${ref})`,
        demand: w.P,
        capacity: cap,
        ratio,
        pass: ratio <= 1,
        combo: w.combo,
        CD: w.CD,
        unit: "lb",
      });
    }
  };
  memberChecks("Main member", c.main, main);
  if (sideWood && sideW) memberChecks("Side member", { ...sideWood, end: sideWood.end }, sideW);

  /* --------------------------------------------------------------- steel plate (AISC 360, ASD) */
  if (plate && pg) {
    steps.push({ head: `Steel side plate${nSide > 1 ? "s" : ""} (AISC 360, ASD)` });
    const Pmax = Math.max(...rows.map((k) => Math.abs(k.P)));
    const govP = rows.find((k) => Math.abs(k.P) === Pmax)!;
    const Pp = Pmax / nSide;
    const dh = D + (D >= 1 ? 0.125 : 1 / 16);
    const Fu = pg.Fu * 1000;
    const Fy = pg.Fy * 1000;
    const t = plate.t;
    const lcEnd = plate.end - dh / 2;
    const lcIn = c.s - dh;
    const rb = (lc: number) => Math.min(1.2 * lc * t * Fu, 2.4 * D * t * Fu);
    const Rn = c.rows * (rb(lcEnd) + (c.n - 1) * rb(lcIn));
    const bear = Rn / 2;
    const plateCheck = (what: string, ref: string, cap: number, expr: string) => {
      const ratio = Pp / cap;
      steps.push({ desc: what, expr: `${expr} ≥ P/plate = ${fmt(Pp, 0)} lb`, pass: ratio <= 1 });
      checks.push({
        name: `Plate: ${what.toLowerCase()} (AISC 360 ${ref})`,
        demand: Pp,
        capacity: cap,
        ratio,
        pass: ratio <= 1,
        combo: govP.combo,
        CD: 1,
        unit: "lb",
      });
    };
    plateCheck(
      "Bolt bearing / tear-out",
      getCycle(ctx.cycleId).aisc360 === "AISC 360-22" ? "J3.11" : "J3.10",
      bear,
      `R_n = Σ min(1.2 l_c t F_u, 2.4 d t F_u), l_c = ${fmt(lcEnd, 3)} in (end), ${fmt(lcIn, 3)} in (interior) → R_n/Ω = ${fmt(Rn, 0)}/2.00 = ${fmt(bear, 0)} lb`,
    );
    const Ag = t * plate.w;
    plateCheck(
      "Gross section yielding",
      "J4.1(a)",
      (Fy * Ag) / 1.67,
      `F_y A_g/Ω = ${fmt(Fy, 0)} × ${fmt(Ag, 3)}/1.67 = ${fmt((Fy * Ag) / 1.67, 0)} lb`,
    );
    if (c.main.theta === 0 && c.sense === "tension") {
      const An = t * (plate.w - c.rows * (dh + 1 / 16));
      plateCheck(
        "Net section rupture",
        "J4.1(b)",
        (Fu * An) / 2,
        `F_u A_n/Ω = ${fmt(Fu, 0)} × ${fmt(An, 3)}/2.00 = ${fmt((Fu * An) / 2, 0)} lb`,
      );
      const Lv = plate.end + (c.n - 1) * c.s;
      const Agv = 2 * t * Lv;
      const Anv = Agv - 2 * t * (c.n - 0.5) * (dh + 1 / 16);
      const Ant = t * (c.rows - 1) * (c.g - (dh + 1 / 16));
      const Rbs = Math.min(0.6 * Fu * Anv + Fu * Ant, 0.6 * Fy * Agv + Fu * Ant);
      plateCheck(
        "Block shear",
        "J4.3",
        Rbs / 2,
        `A_gv = ${fmt(Agv, 3)}, A_nv = ${fmt(Anv, 3)}, A_nt = ${fmt(Ant, 3)} in²; R_n = min(0.6 F_u A_nv, 0.6 F_y A_gv) + U_bs F_u A_nt = ${fmt(Rbs, 0)} lb; R_n/Ω = ${fmt(Rbs / 2, 0)} lb`,
      );
    }
    if (c.main.theta === 90 && (c.n - 1) * c.s > 5)
      flags.push(
        "Steel side plates restrain shrinkage across the grain: fasteners spread more than 5 in. across the grain — slot the plate holes vertically or split the plate",
      );
  }

  /* --------------------------------------------------------------- result */
  const fastenerText = lag
    ? `${fmtInFraction(D)}" dia. x ${fmtInFraction(c.fastener.length ?? 0)}" lag screws`
    : `${fmtInFraction(D)}" dia. A307 bolts w/ nuts & washers`;
  const sideText = plate
    ? `${nSide > 1 ? "(2) " : ""}PL ${fmtInFraction(plate.t)}" x ${fmtInFraction(plate.w)}" ${pg!.label}`
    : `${nSide > 1 ? "(2) " : ""}${sideWood!.size} ${sideWood!.species} ${sideWood!.grade}`;
  const callout = `(${nf}) ${fastenerText}${c.rows > 1 ? `, ${c.rows} rows of ${c.n}` : ""} @ ${fmtInFraction(c.s)}" o.c.; ${c.main.plies > 1 ? `(${c.main.plies}) ` : ""}${c.main.size} ${c.main.species} ${c.main.grade} main member, ${sideText}`;
  const assumptions: AssumptionEntry[] = [
    fromDefault(
      "Fastener bending yield",
      `F_yb = 45,000 psi (${lag ? "lag screws ≥ 3/8 in." : "ASTM A307 bolts"})`,
      "NDS Appendix I / Table 12 footnotes",
    ),
    fromDefault("Temperature", "C_t = 1.00 (sustained temperature ≤ 100 °F)", "NDS Table 11.3.4"),
    fromDefault(
      "Moisture",
      c.wet
        ? "wet service: C_M = 0.7 (lateral), wet-service factors on F_v, F_t"
        : "dry service, fabricated dry: C_M = 1.0",
      "NDS Table 11.3.3",
    ),
  ];
  if (lag)
    assumptions.push(
      fromDefault(
        "Lag screw diameter",
        `root diameter D_r = ${fmt(Dy, 3)} in. used in the yield equations (conservative)`,
        "NDS Table L2",
      ),
    );
  if (plate) assumptions.push(fromDefault("Steel modulus", `E_s = ${fmt(E_STEEL, 0)} ksi for C_g`, "AISC 360"));
  if (rows.some((k) => k.P < -1e-6) && rows.some((k) => k.P > 1e-6))
    flags.push("Load reverses under some combinations: both senses checked for member shear / tension");
  return {
    id: c.id,
    mark: c.mark,
    kind: "woodConnection",
    title: lag ? "Lag-screwed wood connection" : "Bolted wood connection",
    callout,
    pass: checks.every((k) => k.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines: [],
    assumptions,
    flags,
    input: c,
    Dy,
    Z: y.Z,
    mode: y.mode,
    Cg,
    CDelta,
    nf,
    rows,
    steps,
    req,
    mainSize: { b: main.b, d: main.d },
    sideSize: sideW ? { b: sideW.b, d: sideW.d } : { b: plate!.t, d: plate!.w },
  };
}
