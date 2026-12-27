/**
 * Reinforced-concrete framing (ACI 318-19), normal-weight concrete:
 *  - CB-# beams: simple, continuous (3 spans), cantilevered or fixed-end; tension-controlled flexure with bars
 *    in layers, minimum steel, crack-control spacing, shear with stirrups in an end zone and a balance spacing,
 *    immediate and long-term deflection with I_e
 *  - S-# one-way slabs: a 12 in. strip with bottom, top and temperature bars, shear without stirrups
 *  - CC-# tied rectangular columns: P–M strength about both axes, moment magnification (nonsway), minimum
 *    eccentricity, ties, bearing on the footing and dowels
 *  - SG-# slabs on grade: minimum thickness, a wheel or point load by Westergaard's interior stress against the
 *    plain-concrete strength, soil pressure
 *
 * Loads arrive by type (lb, plf) from the load path; reactions go on unfactored by type.
 */

import { analyseBeam, memberLength, patternEnvelope, type BeamLoad } from "../analysis/beam";
import { getCycle } from "../core/codes";
import { asdCombinations, combine, relevantCombinations, strengthCombinations, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import {
  bar,
  beta1,
  flexure,
  hookedLdh,
  momentAtAxial,
  oneWayShear,
  sectionStrength,
  straightLd,
} from "../design/concrete";
import { governingCheck, type Check } from "../design/wood";
import {
  asce7Of,
  extraToBeamLoads,
  resolveDead,
  resolveDeflection,
  resolveLive,
  type DeadRef,
  type DeflectionInput,
  type DesignContext,
  type ExtraLoad,
  type LiveRef,
  type LoadLine,
} from "./common";
import { areaWallLoads, type AreaLoad, type WallAbove } from "./distributed";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { supportName, type MemberReaction, type MemberResultBase } from "./types";

export const concreteE = (fc: number) => 57000 * Math.sqrt(fc);
const kft = (lbft: number) => `${fmt(lbft / 1000, 2)} kip-ft`;
const kip = (lb: number) => `${fmt(lb / 1000, 2)} kip`;

export interface BeamBars {
  size: string;
  count: number;
}
export interface SlabBars {
  size: string;
  /** o.c., in */
  spacing: number;
}

interface FlexuralInput {
  id: string;
  mark: string;
  description: string;
  spans: number[];
  leftCantilever?: number;
  rightCantilever?: number;
  fixedLeft?: boolean;
  fixedRight?: boolean;
  extra: ExtraLoad[];
  h: number;
  /** clear cover to the outer steel (stirrups of a beam, bars of a slab), in */
  cover: number;
  fc: number;
  fy: number;
  /** width of the supports along the span, in */
  support: number;
  deflection: DeflectionInput;
  /** share of the live load that stays on (long-term deflection) */
  sustained: number;
  selfWeight: boolean;
  /** cast with columns: rotational stiffness at each support, lb-in per radian, for the gross section of the beam */
  restraint?: number[];
}
export interface ConcreteBeamInput extends FlexuralInput {
  b: number;
  bottom: BeamBars;
  top: BeamBars;
  /** two-leg closed stirrups: spacing in the end zones and over the rest, in */
  stirrup: { size: string; end: number; rest: number };
  area: AreaLoad[];
  walls: WallAbove[];
}
export interface ConcreteSlabInput extends FlexuralInput {
  bottom: SlabBars;
  top: SlabBars;
  temp: SlabBars;
  dead: DeadRef;
  live: LiveRef;
}

export interface FlexuralDiagrams {
  x: number[];
  Mmax: number[];
  Mmin: number[];
  shearX: number[];
  Vmax: number[];
  Vmin: number[];
  defl: number[];
  comboLabel: string;
  deflLabel: string;
  patterned: boolean;
}

interface FlexuralResult extends MemberResultBase, CalcSheetData {
  totalLength: number;
  supports: number[];
  analysis: ReturnType<typeof analyseBeam>;
  diagrams: FlexuralDiagrams;
  /** design strength, lb-ft and lb (a slab: per foot) */
  phiMpos: number;
  phiMneg: number;
  phiV: number;
}
export interface ConcreteBeamResult extends FlexuralResult {
  kind: "concreteBeam";
  input: ConcreteBeamInput;
  /** bars in one layer, bottom and top; length of the close stirrups at each support face, ft */
  layers: { bottom: number; top: number };
  endZone: number;
  /** effective depth in shear, in, and the design shear strength outside the close stirrups, lb */
  d: number;
  phiVrest: number;
}
export interface ConcreteSlabResult extends FlexuralResult {
  kind: "concreteSlab";
  input: ConcreteSlabInput;
}

const present = (loads: BeamLoad[]) => {
  const out: Partial<Record<LoadType, boolean>> = { D: true };
  for (const l of loads) if (Math.abs(l.P ?? 0) + Math.abs(l.w1 ?? 0) + Math.abs(l.w2 ?? 0) > 0) out[l.type] = true;
  return out;
};

type Analysis = ReturnType<typeof analyseBeam>;
/** pattern envelope of a combination, stations of the analysis */
function envelope(a: Analysis, c: Combination, field: "M" | "VL" | "VR" | "defl", sign: 1 | -1) {
  const out = a.x.map(() => 0);
  for (const t of LOAD_TYPES) {
    const f = c.factors[t] ?? 0;
    if (!f) continue;
    const e = patternEnvelope(a, t, field);
    const src = f > 0 === sign > 0 ? e.max : e.min;
    for (let i = 0; i < out.length; i++) out[i] += f * src[i];
  }
  return out;
}
function reactionOf(a: Analysis, c: Combination, i: number, sign: 1 | -1) {
  let r = 0;
  for (const t of LOAD_TYPES) {
    const f = c.factors[t] ?? 0;
    if (!f) continue;
    const pats = a.patterns[t];
    if (pats) r += f * pats.reduce((s, p) => s + (f > 0 === sign > 0 ? Math.max(0, p.R[i]) : Math.min(0, p.R[i])), 0);
    else r += f * a.byType[t].R[i];
  }
  return r;
}

/** most bars that fit in one layer: 1 in., d_b or 4/3 of 3/4 in. aggregate clear (25.2.1) */
export function barsPerLayer(b: number, cover: number, stirrup: number, db: number) {
  const clear = Math.max(1, db);
  return Math.max(1, Math.floor((b - 2 * (cover + stirrup) + clear) / (db + clear)));
}
/** depth of the centroid of a set of bars from the near face, bars in layers 1 in. clear (25.2.2), in */
function centroid(count: number, perLayer: number, cover: number, stirrup: number, db: number) {
  let left = count;
  let sum = 0;
  for (let k = 0; left > 0; k++) {
    const n = Math.min(left, perLayer);
    sum += n * (cover + stirrup + db / 2 + k * (db + Math.max(1, db)));
    left -= n;
  }
  return sum / count;
}

/** cracked inertia of a rectangular section with tension steel only, in⁴ */
export function crackedInertia(b: number, d: number, As: number, fc: number) {
  const n = 29_000_000 / concreteE(fc);
  const k = Math.sqrt(2 * ((n * As) / (b * d)) + ((n * As) / (b * d)) ** 2) - (n * As) / (b * d);
  return { n, k, I: (b * (k * d) ** 3) / 3 + n * As * (d - k * d) ** 2 };
}
/** effective inertia, Table 24.2.3.5 */
export const effectiveInertia = (Ma: number, Mcr: number, Ig: number, Icr: number) =>
  Ma <= (2 / 3) * Mcr ? Ig : Math.min(Ig, Icr / (1 - (((2 / 3) * Mcr) / Ma) ** 2 * (1 - Icr / Ig)));

interface Face {
  As: number;
  d: number;
  db: number;
  label: string;
  /** centre spacing of the outer bars, in */
  s: number;
  /** clear cover to these bars, in */
  cc: number;
}

/** adds a check and says whether it passes */
const adder =
  (checks: Check[]) =>
  (name: string, demand: number, capacity: number, unit: string, combo: string, category?: Check["category"]) => {
    const ratio = capacity > 0 ? demand / capacity : demand > 0 ? 99 : 0;
    const pass = ratio <= 1 + 1e-9;
    checks.push({ name, demand, capacity, ratio, pass, combo, CD: 1, unit, ...(category ? { category } : {}) });
    return pass;
  };

/** everything a beam and a slab strip share: analysis, flexure, deflection, reactions */
function flexural(
  ctx: DesignContext,
  i: FlexuralInput,
  b: number,
  loads: BeamLoad[],
  bottom: Face,
  top: Face,
  slab: boolean,
) {
  const g = {
    spans: i.spans,
    leftCantilever: i.leftCantilever,
    rightCantilever: i.rightCantilever,
    fixedLeft: i.fixedLeft,
    fixedRight: i.fixedRight,
    springs: i.restraint,
  };
  const Ig = (b * i.h ** 3) / 12;
  const Ec = concreteE(i.fc);
  const a = analyseBeam(g, Ec * Ig, loads);
  const has = present(loads);
  const opts = { asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!has.W, includeSeismic: !!has.E };
  const combos = relevantCombinations(strengthCombinations(opts), has);
  const asd = relevantCombinations(asdCombinations(opts), has);
  const calc: CalcLine[] = [];
  const checks: Check[] = [];
  const add = adder(checks);
  const per = slab ? "/ft" : "";

  // flexure, both faces
  const most = (sign: 1 | -1) =>
    combos
      .map((c) => ({ c, M: Math.max(0, ...envelope(a, c, "M", sign).map((v) => v * sign)) }))
      .reduce((x, y) => (y.M > x.M ? y : x));
  const pos = most(1);
  const neg = most(-1);
  const strength = (f: Face) => flexure(f.As, b, f.d, i.fc, i.fy);
  const AsMinOf = (f: Face, Mu: number, fl: ReturnType<typeof strength>) => {
    if (slab)
      return { v: 0.0018 * b * i.h, text: `0.0018 A_g = 0.0018 × ${fmt(b, 0)} × ${fmt(i.h, 2)}`, ref: "7.6.1.1" };
    const least = (Math.max(3 * Math.sqrt(i.fc), 200) * b * f.d) / i.fy;
    // 9.6.1.3: not needed where the steel is a third more than the moment asks for
    const need = ((4 / 3) * f.As * (Mu * 12)) / fl.phiMn;
    return need < least && need <= f.As
      ? { v: need, text: `4/3 of the steel required by analysis`, ref: "9.6.1.3" }
      : {
          v: least,
          text: `max(3√f'c, 200) b d / f_y = ${fmt(Math.max(3 * Math.sqrt(i.fc), 200), 0)} × ${fmt(b, 1)} × ${fmt(f.d, 2)} / ${fmt(i.fy, 0)}`,
          ref: "9.6.1.2",
        };
  };
  const strain = i.fy / 29_000_000 + 0.003;
  const face = (f: Face, Mu: { c: Combination; M: number }, name: string) => {
    const fl = strength(f);
    const min = AsMinOf(f, Mu.M, fl);
    // 24.3.2 with f_s = 2/3 f_y
    const fs = (2 / 3) * i.fy;
    const crack = Math.min(15 * (40000 / fs) - 2.5 * f.cc, 12 * (40000 / fs));
    const sMax = slab ? Math.min(crack, 3 * i.h, 18) : crack;
    calc.push(
      {
        head: `Flexure, ${name} — ACI 318-19 22.2`,
        desc: "Reinforcement",
        expr: `${f.label}: A_s = ${fmt(f.As, 3)} in²${per}; d = ${fmt(f.d, 2)} in; a = A_s f_y / (0.85 f'c b) = ${fmt(fl.a, 3)} in; c = a / β_1 = ${fmt(fl.c, 3)} in (β_1 = ${fmt(beta1(i.fc), 3)})`,
      },
      {
        desc: "Tension-controlled section (9.3.3.1, Table 21.2.2)",
        expr: `ε_t = 0.003 (d − c) / c = ${fmt(fl.epsT, 5)} ≥ ε_ty + 0.003 = ${fmt(strain, 5)}; φ = ${fmt(fl.phi, 2)}`,
        pass: fl.epsT >= strain,
      },
      {
        desc: "Design strength",
        expr: `φM_n = φ A_s f_y (d − a/2) = ${kft(fl.phiMn / 12)}${per} ≥ M_u = ${kft(Mu.M)}${per} (${Mu.c.label})`,
        pass: Mu.M <= fl.phiMn / 12,
      },
      {
        desc: `Minimum steel (${min.ref})`,
        expr: `A_s,min = ${min.text} = ${fmt(min.v, 3)} in² ≤ A_s = ${fmt(f.As, 3)} in²`,
        pass: f.As >= min.v - 1e-9,
      },
      {
        desc: slab ? "Bar spacing (7.7.2.3, 24.3.2)" : "Bar spacing for crack control (24.3.2)",
        expr: `s = ${fmt(f.s, 1)} in ≤ ${slab ? "min(3h, 18 in, " : ""}min[15 (40,000 / f_s) − 2.5 c_c, 12 (40,000 / f_s)]${slab ? ")" : ""} = ${fmt(sMax, 1)} in (f_s = 2/3 f_y, c_c = ${fmt(f.cc, 2)} in)`,
        pass: f.s <= sMax + 1e-9,
      },
    );
    add(`Flexure, ${name} (ACI 318-19 22.2)`, Mu.M, fl.phiMn / 12, "lb-ft", Mu.c.label);
    add(`Tension-controlled, ${name} (9.3.3.1)`, strain, fl.epsT, "", "—", "detailing");
    add(`Minimum steel, ${name} (${min.ref})`, min.v, f.As, "in²", "—", "detailing");
    add(`Bar spacing, ${name} (${slab ? "7.7.2.3, 24.3.2" : "24.3.2"})`, f.s, sMax, "in", "—", "detailing");
    return fl;
  };
  const fp = face(bottom, pos, "positive moment");
  const fn = neg.M > 1 ? face(top, neg, "negative moment") : strength(top);

  // deflection, 24.2: I_e of each segment at midspan (a cantilever: at its support, 24.2.3.7)
  const lim = resolveDeflection(i.deflection);
  const fr = 7.5 * Math.sqrt(i.fc);
  const Mcr = (fr * Ig) / (i.h / 2) / 12;
  const D = patternEnvelope(a, "D", "defl").max;
  const Dm = patternEnvelope(a, "D", "M").max;
  const live: LoadType[] = has.L ? ["L"] : has.Lr ? ["Lr"] : has.S ? ["S"] : [];
  const roofish = !has.L && live.length > 0;
  const Lx = live.length ? patternEnvelope(a, live[0], "defl") : { max: D.map(() => 0), min: D.map(() => 0) };
  const Lm = live.length ? patternEnvelope(a, live[0], "M") : { max: D.map(() => 0), min: D.map(() => 0) };
  const sus = roofish ? 0 : i.sustained;
  const icrP = crackedInertia(b, bottom.d, bottom.As, i.fc);
  const icrN = crackedInertia(b, top.d, top.As, i.fc);
  const total = a.totalLength;
  const segs = a.segments.map(([s, e], k) => {
    const cant =
      (k === 0 && (i.leftCantilever ?? 0) > 0) || (k === a.segments.length - 1 && (i.rightCantilever ?? 0) > 0);
    const at = a.x.map((x, j) => ({ x, j })).filter((q) => q.x >= s - 1e-9 && q.x <= e + 1e-9);
    const M = (f: (j: number) => number) => Math.max(1e-6, ...at.map((q) => f(q.j)));
    const MD = M((j) => (cant ? -Dm[j] : Dm[j]));
    const MT = M((j) => (cant ? -(Dm[j] + Lm.min[j]) : Dm[j] + Lm.max[j]));
    const icr = cant ? icrN : icrP;
    const IeD = effectiveInertia(MD, Mcr, Ig, icr.I);
    const IeT = effectiveInertia(MT, Mcr, Ig, icr.I);
    const peak = (f: (j: number) => number) => Math.max(0, ...at.map((q) => Math.abs(f(q.j))));
    const dD = (peak((j) => D[j]) * Ig) / IeD;
    const dT =
      (Math.max(
        peak((j) => D[j] + Lx.max[j]),
        peak((j) => D[j] + Lx.min[j]),
      ) *
        Ig) /
      IeT;
    const dL = Math.max(0, dT - dD);
    // 24.2.4.1.1: λ_Δ = ξ / (1 + 50 ρ'), ξ = 2.0 (5 years or more), ρ' taken as 0
    const long = 2 * (dD + sus * dL);
    const L = (cant ? 2 : 1) * (e - s) * 12;
    return {
      s,
      e,
      cant,
      MD,
      MT,
      IeD,
      IeT,
      icr,
      dD,
      dL,
      long,
      tot: long + dL,
      live: L / lim.live,
      total: L / lim.total,
    };
  });
  calc.push(
    {
      head: "Deflection — ACI 318-19 24.2",
      desc: "Section",
      expr: `I_g = b h³ / 12 = ${fmt(Ig, 0)} in⁴; E_c = 57,000 √f'c = ${fmt(Ec / 1000, 0)} ksi; f_r = 7.5 √f'c = ${fmt(fr, 0)} psi; M_cr = f_r I_g / y_t = ${kft(Mcr)}`,
    },
    {
      desc: "Cracked section",
      expr: `n = E_s / E_c = ${fmt(icrP.n, 2)}; k = ${fmt(icrP.k, 3)}; I_cr = b (kd)³ / 3 + n A_s (d − kd)² = ${fmt(icrP.I, 0)} in⁴`,
    },
  );
  for (const s of segs) {
    const where = `${s.cant ? "cantilever " : ""}${fmt(s.s, 2)}–${fmt(s.e, 2)} ft`;
    calc.push(
      {
        desc: `Effective inertia, ${where} (24.2.3.5)`,
        expr: `M_a = ${kft(s.MT)}${per} (D + ${live[0] ?? "—"}): I_e = ${fmt(s.IeT, 0)} in⁴; M_a = ${kft(s.MD)}${per} (D): I_e = ${fmt(s.IeD, 0)} in⁴`,
      },
      {
        desc: "Immediate, live load",
        expr: `Δ_L = Δ_D+L − Δ_D = ${fmt(s.dL, 3)} in ≤ ${s.cant ? "2" : ""}ℓ / ${fmt(lim.live, 0)} = ${fmt(s.live, 3)} in`,
        pass: s.dL <= s.live,
      },
      {
        desc: "Long-term plus live load (24.2.4)",
        expr: `λ_Δ = ξ / (1 + 50ρ') = 2.0; Δ = 2.0 (Δ_D + ${fmt(sus, 2)} Δ_L) + Δ_L = ${fmt(s.tot, 3)} in ≤ ${s.cant ? "2" : ""}ℓ / ${fmt(lim.total, 0)} = ${fmt(s.total, 3)} in`,
        pass: s.tot <= s.total,
      },
    );
    if (live.length) add(`Deflection, immediate live — ${where}`, s.dL, s.live, "in", live[0], "serviceability");
    add(`Deflection, long-term plus live — ${where}`, s.tot, s.total, "in", "D + transient", "serviceability");
  }

  const reactions: MemberReaction[] = a.supports.map((x, k) => {
    const v = zeroLoads();
    for (const t of LOAD_TYPES) {
      const pats = a.patterns[t];
      v[t] = pats ? pats.reduce((s, q) => s + Math.max(0, q.R[k]), 0) : a.byType[t].R[k];
    }
    // a load on any spans: the parts of one sign together; the others act as they are
    const couple = (sign: 1 | -1) => {
      const m = zeroLoads();
      for (const t of LOAD_TYPES)
        m[t] = a.patterns[t]
          ? a.patterns[t].reduce((s, q) => s + (q.Mr[k] * sign > 0 ? q.Mr[k] : 0), 0)
          : a.byType[t].Mr[k];
      return m;
    };
    const down = asd.map((c) => ({ c, R: reactionOf(a, c, k, 1) })).reduce((p, q) => (q.R > p.R ? q : p));
    const net = asd.map((c) => ({ c, R: reactionOf(a, c, k, -1) })).reduce((p, q) => (q.R < p.R ? q : p));
    return {
      support: k,
      name: supportName(k),
      x,
      byType: v,
      ...(slab ? { perFoot: v } : {}),
      ...((i.restraint?.[k] ?? 0) > 0 ? { couple: { hi: couple(1), lo: couple(-1) } } : {}),
      maxDown: down.R,
      maxDownCombo: down.c.label,
      minNet: net.R,
      minNetCombo: net.c.label,
    };
  });

  const gov = pos.M / fp.phiMn >= neg.M / fn.phiMn ? pos.c : neg.c;
  const steps = (sign: 1 | -1) => {
    const L = envelope(a, gov, "VL", sign);
    const R = envelope(a, gov, "VR", sign);
    return L.flatMap((v, k) => [v, R[k]]);
  };
  const scale = a.x.map((x) => {
    const s = segs.find((q) => x >= q.s - 1e-9 && x <= q.e + 1e-9)!;
    return Ig / s.IeT;
  });
  const diagrams: FlexuralDiagrams = {
    x: a.x,
    Mmax: envelope(a, gov, "M", 1),
    Mmin: envelope(a, gov, "M", -1),
    shearX: a.x.flatMap((x) => [x, x]),
    Vmax: steps(1),
    Vmin: steps(-1),
    defl: a.x.map((_, k) => (D[k] + Lx.max[k]) * scale[k]),
    comboLabel: gov.label,
    deflLabel: `D${live[0] ? ` + ${live[0]}` : ""}, immediate, with I_e`,
    patterned: Object.keys(a.patterns).length > 0,
  };
  return { a, combos, calc, checks, add, fp, fn, pos, neg, reactions, diagrams, total, per };
}

/** factored shear at the critical section, d from each support face (at the face where a point load stands closer) */
function criticalShears(a: Analysis, combos: Combination[], loads: BeamLoad[], c: number, d: number) {
  let out = { V: 0, combo: "—", x: 0 };
  const total = a.totalLength;
  for (const xs of a.supports)
    for (const side of [-1, 1] as const) {
      const face = xs + (side * c) / 24;
      if (face <= 0 || face >= total) continue;
      const crit = face + (side * d) / 12;
      const near = loads.some((l) => l.kind === "point" && (l.x! - face) * side >= 0 && (l.x! - crit) * side <= 0);
      const at = near ? face : Math.min(Math.max(crit, 0), total);
      for (const combo of combos)
        for (const sign of [1, -1] as const) {
          const v = envelope(a, combo, side > 0 ? "VR" : "VL", sign);
          const k = a.x.findIndex((x) => x >= at - 1e-9);
          const V =
            k <= 0
              ? Math.abs(v[0])
              : Math.abs(v[k - 1] + ((v[k] - v[k - 1]) * (at - a.x[k - 1])) / Math.max(1e-9, a.x[k] - a.x[k - 1]));
          if (V > out.V) out = { V, combo: combo.label, x: at };
        }
    }
  return out;
}

const spanText = (i: FlexuralInput) =>
  `${i.leftCantilever ? `cantilever ${fmt(i.leftCantilever, 2)} ft + ` : ""}${i.spans.map((s) => `${fmt(s, 2)} ft`).join(" + ")}${i.rightCantilever ? ` + cantilever ${fmt(i.rightCantilever, 2)} ft` : ""}`;
const materials = (i: { fc: number; fy: number }) =>
  `f'c = ${fmt(i.fc, 0)} psi, normal weight (λ = 1.0); f_y = ${fmt(i.fy, 0)} psi`;

export function designConcreteBeam(ctx: DesignContext, i: ConcreteBeamInput): ConcreteBeamResult {
  const cy = getCycle(ctx.cycleId);
  const total = memberLength(i);
  const { loads, lines } = areaWallLoads(ctx, i.area, i.walls, total);
  const ex = extraToBeamLoads(i.extra, total, ctx);
  loads.push(...ex.loads);
  lines.push(...ex.lines);
  if (i.selfWeight) {
    const w = (150 * i.b * i.h) / 144;
    loads.push({ type: "D", kind: "udl", x1: 0, x2: total, w1: w, label: "Self weight" });
    lines.push({
      type: "D",
      label: "Self weight",
      expr: `150 pcf × ${fmt(i.b, 1)} × ${fmt(i.h, 1)} in / 144`,
      value: w,
      unit: "plf",
    });
  }
  const st = bar(i.stirrup.size);
  const faceOf = (x: BeamBars, name: string): Face & { layers: number } => {
    const r = bar(x.size);
    const per = barsPerLayer(i.b, i.cover, st.d, r.d);
    const n = Math.min(x.count, per);
    return {
      As: r.A * x.count,
      d: i.h - centroid(x.count, per, i.cover, st.d, r.d),
      db: r.d,
      label: `(${x.count}) ${x.size} ${name}`,
      s: n > 1 ? (i.b - 2 * (i.cover + st.d) - r.d) / (n - 1) : i.b,
      cc: i.cover + st.d,
      layers: Math.ceil(x.count / per),
    };
  };
  const bottom = faceOf(i.bottom, "bottom");
  const top = faceOf(i.top, "top");
  const f = flexural(ctx, i, i.b, loads, bottom, top, false);

  // shear: 22.5 with stirrups, at d from the face of the support (9.4.3.2)
  const d = Math.min(bottom.d, f.neg.M > 1 ? top.d : bottom.d);
  const u = criticalShears(f.a, f.combos, loads, i.support, d);
  const root = Math.min(100, Math.sqrt(i.fc));
  const fyt = Math.min(i.fy, 60000);
  const Av = 2 * st.A;
  const Vc = 2 * root * i.b * d;
  const phiVn = (s: number) => 0.75 * (Vc + (Av * fyt * d) / s);
  const VsReq = Math.max(0, u.V / 0.75 - Vc);
  const sMax = VsReq > 4 * root * i.b * d ? Math.min(d / 4, 12) : Math.min(d / 2, 24);
  const sAv = (Av * fyt) / (Math.max(0.75 * root, 50) * i.b);
  const limit = Math.min(sMax, sAv);
  const phiV = phiVn(i.stirrup.end);
  const most = 0.75 * (Vc + 8 * root * i.b * d);
  const restLimit = Math.min(d / 2, 24, sAv);
  // the close stirrups end where the balance spacing carries the shear envelope
  let endZone = 0;
  if (i.stirrup.rest > i.stirrup.end)
    for (const c of f.combos)
      for (const side of ["VL", "VR"] as const)
        for (const sign of [1, -1] as const)
          envelope(f.a, c, side, sign).forEach((v, k) => {
            if (Math.abs(v) <= phiVn(i.stirrup.rest)) return;
            const off = Math.min(...f.a.supports.map((x) => Math.abs(f.a.x[k] - x))) - i.support / 24;
            endZone = Math.max(endZone, off);
          });
  endZone = Math.ceil(2 * Math.max(endZone + d / 12, 1)) / 2;
  f.calc.push(
    {
      head: "Shear — ACI 318-19 22.5, 9.7.6.2",
      desc: "Factored shear at the critical section (9.4.3.2)",
      expr: `V_u = ${kip(u.V)} at x = ${fmt(u.x, 2)} ft (${u.combo}); support width ${fmt(i.support, 1)} in, d = ${fmt(d, 2)} in`,
    },
    {
      desc: "Concrete (Table 22.5.5.1(a))",
      expr: `V_c = 2 λ √f'c b d = 2 × ${fmt(root, 1)} × ${fmt(i.b, 1)} × ${fmt(d, 2)} = ${kip(Vc)}`,
    },
    {
      desc: "Stirrups (22.5.8.5.3)",
      expr: `${i.stirrup.size} 2-leg @ ${fmt(i.stirrup.end, 1)} in: V_s = A_v f_yt d / s = ${fmt(Av, 2)} × ${fmt(fyt, 0)} × ${fmt(d, 2)} / ${fmt(i.stirrup.end, 1)} = ${kip((Av * fyt * d) / i.stirrup.end)}`,
    },
    {
      desc: "Design strength",
      expr: `φV_n = 0.75 (V_c + V_s) = ${kip(phiV)} ≥ V_u = ${kip(u.V)}`,
      pass: u.V <= phiV,
    },
    {
      desc: "Section size (22.5.1.2)",
      expr: `φ (V_c + 8 √f'c b d) = ${kip(most)} ≥ V_u`,
      pass: u.V <= most,
    },
    {
      desc: "Spacing, end zones (Table 9.7.6.2.2, 9.6.3.4)",
      expr: `s = ${fmt(i.stirrup.end, 1)} in ≤ min(${VsReq > 4 * root * i.b * d ? "d/4, 12" : "d/2, 24"}, A_v f_yt / (max(0.75√f'c, 50) b)) = ${fmt(limit, 1)} in`,
      pass: i.stirrup.end <= limit,
    },
    {
      desc: "Spacing, balance of the span",
      expr: `s = ${fmt(i.stirrup.rest, 1)} in ≤ ${fmt(restLimit, 1)} in; φV_n = ${kip(phiVn(i.stirrup.rest))}: close stirrups over ${fmt(endZone, 1)} ft from each support face`,
      pass: i.stirrup.rest <= restLimit,
    },
  );
  f.add("Shear with stirrups at d (ACI 318-19 22.5)", u.V, phiV, "lb", u.combo);
  f.add("Section size for shear (22.5.1.2)", u.V, most, "lb", u.combo);
  f.add("Stirrup spacing, end zones (9.7.6.2.2, 9.6.3.4)", i.stirrup.end, limit, "in", "—", "detailing");
  f.add("Stirrup spacing, balance (9.7.6.2.2, 9.6.3.4)", i.stirrup.rest, restLimit, "in", "—", "detailing");

  // development: hooked bars at the ends (9.7.3.8.3, 25.4.3), Class B laps (25.5.2.1)
  const hook = hookedLdh(i.bottom.size, i.fy, i.fc, { confinedOrSpaced: true, sideCover: i.cover + st.d });
  const lapB = 1.3 * straightLd(i.bottom.size, i.fy, i.fc).ld;
  const lapT = 1.3 * straightLd(i.top.size, i.fy, i.fc, { top: true }).ld;
  f.calc.push(
    {
      head: "Anchorage — ACI 318-19 25.4, 25.5",
      desc: "End supports",
      expr: `Bottom and top bars end with 90° standard hooks past the centre of the support (9.7.3.8.3); ℓ_dh of ${i.bottom.size} = ${fmt(hook.ld, 1)} in`,
    },
    {
      desc: "Lap splices, Class B (25.5.2.1)",
      expr: `Bottom bars at supports: 1.3 ℓ_d = ${fmt(lapB, 0)} in; top bars at midspan: 1.3 ℓ_d (ψ_t = 1.3) = ${fmt(lapT, 0)} in`,
    },
  );
  const governing = governingCheck(f.checks);
  const callout = `${fmt(i.b, 0)}x${fmt(i.h, 0)} RC beam, (${i.bottom.count}) ${i.bottom.size} bottom, (${i.top.count}) ${i.top.size} top, ${i.stirrup.size} stirrups @ ${fmt(i.stirrup.end, 0)} in${i.stirrup.rest === i.stirrup.end ? "" : ` ends, ${fmt(i.stirrup.rest, 0)} in middle`}`;
  return {
    id: i.id,
    mark: i.mark,
    kind: "concreteBeam",
    title: "Reinforced concrete beam",
    callout,
    pass: f.checks.every((c) => c.pass),
    governing,
    checks: f.checks,
    reactions: f.reactions,
    loadLines: lines,
    assumptions: [
      fromDefault(
        "Stiffness",
        "Uniform gross stiffness for the moments and shears; deflections with I_e",
        "ACI 318-19 6.6.3, 24.2.3.5",
      ),
      fromDefault(
        "Sustained live load",
        `${fmt(100 * i.sustained, 0)} % of the live load in the long-term deflection`,
        "engineer",
      ),
      ...(i.restraint?.some((k) => k > 0)
        ? [
            fromDefault(
              "Supports",
              `Cast with the columns at ${f.a.supports.flatMap((_, k) => (i.restraint![k] > 0 ? [supportName(k)] : [])).join(", ")}: rotational restraint of the column below, 3E (0.70 I_g) / H with its base pinned, for a beam of 0.35 I_g; moments at the center of the column`,
              "ACI 318-19 6.6.3.1.1(a), 6.3.1",
            ),
          ]
        : []),
      fromDefault("Torsion", "Loads act through the beam axis: no design torsion", "ACI 318-19 9.4.4"),
    ],
    flags: [],
    input: i,
    totalLength: f.total,
    supports: f.a.supports,
    analysis: f.a,
    diagrams: f.diagrams,
    phiMpos: f.fp.phiMn / 12,
    phiMneg: f.fn.phiMn / 12,
    phiV,
    layers: { bottom: bottom.layers, top: top.layers },
    endZone,
    d,
    phiVrest: phiVn(i.stirrup.rest),
    sheetTitle: `Reinforced concrete beam analysis & design (${cy.aci318})`,
    material: `${cy.aci318}; ${cy.asce7} §2.3`,
    combos: `${cy.asce7} §2.3 strength combinations; service loads for deflection`,
    calc: [
      {
        head: "Member",
        desc: "Geometry",
        expr: `${spanText(i)}; b = ${fmt(i.b, 1)} in, h = ${fmt(i.h, 1)} in; cover ${fmt(i.cover, 2)} in to the stirrups`,
      },
      { desc: "Materials", expr: materials(i) },
      ...f.calc,
    ],
    summary: [
      ["Beam", callout],
      [
        "Stirrups",
        `${i.stirrup.size} closed, 2 legs, first at 2 in; @ ${fmt(i.stirrup.end, 0)} in over ${fmt(endZone, 1)} ft each side of the supports, @ ${fmt(i.stirrup.rest, 0)} in balance`,
      ],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: [
      "The beam carries gravity load; it is not part of the seismic force-resisting system (ACI 318-19 Ch. 18 frames are not covered).",
      "Bottom and top bars run the full length of the beam.",
    ],
  };
}

export function designConcreteSlab(ctx: DesignContext, i: ConcreteSlabInput): ConcreteSlabResult {
  const cy = getCycle(ctx.cycleId);
  const total = memberLength(i);
  const dead = resolveDead(ctx, i.dead);
  const lv = resolveLive(ctx, i.live);
  const loads: BeamLoad[] = [];
  const lines: LoadLine[] = [];
  const put = (type: LoadType, w: number, label: string, expr: string, ref?: string) => {
    if (!w) return;
    loads.push({ type, kind: "udl", x1: 0, x2: total, w1: w, label });
    lines.push({ type, label, expr, value: w, unit: "plf", ...(ref ? { ref } : {}) });
  };
  if (i.selfWeight) put("D", (150 * i.h) / 12, "Slab self weight", `150 pcf × ${fmt(i.h, 2)} in / 12 × 1 ft`);
  put("D", dead.psf, dead.label, `${fmt(dead.psf, 2)} psf × 1 ft`, dead.ref);
  put(lv.roof ? "Lr" : "L", lv.psf, lv.label, `${fmt(lv.psf, 2)} psf × 1 ft`, lv.ref);
  const ex = extraToBeamLoads(i.extra, total, ctx);
  loads.push(...ex.loads);
  lines.push(...ex.lines);
  const faceOf = (x: SlabBars, name: string): Face => {
    const r = bar(x.size);
    return {
      As: (r.A * 12) / x.spacing,
      d: i.h - i.cover - r.d / 2,
      db: r.d,
      label: `${x.size} @ ${fmt(x.spacing, 1)} in o.c. ${name}`,
      s: x.spacing,
      cc: i.cover,
    };
  };
  const bottom = faceOf(i.bottom, "bottom");
  const top = faceOf(i.top, "top");
  const f = flexural(ctx, i, 12, loads, bottom, top, true);

  const d = Math.min(bottom.d, f.neg.M > 1 ? top.d : bottom.d);
  const u = criticalShears(f.a, f.combos, loads, i.support, d);
  const ow = oneWayShear(12, d, f.neg.M > 1 ? Math.min(top.As, bottom.As) : bottom.As, i.fc);
  const t = bar(i.temp.size);
  const As = (t.A * 12) / i.temp.spacing;
  const AsMin = 0.0018 * 12 * i.h;
  const sMax = Math.min(5 * i.h, 18);
  // Table 7.3.1.1 (f_y = 60 ksi; other steel × (0.4 + f_y / 100,000))
  const n = i.spans.length;
  const hMin = Math.max(
    ...i.spans.map((L, k) => {
      const ends =
        Number(k > 0 || !!i.fixedLeft || !!i.leftCantilever) +
        Number(k < n - 1 || !!i.fixedRight || !!i.rightCantilever);
      return (L * 12) / [20, 24, 28][ends];
    }),
    ...[i.leftCantilever, i.rightCantilever].map((L) => ((L ?? 0) * 12) / 10),
  );
  const hReq = hMin * (0.4 + i.fy / 100000);
  f.calc.push(
    {
      head: "Shear — ACI 318-19 22.5 (at d from the face of the support)",
      desc: "Factored shear",
      expr: `V_u = ${fmt(u.V, 0)} lb/ft at x = ${fmt(u.x, 2)} ft (${u.combo})`,
    },
    {
      desc: "Design strength (Table 22.5.5.1(c))",
      expr: `φV_c = 0.75 × 8 λ_s λ ρ_w^(1/3) √f'c b d = ${fmt(ow.phiVc, 0)} lb/ft (λ_s = ${fmt(ow.ls, 3)}, ρ_w = ${fmt(ow.rho, 5)}, d = ${fmt(d, 2)} in) ≥ V_u`,
      pass: u.V <= ow.phiVc,
    },
    {
      head: "Shrinkage and temperature steel — ACI 318-19 24.4",
      desc: "Across the span",
      expr: `${i.temp.size} @ ${fmt(i.temp.spacing, 1)} in: A_s = ${fmt(As, 3)} in²/ft ≥ 0.0018 b h = ${fmt(AsMin, 3)} in²/ft`,
      pass: As >= AsMin - 1e-9,
    },
    {
      desc: "Spacing (24.4.3.3)",
      expr: `s = ${fmt(i.temp.spacing, 1)} in ≤ min(5h, 18 in) = ${fmt(sMax, 1)} in`,
      pass: i.temp.spacing <= sMax,
    },
    {
      desc: "Thickness (Table 7.3.1.1)",
      expr: `h = ${fmt(i.h, 2)} in ${i.h >= hReq ? "≥" : "<"} ${fmt(hReq, 2)} in${i.h >= hReq ? "" : ": the deflections above govern (7.3.2)"}`,
    },
  );
  f.add("One-way shear at d (ACI 318-19 22.5)", u.V, ow.phiVc, "lb", u.combo);
  f.add("Shrinkage and temperature steel (24.4.3.2)", AsMin, As, "in²", "—", "detailing");
  f.add("Temperature bar spacing (24.4.3.3)", i.temp.spacing, sMax, "in", "—", "detailing");
  const governing = governingCheck(f.checks);
  const callout = `${fmt(i.h, 1)} in RC slab, ${i.bottom.size} @ ${fmt(i.bottom.spacing, 0)} in bottom, ${i.top.size} @ ${fmt(i.top.spacing, 0)} in top, ${i.temp.size} @ ${fmt(i.temp.spacing, 0)} in temperature`;
  return {
    id: i.id,
    mark: i.mark,
    kind: "concreteSlab",
    title: "Reinforced concrete one-way slab",
    callout,
    pass: f.checks.every((c) => c.pass),
    governing,
    checks: f.checks,
    reactions: f.reactions,
    loadLines: lines,
    assumptions: [
      fromDefault(
        "Strip",
        "12 in. wide strip along the span, uniform gross stiffness; deflections with I_e",
        "ACI 318-19 Ch. 7, 24.2.3.5",
      ),
      fromDefault(
        "Sustained live load",
        `${fmt(100 * i.sustained, 0)} % of the live load in the long-term deflection`,
        "engineer",
      ),
    ],
    flags: [],
    input: i,
    totalLength: f.total,
    supports: f.a.supports,
    analysis: f.a,
    diagrams: f.diagrams,
    phiMpos: f.fp.phiMn / 12,
    phiMneg: f.fn.phiMn / 12,
    phiV: ow.phiVc,
    sheetTitle: `Reinforced concrete one-way slab analysis & design (${cy.aci318})`,
    material: `${cy.aci318} Ch. 7; ${cy.asce7} §2.3`,
    combos: `${cy.asce7} §2.3 strength combinations; service loads for deflection`,
    calc: [
      {
        head: "Member",
        desc: "Geometry",
        expr: `${spanText(i)}; h = ${fmt(i.h, 2)} in; strip b = 12 in; clear cover ${fmt(i.cover, 2)} in`,
      },
      { desc: "Materials", expr: materials(i) },
      ...f.calc,
    ],
    summary: [
      ["Slab", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: ["One-way action between the supports; concentrated loads are entered per foot of slab width."],
  };
}

/* ================================== CC columns ================================== */

export interface ConcreteColumnInput {
  id: string;
  mark: string;
  description: string;
  /** plan size: b along x, h along y, in */
  b: number;
  h: number;
  /** vertical bars: along each b face and along each h face, corners counted in both */
  bars: { size: string; nb: number; nh: number };
  ties: { size: string; spacing: number };
  cover: number;
  fc: number;
  fy: number;
  /** footing concrete, psi (bearing at the base) */
  fcFooting: number;
  height: number;
  K: number;
  /** eccentricity of the top load, in: ex bends about y, ey about x */
  ex: number;
  ey: number;
  extra: ExtraLoad[];
  selfWeight: boolean;
  /**
   * beams cast with the column, at each place where it stands: the couples at its top about x and y, lb-ft, largest
   * and least with the live load on any spans; H: base to the joint, ft
   */
  joints?: { H: number; x: Couple; y: Couple }[];
}
interface Couple {
  hi: LoadVector;
  lo: LoadVector;
}

export interface ColumnAxis {
  /** bending about this axis: section depth and width, in */
  axis: "x" | "y";
  t: number;
  w: number;
  kl: number;
  slender: boolean;
  Mu: number;
  delta: number;
  Mc: number;
  phiMn: number;
  /** the least eccentricity of 6.6.4.5.4 gives the moment */
  least: boolean;
}

export interface ConcreteColumnResult extends MemberResultBase, CalcSheetData {
  kind: "concreteColumn";
  input: ConcreteColumnInput;
  P: LoadVector;
  Ast: number;
  count: number;
  phiPnMax: number;
  /** both: the moments about the two axes added */
  rows: Array<{ combo: Combination; Pu: number; x: ColumnAxis; y: ColumnAxis; both: boolean; ratio: number }>;
  /** design interaction curve about each axis: [φM_n kip-ft, φP_n kip] */
  curve: Record<"x" | "y", Array<[number, number]>>;
}

/** depths and areas of the bars across the depth t of the section, `face` bars in the outer rows, `side` rows deep */
export function rowsOf(t: number, face: number, side: number, edge: number, A: number) {
  return Array.from({ length: side }, (_, k) => ({
    d: edge + ((t - 2 * edge) * k) / (side - 1),
    A: A * (k === 0 || k === side - 1 ? face : 2),
  }));
}

export function designConcreteColumn(ctx: DesignContext, i: ConcreteColumnInput): ConcreteColumnResult {
  const cy = getCycle(ctx.cycleId);
  const r = bar(i.bars.size);
  const tie = bar(i.ties.size);
  const count = 2 * i.bars.nb + 2 * (i.bars.nh - 2);
  const Ag = i.b * i.h;
  const Ast = count * r.A;
  const P = zeroLoads();
  const lines: LoadLine[] = [];
  for (const e of i.extra) {
    if (e.kind !== "point") throw new Error(`${e.label}: a concrete column takes point loads at its top`);
    P[e.type] += e.P ?? 0;
    lines.push({ type: e.type, label: e.label, expr: `${fmt(e.P ?? 0, 0)} lb`, value: e.P ?? 0, unit: "lb" });
  }
  const top = { ...P };
  if (i.selfWeight) {
    const w = (150 * Ag * i.height) / 144;
    P.D += w;
    lines.push({
      type: "D",
      label: "Self weight",
      expr: `150 pcf × ${fmt(i.b, 1)} × ${fmt(i.h, 1)} in / 144 × ${fmt(i.height, 2)} ft`,
      value: w,
      unit: "lb",
    });
  }
  const has: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(P[t]) > 1e-9) has[t] = true;
  const opts = { asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!has.W, includeSeismic: !!has.E };
  const combos = relevantCombinations(strengthCombinations(opts), has);
  const asd = relevantCombinations(asdCombinations(opts), has);
  const edge = i.cover + tie.d + r.d / 2;
  const barsX = rowsOf(i.h, i.bars.nb, i.bars.nh, edge, r.A); // bending about x: depth h
  const barsY = rowsOf(i.b, i.bars.nh, i.bars.nb, edge, r.A);
  const Ec = concreteE(i.fc);
  const Lu = i.height * 12;

  /** Mj: the couple of the beams, lb-in; least: with the least eccentricity of 6.6.4.5.4 */
  const axisOf = (axis: "x" | "y", c: Combination, Pu: number, Mj = 0, floor = true): ColumnAxis => {
    const [t, w, bars, e] = axis === "x" ? [i.h, i.b, barsX, i.ey] : [i.b, i.h, barsY, i.ex];
    const kl = (i.K * Lu) / (0.3 * t);
    const slender = kl > 34; // 6.2.5.1(b), M_1 = 0
    const M2 = Math.abs(combine(top, c) * e) + Mj;
    const Mmin = Pu > 0 && floor ? Pu * (0.6 + 0.03 * t) : 0;
    const least = Mmin > M2;
    let delta = 1;
    if (slender && Pu > 0) {
      const bd = Math.min(1, Math.max(0, ((c.factors.D ?? 0) * P.D) / Pu));
      const EI = (0.4 * Ec * ((w * t ** 3) / 12)) / (1 + bd);
      const Pc = (Math.PI ** 2 * EI) / (i.K * Lu) ** 2;
      const Cm = least ? 1 : 0.6;
      delta = 0.75 * Pc > Pu ? Math.max(1, Cm / (1 - Pu / (0.75 * Pc))) : 99;
    }
    // 6.6.4.5.4 applies to slender columns; the least eccentricity is kept for short ones too
    const Mu = Math.max(M2, Mmin);
    const cap = Pu >= 0 ? momentAtAxial(Pu, w, t, bars, i.fc, i.fy) : { ok: false as const, phiMn: 0 };
    return { axis, t, w, kl, slender, Mu, delta, Mc: delta * Mu, phiMn: cap.phiMn, least };
  };
  const phiPnMax = 0.65 * 0.8 * (0.85 * i.fc * (Ag - Ast) + i.fy * Ast);
  const phiTn = 0.9 * i.fy * Ast;
  const both = i.ex > 0 && i.ey > 0;
  const q = (a: ColumnAxis) => (a.phiMn > 0 ? a.Mc / a.phiMn : a.Mc > 0 ? 99 : 0);
  const coupleOf = (m: Couple, c: Combination) => 12 * Math.max(Math.abs(combine(m.hi, c)), Math.abs(combine(m.lo, c)));
  const rows = combos.flatMap((combo) => {
    const Pu = combine(P, combo);
    const x = axisOf("x", combo, Pu);
    const y = axisOf("y", combo, Pu);
    // both eccentricities at once: straight-line contour; the least eccentricity acts about one axis at a time
    const own = { combo, Pu, x, y, both, ratio: both ? q(x) + q(y) : Math.max(q(x), q(y)) };
    // the couples of the beams come with the live load on some spans only: also with the dead load alone on the column
    const cast = (i.joints ?? []).flatMap((j) =>
      [Pu, (combo.factors.D ?? 0) * P.D].map((N) => {
        const [mx, my] = [
          axisOf("x", combo, N, coupleOf(j.x, combo), false),
          axisOf("y", combo, N, coupleOf(j.y, combo), false),
        ];
        return { combo, Pu: N, x: mx, y: my, both: true, ratio: q(mx) + q(my) };
      }),
    );
    return [own, ...cast.sort((a, b) => b.ratio - a.ratio).slice(0, 1)];
  });
  const gm = rows.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  const gp = rows.reduce((a, b) => (b.Pu > a.Pu ? b : a));
  const gt = rows.reduce((a, b) => (b.Pu < a.Pu ? b : a));
  const checks: Check[] = [];
  const add = adder(checks);
  const rho = Ast / Ag;
  const tieMax = Math.min(16 * r.d, 48 * tie.d, i.b, i.h);
  const clearB = i.bars.nb > 1 ? (i.b - 2 * edge) / (i.bars.nb - 1) - r.d : 99;
  const clearH = i.bars.nh > 1 ? (i.h - 2 * edge) / (i.bars.nh - 1) - r.d : 99;
  const clear = Math.min(clearB, clearH);
  const clearMin = Math.max(1.5, 1.5 * r.d);
  const bearing = 0.65 * 0.85 * Math.min(i.fc, i.fcFooting) * Ag;
  const dowelMin = 0.005 * Ag;
  const ldc = Math.max((i.fy * r.d) / (50 * Math.sqrt(i.fcFooting)), 0.0003 * i.fy * r.d, 8);
  const lap =
    Math.max(i.fy <= 60000 ? 0.0005 * i.fy * r.d : (0.0009 * i.fy - 24) * r.d, 12) * (i.fc < 3000 ? 4 / 3 : 1);
  const g = gm.x.Mc / Math.max(1e-9, gm.x.phiMn) >= gm.y.Mc / Math.max(1e-9, gm.y.phiMn) ? gm.x : gm.y;
  const calc: CalcLine[] = [
    {
      head: "Member",
      desc: "Geometry",
      expr: `b = ${fmt(i.b, 1)} in (x), h = ${fmt(i.h, 1)} in (y); ℓ_u = ${fmt(i.height, 2)} ft; K = ${fmt(i.K, 2)}, braced against sidesway; top eccentricity e_x = ${fmt(i.ex, 2)} in, e_y = ${fmt(i.ey, 2)} in`,
    },
    { desc: "Materials", expr: `${materials(i)}; footing f'c = ${fmt(i.fcFooting, 0)} psi` },
    {
      desc: "Reinforcement",
      expr: `(${count}) ${i.bars.size}, A_st = ${fmt(Ast, 2)} in²; ${i.ties.size} ties @ ${fmt(i.ties.spacing, 1)} in; cover ${fmt(i.cover, 2)} in`,
    },
    {
      head: "Axial strength — ACI 318-19 22.4",
      desc: "Compression",
      expr: `φP_n,max = 0.65 × 0.80 [0.85 f'c (A_g − A_st) + f_y A_st] = ${kip(phiPnMax)} ≥ P_u = ${kip(gp.Pu)} (${gp.combo.label})`,
      pass: add("Axial compression (ACI 318-19 22.4.2)", Math.max(0, gp.Pu), phiPnMax, "lb", gp.combo.label),
    },
  ];
  if (gt.Pu < 0)
    calc.push({
      desc: "Tension",
      expr: `φT_n = 0.9 f_y A_st = ${kip(phiTn)} ≥ ${kip(-gt.Pu)} (${gt.combo.label})`,
      pass: add("Axial tension (ACI 318-19 22.4.3)", -gt.Pu, phiTn, "lb", gt.combo.label),
    });
  calc.push(
    {
      head: "Slenderness and moment — ACI 318-19 6.2.5, 6.6.4",
      desc: `Slenderness, bending about ${g.axis}`,
      expr: `K ℓ_u / r = ${fmt(g.kl, 1)} ${g.slender ? ">" : "≤"} 34 (r = 0.3 × ${fmt(g.t, 1)} in, M_1 = 0): ${g.slender ? "moments are magnified" : "slenderness is neglected"}`,
    },
    {
      desc: "End moment",
      expr: i.joints?.length
        ? `M_2 = ${kft(g.Mu / 12)} about ${g.axis}${g.least ? " (least eccentricity, P_u (0.6 + 0.03h))" : ", from the beams cast with the column, live load on any spans"}; M_2 about ${g.axis === "x" ? "y" : "x"} = ${kft((g.axis === "x" ? gm.y : gm.x).Mu / 12)}`
        : `M_2 = max(P_u e, M_2,min) with M_2,min = P_u (0.6 + 0.03h) = ${kft((gm.Pu * (0.6 + 0.03 * g.t)) / 12)}: M_2 = ${kft(g.Mu / 12)}${g.least ? " (least eccentricity)" : ""}`,
    },
    {
      desc: "Magnified moment",
      expr: `δ = ${fmt(g.delta, 3)}${g.slender ? " = C_m / (1 − P_u / (0.75 P_c)), (EI)_eff = 0.4 E_c I_g / (1 + β_dns)" : ""}; M_c = δ M_2 = ${kft(g.Mc / 12)}`,
    },
    {
      head: "Axial load and bending — ACI 318-19 22.4, 21.2.2",
      desc: `Strength at P_u = ${kip(gm.Pu)}`,
      expr: `φM_nx = ${kft(gm.x.phiMn / 12)}, φM_ny = ${kft(gm.y.phiMn / 12)} (strain compatibility, β_1 = ${fmt(beta1(i.fc), 3)})`,
    },
    {
      desc: "Interaction",
      expr: `${gm.both ? "M_cx / φM_nx + M_cy / φM_ny" : `M_c${g.axis} / φM_n${g.axis}`} = ${fmt(gm.ratio, 3)} ≤ 1.0 (${gm.combo.label})`,
      pass: add("Axial load and bending (ACI 318-19 22.4)", gm.ratio, 1, "", gm.combo.label),
    },
    {
      head: "Detailing — ACI 318-19 10.6, 10.7, 25.7.2",
      desc: "Steel ratio (10.6.1.1)",
      expr: `0.01 ≤ A_st / A_g = ${fmt(rho, 4)} ≤ 0.08`,
      pass:
        add("Least steel ratio (10.6.1.1)", 0.01, rho, "", "—", "detailing") &&
        add("Greatest steel ratio (10.6.1.1)", rho, 0.08, "", "—", "detailing"),
    },
    {
      desc: "Ties (25.7.2)",
      expr: `s = ${fmt(i.ties.spacing, 1)} in ≤ min(16 d_b, 48 d_t, least side) = ${fmt(tieMax, 1)} in; ${clear > 6 ? "crossties at every bar (clear spacing over 6 in, 25.7.2.3)" : "bars between the corners stand 6 in clear or less from a tied bar (25.7.2.3)"}`,
      pass: add("Tie spacing (25.7.2.1)", i.ties.spacing, tieMax, "in", "—", "detailing"),
    },
    {
      desc: "Clear spacing of the bars (25.2.3)",
      expr: `${fmt(clear, 2)} in ≥ max(1.5 in, 1.5 d_b) = ${fmt(clearMin, 2)} in`,
      pass: add("Clear bar spacing (25.2.3)", clearMin, clear, "in", "—", "detailing"),
    },
    {
      head: "Base — ACI 318-19 16.3, 22.8",
      desc: "Bearing on the footing",
      expr: `φB_n = 0.65 × 0.85 f'c A_1 = ${kip(bearing)} ≥ P_u = ${kip(gp.Pu)} (√(A_2/A_1) taken as 1.0)`,
      pass: add("Bearing on the footing (22.8.3.2)", Math.max(0, gp.Pu), bearing, "lb", gp.combo.label),
    },
    {
      desc: "Dowels (16.3.4.1)",
      expr: `(${count}) ${i.bars.size} dowels: ${fmt(Ast, 2)} in² ≥ 0.005 A_g = ${fmt(dowelMin, 2)} in²; compression development ${fmt(ldc, 0)} in into the footing (25.4.9), lap ${fmt(lap, 0)} in with the column bars (25.5.5)`,
      pass: add("Dowels across the base (16.3.4.1)", dowelMin, Ast, "in²", "—", "detailing"),
    },
  );
  if (i.joints?.length) {
    // a column of a braced frame: the shear of its end moment, V = M / H; up to half of φV_c its ties are not needed for it
    const half = Math.min(
      ...[
        [i.b, i.h, barsX],
        [i.h, i.b, barsY],
      ].map(([w, t, bars]) => {
        const As = (bars as typeof barsX).slice(1).reduce((s, b) => s + b.A, 0) / 2;
        return oneWayShear(w as number, (t as number) - edge, As, i.fc).phiVc / 2;
      }),
    );
    const worst = i.joints
      .flatMap((j) => combos.flatMap((c) => [j.x, j.y].map((m) => ({ c, V: coupleOf(m, c) / 12 / j.H, H: j.H }))))
      .reduce((a, b) => (b.V > a.V ? b : a));
    calc.push({
      head: "Shear — ACI 318-19 10.6.2.1, 22.5",
      desc: "Shear of the end moment",
      expr: `V_u = M_2 / H = ${kip(worst.V)} (${worst.c.label}; H = ${fmt(worst.H, 2)} ft, base pinned) ≤ φV_c / 2 = ${kip(half)}`,
      pass: add("Shear without shear reinforcement (10.6.2.1)", worst.V, half, "lb", worst.c.label),
    });
  }
  const down = asd.map((c) => ({ c, R: combine(P, c) })).reduce((a, b) => (b.R > a.R ? b : a));
  const net = asd.map((c) => ({ c, R: combine(P, c) })).reduce((a, b) => (b.R < a.R ? b : a));
  const curveOf = (axis: "x" | "y"): Array<[number, number]> => {
    const [t, w, bars] = axis === "x" ? [i.h, i.b, barsX] : [i.b, i.h, barsY];
    const pts: Array<[number, number]> = [[0, phiPnMax / 1000]];
    for (let k = 60; k >= 1; k--) {
      const s = sectionStrength(t * 1.6 * (k / 60) ** 1.5, w, t, bars, i.fc, i.fy);
      const q = s.phi * s.Pn;
      if (q > phiPnMax) {
        pts[1] = [(s.phi * s.Mn) / 12000, phiPnMax / 1000];
        continue;
      }
      pts.push([Math.max(0, (s.phi * s.Mn) / 12000), q / 1000]);
    }
    return [...pts, [0, -phiTn / 1000]];
  };
  const governing = governingCheck(checks);
  const callout = `${fmt(i.b, 0)}x${fmt(i.h, 0)} RC column, (${count}) ${i.bars.size}, ${i.ties.size} ties @ ${fmt(i.ties.spacing, 0)} in`;
  const assumptions: AssumptionEntry[] = [
    fromDefault(
      "Sidesway",
      "Column braced against sidesway by the walls and diaphragms (nonsway)",
      "ACI 318-19 6.6.4.3",
    ),
    fromDefault(
      "End moments",
      i.joints?.length
        ? "Joint moments of the beams cast with the column at the top, no moment at the base (M_1 = 0)"
        : "Load eccentricity at the top, no moment at the base (M_1 = 0)",
      "engineer",
    ),
  ];
  return {
    id: i.id,
    mark: i.mark,
    kind: "concreteColumn",
    title: "Reinforced concrete column",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [
      {
        support: 0,
        name: "Base",
        x: 0,
        byType: P,
        maxDown: down.R,
        maxDownCombo: down.c.label,
        minNet: net.R,
        minNetCombo: net.c.label,
      },
    ],
    loadLines: lines,
    assumptions,
    flags: [],
    input: i,
    P,
    Ast,
    count,
    phiPnMax,
    rows,
    curve: { x: curveOf("x"), y: curveOf("y") },
    sheetTitle: `Reinforced concrete column design (${cy.aci318})`,
    material: `${cy.aci318} Ch. 10, 22; ${cy.asce7} §2.3`,
    combos: `${cy.asce7} §2.3 strength combinations`,
    calc,
    summary: [
      ["Column", callout],
      ["Dowels", `(${count}) ${i.bars.size}, ${fmt(ldc, 0)} in into the footing, lap ${fmt(lap, 0)} in`],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: [
      "The column is not part of the seismic force-resisting system (ACI 318-19 Ch. 18 frames are not covered).",
    ],
  };
}

/* ================================== SG slabs on grade ================================== */

export interface SlabOnGradeInput {
  id: string;
  mark: string;
  description: string;
  h: number;
  bars: SlabBars;
  fc: number;
  fy: number;
  /** modulus of subgrade reaction, pci */
  k: number;
  live: LiveRef;
  /** wheel or point load on the slab, lb on a contact area, in² */
  wheel?: { P: number; area: number };
  /** allowable soil pressure, psf */
  qa: number;
  joints: number;
  base: string;
  vapor: string;
}
export interface SlabOnGradeResult extends MemberResultBase, CalcSheetData {
  kind: "slabOnGrade";
  input: SlabOnGradeInput;
}

export function designSlabOnGrade(ctx: DesignContext, i: SlabOnGradeInput): SlabOnGradeResult {
  const cy = getCycle(ctx.cycleId);
  const lv = resolveLive(ctx, i.live);
  const checks: Check[] = [];
  const add = adder(checks);
  const w = (150 * i.h) / 12;
  const As = (bar(i.bars.size).A * 12) / i.bars.spacing;
  const calc: CalcLine[] = [
    {
      head: "Slab",
      desc: "Section",
      expr: `h = ${fmt(i.h, 2)} in; ${i.bars.size} @ ${fmt(i.bars.spacing, 0)} in o.c. each way at mid-depth, A_s = ${fmt(As, 3)} in²/ft = ${fmt((100 * As) / (12 * i.h), 2)} % (crack control only)`,
    },
    { desc: "Materials", expr: `${materials(i)}; modulus of subgrade reaction k = ${fmt(i.k, 0)} pci` },
    {
      desc: "Under the slab",
      expr: `${i.vapor} over ${i.base}; control joints @ ${fmt(i.joints, 0)} ft o.c. each way, one quarter of the slab deep`,
    },
    {
      desc: `Minimum thickness (${cy.residential} R506.1)`,
      expr: `h = ${fmt(i.h, 2)} in ≥ 3.5 in`,
      pass: add("Minimum thickness (R506.1)", 3.5, i.h, "in", "—", "detailing"),
    },
    {
      head: "Uniform load on the soil",
      desc: "Service pressure",
      expr: `q = D + L = ${fmt(w, 1)} + ${fmt(lv.psf, 1)} = ${fmt(w + lv.psf, 1)} psf ≤ q_a = ${fmt(i.qa, 0)} psf`,
      pass: add("Soil pressure, uniform load", w + lv.psf, i.qa, "psf", "D + L"),
    },
  ];
  if (i.wheel && i.wheel.P > 0) {
    const E = concreteE(i.fc);
    const nu = 0.15;
    const l = ((E * i.h ** 3) / (12 * (1 - nu * nu) * i.k)) ** 0.25;
    const a = Math.sqrt(i.wheel.area / Math.PI);
    const b = a >= 1.724 * i.h ? a : Math.sqrt(1.6 * a * a + i.h * i.h) - 0.675 * i.h;
    const Pu = 1.6 * i.wheel.P;
    const f = ((0.316 * Pu) / i.h ** 2) * (4 * Math.log10(l / b) + 1.069);
    const cap = 0.6 * 5 * Math.sqrt(i.fc);
    calc.push(
      {
        head: "Concentrated load — Westergaard interior loading",
        desc: "Load",
        expr: `P = ${fmt(i.wheel.P, 0)} lb on ${fmt(i.wheel.area, 1)} in²; P_u = 1.6 P = ${fmt(Pu, 0)} lb; radius of the contact area a = ${fmt(a, 2)} in`,
      },
      {
        desc: "Radius of relative stiffness",
        expr: `ℓ = [E_c h³ / (12 (1 − ν²) k)]^(1/4) = ${fmt(l, 1)} in (E_c = ${fmt(E / 1000, 0)} ksi, ν = 0.15); b = ${a >= 1.724 * i.h ? "a" : "√(1.6a² + h²) − 0.675h"} = ${fmt(b, 2)} in`,
      },
      {
        desc: "Flexural stress",
        expr: `f_u = 0.316 P_u / h² [4 log(ℓ / b) + 1.069] = ${fmt(f, 0)} psi ≤ φ 5 λ √f'c = ${fmt(cap, 0)} psi (plain concrete, ACI 318-19 14.5.2.1, φ = 0.60)`,
        pass: add("Flexure under the concentrated load", f, cap, "psi", "1.6L"),
      },
    );
  }
  const governing = governingCheck(checks);
  const callout = `${fmt(i.h, 1)} in slab on grade, ${i.bars.size} @ ${fmt(i.bars.spacing, 0)} in o.c. each way`;
  return {
    id: i.id,
    mark: i.mark,
    kind: "slabOnGrade",
    title: "Slab on grade",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [],
    loadLines: [
      { type: "D", label: "Slab self weight", expr: `150 pcf × ${fmt(i.h, 2)} in / 12`, value: w, unit: "psf" },
      { type: "L", label: lv.label, expr: `${fmt(lv.psf, 1)} psf`, value: lv.psf, unit: "psf", ref: lv.ref },
    ],
    assumptions: [
      fromDefault(
        "Subgrade",
        `Modulus of subgrade reaction k = ${fmt(i.k, 0)} pci, compacted fill or firm native soil`,
        "engineer",
      ),
    ],
    flags: [],
    input: i,
    sheetTitle: `Slab on grade (${cy.aci318} Ch. 14)`,
    material: `${cy.aci318} Ch. 14; ${cy.building} §1907`,
    combos: "D + L on the soil; 1.6L in the slab",
    calc,
    summary: [
      ["Slab", callout],
      ["Under the slab", `${i.vapor} over ${i.base}`],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: [
      "The slab on grade carries no wall or column load; those stand on footings. A concentrated load is at least the radius of relative stiffness from an edge.",
    ],
  };
}
