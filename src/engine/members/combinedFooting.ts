/**
 * CF-# combined footings and GB-# grade beams (ACI 318-19, ASCE 7 §2.3 / §2.4).
 *
 * Combined footing (rigid, on soil):
 *  - Service bearing, every ASD combination: resultant of the column / wall loads plus
 *    footing and soil weight; q = P / (B L) (1 ± 6e / L) for |e| ≤ L / 6, else
 *    q_max = 2P / (3 B (L/2 − |e|)) (IBC 1806.2 or geotechnical value)
 *  - Strength: net factored soil pressure, linear (rigid footing), loads at their positions;
 *    shear and moment along the length by statics; flexure top and bottom (22.2),
 *    A_s,min = 0.0018 A_g (7.6.1.1), one-way shear at d from the column faces (22.5),
 *    two-way shear at d / 2 around each column (22.6), transverse flexure in a band
 *    c + d under each column (cantilever from the column face)
 * Grade beam (spanning between piers / caissons, soil support ignored):
 *  - Continuous beam on the pier supports, live load patterned (ASCE 7 §4.3.3);
 *    flexure (22.2) with A_s,min (9.6.1.2), shear (22.5) with or without stirrups
 *    (A_v,min 9.6.3.4, spacing d / 2 per 9.7.6.2.2); pier reactions to the load path
 */

import { analyseBeam, patternEnvelope, reactionEnvelope, type BeamLoad } from "../analysis/beam";
import { getCycle } from "../core/codes";
import { asdCombinations, combine, relevantCombinations, strengthCombinations, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, loadVector, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { bar, flexure, oneWayShear, twoWayShearStress } from "../design/concrete";
import { governingCheck, type Check } from "../design/wood";
import { asce7Of, type DesignContext, type ExtraLoad, type LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import type { MemberReaction, MemberResultBase } from "./types";

export interface BarSet {
  size: string;
  count: number;
}

export interface CombinedFootingInput {
  id: string;
  mark: string;
  description: string;
  mode: "footing" | "gradeBeam";
  /** overall length, ft */
  L: number;
  /** footing: width, ft */
  B: number;
  /** grade beam: width, in */
  bw: number;
  /** thickness / depth, in */
  h: number;
  /** grade beam: pier positions from the left end, ft (≥ 2) */
  supports: number[];
  /** columns / posts on the footing: position from the left end, ft, and square bearing size, in */
  columns: Array<{ x: number; c: number }>;
  bottom: BarSet;
  top: BarSet;
  /** footing: transverse bottom bars */
  transverse?: { size: string; spacing: number };
  /** grade beam: closed stirrups */
  stirrups?: { size: string; legs: number; spacing: number };
  /** clear cover to the main bars, in */
  cover: number;
  /** soil over the footing, in */
  soilOver: number;
  extra: ExtraLoad[];
  // from the project criteria
  fc: number;
  fy: number;
  qa: number;
  qaSource: string;
  soilDensity: number;
}

export interface CombinedFootingResult extends MemberResultBase, CalcSheetData {
  kind: "combinedFooting";
  input: CombinedFootingInput;
}

const N = 400;
const k = (v: number) => fmt(v / 1000, 2);

interface Applied {
  points: Array<{ x: number; P: LoadVector; label: string }>;
  lines: Array<{ x1: number; x2: number; w: LoadVector }>;
}

function gather(f: CombinedFootingInput): { ap: Applied; loadLines: LoadLine[] } {
  const ap: Applied = { points: [], lines: [] };
  const loadLines: LoadLine[] = [];
  for (const e of f.extra) {
    if (e.kind === "drift") throw new Error(`${e.label}: snow drift is not a foundation load`);
    if (e.kind === "point") {
      const x = e.x ?? 0;
      if (x < 0 || x > f.L)
        throw new Error(`${e.label}: point load at ${fmt(x, 2)} ft is off the ${fmt(f.L, 2)} ft member`);
      ap.points.push({ x, P: loadVector({ [e.type]: e.P ?? 0 }), label: e.label });
      loadLines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(e.P ?? 0, 0)} lb at x = ${fmt(x, 2)} ft`,
        value: e.P ?? 0,
        unit: "lb",
      });
    } else {
      const x1 = e.x1 ?? 0;
      const x2 = e.x2 ?? f.L;
      ap.lines.push({ x1, x2, w: loadVector({ [e.type]: e.w ?? 0 }) });
      loadLines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(e.w ?? 0, 1)} plf from ${fmt(x1, 2)} to ${fmt(x2, 2)} ft`,
        value: e.w ?? 0,
        unit: "plf",
      });
    }
  }
  return { ap, loadLines };
}

/** Total vertical load and its centroid from the left end for one combination (lb, ft). */
function resultant(ap: Applied, c: Combination, extraW = 0, L = 0) {
  let P = extraW;
  let Mx = (extraW * L) / 2;
  for (const p of ap.points) {
    const v = combine(p.P, c);
    P += v;
    Mx += v * p.x;
  }
  for (const l of ap.lines) {
    const v = combine(l.w, c) * (l.x2 - l.x1);
    P += v;
    Mx += (v * (l.x1 + l.x2)) / 2;
  }
  return { P, xbar: P !== 0 ? Mx / P : L / 2 };
}

/** Linear soil pressure per unit length (plf) under a rigid footing, with loss of contact beyond the kern. */
function pressureLine(P: number, xbar: number, L: number) {
  const e = xbar - L / 2;
  if (Math.abs(e) <= L / 6) {
    const w0 = P / L;
    return {
      e,
      at: (x: number) => w0 * (1 + (12 * e * (x - L / 2)) / (L * L)),
      wmax: w0 * (1 + (6 * Math.abs(e)) / L),
      contact: L,
    };
  }
  const a = 3 * (L / 2 - Math.abs(e));
  const wmax = (2 * P) / a;
  const at = (x: number) => {
    const s = e > 0 ? L - x : x; // distance from the loaded edge
    return s <= a ? wmax * (1 - s / a) : 0;
  };
  return { e, at, wmax, contact: a };
}

export function designCombinedFooting(ctx: DesignContext, f: CombinedFootingInput): CombinedFootingResult {
  const cy = getCycle(ctx.cycleId);
  const gb = f.mode === "gradeBeam";
  const b = gb ? f.bw : f.B * 12; // section width, in
  const { ap, loadLines } = gather(f);
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const p of ap.points) for (const t of LOAD_TYPES) if (p.P[t]) present[t] = true;
  for (const l of ap.lines) for (const t of LOAD_TYPES) if (l.w[t]) present[t] = true;
  const opts = { asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E };
  const strength = relevantCombinations(strengthCombinations(opts), present);
  const asd = relevantCombinations(asdCombinations(opts), present);

  const sw = (150 * b * f.h) / 144; // plf
  const soil = gb ? 0 : (f.soilDensity * f.B * f.soilOver) / 12;
  loadLines.push({
    type: "D",
    label: gb ? "Grade beam self weight" : "Footing self weight",
    expr: `150 pcf × ${fmt(b, 1)} × ${fmt(f.h, 1)} in / 144`,
    value: sw,
    unit: "plf",
  });
  if (soil)
    loadLines.push({
      type: "D",
      label: "Soil over footing (service bearing only)",
      expr: `${fmt(f.soilDensity, 0)} pcf × ${fmt(f.B, 2)} ft × ${fmt(f.soilOver, 1)} in / 12`,
      value: soil,
      unit: "plf",
    });

  const bot = bar(f.bottom.size);
  const tp = bar(f.top.size);
  const AsB = bot.A * f.bottom.count;
  const AsT = tp.A * f.top.count;
  const tie = gb && f.stirrups ? bar(f.stirrups.size).d : 0;
  const dB = f.h - f.cover - tie - bot.d / 2;
  const dT = f.h - f.cover - tie - tp.d / 2;
  const flB = flexure(AsB, b, dB, f.fc, f.fy);
  const flT = flexure(AsT, b, dT, f.fc, f.fy);
  const calc: CalcLine[] = [];
  const checks: Check[] = [];
  const reactions: MemberReaction[] = [];
  const flags: string[] = [];
  const chk = (
    name: string,
    demand: number,
    capacity: number,
    combo: string,
    unit: string,
    category?: Check["category"],
  ) =>
    checks.push({
      name,
      category,
      demand,
      capacity,
      ratio: capacity > 0 ? demand / capacity : Infinity,
      pass: demand <= capacity,
      combo,
      CD: 1,
      unit,
    });

  calc.push(
    {
      head: "Geometry and materials",
      desc: gb ? "Grade beam" : "Footing",
      expr: gb
        ? `L = ${fmt(f.L, 2)} ft; b_w = ${fmt(b, 1)} in; h = ${fmt(f.h, 1)} in; piers at x = ${f.supports.map((s) => fmt(s, 2)).join(", ")} ft`
        : `L = ${fmt(f.L, 2)} ft × B = ${fmt(f.B, 2)} ft × h = ${fmt(f.h, 1)} in; soil over ${fmt(f.soilOver, 1)} in`,
    },
    {
      desc: "Reinforcement",
      expr: `bottom ${f.bottom.count} ${f.bottom.size} (A_s = ${fmt(AsB, 2)} in², d = ${fmt(dB, 2)} in); top ${f.top.count} ${f.top.size} (A_s = ${fmt(AsT, 2)} in², d = ${fmt(dT, 2)} in); cover ${fmt(f.cover, 2)} in`,
    },
    { desc: "Materials", expr: `f'c = ${fmt(f.fc, 0)} psi; f_y = ${fmt(f.fy, 0)} psi; normal weight (λ = 1.0)` },
  );

  let Mpos = 0;
  let Mneg = 0;
  let MposC = "";
  let MnegC = "";
  let Vmax = 0;
  let VmaxC = "";
  let VmaxX = 0;

  if (!gb) {
    // ---------- service bearing ----------
    const Wf = (sw + soil) * f.L;
    let worst = { q: 0, combo: "", e: 0, P: 0 };
    for (const c of asd) {
      const r = resultant(ap, c, Wf * (c.factors.D ?? 0), f.L);
      const pl = pressureLine(r.P, r.xbar, f.L);
      const q = pl.wmax / f.B;
      if (q > worst.q) worst = { q, combo: c.label, e: pl.e, P: r.P };
    }
    calc.push(
      {
        head: `Soil bearing — service (${cy.building} 1806.2)`,
        desc: "Allowable",
        expr: `q_a = ${fmt(f.qa, 0)} psf (${f.qaSource})`,
      },
      {
        desc: "Governing combination",
        expr: `${worst.combo}: P = ${k(worst.P)} kip incl. footing and soil; e = ${fmt(worst.e, 3)} ft (L / 6 = ${fmt(f.L / 6, 3)} ft)`,
      },
      {
        desc: "Maximum pressure",
        expr: `${Math.abs(worst.e) <= f.L / 6 ? "q_max = P / (B L) (1 + 6e / L)" : "q_max = 2P / (3B (L/2 − e))"} = ${fmt(worst.q, 0)} psf ≤ q_a`,
        pass: worst.q <= f.qa,
      },
    );
    chk("Soil bearing, service (IBC 1806.2)", worst.q, f.qa, worst.combo, "psf");

    // ---------- strength: net factored pressure, statics along the length ----------
    // stations: uniform grid plus every load position (peaks of M at the columns)
    const xs = [
      ...new Set([...Array.from({ length: N + 1 }, (_, i) => (i * f.L) / N), ...ap.points.map((p) => p.x)]),
    ].sort((a, c) => a - c);
    for (const c of strength) {
      const r = resultant(ap, c, 0, f.L);
      if (r.P <= 0) continue;
      const pl = pressureLine(r.P, r.xbar, f.L);
      if (Math.abs(pl.e) > f.L / 6)
        flags.push(`${c.label}: resultant outside the kern (e = ${fmt(pl.e, 2)} ft) — partial contact`);
      let V = 0;
      let M = 0;
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i];
        if (i > 0) {
          const dx = x - xs[i - 1];
          const wa = pl.at(xs[i - 1]);
          const wb = pl.at(x);
          let down = 0;
          for (const l of ap.lines) {
            const ov = Math.max(0, Math.min(x, l.x2) - Math.max(xs[i - 1], l.x1));
            down += combine(l.w, c) * ov;
          }
          const dV = ((wa + wb) / 2) * dx - down;
          M += V * dx + (dV * dx) / 2;
          V += dV;
        }
        for (const p of ap.points)
          if (p.x > (i ? xs[i - 1] : -1) && p.x <= x) {
            const v = combine(p.P, c);
            M -= v * (x - p.x);
            V -= v;
          }
        if (M > Mpos) [Mpos, MposC] = [M, c.label];
        if (-M > Mneg) [Mneg, MnegC] = [-M, c.label];
        // one-way shear outside c/2 + d of every column face
        const near = f.columns.some((col) => Math.abs(x - col.x) < (col.c / 2 + Math.max(dB, dT)) / 12);
        if (!near && Math.abs(V) > Vmax) [Vmax, VmaxC, VmaxX] = [Math.abs(V), c.label, x];
      }
    }

    // two-way shear and transverse flexure at each column
    const tr = f.transverse ? bar(f.transverse.size) : undefined;
    const dTr = f.h - f.cover - bot.d - (tr?.d ?? 0) / 2;
    for (const col of f.columns) {
      const Pu = Math.max(
        0,
        ...strength.map((c) =>
          ap.points.filter((p) => Math.abs(p.x - col.x) < 0.01).reduce((s, p) => s + combine(p.P, c), 0),
        ),
      );
      const Pc = strength.reduce(
        (a, c) => {
          const v = ap.points.filter((p) => Math.abs(p.x - col.x) < 0.01).reduce((s, p) => s + combine(p.P, c), 0);
          return v > a.v ? { v, c } : a;
        },
        { v: -Infinity, c: strength[0] },
      );
      const r = resultant(ap, Pc.c, 0, f.L);
      const pl = pressureLine(r.P, r.xbar, f.L);
      const d = (dB + dT) / 2;
      const side = col.c + d; // in
      const toEnd = Math.min(col.x, f.L - col.x) * 12 - col.c / 2; // face to footing end, in
      const edge = toEnd < d / 2;
      const bo = edge ? 2 * (toEnd + col.c + d / 2) + side : 4 * side;
      const Acrit = edge ? (toEnd + col.c + d / 2) * side : side * side; // in²
      const Vu = Pu - (pl.at(col.x) / (f.B * 144)) * Acrit;
      const vc = twoWayShearStress(f.fc, d, bo, 1, edge ? 30 : 40);
      const phiVc = 0.75 * vc.vc * bo * d;
      calc.push({
        head: `Column at x = ${fmt(col.x, 2)} ft (${fmt(col.c, 1)} in square)`,
        desc: "Two-way shear (22.6)",
        expr: `${edge ? "edge column, 3-sided" : "interior, 4-sided"}: b_o = ${fmt(bo, 1)} in; d = ${fmt(d, 2)} in; V_u = P_u − q_u A_crit = ${k(Pu)} − ${k(Pu - Vu)} = ${k(Vu)} kip; φv_c = 0.75 × ${fmt(vc.vc, 1)} psi; φV_c = ${k(phiVc)} kip`,
        pass: Vu <= phiVc,
      });
      chk(`Two-way shear at column x = ${fmt(col.x, 2)} ft (ACI 22.6)`, Vu, phiVc, Pc.c.label, "lb");
      if (tr && f.transverse) {
        const l = (f.B * 12 - col.c) / 2; // cantilever from the face, in
        const band = Math.min(col.c + d, f.L * 12);
        const Mu = ((Pu / (f.B * 12)) * l * l) / 2; // lb-in over the band
        const AsBand = (tr.A * band) / f.transverse.spacing;
        const fl = flexure(AsBand, band, dTr, f.fc, f.fy);
        calc.push({
          desc: "Transverse flexure (band c + d)",
          expr: `M_u = (P_u / B) l² / 2 = ${fmt(Mu / 12000, 2)} kip-ft, l = ${fmt(l, 1)} in; ${f.transverse.size} @ ${fmt(f.transverse.spacing, 0)} in → A_s = ${fmt(AsBand, 2)} in² in ${fmt(band, 1)} in; φM_n = ${fmt(fl.phiMn / 12000, 2)} kip-ft`,
          pass: Mu <= fl.phiMn,
        });
        chk(`Transverse flexure at column x = ${fmt(col.x, 2)} ft`, Mu / 12, fl.phiMn / 12, Pc.c.label, "lb-ft");
      }
    }
    if (!f.transverse) flags.push("Transverse bars not entered — transverse flexure under the columns not checked");
    // ACI 318-19 7.6.1.1 / 24.4.3.2: 0.0018 A_g in each direction, total of both layers
    const AsMin = 0.0018 * b * f.h;
    const AsTr = tr && f.transverse ? (tr.A * 12) / f.transverse.spacing : 0; // per ft
    const AsTrMin = 0.0018 * 12 * f.h;
    calc.push({
      head: "Minimum reinforcement (7.6.1.1, 24.4.3.2)",
      desc: "0.0018 A_g each direction (total)",
      expr: `longitudinal: A_s,min = 0.0018 b h = ${fmt(AsMin, 2)} in² ≤ bottom + top = ${fmt(AsB + AsT, 2)} in²${f.transverse ? `; transverse: 0.0018 × 12 × h = ${fmt(AsTrMin, 3)} in²/ft ≤ ${fmt(AsTr, 3)} in²/ft` : ""}`,
      pass: AsB + AsT >= AsMin && (!f.transverse || AsTr >= AsTrMin),
    });
    chk("Minimum steel, longitudinal (ACI 7.6.1.1)", AsMin, AsB + AsT, "—", "in²", "detailing");
    if (f.transverse) chk("Minimum steel, transverse (ACI 7.6.1.1)", AsTrMin, AsTr, "—", "in²/ft", "detailing");
  } else {
    // ---------- grade beam on piers ----------
    const sup = [...f.supports].sort((a, c) => a - c);
    if (sup.length < 2) throw new Error("Grade beam: enter at least two pier positions");
    const geometry = {
      leftCantilever: sup[0],
      spans: sup.slice(1).map((s, i) => s - sup[i]),
      rightCantilever: f.L - sup[sup.length - 1],
    };
    const loads: BeamLoad[] = [{ type: "D", kind: "udl", x1: 0, x2: f.L, w1: sw, label: "Self weight" }];
    for (const p of ap.points)
      for (const t of LOAD_TYPES) if (p.P[t]) loads.push({ type: t, kind: "point", x: p.x, P: p.P[t] });
    for (const l of ap.lines)
      for (const t of LOAD_TYPES) if (l.w[t]) loads.push({ type: t, kind: "udl", x1: l.x1, x2: l.x2, w1: l.w[t] });
    const Ec = 57000 * Math.sqrt(f.fc);
    const Ig = (b * f.h ** 3) / 12;
    const an = analyseBeam(geometry, (Ec * Ig) / 144, loads);
    for (const c of strength) {
      const env = (field: "M" | "VL" | "VR", sign: 1 | -1) => {
        const out = an.x.map(() => 0);
        for (const t of LOAD_TYPES) {
          const fct = c.factors[t] ?? 0;
          if (!fct) continue;
          const e = patternEnvelope(an, t, field);
          const src = fct > 0 === sign > 0 ? e.max : e.min;
          src.forEach((v, i) => (out[i] += fct * v));
        }
        return out;
      };
      const mx = Math.max(...env("M", 1));
      const mn = Math.min(...env("M", -1));
      if (mx > Mpos) [Mpos, MposC] = [mx, c.label];
      if (-mn > Mneg) [Mneg, MnegC] = [-mn, c.label];
      for (const field of ["VL", "VR"] as const)
        for (const sign of [1, -1] as const)
          env(field, sign).forEach((v, i) => {
            // shear at d from the pier face (pier face taken at the support line — conservative)
            const nearSup = sup.some((s) => Math.abs(an.x[i] - s) < dB / 12);
            if (!nearSup && Math.abs(v) > Vmax) [Vmax, VmaxC, VmaxX] = [Math.abs(v), c.label, an.x[i]];
          });
    }
    sup.forEach((s, i) => {
      const byType = zeroLoads();
      for (const t of LOAD_TYPES) byType[t] = reactionEnvelope(an, t).max[i];
      const down = asd.map((c) => ({ v: combine(byType, c), c: c.label }));
      const mx = down.reduce((a, x) => (x.v > a.v ? x : a));
      const mn = down.reduce((a, x) => (x.v < a.v ? x : a));
      reactions.push({
        support: i,
        name: `Pier ${String.fromCharCode(65 + i)}`,
        x: s,
        byType,
        maxDown: mx.v,
        maxDownCombo: mx.c,
        minNet: mn.v,
        minNetCombo: mn.c,
      });
    });
    const AsMin = (b: number, d: number) => (Math.max(3 * Math.sqrt(f.fc), 200) * b * d) / f.fy;
    const aB = AsMin(b, dB);
    const aT = AsMin(b, dT);
    calc.push({
      head: "Minimum reinforcement (9.6.1.2)",
      desc: "A_s,min = max(3√f'c, 200) b d / f_y",
      expr: `bottom ${fmt(aB, 2)} in² ≤ ${fmt(AsB, 2)} in²; top ${fmt(aT, 2)} in² ≤ ${fmt(AsT, 2)} in²`,
      pass: AsB >= aB && (Mneg <= 0 || AsT >= aT),
    });
    chk("Minimum steel, bottom (ACI 9.6.1.2)", aB, AsB, "—", "in²", "detailing");
    if (Mneg > 0) chk("Minimum steel, top (ACI 9.6.1.2)", aT, AsT, "—", "in²", "detailing");
    calc.push({
      head: "Pier reactions",
      desc: "Service (ASD), to the piers",
      expr: reactions.map((r) => `${r.name}: ${k(r.maxDown)} kip (${r.maxDownCombo})`).join("; "),
    });
    flags.push(
      "Soil support under the grade beam ignored; void form or compressible fill below where expansive soils — per geotechnical report",
    );
  }

  // ---------- flexure and one-way shear (both modes) ----------
  calc.push(
    {
      head: "Flexure — ACI 318-19 22.2",
      desc: "Positive moment (tension bottom)",
      expr: `M_u = ${fmt(Mpos / 1000, 2)} kip-ft (${MposC || "—"}); a = ${fmt(flB.a, 3)} in; φ = ${fmt(flB.phi, 2)}; φM_n = φ A_s f_y (d − a/2) = ${fmt(flB.phiMn / 12000, 2)} kip-ft`,
      pass: Mpos * 12 <= flB.phiMn,
    },
    {
      desc: "Negative moment (tension top)",
      expr: `M_u = ${fmt(Mneg / 1000, 2)} kip-ft (${MnegC || "—"}); a = ${fmt(flT.a, 3)} in; φ = ${fmt(flT.phi, 2)}; φM_n = ${fmt(flT.phiMn / 12000, 2)} kip-ft`,
      pass: Mneg * 12 <= flT.phiMn,
    },
  );
  chk("Flexure, bottom bars (ACI 22.2)", Mpos, flB.phiMn / 12, MposC || "—", "lb-ft");
  chk("Flexure, top bars (ACI 22.2)", Mneg, flT.phiMn / 12, MnegC || "—", "lb-ft");

  const d = Math.min(dB, dT);
  const ow = oneWayShear(b, d, Math.min(AsB, AsT), f.fc);
  let phiVn = ow.phiVc;
  let shearExpr = `V_c = 8 λ_s ρ_w^(1/3) √f'c b d = ${k(ow.Vc)} kip (Table 22.5.5.1(c)); φV_n = ${k(phiVn)} kip`;
  if (gb && f.stirrups) {
    const st = bar(f.stirrups.size);
    const Av = st.A * f.stirrups.legs;
    const Vc = 2 * Math.sqrt(f.fc) * b * d;
    const Vs = Math.min((Av * f.fy * d) / f.stirrups.spacing, 8 * Math.sqrt(f.fc) * b * d);
    phiVn = 0.75 * (Vc + Vs);
    const AvMin = (Math.max(0.75 * Math.sqrt(f.fc), 50) * b * f.stirrups.spacing) / f.fy;
    shearExpr = `V_c = 2 λ √f'c b d = ${k(Vc)} kip (Table 22.5.5.1(a), A_v ≥ A_v,min); V_s = A_v f_y d / s = ${k(Vs)} kip (22.5.8.5.3); φV_n = 0.75 (V_c + V_s) = ${k(phiVn)} kip`;
    calc.push({
      head: "Stirrups — ACI 9.6.3, 9.7.6.2",
      desc: `${f.stirrups.legs}-leg ${f.stirrups.size} @ ${fmt(f.stirrups.spacing, 1)} in`,
      expr: `A_v = ${fmt(Av, 2)} in² ≥ A_v,min = max(0.75√f'c, 50) b_w s / f_yt = ${fmt(AvMin, 3)} in²; s ≤ d / 2 = ${fmt(d / 2, 1)} in`,
      pass: Av >= AvMin && f.stirrups.spacing <= d / 2,
    });
    chk("Minimum stirrups (ACI 9.6.3.4)", AvMin, Av, "—", "in²", "detailing");
    chk("Stirrup spacing ≤ d / 2 (ACI 9.7.6.2.2)", f.stirrups.spacing, d / 2, "—", "in", "detailing");
  } else if (gb && Vmax > 0.75 * Math.sqrt(f.fc) * b * d)
    flags.push("V_u > φλ√f'c b_w d: minimum shear reinforcement required (ACI 9.6.3.1) — enter stirrups");
  calc.push({
    head: "One-way shear — ACI 318-19 22.5",
    desc: `At d from the ${gb ? "piers" : "column faces"}`,
    expr: `V_u = ${k(Vmax)} kip at x = ${fmt(VmaxX, 2)} ft (${VmaxC || "—"}); ${shearExpr}`,
    pass: Vmax <= phiVn,
  });
  chk("One-way shear (ACI 22.5)", Vmax, phiVn, VmaxC || "—", "lb");

  const governing = governingCheck(checks);
  const callout = gb
    ? `GB ${fmt(b, 0)} × ${fmt(f.h, 0)} in: ${f.bottom.count} ${f.bottom.size} bot., ${f.top.count} ${f.top.size} top${f.stirrups ? `, ${f.stirrups.size} stirrups @ ${fmt(f.stirrups.spacing, 0)} in` : ""}`
    : `${fmt(f.L, 2)} × ${fmt(f.B, 2)} ft × ${fmt(f.h, 0)} in: ${f.bottom.count} ${f.bottom.size} bot., ${f.top.count} ${f.top.size} top long.${f.transverse ? `, ${f.transverse.size} @ ${fmt(f.transverse.spacing, 0)} in trans.` : ""}`;
  return {
    id: f.id,
    mark: f.mark,
    kind: "combinedFooting",
    title: gb ? "Grade beam" : "Combined footing",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions,
    loadLines,
    assumptions: gb
      ? [
          fromDefault(
            "Analysis",
            "Continuous beam on the piers (knife-edge supports); live load patterned; E_c = 57000√f'c, I_g",
            "ACI 318-19 6.6.3",
          ),
        ]
      : [
          fromDefault(
            "Analysis",
            "Rigid footing, linear soil pressure; net factored pressure for strength (self weight and soil cancel)",
            "ACI 318-19 13.2.6.1",
          ),
          fromDefault("Transverse band", "Transverse moment under each column resisted by bars within c + d", "Method"),
        ],
    flags,
    input: f,
    sheetTitle: `${gb ? "Grade beam" : "Combined footing"} design (${cy.aci318})`,
    material: `${cy.aci318} Ch. ${gb ? "9, 22" : "13, 22"}; ${cy.building} 1806, 1808`,
    combos: `${cy.asce7} §2.3 strength${gb ? "" : " and §2.4 ASD (bearing)"} combinations`,
    calc,
    summary: [
      [gb ? "Grade beam" : "Combined footing", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: [
      "Bars developed (ℓ_d, ACI 25.4) past the critical sections; hooked at the ends where ℓ_d is not available.",
      gb
        ? "Pier design (axial, skin friction / end bearing) per geotechnical report."
        : "Bottom of footing on undisturbed soil or compacted fill per the geotechnical report.",
    ],
  };
}
