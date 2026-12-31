/**
 * B-# / H-# / RB-# — beams, headers and ridge beams in sawn lumber, built-up
 * plies, glulam or SCL (incl. multi-ply LVL). Loads are assembled from
 * tributary widths of dead-load assemblies, floor live, roof live (with the
 * ASCE 7 §4.8.2 reduction on the beam's tributary area when enabled), snow,
 * walls above and point / line loads — including reactions carried from other
 * members (load-path links). Design per NDS through the wood beam engine.
 */

import { memberLength, type BeamLoad } from "../analysis/beam";
import { fmt, fmtInFraction } from "../core/fmt";
import { fromDefault } from "../core/provenance";
import { fireBeam, type FireInput } from "../design/fire";
import { openingChecks, type MemberOpening } from "../design/openings";
import { plyConnection, type PlyConnectionInput } from "../design/plies";
import {
  designWoodBeam,
  governingCheck,
  type WoodBeamInput,
  type WoodBeamResult,
  type WoodMaterial,
} from "../design/wood";
import { firstPassing } from "../design/sizing";
import { GLULAM_WIDTHS, PSL_WIDTHS, SCL_DEPTHS, SCL_PLY_WIDTH, sawnSection } from "../data/sections";
import { assemblyDesignValue } from "../loads/dead";
import {
  extraToBeamLoads,
  ndsOf,
  resolveDeflection,
  type DeflectionInput,
  type DesignContext,
  type ExtraLoad,
  asce7Of,
} from "./common";
import { areaWallLoads, type AreaLoad, type WallAbove } from "./distributed";

export type { AreaLoad, WallAbove };
import { reactionsFrom } from "./joist";
import type { MemberReaction, MemberResultBase } from "./types";
import { LOAD_TYPES, loadVector } from "../core/loads";

export type BeamRole = "beam" | "header" | "ridge" | "flush" | "dropped" | "hip" | "valley" | "purlin";

export const ROLE_TITLE: Record<BeamRole, string> = {
  beam: "Beam",
  header: "Header",
  ridge: "Ridge beam",
  flush: "Flush beam",
  dropped: "Dropped beam",
  hip: "Hip beam",
  valley: "Valley beam",
  purlin: "Purlin beam",
};

export interface BeamInput {
  id: string;
  mark: string;
  description: string;
  role: BeamRole;
  material: WoodMaterial;
  spans: number[];
  leftCantilever?: number;
  rightCantilever?: number;
  /** sloped beam: rise in 12, up from the first end; the spans are horizontal */
  pitch?: number;
  area: AreaLoad[];
  walls: WallAbove[];
  extra: ExtraLoad[];
  bearing: number[];
  /** unbraced length of the top / bottom edge, ft (0 = continuously braced) */
  luTop: number;
  luBottom: number;
  deflection: DeflectionInput;
  Kcr?: number;
  selfWeight: boolean;
  wetService?: boolean;
  incised?: boolean;
  crOverride?: number;
  /** calculated fire resistance of the exposed beam (NDS Ch. 16) */
  fire?: FireInput;
  /** built-up members: fastening between the plies */
  plyConnection?: PlyConnectionInput;
  /** notches and bored holes */
  openings?: MemberOpening[];
  /** girder spliced over its supports: the span is designed simple; an extra interior reaction 2 × R × factor is reported */
  spliced?: { factor: number };
}

/** Interior support of a girder spliced over its supports: 2 × (larger end reaction) × continuity factor, per load type. */
export function splicedReaction(ends: MemberReaction[], factor: number, x: number): MemberReaction {
  const k = 2 * factor;
  const [a, b] = ends;
  const down = a.maxDown >= b.maxDown ? a : b;
  const up = a.minNet <= b.minNet ? a : b;
  return {
    support: ends.length,
    name: `Interior (spliced, 2 × R × ${fmt(factor, 2)})`,
    x,
    byType: loadVector(Object.fromEntries(LOAD_TYPES.map((t) => [t, k * Math.max(a.byType[t], b.byType[t])]))),
    maxDown: k * down.maxDown,
    maxDownCombo: down.maxDownCombo,
    minNet: k * up.minNet,
    minNetCombo: up.minNetCombo,
  };
}

export interface BeamResult extends MemberResultBase {
  kind: "beam";
  input: BeamInput;
  design: WoodBeamResult;
  /**
   * repeated point loads slid in 1 in. steps: `at` is the first load's place (ft) of the run printed (the one that
   * governs); M, V and each reaction and check at their worst, with the first load's place there
   */
  moving?: {
    spacing: number;
    at: number;
    runs: number;
    M: { value: number; at: number; combo: string };
    V: { value: number; at: number; combo: string };
    R: Array<{ name: string; value: number; at: number; combo: string }>;
    checks: Array<{ name: string; ratio: number; at: number }>;
  };
}

export function materialCallout(m: WoodMaterial): string {
  if (m.kind === "sawn") return `${m.plies > 1 ? `(${m.plies}) ` : ""}${m.size} ${m.species} ${m.grade}`;
  if (m.kind === "glulam") return `${fmtInFraction(m.b)} × ${fmtInFraction(m.d)} GLB ${m.combo}`;
  return `${m.plies > 1 ? `(${m.plies}) ` : ""}${fmtInFraction(m.plyWidth)} × ${fmtInFraction(m.d)} ${m.product}`;
}

function build(ctx: DesignContext, b: BeamInput) {
  const total = memberLength({ spans: b.spans, leftCantilever: b.leftCantilever, rightCantilever: b.rightCantilever });
  const { loads, lines } = areaWallLoads(ctx, b.area, b.walls, total);
  const ex = extraToBeamLoads(b.extra, total, ctx);
  loads.push(...ex.loads);
  lines.push(...ex.lines);
  return { total, loads, lines };
}

function woodInput(ctx: DesignContext, b: BeamInput, loads: BeamLoad[], material = b.material): WoodBeamInput {
  const lim = resolveDeflection(b.deflection);
  return {
    material,
    geometry: { spans: b.spans, leftCantilever: b.leftCantilever, rightCantilever: b.rightCantilever },
    loads,
    includeSelfWeight: b.selfWeight,
    conditions: { wetService: !!b.wetService, incised: !!b.incised, repetitive: false, flatUse: false },
    lu: { top: b.luTop, bottom: b.luBottom },
    bearingLengths: b.bearing,
    defl: { live: lim.live, total: lim.total },
    Kcr: b.Kcr ?? ctx.Kcr,
    crOverride: b.crOverride,
    cosSlope: b.pitch ? Math.cos(Math.atan(b.pitch / 12)) : undefined,
    SDS: ctx.SDS,
    nds: ndsOf(ctx),
    asce7: asce7Of(ctx),
  };
}

/** Candidate sections of the same material family, lightest first, for the FAIL alternative. */
export function candidateMaterials(m: WoodMaterial): WoodMaterial[] {
  const out: WoodMaterial[] = [];
  if (m.kind === "sawn") {
    const sizes = ["4x6", "4x8", "4x10", "4x12", "4x14", "6x8", "6x10", "6x12", "6x14", "8x10", "8x12"];
    for (const size of sizes) out.push({ ...m, size, plies: 1 });
    for (const plies of [2, 3, 4]) for (const size of ["2x8", "2x10", "2x12"]) out.push({ ...m, size, plies });
    const area = (x: WoodMaterial) =>
      x.kind === "sawn" ? sawnSection(x.size, x.plies).b * sawnSection(x.size, x.plies).d : 0;
    return out
      .filter((x) => !(x.kind === "sawn" && x.size === m.size && x.plies === m.plies))
      .sort((a, b) => area(a) - area(b));
  }
  if (m.kind === "scl") {
    const widths = m.product.startsWith("PSL")
      ? PSL_WIDTHS.map((w) => ({ plies: 1, plyWidth: w }))
      : [1, 2, 3, 4].map((p) => ({ plies: p, plyWidth: SCL_PLY_WIDTH }));
    for (const w of widths) for (const d of SCL_DEPTHS) out.push({ ...m, plies: w.plies, plyWidth: w.plyWidth, d });
    const area = (x: WoodMaterial) => (x.kind === "scl" ? x.plies * x.plyWidth * x.d : 0);
    return out
      .filter((x) => !(x.kind === "scl" && x.plies === m.plies && x.d === m.d && x.plyWidth === m.plyWidth))
      .sort((a, b) => area(a) - area(b));
  }
  for (const b of GLULAM_WIDTHS) for (let n = 4; n <= 16; n++) out.push({ ...m, b, d: n * 1.5 });
  const area = (x: WoodMaterial) => (x.kind === "glulam" ? x.b * x.d : 0);
  return out.filter((x) => !(x.kind === "glulam" && x.b === m.b && x.d === m.d)).sort((a, b) => area(a) - area(b));
}

/** Built-up sawn beam with no ply connection entered: 2 rows 16d common @ 12 in. from each face, top-loaded. */
export const DEFAULT_PLY_CONNECTION: PlyConnectionInput = {
  fastener: "nail",
  nail: "16d-common",
  rows: 2,
  spacing: 12,
  load: "top",
};

export function designBeam(ctx: DesignContext, input: BeamInput): BeamResult {
  const rep = input.extra.filter((e) => e.kind === "repeated");
  if (!rep.length) return designBeamAt(ctx, input);
  const sp = rep[0].spacing ?? 0;
  if (!(sp > 0) || rep.some((e) => e.spacing !== sp))
    throw new Error("Repeated point loads: give one spacing for all of them (one layout of trusses)");
  const total = memberLength({
    spans: input.spans,
    leftCantilever: input.leftCantilever,
    rightCantilever: input.rightCantilever,
  });
  const rest = input.extra.filter((e) => e.kind !== "repeated");
  // every repeated load slides together, the first one from x1 to x1 + spacing in 1 in. steps
  const runs = Array.from({ length: Math.round(sp) }, (_, i) => {
    const a = i / 12;
    const extra: ExtraLoad[] = [...rest];
    for (const e of rep)
      for (let x = (e.x1 ?? 0) + a; x <= (e.x2 ?? total) + 1e-9; x += sp / 12)
        extra.push({ kind: "point", type: e.type, label: e.label, P: e.P, x: Math.round(x * 1e6) / 1e6 });
    return { a: (rep[0].x1 ?? 0) + a, r: designBeamAt(ctx, { ...input, extra }) };
  });
  const top = <T>(f: (r: BeamResult) => T | undefined, v: (t: T) => number) => {
    let best: { a: number; t: T } | undefined;
    for (const { a, r } of runs) {
      const t = f(r);
      if (t !== undefined && (!best || v(t) > v(best.t))) best = { a, t };
    }
    return best!;
  };
  const base = top(
    (r) => r,
    (r) => r.governing.ratio,
  );
  const M = top(
    (r) => r.design.combos.reduce((x, c) => (Math.max(c.Mpos, -c.Mneg) > Math.max(x.Mpos, -x.Mneg) ? c : x)),
    (c) => Math.max(c.Mpos, -c.Mneg),
  );
  const V = top(
    (r) => r.design.combos.reduce((x, c) => (c.V > x.V ? c : x)),
    (c) => c.V,
  );
  // each check and each reaction at its worst place: the load path gets the largest reaction of each support
  const checks = base.t.checks.map((c) => {
    const w = top(
      (r) => r.checks.find((k) => k.name === c.name),
      (k) => k.ratio,
    );
    return { check: w.t, at: w.a };
  });
  const reactions = base.t.reactions.map((_, i) => {
    const dn = top(
      (r) => r.reactions[i],
      (x) => x.maxDown,
    );
    const up = top(
      (r) => r.reactions[i],
      (x) => -x.minNet,
    );
    return { ...dn.t, minNet: up.t.minNet, minNetCombo: up.t.minNetCombo, at: dn.a };
  });
  const all = checks.map((c) => c.check);
  const pass = all.every((c) => c.pass);
  return {
    ...base.t,
    pass,
    governing: governingCheck(all),
    checks: all,
    reactions: reactions.map(({ at: _, ...q }) => q),
    flags: [
      ...base.t.flags,
      `Repeated point loads at ${fmt(sp, 0)} in. o.c., slid along the beam in 1 in. steps (${runs.length} places); the sheet shows the governing place, the table the worst of each`,
    ],
    // shortcut: the lighter size suggested is sized at the governing place of this size only
    moving: {
      spacing: sp,
      at: base.a,
      runs: runs.length,
      M: { value: Math.max(M.t.Mpos, -M.t.Mneg), at: M.a, combo: M.t.combo.label },
      V: { value: V.t.V, at: V.a, combo: V.t.combo.label },
      R: reactions.map((q) => ({ name: q.name, value: q.maxDown, at: q.at, combo: q.maxDownCombo })),
      checks: checks.map((c) => ({ name: c.check.name, ratio: c.check.ratio, at: c.at })),
    },
  };
}

function designBeamAt(ctx: DesignContext, input: BeamInput): BeamResult {
  const b =
    !input.plyConnection && input.material.kind === "sawn" && input.material.plies > 1
      ? { ...input, plyConnection: DEFAULT_PLY_CONNECTION }
      : input;
  if (b.spliced && (b.spans.length !== 1 || b.leftCantilever || b.rightCantilever))
    throw new Error("Spliced over supports: enter one simple span (the longest) with no cantilevers");
  const built = build(ctx, b);
  const design = designWoodBeam(woodInput(ctx, b, built.loads));
  const flags: string[] = [];
  if (b.fire) {
    const gravity = design.combos.filter((r) => !r.combo.factors.W && !r.combo.factors.E);
    const M = Math.max(0, ...gravity.map((r) => Math.max(r.Mpos, -r.Mneg)));
    const fr = fireBeam(design.mat, b.fire, M, design.factors.leTop, design.factors.CV);
    design.checks.push(fr.check);
    design.assumptions.push(
      fromDefault(
        `Fire resistance ${fmt(b.fire.hours, 1)} h (NDS Ch. 16)`,
        fr.lines.join("; "),
        "NDS 16.2; Table 16.2.2",
      ),
    );
    design.pass = design.checks.every((c) => c.pass);
    design.governing = governingCheck(design.checks);
    if (b.material.kind === "glulam")
      flags.push(
        "Glulam exposed on 3 sides: one core lamination replaced by an outer tension lamination per NDS 16.2.1 — specify on the drawings",
      );
    if (b.material.kind === "sawn" && b.material.plies > 1)
      flags.push(
        "Fire design of built-up members: plies through-bolted or the residual section taken per ply — VERIFY",
      );
  }
  const plies = b.material.kind === "glulam" ? 1 : b.material.plies;
  if (plies > 1 && b.plyConnection) {
    const pc = plyConnection(design, design.mat, b.plyConnection);
    design.checks.push(...pc.checks);
    design.assumptions.push(
      fromDefault(
        "Ply connection",
        `${pc.callout}; ${pc.lines.join("; ")}${input.plyConnection ? "" : "; standard connection, top-loaded — enter the ply connection for side loads"}`,
        "NDS 12.3",
      ),
    );
    flags.push(
      `Plies fastened together with ${pc.callout}; concentrated side loads (hangers, girder trusses): through-bolt or fasten at each load per the manufacturer`,
    );
  } else if (plies > 1) flags.push("Built-up plies: fastening between plies not designed — enter the ply connection");
  if (b.openings?.length) {
    const op = openingChecks(design, b.openings);
    design.checks.push(...op.checks);
    for (const l of op.lines) design.assumptions.push(fromDefault("Notches and holes", l, "NDS 3.1.2, 3.4.3, 4.4.3"));
  }
  if (b.pitch)
    design.assumptions.push(
      fromDefault(
        "Sloped beam",
        `Slope ${fmt(b.pitch, 2)}:12 up from support A; analyzed on its horizontal projection (vertical loads and reactions), self weight and vertical deflection divided by cos θ = ${fmt(Math.cos(Math.atan(b.pitch / 12)), 3)}`,
        "statics",
      ),
    );
  design.pass = design.checks.every((c) => c.pass);
  design.governing = governingCheck(design.checks);
  if (b.material.kind === "scl") flags.push("SCL design values per manufacturer ESR — VERIFY");
  if (
    b.area.some(
      (a) =>
        a.dead?.assemblyId &&
        ctx.assemblies.find((x) => x.id === a.dead!.assemblyId) &&
        assemblyDesignValue(ctx.assemblies.find((x) => x.id === a.dead!.assemblyId)!) === 0,
    )
  )
    flags.push("Assembly with zero dead load referenced");
  let alternatives: BeamResult["alternatives"];
  if (!design.pass) {
    const found = firstPassing(candidateMaterials(b.material), (m) =>
      designWoodBeam(woodInput(ctx, b, built.loads, m)),
    );
    alternatives = { lightest: found.chosen ? materialCallout(found.chosen.candidate) : undefined };
  }
  return {
    id: b.id,
    mark: b.mark,
    kind: "beam",
    title: ROLE_TITLE[b.role],
    callout: materialCallout(b.material),
    pass: design.pass,
    governing: design.governing,
    checks: design.checks,
    reactions: b.spliced
      ? [...reactionsFrom(design), splicedReaction(reactionsFrom(design), b.spliced.factor, b.spans[0])]
      : reactionsFrom(design),
    loadLines: built.lines,
    assumptions: design.assumptions,
    flags,
    alternatives,
    input: b,
    design,
  };
}
