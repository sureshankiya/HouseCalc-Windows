/**
 * SBR-# steel axial members — braces, struts, collectors, hangers and tension rods
 * (AISC 360, LRFD or ASD). Axial forces are entered by load type (+ tension, − compression).
 *  - Tension (Ch. D): yielding on the gross section F_y A_g (D2-1), rupture on the effective
 *    net section F_u A_e, A_e = U A_n (D2-2, D3); U and the hole deduction come from the end
 *    connection (Table D3.1) — entered
 *  - Compression (Ch. E): flexural buckling E3 with slender elements per E7 (W, C, HSS, pipe)
 *  - Threaded rods (tension only): R_n = 0.75 F_u A_b (Table J3.2), no compression
 *  - Slenderness: L/r ≤ 300 tension, L_c/r ≤ 200 compression (D1 / E2 user notes)
 */

import { getCycle } from "../core/codes";
import { combine } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, zeroLoads, type LoadType } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { E_STEEL, steelGrade, steelShape } from "../data/steel";
import { available, compression, type SteelMethod } from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import type { DesignContext, LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { steelCombos } from "./steel";
import type { MemberResultBase } from "./types";

export interface SteelBraceInput {
  id: string;
  mark: string;
  description: string;
  method: SteelMethod;
  /** a steel shape name, or "ROD" for a threaded rod */
  shape: string;
  grade: string;
  /** threaded rod: diameter, in, and F_u, ksi */
  rod?: { d: number; Fu: number };
  /** member length, ft; effective-length factors about x and y */
  L: number;
  Kx: number;
  Ky: number;
  forces: Array<{ type: LoadType; P: number; label: string }>;
  /** tension: shear-lag factor U (Table D3.1) and hole / slot area deducted, in² */
  U: number;
  holes: number;
}

export interface SteelBraceResult extends MemberResultBase, CalcSheetData {
  kind: "steelBrace";
  input: SteelBraceInput;
}

export function designSteelBrace(ctx: DesignContext, b: SteelBraceInput): SteelBraceResult {
  const cy = getCycle(ctx.cycleId);
  const m = b.method;
  const P = zeroLoads();
  const loadLines: LoadLine[] = [];
  for (const f of b.forces) {
    P[f.type] += f.P;
    loadLines.push({
      type: f.type,
      label: f.label,
      expr: `${fmt(f.P, 0)} lb (${f.P >= 0 ? "tension" : "compression"})`,
      value: f.P,
      unit: "lb",
    });
  }
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (P[t]) present[t] = true;
  const combos = steelCombos(ctx, m, present);
  const vals = combos.map((c) => ({ c: c.label, v: combine(P, c) / 1000 }));
  const Tu = vals.reduce((a, x) => (x.v > a.v ? x : a), { c: "—", v: 0 });
  const Cu = vals.reduce((a, x) => (-x.v > a.v ? { c: x.c, v: -x.v } : a), { c: "—", v: 0 });
  const req = m === "LRFD" ? "P_u" : "P_a";
  const ph = (phi: number, omega: number) => (m === "LRFD" ? `φ = ${phi}` : `Ω = ${omega}`);
  const calc: CalcLine[] = [];
  const checks: Check[] = [];
  const flags: string[] = [];
  const check = (
    name: string,
    demand: number,
    capacity: number,
    combo: string,
    unit = "kip",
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
  const L = b.L * 12;
  calc.push({
    head: "Required axial strength",
    desc: m === "LRFD" ? "LRFD, ASCE 7 §2.3" : "ASD, ASCE 7 §2.4",
    expr: `tension ${req} = ${fmt(Tu.v, 2)} kip (${Tu.c}); compression ${req} = ${fmt(Cu.v, 2)} kip (${Cu.c}); L = ${fmt(b.L, 2)} ft`,
  });

  let callout: string;
  if (b.shape === "ROD") {
    if (!b.rod) throw new Error(`${b.mark}: enter the rod diameter and F_u`);
    const Ab = (Math.PI * b.rod.d ** 2) / 4;
    const Rn = 0.75 * b.rod.Fu * Ab;
    const cap = available(Rn, { phi: 0.75, omega: 2 }, m);
    calc.push({
      head: "Threaded rod — Table J3.2",
      desc: "Tensile rupture through threads",
      expr: `R_n = 0.75 F_u A_b = 0.75 × ${fmt(b.rod.Fu, 0)} × ${fmt(Ab, 4)} = ${fmt(Rn, 2)} kip; ${m === "LRFD" ? "φR_n" : "R_n / Ω"} = ${fmt(cap, 2)} kip (${ph(0.75, 2)}) ≥ ${fmt(Tu.v, 2)} kip`,
      pass: Tu.v <= cap,
    });
    check("Rod tension (Table J3.2)", Tu.v, cap, Tu.c);
    calc.push({
      desc: "Compression",
      expr: `rod is tension-only: compression ${fmt(Cu.v, 2)} kip = 0`,
      pass: Cu.v <= 1e-6,
    });
    check("Rod compression (tension-only member)", Cu.v, 0.001, Cu.c);
    callout = `${fmt(b.rod.d, 3)} in dia. threaded rod (F_u = ${fmt(b.rod.Fu, 0)} ksi)`;
  } else {
    const s = steelShape(b.shape);
    const g = steelGrade(b.grade);
    calc.push({
      head: "Section",
      desc: `${s.name} ${g.label}`,
      expr: `A_g = ${fmt(s.A, 3)} in²; r_x = ${fmt(s.rx, 3)} in; r_y = ${fmt(s.ry, 3)} in; F_y = ${g.Fy} ksi; F_u = ${g.Fu} ksi`,
    });
    // tension
    const Ty = available(g.Fy * s.A, { phi: 0.9, omega: 1.67 }, m);
    const An = s.A - b.holes;
    const Ae = b.U * An;
    const Tr = available(g.Fu * Ae, { phi: 0.75, omega: 2 }, m);
    if (Tu.v > 0) {
      calc.push(
        {
          head: "Tension — Ch. D",
          desc: "Yielding (D2-1)",
          expr: `F_y A_g = ${g.Fy} × ${fmt(s.A, 3)} = ${fmt(g.Fy * s.A, 2)} kip; available ${fmt(Ty, 2)} kip (${ph(0.9, 1.67)}) ≥ ${fmt(Tu.v, 2)} kip`,
          pass: Tu.v <= Ty,
        },
        {
          desc: "Rupture (D2-2)",
          expr: `A_n = A_g − holes = ${fmt(An, 3)} in²; A_e = U A_n = ${fmt(b.U, 2)} × ${fmt(An, 3)} = ${fmt(Ae, 3)} in²; F_u A_e = ${fmt(g.Fu * Ae, 2)} kip; available ${fmt(Tr, 2)} kip (${ph(0.75, 2)})`,
          pass: Tu.v <= Tr,
        },
      );
      check("Tensile yielding (D2-1)", Tu.v, Ty, Tu.c);
      check("Tensile rupture (D2-2)", Tu.v, Tr, Tu.c);
      const SR = L / Math.min(s.rx, s.ry);
      calc.push({ desc: "Slenderness (D1 user note)", expr: `L / r_min = ${fmt(SR, 1)} ≤ 300`, pass: SR <= 300 });
      check("Tension slenderness L/r ≤ 300 (D1 user note)", SR, 300, "—", "", "detailing");
      if (b.U === 1 && b.holes === 0)
        flags.push("Tension rupture with U = 1.0 and no holes — VERIFY against the end connection (Table D3.1)");
    }
    // compression
    if (Cu.v > 0) {
      const cr = compression(s, g.Fy, E_STEEL, b.Kx * L, b.Ky * L);
      const Pc = available(cr.Pn, { phi: 0.9, omega: 1.67 }, m);
      calc.push(
        {
          head: "Compression — Ch. E",
          desc: "Effective lengths",
          expr: `L_cx = K_x L = ${fmt(b.Kx, 2)} × ${fmt(L, 1)} = ${fmt(b.Kx * L, 1)} in; L_cy = ${fmt(b.Ky * L, 1)} in; L_c/r = max(${fmt(cr.SRx, 1)}, ${fmt(cr.SRy, 1)})`,
        },
        ...cr.steps.map((st) => ({ desc: st.label, expr: `${st.expr} = ${fmt(st.value, 3)} ${st.unit}` })),
        {
          desc: "Available compressive strength",
          expr: `${m === "LRFD" ? "φP_n" : "P_n / Ω"} = ${fmt(Pc, 2)} kip (${ph(0.9, 1.67)}) ≥ ${fmt(Cu.v, 2)} kip`,
          pass: Cu.v <= Pc,
        },
      );
      check("Compression (Ch. E)", Cu.v, Pc, Cu.c);
      const SR = Math.max(cr.SRx, cr.SRy);
      check("Compression slenderness L_c/r ≤ 200 (E2 user note)", SR, 200, "—", "", "detailing");
      if (s.family === "W" || s.family === "C")
        flags.push("Torsional / flexural-torsional buckling (E4) not checked — W shapes with L_cz ≤ L_cy only");
    }
    callout = `${s.name} ${g.label}`;
  }
  if (!checks.length) throw new Error(`${b.mark}: enter the axial forces`);
  const governing = governingCheck(checks);
  return {
    id: b.id,
    mark: b.mark,
    kind: "steelBrace",
    title: "Steel brace / strut",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [],
    loadLines,
    assumptions: [
      fromDefault(
        "Member",
        "Pin-ended axial member; self-weight bending neglected; connections designed separately (SCN)",
        "Method",
      ),
    ],
    flags,
    input: b,
    sheetTitle: `Steel axial member design (${cy.aisc360}, ${m})`,
    material: `${cy.aisc360} Ch. D, E, J3`,
    combos: m === "LRFD" ? `${cy.asce7} §2.3 strength combinations` : `${cy.asce7} §2.4 ASD combinations`,
    calc,
    summary: [
      ["Member", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: ["End connections, gussets and anchorage designed for the member force (SCN / BP)."],
  };
}
