/**
 * HR-# / VR-# — hip and valley rafters (sawn, built-up, SCL or glulam).
 *
 * Geometry: equal-pitch roof, hip / valley at 45° in plan. With the common
 * rafter pitch `rise` (in 12) and run R (ft):
 *   plan length            L_h = R √2
 *   hip slope              tan θ_h = (rise / 12) / √2
 *   sloped span            L_s = L_h / cos θ_h
 * Loading: jack rafters frame in from both sides and deliver half their load to
 * the hip / valley. Plan area tributary A = R² / 2 (both sides), distributed
 * triangularly along the plan length — zero at the plate rising to
 * q_max = 2 A w / L_h at the ridge (hip), or the reverse (valley: maximum at the
 * plate, zero where the valley meets the ridge). Analysed along the slope with
 * components perpendicular to the member, as for common rafters:
 *   dead (roof surface)    w⊥ = D_s / cos θ_c × b(x) × cos² θ_h
 *   roof live, snow (plan) w⊥ = (Lr or S) × b(x) × cos² θ_h
 * The member is a beam: the upper end is supported vertically (ridge beam,
 * post or brace to a bearing wall — IRC R802.4.3).
 */

import type { BeamLoad } from "../analysis/beam";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, loadVector, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { firstPassing } from "../design/sizing";
import {
  designWoodBeam,
  governingCheck,
  type Check,
  type WoodBeamInput,
  type WoodBeamResult,
  type WoodMaterial,
} from "../design/wood";
import type { SnowResult } from "../loads/snow";
import { candidateMaterials, materialCallout } from "./beam";
import {
  asce7Of,
  loadAssumptions,
  ndsOf,
  resolveDead,
  resolveDeflection,
  resolveRoofLive,
  resolveSnow,
  type DeadRef,
  type DeflectionInput,
  type DesignContext,
  type LoadLine,
} from "./common";
import type { MemberReaction, MemberResultBase } from "./types";

export interface HipValleyInput {
  id: string;
  mark: string;
  description: string;
  type: "hip" | "valley";
  material: WoodMaterial;
  /** common rafter pitch, rise in 12 */
  rise: number;
  /** common rafter horizontal run, plate to ridge, ft */
  run: number;
  /** common rafter horizontal eave overhang, ft */
  overhang: number;
  /** plan area tributary to the member, both sides, ft² (default R² / 2) — enter for unequal pitches */
  tribArea?: number;
  dead: DeadRef;
  roofLive: boolean;
  snow: boolean;
  /** net C&C wind pressure normal to the roof, strength level, psf (negative = uplift) */
  windPressure?: number;
  deflection: DeflectionInput;
  Kcr?: number;
  /** bearing length (horizontal) at the plate and at the upper support, in */
  bearing: [number, number];
  /** unbraced length of the top / bottom edge, ft (0 = continuously braced by the jacks / sheathing) */
  luTop: number;
  luBottom: number;
  /** depth of the jack-rafter plumb cut, in (IRC R802.4.3: hip / valley not less in depth) */
  jackCut?: number;
}

export interface HipValleyGeometry {
  thetaC: number;
  thetaDeg: number;
  cos: number;
  planLength: number;
  slopedSpan: number;
  planOverhang: number;
  slopedOverhang: number;
  tribArea: number;
  /** plan load width at the loaded end, ft (q_max = w × bMax) */
  bMax: number;
  /** plan load width on the overhang, ft */
  bOver: number;
}

export interface HipValleyResult extends MemberResultBase {
  kind: "hipValley";
  input: HipValleyInput;
  design: WoodBeamResult;
  geom: HipValleyGeometry;
  snow?: SnowResult;
  vertical: LoadVector[];
}

export function hipValleyGeometry(
  h: Pick<HipValleyInput, "rise" | "run" | "overhang" | "tribArea">,
): HipValleyGeometry {
  const planLength = h.run * Math.SQRT2;
  const theta = Math.atan(h.rise / 12 / Math.SQRT2);
  const cos = Math.cos(theta);
  const planOverhang = h.overhang * Math.SQRT2;
  const tribArea = h.tribArea ?? (h.run * h.run) / 2;
  return {
    thetaC: Math.atan(h.rise / 12),
    thetaDeg: (theta * 180) / Math.PI,
    cos,
    planLength,
    slopedSpan: planLength / cos,
    planOverhang,
    slopedOverhang: planOverhang / cos,
    tribArea,
    bMax: (2 * tribArea) / planLength,
    // corner of the eave: area o² carried on the plan overhang length o√2
    bOver: planOverhang > 0 ? (h.overhang * h.overhang) / planOverhang : 0,
  };
}

function build(ctx: DesignContext, h: HipValleyInput) {
  const g = hipValleyGeometry(h);
  const c2 = g.cos * g.cos;
  const xo = g.slopedOverhang;
  const xe = xo + g.slopedSpan;
  const hip = h.type === "hip";
  // the valley carries the full plate-end width on its overhang (conservative)
  const bOv = hip ? g.bOver : g.bMax;
  const loads: BeamLoad[] = [];
  const lines: LoadLine[] = [];
  const ang = `${fmt(g.thetaDeg, 2)}°`;
  const shape = hip ? "0 at plate → max at ridge" : "max at plate → 0 at ridge";
  const add = (type: LoadType, wPlan: number, label: string, base: string, ref: string) => {
    if (!wPlan) return;
    const wMax = wPlan * g.bMax * c2;
    loads.push({ type, kind: "linear", x1: xo, x2: xe, w1: hip ? 0 : wMax, w2: hip ? wMax : 0, label });
    lines.push({
      type,
      label: `${label} — triangular, ${shape}`,
      expr: `${base} × b_max ${fmt(g.bMax, 3)} ft × cos²(${ang})`,
      value: wMax,
      unit: "plf",
      ref,
    });
    if (xo > 0) {
      const wo = wPlan * bOv * c2;
      loads.push({ type, kind: "udl", x1: 0, x2: xo, w1: wo, label: `${label} (overhang)` });
      lines.push({
        type,
        label: `${label} — eave overhang`,
        expr: `${base} × ${fmt(bOv, 3)} ft × cos²(${ang})`,
        value: wo,
        unit: "plf",
        ref,
      });
    }
  };

  const dead = resolveDead(ctx, h.dead, "sloped");
  const dPlan = dead.basis === "horizontal" ? dead.psf : dead.psf / Math.cos(g.thetaC);
  add(
    "D",
    dPlan,
    `Dead — ${dead.label}`,
    dead.basis === "horizontal"
      ? `${fmt(dead.psf, 2)} psf`
      : `${fmt(dead.psf, 2)} psf / cos(${fmt((g.thetaC * 180) / Math.PI, 2)}°) = ${fmt(dPlan, 2)} psf plan`,
    dead.ref,
  );
  const At = g.tribArea + h.overhang * h.overhang;
  if (h.roofLive) {
    const lr = resolveRoofLive(ctx, At, h.rise);
    add("Lr", lr.psf, `Roof live — ${lr.expr}`, `${fmt(lr.psf, 2)} psf`, lr.ref);
  }
  let snow: SnowResult | undefined;
  if (h.snow && ctx.snow.pg > 0) {
    snow = resolveSnow(ctx, h.rise, h.run + h.overhang, true);
    add("S", snow.rafterUniform, `Snow — ${snow.rafterCase}`, `${fmt(snow.rafterUniform, 2)} psf`, snow.refs.ps);
  }
  if (h.windPressure) {
    // normal pressure on the roof surface taken perpendicular to the member (approximate)
    const wp = h.windPressure / Math.cos(g.thetaC);
    add("W", wp / c2, "Wind — C&C normal to roof", `${fmt(h.windPressure, 2)} psf / cos θ_c`, "ASCE 7 Ch. 30");
  }
  return { g, loads, lines, dead, snow };
}

function woodInput(ctx: DesignContext, h: HipValleyInput, b: ReturnType<typeof build>, material = h.material) {
  const lim = resolveDeflection(h.deflection);
  return {
    material,
    geometry: { spans: [b.g.slopedSpan], leftCantilever: b.g.slopedOverhang || undefined },
    loads: b.loads,
    includeSelfWeight: true,
    conditions: { wetService: false, incised: false, repetitive: false, flatUse: false },
    lu: { top: h.luTop, bottom: h.luBottom },
    bearingLengths: h.bearing,
    defl: { live: lim.live, total: lim.total },
    Kcr: h.Kcr ?? ctx.Kcr,
    SDS: ctx.SDS,
    nds: ndsOf(ctx),
    asce7: asce7Of(ctx),
  } satisfies WoodBeamInput;
}

function evaluate(ctx: DesignContext, h: HipValleyInput, material = h.material) {
  const b = build(ctx, h);
  const design = designWoodBeam(woodInput(ctx, h, b, material));
  const cos = b.g.cos;
  // vertical reactions: perpendicular reaction / cos θ_h (gravity); wind: vertical component
  const vertical = design.reactions.map((rx) => {
    const v = loadVector({});
    for (const t of LOAD_TYPES) v[t] = t === "W" || t === "E" ? rx.maxByType[t] * cos : rx.maxByType[t] / cos;
    return v;
  });
  const checks: Check[] = design.checks.filter((c) => !c.name.startsWith("Bearing at support"));
  const mat = design.mat;
  const names = ["plate", h.type === "hip" ? "ridge end" : "upper end"];
  vertical.forEach((v, i) => {
    let R = 0;
    let combo = "";
    for (const row of design.combos) {
      let s = 0;
      for (const t of LOAD_TYPES) s += (row.combo.factors[t] ?? 0) * v[t];
      if (s > R) {
        R = s;
        combo = row.combo.label;
      }
    }
    const lb = h.bearing[i];
    const Fp = mat.Fcperp * design.factors.CM.Fcperp;
    const fc = R / (mat.b * lb);
    checks.push({
      name: `Bearing at ${names[i]} (vertical reaction, NDS 3.10.2)`,
      demand: fc,
      capacity: Fp,
      ratio: fc / Fp,
      pass: fc <= Fp,
      combo,
      CD: 1,
      unit: "psi",
    });
  });
  if (h.jackCut && h.jackCut > 0)
    checks.push({
      name: "Depth not less than the jack-rafter cut (IRC R802.4.3)",
      category: "detailing",
      demand: h.jackCut,
      capacity: mat.d,
      ratio: h.jackCut / mat.d,
      pass: mat.d >= h.jackCut,
      combo: "—",
      CD: 1,
      unit: "in",
    });
  return { b, design, vertical, checks, pass: checks.every((c) => c.pass), governing: governingCheck(checks) };
}

export function designHipValley(ctx: DesignContext, h: HipValleyInput): HipValleyResult {
  if (h.run <= 0) throw new Error("Hip / valley: enter the common-rafter run");
  const ev = evaluate(ctx, h);
  const { b, design } = ev;
  const g = b.g;
  const flags: string[] = [];
  if (b.snow) flags.push(...b.snow.flags);
  flags.push(
    h.type === "hip"
      ? "Ridge end supported vertically: ridge beam, post or brace to a bearing wall (IRC R802.4.3) — load path required"
      : "Valley upper end supported vertically: ridge beam, post or brace to a bearing wall (IRC R802.4.3)",
  );
  if (h.tribArea !== undefined)
    flags.push(`Tributary plan area entered (${fmt(h.tribArea, 1)} ft²) — unequal pitches: VERIFY plan angle and area`);
  if (h.windPressure && h.windPressure < 0) flags.push("Net uplift: tie the hip / valley to the plate and ridge");
  const assumptions = [...loadAssumptions(b.dead), ...design.assumptions];
  assumptions.push(
    fromDefault(
      "Hip / valley geometry",
      `Equal-pitch roof, 45° in plan: L_h = R√2 = ${fmt(g.planLength, 3)} ft; θ_h = tan⁻¹(${fmt(h.rise, 2)} / (12√2)) = ${fmt(g.thetaDeg, 2)}°; L_s = ${fmt(g.slopedSpan, 3)} ft`,
      "Method",
    ),
    fromDefault(
      "Jack-rafter loading",
      `Half of each jack carried by the ${h.type}; plan area A = ${h.tribArea === undefined ? "R² / 2 = " : ""}${fmt(g.tribArea, 2)} ft², triangular, b_max = 2A / L_h = ${fmt(g.bMax, 3)} ft; analysed along the slope, loads perpendicular to the member; self weight included`,
      "Method",
    ),
  );
  if (b.snow)
    assumptions.push(
      fromDefault(
        "Snow on hip / valley",
        `Governing uniform rafter case (${b.snow.rafterCase}); valley drifts not covered`,
        "ASCE 7 Ch. 7",
      ),
    );

  let alternatives: HipValleyResult["alternatives"];
  if (!ev.pass) {
    const found = firstPassing(candidateMaterials(h.material), (m) => evaluate(ctx, h, m));
    alternatives = { lightest: found.chosen ? materialCallout(found.chosen.candidate) : undefined };
  }

  const reactions: MemberReaction[] = design.reactions.map((rx, i) => {
    const byType = ev.vertical[i];
    let maxDown = -Infinity;
    let maxDownCombo = "";
    let minNet = Infinity;
    let minNetCombo = "";
    for (const row of design.combos) {
      let v = 0;
      for (const t of LOAD_TYPES) v += (row.combo.factors[t] ?? 0) * byType[t];
      if (v > maxDown) [maxDown, maxDownCombo] = [v, row.combo.label];
      if (v < minNet) [minNet, minNetCombo] = [v, row.combo.label];
    }
    return {
      support: i,
      name: i === 0 ? "Plate" : h.type === "hip" ? "Ridge end" : "Upper end",
      x: rx.x,
      byType,
      maxDown,
      maxDownCombo,
      minNet,
      minNetCombo,
    };
  });
  return {
    id: h.id,
    mark: h.mark,
    kind: "hipValley",
    title: h.type === "hip" ? "Hip rafter" : "Valley rafter",
    callout: materialCallout(h.material),
    pass: ev.pass,
    governing: ev.governing,
    checks: ev.checks,
    reactions,
    loadLines: b.lines,
    assumptions,
    flags,
    alternatives,
    input: h,
    design,
    geom: g,
    snow: b.snow,
    vertical: ev.vertical,
  };
}
