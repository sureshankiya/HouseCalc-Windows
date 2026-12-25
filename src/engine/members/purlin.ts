/**
 * PU-# — cold-formed steel Z or C roof purlin (AISI S100-16, ASD), simple or continuous spans.
 *
 *  - Section: lipped Z or C, centre-line geometry with rounded corners (cfs.ts); a manufacturer table
 *    (M_a, M_ad, V_a, I_x) overrides the computed values where entered.
 *  - Analysis: continuous beam on knife-edge supports (analysis/beam.ts), uniform EI, w = psf × spacing
 *    + self weight; Lr patterned per span (ASCE 7 §4.3.3); wind (C&C, Ch. 30 roof zone) both up and down.
 *  - Flexure by region: top flange in compression (M > 0) — through-fastened deck: local (F2.3) and
 *    distortional (F4, L = min(L_cr, L_y), k_φ = 0); standing seam: lateral-torsional buckling F2.1 with
 *    L_y = sag-rod spacing as well. Bottom flange in compression (M < 0) — gravity: F2.1 with L_y and
 *    F4; net uplift on a through-fastened roof: R-factor method I6.2.1, M_n = R S_e F_y, where its
 *    limits are met, otherwise as gravity.
 *  - Nested (lapped) zones over interior supports: moment strength × 2 only within the nested length.
 *  - Shear G2.1; combined bending and shear at interior supports (H2).
 *  - Deflection under Lr / S and under 0.42 W (IBC Table 1604.3 note) against L / n.
 */

import { asdCombinations, relevantCombinations, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { loadVector, zeroLoads, type LoadType } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { analyseBeam, patternEnvelope, reactionEnvelope, type BeamLoad } from "../analysis/beam";
import { governingCheck, type Check } from "../design/wood";
import { CFS_VERIFY, cfsAllowable, distortional, ltbFcre, ltbFn, nominalLocal, type CfsGeometry } from "../design/cfs";
import { ccPressure, type RoofZone } from "../loads/wind";
import { asce7Of, type DesignContext, type LoadLine } from "./common";
import { supportName, type MemberResultBase } from "./types";

export interface PurlinInput {
  id: string;
  mark: string;
  description: string;
  shape: "Z" | "C";
  /** out-to-out depth, flange width, lip (in), lip angle (deg), design thickness, inside radius (in) */
  D: number;
  B: number;
  d: number;
  theta: number;
  t: number;
  R: number;
  /** psi */
  Fy: number;
  /** spans between supports, ft (one span = simple) */
  spans: number[];
  /** purlin spacing (tributary width), ft */
  spacing: number;
  /** sag-rod / brace lines per span, equally spaced */
  sagRods: number;
  roof: "throughFastened" | "standingSeam";
  /** nested (lapped) length each side of every interior support, ft */
  lap?: number;
  /** roof loads on the purlin, psf (self weight added) */
  deadPsf: number;
  roofLive: number;
  snow: number;
  /** wind C&C uplift and downward pressure, strength level, psf (replaced by the site wind when windZone is set) */
  Wup: number;
  Wdown: number;
  windZone?: RoofZone;
  deflWindFactor: number;
  /** deflection limit L / n */
  deflLimit: number;
  Cb: number;
  table?: { Ma?: number; Mad?: number; Va?: number; Ix?: number; source: string; verified: boolean };
}

/** flexural strength of one span (ASD, lb-in), single purlin */
export interface PurlinSpanStrength {
  span: number;
  /** sag-rod spacing, in */
  Ly: number;
  Fcre: number;
  Fn: number;
  /** fully braced local M_nℓ/Ω (table or computed) */
  MaLocal: number;
  /** F2.1 at L_y: M_nℓ(F_n)/Ω */
  MaLtb: number;
  /** F4 distortional at L = min(L_cr, L_y) */
  Mad: number;
  /** I6.2.1: R and R M_aℓ (undefined where the method does not apply) */
  R?: number;
  MaR?: number;
  /** governing by region */
  top: number;
  bottomGravity: number;
  bottomUplift: number;
  topBasis: string;
  bottomGravityBasis: string;
  bottomUpliftBasis: string;
}

export interface PurlinRow {
  combo: Combination;
  /** wind direction for combinations with W */
  wind?: "up" | "down";
  /** net factored load, plf (downward +) */
  w: number;
  Mpos: number;
  Mneg: number;
  V: number;
  /** governing flexure ratio along the purlin and where */
  ratio: number;
  x: number;
  M: number;
  Ma: number;
  basis: string;
}

export interface PurlinResult extends MemberResultBase {
  kind: "purlin";
  input: PurlinInput;
  geometry: CfsGeometry;
  computed: ReturnType<typeof cfsAllowable>;
  Ix: number;
  Idefl: number;
  selfWeight: number;
  /** plf on the purlin by type (W: uplift magnitude, Wd: downward) */
  w: { D: number; Lr: number; S: number; Wup: number; Wdown: number };
  spans: PurlinSpanStrength[];
  nested: Array<[number, number]>;
  rLimits: Array<{ label: string; ok: boolean }>;
  rows: PurlinRow[];
  gov: PurlinRow;
  Va: number;
  shearGov: { V: number; combo: string; x: number };
  interaction?: { M: number; V: number; Ma: number; Va: number; ratio: number; combo: string; x: number };
  defl: { live: number; wind: number; allow: number; span: number };
}

const E = 29_500_000;
const OMEGA_B = 1.67;

/** AISI S100-16 Table I6.2.1-1 (VERIFY): simple span by depth; continuous C 0.60, Z 0.70 */
export function rFactor(shape: "Z" | "C", D: number, continuous: boolean) {
  if (continuous) return shape === "Z" ? 0.7 : 0.6;
  if (D <= 6.5) return 0.7;
  if (D <= 8.5) return 0.65;
  return shape === "Z" ? 0.5 : 0.4;
}

/** I6.2.1 geometric limits (VERIFY: from memory of S100-16) */
export function rFactorLimits(g: CfsGeometry, FyKsi: number, spans: number[], lap: number | undefined) {
  const wf = g.B - 2 * (g.R + g.t);
  const lim = [
    { label: `depth D = ${fmt(g.D, 2)} in ≤ 12 in`, ok: g.D <= 12 },
    { label: "flanges with edge stiffeners (lips)", ok: g.d > 0 },
    { label: `60 ≤ D/t = ${fmt(g.D / g.t, 1)} ≤ 170`, ok: g.D / g.t >= 60 && g.D / g.t <= 170 },
    { label: `2.8 ≤ D/B = ${fmt(g.D / g.B, 2)} ≤ 4.5`, ok: g.D / g.B >= 2.8 && g.D / g.B <= 4.5 },
    { label: `16 ≤ flange w/t = ${fmt(wf / g.t, 1)} ≤ 43`, ok: wf / g.t >= 16 && wf / g.t <= 43 },
    { label: `span ≤ 33 ft (max ${fmt(Math.max(...spans), 2)} ft)`, ok: Math.max(...spans) <= 33 },
    { label: `F_y = ${fmt(FyKsi, 0)} ksi ≤ 60 ksi`, ok: FyKsi <= 60 },
  ];
  if (spans.length > 1)
    lim.push({
      label: `lap each side of interior supports ≥ 1.5D = ${fmt((1.5 * g.D) / 12, 2)} ft (${fmt(lap ?? 0, 2)} ft)`,
      ok: (lap ?? 0) * 12 >= 1.5 * g.D - 1e-9,
    });
  return lim;
}

export function designPurlin(ctx: DesignContext, input: PurlinInput): PurlinResult {
  const assumptions: AssumptionEntry[] = [];
  const flags: string[] = [];
  const lines: LoadLine[] = [];
  const u = input;
  const FyK = u.Fy / 1000;
  const g: CfsGeometry = { type: u.shape === "Z" ? "Z" : "S", D: u.D, B: u.B, d: u.d, t: u.t, R: u.R, theta: u.theta };
  const tb = u.table;
  const comp = cfsAllowable(g, FyK);
  const p = comp.props;
  const Ix = tb?.Ix ?? p.Ix;
  const Idefl = tb?.Ix ?? comp.Ixe;
  const MaLocal = tb?.Ma ?? comp.Ma;
  const continuous = u.spans.length > 1;
  const lap = continuous ? (u.lap ?? 0) : 0;

  // wind: roof C&C zone, A = L × max(s, L/3) with the longest span
  let Wup = u.Wup;
  let Wdown = u.Wdown;
  if (u.windZone) {
    if (!ctx.windCC) throw new Error("Wind C&C pressure requested but site wind is not set up");
    const L = Math.max(...u.spans);
    const A = L * Math.max(u.spacing, L / 3);
    const cc = ccPressure(ctx.windCC.qEff, A, u.windZone, ctx.windCC.thetaDeg, ctx.windCC.GCpi, {
      asce7: asce7Of(ctx),
      shape: "gable",
    });
    Wup = cc.pNeg;
    Wdown = cc.pPos;
    assumptions.push(
      fromDefault(
        "Wind (C&C)",
        `${asce7Of(ctx)} roof zone ${u.windZone} (θ = ${fmt(ctx.windCC.thetaDeg, 1)}°), A = ${fmt(A, 1)} ft², q_h K_d = ${fmt(ctx.windCC.qEff, 2)} psf, GCp ${fmt(cc.pos, 2)} / ${fmt(cc.neg, 2)}, GCpi ±${fmt(cc.GCpi, 2)} → uplift ${fmt(Wup, 1)} psf, down ${fmt(Wdown, 1)} psf (min. 16 psf, §30.2.2)`,
        "ASCE 7 §30.3",
      ),
    );
  }

  const selfWeight = (p.A * 490) / 144;
  const wD = u.deadPsf * u.spacing + selfWeight;
  const wLr = u.roofLive * u.spacing;
  const wS = u.snow * u.spacing;
  const wWu = Wup * u.spacing;
  const wWd = Wdown * u.spacing;
  const ln = (type: LoadType, label: string, expr: string, value: number) =>
    lines.push({ type, label, expr, value, unit: "plf" });
  ln("D", "Roof dead", `${fmt(u.deadPsf, 1)} psf × ${fmt(u.spacing, 2)} ft`, u.deadPsf * u.spacing);
  ln("D", "Purlin self weight", `${fmt(p.A, 3)} in² × 490 pcf / 144`, selfWeight);
  if (wLr) ln("Lr", "Roof live", `${fmt(u.roofLive, 1)} psf × ${fmt(u.spacing, 2)} ft`, wLr);
  if (wS) ln("S", "Snow", `${fmt(u.snow, 1)} psf × ${fmt(u.spacing, 2)} ft`, wS);
  if (wWu) ln("W", "Wind uplift (C&C)", `${fmt(Wup, 1)} psf × ${fmt(u.spacing, 2)} ft (upward)`, -wWu);
  if (wWd) ln("W", "Wind downward (C&C)", `${fmt(Wdown, 1)} psf × ${fmt(u.spacing, 2)} ft`, wWd);

  // analysis: unit wind (1 plf down), scaled per direction; zero point loads put stations at the lap ends
  const total = u.spans.reduce((a, b) => a + b, 0);
  const sup = u.spans.reduce<number[]>((xs, s) => [...xs, xs[xs.length - 1] + s], [0]);
  const nested: Array<[number, number]> = lap > 0 ? sup.slice(1, -1).map((x) => [x - lap, x + lap]) : [];
  const udl = (type: LoadType, w: number): BeamLoad => ({ type, kind: "udl", x1: 0, x2: total, w1: w });
  const loads: BeamLoad[] = [udl("D", wD), udl("Lr", wLr), udl("S", wS), udl("W", 1)];
  for (const [a, b] of nested)
    for (const x of [a, b]) if (x > 0 && x < total) loads.push({ type: "D", kind: "point", x, P: 0 });
  const an = analyseBeam({ spans: u.spans }, E * Idefl, loads, ["Lr"]);
  const xs = an.x;
  const spanOf = (x: number) => Math.max(0, sup.findIndex((s, i) => i > 0 && x <= s + 1e-9) - 1);
  const isNested = (x: number) => nested.some(([a, b]) => x > a + 1e-9 && x < b - 1e-9);

  // strength per span
  const rLimits = rFactorLimits(g, FyK, u.spans, lap);
  const rOk = u.roof === "throughFastened" && rLimits.every((l) => l.ok);
  const full = nominalLocal(g, FyK, FyK);
  const spans: PurlinSpanStrength[] = u.spans.map((span) => {
    const Ly = (span * 12) / (u.sagRods + 1);
    const Fcre = ltbFcre(g, p, Ly, u.Cb);
    const Fn = ltbFn(FyK, Fcre);
    const MaLtb = (MaLocal * nominalLocal(g, FyK, Fn).M) / full.M;
    const dist = distortional(g, p, FyK, Ly);
    const Mad = tb?.Mad ?? (dist.Mnd / OMEGA_B) * 1000;
    const R = rOk ? rFactor(u.shape, u.D, continuous) : undefined;
    const MaR = R !== undefined ? R * MaLocal : undefined;
    const tf = u.roof === "throughFastened";
    const top = tf ? Math.min(MaLocal, Mad) : Math.min(MaLtb, Mad);
    const bottomGravity = Math.min(MaLtb, Mad);
    return {
      span,
      Ly,
      Fcre,
      Fn,
      MaLocal,
      MaLtb,
      Mad,
      R,
      MaR,
      top,
      bottomGravity,
      bottomUplift: MaR ?? bottomGravity,
      topBasis: tf
        ? `deck-braced: min(local, distortional) = min(${fmt(MaLocal, 0)}, ${fmt(Mad, 0)})`
        : `sag rods at ${fmt(Ly, 1)} in: min(F2.1, F4) = min(${fmt(MaLtb, 0)}, ${fmt(Mad, 0)})`,
      bottomGravityBasis: `F2.1 at L_y = ${fmt(Ly, 1)} in, F4: min(${fmt(MaLtb, 0)}, ${fmt(Mad, 0)})`,
      bottomUpliftBasis:
        MaR !== undefined
          ? `I6.2.1: R S_e F_y/Ω = ${fmt(R!, 2)} × ${fmt(MaLocal, 0)}`
          : `F2.1 at L_y = ${fmt(Ly, 1)} in, F4: min(${fmt(MaLtb, 0)}, ${fmt(Mad, 0)})`,
    };
  });

  // combinations: wind both directions
  const present: Partial<Record<LoadType, boolean>> = { D: true, Lr: wLr > 0, S: wS > 0, W: wWu + wWd > 0 };
  const combos = relevantCombinations(
    asdCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: present.W, includeSeismic: false }),
    present,
  );
  const env = {
    D: an.byType.D,
    S: an.byType.S,
    W: an.byType.W,
    LrM: patternEnvelope(an, "Lr", "M"),
    LrVL: patternEnvelope(an, "Lr", "VL"),
    LrVR: patternEnvelope(an, "Lr", "VR"),
  };
  const Va = tb?.Va ?? comp.Va;
  let shearGov = { V: 0, combo: "", x: 0, ratio: 0 };
  let inter: PurlinResult["interaction"];
  const rows: PurlinRow[] = [];
  for (const c of combos) {
    const f = (t: LoadType) => c.factors[t] ?? 0;
    const dirs: Array<"up" | "down" | undefined> = f("W")
      ? (["up", "down"] as const).filter((d) => (d === "up" ? wWu : wWd) > 0)
      : [undefined];
    for (const dir of dirs) {
      const ws = dir === "up" ? -wWu : dir === "down" ? wWd : 0;
      const w = f("D") * wD + f("Lr") * wLr + f("S") * wS + f("W") * ws;
      const uplift = w < 0;
      const lr = f("Lr");
      const Mx = (i: number, sgn: 1 | -1) => {
        const pat = lr * (sgn > 0 ? env.LrM.max[i] : env.LrM.min[i]);
        return (f("D") * env.D.M[i] + f("S") * env.S.M[i] + f("W") * ws * env.W.M[i] + pat) * 12; // lb-in
      };
      const Vx = (i: number) => {
        const base = (side: "VL" | "VR") =>
          f("D") * env.D[side][i] + f("S") * env.S[side][i] + f("W") * ws * env.W[side][i];
        const pl = (side: "VL" | "VR") => (side === "VL" ? env.LrVL : env.LrVR);
        return Math.max(
          ...(["VL", "VR"] as const).flatMap((s) => [
            Math.abs(base(s) + lr * pl(s).max[i]),
            Math.abs(base(s) + lr * pl(s).min[i]),
          ]),
        );
      };
      let row: PurlinRow = {
        combo: c,
        wind: dir,
        w,
        Mpos: 0,
        Mneg: 0,
        V: 0,
        ratio: 0,
        x: 0,
        M: 0,
        Ma: 1,
        basis: "",
      };
      xs.forEach((x, i) => {
        const st = spans[spanOf(x)];
        const k = isNested(x) ? 2 : 1;
        for (const sgn of [1, -1] as const) {
          const M = Mx(i, sgn);
          if (sgn > 0 && M <= 0) continue;
          if (sgn < 0 && M >= 0) continue;
          const [Ma0, basis] =
            M > 0
              ? [st.top, st.topBasis]
              : uplift
                ? [st.bottomUplift, st.bottomUpliftBasis]
                : [st.bottomGravity, st.bottomGravityBasis];
          const Ma = k * Ma0;
          const ratio = Math.abs(M) / Ma;
          if (M > row.Mpos) row.Mpos = M;
          if (M < row.Mneg) row.Mneg = M;
          if (ratio > row.ratio)
            row = {
              ...row,
              ratio,
              x,
              M,
              Ma,
              basis: `${M > 0 ? "top" : "bottom"} flange in compression — ${basis}${k > 1 ? " × 2 (nested)" : ""}`,
            };
        }
        const V = Vx(i);
        const kv = isNested(x) ? 2 : 1;
        row.V = Math.max(row.V, V);
        if (V / (kv * Va) > shearGov.ratio)
          shearGov = { V, combo: c.label + (dir ? ` (W ${dir})` : ""), x, ratio: V / (kv * Va) };
        // H2 at interior supports
        if (sup.slice(1, -1).some((s) => Math.abs(s - x) < 1e-9)) {
          const M = Math.max(Math.abs(Mx(i, 1)), Math.abs(Mx(i, -1)));
          const ratio = (M / (kv * MaLocal)) ** 2 + (V / (kv * Va)) ** 2;
          if (!inter || ratio > inter.ratio)
            inter = { M, V, Ma: kv * MaLocal, Va: kv * Va, ratio, combo: c.label + (dir ? ` (W ${dir})` : ""), x };
        }
      });
      rows.push(row);
    }
  }
  const gov = rows.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  const label = (r: PurlinRow) => r.combo.label + (r.wind ? ` (W ${r.wind})` : "");

  // deflection (service): Lr pattern max / S, and 0.42 W both directions, per span L / n
  let defl = { live: 0, wind: 0, allow: 0, span: 0, ratio: 0 };
  const dLr = patternEnvelope(an, "Lr", "defl");
  xs.forEach((x, i) => {
    const L = u.spans[spanOf(x)] * 12;
    const allow = L / u.deflLimit;
    const live = Math.max(Math.abs(dLr.max[i]), Math.abs(dLr.min[i]), Math.abs(an.byType.S.defl[i]));
    const wind = u.deflWindFactor * Math.max(wWu, wWd) * Math.abs(an.byType.W.defl[i]);
    const r = Math.max(live, wind) / allow;
    if (r > defl.ratio) defl = { live, wind, allow, span: L / 12, ratio: r };
  });

  const checks: Check[] = [];
  const ck = (c: Omit<Check, "CD" | "pass">) => checks.push({ CD: 1, pass: c.ratio <= 1 + 1e-9, ...c });
  const regions: Array<[string, (r: PurlinRow) => boolean]> = [
    ["Flexure — gravity (AISI S100 F2 / F3 / F4)", (r) => r.w >= 0],
    [`Flexure — net uplift (${rOk ? "R-factor I6.2.1" : "F2.1 / F4 at the sag rods"})`, (r) => r.w < 0],
  ];
  for (const [name, sel] of regions) {
    const rs = rows.filter(sel);
    if (!rs.length) continue;
    const r = rs.reduce((a, b) => (b.ratio > a.ratio ? b : a));
    if (r.ratio > 0)
      ck({
        name: `${name} at x = ${fmt(r.x, 2)} ft`,
        demand: Math.abs(r.M),
        capacity: r.Ma,
        ratio: r.ratio,
        combo: label(r),
        unit: "lb-in",
      });
  }
  ck({
    name: `Shear V / V_a (${tb?.Va ? "table" : "AISI S100 G2.1"}) at x = ${fmt(shearGov.x, 2)} ft`,
    demand: shearGov.V,
    capacity: shearGov.V / Math.max(shearGov.ratio, 1e-12),
    ratio: shearGov.ratio,
    combo: shearGov.combo,
    unit: "lb",
  });
  if (inter)
    ck({
      name: `Bending and shear (M/M_a)² + (V/V_a)² at support x = ${fmt(inter.x, 2)} ft (H2)`,
      demand: inter.ratio,
      capacity: 1,
      ratio: inter.ratio,
      combo: inter.combo,
      unit: "",
    });
  if (defl.ratio > 0)
    ck({
      name: `Deflection ≤ L / ${fmt(u.deflLimit, 0)} (Lr / S, ${fmt(u.deflWindFactor, 2)} W)`,
      category: "serviceability",
      demand: Math.max(defl.live, defl.wind),
      capacity: defl.allow,
      ratio: defl.ratio,
      combo: defl.live >= defl.wind ? "Lr / S" : `${fmt(u.deflWindFactor, 2)}W`,
      unit: "in",
    });

  // reactions (unfactored by type; W: uplift as negative)
  const reactions = sup.map((x, k) => {
    const by = zeroLoads();
    by.D = an.byType.D.R[k];
    by.Lr = reactionEnvelope(an, "Lr").max[k];
    by.S = an.byType.S.R[k];
    by.W = -wWu * an.byType.W.R[k];
    const net = combos.flatMap((c) => {
      const f = (t: LoadType) => c.factors[t] ?? 0;
      const ws = f("W") ? [-wWu, wWd] : [0];
      return ws.map((s) => ({
        v: f("D") * by.D + f("Lr") * by.Lr + f("S") * by.S + f("W") * s * an.byType.W.R[k],
        c: c.label,
      }));
    });
    const mx = net.reduce((a, b) => (b.v > a.v ? b : a));
    const mn = net.reduce((a, b) => (b.v < a.v ? b : a));
    return {
      support: k,
      name: supportName(k),
      x,
      byType: loadVector(by),
      perFoot: loadVector(Object.fromEntries(Object.entries(by).map(([t, v]) => [t, v / u.spacing])) as typeof by),
      ...(wWu && wWd ? { Wdown: { P: wWd * an.byType.W.R[k], w: (wWd * an.byType.W.R[k]) / u.spacing } } : {}),
      maxDown: mx.v,
      maxDownCombo: mx.c,
      minNet: mn.v,
      minNetCombo: mn.c,
    };
  });
  if (reactions.some((r) => r.minNet < 0))
    flags.push(
      `Net uplift at the supports: ${reactions.map((r) => `${r.name} ${fmt(r.minNet, 0)} lb`).join(", ")} — clip / fasteners to the frame for this reaction`,
    );
  if (u.roof === "throughFastened" && !rOk)
    flags.push(
      `R-factor method (I6.2.1) not applicable: ${rLimits
        .filter((l) => !l.ok)
        .map((l) => l.label)
        .join("; ")} — uplift checked with F2.1 / F4 at the sag-rod spacing`,
    );
  if (u.roof === "standingSeam")
    flags.push("Standing-seam roof without a base test (I6.3): purlins braced only at the sag rods");
  if (continuous && !lap) flags.push("Continuous spans with no lap entered: the splice shall develop continuity");
  if (nested.length)
    flags.push(
      `Nested (lapped) zones: ${nested.map(([a, b]) => `${fmt(Math.max(0, a), 2)} to ${fmt(Math.min(total, b), 2)} ft`).join(", ")} — moment strength × 2 only within these lengths`,
    );

  assumptions.push(
    fromDefault(
      "Section",
      `${u.shape === "Z" ? "Z" : "C"} ${fmt(u.D, 3)} × ${fmt(u.B, 3)} in, lip ${fmt(u.d, 3)} in at ${fmt(u.theta, 0)}°, t = ${fmt(u.t, 4)} in, R = ${fmt(u.R, 4)} in, F_y = ${fmt(FyK, 0)} ksi; A = ${fmt(p.A, 3)} in², I_x = ${fmt(Ix, 2)} in⁴, S_x = ${fmt(p.Sx, 3)} in³, S_e = ${fmt(comp.Sxe, 3)} in³${tb?.Ix ? " (I_x table)" : ""}`,
      tb ? tb.source : "rounded-corner center-line properties",
      !tb?.verified,
    ),
    fromDefault(
      "Section strength (AISI S100)",
      `M_aℓ = ${fmt(MaLocal, 0)} lb-in ${tb?.Ma ? "(table)" : "(App. 1 effective width at F_y)"}; distortional k_φ = 0 at L = min(L_cr = ${fmt(comp.dist?.Lcr ?? 0, 1)} in, L_y); V_a = ${fmt(Va, 0)} lb — ${CFS_VERIFY}`,
      "AISI S100-16 F2, F3, F4, G2, I6.2.1",
      true,
    ),
    fromDefault(
      "Analysis",
      "Uniform EI (lap stiffness ignored), knife-edge supports, loads normal to the purlin (low slope; weak-axis component to the deck and sag rods, not checked); web crippling at the supports by the clip — not checked",
      "engineering judgment",
      true,
    ),
    fromDefault(
      "Bracing",
      u.roof === "throughFastened"
        ? `Through-fastened deck braces the top flange continuously; sag rods (${u.sagRods} per span) brace the bottom flange; deck and fasteners per I6.2.1 (min. 0.018 in panel, No. 12 screws ≤ 12 in o.c.)`
        : `Standing seam: both flanges braced only at the ${u.sagRods} sag-rod line(s) per span`,
      "AISI S100-16 I6.2.1 / I6.3",
      true,
    ),
  );

  return {
    id: u.id,
    mark: u.mark,
    kind: "purlin",
    title: "Cold-formed steel purlin",
    callout: `${u.shape === "Z" ? `${fmt(u.D, 0)}Z${fmt(u.B, 2)}` : `${fmt(u.D, 0)}C${fmt(u.B, 2)}`} × ${fmt(u.t * 1000, 0)} mil (F_y ${fmt(FyK, 0)} ksi) @ ${fmt(u.spacing, 2)} ft, ${u.spans.map((s) => fmt(s, 2)).join(" + ")} ft${nested.length ? `, nested ${fmt(lap, 2)} ft each side` : ""}`,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions,
    loadLines: lines,
    assumptions,
    flags,
    input: { ...u, Wup, Wdown },
    geometry: g,
    computed: comp,
    Ix,
    Idefl,
    selfWeight,
    w: { D: wD, Lr: wLr, S: wS, Wup: wWu, Wdown: wWd },
    spans,
    nested,
    rLimits,
    rows,
    gov,
    Va,
    shearGov,
    interaction: inter,
    defl,
  };
}
