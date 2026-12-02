/**
 * MF-# single-bay steel portal / moment frame (garage-door and window-wall frames), AISC 360
 * LRFD or ASD, ASCE 7 combinations.
 *
 * Analysis: first-order 2D direct-stiffness model (columns fixed or pinned at the base,
 * rigid beam-to-column joints), one result per load type, superposed per combination with
 * the lateral loads acting in both directions. Second-order effects by the approximate
 * method of App. 8: B2 = 1 / (1 − α P_story / P_e,story) ≥ 1, P_e,story = R_M H L / Δ_H with
 * R_M = 0.85 (all columns in the moment frame), B1 = C_m / (1 − α P_r / P_e1) ≥ 1;
 * M_r = B1 M_nt + B2 M_lt, P_r = P_nt + B2 P_lt. Stability by the effective length method
 * (App. 7.2): sway K from the alignment-chart equation (G = 1.0 fixed, 10 pinned base),
 * notional loads 0.002 α Y_i in gravity-only combinations, valid while B2 ≤ 1.5.
 * Members: compression (Ch. E), flexure (Ch. F, C_b = 1.0), shear (Ch. G), H1-1.
 * Serviceability: wind drift (project limit) and seismic drift δ = C_d δ_xe / I_e ≤ 0.020 h
 * (ASCE 7 Table 12.12-1); beam deflection to IBC Table 1604.3.
 * Beam-to-column moment connection: SCN (moment) with the frame forces; base: BP.
 */

import { analyseFrame, type FrameLoads, type FrameResult } from "../analysis/frame";
import { getCycle } from "../core/codes";
import { combine, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { E_STEEL, steelGrade, steelShape } from "../data/steel";
import {
  amplifierB1,
  available,
  cmFromEnds,
  compression,
  flexureMajor,
  interactionH1,
  shearMajor,
  type SteelMethod,
} from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import { resolveDeflection, type DeflectionInput, type DesignContext, type ExtraLoad, type LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { steelCombos } from "./steel";
import type { MemberReaction, MemberResultBase } from "./types";

export interface SteelFrameInput {
  id: string;
  mark: string;
  description: string;
  method: SteelMethod;
  /** clear height to the beam centreline, ft; span centre to centre of columns, ft */
  H: number;
  L: number;
  base: "fixed" | "pinned";
  column: string;
  columnGrade: string;
  beam: string;
  beamGrade: string;
  /** out-of-plane unbraced length of the columns and of the beam compression flange, ft */
  colLb: number;
  beamLb: number;
  /** gravity on the beam: line loads (plf) and point loads (lb) from the members above */
  extra: ExtraLoad[];
  /** lateral loads at the beam level, lb (W, E — strength level) */
  lateral: Array<{ type: LoadType; H: number; label: string }>;
  selfWeight: boolean;
  deflection: DeflectionInput;
  /** wind drift: service fraction of W and limit h / n */
  windDrift: { factor: number; limit: number };
  /** seismic drift amplification and importance factor */
  Cd: number;
  Ie: number;
}

export interface SteelFrameResult extends MemberResultBase, CalcSheetData {
  kind: "steelFrame";
  input: SteelFrameInput;
}

/** Sway alignment-chart equation (AISC 360 Commentary App. 7): solves for K ≥ 1. */
export function swayK(GA: number, GB: number): number {
  const f = (K: number) => {
    const p = Math.PI / K;
    return (GA * GB * p * p - 36) / (6 * (GA + GB)) - p / Math.tan(p);
  };
  let lo = 1.0000001;
  let hi = 50;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (f(lo) * f(mid) <= 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

const LATERAL: LoadType[] = ["W", "E"];

export function designSteelFrame(ctx: DesignContext, fr: SteelFrameInput): SteelFrameResult {
  const cy = getCycle(ctx.cycleId);
  const m = fr.method;
  const cs = steelShape(fr.column);
  const bs = steelShape(fr.beam);
  const cg = steelGrade(fr.columnGrade);
  const bg = steelGrade(fr.beamGrade);
  const H = fr.H * 12;
  const L = fr.L * 12;
  const E = E_STEEL;
  const fixed = fr.base === "fixed";
  // nodes: 0 base left, 1 top left, 2 top right, 3 base right, 4 beam midspan
  const nodes = [
    { x: 0, y: 0, fix: [true, true, fixed] as [boolean, boolean, boolean] },
    { x: 0, y: H },
    { x: L, y: H },
    { x: L, y: 0, fix: [true, true, fixed] as [boolean, boolean, boolean] },
    { x: L / 2, y: H },
  ];
  const colE = { E, A: cs.A, I: cs.Ix };
  const beamE = { E, A: bs.A, I: bs.Ix };
  const elems = [
    { i: 0, j: 1, ...colE },
    { i: 1, j: 4, ...beamE },
    { i: 4, j: 2, ...beamE },
    { i: 3, j: 2, ...colE },
  ];

  // loads by type (kip, in)
  const byType: Partial<Record<LoadType, FrameLoads>> = {};
  const lt = (t: LoadType) => (byType[t] ??= { nodal: [], udl: [], point: [] });
  const loadLines: LoadLine[] = [];
  const onBeam = (x: number, P: number, t: LoadType) => {
    const xi = Math.min(Math.max(x * 12, 0), L);
    const [elem, a] = xi <= L / 2 ? [1, xi] : [2, xi - L / 2];
    lt(t).point!.push({ elem, a, Py: -P / 1000 });
  };
  for (const e of fr.extra) {
    if (e.kind === "drift") throw new Error(`${e.label}: enter the drift as a line load on the frame beam`);
    if (e.kind === "point") {
      onBeam(e.x ?? fr.L / 2, e.P ?? 0, e.type);
      loadLines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(e.P ?? 0, 0)} lb at ${fmt(e.x ?? fr.L / 2, 2)} ft`,
        value: e.P ?? 0,
        unit: "lb",
      });
    } else {
      const x1 = e.x1 ?? 0;
      const x2 = e.x2 ?? fr.L;
      const w = e.w ?? 0;
      if (x1 <= 0 && x2 >= fr.L) for (const el of [1, 2]) lt(e.type).udl!.push({ elem: el, wy: -w / 12000 });
      else {
        // partial line load: 20 equal point loads
        const n = 20;
        for (let i = 0; i < n; i++) onBeam(x1 + ((i + 0.5) * (x2 - x1)) / n, (w * (x2 - x1)) / n, e.type);
      }
      loadLines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(w, 1)} plf from ${fmt(x1, 2)} to ${fmt(x2, 2)} ft`,
        value: w,
        unit: "plf",
      });
    }
  }
  if (fr.selfWeight) {
    for (const el of [1, 2]) lt("D").udl!.push({ elem: el, wy: -bs.wt / 12000 });
    lt("D").nodal!.push({ node: 1, Fy: (-cs.wt * fr.H) / 1000 }, { node: 2, Fy: (-cs.wt * fr.H) / 1000 });
    loadLines.push(
      { type: "D", label: `Beam self weight — ${bs.name}`, expr: `${fmt(bs.wt, 1)} plf`, value: bs.wt, unit: "plf" },
      {
        type: "D",
        label: `Column self weight — ${cs.name} (applied at the column top)`,
        expr: `${fmt(cs.wt, 1)} plf × ${fmt(fr.H, 2)} ft`,
        value: cs.wt * fr.H,
        unit: "lb",
      },
    );
  }
  for (const l of fr.lateral) {
    lt(l.type).nodal!.push({ node: 1, Fx: l.H / 1000 });
    loadLines.push({
      type: l.type,
      label: l.label,
      expr: `${fmt(l.H, 0)} lb at the beam level`,
      value: l.H,
      unit: "lb",
    });
  }
  // every case on one station list per element (point-load positions of all types)
  const stations = elems.map((_, n) =>
    Object.values(byType).flatMap((l) => (l.point ?? []).filter((p) => p.elem === n).map((p) => p.a)),
  );
  const res: Partial<Record<LoadType, FrameResult>> = {};
  for (const t of LOAD_TYPES) if (byType[t]) res[t] = analyseFrame(nodes, elems, byType[t]!, stations);
  const unit = analyseFrame(nodes, elems, { nodal: [{ node: 1, Fx: 1 }] }, stations);
  const dUnit = (unit.d[1][0] + unit.d[2][0]) / 2; // in per kip

  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (res[t]) present[t] = true;
  const combos = steelCombos(ctx, m, present);
  const alpha = m === "LRFD" ? 1 : 1.6;

  // stability: effective length (in plane)
  const Gtop = cs.Ix / H / (bs.Ix / L);
  const Gbase = fixed ? 1 : 10;
  const K = swayK(Gtop, Gbase);

  // per-combination effects (kip, in)
  type Eff = { N: number[]; V: number[][]; M: number[][]; R: number[][] };
  const zeroEff = (): Eff => ({
    N: elems.map(() => 0),
    V: unit.elements.map((e) => e.x.map(() => 0)),
    M: unit.elements.map((e) => e.x.map(() => 0)),
    R: nodes.map(() => [0, 0, 0]),
  });
  const sumInto = (acc: Eff, r: FrameResult, k: number) => {
    r.elements.forEach((el, i) => {
      acc.N[i] += k * el.N;
      el.M.forEach((v, s) => (acc.M[i][s] += k * v));
      el.V.forEach((v, s) => (acc.V[i][s] += k * v));
    });
    r.R.forEach((row, n) => row.forEach((v, q) => (acc.R[n][q] += k * v)));
  };
  const PeStory = (0.85 * H) / dUnit; // R_M H L / Δ_H per unit story shear (A-8-7)
  const effects = (c: Combination, sign: number) => {
    const nt = zeroEff();
    const ltE = zeroEff();
    for (const t of LOAD_TYPES) {
      const f = c.factors[t] ?? 0;
      const r = res[t];
      if (f && r) sumInto(LATERAL.includes(t) ? ltE : nt, r, LATERAL.includes(t) ? f * sign : f);
    }
    const Pstory = nt.R[0][1] + nt.R[3][1]; // total factored gravity
    if (!LATERAL.some((t) => (c.factors[t] ?? 0) && res[t])) sumInto(ltE, unit, 0.002 * alpha * Pstory * sign);
    const B2 = Math.max(1, 1 / (1 - (alpha * Pstory) / PeStory));
    return { nt, ltE, B2 };
  };

  const calc: CalcLine[] = [];
  const checks: Check[] = [];
  const flags: string[] = [];
  const req = m === "LRFD" ? "u" : "a";
  const ph = (phi: number, om: number) => (m === "LRFD" ? `φ = ${phi}` : `Ω = ${om}`);
  calc.push(
    {
      head: "Frame",
      desc: "Geometry",
      expr: `h = ${fmt(fr.H, 2)} ft; L = ${fmt(fr.L, 2)} ft (column centrelines); ${fixed ? "fixed" : "pinned"} bases; rigid beam-to-column joints`,
    },
    {
      desc: "Columns",
      expr: `${cs.name} ${cg.label}: A = ${fmt(cs.A, 2)} in², I_x = ${fmt(cs.Ix, 1)} in⁴; out-of-plane L_b = ${fmt(fr.colLb, 2)} ft`,
    },
    {
      desc: "Beam",
      expr: `${bs.name} ${bg.label}: A = ${fmt(bs.A, 2)} in², I_x = ${fmt(bs.Ix, 1)} in⁴; compression flange L_b = ${fmt(fr.beamLb, 2)} ft`,
    },
    {
      head: "Stability — effective length method (App. 7.2)",
      desc: "Alignment chart, sway frame",
      expr: `G_top = (I_c / h) / (I_b / L) = ${fmt(Gtop, 3)}; G_base = ${fmt(Gbase, 1)} (${fixed ? "fixed" : "pinned"}, Commentary App. 7); K = ${fmt(K, 3)}`,
    },
    {
      desc: "Story stiffness (first order)",
      expr: `Δ_H / H = ${fmt(dUnit, 5)} in/kip; P_e,story = R_M H L / Δ_H = 0.85 × ${fmt(H, 1)} / ${fmt(dUnit, 5)} = ${fmt(PeStory, 0)} kip (A-8-7)`,
    },
  );

  // envelope over combinations and directions
  type Col = {
    ratio: number;
    c: string;
    Pr: number;
    Mr: number;
    B1: number;
    B2: number;
    Vr: number;
    inter: ReturnType<typeof interactionH1>;
  };
  let colGov: Col | undefined;
  let beamGov: Col | undefined;
  let B2max = 1;
  const Lcx = K * H;
  const colC = compression(cs, cg.Fy, E, Lcx, fr.colLb * 12);
  const colF = flexureMajor(cs, cg.Fy, E, fr.colLb * 12, 1);
  const colV = shearMajor(cs, cg.Fy, E);
  const Pc = available(colC.Pn, { phi: 0.9, omega: 1.67 }, m);
  const Mcc = available(colF.Mn, { phi: 0.9, omega: 1.67 }, m);
  const Vcc = available(colV.Vn, colV.factor, m);
  const bmC = compression(bs, bg.Fy, E, L, fr.beamLb * 12);
  const bmF = flexureMajor(bs, bg.Fy, E, fr.beamLb * 12, 1);
  const bmV = shearMajor(bs, bg.Fy, E);
  const Pcb = available(bmC.Pn, { phi: 0.9, omega: 1.67 }, m);
  const Mcb = available(bmF.Mn, { phi: 0.9, omega: 1.67 }, m);
  const Vcb = available(bmV.Vn, bmV.factor, m);
  let maxVb = { v: 0, c: "" };
  let maxVc = { v: 0, c: "" };
  const baseEnv = { V: 0, M: 0, P: 0, U: 0, c: "", cu: "" };

  for (const c of combos)
    for (const sign of [1, -1]) {
      const ef = effects(c, sign);
      B2max = Math.max(B2max, ef.B2);
      for (const ci of [0, 3]) {
        const Pnt = -ef.nt.N[ci];
        const Plt = -ef.ltE.N[ci];
        const Pr = Pnt + ef.B2 * Plt;
        const Mn = ef.nt.M[ci];
        const Ml = ef.ltE.M[ci];
        const Ma = Mn[0];
        const Mb = Mn[Mn.length - 1];
        const big = Math.max(Math.abs(Ma), Math.abs(Mb));
        const r12 = big > 1e-9 ? (Ma * Mb > 0 ? -1 : 1) * (Math.min(Math.abs(Ma), Math.abs(Mb)) / big) : 0;
        const b1 = Pr > 0 ? amplifierB1(Pr, cs.Ix, H, E, m, cmFromEnds(r12)).B1 : 1;
        const Mr = Math.max(...Mn.map((v, s) => Math.abs(b1 * v + ef.B2 * Ml[s])));
        const inter = interactionH1(Math.max(Pr, 0), Pc, Mr, Mcc, 0, 1);
        if (!colGov || inter.ratio > colGov.ratio)
          colGov = {
            ratio: inter.ratio,
            c: `${c.label}${sign < 0 ? " (lateral ←)" : ""}`,
            Pr,
            Mr,
            B1: b1,
            B2: ef.B2,
            Vr: 0,
            inter,
          };
        const Vr = Math.max(...ef.nt.V[ci].map((v, s) => Math.abs(v + ef.B2 * ef.ltE.V[ci][s])));
        if (Vr > maxVc.v) maxVc = { v: Vr, c: c.label };
        const node = ci === 0 ? 0 : 3;
        const Rv = ef.nt.R[node][1] + ef.B2 * ef.ltE.R[node][1];
        const Rh = Math.abs(ef.nt.R[node][0] + ef.B2 * ef.ltE.R[node][0]);
        const Rm = Math.abs(ef.nt.R[node][2] + ef.B2 * ef.ltE.R[node][2]);
        if (Rh > baseEnv.V) [baseEnv.V, baseEnv.c] = [Rh, c.label];
        baseEnv.M = Math.max(baseEnv.M, Rm);
        baseEnv.P = Math.max(baseEnv.P, Rv);
        if (-Rv > baseEnv.U) [baseEnv.U, baseEnv.cu] = [-Rv, c.label];
      }
      // beam: two halves
      let Mr = 0;
      let Vr = 0;
      let Pb = 0;
      for (const bi of [1, 2]) {
        ef.nt.M[bi].forEach((v, s) => (Mr = Math.max(Mr, Math.abs(v + ef.B2 * ef.ltE.M[bi][s]))));
        ef.nt.V[bi].forEach((v, s) => (Vr = Math.max(Vr, Math.abs(v + ef.B2 * ef.ltE.V[bi][s]))));
        Pb = Math.max(Pb, -(ef.nt.N[bi] + ef.B2 * ef.ltE.N[bi]));
      }
      const inter = interactionH1(Math.max(Pb, 0), Pcb, Mr, Mcb, 0, 1);
      if (!beamGov || inter.ratio > beamGov.ratio)
        beamGov = {
          ratio: inter.ratio,
          c: `${c.label}${sign < 0 ? " (lateral ←)" : ""}`,
          Pr: Pb,
          Mr,
          B1: 1,
          B2: ef.B2,
          Vr,
          inter,
        };
      if (Vr > maxVb.v) maxVb = { v: Vr, c: c.label };
    }
  const k1 = (v: number) => fmt(v, 2);
  const mText = (v: number) => `${fmt(v / 12, 2)} kip-ft`;
  if (colGov) {
    calc.push(
      {
        head: "Columns — Ch. E, F, H",
        desc: "Second-order amplifiers (App. 8)",
        expr: `B2 = 1 / (1 − α P_story / P_e,story) = ${fmt(colGov.B2, 3)}; B1 = C_m / (1 − α P_r / P_e1) = ${fmt(colGov.B1, 3)} (α = ${alpha})`,
      },
      {
        desc: "Required strength",
        expr: `P_r${req} = ${k1(colGov.Pr)} kip; M_r${req} = B1 M_nt + B2 M_lt = ${mText(colGov.Mr)} (${colGov.c})`,
      },
      {
        desc: "Compression (Ch. E)",
        expr: `L_cx = K h = ${fmt(Lcx, 1)} in, L_cy = ${fmt(fr.colLb * 12, 1)} in; P_n = ${k1(colC.Pn)} kip; P_c = ${k1(Pc)} kip (${ph(0.9, 1.67)})`,
      },
      { desc: "Flexure (Ch. F)", expr: `M_n = ${mText(colF.Mn)} (${colF.limit}); M_c = ${mText(Mcc)} (C_b = 1.0)` },
      {
        desc: `Interaction (${colGov.inter.eq})`,
        expr: `${colGov.inter.expr} = ${fmt(colGov.ratio, 3)} ≤ 1.0`,
        pass: colGov.ratio <= 1,
      },
      { desc: "Shear (Ch. G)", expr: `V_r = ${k1(maxVc.v)} kip ≤ V_c = ${k1(Vcc)} kip`, pass: maxVc.v <= Vcc },
    );
    checks.push(
      {
        name: `Column combined axial + flexure (${colGov.inter.eq})`,
        demand: colGov.ratio,
        capacity: 1,
        ratio: colGov.ratio,
        pass: colGov.ratio <= 1,
        combo: colGov.c,
        CD: 1,
        unit: "",
      },
      {
        name: "Column shear (Ch. G)",
        demand: maxVc.v,
        capacity: Vcc,
        ratio: maxVc.v / Vcc,
        pass: maxVc.v <= Vcc,
        combo: maxVc.c,
        CD: 1,
        unit: "kip",
      },
    );
  }
  if (beamGov) {
    calc.push(
      {
        head: "Beam — Ch. F, G, H",
        desc: "Required strength",
        expr: `P_r = ${k1(beamGov.Pr)} kip; M_r = ${mText(beamGov.Mr)} (${beamGov.c})`,
      },
      {
        desc: "Flexure (Ch. F)",
        expr: `M_n = ${mText(bmF.Mn)} (${bmF.limit}); M_c = ${mText(Mcb)} (L_b = ${fmt(fr.beamLb, 2)} ft, C_b = 1.0)`,
      },
      {
        desc: `Interaction (${beamGov.inter.eq})`,
        expr: `${beamGov.inter.expr} = ${fmt(beamGov.ratio, 3)} ≤ 1.0 (P_c = ${k1(Pcb)} kip)`,
        pass: beamGov.ratio <= 1,
      },
      { desc: "Shear (Ch. G)", expr: `V_r = ${k1(maxVb.v)} kip ≤ V_c = ${k1(Vcb)} kip`, pass: maxVb.v <= Vcb },
    );
    checks.push(
      {
        name: `Beam combined flexure + axial (${beamGov.inter.eq})`,
        demand: beamGov.ratio,
        capacity: 1,
        ratio: beamGov.ratio,
        pass: beamGov.ratio <= 1,
        combo: beamGov.c,
        CD: 1,
        unit: "",
      },
      {
        name: "Beam shear (Ch. G)",
        demand: maxVb.v,
        capacity: Vcb,
        ratio: maxVb.v / Vcb,
        pass: maxVb.v <= Vcb,
        combo: maxVb.c,
        CD: 1,
        unit: "kip",
      },
    );
  }
  calc.push({
    desc: "Effective length method limit (App. 7.2.1)",
    expr: `Δ_2nd / Δ_1st ≈ B2 = ${fmt(B2max, 3)} ≤ 1.5`,
    pass: B2max <= 1.5,
  });
  checks.push({
    name: "B2 ≤ 1.5 (effective length method, App. 7.2.1)",
    category: "detailing",
    demand: B2max,
    capacity: 1.5,
    ratio: B2max / 1.5,
    pass: B2max <= 1.5,
    combo: "—",
    CD: 1,
    unit: "",
  });
  if (B2max > 1.5) flags.push("B2 > 1.5: use the direct analysis method (Ch. C) or stiffen the frame");

  // serviceability
  const lim = resolveDeflection(fr.deflection);
  if (res.W) {
    const dw = Math.abs((res.W.d[1][0] + res.W.d[2][0]) / 2) * fr.windDrift.factor;
    const a = H / fr.windDrift.limit;
    calc.push({
      head: "Serviceability",
      desc: "Wind drift (project limit)",
      expr: `Δ = ${fmt(fr.windDrift.factor, 2)} Δ_W = ${fmt(dw, 3)} in ≤ h / ${fr.windDrift.limit} = ${fmt(a, 3)} in`,
      pass: dw <= a,
    });
    checks.push({
      name: `Wind drift (h/${fr.windDrift.limit}, project limit)`,
      category: "serviceability",
      demand: dw,
      capacity: a,
      ratio: dw / a,
      pass: dw <= a,
      combo: `${fmt(fr.windDrift.factor, 2)}W`,
      CD: 1,
      unit: "in",
    });
  }
  if (res.E) {
    const dxe = Math.abs((res.E.d[1][0] + res.E.d[2][0]) / 2);
    const dx = (fr.Cd * dxe) / fr.Ie;
    const a = 0.02 * H;
    calc.push({
      head: res.W ? undefined : "Serviceability",
      desc: "Seismic drift (ASCE 7 §12.8.6, Table 12.12-1)",
      expr: `δ_x = C_d δ_xe / I_e = ${fmt(fr.Cd, 2)} × ${fmt(dxe, 3)} / ${fmt(fr.Ie, 2)} = ${fmt(dx, 3)} in ≤ 0.020 h = ${fmt(a, 3)} in`,
      pass: dx <= a,
    });
    checks.push({
      name: "Seismic drift 0.020h (ASCE 7 Table 12.12-1)",
      category: "serviceability",
      demand: dx,
      capacity: a,
      ratio: dx / a,
      pass: dx <= a,
      combo: "E",
      CD: 1,
      unit: "in",
    });
  }
  // beam midspan deflection relative to the column tops, in (sag +)
  const sag = (t: LoadType) => (res[t] ? (res[t]!.d[1][1] + res[t]!.d[2][1]) / 2 - res[t]!.d[4][1] : 0);
  const dLive = Math.max(0, ...(["L", "Lr", "S"] as LoadType[]).map(sag));
  const dTot = Math.max(0, sag("D") + dLive);
  calc.push(
    {
      desc: `Beam deflection, live (${lim.ref})`,
      expr: `Δ_L = ${fmt(dLive, 3)} in ≤ L / ${lim.live} = ${fmt(L / lim.live, 3)} in`,
      pass: dLive <= L / lim.live,
    },
    {
      desc: "Beam deflection, total",
      expr: `Δ_T = ${fmt(dTot, 3)} in ≤ L / ${lim.total} = ${fmt(L / lim.total, 3)} in`,
      pass: dTot <= L / lim.total,
    },
  );
  checks.push(
    {
      name: `Beam deflection, live (L/${lim.live})`,
      category: "serviceability",
      demand: dLive,
      capacity: L / lim.live,
      ratio: (dLive * lim.live) / L,
      pass: dLive <= L / lim.live,
      combo: "L",
      CD: 1,
      unit: "in",
    },
    {
      name: `Beam deflection, total (L/${lim.total})`,
      category: "serviceability",
      demand: dTot,
      capacity: L / lim.total,
      ratio: (dTot * lim.total) / L,
      pass: dTot <= L / lim.total,
      combo: "D + L",
      CD: 1,
      unit: "in",
    },
  );

  // reactions by type at the bases (lb, upward +)
  const reactions: MemberReaction[] = [0, 3].map((node, i) => {
    const byT = zeroLoads();
    for (const t of LOAD_TYPES) byT[t] = (res[t]?.R[node][1] ?? 0) * 1000;
    const asd = combos.map((c) => ({ v: combine(byT, c), c: c.label }));
    const mx = asd.reduce((a, x) => (x.v > a.v ? x : a));
    const mn = asd.reduce((a, x) => (x.v < a.v ? x : a));
    return {
      support: i,
      name: i === 0 ? "Left base" : "Right base",
      x: i === 0 ? 0 : fr.L,
      byType: byT,
      maxDown: mx.v,
      maxDownCombo: mx.c,
      minNet: mn.v,
      minNetCombo: mn.c,
    };
  });
  const baseLines = LOAD_TYPES.filter((t) => res[t]).map(
    (t) =>
      `${t}: V = ${fmt(Math.abs(res[t]!.R[0][0]), 2)} / ${fmt(Math.abs(res[t]!.R[3][0]), 2)} kip, P = ${fmt(res[t]!.R[0][1], 2)} / ${fmt(res[t]!.R[3][1], 2)} kip${fixed ? `, M = ${fmt(Math.abs(res[t]!.R[0][2]) / 12, 2)} / ${fmt(Math.abs(res[t]!.R[3][2]) / 12, 2)} kip-ft` : ""}`,
  );
  calc.push(
    {
      head: "Base reactions by load type (left / right, unfactored)",
      desc: "To footings and base plates",
      expr: baseLines.join("; "),
    },
    {
      desc: "Envelope (factored, with B2)",
      expr: `V_max = ${k1(baseEnv.V)} kip (${baseEnv.c}); P_max = ${k1(baseEnv.P)} kip; uplift ${baseEnv.U > 0 ? `${k1(baseEnv.U)} kip (${baseEnv.cu})` : "none"}${fixed ? `; M_max = ${fmt(baseEnv.M / 12, 2)} kip-ft` : ""}`,
    },
  );
  flags.push(
    "Beam-to-column moment connection: design as SCN (moment) with the joint moment; bases: BP with the base reactions",
  );
  if (fixed)
    flags.push(
      "Fixed bases: base plate, anchor rods and footing must develop the base moment (rotational restraint) — VERIFY with BP / footing",
    );
  flags.push(
    "Systems not specifically detailed for seismic resistance (R = 3) are limited to SDC A–C (ASCE 7 Table 12.2-1); otherwise AISC 341",
  );

  const governing = governingCheck(checks);
  const callout = `${cs.name} columns / ${bs.name} beam, ${fixed ? "fixed" : "pinned"} bases`;
  return {
    id: fr.id,
    mark: fr.mark,
    kind: "steelFrame",
    title: "Steel moment frame",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions,
    loadLines,
    assumptions: [
      fromDefault(
        "Analysis",
        "First-order elastic 2D frame (direct stiffness), amplified by B1 / B2 (AISC 360 App. 8); M_nt from gravity, M_lt from lateral and notional loads",
        "AISC 360 App. 8",
      ),
      fromDefault(
        "Stability",
        `Effective length method (App. 7.2), K = ${fmt(K, 3)} from the sway alignment chart; notional loads 0.002αY_i in gravity-only combinations`,
        "AISC 360 App. 7.2",
      ),
      fromDefault(
        "Bending axis",
        "Columns and beam bend about their strong axis in the plane of the frame; C_b = 1.0",
        "Method",
      ),
    ],
    flags,
    input: fr,
    sheetTitle: `Steel moment frame design (${cy.aisc360}, ${m})`,
    material: `${cy.aisc360} Ch. C, E, F, G, H, App. 7, 8; ${cy.asce7} §12.8.6, 12.12`,
    combos:
      m === "LRFD"
        ? `${cy.asce7} §2.3 strength combinations, lateral both directions`
        : `${cy.asce7} §2.4 ASD combinations, lateral both directions`,
    calc,
    summary: [
      ["Frame", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
      [
        "Base forces (factored envelope)",
        `V = ${k1(baseEnv.V)} kip; P = ${k1(baseEnv.P)} kip${fixed ? `; M = ${fmt(baseEnv.M / 12, 2)} kip-ft` : ""}`,
      ],
    ],
    limits: [
      "Frame bracing at the column tops and beam compression flange per the drawings; shop drawings by the fabricator.",
    ],
  };
}
