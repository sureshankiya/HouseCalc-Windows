/**
 * 3D analytical frame model of the placed members, solved by the direct stiffness method
 * (src/engine/analysis/frame3d.ts) — the ETABS / STAAD.Pro way of checking a member-by-member design:
 *
 *  - beams and steel beams: frame members along their design span, split at every bearing and at
 *    every point something lands on them; continuous over interior supports, pinned at their ends;
 *  - posts and steel columns: pinned-pinned members from base to the member they carry; concrete beams and columns
 *    are joined rigidly where the project says that they are cast together (rigidConcrete, frameConcrete.ts);
 *  - bearing / shear / masonry / CFS walls: a pier (pinned stud group) at each station (ends, ≤ 4 ft,
 *    every bearing point) under a top-plate chain (the header over an opening), standing on what is
 *    below (connected node to node); a header drawn as its own beam in a wall sits on the jamb piers at its
 *    elevation with cripples from the top plates down to it; a ridge beam above the wall top on a gable post;
 *  - footings: supports (pads: one node, strips: every node landing on them), or beams and pads on soil springs
 *    (project.footingSprings, frameSoil.ts);
 *  - joist, rafter and truss areas: not modelled as members (as ETABS area objects with one-way load
 *    distribution): their bearing reactions load the beams and walls under them;
 *  - connectivity from the plan geometry (the same matching as the load path, every placed location);
 *  - the frame is braced by the diaphragms and shear walls: horizontal translations and the rotation about Z are
 *    restrained at every node. Wind and seismic act as the overturning of the shear walls, whose forces come from the
 *    lateral analysis (frameLateral.ts).
 *
 * Loads are each member's own loads (the design with every link removed: entered area, wall and point
 * loads, self weight) — the links are replaced by the connections. A support the geometry does not
 * find, or a bearing on a member that already has that load entered, becomes a support of the frame and
 * is listed.
 */

import {
  elementForces,
  solveFrame,
  type Dofs,
  type ElementForces,
  type FrameCase,
  type FrameElement,
  type FrameLoad,
  type FrameNode,
  type FrameSolution,
  type Vec3,
} from "@/engine/analysis/frame3d";
import type { BeamAnalysis, BeamLoad } from "@/engine/analysis/beam";
import { LOAD_TYPES, type LoadType, type LoadVector } from "@/engine/core/loads";
import { steelShape } from "@/engine/data/steel";
import type { FootingResult } from "@/engine/members/footing";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import type { HoldownFootingSpec, MemberSpec, Project } from "@/engine/project/schema";
import {
  CASE_IDS,
  combineCases,
  frameCombos,
  frameLateral,
  frameShearWalls,
  isLateral,
  LATERAL_CASES,
  DOWN_CASE,
  vectorOf,
  type CaseId,
  type CaseVector,
  type FrameCombo,
  type FrameLateral,
  type LateralCase,
  type PlacedShear,
} from "./frameLateral";
import {
  concreteE,
  liftOff,
  soilResult,
  subgrade,
  wallBeam,
  wallShare,
  widest,
  type WallBeam,
  type WidePart,
  type FrameSoil,
  type SoilResult,
  type SoilSpring,
  type StripResult,
} from "./frameSoil";
import { CAST_NOTES, castResult, rcGroups, type CastResult } from "./frameConcrete";
import type { RcDesign } from "./interop";
import { BEAMS, POSTS, WALLS } from "./kinds";
import {
  designSeg,
  entered,
  findLoadPath,
  hosted,
  instances,
  isPartition,
  MAX_GAP,
  PLAN_TOL,
  topAt,
  type Inst,
  type RawHit,
} from "./loadPath";
import { analysisOf, dressed, woodSection, type ElementResult, type Vec } from "./model3d";

const DOWN: Vec3 = [0, 0, -1];
const PIER_MAX = 4;
/** walls on a footing on springs: closer piers, as the wall presses on the footing along its length */
const PIER_SOIL = 2;
/** longest element of a strip footing on springs, ft */
const STRIP_EL = 1;
const SNAP = 0.05;
const E_WOOD = 1.6e6;
const E_STUD = 1.4e6;
const E_MASONRY = 1.5e6;
const F = false;
const T = true;
const BRACED: Dofs = [T, T, F, F, F, T];
const PINNED: Dofs = [T, T, T, F, F, T];
const BENDING: Dofs = [F, F, F, F, T, T];
const FREE: Dofs = [F, F, F, F, F, F];
/** a sloped beam's first end: free to rotate in the plane of its loads, held sideways */
const IN_PLANE: Dofs = [F, F, F, F, F, T];
/** height of the pinned upright that carries the sliding end of a sloped beam, ft */
const UPRIGHT = 0.5;

/** ACI 318-19 6.6.3.1.1: cracked moment of inertia over the gross one */
const CRACKED = { beam: 0.35, column: 0.7 };

type Role = "beam" | "post" | "wall" | "footing";

interface Obj {
  key: string;
  inst: Inst;
  role: Role;
  /** start of the member line (beam: design span at mid-depth; wall: top plate; post: base) */
  a: Vec3;
  u: Vec3;
  /** beam: rise per ft along u (0: level); it slides at every support but the first, so it does not thrust */
  slope?: number;
  L: number;
  /** wall base / post base elevation */
  zBase: number;
  stations: number[];
  /** wall: the pier divisions at ≤ 4 ft (they give way to a jamb or bearing close by) */
  divs?: Set<number>;
  /** frame element indices along the line (beam / top chain), and wall piers by station */
  els: number[];
  piers: Map<number, number>;
}

export interface FrameSupport {
  node: number;
  /** footing member, or the member whose bearing the frame supports itself */
  memberId?: string;
  mark: string;
  why: "footing" | "gap" | "covered";
  /** footing location number (0: its own plan location) */
  k?: number;
  text: string;
  /** the member it bears on (covered: the receiver that has the load entered) */
  on?: string;
  /** footings on springs: the member location (id#k) that stands on the footing here */
  src?: string;
}

export interface FrameElementInfo {
  key: string;
  memberId: string;
  mark: string;
  role: "beam" | "post" | "pier" | "plate" | "footing";
  /** where the element starts along its member, ft */
  s: number;
  /** the piece, for the exports: an AISC shape, or a rectangle (in) */
  steel?: string;
  b?: number;
  d?: number;
}

export interface FrameModel {
  nodes: FrameNode[];
  els: FrameElement[];
  info: FrameElementInfo[];
  cases: FrameCase[];
  objs: Obj[];
  supports: FrameSupport[];
  /** loads landing straight on a footing location (key id#k) */
  direct: Map<string, CaseVector>;
  /** the shear walls whose overturning is in the wind and seismic cases */
  shear: PlacedShear[];
  /** footings on soil springs */
  soil?: FrameSoil;
  /** joints of concrete beams cast with a concrete column: the column's section, in along X and Y, by node */
  cast?: Map<number, { b: number; h: number }>;
  notes: string[];
}

const zero = (): CaseVector => Object.fromEntries(CASE_IDS.map((t) => [t, 0])) as CaseVector;
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const keyOf = (i: Inst) => `${i.m.id}#${i.k}`;
const strip = (p: Project): Project => ({ ...p, members: p.members.map((m) => ({ ...m, links: [] }) as MemberSpec) });
const r2 = (v: number) => Math.round(v * 100) / 100;
const lengthOf = (n: FrameNode[], e: FrameElement) =>
  Math.hypot(n[e.j].x - n[e.i].x, n[e.j].y - n[e.i].y, n[e.j].z - n[e.i].z);
/** cos of an element's slope as it lies between its nodes: its length in plan over its length */
const cosOf = (n: FrameNode[], e: FrameElement) =>
  Math.hypot(n[e.j].x - n[e.i].x, n[e.j].y - n[e.i].y) / lengthOf(n, e);

interface Reaction {
  name: string;
  x: number;
  byType: LoadVector;
  perFoot?: LoadVector;
  Wdown?: { P: number; w?: number };
}
/** the member cases: by load type, and W again with the roof wind pushing down */
const MEMBER_CASES = [...LOAD_TYPES, DOWN_CASE] as const;
type MemberCase = (typeof MEMBER_CASES)[number];
const typeOf = (t: MemberCase): LoadType => (t === DOWN_CASE ? "W" : t);
const pointOf = (r: Reaction, t: MemberCase) => (t === DOWN_CASE && r.Wdown ? r.Wdown.P : r.byType[typeOf(t)]);
const lineOf = (r: Reaction, t: MemberCase) =>
  t === DOWN_CASE && r.Wdown?.w !== undefined ? r.Wdown.w : r.perFoot![typeOf(t)];
const reactionsOf = (d: ProjectDesign, id: string): Reaction[] =>
  ((d.outcomes.get(id)?.result as { reactions?: Reaction[] } | undefined)?.reactions ?? []) as Reaction[];

/** stations within SNAP merged, sorted */
function tidy(xs: number[], L: number): number[] {
  const s = [...new Set(xs.map((x) => Math.min(L, Math.max(0, x))))].sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of s) if (!out.length || x - out[out.length - 1] > SNAP) out.push(x);
  if (L - out[out.length - 1] > SNAP) out.push(L);
  else out[out.length - 1] = L;
  return out;
}
const nearest = (xs: number[], x: number) => xs.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), xs[0]);

export function buildFrame(p: Project, design: ProjectDesign, own = designProject(strip(p))): FrameModel {
  const lp = findLoadPath(p, design);
  const every = instances(p, design);
  // a partition loads what it stands on, and stiffens nothing
  const insts = every.filter((i) => !hosted(i, every) && !isPartition(i.m));
  const notes: string[] = [];
  const objs = new Map<string, Obj>();
  const springs = !!p.footingSprings;
  const isStrip = (i: Inst) => i.m.kind === "footing" && i.m.type !== "pad";
  const onSoil = new Set(springs ? lp.hits.filter((h) => isStrip(h.recv)).map((h) => keyOf(h.src)) : []);

  for (const i of insts) {
    const m = i.m;
    const len = Math.hypot(i.b[0] - i.a[0], i.b[1] - i.a[1]);
    const ux: Vec3 = len > 0 ? [(i.b[0] - i.a[0]) / len, (i.b[1] - i.a[1]) / len, 0] : [1, 0, 0];
    if (BEAMS.has(m.kind)) {
      const g = designSeg(i, design);
      const z = (topAt(i, i.a) + i.bottom) / 2;
      const slope = m.kind === "beam" ? (m.pitch ?? 0) / 12 : 0;
      objs.set(keyOf(i), {
        key: keyOf(i),
        inst: i,
        role: "beam",
        a: [g.a[0], g.a[1], z],
        u: ux,
        ...(slope ? { slope } : {}),
        L: g.T,
        zBase: i.bottom,
        stations: [0, g.T],
        els: [],
        piers: new Map(),
      });
    } else if (POSTS.has(m.kind)) {
      objs.set(keyOf(i), {
        key: keyOf(i),
        inst: i,
        role: "post",
        a: [i.a[0], i.a[1], i.bottom],
        u: [0, 0, 1],
        L: i.top - i.bottom,
        zBase: i.bottom,
        stations: [0, i.top - i.bottom],
        els: [],
        piers: new Map(),
      });
    } else if (WALLS.has(m.kind) && len > SNAP) {
      const n = Math.max(1, Math.ceil(len / (onSoil.has(keyOf(i)) ? PIER_SOIL : PIER_MAX)));
      const divs = Array.from({ length: n - 1 }, (_, k) => (len * (k + 1)) / n);
      const st = [0, len, ...divs];
      if (m.kind === "wall") for (const o of m.openings) st.push(o.x1, o.x2);
      objs.set(keyOf(i), {
        key: keyOf(i),
        inst: i,
        role: "wall",
        a: [i.a[0], i.a[1], i.top],
        u: ux,
        L: len,
        zBase: i.bottom,
        stations: st,
        divs: new Set(divs),
        els: [],
        piers: new Map(),
      });
    }
  }

  // strip footings on springs, last: their nodes and elements come after those of the structure
  if (springs)
    for (const i of insts) {
      const len = Math.hypot(i.b[0] - i.a[0], i.b[1] - i.a[1]);
      if (!isStrip(i) || len <= SNAP) continue;
      objs.set(keyOf(i), {
        key: keyOf(i),
        inst: i,
        role: "footing",
        a: [i.a[0], i.a[1], i.top],
        u: [(i.b[0] - i.a[0]) / len, (i.b[1] - i.a[1]) / len, 0],
        L: len,
        zBase: i.bottom,
        stations: [0, len],
        els: [],
        piers: new Map(),
      });
    }

  const bySrc = new Map<string, RawHit[]>();
  // a lintel takes a copy of what the wall over it has: the wall is what is in the frame
  const hits = lp.hits.filter((h) => h.recv.m.kind !== "lintel");
  for (const h of hits) bySrc.set(keyOf(h.src), [...(bySrc.get(keyOf(h.src)) ?? []), h]);

  // where a receiver is hit, in its own coordinate (design span for a beam, plan line for a wall)
  const recvX = (o: Obj, pt: [number, number]) =>
    Math.min(o.L, Math.max(0, (pt[0] - o.a[0]) * o.u[0] + (pt[1] - o.a[1]) * o.u[1]));
  const isFooting = (i: Inst) => i.m.kind === "footing" || i.m.kind === "retainingWall";

  // bearings of the frame members: the source station → receiver (and the receiver station it needs)
  interface Seat {
    obj: Obj;
    s: number;
    /** pier bottom (wall) */
    bottom: boolean;
    hit?: RawHit;
    recvX?: number;
    what: string;
  }
  const seats: Seat[] = [];
  const seatOf = (o: Obj, s: number, bottom: boolean, hit: RawHit | undefined, what: string) => {
    const r = hit ? objs.get(keyOf(hit.recv)) : undefined;
    let x: number | undefined;
    if (hit && r?.role === "beam")
      x =
        hit.link.kind === "point" && hit.range === undefined && o.role !== "wall"
          ? (hit.link.x ?? 0)
          : recvX(r, pointAt(o, s));
    if (hit && r?.role === "wall")
      x = hit.link.kind === "point" && o.role !== "wall" ? (hit.link.x ?? 0) : recvX(r, pointAt(o, s));
    if (r?.role === "footing") x = recvX(r, pointAt(o, s));
    if (r && x !== undefined) r.stations.push(x);
    seats.push({ obj: o, s, bottom, hit, recvX: x, what });
  };
  const pointAt = (o: Obj, s: number): [number, number] => [o.a[0] + o.u[0] * s, o.a[1] + o.u[1] * s];

  for (const o of objs.values()) {
    const hits = bySrc.get(o.key) ?? [];
    if (o.role === "beam") {
      const g = designSeg(o.inst, design);
      const rx = reactionsOf(design, o.inst.m.id);
      rx.forEach((r, k) => {
        const s = Math.min(g.T, Math.max(0, r.x));
        o.stations.push(s);
        seatOf(
          o,
          s,
          false,
          hits.find((h) => h.support === k),
          `${o.inst.m.mark} ${r.name}`,
        );
      });
    } else if (o.role === "post")
      seatOf(
        o,
        0,
        true,
        hits.find((h) => h.support === 0),
        `${o.inst.m.mark} base`,
      );
  }
  // a wall end past the span of the beam it stands on (over the post at the beam's end): the post, pad
  // or beam end within PLAN_TOL under the pier, at the right elevation
  const under = (o: Obj, s: number): RawHit | undefined => {
    const pt = pointAt(o, s);
    const ok = (r: Inst) => r.m.id !== o.inst.m.id && r.top <= o.zBase + 0.1 && r.top >= o.zBase - MAX_GAP;
    const cands = insts.filter(ok).flatMap((r) => {
      const ro = objs.get(keyOf(r));
      if (ro?.role === "post" || (r.m.kind === "footing" && r.m.type === "pad"))
        return Math.hypot(pt[0] - r.a[0], pt[1] - r.a[1]) <= PLAN_TOL ? [{ r, d: 0 }] : [];
      if (ro?.role !== "beam") return [];
      const x = (pt[0] - ro.a[0]) * ro.u[0] + (pt[1] - ro.a[1]) * ro.u[1];
      const off = Math.abs((pt[0] - ro.a[0]) * ro.u[1] - (pt[1] - ro.a[1]) * ro.u[0]);
      return off <= PLAN_TOL && x >= -PLAN_TOL && x <= ro.L + PLAN_TOL ? [{ r, d: 1 }] : [];
    });
    const c = cands.sort((x, y) => x.d - y.d || y.r.top - x.r.top)[0];
    return c
      ? {
          src: o.inst,
          recv: c.r,
          support: 0,
          a: pt,
          z: o.inst.bottom,
          link: { kind: "point", sourceId: o.inst.m.id, support: 0, label: "", factor: 1 } as RawHit["link"],
          covered: entered(c.r.m, o.inst.m),
        }
      : undefined;
  };
  // a pier at each end of a shear wall, in the bearing wall it is drawn in
  const shearWalls = frameShearWalls(p, design, every).flatMap((w) => {
    const o = objs.get(keyOf(w.host));
    if (!o) return [];
    const [x0, x1] = [recvX(o, w.a), recvX(o, w.b)].sort((x, y) => x - y);
    if (x1 - x0 < 0.5) return [];
    o.stations.push(x0, x1);
    return [{ w, o, x0, x1 }];
  });
  // walls top-down: their stations are final once the members above have landed on them
  const walls = [...objs.values()].filter((o) => o.role === "wall").sort((x, y) => y.inst.top - x.inst.top);
  for (const o of walls) {
    // a pier division within 6 in. of a jamb or bearing makes a stub of top plate (a short span next to a long
    // one lifts off its end pier): that station takes its place
    const fixed = o.stations.filter((x) => !o.divs?.has(x));
    o.stations = tidy(
      o.stations.filter((x) => !o.divs?.has(x) || fixed.every((y) => Math.abs(y - x) > 0.5)),
      o.L,
    );
    const cover = (bySrc.get(o.key) ?? []).filter((h) => h.range);
    for (const s of o.stations) {
      const h = cover.find((c) => s >= c.range![0] - SNAP && s <= c.range![1] + SNAP) ?? under(o, s);
      seatOf(o, s, true, h, `${o.inst.m.mark} base at ${r2(s)} ft`);
    }
  }
  // a header drawn as its own beam inside a wall (both ends on the jamb studs): the wall's stations over it
  // become cripples from the top plate down to the header
  const headers = new Map<string, { beam: Obj; lo: number; hi: number }[]>();
  for (const o of objs.values()) {
    if (o.role !== "beam") continue;
    const js = seats.filter((t) => t.obj === o && t.hit?.via === "jamb" && t.recvX !== undefined);
    const w = js[0] && objs.get(keyOf(js[0].hit!.recv));
    if (js.length < 2 || !w || js.some((t) => keyOf(t.hit!.recv) !== w.key)) continue;
    const xs = js.map((t) => t.recvX!);
    const h = { beam: o, lo: Math.min(...xs), hi: Math.max(...xs) };
    headers.set(w.key, [...(headers.get(w.key) ?? []), h]);
    for (const x of w.stations) if (x > h.lo + SNAP && x < h.hi - SNAP) o.stations.push(recvX(o, pointAt(w, x)));
  }
  // footings that meet: strip on strip where their centrelines cross or end at each other, and pads cast with them
  const strips = [...objs.values()].filter((o) => o.role === "footing");
  const pads = springs ? insts.filter((i) => i.m.kind === "footing" && i.m.type === "pad") : [];
  const spec = (i: Inst) => i.m as Extract<MemberSpec, { kind: "footing" }>;
  const level = (a: Inst, b: Inst) => Math.abs(a.top - b.top) <= Math.max(spec(a).h, spec(b).h) / 12;
  const meet: { a: Obj; s: number; b: Obj; t: number }[] = [];
  /** a pad cast with a strip: the strip is as wide and as thick as the pad from `from` to `to` */
  const padOn: { pad: Inst; o: Obj; s: number; wide: WidePart }[] = [];
  /** the footing designed under a shear wall, drawn on the strip of its line: the strip has its section there */
  const wallOn: { f: HoldownFootingSpec; o: Obj; wide: WidePart }[] = [];
  /** masonry and concrete walls standing on a strip: they bend with it */
  const beamsOn: { o: Obj; wall: WallBeam }[] = [];
  const wallsOf = (o: Obj) => beamsOn.flatMap((q) => (q.o === o ? [q.wall] : []));
  const wideOf = (o: Obj) => [...padOn, ...wallOn].filter((q) => q.o === o).map((q) => q.wide);
  const sizeOf = (i: Inst) => {
    const f = spec(i);
    const size = f.types?.find((t) => t.mark === f.locations?.[i.k]?.type) ?? f;
    return { B: size.B, L: size.L ?? size.B, h: size.h, rebar: size.rebar, rebarTop: size.rebarTop };
  };
  strips.forEach((a, n) => {
    for (const b of strips.slice(n + 1)) {
      if (!level(a.inst, b.inst)) continue;
      const [dx, dy] = [b.a[0] - a.a[0], b.a[1] - a.a[1]];
      const sin = a.u[0] * b.u[1] - a.u[1] * b.u[0];
      const pairs =
        Math.abs(sin) > 0.05
          ? [[(dx * b.u[1] - dy * b.u[0]) / sin, (dx * a.u[1] - dy * a.u[0]) / sin]]
          : [0, a.L].flatMap((s) => [0, b.L].map((t) => [s, t]));
      for (const [s0, t0] of pairs) {
        const [s, t] = [Math.min(a.L, Math.max(0, s0)), Math.min(b.L, Math.max(0, t0))];
        const [p1, p2] = [pointAt(a, s), pointAt(b, t)];
        // an end drawn to the face of the other footing, or its centreline, is on it
        if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) > Math.max(spec(a.inst).B, spec(b.inst).B) / 2 + 0.25) continue;
        a.stations.push(s);
        b.stations.push(t);
        meet.push({ a, s, b, t });
        break;
      }
    }
    for (const pad of pads) {
      const s = recvX(a, pad.a);
      const q = pointAt(a, s);
      if (!level(a.inst, pad) || Math.hypot(q[0] - pad.a[0], q[1] - pad.a[1]) > Math.max(PLAN_TOL, spec(a.inst).B / 2))
        continue;
      const { B, L, ...cast } = sizeOf(pad);
      const [from, to] = [B, L].reduce(
        ([lo, hi], side, c) => {
          if (Math.abs(a.u[c]) < 1e-6) return [lo, hi];
          const e = [-side / 2, side / 2].map((v) => (pad.a[c] + v - a.a[c]) / a.u[c]).sort((x, y) => x - y);
          return [Math.max(lo, e[0]), Math.min(hi, e[1])];
        },
        [0, a.L],
      );
      a.stations.push(s, from, to);
      padOn.push({ pad, o: a, s, wide: { from, to, B: Math.abs(a.u[0]) > Math.abs(a.u[1]) ? L : B, ...cast } });
    }
    for (const i of springs ? insts : []) {
      const f = i.m;
      const on =
        f.kind === "masonryWall"
          ? Math.abs(i.bottom - a.inst.top) < 0.5
          : f.kind === "holdownFooting" && level(a.inst, i);
      if (!on) continue;
      const off = Math.max(...[i.a, i.b].map((q) => Math.abs((q[0] - a.a[0]) * a.u[1] - (q[1] - a.a[1]) * a.u[0])));
      const [from, to] = [recvX(a, i.a), recvX(a, i.b)].sort((x, y) => x - y);
      if (off > Math.max(PLAN_TOL, spec(a.inst).B / 2) || to - from < 0.5) continue;
      a.stations.push(from, to);
      if (f.kind === "masonryWall") beamsOn.push({ o: a, wall: wallBeam(f, from, to) });
      if (f.kind === "holdownFooting")
        wallOn.push({ f, o: a, wide: { from, to, mark: f.mark, B: f.B, h: f.h, long: f.longitudinal } });
    }
  });
  const headerAt = (w: Obj, x: number) => headers.get(w.key)?.find((h) => x > h.lo + SNAP && x < h.hi - SNAP);
  for (const o of objs.values()) if (o.role !== "wall") o.stations = tidy(o.stations, o.L);
  for (const o of strips)
    o.stations = o.stations.flatMap((x, i) => {
      const gap = (o.stations[i + 1] ?? x) - x;
      const n = Math.max(1, Math.ceil(gap / STRIP_EL - 1e-6));
      return Array.from({ length: n }, (_, k) => x + (gap * k) / n);
    });

  // ---------------- nodes (union-find: a bearing node is the receiver's node) ----------------
  const parent = new Map<string, string>();
  const coord = new Map<string, Vec3>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const node = (o: Obj, s: number, bottom = false): string => {
    const k = `${o.key}|${bottom ? "b" : "t"}|${s.toFixed(3)}`;
    if (!parent.has(k)) {
      parent.set(k, k);
      const p0 = o.role === "post" ? add3(o.a, [0, 0, s]) : add3(o.a, [o.u[0] * s, o.u[1] * s, (o.slope ?? 0) * s]);
      coord.set(k, bottom && o.role === "wall" ? [p0[0], p0[1], o.zBase] : p0);
    }
    return k;
  };
  const supports: {
    key: string;
    memberId?: string;
    mark: string;
    why: FrameSupport["why"];
    k?: number;
    text: string;
    on?: string;
    src?: string;
  }[] = [];
  const direct = new Map<string, CaseVector>();
  /** wall pier (key|station) → nodes of header ends on it; ridge ends on gable posts down to the wall top */
  const jambs = new Map<string, string[]>();
  const gables: { wall: Obj; top: string; bottom: string }[] = [];
  /** sliding supports of the sloped beams */
  const uprights: { beam: Obj; top: string; bottom: string }[] = [];
  const slides = new Set<string>();
  /** concrete beam bearings on concrete columns, cast together */
  const cast: { beam: Obj; column: Obj; at: string }[] = [];
  const padNode = (i: Inst): string => {
    const k = `${keyOf(i)}|pad`;
    if (!parent.has(k)) {
      parent.set(k, k);
      coord.set(k, [i.a[0], i.a[1], i.top]);
    }
    return k;
  };
  const join = (a: string, b: string) => {
    if (find(a) !== find(b)) parent.set(find(a), find(b));
  };
  const srcNode = (st: Seat) =>
    st.obj.role === "post" ? node(st.obj, 0) : node(st.obj, nearest(st.obj.stations, st.s), st.bottom);
  for (const st of seats) {
    const k = srcNode(st);
    const h = st.hit;
    const slide = !!st.obj.slope && st.s > SNAP;
    if (slide && (!h || h.covered)) slides.add(k);
    if (!h) {
      supports.push({
        key: k,
        memberId: st.obj.inst.m.id,
        mark: st.obj.inst.m.mark,
        why: "gap",
        text: `${st.what}: nothing found below — supported by the frame`,
      });
      continue;
    }
    if (h.covered) {
      supports.push({
        key: k,
        memberId: st.obj.inst.m.id,
        mark: st.obj.inst.m.mark,
        why: "covered",
        text: `${st.what}: ${h.recv.m.mark} already has this load entered — supported here, not connected`,
        on: h.recv.m.mark,
      });
      continue;
    }
    if (isFooting(h.recv)) {
      supports.push({
        key: k,
        memberId: h.recv.m.id,
        mark: h.recv.m.mark,
        why: "footing",
        k: h.recv.k,
        text: `${st.what} on ${h.recv.m.mark}`,
        ...(springs ? { src: st.obj.key } : {}),
      });
      const r = objs.get(keyOf(h.recv));
      if (r) join(k, node(r, nearest(r.stations, st.recvX ?? 0)));
      else if (springs) join(k, padNode(h.recv));
      continue;
    }
    const r = objs.get(keyOf(h.recv));
    if (!r) continue;
    const rx = nearest(r.stations, st.recvX ?? 0);
    const rk = r.role === "post" ? node(r, r.L) : node(r, rx);
    if (h.via && r.role === "wall") {
      // the beam keeps its elevation, on the wall line: on the jamb studs (pier split) or on a gable post
      const w = pointAt(r, rx);
      coord.set(find(k), [w[0], w[1], coord.get(find(k))![2]]);
      if (h.via === "jamb") jambs.set(`${r.key}|${rx}`, [...(jambs.get(`${r.key}|${rx}`) ?? []), k]);
      else gables.push({ wall: r, top: k, bottom: rk });
      continue;
    }
    if (slide) {
      uprights.push({ beam: st.obj, top: k, bottom: rk });
      continue;
    }
    parent.set(find(k), find(rk));
    if (p.rigidConcrete && st.obj.inst.m.kind === "concreteBeam" && r.inst.m.kind === "concreteColumn")
      cast.push({ beam: st.obj, column: r, at: k });
  }
  // the joint is at mid-depth of the deepest beam
  for (const { beam, at } of cast) {
    const c = coord.get(find(at))!;
    const deepest = cast
      .filter((q) => find(q.at) === find(at))
      .reduce((a, q) => (q.beam.a[2] < a.a[2] ? q.beam : a), beam);
    coord.set(find(at), [c[0], c[1], deepest.a[2]]);
  }
  const joints = new Set(cast.map((q) => find(q.at)));
  const isCast = (o: Obj, s: number) =>
    (o.inst.m.kind === "concreteBeam" || o.inst.m.kind === "concreteColumn") && joints.has(find(node(o, s)));
  for (const { a, s, b, t } of meet) join(node(a, nearest(a.stations, s)), node(b, nearest(b.stations, t)));
  for (const { pad, o, s } of padOn) join(padNode(pad), node(o, nearest(o.stations, s)));
  for (const { top, bottom } of uprights) coord.set(find(top), add3(coord.get(find(bottom))!, [0, 0, UPRIGHT]));
  // beam interior nodes on the line between its resolved ends (bottom-up, so a girder is placed first)
  for (const o of [...objs.values()].filter((x) => x.role === "beam").sort((x, y) => x.inst.top - y.inst.top)) {
    const a = coord.get(find(node(o, 0)))!;
    const b = coord.get(find(node(o, o.L)))!;
    for (const s of o.stations) {
      const k = node(o, s);
      if (find(k) === k && s > 0 && s < o.L)
        coord.set(k, add3(a, mul3([b[0] - a[0], b[1] - a[1], b[2] - a[2]], s / o.L)));
    }
  }
  // the diaphragm does not hold a sloped beam along its slope, nor the headers that hang from it
  const loose = new Set<string>();
  for (const o of objs.values()) if (o.slope) for (const s of o.stations) if (s > 0) loose.add(find(node(o, s)));
  for (const o of objs.values())
    if (o.role === "beam" && [0, o.L].every((s) => loose.has(find(node(o, s)))))
      for (const s of o.stations) loose.add(find(node(o, s)));
  // every node used by an element gets an index
  const index = new Map<string, number>();
  const nodes: FrameNode[] = [];
  const idx = (k: string) => {
    const r = find(k);
    if (!index.has(r)) {
      index.set(r, nodes.length);
      const c = coord.get(r)!;
      nodes.push({ x: c[0], y: c[1], z: c[2], fix: [...(loose.has(r) ? FREE : BRACED)] as Dofs });
    }
    return index.get(r)!;
  };

  // ---------------- elements ----------------
  const els: FrameElement[] = [];
  const info: FrameElementInfo[] = [];
  const push = (
    o: Obj,
    i: number,
    j: number,
    sec: Omit<FrameElement, "i" | "j">,
    role: FrameElementInfo["role"],
    s: number,
    piece: Pick<FrameElementInfo, "steel" | "b" | "d"> = {},
  ) => {
    if (i === j) return -1;
    els.push({ i, j, ...sec });
    info.push({ key: o.key, memberId: o.inst.m.id, mark: o.inst.m.mark, role, s, ...piece });
    return els.length - 1;
  };
  const rect = (E: number, b: number, d: number, G = E / 16) => ({
    E,
    G,
    A: b * d,
    Iz: (b * d ** 3) / 12,
    Iy: (d * b ** 3) / 12,
    J: Math.min(b, d) ** 3 * Math.max(b, d) * (1 / 3 - 0.21 * (Math.min(b, d) / Math.max(b, d))),
  });
  /** the standard piece of a beam or post, for the exports */
  const pieceOf = (m: MemberSpec) => {
    if (m.kind === "steelBeam" || m.kind === "steelColumn") return { steel: m.shape };
    if (m.kind === "concreteBeam") return { b: m.b, d: m.h };
    // a column's local y is along X, its b
    if (m.kind === "concreteColumn") return { b: m.h, d: m.b };
    if (m.kind !== "beam" && m.kind !== "post") return {};
    const s = woodSection(m.material);
    return { b: s.b, d: s.d };
  };
  const steel = (name: string) => {
    const sh = steelShape(name);
    return { E: 29e6, G: 11.2e6, A: sh.A, Iz: sh.Ix, Iy: sh.Iy, J: sh.J };
  };
  /** cracked concrete section, b x h in */
  const cracked = (b: number, h: number, k: number) => {
    const g = rect(concreteE(p.criteria.concrete.fc), b, h, concreteE(p.criteria.concrete.fc) / 2.4);
    const As = (5 / 6) * b * h;
    return { ...g, Iz: k * g.Iz, Iy: k * g.Iy, J: k * g.J, ...(p.rigidConcrete ? { Ay: As, Az: As } : {}) };
  };
  // o.els is aligned with the stations (-1: two stations on one node, no element); pinned chain ends
  const release = (o: Obj) => {
    const ok = o.els.flatMap((e, i) => (e >= 0 ? [{ e, i }] : []));
    if (!ok.length) return;
    const last = ok[ok.length - 1];
    if (!isCast(o, o.stations[ok[0].i])) els[ok[0].e].relI = BENDING;
    if (!isCast(o, o.stations[last.i + 1])) els[last.e].relJ = BENDING;
  };
  for (const o of objs.values()) {
    const m = o.inst.m;
    if (o.role === "beam") {
      let sec;
      if (m.kind === "steelBeam") sec = steel(m.shape);
      else if (m.kind === "concreteBeam") {
        sec = cracked(m.b, m.h, CRACKED.beam);
        // the twist of a beam cast with its columns only follows the joints: no torsional stiffness (1 % left)
        if (p.rigidConcrete) sec.J *= 0.01;
      } else if (m.kind === "beam") {
        const s = woodSection(m.material);
        const EI = analysisOf(design.outcomes.get(m.id)?.result)?.analysis.EI;
        const base = rect(E_WOOD, s.b, s.d);
        // the analysis of a sloped beam has EI cos θ over its plan length
        const E = EI && (EI * Math.hypot(1, o.slope ?? 0)) / base.Iz;
        sec = E ? { ...base, E, G: E / 16 } : base;
      }
      if (!sec) continue;
      for (let k = 0; k + 1 < o.stations.length; k++) {
        o.els.push(
          push(o, idx(node(o, o.stations[k])), idx(node(o, o.stations[k + 1])), sec, "beam", o.stations[k], pieceOf(m)),
        );
      }
      release(o);
      const first = els[o.els.find((e) => e >= 0) ?? -1];
      if (o.slope && first) first.relI = IN_PLANE;
    } else if (o.role === "footing") {
      const f = spec(o.inst);
      for (let k = 0; k + 1 < o.stations.length; k++) {
        const [s, t] = [o.stations[k], o.stations[k + 1]];
        const at = widest(f, wideOf(o), (s + t) / 2);
        const [b, d] = [at.B * 12, at.h];
        const gross = rect(concreteE(p.criteria.concrete.fc), b, d);
        // no torsional stiffness (1 % left, so that a strip on its own does not spin)
        const share = wallShare(wallsOf(o), (s + t) / 2, gross.E, b, d);
        const sec = { ...gross, Iz: gross.Iz / (1 - share), J: 0.01 * gross.J };
        o.els.push(push(o, idx(node(o, s)), idx(node(o, t)), sec, "footing", s, { b, d }));
      }
    } else if (o.role === "post") {
      const sec =
        m.kind === "steelColumn"
          ? steel(m.shape)
          : m.kind === "post"
            ? (() => {
                const s = woodSection(m.material);
                return rect(E_WOOD, s.b, s.d);
              })()
            : m.kind === "concreteColumn"
              ? cracked(m.h, m.b, CRACKED.column)
              : undefined;
      if (!sec) continue;
      // a cast column stands on its footing without a hinge: the support itself turns
      const turns =
        p.rigidConcrete &&
        !springs &&
        m.kind === "concreteColumn" &&
        seats.some((t) => t.obj === o && t.hit && !t.hit.covered && isFooting(t.hit.recv));
      const rel = {
        ...(isCast(o, 0) || turns ? {} : { relI: BENDING }),
        ...(isCast(o, o.L) ? {} : { relJ: BENDING }),
      };
      o.els.push(push(o, idx(node(o, 0)), idx(node(o, o.L)), { ...sec, ...rel }, "post", 0, pieceOf(m)));
    } else {
      const st = o.stations;
      const studs =
        m.kind === "wall" ? m : m.kind === "shearWall" ? { size: m.stud.size, spacing: m.stud.spacing } : undefined;
      const stud = studs ? (dressed(studs.size) ?? { b: 1.5, d: 5.5 }) : undefined;
      const tWall = m.kind === "masonryWall" ? m.t : 8;
      const open = m.kind === "wall" ? m.openings : [];
      const inOpening = (s: number) => open.some((q) => s > q.x1 + SNAP && s < q.x2 - SNAP);
      st.forEach((s, k) => {
        const hd = headerAt(o, s);
        if (hd) {
          // cripple: top plate to the header below
          const e = push(
            o,
            idx(node(o, s)),
            idx(node(hd.beam, nearest(hd.beam.stations, recvX(hd.beam, pointAt(o, s))))),
            { ...(stud ? rect(E_STUD, stud.b, stud.d) : rect(E_MASONRY, tWall, 12)), relI: BENDING, relJ: BENDING },
            "pier",
            s,
          );
          if (e >= 0) o.piers.set(s, e);
          return;
        }
        if (inOpening(s)) return;
        const trib = ((st[Math.min(st.length - 1, k + 1)] - st[Math.max(0, k - 1)]) / 2) * 12; // in
        const sec = stud
          ? { ...rect(E_STUD, stud.b, stud.d), A: (stud.b * stud.d * Math.max(trib, studs!.spacing)) / studs!.spacing }
          : { ...rect(E_MASONRY, tWall, Math.max(trib, 12)) };
        // top → header bearings on the jamb studs (highest first) → base
        const chain = [
          node(o, s),
          ...(jambs.get(`${o.key}|${s}`) ?? []).sort((x, y) => coord.get(find(y))![2] - coord.get(find(x))![2]),
          node(o, s, true),
        ];
        for (let c = 0; c + 1 < chain.length; c++) {
          const e = push(o, idx(chain[c]), idx(chain[c + 1]), { ...sec, relI: BENDING, relJ: BENDING }, "pier", s);
          if (e >= 0 && c === chain.length - 2) o.piers.set(s, e);
        }
      });
      const plates = m.kind === "wall" ? m.topPlates : 2;
      const pd = stud?.d ?? 5.5;
      for (let k = 0; k + 1 < st.length; k++) {
        const mid = (st[k] + st[k + 1]) / 2;
        // a separate header member below carries the opening: the top plates span between cripples
        const q = headers.get(o.key)?.some((h) => mid > h.lo && mid < h.hi)
          ? undefined
          : open.find((x) => mid > x.x1 && mid < x.x2);
        const h = q ? (dressed(q.header ?? "4x8") ?? { b: 3.5, d: 7.25 }) : undefined;
        const sec = h
          ? rect(E_WOOD, h.b, h.d)
          : { ...rect(E_WOOD, pd, 1.5 * plates), Iz: (plates * pd * 1.5 ** 3) / 12 };
        o.els.push(push(o, idx(node(o, st[k])), idx(node(o, st[k + 1])), sec, "plate", st[k]));
      }
      release(o);
    }
  }

  // gable posts: ridge beam end down to the wall top
  for (const g of gables)
    push(g.wall, idx(g.top), idx(g.bottom), { ...rect(E_WOOD, 3.5, 3.5), relI: BENDING, relJ: BENDING }, "post", 0);

  for (const g of uprights)
    push(g.beam, idx(g.top), idx(g.bottom), { ...rect(E_WOOD, 3.5, 3.5), relI: BENDING, relJ: BENDING }, "post", 0);

  // supports
  const out: FrameSupport[] = [];
  for (const s of supports) {
    const r = find(s.key);
    if (!index.has(r)) continue;
    const n = index.get(r)!;
    if (!s.src) nodes[n].fix = (slides.has(s.key) ? [F, F, T, F, F, F] : [...PINNED]) as Dofs;
    // two stations of a wall on one node of a footing: one bearing
    else if (out.some((q) => q.node === n && q.src === s.src && q.memberId === s.memberId && q.k === s.k)) continue;
    const { key: _, ...rest } = s;
    out.push({ node: n, ...rest });
  }
  const soil: FrameSoil | undefined = springs
    ? { ...subgrade(p), springs: [], strips: [], direct: new Map() }
    : undefined;
  if (soil) {
    const at = new Map<number, SoilSpring>();
    const put = (node: number, A: number, W: number) => {
      const q = at.get(node) ?? { node, A: 0, W: 0 };
      at.set(node, { node, A: q.A + A, W: q.W + W });
    };
    const { density } = p.criteria.soil;
    const weight = (f: { h: number; depth: number; soilOver?: number }) =>
      (150 * f.h) / 12 + (density * (f.soilOver ?? Math.max(0, f.depth - f.h))) / 12;
    const weightOf = (f: ReturnType<typeof spec>, A: number) =>
      (design.outcomes.get(f.id)?.result as FootingResult | undefined)?.weights.total ?? weight(f) * A;
    /** soil of area A over a stretch of a strip, on its nodes by the length each has */
    const spread = (o: Obj, from: number, to: number, A: number, W: number) => {
      const st = o.stations;
      st.forEach((s, i) => {
        const lo = Math.max(from, (s + (st[i - 1] ?? s)) / 2);
        const hi = Math.min(to, (s + (st[i + 1] ?? s)) / 2);
        if (hi > lo) put(idx(node(o, s)), (A * (hi - lo)) / (to - from), (W * (hi - lo)) / (to - from));
      });
    };
    for (const o of strips) {
      const f = spec(o.inst);
      // shortcut: where two strips cross, the soil under both is counted for each; split it when a corner governs
      spread(o, 0, o.L, f.B * o.L, weightOf(f, f.B) * o.L);
      soil.strips.push({
        ...{ key: o.key, mark: f.mark, k: o.inst.k, memberId: f.id, L: o.L, x: o.stations },
        nodes: o.stations.map((s) => idx(node(o, s))),
        wide: wideOf(o),
        walls: wallsOf(o),
      });
    }
    for (const { f, o, wide } of wallOn) {
      const [s, len] = [spec(o.inst), wide.to - wide.from];
      const more = Math.max(0, weight(f) * f.B - weight(s) * s.B);
      spread(o, wide.from, wide.to, Math.max(0, f.B - s.B) * len, more * len);
    }
    for (const i of pads) {
      const f = spec(i);
      const { B, L, h } = sizeOf(i);
      const on = padOn.filter((q) => q.pad === i);
      const len = on.reduce((a, q) => a + q.wide.to - q.wide.from, 0);
      // the soil under the strips it is cast with is theirs
      const A = B * L - on.reduce((a, q) => a + (q.wide.to - q.wide.from) * spec(q.o.inst).B, 0);
      if (A < 0.01) continue;
      const W = ((f.types?.length ? weight({ ...f, h }) * B * L : weightOf(f, B * L)) * A) / (B * L);
      if (!len) put(idx(padNode(i)), A, W);
      for (const { o, wide } of on) {
        const part = (wide.to - wide.from) / len;
        spread(o, wide.from, wide.to, A * part, W * part);
      }
    }
    soil.springs = [...at.values()];
    for (const s of soil.springs) nodes[s.node].kz = soil.ks * 144 * s.A;
  }

  // ---------------- loads by type ----------------
  const loads = new Map<CaseId, FrameLoad[]>(CASE_IDS.map((t) => [t, []]));
  /** a line / point load on a beam or wall top chain, in its own coordinate */
  const onChain = (
    o: Obj,
    t: MemberCase,
    ld: { x1: number; x2: number; w1: number; w2: number } | { x: number; P: number },
  ) => {
    const list = loads.get(t)!;
    const st = o.stations;
    // a member end that moved to its support (a post a little inside the drawn end) shortens the element:
    // positions scale to it, the load per foot of plan stays
    const f = (k: number) => lengthOf(nodes, els[o.els[k]]) / (st[k + 1] - st[k] || 1);
    if ("P" in ld) {
      if (!ld.P) return;
      const x = Math.min(o.L, Math.max(0, ld.x));
      const k = Math.max(
        0,
        Math.min(
          o.els.length - 1,
          st.findIndex((_, i) => i + 1 < st.length && x <= st[i + 1] + 1e-9),
        ),
      );
      if (!(o.els[k] >= 0)) return;
      list.push({ kind: "point", el: o.els[k], x: (x - st[k]) * f(k), P: ld.P, dir: DOWN });
      return;
    }
    if (!ld.w1 && !ld.w2) return;
    const w = (x: number) => (ld.x2 - ld.x1 < 1e-9 ? ld.w1 : ld.w1 + ((ld.w2 - ld.w1) * (x - ld.x1)) / (ld.x2 - ld.x1));
    for (let k = 0; k + 1 < st.length && k < o.els.length; k++) {
      const a = Math.max(ld.x1, st[k]);
      const b = Math.min(ld.x2, st[k + 1]);
      if (b - a > 1e-6 && o.els[k] >= 0) {
        const flat = cosOf(nodes, els[o.els[k]]);
        list.push({
          kind: "dist",
          el: o.els[k],
          x1: (a - st[k]) * f(k),
          x2: (b - st[k]) * f(k),
          w1: w(a) * flat,
          w2: w(b) * flat,
          dir: DOWN,
        });
      }
    }
  };
  const nodal = (o: Obj, t: MemberCase, P: number) => {
    const k = find(node(o, o.L));
    if (P && index.has(k)) loads.get(t)!.push({ kind: "node", node: index.get(k)!, F: [0, 0, -P, 0, 0, 0] });
  };

  for (const o of objs.values()) {
    const m = o.inst.m;
    const res = own.outcomes.get(m.id)?.result;
    if (o.role === "footing") {
      for (const e of spec(o.inst).extra) {
        if (e.kind === "point") onChain(o, e.type, { x: e.x ?? 0, P: e.P ?? 0 });
        else onChain(o, e.type, { x1: e.x1 ?? 0, x2: e.x2 ?? o.L, w1: e.w ?? 0, w2: e.w2 ?? e.w ?? 0 });
      }
    } else if (o.role === "beam") {
      const an: BeamAnalysis | undefined = analysisOf(res)?.analysis;
      for (const t of MEMBER_CASES)
        for (const l of (an?.byType[typeOf(t)]?.loads ?? []) as BeamLoad[]) {
          if (l.kind === "point") onChain(o, t, { x: l.x ?? 0, P: l.P ?? 0 });
          else
            onChain(o, t, {
              x1: l.x1 ?? 0,
              x2: l.x2 ?? 0,
              w1: l.w1 ?? 0,
              w2: l.kind === "udl" ? (l.w1 ?? 0) : (l.w2 ?? l.w1 ?? 0),
            });
        }
    } else if (o.role === "post") {
      const r = reactionsOf(own, m.id)[0];
      for (const t of MEMBER_CASES) nodal(o, t, r ? pointOf(r, t) : 0);
    } else
      for (const r of reactionsOf(own, m.id))
        for (const t of MEMBER_CASES) {
          if (!r.perFoot) {
            onChain(o, t, { x: r.x, P: pointOf(r, t) });
            continue;
          }
          // the wall's own load (self weight, entered loads) over a separate header goes to its jambs:
          // the wall above a window is mostly the opening, and the header carries what lands on the top plates
          const w = lineOf(r, t);
          let x0 = 0;
          for (const h of [...(headers.get(o.key) ?? [])].sort((x, y) => x.lo - y.lo)) {
            if (h.lo > x0) onChain(o, t, { x1: x0, x2: h.lo, w1: w, w2: w });
            onChain(o, t, { x: h.lo, P: (w * (h.hi - h.lo)) / 2 });
            onChain(o, t, { x: h.hi, P: (w * (h.hi - h.lo)) / 2 });
            x0 = Math.max(x0, h.hi);
          }
          if (o.L > x0) onChain(o, t, { x1: x0, x2: o.L, w1: w, w2: w });
        }
  }
  // joist / rafter / truss areas and anything else not in the frame: their reactions load what they bear on
  let lost = 0;
  let pushes = false;
  for (const h of hits) {
    // what hangs on a ledger comes with the ledger's own reaction
    if (objs.has(keyOf(h.src)) || h.covered || h.recv.m.kind === "ledger") continue;
    const r = reactionsOf(design, h.src.m.id)[h.support];
    if (!r) continue;
    pushes ||= !!r.Wdown;
    const recv = objs.get(keyOf(h.recv));
    const len = h.range ? h.range[1] - h.range[0] : 0;
    const [f1, f2] = (h.link.taper ?? [1, 1]).map((f) => f * h.link.factor);
    const mean = (f1 + f2) / 2;
    if (isFooting(h.recv)) {
      const fk = `${h.recv.m.id}#${h.recv.k}`;
      const on = soil?.direct ?? direct;
      const v = on.get(fk) ?? zero();
      for (const t of MEMBER_CASES) {
        const P = mean * (r.perFoot && h.range ? lineOf(r, t) * len : pointOf(r, t));
        v[t] += P;
        if (soil && !recv && P)
          loads.get(t)!.push({ kind: "node", node: idx(padNode(h.recv)), F: [0, 0, -P, 0, 0, 0] });
      }
      on.set(fk, v);
      if (!recv) continue;
    }
    if (!recv) {
      lost++;
      continue;
    }
    for (const t of MEMBER_CASES) {
      if (recv.role === "post") nodal(recv, t, mean * (r.perFoot && h.range ? lineOf(r, t) * len : pointOf(r, t)));
      else if (h.link.kind === "line" && r.perFoot) {
        const x1 = h.link.x1 ?? 0;
        const x2 = h.link.x2 ?? recv.L;
        onChain(recv, t, { x1, x2, w1: f1 * lineOf(r, t), w2: f2 * lineOf(r, t) });
      } else onChain(recv, t, { x: h.link.x ?? 0, P: mean * pointOf(r, t) });
    }
  }
  // wind and seismic: the overturning of each shear wall, up at one end and down at the other for a force along + X / Y
  const shear = shearWalls.flatMap(({ w, o, x0, x1 }): PlacedShear[] => {
    const [s0, s1] = [nearest(o.stations, x0), nearest(o.stations, x1)];
    const at = (s: number, bottom: boolean) => index.get(find(node(o, s, bottom)));
    const ends = [at(s0, false), at(s1, false), at(s0, true), at(s1, true)];
    if (ends.some((n) => n === undefined)) {
      notes.push(
        `${w.mark}: an end of the shear wall has no stud pier (an opening), so its overturning is not in the frame`,
      );
      return [];
    }
    const [t0, t1, b0, b1] = ends as number[];
    const P: PlacedShear["P"] = {};
    for (const c of LATERAL_CASES) {
      const V = w.V[c];
      if (!V) continue;
      P[c] = ((V * w.h) / (w.arm ?? s1 - s0)) * (o.u[c.endsWith("X") ? 0 : 1] < 0 ? -1 : 1);
      for (const [n, f] of [
        [t0, 0.5],
        [b0, 0.5],
        [t1, -0.5],
        [b1, -0.5],
      ])
        loads.get(c)!.push({ kind: "node", node: n, F: [0, 0, f * P[c], 0, 0, 0] });
    }
    return [{ ...w, key: o.key, s0, s1, base: [b0, b1], P }];
  });
  if (lost) notes.push(`${lost} bearing(s) of joist / truss areas land on members that are not in the frame model`);
  notes.push(
    "Frame braced by the diaphragms and shear walls: horizontal translations and rotation about Z restrained at every node.",
    shear.length
      ? "Wind and seismic: the force of each shear wall from its design (lateral analysis, strength level, seismic ρ Q_E) acts as its overturning, V h / b up at one end and down at the other, along + X and + Y; the combinations take both ways."
      : "Wind and seismic on shear walls are not in the frame: no placed shear wall has a force from the lateral analysis.",
    "Joist, rafter, truss and slab areas and stairs are not frame members: their bearing reactions are applied to the members under them (one-way distribution).",
    ...([...objs.values()].some((o) => o.inst.m.kind === "concreteBeam" || o.inst.m.kind === "concreteColumn")
      ? [
          `Concrete members have cracked sections: ${CRACKED.beam} Ig for beams, ${CRACKED.column.toFixed(2)} Ig for columns (ACI 318-19 Table 6.6.3.1.1(a)).`,
        ]
      : []),
    ...(cast.length ? CAST_NOTES : []),
    ...(soil && pads.some((i) => spec(i).extra.length)
      ? ["Loads entered on a pad are in its own design, not in the frame."]
      : []),
    `No pattern loading in the frame${cast.length ? ", only in the checks of concrete cast together" : ""} (the member designs pattern L and Lr per ASCE 7 §4.3.3, S per §7.5).`,
  );
  const cases: FrameCase[] = CASE_IDS.filter((t) => loads.get(t)!.length && (t !== DOWN_CASE || pushes)).map((t) => ({
    id: t,
    loads: loads.get(t)!,
  }));
  const at = new Map(
    cast.flatMap(({ at, column: { inst } }): [number, { b: number; h: number }][] =>
      inst.m.kind === "concreteColumn" ? [[idx(at), { b: inst.m.b, h: inst.m.h }]] : [],
    ),
  );
  return {
    ...{ nodes, els, info, cases, objs: [...objs.values()], supports: out, direct, shear, soil, notes },
    ...(at.size ? { cast: at } : {}),
  };
}

// ===================================== results =====================================

export interface MemberCompare {
  memberId: string;
  mark: string;
  /** placed location (0: the member's own plan location) */
  k: number;
  kind: MemberSpec["kind"];
  quantity: string;
  unit: string;
  design: number;
  frame: number;
  combo: string;
}

export interface FrameResult {
  model: FrameModel;
  /** the load cases of the model, then what the soil takes back in the combinations that lift a footing */
  sol: FrameSolution;
  /** where each case is in sol.cases and in forces */
  ix: Map<CaseId, number>;
  /** what each support takes by case, lb, up +; on springs, what stands on the footing there */
  reactions: { support: FrameSupport; v: CaseVector }[];
  soil?: SoilResult;
  /** concrete beams and columns cast together, with the frame moments */
  concrete?: CastResult;
  rcDesign?: RcDesign[];
  /** the strength combinations, where a check of the frame takes them */
  strength?: FrameCombo[];
  /** ASD combinations of all cases, wind and seismic each way */
  combos: FrameCombo[];
  /** the gravity ones of them (D, L, Lr, S): compared with the member designs */
  gravity: FrameCombo[];
  /** shear walls and the members under them with the wind and seismic cases */
  lateral?: FrameLateral;
  /** per element, per case: internal forces */
  forces: ElementForces[][];
  /** frame diagrams per member location, for the 3D view (key id#k) */
  elements: Map<string, ElementResult>;
  /** footing reactions by type (frame supports + area loads landing straight on it), lb */
  footings: {
    memberId: string;
    mark: string;
    k: number;
    byType: CaseVector;
    /** largest down in the gravity combinations, and through the links in the design */
    asd: number;
    combo: string;
    design: number;
    /** largest and least (net uplift −) of all combinations */
    all: { max: number; min: number; cMax: string; cMin: string };
  }[];
  compare: MemberCompare[];
  ms: number;
}

function envelope(byType: CaseVector[], combos: FrameCombo[]) {
  let max = -Infinity;
  let min = Infinity;
  let cMax = "";
  let cMin = "";
  for (const c of combos)
    for (const v of byType) {
      const x = combineCases(v, c);
      if (x > max) [max, cMax] = [x, c.label];
      if (x < min) [min, cMin] = [x, c.label];
    }
  return { max, min, cMax, cMin };
}

/** equilibrium of each load case, lb: the vertical loads on the frame, straight on the footings, and the reactions */
export function statics(r: FrameResult): { id: string; applied: number; direct: number; R: number; ok: boolean }[] {
  return r.model.cases.map((c, i) => {
    let applied = 0;
    let gross = 1; // the up and down forces of a wind or seismic case add to zero
    for (const l of c.loads) {
      const P = l.kind === "node" ? -l.F[2] : l.kind === "point" ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1);
      applied += P;
      gross += Math.abs(P);
    }
    const R = r.sol.cases[i].R.reduce((s, v) => s + v[2], 0);
    const direct = [...r.model.direct.values()].reduce((s, v) => s + v[c.id as "D"], 0);
    return { id: c.id, applied, direct, R, ok: Math.abs(R - applied) <= 1e-6 * gross };
  });
}

/** the frame's results for one load case, one combination, or the envelope of the ASD combinations */
export interface FrameView {
  elements: Map<string, ElementResult>;
  /** axial force along posts and wall piers, lb, compression + */
  axial: { memberId: string; mark: string; role: "post" | "pier"; a: Vec; b: Vec; N: [number, number] }[];
  /** at the supports (footings and the supports the frame added), lb, up + */
  reactions: { mark: string; at: Vec; value: number; combo: string }[];
  /** pressure along the strip footings on soil springs */
  soil: StripResult[];
}

/** choices for frameView: "env", the load cases present, then the combinations by label */
export const frameChoices = (r: FrameResult): { cases: string[]; combos: string[] } => ({
  cases: r.model.cases.map((c) => c.id),
  combos: [...new Set(r.combos.map((c) => c.label))],
});

export function frameView(r: FrameResult, design: ProjectDesign, choice: string, p: Project): FrameView {
  const { model, forces, ix } = r;
  const combos: FrameCombo[] =
    choice === "env"
      ? r.combos
      : model.cases.some((c) => c.id === choice)
        ? [{ ...r.combos[0], label: choice, factors: { [choice]: 1 } }]
        : r.combos.filter((c) => c.label === choice);
  const at = (k: number, j: number, f: (e: ElementForces, j: number) => number) =>
    vectorOf(ix, (i) => f(forces[k][i], j));
  const worst = (e: { max: number; min: number; cMax: string; cMin: string }): [number, string] =>
    Math.abs(e.max) >= Math.abs(e.min) ? [e.max, e.cMax] : [e.min, e.cMin];

  const elements = new Map<string, ElementResult>();
  const axial: FrameView["axial"] = [];
  for (const o of model.objs) {
    const els = o.els.filter((e) => e >= 0);
    if ((o.role === "beam" || o.role === "footing") && els.length)
      elements.set(
        o.key,
        beamResult(
          o,
          model,
          forces,
          at,
          combos,
          design,
          choice === "env" ? ENVELOPE : `3D frame: ${choice} (absolute deflection)`,
        ),
      );
    for (const k of o.role === "post" ? els : o.role === "wall" ? o.piers.values() : []) {
      if (k < 0) continue;
      const e = model.els[k];
      const n = forces[k][0].x.length - 1;
      const pt = (i: number): Vec => [model.nodes[i].x, model.nodes[i].y, model.nodes[i].z];
      const N = (j: number) => worst(envelope([at(k, j, (f, jj) => -f.N[jj])], combos))[0];
      axial.push({
        memberId: o.inst.m.id,
        mark: o.inst.m.mark,
        role: o.role === "post" ? "post" : "pier",
        a: pt(e.i),
        b: pt(e.j),
        N: [N(0), N(n)],
      });
    }
  }
  const reactions = r.reactions.map(({ support, v }) => {
    const n = model.nodes[support.node];
    const [value, combo] = worst(envelope([v], combos));
    return { mark: support.mark, at: [n.x, n.y, n.z] as Vec, value, combo };
  });
  const soil = r.soil && model.soil ? soilResult(p, model, r.sol, ix, forces, combos, []).strips : [];
  return { elements, axial, reactions, soil };
}
const ENVELOPE = "3D frame: ASD envelope (absolute deflection, support movement included)";

type AtType = (k: number, j: number, f: (ef: ElementForces, j: number) => number) => CaseVector;

/** diagrams of one frame beam, station by station, as the 3D view draws them */
function beamResult(
  o: Obj,
  model: FrameModel,
  forces: ElementForces[][],
  atType: AtType,
  combos: FrameCombo[],
  design: ProjectDesign,
  basis: string,
): ElementResult {
  const { x, M, V, D } = beamStations(o, model, forces, atType);
  const env = (vs: CaseVector[]) => vs.map((v) => envelope([v], combos));
  const Me = env(M);
  const Ve = env(V);
  const De = env(D);
  return {
    a: o.a as Vec,
    b: add3(o.a, [o.u[0] * o.L, o.u[1] * o.L, (o.slope ?? 0) * o.L]) as Vec,
    total: o.L,
    supports: reactionsOf(design, o.inst.m.id).map((r) => Math.min(o.L, Math.max(0, r.x))),
    x,
    Mmax: Me.map((e) => e.max),
    Mmin: Me.map((e) => e.min),
    shearX: x,
    Vmax: Ve.map((e) => e.max),
    Vmin: Ve.map((e) => e.min),
    defl: De.map((e) => (Math.abs(e.max) > Math.abs(e.min) ? e.max : e.min)),
    basis,
    loads: {},
    typical: false,
  };
}

function beamStations(o: Obj, model: FrameModel, forces: ElementForces[][], atType: AtType) {
  const x: number[] = [];
  const M: CaseVector[] = [];
  const V: CaseVector[] = [];
  const D: CaseVector[] = [];
  // on a slope: stations in plan, and shear and deflection vertical, as in the member design
  for (const k of o.els.filter((e) => e >= 0)) {
    const cos = cosOf(model.nodes, model.els[k]);
    const s0 = model.info[k].s;
    forces[k][0].x.forEach((xx, j) => {
      x.push(s0 + xx * cos);
      M.push(atType(k, j, (f, jj) => f.Mz[jj]));
      V.push(atType(k, j, (f, jj) => f.Vy[jj] / cos));
      D.push(atType(k, j, (f, jj) => -f.dy[jj] / cos));
    });
  }
  return { x, M, V, D };
}

/** what one member puts on a footing on springs at a node, in one solved case, lb, + down */
function standsOn(model: FrameModel, sol: FrameSolution, s: FrameSupport, i: number): number {
  let P = 0;
  model.info.forEach((q, k) => {
    const e = model.els[k];
    if (q.key !== s.src || (e.i !== s.node && e.j !== s.node)) return;
    const { ex, ey, ez } = sol.axes[k];
    const f = sol.cases[i].end[k][e.i === s.node ? 0 : 1];
    P += f[0] * ex[2] + f[1] * ey[2] + f[2] * ez[2];
  });
  // half of the chord force of a shear wall is applied at its base
  for (const w of model.shear)
    if (w.key === s.src)
      w.base.forEach((n, end) => {
        if (n === s.node) P += ((w.P[sol.cases[i].id as LateralCase] ?? 0) / 2) * (end ? 1 : -1);
      });
  return P;
}

const done = new WeakMap<ProjectDesign, { p: Project; r: FrameResult }>();
/** a frame solved elsewhere (in the background): analyseFrame gives it back for the same project and design */
export const keepFrame = (p: Project, design: ProjectDesign, r: FrameResult) => void done.set(design, { p, r });

export const solvedFrame = (p: Project, design: ProjectDesign): FrameResult | undefined => {
  const known = done.get(design);
  return known?.p === p ? known.r : undefined;
};

/** solved once for a project and its design; say: what it is doing */
export function analyseFrame(p: Project, design: ProjectDesign, say: (text: string) => void = () => {}): FrameResult {
  const known = solvedFrame(p, design);
  if (known) return known;
  const r = solve(p, design, say);
  keepFrame(p, design, r);
  return r;
}

function solve(p: Project, design: ProjectDesign, say: (text: string) => void): FrameResult {
  const t0 = performance.now();
  say("Forming the 3D frame from the drawn members");
  const model = buildFrame(p, design);
  say(
    `Assembling and solving the stiffness matrix: ${model.nodes.length} joints, ${model.els.length} members, ${model.cases.length} load cases`,
  );
  // the joints are held sideways, so a level beam whose ends rest at different heights would strut between them and
  // lift or load what it frames into: it carries by bending alone
  const level = new Set(
    model.objs.flatMap((o) => (o.role === "footing" || (o.role === "beam" && !o.slope) ? o.els : [])),
  );
  const els = model.els.map((e, k) => (level.has(k) ? { ...e, A: e.A * 1e-6 } : e));
  const sol = solveFrame(model.nodes, els, model.cases);
  // walls at an angle make a nonparallel system: both directions act together, as in the wall design
  const both = p.members.some((m) => m.kind === "shearWall" && m.skew && m.plan);
  const ids = model.cases.map((c) => c.id);
  const ix = new Map(ids.map((c, i) => [c as CaseId, i]));
  let combos = frameCombos(design.ctx, ids, both);
  let strength = model.soil || model.cast ? frameCombos(design.ctx, ids, both, "LRFD") : [];
  if (model.soil) {
    const n = combos.length;
    const lift = liftOff(sol, model.soil, ix, [...combos, ...strength]);
    [combos, strength] = [lift.combos.slice(0, n), lift.combos.slice(n)];
    for (const c of lift.cases) ix.set(c.id as CaseId, sol.cases.push(c) - 1);
  }
  const gravity = combos.filter((c) => !isLateral(c));
  say("Calculating member forces and joint displacements");
  // one set of stations per element for every case (load edges of all cases), so the cases combine
  const cutsOf = (k: number) =>
    model.cases.flatMap((c) =>
      c.loads.flatMap((l) =>
        l.kind === "dist" && l.el === k ? [l.x1, l.x2] : l.kind === "point" && l.el === k ? [l.x] : [],
      ),
    );
  const forces = els.map((e, k) => {
    const cuts = cutsOf(k);
    // an element of a footing is short: its ends and middle
    const n = model.info[k].role === "footing" ? 2 : 24;
    return sol.cases.map((c, i) => elementForces(e, k, sol, c, model.cases[i]?.loads ?? [], n, cuts));
  });
  // station value by type → vector
  const atType = (k: number, j: number, f: (ef: ElementForces, j: number) => number) =>
    vectorOf(ix, (i) => f(forces[k][i], j));

  say(`Combining the load cases: ${combos.length} combinations`);
  const elements = new Map<string, ElementResult>();
  const compare: MemberCompare[] = [];
  for (const o of model.objs) {
    const m = o.inst.m;
    if (!o.els.some((e) => e >= 0)) continue;
    if (o.role === "beam" || o.role === "footing")
      elements.set(o.key, beamResult(o, model, forces, atType, combos, design, ENVELOPE));
    if (o.role === "beam") {
      const { M, V } = beamStations(o, model, forces, atType);
      // member design, same gravity combinations, no patterning
      const an = analysisOf(design.outcomes.get(m.id)?.result)?.analysis;
      if (an) {
        const n = an.x.length;
        const dv = (f: (c: { M: number[]; VL: number[]; VR: number[] }, i: number) => number) =>
          Array.from({ length: n }, (_, i) => {
            const v = zero();
            for (const t of LOAD_TYPES) if (t in an.byType) v[t] = f(an.byType[t], i);
            return v;
          });
        const dM = envelope(
          dv((c, i) => c.M[i]),
          gravity,
        );
        const dV = envelope([...dv((c, i) => c.VL[i]), ...dv((c, i) => c.VR[i])], gravity);
        const fM = envelope(M, gravity);
        const fV = envelope(V, gravity);
        const row = (quantity: string, unit: string, design: number, frame: number, combo: string) =>
          compare.push({
            memberId: m.id,
            mark: m.mark,
            k: o.inst.k,
            kind: m.kind,
            quantity,
            unit,
            design,
            frame,
            combo,
          });
        row("M max (+)", "lb-ft", dM.max, fM.max, fM.cMax);
        // hogging only where it matters (continuous spans, cantilevers), not round-off at a pinned end
        if (Math.min(dM.min, fM.min) < -Math.max(100, 0.05 * Math.max(dM.max, fM.max)))
          row("M min (−)", "lb-ft", dM.min, fM.min, fM.cMin);
        row(
          "|V| max",
          "lb",
          Math.max(dV.max, -dV.min),
          Math.max(fV.max, -fV.min),
          fV.max > -fV.min ? fV.cMax : fV.cMin,
        );
      }
    } else if (o.role === "post") {
      const k = o.els[0];
      if (k < 0) continue;
      const N = atType(k, 0, (f, j) => -f.N[j]);
      const e = envelope([N], gravity);
      const r = reactionsOf(design, m.id)[0];
      compare.push({
        memberId: m.id,
        mark: m.mark,
        k: o.inst.k,
        kind: m.kind,
        quantity: "P axial (compression)",
        unit: "lb",
        design: r ? envelope([{ ...zero(), ...r.byType }], gravity).max : 0,
        frame: e.max,
        combo: e.cMax,
      });
    }
  }

  // footing reactions, per placed location (a typical footing is designed once for one location)
  const byFooting = new Map<string, { memberId: string; mark: string; k: number; v: CaseVector }>();
  const at = (memberId: string, k: number, mark: string) => {
    const key = `${memberId}#${k}`;
    const f = byFooting.get(key) ?? { memberId, mark, k, v: zero() };
    byFooting.set(key, f);
    return f;
  };
  const seen = new Set<number>();
  const reactions = model.supports.flatMap((s) => {
    if (s.src) return [{ support: s, v: vectorOf(ix, (i) => standsOn(model, sol, s, i)) }];
    if (seen.has(s.node)) return []; // one node, one reaction
    seen.add(s.node);
    return [{ support: s, v: vectorOf(ix, (i) => sol.cases[i].R[s.node][2]) }];
  });
  for (const { support: s, v } of reactions) {
    if (s.why !== "footing" || !s.memberId) continue;
    const f = at(s.memberId, s.k ?? 0, s.mark);
    for (const t of ix.keys()) f.v[t] = (f.v[t] ?? 0) + v[t];
  }
  for (const [key, v] of model.soil?.direct ?? model.direct) {
    const [id, k] = [key.slice(0, key.lastIndexOf("#")), Number(key.slice(key.lastIndexOf("#") + 1))];
    const f = at(id, k, p.members.find((m) => m.id === id)?.mark ?? id);
    for (const t of MEMBER_CASES) f.v[t] += v[t];
  }
  const footings = [...byFooting.values()].map((f) => {
    const e = envelope([f.v], gravity);
    const linked = design.outcomes.get(f.memberId)?.linked ?? [];
    const m = p.members.find((x) => x.id === f.memberId);
    const L = m?.plan ? Math.hypot((m.plan.x2 ?? m.plan.x1) - m.plan.x1, (m.plan.y2 ?? m.plan.y1) - m.plan.y1) : 0;
    const dv = zero();
    for (const l of linked) dv[l.type] += l.kind === "point" ? (l.P ?? 0) : (l.w ?? 0) * ((l.x2 ?? L) - (l.x1 ?? 0));
    return {
      memberId: f.memberId,
      mark: f.mark,
      k: f.k,
      byType: f.v,
      asd: e.max,
      combo: e.cMax,
      design: envelope([dv], gravity).max,
      all: envelope([f.v], combos),
    };
  });
  for (const f of footings)
    compare.push({
      memberId: f.memberId,
      mark: f.mark,
      k: f.k,
      kind: p.members.find((m) => m.id === f.memberId)?.kind ?? "footing",
      quantity: "Total down (ASD)",
      unit: "lb",
      design: f.design,
      frame: f.asd,
      combo: f.combo,
    });
  const { respond: _, ...solved } = sol;
  const r: FrameResult = {
    model,
    sol: solved,
    ix,
    reactions,
    combos,
    gravity,
    forces,
    elements,
    footings,
    compare,
    ms: 0,
  };
  if (strength.length) r.strength = strength;
  if (model.soil) r.soil = soilResult(p, model, sol, ix, forces, combos, strength);
  if (model.cast) {
    say("Checking the concrete beams and columns with the frame moments");
    r.concrete = castResult(design, model, els, sol, ix, strength);
    r.rcDesign = rcGroups(p, model);
  }
  r.lateral = frameLateral(p, design, r);
  r.ms = performance.now() - t0;
  return r;
}
