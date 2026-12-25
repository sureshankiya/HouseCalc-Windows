/**
 * STAIR-# — a straight flight of wood stairs between two floors or landings. The stringers are simple spans on
 * the horizontal run under the vertical loads of the treads (AWC DCA 6 commentary, stair stringers): a cut
 * stringer with the depth left under its notches, a solid one with its full depth. Treads of sawn lumber laid
 * flat are simple spans between the stringers, for the uniform load or the concentrated load of the live load
 * table, whichever is worse. Risers, treads and width are held to the IRC / CRC stair limits.
 */

import type { BeamLoad } from "../analysis/beam";
import { getCycle } from "../core/codes";
import { fmt, fmtFtIn, fmtInFraction } from "../core/fmt";
import { loadVector, LOAD_TYPES } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import type { Grade, Species } from "../data/sawn";
import { firstPassing } from "../design/sizing";
import {
  designWoodBeam,
  governingCheck,
  resolveWood,
  type Check,
  type WoodBeamInput,
  type WoodBeamResult,
  type WoodMaterial,
} from "../design/wood";
import {
  asce7Of,
  extraToBeamLoads,
  loadAssumptions,
  ndsOf,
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
import { reactionsFrom } from "./joist";
import type { MemberResultBase } from "./types";

export interface StairInput {
  id: string;
  mark: string;
  description: string;
  /** from floor to floor, or to a landing, ft */
  rise: number;
  risers: number;
  /** horizontal depth of a tread from nosing to nosing, in */
  treadDepth: number;
  /** ft */
  width: number;
  stringers: number;
  /** a stringer: sawn lumber or LVL / PSL / LSL */
  material: WoodMaterial;
  /** notched for the treads; else solid */
  cut: boolean;
  /** treads of sawn lumber laid flat, checked here */
  treads?: { species: Species; grade: Grade; size: string };
  /** treads and risers that are not checked here, as called out */
  finish: string;
  dead: DeadRef;
  live: LiveRef;
  /** on each stringer, x from its foot */
  extra: ExtraLoad[];
  /** at the foot and at the head, in */
  bearing: number[];
  deflection: DeflectionInput;
  Kcr?: number;
  wetService?: boolean;
  incised?: boolean;
}

/** IRC R311.7 (2021), R318.7 (2024): riser and rise of a flight at most, tread and width at least, in */
export const STAIR_LIMITS = { riser: 7.75, flight: 151, tread: 10, width: 36 } as const;
/** concentrated load on a tread, lb, on 2 in. x 2 in. (IRC Table R301.5 note c, IBC Table 1607.1) */
export const TREAD_LOAD = 300;

/** the fewest equal risers for a rise (ft) */
export const risersFor = (rise: number) => Math.max(2, Math.ceil((rise * 12) / STAIR_LIMITS.riser - 1e-6));

/** a flight in side view: the notches are right triangles of a riser and a tread; the top tread is a riser below the floor */
export function flight(m: Pick<StairInput, "rise" | "risers" | "treadDepth">) {
  const r = (m.rise * 12) / m.risers;
  const t = m.treadDepth;
  const pitch = Math.hypot(r, t);
  return {
    /** riser and tread, in */
    r,
    t,
    treads: m.risers - 1,
    /** horizontal length, ft */
    run: ((m.risers - 1) * t) / 12,
    /** along the slope from nosing to nosing, in */
    pitch,
    cos: t / pitch,
    /** depth of a notch square to the slope, in */
    notch: (r * t) / pitch,
  };
}

export interface StairResult extends MemberResultBase {
  kind: "stair";
  input: StairInput;
  /** the stringer with the most load */
  design: WoodBeamResult;
  /** the tread, for the worse of its two live loads */
  tread?: WoodBeamResult;
  flight: ReturnType<typeof flight>;
  /** depth of the stringer and the depth that carries, in */
  depth: number;
  throat: number;
  /** stringers centre to centre and the width of stair on one, ft */
  spacing: number;
  trib: number;
  wDead: number;
  wLive: number;
}

const SIZES = ["2x10", "2x12", "2x14"];

export function designStair(ctx: DesignContext, s: StairInput): StairResult {
  if (s.material.kind === "glulam") throw new Error("Stair stringers are sawn lumber, LVL, PSL or LSL");
  const nds = ndsOf(ctx);
  const cycle = getCycle(ctx.cycleId);
  const g = flight(s);
  const dead = resolveDead(ctx, s.dead);
  const live = resolveLive(ctx, s.live);
  const lim = resolveDeflection(s.deflection);
  const extra = extraToBeamLoads(s.extra, g.run, ctx);
  const conditions = { wetService: !!s.wetService, incised: !!s.incised };
  const common = { Kcr: s.Kcr ?? ctx.Kcr, SDS: ctx.SDS, nds, asce7: asce7Of(ctx) };

  const stringer = (material: WoodMaterial) => {
    const full = resolveWood(material, nds);
    const throat = s.cut ? full.d - g.notch : full.d;
    if (throat < 1)
      throw new Error(
        `${full.label}: a riser of ${fmt(g.r, 2)} in. and a tread of ${fmt(g.t, 2)} in. leave ${fmt(Math.max(0, throat), 2)} in. under the notches — use a deeper stringer`,
      );
    const spacing = (s.width - full.b / 12) / (s.stringers - 1);
    const trib = s.stringers > 2 ? spacing : s.width / 2;
    const loads: BeamLoad[] = [
      { type: "D", kind: "udl", x1: 0, x2: g.run, w1: dead.psf * trib, label: "Dead" },
      { type: "L", kind: "udl", x1: 0, x2: g.run, w1: live.psf * trib, label: live.label },
      ...extra.loads,
    ];
    const input: WoodBeamInput = {
      ...common,
      material,
      section: s.cut ? { b: full.b, d: throat } : undefined,
      geometry: { spans: [g.run] },
      loads,
      includeSelfWeight: true,
      conditions: { ...conditions, repetitive: s.stringers > 2 && spacing <= 2, flatUse: false },
      // the treads hold the top edge
      lu: { top: g.pitch / 12, bottom: 0 },
      bearingLengths: s.bearing,
      defl: { live: lim.live, total: lim.total },
      cosSlope: g.cos,
    };
    return { full, throat, spacing, trib, design: designWoodBeam(input) };
  };
  const st = stringer(s.material);
  const { full, throat, spacing, trib, design } = st;

  // the tread between two stringers: the uniform load on its own width, or the concentrated load at midspan
  let tread: WoodBeamResult | undefined;
  if (s.treads) {
    const material: WoodMaterial = { kind: "sawn", ...s.treads, plies: 1 };
    const board = resolveWood(material, nds);
    const cases: BeamLoad[] = [
      { type: "L", kind: "udl", x1: 0, x2: spacing, w1: (live.psf * board.d) / 12, label: live.label },
      { type: "L", kind: "point", x: spacing / 2, P: TREAD_LOAD, label: "Concentrated load on a tread" },
    ];
    tread = cases
      .map((l) =>
        designWoodBeam({
          ...common,
          material,
          section: { b: board.d, d: board.b },
          geometry: { spans: [spacing] },
          loads: [l],
          includeSelfWeight: true,
          conditions: { ...conditions, repetitive: false, flatUse: true },
          lu: { top: 0, bottom: 0 },
          bearingLengths: [full.b, full.b],
          defl: { live: 288, total: 240 },
        }),
      )
      .reduce((a, b) => (b.governing.ratio > a.governing.ratio ? b : a));
  }

  const code = `${cycle.california ? "CRC" : "IRC"} ${cycle.edition === "2024" ? "R318.7" : "R311.7"}`;
  const limit = (name: string, demand: number, capacity: number): Check => ({
    name: `${name} (${code})`,
    category: "detailing",
    demand,
    capacity,
    ratio: demand / capacity,
    pass: demand <= capacity + 1e-6,
    combo: "—",
    CD: 1,
    unit: "in",
  });
  const checks: Check[] = [
    ...design.checks,
    ...(tread?.checks ?? []).map((c) => ({ ...c, name: `Tread — ${c.name}` })),
    limit("Greatest riser height", g.r, STAIR_LIMITS.riser),
    limit("Least tread depth", STAIR_LIMITS.tread, g.t),
    limit("Least clear width", STAIR_LIMITS.width, s.width * 12),
    limit("Greatest rise of a flight", s.rise * 12, STAIR_LIMITS.flight),
  ];

  const line = (type: "D" | "L", label: string, psf: number, ref: string, verify?: boolean): LoadLine => ({
    type,
    label,
    expr: `${fmt(psf, 2)} psf × ${fmt(trib, 3)} ft`,
    value: psf * trib,
    unit: "plf",
    ref,
    verify,
  });
  const loadLines = [
    line("D", `Dead — ${dead.label}`, dead.psf, dead.ref),
    line("L", `Live — ${live.label}`, live.psf, live.ref, live.override),
    ...extra.lines,
  ];

  const guide = "AWC DCA 6 commentary, stair stringers";
  const assumptions: AssumptionEntry[] = [
    ...loadAssumptions(dead, live),
    ...design.assumptions,
    fromDefault("Stringer span", `Simple span on the horizontal run, ${fmtFtIn(g.run)}`, guide),
    ...(s.cut
      ? [
          fromDefault(
            "Cut stringers",
            `Designed with the ${fmt(throat, 2)} in. left under the notches of the ${fmt(full.d, 2)} in. depth over the whole span; size factor of the full piece`,
            guide,
          ),
        ]
      : []),
    fromDefault(
      "Width of stair on a stringer",
      s.stringers > 2
        ? `${fmt(trib, 2)} ft, the spacing of the stringers (treads taken as simple spans)`
        : `${fmt(trib, 2)} ft, half the width of the stair`,
      "statics",
    ),
    ...(s.stringers > 2 && spacing <= 2 && full.kind === "sawn"
      ? [
          fromDefault(
            "Repetitive members",
            "C_r = 1.15: three stringers or more at 24 in. or less, joined by the treads and risers",
            "NDS 4.3.9",
          ),
        ]
      : []),
    fromDefault(
      "Concentrated load",
      `${TREAD_LOAD} lb on 2 in. × 2 in. applies to a tread, not together with the uniform load; the stringers carry the uniform load`,
      "IRC Table R301.5 note c",
    ),
    ...(s.treads ? [] : [fromDefault("Treads and risers", `${s.finish}: not checked here`, "as called out")]),
  ];

  const flags: string[] = [];
  if (s.cut && s.material.kind === "scl")
    flags.push(`${full.label}: notch the stringers only as the manufacturer's evaluation report allows`);
  if (s.cut && s.stringers < 3) flags.push("Cut stringers: AWC DCA 6 asks for three or more");
  if (full.kind === "sawn" && full.d < 11) flags.push("AWC DCA 6 asks for stringers of 2x12 or larger");

  const pass = checks.every((c) => c.pass);
  const { material } = s;
  // the stair limits do not depend on the stringer: a size is offered only where one is the way out
  const other = !design.pass && material.kind === "sawn";
  return {
    id: s.id,
    mark: s.mark,
    kind: "stair",
    title: "Stair flight",
    callout: `(${s.stringers}) ${full.label} ${s.cut ? "cut" : "solid"} stringers @ ${fmtInFraction(spacing * 12)} in. o.c., ${s.risers} risers @ ${fmtInFraction(g.r)} in., ${g.treads} treads @ ${fmtInFraction(g.t)} in.`,
    pass,
    // a limit of the stair that is met does not govern its members
    governing: governingCheck(checks.filter((c) => c.category !== "detailing" || !c.pass)),
    checks,
    reactions: reactionsFrom(design).map((r) => ({
      ...r,
      name: r.support ? "Head" : "Foot",
      // the whole flight over its width: the area loads once, the weight and the extra loads of every stringer
      perFoot: loadVector(
        Object.fromEntries(
          LOAD_TYPES.map((t) => {
            const area = ((t === "D" ? dead.psf : t === "L" ? live.psf : 0) * g.run) / 2;
            return [t, area + ((r.byType[t] - area * trib) * s.stringers) / s.width];
          }),
        ),
      ),
    })),
    loadLines,
    assumptions,
    flags,
    alternatives: other
      ? {
          lightest: firstPassing(
            SIZES.filter((x) => x !== material.size),
            (size) => stringer({ ...material, size }).design,
          ).chosen?.candidate,
        }
      : undefined,
    input: s,
    design,
    tread,
    flight: g,
    depth: full.d,
    throat,
    spacing,
    trib,
    wDead: dead.psf * trib,
    wLive: live.psf * trib,
  };
}
