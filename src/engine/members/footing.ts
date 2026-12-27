/**
 * F-# continuous (strip) footings and PF-# pad (spread) footings.
 *
 * Loads: walls (line, per foot) and posts (point) carried by load-path links,
 * plus entered loads; footing, stem and soil weights added as dead load.
 *
 * Checks:
 *  - Soil bearing, service (every ASCE 7 §2.4 ASD combination), gross pressure
 *    including footing and soil weight vs the allowable value (IBC 1806.2 or
 *    geotechnical report)
 *  - Net uplift: per ASD combination, upward load vs the factored dead resistance of
 *    footing, pier, soil over the footing and any monolithic grade beam (0.6D + 0.6W governs)
 *  - Top reinforcement under uplift (strength): the footing hangs from the column,
 *    M_u = q c² L / 2 with q = min(T_u, 0.9 × (footing + soil weight)) / area
 *  - Concrete, strength (ASCE 7 §2.3 combinations), net factored soil pressure:
 *      plain concrete (ACI 318-19 Ch. 14, φ = 0.60, h reduced 2 in. cast against soil) or
 *      reinforced: flexure at the face (13.2.7.1), A_s,min = 0.0018 A_g (7.6.1.1 / 24.4.3.2),
 *      spacing ≤ min(3h, 18 in.), one-way shear at d (22.5), two-way shear at d / 2 (22.6)
 *  - Minimum size (IBC Table 1809.7, IBC 1809.8 plain footings) and depth (IBC 1809.4, frost)
 */

import { asdCombinations, combine, relevantCombinations, strengthCombinations, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, addLoads, loadVector, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import {
  bar,
  flexure,
  oneWayShear,
  plainFlexure,
  plainOneWayShear,
  plainTwoWayShear,
  twoWayShearStress,
  type FlexureResult,
} from "../design/concrete";
import { governingCheck, type Check } from "../design/wood";
import { MIN_FOOTING_DEPTH, minFooting } from "../data/soil";
import { asce7Of, type DesignContext, type ExtraLoad, type LoadLine } from "./common";
import type { CalcLine } from "./sillAnchor";
import type { MemberResultBase } from "./types";

export interface FootingRebar {
  size: string;
  /** strip: transverse bar spacing, in; pad: bars each way (count) */
  spacing?: number;
  count?: number;
}

export interface FootingInput {
  id: string;
  mark: string;
  description: string;
  type: "strip" | "pad";
  /** strip: width; pad: dimension B (x), ft */
  B: number;
  /** pad: dimension L (y), ft */
  L?: number;
  /** thickness, in */
  h: number;
  /** bottom of footing below lowest adjacent grade, in */
  depth: number;
  /** soil over the footing, in (default depth − h) */
  soilOver?: number;
  /** strip: wall / stem width on the footing, in; pad: post base / pier dimension c1 × c2, in */
  c1: number;
  c2?: number;
  stem?: { width: number; height: number };
  fc: number;
  fy: number;
  cover: number;
  /** strip: transverse bars (optional — plain if omitted); pad: bars each way (optional) */
  rebar?: FootingRebar;
  /** top bars (pad: each way; strip: transverse), for negative moment under uplift */
  rebarTop?: FootingRebar;
  /** pad: monolithic grade beam cast with the footing, counted as uplift dead load: length ft, weight plf */
  gradeBeam?: { length: number; w: number };
  /** strip: continuous longitudinal bars, e.g. (2) #4 top and bottom */
  longitudinal?: { size: string; top: number; bottom: number };
  extra: ExtraLoad[];
  /** allowable soil pressure, psf, and its basis */
  qa: number;
  qaSource: string;
  /** allowable value needs confirmation (presumptive value above the soil class, or no report) */
  qaVerify?: boolean;
  soilDensity: number;
  frostDepth?: number;
  /** frost depth applies to this footing (absent: strip yes, pad no); otherwise 12 in. minimum (IBC 1809.4) */
  frost?: boolean;
  stories: number;
  /** pad cast as a thickened slab-on-grade under a post or point load */
  thickened?: boolean;
  /** pad: concrete pier c1 × c2 on the pad (loads above pass through it) */
  pier?: PierInput;
}

export interface PierInput {
  /** top of pad to top of pier, in */
  height: number;
  /** vertical bars (absent: plain concrete) */
  bars?: { size: string; count: number };
  ties?: string;
  /** wood post / plate / beam bearing on the pier top */
  bearing?: { b: number; l: number; Fcperp: number; Cb?: number };
}

export interface FootingRow {
  combo: Combination;
  P: number;
  q: number;
  ratio: number;
}

export interface FootingResult extends MemberResultBase {
  kind: "footing";
  /** strip footings: governing segment along the footing, ft */
  segment?: { x1: number; x2: number };
  input: FootingInput;
  /** applied loads: per ft (strip, plf) or total (pad, lb) by type */
  applied: LoadVector;
  weights: { footing: number; stem: number; soil: number; gradeBeam: number; total: number };
  area: number;
  service: FootingRow[];
  serviceGov: FootingRow;
  /** most negative net service load (footing weight included) */
  uplift?: { P: number; combo: string };
  /** governing uplift vs dead-load resistance (ASD): upward part and resisting part of the combination */
  upliftCheck?: { combo: string; up: number; res: number; ratio: number };
  strength: Array<{ combo: Combination; Pu: number; qu: number }>;
  quGov: { combo: Combination; Pu: number; qu: number };
  concrete: {
    plain: boolean;
    hEff: number;
    d?: number;
    cantilever: number;
    /** pad: direction of the governing cantilever, and whether its bars lie in the inner layer of the two */
    along?: "B" | "L";
    inner?: boolean;
    Mu: number;
    phiMn: number;
    flex?: FlexureResult;
    As?: number;
    AsMin?: number;
    sMax?: number;
    oneWay: { Vu: number; phiVn: number; at: number; along?: "B" | "L" };
    twoWay?: { Vu: number; phiVn: number; bo: number; vc?: number; d: number };
    /** negative moment at the face under uplift (top tension) */
    top?: {
      combo: string;
      Tu: number;
      cap: number;
      q: number;
      Mu: number;
      phiMn: number;
      plain: boolean;
      d?: number;
      As?: number;
    };
  };
  /** concrete pier on the pad: printed calculation rows */
  pierCalc?: CalcLine[];
  /** footing set: one row per location (column-load table) */
  locations?: Array<{
    label: string;
    type: string;
    assigned: boolean;
    trib?: number;
    P: number;
    q: number;
    up?: number;
    res?: number;
    ratio: number;
    governing: string;
    pass: boolean;
  }>;
  /** footing set: type schedule */
  schedule?: Array<{ mark: string; callout: string; locations: string[] }>;
}

/**
 * Loads on the footing. Pad: point loads summed. Strip: line loads placed over
 * their extent along the footing and point loads (stud packs, posts) spread over
 * the bearing width plus a 45° spread through the footing depth, l = 1 ft + 2h (a load come
 * down a masonry or concrete wall: the length of wall it has spread over + 2h);
 * the footing is designed for the governing segment (largest D + L + max(Lr, S)).
 */
function totalsByType(
  extra: ExtraLoad[],
  type: "strip" | "pad",
  h: number,
): { v: LoadVector; lines: LoadLine[]; at?: { x1: number; x2: number }; spread?: string } {
  const v = zeroLoads();
  const lines: LoadLine[] = [];
  if (type === "pad") {
    for (const e of extra) {
      if (e.kind !== "point") throw new Error(`${e.label}: pad footings take point loads — use a point link`);
      v[e.type] += e.P ?? 0;
      lines.push({ type: e.type, label: e.label, expr: `${fmt(e.P ?? 0, 0)} lb`, value: e.P ?? 0, unit: "lb" });
    }
    return { v, lines };
  }
  const spread = 1 + (2 * h) / 12;
  let walls = false;
  const segs: Array<{ x1: number; x2: number; type: LoadType; w: number }> = [];
  const BIG = 1e6;
  for (const e of extra) {
    if (e.kind === "line") {
      const x1 = e.x1 ?? 0;
      const x2 = e.x2 ?? BIG;
      segs.push({ x1, x2, type: e.type, w: e.w ?? 0 });
      lines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(e.w ?? 0, 1)} plf${e.x1 !== undefined || e.x2 !== undefined ? ` from ${fmt(x1, 2)} to ${e.x2 !== undefined ? fmt(x2, 2) : "end"} ft` : ""}`,
        value: e.w ?? 0,
        unit: "plf",
      });
    } else {
      const x = e.x ?? 0;
      const l = e.over ? e.over + (2 * h) / 12 : spread;
      walls ||= !!e.over;
      const w = (e.P ?? 0) / l;
      segs.push({ x1: x - l / 2, x2: x + l / 2, type: e.type, w });
      lines.push({
        type: e.type,
        label: `${e.label} (point load spread over ${fmt(l, 2)} ft)`,
        expr: `${fmt(e.P ?? 0, 0)} lb / ${fmt(l, 2)} ft at x = ${fmt(x, 2)} ft`,
        value: w,
        unit: "plf",
      });
    }
  }
  const xs = [...new Set(segs.flatMap((s) => [s.x1, s.x2]))].sort((a, b) => a - b);
  let best: { v: LoadVector; x1: number; x2: number } | undefined;
  const tot = (q: LoadVector) => q.D + q.L + Math.max(q.Lr, q.S);
  for (let i = 1; i < xs.length; i++) {
    const mid = (xs[i - 1] + xs[i]) / 2;
    const q = zeroLoads();
    for (const s of segs) if (mid >= s.x1 && mid <= s.x2) q[s.type] += s.w;
    if (!best || tot(q) > tot(best.v)) best = { v: q, x1: xs[i - 1], x2: xs[i] };
  }
  return {
    v: best?.v ?? v,
    lines,
    at: best ? { x1: best.x1, x2: Math.min(best.x2, BIG) } : undefined,
    spread: `point loads spread over 1 ft + 2h = ${fmt(spread, 2)} ft${walls ? " (come down a masonry or concrete wall: the length of wall they have spread over + 2h)" : ""}`,
  };
}

export function designFooting(ctx: DesignContext, f: FootingInput): FootingResult {
  const strip = f.type === "strip";
  const B = f.B;
  const L = strip ? 1 : (f.L ?? f.B);
  const area = B * L;
  const { v: applied, lines, at: govSeg, spread } = totalsByType(f.extra, f.type, f.h);
  const soilOver = f.soilOver ?? Math.max(0, f.depth - f.h - (f.stem ? f.stem.height : 0));
  const pier = !strip ? f.pier : undefined;
  const pierArea = pier ? (f.c1 * (f.c2 ?? f.c1)) / 144 : 0;
  const wFooting = 150 * (f.h / 12) * area;
  const wStem = f.stem
    ? 150 * (f.stem.width / 12) * (f.stem.height / 12) * L
    : pier
      ? 150 * pierArea * (pier.height / 12)
      : 0;
  const stemFoot = f.stem ? f.stem.width / 12 : strip ? f.c1 / 12 : 0;
  const wSoil = f.soilDensity * (soilOver / 12) * Math.max(0, area - (strip ? stemFoot * L : pierArea));
  const gb = !strip ? f.gradeBeam : undefined;
  const wGrade = gb ? gb.length * gb.w : 0;
  const weights = {
    footing: wFooting,
    stem: wStem,
    soil: wSoil,
    gradeBeam: wGrade,
    total: wFooting + wStem + wSoil + wGrade,
  };
  const unit = strip ? "plf" : "lb";
  lines.push({
    type: "D",
    label: "Footing self weight",
    expr: `150 pcf × ${fmt(f.h / 12, 3)} ft × ${fmt(B, 2)} ft${strip ? "" : ` × ${fmt(L, 2)} ft`}`,
    value: wFooting,
    unit,
  });
  if (pier)
    lines.push({
      type: "D",
      label: "Concrete pier",
      expr: `150 pcf × ${fmt(f.c1, 1)} × ${fmt(f.c2 ?? f.c1, 1)} in × ${fmt(pier.height / 12, 3)} ft`,
      value: wStem,
      unit,
    });
  else if (wStem > 0)
    lines.push({
      type: "D",
      label: "Stem wall",
      expr: `150 pcf × ${fmt(f.stem!.width / 12, 3)} ft × ${fmt(f.stem!.height / 12, 3)} ft`,
      value: wStem,
      unit,
    });
  if (wSoil > 0)
    lines.push({
      type: "D",
      label: "Soil over footing",
      expr: `${fmt(f.soilDensity, 0)} pcf × ${fmt(soilOver / 12, 3)} ft over ${fmt(area - (strip ? stemFoot : 0), 2)} ft²${strip ? " per ft" : ""}`,
      value: wSoil,
      unit,
    });
  if (gb)
    lines.push({
      type: "D",
      label: "Monolithic grade beam",
      expr: `${fmt(gb.length, 2)} ft × ${fmt(gb.w, 0)} plf`,
      value: wGrade,
      unit,
    });
  const total = addLoads(applied, loadVector({ D: weights.total }));
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(applied[t]) > 1e-9) present[t] = true;
  const asd = relevantCombinations(
    asdCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E }),
    present,
  );
  const service: FootingRow[] = asd.map((combo) => {
    const P = combine(total, combo);
    const q = P / area;
    return { combo, P, q, ratio: q / f.qa };
  });
  const serviceGov = service.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  const minRow = service.reduce((a, b) => (b.P < a.P ? b : a));
  const uplift = minRow.P < 0 ? { P: minRow.P, combo: minRow.combo.label } : undefined;
  // uplift: split each combination into its upward and resisting parts
  const upRows = asd
    .map((combo) => {
      let up = 0;
      let res = 0;
      for (const t of LOAD_TYPES) {
        const v = (combo.factors[t] ?? 0) * total[t];
        if (v < 0) up -= v;
        else res += v;
      }
      return { combo: combo.label, up, res, ratio: res > 0 ? up / res : Infinity };
    })
    .filter((x) => x.up > 1e-9);
  const upliftCheck = upRows.length ? upRows.reduce((a, b) => (b.ratio > a.ratio ? b : a)) : undefined;

  // strength design on net factored pressure (footing and soil weight excluded)
  const lrfd = relevantCombinations(
    strengthCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E }),
    present,
  );
  const strength = lrfd.map((combo) => {
    const Pu = Math.max(0, combine(applied, combo));
    return { combo, Pu, qu: Pu / area };
  });
  const quGov = strength.reduce((a, b) => (b.qu > a.qu ? b : a));
  const qu = quGov.qu; // psf (strip: per ft)
  const plain = !f.rebar;
  const hEff = plain ? f.h - 2 : f.h;
  const fc = f.fc;
  const checks: Check[] = [];
  const assumptions: AssumptionEntry[] = [];
  if (strip && govSeg)
    assumptions.push(
      fromDefault(
        "Governing segment",
        `Line loads placed over their extent; ${spread}; governing segment ${fmt(govSeg.x1, 2)}–${govSeg.x2 > 1e5 ? "end" : fmt(govSeg.x2, 2)} ft`,
        "load spread through the footing (45°)",
      ),
    );
  assumptions.push(
    fromDefault("Allowable soil pressure", `${fmt(f.qa, 0)} psf — ${f.qaSource}`, f.qaSource, f.qaVerify ?? true),
    fromDefault(
      "Soil pressure",
      "Uniform pressure under concentric load; gross pressure (footing, stem and soil weight included) compared with the allowable value; no one-third increase taken",
      "IBC 1806.1",
    ),
  );

  checks.push({
    name: "Soil bearing pressure (service)",
    demand: serviceGov.q,
    capacity: f.qa,
    ratio: serviceGov.ratio,
    pass: serviceGov.ratio <= 1,
    combo: serviceGov.combo.label,
    CD: 1,
    unit: "psf",
  });
  if (upliftCheck)
    checks.push({
      name: "Uplift vs dead-load resistance of footing, pier, soil and grade beam (ASCE 7 §2.4)",
      demand: upliftCheck.up,
      capacity: upliftCheck.res,
      ratio: upliftCheck.ratio,
      pass: upliftCheck.ratio <= 1,
      combo: upliftCheck.combo,
      CD: 1,
      unit: strip ? "plf" : "lb",
    });

  // geometry for concrete design (in.)
  const Bin = B * 12;
  const Lin = L * 12;
  const c1 = f.stem ? f.stem.width : f.c1;
  const c2 = strip ? Lin : (f.c2 ?? f.c1);
  // cantilevers from the face, in, and the width that carries them (strip footing: 12 in.; pad: both directions, the
  // bars of the longer one in the outer layer)
  const dirs: Array<{ along?: "B" | "L"; c: number; w: number; inner?: boolean }> = strip
    ? [{ c: Math.max(0, (Bin - c1) / 2), w: Lin }]
    : [
        { along: "B" as const, c: Math.max(0, (Bin - c1) / 2), w: Lin },
        { along: "L" as const, c: Math.max(0, (Lin - c2) / 2), w: Bin },
      ]
        .sort((p, q) => q.c - p.c)
        .map((x, k) => ({ ...x, inner: k === 1 }));
  const wMax = Math.max(...dirs.map((x) => x.w));
  const worst = <T extends { Mu: number; phiMn: number }>(all: T[]) =>
    all.reduce((p, q) => (q.Mu / q.phiMn > p.Mu / p.phiMn ? q : p));
  const quIn = qu / 144; // psi
  /** flexure of the governing direction under a pressure q, psi, lb-in: reinforced with the bars, or plain */
  const bend = (q: number, bars?: FootingRebar) =>
    worst<(typeof dirs)[number] & { Mu: number; phiMn: number; d?: number; As?: number; flex?: FlexureResult }>(
      dirs.map((x) => {
        const Mu = (q * x.w * x.c * x.c) / 2;
        if (!bars) return { ...x, Mu, phiMn: plainFlexure(f.fc, (x.w * (f.h - 2) ** 2) / 6) };
        const rb = bar(bars.size);
        const d = f.h - f.cover - rb.d / 2 - (x.inner ? rb.d : 0);
        const As = strip ? (rb.A * 12) / (bars.spacing ?? 12) : rb.A * (bars.count ?? 2);
        const flex = flexure(As, x.w, d, f.fc, f.fy);
        return { ...x, Mu, phiMn: flex.phiMn, d, As, flex };
      }),
    );
  const fl = bend(quIn, f.rebar);
  const { c: cant, Mu, along, inner } = fl;
  let concrete: FootingResult["concrete"];
  if (plain) {
    const oneWay = dirs
      .map((x) => ({
        along: x.along,
        Vu: Math.max(0, quIn * x.w * (x.c - hEff)),
        phiVn: plainOneWayShear(fc, x.w, hEff),
        at: hEff,
      }))
      .reduce((p, q) => (q.Vu / q.phiVn > p.Vu / p.phiVn ? q : p));
    concrete = { plain, hEff, cantilever: cant, along, Mu, phiMn: fl.phiMn, oneWay };
    if (!strip) {
      const bo = 2 * (c1 + hEff) + 2 * (c2 + hEff);
      const Vu2 = Math.max(0, quGov.Pu - quIn * (c1 + hEff) * (c2 + hEff));
      const beta = Math.max(c1, c2) / Math.min(c1, c2);
      concrete.twoWay = { Vu: Vu2, phiVn: plainTwoWayShear(fc, bo, hEff, beta), bo, d: hEff };
    }
  } else {
    const rb = bar(f.rebar!.size);
    const outer = f.h - f.cover - rb.d / 2;
    const As = fl.As!;
    const AsMin = 0.0018 * wMax * f.h;
    const spacing = strip ? (f.rebar!.spacing ?? 12) : (wMax - 2 * f.cover) / Math.max(1, (f.rebar!.count ?? 2) - 1);
    const sMax = Math.min(3 * f.h, 18);
    const oneWay = dirs
      .map((x) => {
        const at = outer - (x.inner ? rb.d : 0);
        return {
          along: x.along,
          Vu: Math.max(0, quIn * x.w * (x.c - at)),
          phiVn: oneWayShear(x.w, at, As, fc).phiVc,
          at,
        };
      })
      .reduce((p, q) => (q.Vu / q.phiVn > p.Vu / p.phiVn ? q : p));
    concrete = {
      plain,
      hEff,
      d: fl.d,
      cantilever: cant,
      along,
      inner,
      Mu,
      phiMn: fl.phiMn,
      flex: fl.flex,
      As,
      AsMin,
      sMax,
      oneWay,
    };
    checks.push({
      name: "Minimum reinforcement A_s,min = 0.0018 A_g (ACI 318 7.6.1.1)",
      category: "detailing",
      demand: AsMin,
      capacity: As,
      ratio: AsMin / As,
      pass: As >= AsMin,
      combo: "—",
      CD: 1,
      unit: "in²",
    });
    checks.push({
      name: "Bar spacing ≤ min(3h, 18 in.) (ACI 318 7.7.2.3)",
      category: "detailing",
      demand: spacing,
      capacity: sMax,
      ratio: spacing / sMax,
      pass: spacing <= sMax,
      combo: "—",
      CD: 1,
      unit: "in",
    });
    if (!strip) {
      const d = outer - rb.d / 2; // average of the two layers (22.6.2.1)
      const bo = 2 * (c1 + d) + 2 * (c2 + d);
      const Vu2 = Math.max(0, quGov.Pu - quIn * (c1 + d) * (c2 + d));
      const beta = Math.max(c1, c2) / Math.min(c1, c2);
      const tw = twoWayShearStress(fc, d, bo, beta);
      concrete.twoWay = { Vu: Vu2, phiVn: 0.75 * tw.vc * bo * d, bo, vc: tw.vc, d };
    }
  }
  // negative moment under uplift: the footing hangs from the column, loaded by its own and the soil's weight
  const upU = strength
    .map((x) => ({ combo: x.combo, Tu: -combine(applied, x.combo) }))
    .filter((x) => x.Tu > 1e-9)
    .map((x) => {
      const cap = (x.combo.factors.D ?? 0) * (wFooting + wSoil);
      return { ...x, cap, q: Math.min(x.Tu, cap) / area };
    });
  if (upU.length) {
    const g = upU.reduce((a, b) => (b.q > a.q ? b : a));
    const t = bend(g.q / 144, f.rebarTop);
    concrete.top = {
      combo: g.combo.label,
      Tu: g.Tu,
      cap: g.cap,
      q: g.q,
      Mu: t.Mu,
      phiMn: t.phiMn,
      plain: !f.rebarTop,
      d: t.d,
      As: t.As,
    };
  }
  if (f.rebarTop && concrete.As !== undefined) {
    // R24.4.3.2: the minimum steel may be shared between the two faces
    const min = checks.find((c) => c.name.startsWith("Minimum reinforcement"))!;
    const t =
      concrete.top?.As ??
      (strip
        ? (bar(f.rebarTop.size).A * 12) / (f.rebarTop.spacing ?? 12)
        : bar(f.rebarTop.size).A * (f.rebarTop.count ?? 2));
    min.name = "Minimum reinforcement A_s,min = 0.0018 A_g, top + bottom (ACI 318 7.6.1.1, R24.4.3.2)";
    min.capacity = concrete.As + t;
    min.ratio = min.demand / min.capacity;
    min.pass = min.ratio <= 1;
  }
  const per = strip ? " per ft" : "";
  if (concrete.top)
    checks.push({
      name: `Top flexure under uplift at face (${concrete.top.plain ? "plain, ACI 318 14.5.2" : "ACI 318 22.2"})${per}`,
      demand: concrete.top.Mu / 12,
      capacity: concrete.top.phiMn / 12,
      ratio: concrete.top.Mu / concrete.top.phiMn,
      pass: concrete.top.Mu <= concrete.top.phiMn,
      combo: concrete.top.combo,
      CD: 1,
      unit: "lb-ft",
    });
  checks.push({
    name: `Flexure at face of ${f.stem ? "stem" : strip ? "wall" : "post base"} (${plain ? "ACI 318 14.5.2" : "ACI 318 22.2"})${per}`,
    demand: Mu / 12,
    capacity: concrete.phiMn / 12,
    ratio: Mu / concrete.phiMn,
    pass: Mu <= concrete.phiMn,
    combo: quGov.combo.label,
    CD: 1,
    unit: "lb-ft",
  });
  checks.push({
    name: `One-way shear at ${plain ? "h" : "d"} from face (${plain ? "ACI 318 14.5.5" : "ACI 318 22.5"})${per}`,
    demand: concrete.oneWay.Vu,
    capacity: concrete.oneWay.phiVn,
    ratio: concrete.oneWay.Vu / concrete.oneWay.phiVn,
    pass: concrete.oneWay.Vu <= concrete.oneWay.phiVn,
    combo: quGov.combo.label,
    CD: 1,
    unit: "lb",
  });
  if (concrete.twoWay)
    checks.push({
      name: `Two-way (punching) shear (${plain ? "ACI 318 14.5.5" : "ACI 318 22.6"})`,
      demand: concrete.twoWay.Vu,
      capacity: concrete.twoWay.phiVn,
      ratio: concrete.twoWay.Vu / concrete.twoWay.phiVn,
      pass: concrete.twoWay.Vu <= concrete.twoWay.phiVn,
      combo: quGov.combo.label,
      CD: 1,
      unit: "lb",
    });

  // minimum size and depth
  if (strip) {
    const min = minFooting(f.stories);
    checks.push({
      name: `Minimum width, ${f.stories}-story light frame (IBC Table 1809.7)`,
      category: "detailing",
      demand: min.width,
      capacity: Bin,
      ratio: min.width / Bin,
      pass: Bin >= min.width,
      combo: "—",
      CD: 1,
      unit: "in",
    });
    checks.push({
      name: `Minimum thickness (IBC Table 1809.7)`,
      category: "detailing",
      demand: min.thickness,
      capacity: f.h,
      ratio: min.thickness / f.h,
      pass: f.h >= min.thickness,
      combo: "—",
      CD: 1,
      unit: "in",
    });
  }
  if (plain && f.h < 8) {
    const projection = cant;
    checks.push({
      name: "Plain footing < 8 in.: projection ≤ thickness (IBC 1809.8 exception, Group R-3)",
      category: "detailing",
      demand: projection,
      capacity: f.h,
      ratio: projection / f.h,
      pass: projection <= f.h,
      combo: "—",
      CD: 1,
      unit: "in",
    });
  }
  const frost = (f.frost ?? f.type === "strip") ? (f.frostDepth ?? 0) : 0;
  const minDepth = Math.max(MIN_FOOTING_DEPTH, frost);
  checks.push({
    name: `Depth below grade ≥ ${fmt(minDepth, 0)} in. (IBC 1809.4${frost ? ", frost" : f.frostDepth ? "; interior footing, frost depth not applied" : ""})`,
    category: "detailing",
    demand: minDepth,
    capacity: f.depth,
    ratio: minDepth / f.depth,
    pass: f.depth >= minDepth,
    combo: "—",
    CD: 1,
    unit: "in",
  });

  const pierCalc = pier ? pierChecks(f, pier, applied, wStem, lrfd, asd, checks, assumptions) : undefined;
  const flags: string[] = [];
  if (f.longitudinal)
    flags.push(
      `Longitudinal reinforcement: (${f.longitudinal.top}) ${f.longitudinal.size} top and (${f.longitudinal.bottom}) ${f.longitudinal.size} bottom, continuous, lap splices per ACI 318 25.5`,
    );
  if (!plain)
    flags.push(
      `Reinforcing bars ASTM A615 Grade ${fmt(f.fy / 1000, 0)}; ${fmt(f.cover, 1)} in. clear cover cast against earth (ACI 318 20.5.1.3)`,
    );
  if (/presumptive|1806/i.test(f.qaSource))
    flags.push(
      "Allowable soil pressure is a presumptive value — confirm soil class in the field or by a geotechnical report",
    );
  if (f.thickened && !strip)
    flags.push(
      "Thickened slab: monolithic with the slab-on-grade; slab reinforcement continuous through the thickened area; bottom of thickening on undisturbed soil or compacted fill per the soils report",
    );
  const callout = strip
    ? `${fmt(Bin, 0)} in. W × ${fmt(f.h, 0)} in. D continuous footing${f.rebar ? `, ${f.rebar.size} @ ${fmt(f.rebar.spacing ?? 12, 0)} in. transverse${f.rebarTop ? ` B & ${f.rebarTop.size} @ ${fmt(f.rebarTop.spacing ?? 12, 0)} in. T` : ""}` : f.longitudinal ? "" : ", plain"}${f.longitudinal ? `, (${f.longitudinal.top}) ${f.longitudinal.size} T & (${f.longitudinal.bottom}) B` : ""}`
    : `${fmt(Bin, 0)} × ${fmt(Lin, 0)} × ${fmt(f.h, 0)} in. ${f.thickened ? "thickened slab" : "pad footing"}${padBars(f.rebar, f.rebarTop)}`;
  return {
    id: f.id,
    mark: f.mark,
    kind: "footing",
    title: strip ? "Continuous footing" : f.thickened ? "Thickened slab under post" : "Pad footing",
    callout,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines: lines,
    assumptions,
    flags,
    input: f,
    segment: govSeg,
    applied,
    weights,
    area,
    service,
    serviceGov,
    uplift,
    upliftCheck,
    strength,
    quGov,
    concrete,
    pierCalc,
  };
}

function padBars(b?: FootingRebar, t?: FootingRebar): string {
  const txt = (r: FootingRebar) => `(${r.count ?? 2}) ${r.size} each way`;
  if (!b) return t ? `, ${txt(t)} T` : ", plain";
  if (!t) return `, ${txt(b)}`;
  return txt(b) === txt(t) ? `, ${txt(b)} T & B` : `, ${txt(b)} B & ${txt(t)} T`;
}

/**
 * Concrete pier on the pad (ACI 318-19):
 *  - plain: φP_n = 0.60 × 0.60 f'c [1 − (ℓ_c / 32h)²] A_1 (Eq. 14.5.3.1), pedestal height ≤ 3 × least dimension (Ch. 14)
 *  - reinforced: φP_n,max = 0.65 × 0.80 [0.85 f'c (A_g − A_st) + f_y A_st] (22.4.2.1, Table 22.4.2.1, 21.2.2),
 *    ρ_g ≥ 0.01 (10.6.1.1), k ℓ_u / r ≤ 22 (6.2.5.1), k = 1.0 (top braced by the floor framing), r = 0.3h
 *  - bearing on the pier top: concrete φB_n = φ 0.85 f'c A_1 √(A_2/A_1) ≤ 2 (14.5.6 / 22.8.3); wood
 *    f_c⊥ = P / A_b ≤ F_c⊥ C_b (NDS 3.10), service loads
 */
function pierChecks(
  f: FootingInput,
  pier: PierInput,
  applied: LoadVector,
  wPier: number,
  lrfd: Combination[],
  asd: Combination[],
  checks: Check[],
  assumptions: AssumptionEntry[],
): CalcLine[] {
  const c1 = f.c1;
  const c2 = f.c2 ?? f.c1;
  const hMin = Math.min(c1, c2);
  const Ag = c1 * c2;
  const lc = pier.height;
  const withPier = addLoads(applied, loadVector({ D: wPier }));
  const top = lrfd.map((c) => ({ c, P: combine(withPier, c), Pb: combine(applied, c) }));
  const gov = top.reduce((a, b) => (b.P > a.P ? b : a));
  const govB = top.reduce((a, b) => (b.Pb > a.Pb ? b : a));
  const svc = asd.map((c) => ({ c, P: combine(applied, c) })).reduce((a, b) => (b.P > a.P ? b : a));
  const tens = top.reduce((a, b) => (b.P < a.P ? b : a));
  const out: CalcLine[] = [
    {
      head: "Concrete pier — ACI 318-19",
      desc: "Pier",
      expr: `${fmt(c1, 1)} × ${fmt(c2, 1)} in, ℓ_c = ${fmt(lc, 1)} in (top of pad to top of pier); A_g = ${fmt(Ag, 1)} in²; ${pier.bars ? `${pier.bars.count} ${pier.bars.size} vertical${pier.ties ? `, ${pier.ties}` : ""}` : "plain concrete"}`,
    },
    {
      desc: "Factored load at the pier base",
      expr: `${gov.c.label}: P_u = ${fmt(gov.P, 0)} lb (pier self weight ${fmt(wPier, 0)} lb included)`,
    },
  ];
  const push = (c: Check, line: CalcLine) => {
    checks.push(c);
    out.push({ ...line, pass: c.pass });
  };
  if (!pier.bars) {
    const k = 1 - (lc / (32 * hMin)) ** 2;
    const phiPn = 0.6 * 0.6 * f.fc * k * Ag;
    push(
      {
        name: "Pier height ≤ 3 × least dimension (plain pedestal, ACI 318-19 Ch. 14)",
        category: "detailing",
        demand: lc,
        capacity: 3 * hMin,
        ratio: lc / (3 * hMin),
        pass: lc <= 3 * hMin,
        combo: "—",
        CD: 1,
        unit: "in",
      },
      { desc: "Plain pedestal height", expr: `ℓ_c = ${fmt(lc, 1)} in ≤ 3h = ${fmt(3 * hMin, 1)} in` },
    );
    push(
      {
        name: "Pier axial (plain, ACI 318-19 14.5.3.1)",
        demand: gov.P,
        capacity: phiPn,
        ratio: gov.P / phiPn,
        pass: gov.P <= phiPn,
        combo: gov.c.label,
        CD: 1,
        unit: "lb",
      },
      {
        desc: "Axial strength (plain)",
        expr: `φP_n = 0.60 × 0.60 f'c [1 − (ℓ_c / 32h)²] A_1 = 0.36 × ${fmt(f.fc, 0)} × ${fmt(k, 4)} × ${fmt(Ag, 1)} = ${fmt(phiPn, 0)} lb ≥ P_u`,
      },
    );
  } else {
    const b = bar(pier.bars.size);
    const Ast = b.A * pier.bars.count;
    const phiPn = 0.65 * 0.8 * (0.85 * f.fc * (Ag - Ast) + f.fy * Ast);
    const rho = Ast / Ag;
    const slender = lc / (0.3 * hMin);
    push(
      {
        name: "Pier axial (tied, ACI 318-19 22.4.2.1)",
        demand: gov.P,
        capacity: phiPn,
        ratio: gov.P / phiPn,
        pass: gov.P <= phiPn,
        combo: gov.c.label,
        CD: 1,
        unit: "lb",
      },
      {
        desc: "Axial strength (reinforced)",
        expr: `φP_n,max = 0.65 × 0.80 [0.85 f'c (A_g − A_st) + f_y A_st] = 0.52 × [0.85 × ${fmt(f.fc, 0)} × (${fmt(Ag, 1)} − ${fmt(Ast, 2)}) + ${fmt(f.fy, 0)} × ${fmt(Ast, 2)}] = ${fmt(phiPn, 0)} lb ≥ P_u`,
      },
    );
    push(
      {
        name: "Pier longitudinal steel ρ_g ≥ 0.01 (ACI 318-19 10.6.1.1)",
        category: "detailing",
        demand: 0.01,
        capacity: rho,
        ratio: 0.01 / rho,
        pass: rho >= 0.01,
        combo: "—",
        CD: 1,
        unit: "—",
      },
      { desc: "Longitudinal steel", expr: `ρ_g = A_st / A_g = ${fmt(Ast, 2)} / ${fmt(Ag, 1)} = ${fmt(rho, 4)} ≥ 0.01` },
    );
    push(
      {
        name: "Pier slenderness k ℓ_u / r ≤ 22 (ACI 318-19 6.2.5.1)",
        category: "detailing",
        demand: slender,
        capacity: 22,
        ratio: slender / 22,
        pass: slender <= 22,
        combo: "—",
        CD: 1,
        unit: "—",
      },
      {
        desc: "Slenderness",
        expr: `k ℓ_u / r = 1.0 × ${fmt(lc, 1)} / (0.3 × ${fmt(hMin, 1)}) = ${fmt(slender, 1)} ≤ 22`,
      },
    );
    assumptions.push(
      fromDefault("Pier bracing", "Top of pier braced by the floor framing (k = 1.0)", "ACI 318-19 6.2.5"),
    );
  }
  if (tens.P < 0) {
    const Tu = -tens.P;
    const As = pier.bars ? bar(pier.bars.size).A * pier.bars.count : 0;
    const phiTn = 0.9 * As * f.fy;
    push(
      {
        name: pier.bars
          ? "Pier tension under uplift, φA_s f_y (ACI 318-19 22.4.3)"
          : "Plain pier in net tension — provide vertical bars",
        demand: Tu,
        capacity: phiTn,
        ratio: phiTn > 0 ? Tu / phiTn : Infinity,
        pass: Tu <= phiTn,
        combo: tens.c.label,
        CD: 1,
        unit: "lb",
      },
      {
        desc: "Tension in the pier",
        expr: pier.bars
          ? `T_u = ${fmt(Tu, 0)} lb (${tens.c.label}); φT_n = 0.90 A_s f_y = 0.90 × ${fmt(As, 2)} × ${fmt(f.fy, 0)} = ${fmt(phiTn, 0)} lb`
          : `T_u = ${fmt(Tu, 0)} lb (${tens.c.label}) — plain concrete takes no axial tension`,
      },
    );
  }
  if (pier.bearing) {
    const { b, l, Fcperp } = pier.bearing;
    const Cb = pier.bearing.Cb ?? 1;
    const A1 = b * l;
    const phi = pier.bars ? 0.65 : 0.6;
    const k = Math.min(2, Math.sqrt(Ag / A1));
    const phiBn = phi * 0.85 * f.fc * A1 * k;
    push(
      {
        name: `Concrete bearing on the pier top (ACI 318-19 ${pier.bars ? "22.8.3" : "14.5.6"})`,
        demand: govB.Pb,
        capacity: phiBn,
        ratio: govB.Pb / phiBn,
        pass: govB.Pb <= phiBn,
        combo: govB.c.label,
        CD: 1,
        unit: "lb",
      },
      {
        desc: "Concrete bearing",
        expr: `φB_n = ${fmt(phi, 2)} × 0.85 f'c A_1 √(A_2/A_1) = ${fmt(phi, 2)} × 0.85 × ${fmt(f.fc, 0)} × ${fmt(A1, 2)} × ${fmt(k, 2)} = ${fmt(phiBn, 0)} lb ≥ P_u = ${fmt(govB.Pb, 0)} lb`,
      },
    );
    const fcp = svc.P / A1;
    const Fp = Fcperp * Cb;
    push(
      {
        name: "Wood bearing on the pier, f_c⊥ ≤ F'_c⊥ (NDS 3.10)",
        demand: fcp,
        capacity: Fp,
        ratio: fcp / Fp,
        pass: fcp <= Fp,
        combo: svc.c.label,
        CD: 1,
        unit: "psi",
      },
      {
        desc: "Wood bearing",
        expr: `f_c⊥ = P / A_b = ${fmt(svc.P, 0)} / (${fmt(b, 2)} × ${fmt(l, 2)}) = ${fmt(fcp, 0)} psi ≤ F_c⊥ C_b = ${fmt(Fcperp, 0)} × ${fmt(Cb, 3)} = ${fmt(Fp, 0)} psi (${svc.c.label})`,
      },
    );
  }
  return out;
}

export interface FootingType {
  mark: string;
  B: number;
  L?: number;
  h: number;
  rebar?: FootingRebar;
  rebarTop?: FootingRebar;
}

export interface FootingLocation {
  label: string;
  /** assigned type mark; absent: smallest passing type */
  type?: string;
  /** tributary area, ft² (printed only) */
  trib?: number;
  extra: ExtraLoad[];
}

/**
 * One footing member holding several types placed at several locations (S-1 column-load table):
 * each location uses its assigned type or the smallest type (by concrete volume) that passes.
 * Returns the governing location's full result with the schedule attached.
 */
export function designFootingSet(
  ctx: DesignContext,
  base: FootingInput,
  types: FootingType[],
  locations: FootingLocation[],
): FootingResult {
  const vol = (t: FootingType) => t.B * (t.L ?? t.B) * t.h;
  const byVol = [...types].sort((a, b) => vol(a) - vol(b));
  const done = locations.map((loc) => {
    const assigned = loc.type !== undefined ? types.find((t) => t.mark === loc.type) : undefined;
    if (loc.type !== undefined && !assigned) throw new Error(`${loc.label}: footing type ${loc.type} is not defined`);
    const cands = assigned ? [assigned] : byVol;
    let r: FootingResult | undefined;
    let t: FootingType | undefined;
    for (t of cands) {
      r = designFooting(ctx, { ...base, ...t, mark: t.mark, extra: loc.extra });
      if (r.pass) break;
    }
    return { loc, t: t!, r: r! };
  });
  const gov = done.reduce((a, b) =>
    a.r.pass !== b.r.pass ? (a.r.pass ? b : a) : b.r.governing.ratio > a.r.governing.ratio ? b : a,
  );
  const rows = done.map(({ loc, t, r }) => ({
    label: loc.label,
    type: t.mark,
    assigned: loc.type !== undefined,
    trib: loc.trib,
    P: r.serviceGov.P,
    q: r.serviceGov.q,
    up: r.upliftCheck?.up,
    res: r.upliftCheck?.res,
    ratio: r.governing.ratio,
    governing: r.governing.name,
    pass: r.pass,
  }));
  const schedule = types.map((t) => {
    const r = done.find((x) => x.t === t)?.r ?? designFooting(ctx, { ...base, ...t, extra: [] });
    return { mark: t.mark, callout: r.callout, locations: done.filter((x) => x.t === t).map((x) => x.loc.label) };
  });
  const failed = rows.filter((x) => !x.pass).map((x) => x.label);
  return {
    ...gov.r,
    id: base.id,
    mark: base.mark,
    pass: !failed.length,
    callout: schedule
      .filter((s) => s.locations.length)
      .map((s) => `${s.mark}: ${s.callout}`)
      .join("; "),
    flags: [
      ...gov.r.flags,
      `Calculation shown for the governing location ${gov.loc.label} (type ${gov.t.mark})`,
      ...(failed.length ? [`No passing type at ${failed.join(", ")}`] : []),
    ],
    locations: rows,
    schedule,
  };
}
