/**
 * Wind and seismic in the 3D frame.
 *
 * The force of every placed shear wall is the one its design has (Lateral tab: flexible, rigid, envelope or
 * semi-rigid distribution). In the frame the wall is its overturning: V h / b up at one end and down at the other, half
 * at its top and half at its base (the end displacement of a chord loaded along its height by the panel shear), one load
 * case per direction, strength level (seismic ρ Q_E). The members under it carry these forces down to the footings.
 *
 *  - combinations: ASCE 7 §2.4.1 wind and §2.4.5 seismic, both ways along X and Y; with shear walls at an angle also
 *    100 % + 30 % (seismic, §12.5.3.1) and 75 % + 75 % (wind, Fig. 27.3-8 Case 3), as in the wall design;
 *  - beams, posts and pads under a wall are designed again by their own design with these forces added; beams and posts
 *    take the seismic part with the overstrength factor (§12.3.3.3, elements supporting discontinuous walls).
 */

import type { ElementForces } from "@/engine/analysis/frame3d";
import {
  asdCombinations,
  relevantCombinations,
  strengthCombinations,
  type ComboKind,
  type Combination,
} from "@/engine/core/combos";
import { fmt } from "@/engine/core/fmt";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { asce7Of, type ExtraLoad } from "@/engine/members/common";
import type { ShearWallResult } from "@/engine/members/shearWall";
import { designProject, type AnyResult, type ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project, ShearWallSpec } from "@/engine/project/schema";
import { along } from "@/engine/project/skew";
import type { FrameModel, FrameResult } from "./frameModel";
import { BEAMS } from "./kinds";
import { hostOf, type Inst } from "./loadPath";

export type LateralCase = "WX" | "WY" | "EX" | "EY";
/** what the soil takes back in one combination where a footing on springs lifts (frameSoil.ts) */
export type LiftCase = `~${number}`;
/** the roof wind pushing down: W with the downward pressure in place of the uplift */
export const DOWN_CASE = "Wd";
export type CaseId = LoadType | typeof DOWN_CASE | LateralCase | LiftCase;
export type CaseVector = Record<CaseId, number>;
export const LATERAL_CASES: LateralCase[] = ["WX", "WY", "EX", "EY"];
export const CASE_IDS: CaseId[] = [...LOAD_TYPES, DOWN_CASE, ...LATERAL_CASES];
export const CASE_NAME: Record<CaseId, string> = {
  D: "Dead",
  L: "Live",
  Lr: "Roof live",
  S: "Snow",
  W: "Wind on members, the roof wind as uplift",
  Wd: "Wind on members, the roof wind pushing down",
  E: "Seismic loads entered on members",
  WX: "Wind along X on the shear walls",
  WY: "Wind along Y on the shear walls",
  EX: "Seismic along X on the shear walls",
  EY: "Seismic along Y on the shear walls",
};

export interface FrameCombo extends Omit<Combination, "factors"> {
  factors: Partial<Record<CaseId, number>>;
}
export const combineCases = (v: CaseVector, c: FrameCombo): number =>
  Object.entries(c.factors).reduce((s, [t, f]) => s + (f ?? 0) * (v[t as CaseId] ?? 0), 0);
/** values by case, from the index of each solved case */
export const vectorOf = (ix: Map<CaseId, number>, f: (i: number, t: CaseId) => number): CaseVector =>
  Object.fromEntries([...CASE_IDS.map((t) => [t, 0]), ...[...ix].map(([t, i]) => [t, f(i, t)])]) as CaseVector;
export const isLateral = (c: FrameCombo): boolean =>
  Object.keys(c.factors).some(
    (t) => t === "W" || t === "E" || t === DOWN_CASE || LATERAL_CASES.includes(t as LateralCase),
  );

type Way = Partial<Record<LoadType | typeof DOWN_CASE | LateralCase, number>>;
/** the ways wind or seismic acts: ± along each direction, and together where walls stand at an angle */
function waysOf(t: "W" | "E", has: (c: CaseId) => boolean, both: boolean): Way[] {
  const [x, y] = [`${t}X`, `${t}Y`] as LateralCase[];
  const one = [x, y].filter(has).flatMap((c): Way[] => [{ [c]: 1 }, { [c]: -1 }]);
  if (!both || !has(x) || !has(y)) return one;
  const pair = (a: number, b: number): Way[] =>
    [1, -1].flatMap((i) => [1, -1].map((j): Way => ({ [x]: i * a, [y]: j * b })));
  return t === "E" ? [...pair(1, 0.3), ...pair(0.3, 1)] : [...one, ...pair(0.75, 0.75)];
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);
const term = (f: number, t: string) => `${Math.abs(f) === 1 ? "" : num(Math.abs(f))}${t}`;
const sum = (w: [string, number][]) =>
  w.map(([t, f], i) => `${i ? (f < 0 ? " - " : " + ") : f < 0 ? "-" : ""}${term(f, t)}`).join("");

/** ASD (or strength) combinations of the cases in the frame; wind and seismic each way */
export function frameCombos(
  ctx: ProjectDesign["ctx"],
  cases: string[],
  both: boolean,
  kind: ComboKind = "ASD",
): FrameCombo[] {
  const has = (t: string) => cases.includes(t);
  const any = (t: "W" | "E") => [t, `${t}X`, `${t}Y`].some(has);
  const base = relevantCombinations(
    (kind === "ASD" ? asdCombinations : strengthCombinations)({
      asce7: asce7Of(ctx),
      SDS: ctx.SDS,
      includeWind: any("W"),
      includeSeismic: any("E"),
    }),
    { ...Object.fromEntries(cases.map((c) => [c, true])), W: any("W"), E: any("E") },
  );
  // the gravity part with the loads that the frame has
  const restOf = (c: (typeof base)[number]) =>
    (["D", "L", "Lr", "S"] as const).flatMap((x): [CaseId, number][] =>
      c.factors[x] && (has(x) || x === "D") ? [[x, c.factors[x]!]] : [],
    );
  return base.flatMap((c): FrameCombo[] => {
    const t = c.factors.W ? "W" : c.factors.E ? "E" : undefined;
    const rest = restOf(c);
    if (!t) {
      if (rest.length === Object.keys(c.factors).length) return [c];
      // a load the frame does not have leaves the combination; what is left counts unless another one has more of it
      const less = base.some((b) => {
        const q = b.factors.W || b.factors.E || b === c ? [] : restOf(b);
        return q.length === rest.length && q.every(([x, f], i) => x === rest[i][0] && f >= rest[i][1]);
      });
      return less ? [] : [{ ...c, label: sum(rest), factors: Object.fromEntries(rest) }];
    }
    const a = c.factors[t]!;
    const ways = waysOf(t, has, both);
    const own: Way[] = (t === "W" ? ["W", DOWN_CASE] : [t]).filter(has).map((x) => ({ [x]: 1 }));
    const all = (own.length ? own : [{}]).flatMap((o) =>
      (ways.length ? ways : [{}]).map((way): Way => ({ ...o, ...way })),
    );
    return all.map((way) => {
      const lat = Object.entries(way) as [CaseId, number][];
      const [t1, f1] = lat[0];
      const act = lat.length > 1 ? ` + ${num(a)}(${sum(lat)})` : ` ${f1 < 0 ? "-" : "+"} ${term(a, t1)}`;
      return {
        ...c,
        id: `${c.id} ${sum(lat)}`,
        label: sum(rest) + act,
        factors: Object.fromEntries([...rest, ...lat.map(([x, f]) => [x, Math.round(a * f * 1e6) / 1e6])]),
      };
    });
  });
}

/** a placed shear wall as the frame loads it */
export interface FrameShearWall {
  memberId: string;
  mark: string;
  k: number;
  lineId: string;
  storyId: string;
  /** the wall in the frame: itself, or the bearing wall it is drawn in, and its ends along it, ft */
  host: Inst;
  a: [number, number];
  b: [number, number];
  /** height of the force above the base, ft: the wall, and the floor depth down to the shear wall under it */
  h: number;
  /** perforated wall: C_o ΣL_i in place of the length between its ends (SDPWS Eq. 4.3-8) */
  arm?: number;
  /** force along the wall by case, lb, strength level (seismic ρ Q_E) */
  V: Partial<Record<LateralCase, number>>;
}

const shearResult = (d: ProjectDesign, id: string): ShearWallResult | undefined => {
  const r = d.outcomes.get(id)?.result;
  return r?.kind === "shearWall" ? (r as ShearWallResult) : undefined;
};

/** the placed shear walls with a design, and the force the design gives each by direction */
export function frameShearWalls(p: Project, design: ProjectDesign, every: Inst[]): FrameShearWall[] {
  if (!p.lateral?.enabled || !design.lateral) return [];
  const lines = new Map(design.lateral.lines.map((l) => [l.line.id, l.line]));
  const story = new Map(p.lateral.stories.map((s) => [s.id, s]));
  // the floor between two stacked walls: the force of the upper one comes down through it
  const depth = new Map<string, number>();
  for (const m of p.members)
    if (m.kind === "shearWall" && m.upliftFrom)
      depth.set(m.upliftFrom, Math.max(0, (story.get(lines.get(m.lineId)?.storyId ?? "")?.height ?? 0) - m.h));
  return every.flatMap((i): FrameShearWall[] => {
    if (i.m.kind !== "shearWall") return [];
    const m = i.m as ShearWallSpec;
    const r = shearResult(design, m.id);
    const line = lines.get(m.lineId);
    if (!r || !line) return [];
    const d = r.demand;
    const V: FrameShearWall["V"] = {};
    // a wall at an angle: each direction by itself; from a rigid diaphragm the two are already together
    const parts = d.skew && !d.skew.spring ? d.skew.lines : [{ dir: line.dir, Eh: d.Eh, W: d.W }];
    for (const q of parts) {
      if (q.Eh > 0) V[`E${q.dir}`] = (V[`E${q.dir}`] ?? 0) + q.Eh;
      if (q.W > 0) V[`W${q.dir}`] = (V[`W${q.dir}`] ?? 0) + q.W;
    }
    return [
      {
        memberId: m.id,
        mark: m.mark,
        k: i.k,
        lineId: m.lineId,
        storyId: line.storyId,
        host: hostOf(i, every)?.wall ?? i,
        a: i.a,
        b: i.b,
        h: r.input.h + (depth.get(m.id) ?? 0),
        ...(r.psw ? { arm: r.psw.Co * r.psw.sumLadj } : {}),
        V,
      },
    ];
  });
}

/** a shear wall placed in the frame: its element line, end stations and base nodes */
export interface PlacedShear extends FrameShearWall {
  key: string;
  s0: number;
  s1: number;
  /** base nodes of the ends s0 and s1 */
  base: [number, number];
  /** chord force by case, lb, + down at s1 and up at s0 */
  P: Partial<Record<LateralCase, number>>;
}

// ===================================== results =====================================

export interface WallCheck {
  wall: PlacedShear;
  line: string;
  story: string;
  /** what its two ends stand on, and whether that is a footing, beam or post (not another wall) */
  on: string;
  carried: boolean;
  /** hold-down force (net uplift at the end), ASD: wall design and frame */
  T: { design: number; frame: number; combo: string; capacity?: number };
  /** drift with the movement of what is under the wall, in: seismic C_d δ_xe / I_e, and service wind */
  drift: { base: number; seismic: number; allow: number; wind: number; allowWind: number };
  pass: boolean;
}

export interface MemberCheck {
  memberId: string;
  mark: string;
  k: number;
  kind: MemberSpec["kind"];
  /** D/C of the member design without the frame's wind and seismic forces */
  dc0: number;
  /** its worst check in the wind and seismic combinations */
  worst?: { name: string; demand: number; capacity: number; unit: string; combo: string; ratio: number };
  /** the forces of that check: "-EX", "0.75WX + 0.75WY"; seismic of beams and posts × Ω0 / ρ */
  way: string;
  loads: ExtraLoad[];
  /** largest net uplift at a support, ASD, lb (seismic without Ω0) */
  uplift: number;
  upliftCombo: string;
  pass: boolean;
  error?: string;
}

export interface StoryShear {
  story: string;
  dir: "X" | "Y";
  /** strength level, lb: the story shear of the lateral analysis, and on the placed shear walls */
  E: number;
  onE: number;
  W: number;
  onW: number;
}

export interface FrameLateral {
  walls: WallCheck[];
  members: MemberCheck[];
  stories: StoryShear[];
  /** by case: overturning of the walls Σ V h and moment of the frame's reactions about the base, lb-ft */
  overturning: { case: LateralCase; M: number; R: number }[];
  /** Ω0 / ρ applied to the seismic forces of beams and posts */
  omega: number;
  Omega0: number;
  rho: number;
}

/** below this (lb, strength level) a member does not take part in the overturning */
const SMALL = 250;

const extrasOf = (m: MemberSpec) => ("extra" in m ? (m.extra as ExtraLoad[]) : []);

/** the member designed again with loads added; its own entries and linked loads stay */
function redesign(p: Project, m: MemberSpec, linked: ExtraLoad[], add: ExtraLoad[]): AnyResult {
  const out = (q: Project) => designProject(q).outcomes.get(m.id)!;
  const extra = [...extrasOf(m), ...linked, ...add];
  const alone = out({ ...p, lateral: undefined, members: [{ ...m, links: [], extra } as MemberSpec] });
  if (alone.result) return alone.result;
  // it reads other members (a collector force): the whole project
  const all = p.members.map((x) => (x.id === m.id ? ({ ...m, extra: [...extrasOf(m), ...add] } as MemberSpec) : x));
  const o = out({ ...p, members: all });
  if (!o.result) throw new Error(o.error ?? alone.error ?? "design failed");
  return o.result;
}

/** the worst check of a member in the wind and seismic combinations (a check names its governing combination only) */
function lateralCheck(res: AnyResult): MemberCheck["worst"] {
  const lat = (c: string) => /(^|[\s\d])[WE]\b/.test(c);
  const all: NonNullable<MemberCheck["worst"]>[] = res.checks
    .filter((c) => lat(c.combo))
    .map(({ name, demand, capacity, unit, combo, ratio }) => ({ name, demand, capacity, unit, combo, ratio }));
  const by = (name: string, unit: string, demand: number, ratio: number, combo: string) => {
    if (ratio > 1e-6 && lat(combo)) all.push({ name, unit, demand, capacity: demand / ratio, combo, ratio });
  };
  if (res.kind === "beam")
    for (const c of res.design.combos) {
      by("Bending (positive moment)", "lb-ft", c.Mpos, c.fbRatio, c.combo.label);
      by("Bending (negative moment)", "lb-ft", -c.Mneg, c.fbRatioNeg, c.combo.label);
      by("Shear", "lb", c.V, c.fvRatio, c.combo.label);
    }
  return all.reduce<MemberCheck["worst"]>((a, c) => (a && a.ratio >= c.ratio ? a : c), undefined);
}

export function frameLateral(p: Project, design: ProjectDesign, r: FrameResult): FrameLateral | undefined {
  const { model, sol, forces } = r;
  const lat = design.lateral;
  if (!lat || !model.shear.length) return undefined;
  const ix = r.ix;
  const vec = (f: (i: number, t: CaseId) => number) => vectorOf(ix, f);
  const least = (v: CaseVector) =>
    r.combos.reduce(
      (b, c) => {
        const x = combineCases(v, c);
        return x < b.v ? { v: x, combo: c.label } : b;
      },
      { v: Infinity, combo: "" },
    );
  const objs = new Map(model.objs.map((o) => [o.key, o]));
  const storyName = new Map(p.lateral!.stories.map((s) => [s.id, s.name]));
  const lines = new Map(lat.lines.map((l) => [l.line.id, l.line]));

  // ---------------- shear walls ----------------
  const supAt = new Map(model.supports.map((s) => [s.node, s]));
  /** what a wall end stands on; `carried`: a footing, or a beam or post, checked below */
  const under = (node: number, key: string): { mark: string; carried: boolean } => {
    const s = supAt.get(node);
    if (s) return { mark: s.why === "footing" ? s.mark : `support (${s.why})`, carried: s.why === "footing" };
    const on = model.info.filter((q, i) => {
      const e = model.els[i];
      return (e.i === node || e.j === node) && q.key !== key && q.role !== "pier";
    });
    const e = on.find((q) => q.role !== "plate") ?? on[0];
    return { mark: e?.mark ?? "", carried: !!e && e.role !== "plate" };
  };
  const walls = model.shear.map((w): WallCheck => {
    const res = shearResult(design, w.memberId)!;
    const o = objs.get(w.key)!;
    // force on the base at each stud pier of the wall, compression +, with the half of the chord force applied there
    const piers = [...o.piers].filter(([s, e]) => e >= 0 && s >= w.s0 - 0.01 && s <= w.s1 + 0.01);
    const at = piers.map(([s, e]) => {
      const last = forces[e][0].N.length - 1;
      const half = (t: CaseId) =>
        (model.shear.filter((q) => q.key === w.key) as PlacedShear[]).reduce(
          (a, q) => a + ((q.P[t as LateralCase] ?? 0) / 2) * (q.s1 === s ? 1 : q.s0 === s ? -1 : 0),
          0,
        );
      return { s, v: vec((i, t) => -forces[e][i].N[last] + half(t)) };
    });
    // dead load of the whole wall about its other end (rigid wall), or what stands at the end, as in its design
    const full = !res.psw && res.input.overturning === "full";
    const b = w.s1 - w.s0;
    const ends = [w.s0, w.s1].map((s) =>
      full
        ? vec((_, t) => at.reduce((a, q) => a + (q.v[t] * (b - Math.abs(q.s - s))) / b, 0))
        : (at.find((q) => q.s === s)?.v ?? vec(() => 0)),
    );
    const up = ends.map(least).reduce((x, y) => (y.v < x.v ? y : x));
    const T = Math.max(0, -up.v);
    // the wall turns with what is under it
    const turn = (t: "E" | "W") =>
      Math.max(
        0,
        ...([`${t}X`, `${t}Y`] as LateralCase[]).map((c) => {
          const d = ix.has(c) && w.V[c] ? sol.cases[ix.get(c)!].d : undefined;
          return d ? (Math.abs(d[w.base[1]][2] - d[w.base[0]][2]) * w.h) / b : 0;
        }),
      );
    const [tE, tW] = [turn("E") / lat.rho, turn("W")];
    const seismic = (lat.system.Cd * (res.drift.dxe + tE)) / lat.Ie;
    const wind = res.windDefl.d + res.input.windService.factor * tW;
    const capacity = res.rod?.Ta ?? res.holdown?.item.tension;
    const on = w.base.map((n) => under(n, w.key));
    return {
      wall: w,
      line: lines.get(w.lineId)?.name ?? "",
      story: storyName.get(w.storyId) ?? "",
      on: [...new Set(on.map((q) => q.mark).filter(Boolean))].join(" / "),
      carried: on.every((q) => q.carried),
      T: { design: Math.max(res.Tmax.seismic, res.Tmax.wind), frame: T, combo: T > 0 ? up.combo : "", capacity },
      drift: { base: tE, seismic, allow: res.drift.allow, wind, allowWind: res.windDefl.allow },
      pass: T <= (capacity ?? Math.max(T, 0)) && seismic <= res.drift.allow && wind <= res.windDefl.allow,
    };
  });

  // ---------------- beams, posts and pads under the walls ----------------
  const omega = p.criteria.seismic.SDC === "A" ? 1 : lat.system.Omega0 / lat.rho;
  const has = (c: CaseId) => ix.has(c);
  const cos = (k: number) => {
    const [i, j] = [model.nodes[model.els[k].i], model.nodes[model.els[k].j]];
    return Math.hypot(j.x - i.x, j.y - i.y) / Math.hypot(j.x - i.x, j.y - i.y, j.z - i.z) || 1;
  };
  type Taken = { x: number; v: CaseVector }[];
  /** what a frame member takes, + down (x along it), and what it puts on its supports, + down */
  const takenBy = (o: FrameModel["objs"][number]): { loads: Taken; supports: CaseVector[] } => {
    if (o.role === "post") {
      const v = vec((i) => -forces[o.els[0]][i].N[0]);
      return { loads: [{ x: 0, v }], supports: [v] };
    }
    const rx = (design.outcomes.get(o.inst.m.id)?.result?.reactions ?? []).map((q) =>
      o.stations.reduce((a, s) => (Math.abs(s - q.x) < Math.abs(a - q.x) ? s : a), o.stations[0]),
    );
    const V = (k: number | undefined, i: number, end: boolean) => {
      if (k === undefined || k < 0) return 0;
      const f: ElementForces = forces[k][i];
      return f.Vy[end ? f.Vy.length - 1 : 0] / cos(k);
    };
    const jump = o.stations.map((x, s) => ({ x, v: vec((i) => V(o.els[s - 1], i, true) - V(o.els[s], i, false)) }));
    return {
      loads: jump.filter((q) => !rx.includes(q.x)),
      supports: jump.filter((q) => rx.includes(q.x)).map((q) => vec((_, t) => -q.v[t])),
    };
  };
  const both = p.members.some((m) => m.kind === "shearWall" && m.skew && m.plan);
  const check = (m: MemberSpec, k: number, taken: Taken, supports: CaseVector[], om: number): MemberCheck[] => {
    if (!taken.some((q) => LATERAL_CASES.some((t) => Math.abs(q.v[t]) > SMALL))) return [];
    const own = design.outcomes.get(m.id)?.result;
    const failing = new Set(own?.checks.filter((c) => !c.pass).map((c) => c.name));
    const up = supports.map(least).reduce((x, y) => (y.v < x.v ? y : x), { v: 0, combo: "" });
    const row: MemberCheck = {
      memberId: m.id,
      mark: m.mark,
      k,
      kind: m.kind,
      dc0: own?.governing.ratio ?? 0,
      way: "",
      loads: [],
      uplift: up.v < -1 ? -up.v : 0,
      upliftCombo: up.v < -1 ? up.combo : "",
      pass: true,
    };
    for (const t of ["E", "W"] as const)
      for (const way of waysOf(t, has, both)) {
        const f = t === "E" ? om : 1;
        const loads = taken.flatMap((q): ExtraLoad[] => {
          const P = f * Object.entries(way).reduce((a, [c, g]) => a + g! * q.v[c as CaseId], 0);
          return Math.abs(P) > 1
            ? [{ kind: "point", type: t, label: `Shear wall overturning, ${sum(Object.entries(way))}`, P, x: q.x }]
            : [];
        });
        if (!loads.length) continue;
        const o = design.outcomes.get(m.id);
        try {
          for (const linked of [o?.linked ?? [], ...(t === "W" && o?.linkedDown ? [o.linkedDown] : [])]) {
            const res = redesign(p, m, linked, loads);
            const g = lateralCheck(res);
            // a check that fails without wind and seismic is the member design's own
            if (res.checks.some((c) => !c.pass && !failing.has(c.name)) || (g?.ratio ?? 0) > 1) row.pass = false;
            if (g && g.ratio > (row.worst?.ratio ?? -1))
              Object.assign(row, { worst: g, way: sum(Object.entries(way)), loads });
          }
        } catch (e) {
          row.pass = false;
          row.error = e instanceof Error ? e.message : String(e);
        }
      }
    return [row];
  };
  const members = model.objs.flatMap((o) => {
    if (o.role === "wall" || o.role === "footing" || !o.els.some((e) => e >= 0)) return [];
    const { loads, supports } = takenBy(o);
    return check(o.inst.m, o.inst.k, loads, supports, omega);
  });
  // a pad takes the post's force without overstrength; the length of strip under a wall has its own overturning check
  for (const f of r.footings) {
    const m = p.members.find((x) => x.id === f.memberId);
    if (m?.kind !== "footing" || m.type !== "pad" || m.locations?.length) continue;
    members.push(...check(m, f.k, [{ x: 0, v: f.byType }], [f.byType], 1));
  }

  // ---------------- story shears and overturning ----------------
  const stories = lat.stories.flatMap((s) =>
    (["X", "Y"] as const).map((dir): StoryShear => {
      const on = (t: "E" | "W") =>
        model.shear
          .filter((w) => w.storyId === s.storyId)
          .reduce(
            (a, w) =>
              a +
              (w.V[`${t}${dir}`] ?? 0) *
                along(
                  p.members.find((m) => m.id === w.memberId)!,
                  dir,
                ),
            0,
          );
      return { story: s.name, dir, E: lat.rho * s.VE, onE: on("E"), W: s.VW[dir], onW: on("W") };
    }),
  );
  const overturning = LATERAL_CASES.filter(has).map((c) => {
    const i = ix.get(c)!;
    const arm = (n: number) => model.nodes[n][c.endsWith("X") ? "x" : "y"];
    const applied = model.cases[i].loads.reduce((a, l) => a + (l.kind === "node" ? -l.F[2] * arm(l.node) : 0), 0);
    return { case: c, M: applied, R: sol.cases[i].R.reduce((a, v, n) => a + v[2] * arm(n), 0) };
  });
  return { walls, members, stories, overturning, omega, Omega0: lat.system.Omega0, rho: lat.rho };
}

// ===================================== tables (frame panel and report sheet) =====================================

export interface LateralTable {
  title: string;
  head: string[];
  align: ("left" | "right" | "center")[];
  /** the last column is the result: `pass` where there is one */
  rows: { id?: string; cells: string[]; pass?: boolean }[];
}

export function lateralTables(l: FrameLateral, footings: FrameResult["footings"]): LateralTable[] {
  const n = (v: number) => fmt(v, 0);
  const name = (m: { mark: string; k: number }) => `${m.mark}${m.k ? ` (loc. ${m.k + 1})` : ""}`;
  const v = (w: PlacedShear, t: "E" | "W", q: "V" | "P") => {
    const c = ([`${t}X`, `${t}Y`] as LateralCase[]).flatMap((x) => (w[q][x] ? [n(Math.abs(w[q][x]!))] : []));
    return c.join(" / ") || "—";
  };
  const members = l.members.filter((m) => {
    const rank = (q: MemberCheck) => (q.pass ? 0 : 1e6) + (q.worst?.ratio ?? 0);
    const same = l.members.filter((q) => q.memberId === m.memberId);
    return m === same.reduce((a, q) => (rank(q) > rank(a) + 1e-9 ? q : a));
  });
  // the small shares of the stud piers beside a wall end are in the design, not in the list
  const forces = (m: MemberCheck) => {
    const big = Math.max(...m.loads.map((x) => Math.abs(x.P!)), 0);
    return BEAMS.has(m.kind)
      ? m.loads
          .filter((x) => Math.abs(x.P!) > 0.1 * big)
          .map((x) => `${n(x.P!)} at ${fmt(x.x!, 2)} ft`)
          .join(", ")
      : n(m.loads[0]?.P ?? 0);
  };
  return [
    {
      title: "Story shear on the shear walls (strength level, lb)",
      head: ["Story", "Direction", "Seismic, ρ V", "On the walls", "Wind", "On the walls", "Result"],
      align: ["left", "center", "right", "right", "right", "right", "center"],
      rows: l.stories.map((s) => ({
        cells: [s.story, s.dir, n(s.E), n(s.onE), n(s.W), n(s.onW)],
        // a rigid or envelope distribution gives the walls more than the story shear
        pass: s.onE >= 0.99 * s.E && s.onW >= 0.99 * s.W,
      })),
    },
    {
      title: "Overturning on the frame (strength level, lb-ft)",
      head: ["Case", "Load", "Walls, Σ V h", "Reactions", "Result"],
      align: ["left", "left", "right", "right", "center"],
      rows: l.overturning.map((o) => ({
        cells: [o.case, CASE_NAME[o.case], n(o.M), n(o.R)],
        pass: Math.abs(o.R - o.M) <= 0.005 * Math.abs(o.M),
      })),
    },
    {
      title: "Shear walls with wind and seismic",
      head: [
        "Wall",
        "On",
        "Seismic V (lb)",
        "Wind V (lb)",
        "Chord, seismic / wind (lb)",
        "Uplift ASD, design (lb)",
        "Uplift ASD, frame (lb)",
        "Hold-down (lb)",
        "Seismic drift / limit (in)",
        "Wind drift / limit (in)",
        "Result",
      ],
      align: ["left", "left", "right", "right", "right", "right", "right", "right", "right", "right", "center"],
      rows: l.walls.map((w) => ({
        id: w.wall.memberId,
        cells: [
          name(w.wall),
          w.on || "—",
          v(w.wall, "E", "V"),
          v(w.wall, "W", "V"),
          `${v(w.wall, "E", "P")} ; ${v(w.wall, "W", "P")}`,
          n(w.T.design),
          n(w.T.frame),
          w.T.capacity ? n(w.T.capacity) : "—",
          `${fmt(w.drift.seismic, 2)} / ${fmt(w.drift.allow, 2)}`,
          `${fmt(w.drift.wind, 2)} / ${fmt(w.drift.allowWind, 2)}`,
        ],
        pass: w.pass,
      })),
    },
    {
      title: "Beams, posts and pads under the shear walls (governing location of each mark)",
      head: [
        "Member",
        "Forces from the walls (lb, + down)",
        "Case",
        "Check with wind and seismic",
        "Combination",
        "Demand / capacity",
        "D/C",
        "D/C gravity",
        "Net uplift ASD (lb)",
        "Result",
      ],
      align: ["left", "left", "center", "left", "left", "right", "right", "right", "right", "center"],
      rows: members.map((m) => ({
        id: m.memberId,
        cells: [
          name(m),
          forces(m) || "—",
          m.way || "—",
          m.error ?? m.worst?.name ?? "Gravity combinations govern",
          m.worst?.combo ?? "—",
          m.worst ? `${fmt(m.worst.demand, 0)} / ${fmt(m.worst.capacity, 0)} ${m.worst.unit}` : "—",
          m.worst ? fmt(m.worst.ratio, 2) : "—",
          fmt(m.dc0, 2),
          m.uplift ? n(m.uplift) : "—",
        ],
        pass: m.pass,
      })),
    },
    {
      title: "Footings, all ASD combinations (lb, + down)",
      head: ["Footing", "Largest", "Combination", "Least", "Combination"],
      align: ["left", "right", "left", "right", "left"],
      rows: footings.map((f) => ({
        id: f.memberId,
        cells: [name(f), n(f.all.max), f.all.cMax, n(f.all.min), f.all.cMin],
      })),
    },
  ].filter((t) => t.rows.length) as LateralTable[];
}

/** what the tables mean, for the panel and the sheet */
export const lateralNotes = (l: FrameLateral): string[] => [
  `The force of each shear wall is the one of its design (lateral analysis, strength level; seismic with ρ = ${fmt(l.rho, 2)}). It acts on the frame as the overturning V h / b, up at one end and down at the other; the combinations take it both ways.`,
  "Uplift, frame: the net force at the end of the wall from the dead load that reaches it in the frame, with the dead load of the whole wall or of its end alone, as in the wall design. Drift includes the vertical movement of what the wall stands on.",
  `Beams, posts and pads: the member's own design with the forces of the walls added. Seismic forces on beams and posts are taken with the overstrength factor, × Ω0 / ρ = ${fmt(l.omega, 2)} (Ω0 = ${fmt(l.Omega0, 1)}; ASCE 7 §12.3.3.3, §12.4.3). The net uplift is without it.`,
];
