/**
 * Shared pieces of the member modules: the project design context, resolution
 * of area loads (dead assemblies, live uses, roof live, snow) into member line
 * loads, and the printed load lines used on every member sheet.
 */

import type { BeamLoad } from "../analysis/beam";
import { getCycle, type CycleId } from "../core/codes";
import { fmt } from "../core/fmt";
import type { LoadType } from "../core/loads";
import { fromDefault, fromOverride, type AssumptionEntry } from "../core/provenance";
import { assemblyDesignValue, type DeadAssembly } from "../loads/dead";
import { deflectionLimits, type DeflectionPreset } from "../loads/deflection";
import { liveDef, liveLoad, roofLiveReduction, type LiveBasis, type LiveUse } from "../loads/live";
import {
  meanUplift,
  MONO_WIND_AT,
  monoWindAt,
  ROOF_WIND_AT,
  roofWind,
  type RoofWind,
  type RoofWindAt,
} from "../loads/wind";
import {
  snowDrift,
  snowLoads,
  type Asce7Edition,
  type DriftCase,
  type RiskCategory,
  type SnowResult,
} from "../loads/snow";

/** Site snow parameters; slope and eave-to-ridge distance come from each member. */
export interface SiteSnow {
  pg: number;
  Ce: number;
  Ct: number;
  Is: number;
  slippery: boolean;
  /** ASCE 7-22 winter wind parameter W2 (drifts) */
  W2?: number;
  /** Risk Category (ASCE 7-22 minimum snow load) */
  RC?: RiskCategory;
  /** source of p_g (ASCE Hazard Tool, value, date) */
  pgSource?: string;
}

export interface DesignContext {
  cycleId: CycleId;
  liveBasis: LiveBasis;
  assemblies: DeadAssembly[];
  roofLive: { L0: number; reduce: boolean };
  snow: SiteSnow;
  /** default creep factor for total deflection */
  Kcr: number;
  SDS: number;
  /** site wind for components and cladding (from the lateral criteria), when set up */
  /** site C&C wind: q_h, q_h K_d (qEff) at the mean roof height h, roof angle, internal pressure GCpi */
  windCC?: {
    qEff: number;
    q?: number;
    Kz?: number;
    thetaDeg: number;
    h: number;
    expr: string;
    GCpi?: number;
    /** edge zone width a from the plan dimensions, ft (absent: 0.4h) */
    a?: number;
  };
  /** concrete for anchorage (from the foundation criteria) */
  concrete?: { fc: number; fy: number };
  /** project hardware list (connectors, hold-downs) */
  hardware?: import("../data/hardware").HardwareItem[];
}

export const ndsOf = (ctx: DesignContext) => getCycle(ctx.cycleId).nds;
export const asce7Of = (ctx: DesignContext): Asce7Edition => getCycle(ctx.cycleId).asce7;

/** Printed load build-up line, e.g. "Dead — RD1 Roof: 15.00 psf × 1.333 ft = 20.00 plf". */
export interface LoadLine {
  type: LoadType;
  label: string;
  expr: string;
  value: number;
  unit: "plf" | "lb" | "psf" | "lb-ft";
  ref?: string;
  verify?: boolean;
}

export interface DeadRef {
  assemblyId?: string;
  /** direct psf, used when no assembly is referenced (flagged as user entry) */
  psf?: number;
  /** area basis of a direct psf entry (assemblies carry their own basis) */
  basis?: "sloped" | "horizontal";
}

export interface LiveRef {
  use?: LiveUse;
  psf?: number;
}

/**
 * Dead load of an assembly or a direct psf entry. A direct entry takes the
 * basis it states, else the member's default: roof members default to the
 * sloped surface, floors and ceilings to plan area.
 */
export function resolveDead(
  ctx: DesignContext,
  ref: DeadRef,
  defaultBasis: "sloped" | "horizontal" = "horizontal",
): { psf: number; label: string; basis: "sloped" | "horizontal" | "wall"; ref: string } {
  if (ref.assemblyId) {
    const a = ctx.assemblies.find((x) => x.id === ref.assemblyId);
    if (!a) throw new Error(`Dead-load assembly ${ref.assemblyId} not found`);
    return {
      psf: assemblyDesignValue(a),
      label: `${a.id} ${a.name}`,
      basis: a.basis,
      ref: "Loads sheet, ASCE 7 Table C3.1-1a",
    };
  }
  const basis = ref.basis ?? defaultBasis;
  return {
    psf: ref.psf ?? 0,
    label: `Dead load (entered, per ft² of ${basis === "sloped" ? "roof surface" : "plan area"})`,
    basis,
    ref: "Entered by engineer",
  };
}

export function resolveLive(
  ctx: DesignContext,
  ref: LiveRef,
): { psf: number; label: string; ref: string; roof: boolean; override: boolean } {
  if (ref.use) {
    const l = liveLoad(ref.use, ctx.liveBasis, getCycle(ctx.cycleId));
    const roof = !!liveDef(ref.use).roof;
    if (ref.psf !== undefined && ref.psf !== l.psf)
      return { psf: ref.psf, label: l.label, ref: l.ref, roof, override: true };
    return { psf: l.psf, label: l.label, ref: l.ref, roof, override: false };
  }
  return { psf: ref.psf ?? 0, label: "Live load (entered)", ref: "Entered by engineer", roof: false, override: false };
}

/** Roof live load for a member with tributary area At (ft²) on a roof of the given rise (in/ft). */
export function resolveRoofLive(
  ctx: DesignContext,
  At: number,
  rise: number,
): { psf: number; expr: string; ref: string } {
  const L0 = ctx.roofLive.L0;
  if (!ctx.roofLive.reduce)
    return { psf: L0, expr: `L0 = ${fmt(L0, 1)} psf (no reduction taken)`, ref: "ASCE 7 §4.8; IBC Table 1607.1" };
  const r = roofLiveReduction(L0, At, rise);
  return {
    psf: r.Lr,
    expr: `Lr = L0 R1 R2 = ${fmt(L0, 1)} × ${fmt(r.R1, 3)} × ${fmt(r.R2, 3)} = ${fmt(L0 * r.R1 * r.R2, 2)} psf${r.bounded === "min" ? " → 12 psf minimum" : ""} (At = ${fmt(At, 0)} ft², F = ${fmt(rise, 2)})`,
    ref: r.ref,
  };
}

export function resolveSnow(ctx: DesignContext, rise: number, W: number, gable: boolean): SnowResult {
  return snowLoads({
    edition: asce7Of(ctx),
    pg: ctx.snow.pg,
    Ce: ctx.snow.Ce,
    Ct: ctx.snow.Ct,
    Is: ctx.snow.Is,
    rise,
    slippery: ctx.snow.slippery,
    W,
    gable,
    W2: ctx.snow.W2,
    RC: ctx.snow.RC,
    pgSource: ctx.snow.pgSource,
  });
}

/** C&C wind of a rafter or truss (half a truss: run to mid-span) from the site wind, and its printed basis. */
export function resolveRoofWind(
  ctx: DesignContext,
  at: RoofWindAt,
  o: { thetaDeg: number; L: number; spacing: number; run: number; overhang: number; mono?: boolean },
): { wind: RoofWind; entry: AssumptionEntry } {
  const site = ctx.windCC;
  if (!site) throw new Error("Wind C&C pressure requested but site wind is not set up");
  const A = o.L * Math.max(o.spacing, o.L / 3);
  const wind = roofWind(site, asce7Of(ctx), at, { ...o, A });
  const where = o.mono ? MONO_WIND_AT[monoWindAt(at)] : ROOF_WIND_AT[at];
  const zones = [...new Set(wind.up.map((k) => `${k.zone}${k.overhang ? " overhang" : ""} ${fmt(k.GCp, 2)}`))];
  return {
    wind,
    entry: fromDefault(
      "Roof wind (C&C)",
      `${wind.figure}, ${where.toLowerCase()}; θ = ${fmt(o.thetaDeg, 1)}°, A = ${fmt(o.L, 2)} × max(${fmt(o.spacing, 2)}, ${fmt(o.L / 3, 2)}) = ${fmt(A, 1)} ft², edge zones ${fmt(wind.width, 1)} ft${wind.topWidth === wind.width ? "" : ` (high edge ${fmt(wind.topWidth, 1)} ft)`} wide; q_h K_d = ${fmt(site.qEff, 2)} psf, GCpi ±${fmt(wind.GCpi, 2)}; GCp by zone: ${zones.join(", ")}${wind.soffit ? ` (overhang: the roof zone plus wall GCp ${fmt(wind.soffit, 2)} on the underside)` : ""}; downward +${fmt(wind.down.GCp, 2)} (${fmt(wind.down.p, 1)} psf); min. 16 psf (§30.2.2); edge zones loaded together`,
      `${asce7Of(ctx)} §30.3`,
    ),
  };
}

/** Printed wind lines by zone: x in ft from the edge of the overhang, along the slope for a rafter (cos θ given). */
export function roofWindLines(w: RoofWind, trib: number, cos = 1, where = ""): LoadLine[] {
  const ref = "ASCE 7 Ch. 30";
  return [
    ...w.up.map((k): LoadLine => ({
      type: "W",
      label: `Wind uplift (strength), zone ${k.zone}${k.overhang ? " overhang" : ""}: GCp ${fmt(k.GCp, 2)}, GCpi +${fmt(w.GCpi, 2)}`,
      expr: `${fmt(k.p, 2)} psf × ${fmt(trib, 3)} ft from ${fmt(k.x1 / cos, 2)} ft to ${fmt(k.x2 / cos, 2)} ft${where}`,
      value: -k.p * trib,
      unit: "plf",
      ref,
    })),
    {
      type: "W",
      label: `Wind downward (strength), all zones: GCp +${fmt(w.down.GCp, 2)}, GCpi −${fmt(w.GCpi, 2)}`,
      expr: `${fmt(w.down.p, 2)} psf × ${fmt(trib, 3)} ft`,
      value: w.down.p * trib,
      unit: "plf",
      ref,
    },
  ];
}

/**
 * Computed wind on a symmetric truss, plf of horizontal projection: a pressure normal to the slope has the vertical
 * component p per ft² of plan, and the horizontal parts of the two slopes balance.
 */
export function trussWind(
  ctx: DesignContext,
  at: RoofWindAt,
  o: { thetaDeg: number; span: number; spacing: number; overhang: number },
) {
  const { span, spacing, overhang: oh } = o;
  const { wind, entry } = resolveRoofWind(ctx, at, { ...o, L: span, run: span / 2 });
  // both slopes, x from the left bearing
  const both = {
    ...wind,
    up: [
      ...wind.up.map((k) => ({ ...k, x1: k.x1 - oh, x2: k.x2 - oh })),
      ...wind.up.map((k) => ({ ...k, x1: span + oh - k.x2, x2: span + oh - k.x1 })),
    ],
  };
  return {
    entry,
    lines: roofWindLines(wind, spacing, 1, " (each side, from the eave edge)"),
    /** mean uplift over x ± h */
    up: (x: number, h: number) => meanUplift(both, x - h, x + h) * spacing,
    down: wind.down.p * spacing,
  };
}

/** A user-entered load on a member (line or point), by load type. */
export interface ExtraLoad {
  /** repeated: P at every `spacing` in. from x1 to x2, slid along a beam to its worst place (beams only) */
  kind: "line" | "point" | "drift" | "repeated";
  type: LoadType;
  label: string;
  /** line: plf over x1..x2 (ft), from w to w2 when it varies; point: lb at x (ft) */
  w?: number;
  w2?: number;
  x1?: number;
  x2?: number;
  P?: number;
  x?: number;
  /** point: the length it already acts over (come down a masonry or concrete wall), ft */
  over?: number;
  /** load-path link: reaction of another member's support carried here */
  source?: { memberId: string; support: number };
  /** line link: spacing of the members above that make it up (trusses, joists, rafters), in */
  spacing?: number;
  /** kind "drift": snow drift peak at x, tapering toward `dir` */
  drift?: {
    case: DriftCase;
    luUpper: number;
    luLower?: number;
    hr: number;
    rise: number;
    trib: number;
    dir: "right" | "left";
  };
}

export function extraToBeamLoads(
  extra: ExtraLoad[],
  total: number,
  ctx?: DesignContext,
): { loads: BeamLoad[]; lines: LoadLine[] } {
  const loads: BeamLoad[] = [];
  const lines: LoadLine[] = [];
  for (const e of extra) {
    if (e.kind === "repeated") throw new Error(`${e.label}: a repeated point load is for beams and headers only`);
    if (e.kind === "drift") {
      if (!ctx || !e.drift) throw new Error(`Snow drift load "${e.label}" is not supported on this member`);
      const d = e.drift;
      const ps = resolveSnow(ctx, d.rise, 0, false).ps;
      const r = snowDrift({
        edition: asce7Of(ctx),
        pg: ctx.snow.pg,
        ps,
        W2: ctx.snow.W2,
        Is: ctx.snow.Is,
        case: d.case,
        luUpper: d.luUpper,
        luLower: d.luLower,
        hr: d.hr,
      });
      const x0 = e.x ?? 0;
      const peak = r.pd * d.trib;
      const toe = d.dir === "right" ? x0 + r.w : x0 - r.w;
      // linear from peak at x0 to 0 at the toe, clipped to the member
      const at = (x: number) => (r.w > 0 ? peak * Math.max(1 - Math.abs(x - x0) / r.w, 0) : 0);
      const a = Math.min(Math.max(Math.min(x0, toe), 0), total);
      const b = Math.min(Math.max(Math.max(x0, toe), 0), total);
      if (r.required && b > a && peak > 0)
        loads.push({ type: "S", kind: "linear", x1: a, x2: b, w1: at(a), w2: at(b), label: e.label });
      lines.push({
        type: "S",
        label: `${e.label} — snow drift (${d.case === "step" ? "roof step" : "parapet / projection"}): ${r.lines.join("; ")}`,
        expr: r.required
          ? `${fmt(r.pd, 1)} psf × ${fmt(d.trib, 3)} ft = ${fmt(peak, 1)} plf at ${fmt(x0, 2)} ft to 0 at ${fmt(toe, 2)} ft (w = ${fmt(r.w, 2)} ft)`
          : "no drift surcharge",
        value: r.required ? peak : 0,
        unit: "plf",
        ref: r.ref,
        verify: asce7Of(ctx) === "ASCE 7-22" && ctx.snow.W2 === undefined,
      });
      continue;
    }
    if (e.kind === "line") {
      const x1 = e.x1 ?? 0;
      const x2 = e.x2 ?? total;
      const w = e.w ?? 0;
      const w2 = e.w2 ?? w;
      const varies = w2 !== w;
      loads.push(
        varies
          ? { type: e.type, kind: "linear", x1, x2, w1: w, w2, label: e.label }
          : { type: e.type, kind: "udl", x1, x2, w1: w, label: e.label },
      );
      lines.push({
        type: e.type,
        label: e.label,
        expr: varies
          ? `${fmt(w, 1)} plf at ${fmt(x1, 2)} ft to ${fmt(w2, 1)} plf at ${fmt(x2, 2)} ft`
          : `${fmt(w, 1)} plf from ${fmt(x1, 2)} ft to ${fmt(x2, 2)} ft`,
        value: Math.abs(w2) > Math.abs(w) ? w2 : w,
        unit: "plf",
      });
    } else {
      loads.push({ type: e.type, kind: "point", x: e.x ?? 0, P: e.P ?? 0, label: e.label });
      lines.push({
        type: e.type,
        label: e.label,
        expr: `${fmt(e.P ?? 0, 0)} lb at ${fmt(e.x ?? 0, 2)} ft`,
        value: e.P ?? 0,
        unit: "lb",
      });
    }
  }
  return { loads, lines };
}

export interface DeflectionInput {
  preset: DeflectionPreset;
  live?: number;
  total?: number;
}

export function resolveDeflection(d: DeflectionInput) {
  return deflectionLimits(d.preset, d.preset === "custom" ? { live: d.live ?? 360, total: d.total ?? 240 } : undefined);
}

/** Assumption entries for loads that came from defaults, overrides or direct entry. */
export function loadAssumptions(
  dead: ReturnType<typeof resolveDead>,
  live?: ReturnType<typeof resolveLive>,
): AssumptionEntry[] {
  const out: AssumptionEntry[] = [];
  if (dead.ref === "Entered by engineer")
    out.push(fromDefault("Dead load", `${fmt(dead.psf, 1)} psf entered directly`, "engineer"));
  if (live?.override) out.push(fromOverride("Live load", `${fmt(live.psf, 1)} psf`, `${live.label} per ${live.ref}`));
  return out;
}
