/**
 * BB-# steel beam bearing plate on a concrete or CMU wall (AISC 360, LRFD or ASD).
 * Beam axis perpendicular to the wall; N = plate length along the beam (across the wall),
 * B = plate width along the wall. Plate centred on the wall thickness, uniform bearing.
 *
 *  - Concrete bearing, AISC 360 J8: P_p = 0.85 f'c A1 √(A2/A1) ≤ 1.7 f'c A1 (J8-2), φ_c = 0.65 / Ω_c = 2.31;
 *    A2 geometrically similar and concentric with A1, limited by the wall thickness (and wall end if entered)
 *  - CMU bearing, TMS 402 §4.3.4: A_br = A1 √(A2/A1) ≤ 2 A1; ASD f_br ≤ 0.33 f'm (Ch. 8),
 *    strength φ 0.60 × 0.8 f'm A_br (Ch. 9)
 *  - Plate thickness, AISC Manual Part 14 (beam bearing plates): n = B/2 − k_des,
 *    t_min = √(2.22 R_u n² / (A1 F_y)) (LRFD) or √(3.33 R_a n² / (A1 F_y)) (ASD)
 *  - Beam web at the bearing, AISC 360 J10.2 / J10.3 with l_b = N (reaction within d of the beam end)
 *  - Beam flange to plate fillet welds, AISC 360 J2.4: two welds of length N, R_n = 0.60 F_EXX 0.707 w L
 *    (directional increase not taken); minimum size Table J2.4
 *  - Concrete anchors (cast-in, through the plate), ACI 318 Ch. 17 with strength-level combinations
 *    (ASCE 7 §2.3) for uplift and the horizontal force along the beam
 */

import { asdCombinations, combine, relevantCombinations, strengthCombinations } from "../core/combos";
import { getCycle } from "../core/codes";
import { fmt, fmtInFraction as fr } from "../core/fmt";
import { LOAD_TYPES, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { E_STEEL, steelGrade, steelShape } from "../data/steel";
import { designAnchorGroup, type AnchorGroupResult } from "../design/anchorGroup";
import { ANCHOR_STEELS } from "../design/anchors";
import { PHI, available, factorText, webLocalAtEnd, type SteelMethod } from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import { asce7Of, type DesignContext, type LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import type { MemberResultBase } from "./types";

export interface BeamBearingInput {
  id: string;
  mark: string;
  description: string;
  method: SteelMethod;
  /** beam shape and grade (from the SB-# source when linked) */
  beam: string;
  beamGrade: string;
  sourceMark?: string;
  /** unfactored reaction on the plate by type, lb (+ down; − uplift) */
  R: LoadVector;
  /** unfactored horizontal force along the beam, lb */
  H: LoadVector;
  plate: { N: number; B: number; tp: number; grade: string };
  wall: {
    material: "concrete" | "cmu";
    /** wall thickness, in */
    t: number;
    /** f'm for CMU, psi */
    fm: number;
    /** clear distance from the plate edge to the wall end, in (absent: continuous wall) */
    endDist?: number;
  };
  weld: { w: number; FEXX: number };
  anchors?: {
    d: number;
    steel: number;
    /** across the wall (along N) × along the wall (along B) */
    nx: number;
    ny: number;
    sx: number;
    sy: number;
    hef: number;
    type: "headed" | "hooked";
    Abrg: number;
    eh: number;
    /** concrete depth below the top of wall in the anchor direction, in */
    ha: number;
    cracked: boolean;
    condition: "A" | "B";
  };
  /** concrete f'c from the project criteria, psi */
  fc: number;
  seismic: boolean;
}

export interface BeamBearingResult extends MemberResultBase, CalcSheetData {
  kind: "beamBearing";
  input: BeamBearingInput;
  anchorResult?: AnchorGroupResult;
}

/** AISC 360-16 Table J2.4 minimum fillet weld size by the thinner part joined, in. */
export const minFillet = (t: number) => (t <= 0.25 ? 0.125 : t <= 0.5 ? 0.1875 : t <= 0.75 ? 0.25 : 0.3125);
/** AISC 360-16 Table J3.4 minimum edge distance (bolt centre to edge), in. */
const MIN_EDGE: Record<string, number> = { "0.5": 0.75, "0.625": 0.875, "0.75": 1, "0.875": 1.125, "1": 1.25 };
const minEdge = (d: number) => MIN_EDGE[String(d)] ?? 1.25 * d;

const k3 = (v: number) => fmt(v, 2);

export function designBeamBearing(ctx: DesignContext, i: BeamBearingInput): BeamBearingResult {
  const cy = getCycle(ctx.cycleId);
  const shape = steelShape(i.beam);
  if (shape.family !== "W" && shape.family !== "C") throw new Error("Bearing plates are designed for W and C beams");
  const bg = steelGrade(i.beamGrade);
  const pg = steelGrade(i.plate.grade);
  const { N, B, tp } = i.plate;
  const { t: tw, material } = i.wall;
  if (N > tw + 1e-9) throw new Error(`Plate N = ${N} in. is longer than the wall thickness ${tw} in.`);
  const cmu = material === "cmu";
  const m = i.method;

  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(i.R[t]) + Math.abs(i.H[t]) > 1e-9) present[t] = true;
  const opts = { asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E };
  const designCombos = relevantCombinations(m === "LRFD" ? strengthCombinations(opts) : asdCombinations(opts), present);
  const strength = relevantCombinations(strengthCombinations(opts), present);
  const asd = relevantCombinations(asdCombinations(opts), present);

  const at = (v: LoadVector, list: typeof designCombos) => list.map((c) => ({ c, v: combine(v, c) / 1000 }));
  const down = at(i.R, designCombos).reduce((a, b) => (b.v > a.v ? b : a));
  const Ru = Math.max(0, down.v); // kip, design level
  const weldRows = designCombos.map((c) => {
    const T = Math.max(0, -combine(i.R, c)) / 1000;
    const Hh = Math.abs(combine(i.H, c)) / 1000;
    return { c, T, Hh, f: Math.hypot(T, Hh) };
  });
  const wGov = weldRows.reduce((a, b) => (b.f > a.f ? b : a));
  const lvl = m === "LRFD" ? "R_u" : "R_a";

  // bearing area
  const A1 = N * B;
  const sN = tw / N;
  const sB = i.wall.endDist !== undefined ? (B + 2 * i.wall.endDist) / B : Infinity;
  const s = Math.max(1, Math.min(sN, sB));
  const A2 = A1 * s * s;
  const rootA = Math.min(s, 2);
  let bearCap: number;
  let bearLines: CalcLine[];
  const fc = i.fc / 1000;
  if (!cmu) {
    const Pp = 0.85 * fc * A1 * rootA;
    const f = { phi: 0.65, omega: 2.31 };
    bearCap = available(Pp, f, m);
    bearLines = [
      {
        desc: "Nominal bearing (J8-2)",
        expr: `P_p = 0.85 f'c A1 √(A2/A1) = 0.85 × ${k3(fc)} × ${fmt(A1, 1)} × ${fmt(rootA, 3)} = ${k3(Pp)} kip (√(A2/A1) ≤ 2)`,
      },
      {
        desc: "Available bearing",
        expr: `${m === "LRFD" ? "φ_c P_p" : "P_p / Ω_c"} = ${k3(bearCap)} kip (${factorText(f, m)}) ≥ ${lvl} = ${k3(Ru)} kip`,
        pass: Ru <= bearCap + 1e-9,
      },
    ];
  } else {
    const fm = i.wall.fm / 1000;
    const Abr = A1 * rootA;
    bearCap = m === "LRFD" ? 0.6 * 0.8 * fm * Abr : 0.33 * fm * Abr;
    bearLines = [
      {
        desc: "Bearing area (TMS 402 §4.3.4)",
        expr: `A_br = A1 √(A2/A1) = ${fmt(A1, 1)} × ${fmt(rootA, 3)} = ${fmt(Abr, 1)} in² (≤ 2 A1)`,
      },
      {
        desc: m === "LRFD" ? "Bearing strength (Ch. 9)" : "Allowable bearing (Ch. 8)",
        expr:
          m === "LRFD"
            ? `φ B_n = 0.60 × 0.8 f'm A_br = 0.60 × 0.8 × ${k3(fm)} × ${fmt(Abr, 1)} = ${k3(bearCap)} kip ≥ R_u = ${k3(Ru)} kip`
            : `0.33 f'm A_br = 0.33 × ${k3(fm)} × ${fmt(Abr, 1)} = ${k3(bearCap)} kip ≥ R_a = ${k3(Ru)} kip`,
        pass: Ru <= bearCap + 1e-9,
      },
    ];
  }

  // plate thickness (Manual Part 14)
  const n = Math.max(0, B / 2 - shape.kdes);
  const coef = m === "LRFD" ? 2.22 : 3.33;
  const tReq = Math.sqrt((coef * Ru * n * n) / (A1 * pg.Fy));

  // web local yielding / crippling with l_b = N
  const web = webLocalAtEnd(shape, bg.Fy, E_STEEL, N);
  const wy = available(web.yielding, PHI.webYield, m);
  const wc = available(web.crippling, PHI.webCrippling, m);

  // welds
  const Lw = 2 * N;
  const weldF = { phi: 0.75, omega: 2.0 };
  const Rnw = 0.6 * i.weld.FEXX * 0.707 * i.weld.w * Lw;
  const weldCap = available(Rnw, weldF, m);
  const wMin = minFillet(Math.min(tp, shape.tf));

  // anchors (concrete walls)
  let anchorResult: AnchorGroupResult | undefined;
  let aGov: { c: (typeof strength)[number]; Nua: number; Vua: number } | undefined;
  const a = i.anchors;
  const anchorSteel = a ? (ANCHOR_STEELS[a.steel] ?? ANCHOR_STEELS[0]) : undefined;
  if (a && !cmu) {
    const yEdge = i.wall.endDist !== undefined ? i.wall.endDist + B / 2 : 1000;
    const runs = strength.map((c) => {
      const Nua = Math.max(0, -combine(i.R, c));
      const Vua = Math.abs(combine(i.H, c));
      const r = designAnchorGroup(
        {
          d: a.d,
          steel: anchorSteel!,
          type: a.type,
          Abrg: a.Abrg,
          eh: a.eh,
          hef: a.hef,
          nx: a.nx,
          ny: a.ny,
          sx: a.sx,
          sy: a.sy,
          edges: [tw / 2, tw / 2, 1000, yEdge],
          ha: a.ha,
          fc: i.fc,
          cracked: a.cracked,
          condition: a.condition,
          seismic: i.seismic && !!present.E,
          groutPad: false,
        },
        { Nua, nTension: a.nx * a.ny, Vua },
      );
      return { c, Nua, Vua, r };
    });
    const g = runs.reduce((x, y) => (y.r.ratio > x.r.ratio ? y : x));
    anchorResult = g.r;
    aGov = { c: g.c, Nua: g.Nua, Vua: g.Vua };
  }

  const checks: Check[] = [
    {
      name: cmu ? "Masonry bearing (TMS 402 §4.3.4)" : "Concrete bearing (AISC 360 J8)",
      demand: Ru,
      capacity: bearCap,
      ratio: Ru / bearCap,
      pass: Ru <= bearCap + 1e-9,
      combo: down.c.label,
      CD: 1,
      unit: "kip",
    },
    {
      name: "Plate thickness (AISC Manual Part 14)",
      demand: tReq,
      capacity: tp,
      ratio: tReq / tp,
      pass: tReq <= tp + 1e-9,
      combo: down.c.label,
      CD: 1,
      unit: "in",
    },
    {
      name: "Web local yielding, l_b = N (J10.2)",
      demand: Ru,
      capacity: wy,
      ratio: Ru / wy,
      pass: Ru <= wy + 1e-9,
      combo: down.c.label,
      CD: 1,
      unit: "kip",
    },
    {
      name: "Web local crippling, l_b = N (J10.3)",
      demand: Ru,
      capacity: wc,
      ratio: Ru / wc,
      pass: Ru <= wc + 1e-9,
      combo: down.c.label,
      CD: 1,
      unit: "kip",
    },
    {
      name: "Plate width ≥ beam flange b_f",
      category: "detailing",
      demand: shape.bf,
      capacity: B,
      ratio: shape.bf / B,
      pass: B >= shape.bf - 1e-9,
      combo: "—",
      CD: 1,
      unit: "in",
    },
    {
      name: "Flange-to-plate fillet welds (J2.4)",
      demand: wGov.f,
      capacity: weldCap,
      ratio: wGov.f / weldCap,
      pass: wGov.f <= weldCap + 1e-9,
      combo: wGov.c.label,
      CD: 1,
      unit: "kip",
    },
    {
      name: "Minimum fillet weld size (Table J2.4)",
      category: "detailing",
      demand: wMin,
      capacity: i.weld.w,
      ratio: wMin / i.weld.w,
      pass: i.weld.w >= wMin - 1e-9,
      combo: "—",
      CD: 1,
      unit: "in",
    },
  ];
  if (a) {
    const eN = (N - (a.nx - 1) * a.sx) / 2;
    const eB = (B - (a.ny - 1) * a.sy) / 2;
    const e = Math.min(eN, eB);
    checks.push({
      name: "Anchor edge distance on the plate (Table J3.4)",
      category: "detailing",
      demand: minEdge(a.d),
      capacity: e,
      ratio: e > 0 ? minEdge(a.d) / e : Infinity,
      pass: e >= minEdge(a.d) - 1e-9,
      combo: "—",
      CD: 1,
      unit: "in",
    });
  }
  if (anchorResult && aGov)
    checks.push({
      name: `Anchorage to concrete (ACI 318 Ch. 17${anchorResult.governing ? `, ${anchorResult.governing.label.toLowerCase()} (${anchorResult.governing.ref})` : ""})`,
      demand: anchorResult.ratio,
      capacity: 1,
      ratio: anchorResult.ratio,
      pass: anchorResult.ratio <= 1,
      combo: aGov.c.label,
      CD: 1,
      unit: "",
    });

  const from = i.sourceMark ? ` — from ${i.sourceMark}` : "";
  const loadLines: LoadLine[] = LOAD_TYPES.flatMap((t) => {
    const out: LoadLine[] = [];
    if (Math.abs(i.R[t]) > 1e-9)
      out.push({ type: t, label: `Beam end reaction${from}`, expr: "support reaction", value: i.R[t], unit: "lb" });
    if (Math.abs(i.H[t]) > 1e-9)
      out.push({ type: t, label: "Horizontal force along the beam (entered)", expr: "", value: i.H[t], unit: "lb" });
    return out;
  });

  const calc: CalcLine[] = [
    {
      head: "Geometry and materials",
      desc: "Beam",
      expr: `${shape.name} ${bg.label} (F_y = ${bg.Fy} ksi): d = ${k3(shape.d)} in, t_w = ${fmt(shape.tw, 3)} in, b_f = ${k3(shape.bf)} in, t_f = ${fmt(shape.tf, 3)} in, k_des = ${fmt(shape.kdes, 3)} in`,
    },
    {
      desc: "Plate",
      expr: `PL ${fr(tp)}″ × ${fr(B)}″ × ${fr(N)}″, ${pg.label} (F_y = ${pg.Fy} ksi); N along the beam, B along the wall`,
    },
    {
      desc: "Wall",
      expr: cmu
        ? `${fmt(tw, 2)} in CMU, fully grouted under the plate, f'm = ${fmt(i.wall.fm, 0)} psi`
        : `${fmt(tw, 2)} in concrete, f'c = ${fmt(i.fc, 0)} psi`,
    },
    {
      head: `Design reaction (${m === "LRFD" ? "LRFD, ASCE 7 §2.3" : "ASD, ASCE 7 §2.4"})`,
      desc: "Governing combination",
      expr: `${down.c.label}: ${lvl} = ${k3(Ru)} kip`,
    },
    {
      head: cmu ? "Bearing on masonry — TMS 402" : "Bearing on concrete — AISC 360 J8",
      desc: "Areas",
      expr: `A1 = N B = ${fmt(A1, 1)} in²; A2 = (${fmt(s, 3)})² A1 = ${fmt(A2, 1)} in² (similar to A1, limited by the wall thickness${i.wall.endDist !== undefined ? " and wall end" : ""})`,
    },
    ...bearLines,
    {
      head: "Plate thickness — AISC Manual Part 14",
      desc: "Cantilever",
      expr: `n = B/2 − k_des = ${fmt(B / 2, 3)} − ${fmt(shape.kdes, 3)} = ${fmt(n, 3)} in`,
    },
    {
      desc: "Required thickness",
      expr: `t_min = √(${coef} ${lvl} n² / (A1 F_y)) = √(${coef} × ${k3(Ru)} × ${fmt(n, 3)}² / (${fmt(A1, 1)} × ${pg.Fy})) = ${fmt(tReq, 3)} in ≤ t_p = ${fmt(tp, 3)} in`,
      pass: tReq <= tp + 1e-9,
    },
    {
      head: "Beam web at the bearing — AISC 360 J10 (l_b = N)",
      desc: "Web local yielding",
      expr: `${web.yieldExpr} = ${k3(web.yielding)} kip; available ${k3(wy)} kip (${factorText(PHI.webYield, m)}) ≥ ${k3(Ru)} kip`,
      pass: Ru <= wy + 1e-9,
    },
    {
      desc: "Web local crippling",
      expr: `${web.cripExpr} = ${k3(web.crippling)} kip; available ${k3(wc)} kip (${factorText(PHI.webCrippling, m)}) ≥ ${k3(Ru)} kip`,
      pass: Ru <= wc + 1e-9,
    },
    {
      head: "Flange-to-plate welds — AISC 360 J2.4",
      desc: "Demand",
      expr: `${wGov.c.label}: uplift ${k3(wGov.T)} kip, horizontal ${k3(wGov.Hh)} kip; resultant ${k3(wGov.f)} kip`,
    },
    {
      desc: "Weld strength",
      expr: `${fr(i.weld.w)}″ fillet each side of the flange, L = 2N = ${fmt(Lw, 2)} in, E${i.weld.FEXX}XX: R_n = 0.60 F_EXX 0.707 w L = ${k3(Rnw)} kip; available ${k3(weldCap)} kip (${factorText(weldF, m)})`,
      pass: wGov.f <= weldCap + 1e-9,
    },
    {
      desc: "Minimum size (Table J2.4)",
      expr: `thinner part ${fmt(Math.min(tp, shape.tf), 3)} in → w_min = ${fr(wMin)}″ ≤ w = ${fr(i.weld.w)}″`,
      pass: i.weld.w >= wMin - 1e-9,
    },
  ];
  if (a && anchorSteel) {
    calc.push({
      head: cmu ? "Anchors in masonry" : `Anchorage to concrete — ${cy.aci318} Ch. 17 (strength combinations)`,
      desc: "Anchors",
      expr: `(${a.nx * a.ny}) ${fmt(a.d, 3)} in ${anchorSteel.label}, ${a.type === "headed" ? "headed" : "hooked"}, h_ef = ${fmt(a.hef, 2)} in; ${a.nx} across × ${a.ny} along the wall at ${fmt(a.sx, 2)} × ${fmt(a.sy, 2)} in`,
    });
    if (anchorResult && aGov) {
      calc.push({
        desc: "Governing demand",
        expr: `${aGov.c.label}: N_ua = ${k3(aGov.Nua / 1000)} kip (uplift), V_ua = ${k3(aGov.Vua / 1000)} kip toward the wall face (c_a = ${fmt(tw / 2, 2)} in)`,
      });
      for (const md of [anchorResult.tensionGov, anchorResult.shearGov])
        if (md)
          calc.push({
            desc: `${md.label} (${md.ref})`,
            expr: `design strength ${k3(md.design / 1000)} kip ≥ demand ${k3(md.demand / 1000)} kip`,
            pass: md.ratio <= 1,
          });
      calc.push({ desc: "Interaction", expr: anchorResult.interaction.text, pass: anchorResult.ratio <= 1 });
    }
  }

  const flags: string[] = [];
  if (a && cmu)
    flags.push(
      "Anchors into CMU are not checked by HouseCalc (TMS 402 anchor bolt provisions) — design them by hand or use concrete",
    );
  if (!a && (present.W || present.E || LOAD_TYPES.some((t) => Math.abs(i.H[t]) > 1e-9)))
    flags.push(
      "Wind / seismic or horizontal force present but no anchors entered — confirm the beam is held down and restrained",
    );
  if (weldRows.some((r) => r.T > 0) && !a)
    flags.push("Net uplift at the bearing with no anchors: the plate cannot resist it");

  const assumptions: AssumptionEntry[] = [
    fromDefault(
      "Bearing",
      "Plate centered on the wall thickness; uniform bearing pressure under the plate",
      "AISC Manual Part 14",
    ),
    fromDefault("Plate", `${pg.label}, PL ${tp} × ${B} × ${N} in`, "engineer"),
  ];
  if (cmu)
    assumptions.push(
      fromDefault(
        "Masonry",
        "Running bond, plate on a fully grouted bond beam; A2 not overlapping adjacent bearing areas",
        "TMS 402 §4.3.4",
        true,
      ),
    );
  if (anchorResult)
    assumptions.push(
      fromDefault(
        "Anchorage",
        `${a!.cracked ? "Cracked" : "Uncracked"} concrete, Condition ${a!.condition}; ACI 318 Ch. 17 checked at ASCE 7 §2.3 strength level`,
        "ACI 318 Table 17.5.3",
      ),
    );

  const asdRows = asd.map((c) => ({ c, v: combine(i.R, c) }));
  const maxDown = asdRows.reduce((x, y) => (y.v > x.v ? y : x));
  const minNet = asdRows.reduce((x, y) => (y.v < x.v ? y : x));
  const callout = `PL ${fr(tp)}″ × ${fr(B)}″ × ${fr(N)}″ ${pg.label}${a ? `, (${a.nx * a.ny}) ${fr(a.d)}″ Ø anchors, ${fr(a.hef)}″ embed (h_ef)` : ""}`;
  const governing = governingCheck(checks);
  return {
    id: i.id,
    mark: i.mark,
    kind: "beamBearing",
    title: "Beam bearing plate on wall",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [
      {
        support: 0,
        name: "Wall",
        x: 0,
        byType: i.R,
        maxDown: Math.max(0, maxDown.v),
        maxDownCombo: maxDown.c.label,
        minNet: Math.min(0, minNet.v),
        minNetCombo: minNet.c.label,
      },
    ],
    loadLines,
    assumptions,
    flags,
    input: i,
    anchorResult,
    sheetTitle: `Steel beam bearing plate on a ${cmu ? "CMU" : "concrete"} wall (${cy.aisc360} ${m})`,
    material: `${cy.aisc360} J2, J8, J10; AISC Manual Part 14; ${cmu ? cy.tms402 : cy.aci318}${a && !cmu ? " Ch. 17" : ""}`,
    combos: m === "LRFD" ? `${cy.asce7} §2.3` : `${cy.asce7} §2.4 (anchors: §2.3)`,
    calc,
    summary: [
      ["Beam", `${shape.name} ${bg.label}`],
      ["Bearing plate", callout],
      ["Welds", `${fr(i.weld.w)}″ fillet E${i.weld.FEXX}XX each side of the flange, ${fr(N)}″ long`],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: [
      "Plate centered on the wall; beam end bears the full plate length N.",
      cmu
        ? "CMU fully grouted for the bearing area; bond beam under the plate."
        : "Concrete wall top level; grout or set plate on full bearing.",
    ],
  };
}
