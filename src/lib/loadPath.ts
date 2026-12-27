/**
 * Gravity load path from the plan geometry (RAM-style connectivity): every support of a placed
 * member (joist-area bearing lines, beam ends, post and column bases, wall base lines and stud
 * packs) is matched to the member directly below it (beam, bearing wall, post, column or footing),
 * and each match becomes a load-path link. The existing link solver then carries the reactions
 * down level by level, so the takedown reaches the footings without links entered by hand.
 *
 * Matching (ft): plan within PLAN_TOL of the receiver's line / point; the receiver's top no higher
 * than the bearing (a standing member's base, or a horizontal member's top for flush framing on
 * hangers) and at most MAX_GAP below it (floor framing between stacked walls). A receiver below
 * the bearing wins over flush framing, then the highest; a bearing line is shared between the
 * receivers along it. A beam end on a wall line but inside the wall's height (a header) bears on the jamb
 * studs, and the loads of the wall over it are the header's, not the wall's; a ridge beam end above a wall's
 * top plate bears on a post in the gable-end framing.
 *
 * A typical member placed at several locations takes the links of its most heavily loaded
 * location only (it is designed once, for the governing case).
 */

import { LOAD_TYPES, type LoadVector } from "@/engine/core/loads";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import type { LinkedLoad, MemberSpec, Project } from "@/engine/project/schema";
import { newId } from "@/engine/project/templates";
import { AREAS, BEAMS, isBeam, isPost, isTruss, ON_GRADE, POSTS, STANDING, WALLS } from "./kinds";
import { analysisOf, areaBox, beamRise, buildMember, dressed, placedMembers, type Placed, type Vec } from "./model3d";
import { roofBearings, type RoofEdge } from "./roof";
import { flightOn, stringersOf } from "./stairs";

export const PLAN_TOL = 0.75;
export const MAX_GAP = 1.5;
/** a beam landing this close to the end of another meets it at the corner, ft */
const CORNER = 0.5;
/** stacked posts: floor depth between a post base and the post below (joists over a beam, squash blocks between), ft */
const MAX_STACK = 3;
const FLUSH_TOL = 0.1;
/** roof beams and rafters of different depth that meet at the same surface, ft */
const MIXED = 0.6;
const ROOF_BEAM = new Set(["ridge", "hip", "valley"]);
const ROOF_EDGE: Record<RoofEdge, string> = {
  eave: "Plate",
  high: "High side",
  ridge: "Ridge",
  hip: "Hip",
  valley: "Valley",
  opening: "Header",
  rake: "Rake",
};

export type P2 = [number, number];

interface Reaction {
  name: string;
  x: number;
  byType: LoadVector;
  perFoot?: LoadVector;
}

export interface Inst {
  m: Placed;
  /** location number of a typical member (0: the member's own plan) */
  k: number;
  a: P2;
  b: P2;
  top: number;
  bottom: number;
  /** width of its widest piece, ft: a wall's thickness, a beam's width */
  w: number;
}

interface Bearing {
  support: number;
  name: string;
  /** a point, or a line a → b */
  a: P2;
  b?: P2;
  z: number;
  /** highest receiver top allowed (flush framing: the member's own top) */
  zMax: number;
  line: boolean;
  r: Reaction;
  /** the reaction comes down more than once: rafters on both sides of a ridge beam */
  factor?: number;
  /** the part of the reaction per foot at a and at b: jack rafters along a hip or valley */
  taper?: [number, number];
  /** the line rises this much from a to b: what carries it does too, ft */
  climb?: number;
  /** the highest receiver first: a wall under an eave before the roof further down */
  high?: boolean;
}

export interface LinkProposal {
  receiverId: string;
  receiverMark: string;
  sourceId: string;
  sourceMark: string;
  support: number;
  supportName: string;
  link: Omit<LinkedLoad, "id">;
  /**
   * new; already linked; covered: the receiver already has this load entered as its own input; elsewhere:
   * the project already carries this reaction by a link to another member (not added — never twice)
   */
  status: "new" | "exists" | "covered" | "elsewhere";
  /** plan point of the bearing, for display */
  at: Vec;
}

export interface LoadPathIssue {
  memberId: string;
  mark: string;
  support: string;
  at: Vec;
  text: string;
  /** a support with nothing under it (for the model builder): the unsupported point or stretch of line */
  gap?: {
    a: P2;
    b?: P2;
    /** bearing elevation (underside of the supported member), ft */
    z: number;
    /** the supported member stands (wall, post, column base): a footing goes right under it */
    standing: boolean;
    /** something is below in plan at the wrong elevation (an input slip, not a missing member) */
    misfit: boolean;
  };
}

/** one geometric match, every placed location kept (the 3D frame model is built from these) */
export interface RawHit {
  src: Inst;
  recv: Inst;
  support: number;
  /** the source's bearing: a point, or a line a → b and the stretch [lo, hi] along it that this receiver takes */
  a: P2;
  b?: P2;
  range?: [number, number];
  /** elevation of the bearing (at a), and how much its line rises to b, ft */
  z: number;
  climb?: number;
  link: Omit<LinkedLoad, "id">;
  /** the receiver carries this source's load as its own entered input */
  covered: boolean;
  /** a beam bearing inside a wall's height (header on the jamb studs) or above its top (ridge on a gable post) */
  via?: "jamb" | "gable";
}

export interface LoadPathResult {
  proposals: LinkProposal[];
  hits: RawHit[];
  /** links already in the project that the geometry does not show */
  manualOnly: { receiverMark: string; sourceMark: string; support: number }[];
  issues: LoadPathIssue[];
  notes: string[];
}

const RECV_LINE = new Set<MemberSpec["kind"]>([...BEAMS, ...WALLS, "retainingWall", "ledger", "lintel"]);
const SKIN = new Set(["sheathing", "gypsum", "rebar"]);

const isPad = (m: MemberSpec) => m.kind === "footing" && m.type === "pad";
/** a partition carries nothing: what is over it bears on the next thing below */
export const isPartition = (m: MemberSpec) => m.kind === "wall" && !!m.nonBearing;
const isLineReceiver = (m: MemberSpec) =>
  (RECV_LINE.has(m.kind) && !isPartition(m)) || (m.kind === "footing" && m.type !== "pad");
const isPointReceiver = (m: MemberSpec) => POSTS.has(m.kind) || isPad(m);

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const len2 = (v: P2) => Math.hypot(v[0], v[1]);
/** distance of p from the line a → b and its position along it */
function along(p: P2, a: P2, b: P2) {
  const L = len2(sub(b, a)) || 1;
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const d = sub(p, a);
  return { off: Math.abs(d[0] * u[1] - d[1] * u[0]), s: d[0] * u[0] + d[1] * u[1], L, u };
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const total = (v: LoadVector | undefined) => (v ? LOAD_TYPES.reduce((s, t) => s + Math.max(0, v[t]), 0) : 0);

/** a member's shape at each of its locations, drawn and designed, kept while the member and its result are the same objects */
const drawnAt = new WeakMap<MemberSpec, { result: unknown; at: Inst[] }>();
const designedAt: typeof drawnAt = new WeakMap();

/** every placed location with its elevation range (geometry only when no design is given) */
export function instances(p: Project, design?: ProjectDesign): Inst[] {
  const seen = new Map<string, number>();
  const own = new Map(p.members.map((m) => [m.id, m]));
  const shaped = design ? designedAt : drawnAt;
  return placedMembers(p).map((m) => {
    const k = seen.get(m.id) ?? 0;
    seen.set(m.id, k + 1);
    // a roof joined to another also depends on that one
    if (m.slopes) return shapeAt(m, k, design);
    const of = own.get(m.id)!;
    const result = design?.outcomes.get(m.id)?.result;
    let known = shaped.get(of);
    if (!known || known.result !== result) shaped.set(of, (known = { result, at: [] }));
    return (known.at[k] ??= shapeAt(m, k, design));
  });
}

function shapeAt(m: Placed, k: number, design?: ProjectDesign): Inst {
  const pl = m.plan!;
  // without the eave overhang: the underside is that at the plates
  const own = "overhang" in m ? { ...m, overhang: 0 } : m;
  const built = buildMember(own, design?.outcomes.get(m.id)?.result, [0, 0]);
  let top = -Infinity;
  let bottom = Infinity;
  let w = 0;
  for (const st of built?.physical ?? []) {
    if (st.mat && SKIN.has(st.mat)) continue;
    w = Math.max(w, st.w);
    const vertical = Math.abs(st.a[0] - st.b[0]) < 1e-9 && Math.abs(st.a[1] - st.b[1]) < 1e-9;
    const h = vertical ? 0 : st.d / 2;
    top = Math.max(top, st.a[2] + h, st.b[2] + h);
    bottom = Math.min(bottom, st.a[2] - h, st.b[2] - h);
  }
  if (!Number.isFinite(top)) top = bottom = pl.z;
  // its hold-down and sill anchors reach into the footing: it stands on its sill plate
  else if (m.kind === "shearWall") bottom = pl.z;
  return { m, k, a: [pl.x1, pl.y1], b: [pl.x2 ?? pl.x1, pl.y2 ?? pl.y1], top, bottom, w };
}

/** how far a sloped beam or a roof of one slope is up from its low end at a plan point, ft (else 0) */
export function liftAt(i: Inst, q: P2): number {
  const pl = i.m.plan!;
  if (i.m.kind === "rafter" && pl.roof === "shed") {
    const { s, of } = areaBox(pl, i.a, i.b);
    return ((pl.rise ?? 0) * clamp(Math.abs(of(q)[0] - of(i.a)[0]), 0, s[1] - s[0])) / (s[1] - s[0]);
  }
  if (i.m.kind !== "beam" || !i.m.pitch) return 0;
  const g = along(q, i.a, i.b);
  return beamRise(i.m, clamp(g.s, 0, g.L));
}
/** underside of a member at a plan point, ft: rafters rise from their eaves to the ridge */
export function underAt(i: Inst, q: P2): number {
  const pl = i.m.plan!;
  if (i.m.kind !== "rafter" || !pl.rise || pl.roof === "shed") return i.bottom + liftAt(i, q);
  const { s, c, of } = areaBox(pl, i.a, i.b);
  const [v, w] = of(q);
  const half = (s[1] - s[0]) / 2;
  const up = Math.min(v - s[0], s[1] - v, ...(pl.roof === "hip" ? [w - c[0], c[1] - w] : []));
  return i.bottom + (pl.rise * clamp(up, 0, half)) / half;
}
/** top of a member at a plan point */
export const topAt = (i: Inst, q: P2): number => i.top - liftAt(i, i.b) + liftAt(i, q);

/** analysis length of a receiving beam (centred on its plan line) */
function analysisLength(i: Inst, design: ProjectDesign): number {
  const L = len2(sub(i.b, i.a));
  const res = design.outcomes.get(i.m.id)?.result;
  if (i.m.kind === "beam" || i.m.kind === "concreteBeam") return analysisOf(res)?.analysis.totalLength ?? L;
  if (i.m.kind === "steelBeam") return (res as { totalLength?: number } | undefined)?.totalLength ?? L;
  return L;
}

/**
 * The part of a member's plan line its design covers: a beam's design span (from plan.s0 along the line,
 * else centred on it); the whole line for anything else. Design x is measured from the first point.
 */
export function designSeg(i: Inst, design: ProjectDesign): { a: P2; b: P2; T: number } {
  const L = len2(sub(i.b, i.a));
  const T = analysisLength(i, design);
  if (!isBeam(i.m)) return { a: i.a, b: i.b, T: L };
  const u: P2 = L > 0 ? [(i.b[0] - i.a[0]) / L, (i.b[1] - i.a[1]) / L] : [1, 0];
  const s0 = i.m.plan?.s0 ?? (L - T) / 2;
  const at = (s: number): P2 => [i.a[0] + u[0] * s, i.a[1] + u[1] * s];
  return { a: at(s0), b: at(s0 + T), T };
}

function bearingsOf(i: Inst, design: ProjectDesign): Bearing[] {
  const res = design.outcomes.get(i.m.id)?.result as { reactions?: Reaction[] } | undefined;
  const rx = res?.reactions ?? [];
  if (!rx.length || i.m.kind === "footing") return [];
  const m = i.m;
  const pl = m.plan!;
  const standing = STANDING.has(m.kind);
  const base = { z: i.bottom, zMax: standing ? i.bottom + FLUSH_TOL : i.top + FLUSH_TOL };
  // top of rafters over their eave (the highest point of the roof is its ridge)
  const eave = m.kind === "rafter" && pl.rise ? pl.z : i.top;
  const out: Bearing[] = [];
  if (m.slopes && m.kind === "rafter") {
    const depth = (dressed(m.size)?.d ?? 0) / 12;
    for (const { edge, support, a, b, share, seat } of roofBearings(m, m.slopes.cells)) {
      const z = (a[2] + b[2]) / 2;
      out.push({
        support,
        name: ROOF_EDGE[edge],
        a: [a[0], a[1]],
        b: [b[0], b[1]],
        line: true,
        r: rx[support],
        z: (seat ?? z) - depth,
        // where two roofs meet their rafters may differ in depth
        zMax: z + (edge === "valley" || edge === "high" ? MIXED : FLUSH_TOL),
        taper: share,
        ...(seat === undefined ? { climb: b[2] - a[2] } : { high: true }),
      });
    }
    return out;
  }
  const L = len2(sub(i.b, i.a));
  const u: P2 = L > 0 ? [(i.b[0] - i.a[0]) / L, (i.b[1] - i.a[1]) / L] : [1, 0];
  const at = (s: number): P2 => [i.a[0] + u[0] * s, i.a[1] + u[1] * s];

  if (isPost(m)) {
    out.push({ support: 0, name: rx[0].name, a: i.a, line: false, r: rx[0], ...base });
  } else if (WALLS.has(m.kind) || m.kind === "ledger") {
    rx.forEach((r, k) =>
      out.push(
        r.perFoot
          ? { support: k, name: r.name, a: i.a, b: i.b, line: true, r, ...base }
          : { support: k, name: r.name, a: at(clamp(r.x, 0, L)), line: false, r, ...base },
      ),
    );
  } else if (isBeam(m)) {
    const seg = designSeg(i, design);
    const du: P2 = [(seg.b[0] - seg.a[0]) / (seg.T || 1), (seg.b[1] - seg.a[1]) / (seg.T || 1)];
    rx.forEach((r, k) => {
      const a: P2 = [seg.a[0] + du[0] * r.x, seg.a[1] + du[1] * r.x];
      out.push({
        support: k,
        name: r.name,
        a,
        line: false,
        r,
        z: base.z + liftAt(i, a),
        zMax: topAt(i, a) + FLUSH_TOL,
      });
    });
  } else if (m.kind === "stair") {
    // across the flight: the level cut on the floor, and the face of the framing it hangs from
    const on = flightOn(pl);
    const k = stringersOf(m);
    const at = (s: number) => ({ a: on.at(s, 0), b: on.at(s, on.width), line: true });
    out.push(
      { support: 0, name: rx[0].name, r: rx[0], ...at(k.toe / 2), z: pl.z, zMax: pl.z + FLUSH_TOL },
      {
        ...{ support: 1, name: rx[1].name, r: rx[1], ...at(on.run) },
        z: pl.z + k.under(on.run),
        zMax: pl.z + m.rise + FLUSH_TOL,
        high: true,
      },
    );
  } else if (AREAS.has(m.kind)) {
    const box = areaBox(pl, i.a, i.b);
    const [s0, s1] = box.s;
    const mid = (s0 + s1) / 2;
    const rise = pl.rise ?? 0;
    const edge = (s: number, k: number, up = 0, factor = 1) => {
      const r = rx[k];
      const ends = [box.at(s, box.c[0]), box.at(s, box.c[1])];
      const [z, zMax] = [base.z + up, eave + FLUSH_TOL + up];
      out.push(
        r.perFoot
          ? { support: k, name: r.name, a: ends[0], b: ends[1], line: true, r, z, zMax, factor }
          : {
              support: k,
              name: r.name,
              a: [(ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2],
              line: false,
              r,
              z,
              zMax,
            },
      );
    };
    // purlins and walls under the rafters, on every slope: reactions after those of the plate and the ridge
    const between = m.kind === "rafter" ? [...(m.supports ?? [])].sort((x, y) => x - y) : [];
    if (m.kind === "rafter" && rise > 0 && pl.roof === "shed") {
      // one slope: the plate at its low side, the upper support at its high side
      const low = box.of(i.a)[0];
      const run = low === s0 ? s1 - s0 : s0 - s1;
      edge(low, 0);
      if (rx[1]) edge(low + run, 1, rise);
      between.forEach((x, n) => edge(low + Math.sign(run) * x, n + 2, (rise * x) / Math.abs(run)));
    } else if (m.kind === "rafter" && rise > 0) {
      // gable rafters: plate reaction at both eaves, the ridge reaction of the two slopes (ridge beam) at the
      // middle; at a ridge board the opposite rafter takes it
      edge(s0, 0);
      edge(s1, 0);
      if (rx[1] && m.ridge === "beam") edge(mid, 1, rise, 2);
      between.forEach((x, n) => [s0 + x, s1 - x].forEach((s) => edge(s, n + 2, (rise * x) / (mid - s0))));
    } else if (isTruss(m)) {
      rx.forEach((r, k) => edge(k === 0 ? s0 : k === rx.length - 1 ? s1 : clamp(s0 + r.x, s0, s1), k));
    } else {
      const T = analysisOf(design.outcomes.get(m.id)?.result)?.analysis.totalLength ?? s1 - s0;
      rx.forEach((r, k) => edge(clamp(mid - T / 2 + r.x, s0, s1), k));
    }
  }
  return out;
}

interface Hit {
  recv: Inst;
  link: Omit<LinkedLoad, "id">;
  weight: number;
}

/** link geometry on a receiver for a point bearing, or undefined when it does not land there */
function pointOn(b: Bearing, recv: Inst, design: ProjectDesign): Omit<LinkedLoad, "id"> | undefined {
  const base = { sourceId: "", support: b.support, label: "", factor: b.factor ?? 1 };
  if (isPointReceiver(recv.m)) {
    if (len2(sub(b.a, recv.a)) > PLAN_TOL) return undefined;
    return { ...base, kind: "point", x: 0 };
  }
  if (!isLineReceiver(recv.m)) return undefined;
  const g = designSeg(recv, design);
  const q = along(b.a, g.a, g.b);
  if (q.off > PLAN_TOL || q.s < -PLAN_TOL || q.s > g.T + PLAN_TOL) return undefined;
  // two beams meeting end to end (a corner) do not carry each other: the load goes to what is under the corner
  if (isBeam(recv.m) && (q.s < CORNER || q.s > g.T - CORNER)) return undefined;
  return { ...base, kind: "point", x: r3(clamp(q.s, 0, g.T)) };
}

/** overlap of a bearing line with a receiver line, in bearing coordinates [lo, hi] */
function overlap(b: Bearing, recv: Inst, design: ProjectDesign): [number, number] | undefined {
  if (!isLineReceiver(recv.m)) return undefined;
  // a beam carries only along its design span (the rest of a long beam is seated on the wall below)
  const g = designSeg(recv, design);
  const q1 = along(g.a, b.a, b.b!);
  const q2 = along(g.b, b.a, b.b!);
  const Lr = len2(sub(g.b, g.a));
  if (Lr < 1e-6) return undefined;
  const cross = Math.abs(((g.b[0] - g.a[0]) * q1.u[1] - (g.b[1] - g.a[1]) * q1.u[0]) / Lr);
  if (cross > 0.17 || q1.off > PLAN_TOL || q2.off > PLAN_TOL) return undefined;
  const lo = Math.max(0, Math.min(q1.s, q2.s));
  const hi = Math.min(q1.L, Math.max(q1.s, q2.s));
  return hi - lo > 0.5 ? [lo, hi] : undefined;
}

/** the part of the reaction per foot at a place along a bearing line */
function shareAt(b: Bearing, s: number): number {
  if (!b.taper) return b.factor ?? 1;
  const [f1, f2] = b.taper;
  return f1 + ((f2 - f1) * s) / (len2(sub(b.b!, b.a)) || 1);
}

function lineOn(b: Bearing, recv: Inst, lo: number, hi: number, design: ProjectDesign): Omit<LinkedLoad, "id"> {
  const { u } = along(b.b!, b.a, b.b!);
  const p = (s: number): P2 => [b.a[0] + u[0] * s, b.a[1] + u[1] * s];
  const g = designSeg(recv, design);
  const T = g.T;
  const xs = [lo, hi].map((s) => clamp(along(p(s), g.a, g.b).s, 0, T)).sort((a, c) => a - c);
  const base = { sourceId: "", support: b.support, label: "", factor: b.factor ?? 1 };
  if (!b.r.perFoot) return { ...base, kind: "point", x: r3((xs[0] + xs[1]) / 2) };
  if (b.taper) {
    const back = (g.b[0] - g.a[0]) * u[0] + (g.b[1] - g.a[1]) * u[1] < 0;
    const [f1, f2] = (back ? [hi, lo] : [lo, hi]).map((s) => r3(shareAt(b, s)));
    if (Math.abs(f1 - f2) >= 0.002) Object.assign(base, { taper: [f1, f2], label: JACKS });
    else if (f1 !== 1) Object.assign(base, { factor: f1, label: JACKS });
  }
  // a bearing covering the whole receiver needs no extent
  return xs[0] < 0.05 && xs[1] > T - 0.05
    ? { ...base, kind: "line" }
    : { ...base, kind: "line", x1: r3(xs[0]), x2: r3(xs[1]) };
}

/**
 * The receiver already carries this source's load as its own input (tributary area loads for the framing,
 * walls-above loads for a wall, entered point loads for a beam or post, gravity typed on a shear wall,
 * loads entered on a footing): a link would count it twice, so it is shown but not added. A load read from
 * a STAAD.Pro or ETABS file is applied to the frame there: it never stands for another member's reaction.
 */
/** links of rafters shorter than the designed one: a part of its reaction by the roof geometry, not an entry */
export const JACKS = "Jack rafters";
/** the area load of a trimmer: the joist or rafter it stands in for, not the members that bear on it */
export const ONE_SHARE = "one member's share";
export function entered(recv: MemberSpec, src: MemberSpec): boolean {
  if (recv.kind === "shearWall") return Object.values(recv.top).some((v) => v > 0);
  if (recv.kind === "footing") return recv.extra.length > 0;
  const own = recv as { area?: unknown[]; walls?: unknown[]; extra?: { kind: string; label: string }[] };
  if (AREAS.has(src.kind)) return ((own.area as { label: string }[]) ?? []).some((a) => !a.label.endsWith(ONE_SHARE));
  if (WALLS.has(src.kind)) return (own.walls?.length ?? 0) > 0;
  return (own.extra ?? []).some((e) => e.kind === "point" && !/^(STAAD\.Pro|ETABS) /.test(e.label));
}

type Standing = Pick<Inst, "m" | "a" | "b" | "bottom">;
/** the bearing wall a shear-wall segment is drawn in, and where the segment starts along it, ft */
export function hostOf<T extends Standing>(w: Standing, all: T[]): { wall: T; x: number } | undefined {
  if (w.m.kind !== "shearWall") return undefined;
  for (const h of all) {
    if (h.m.kind !== "wall" || Math.abs(h.bottom - w.bottom) >= 0.1) continue;
    const ends = [w.a, w.b].map((pt) => along(pt, h.a, h.b));
    if (ends.every((q) => q.off < 0.5 && q.s > -0.5 && q.s < q.L + 0.5))
      return { wall: h, x: r3(Math.max(0, Math.min(...ends.map((q) => q.s)))) };
  }
  return undefined;
}
/** a shear-wall segment inside a bearing wall drawn as its own member: the wall carries the gravity */
export const hosted = (w: Inst, all: Inst[]) => !!hostOf(w, all);

export function findLoadPath(p: Project, design: ProjectDesign): LoadPathResult {
  const every = instances(p, design);
  const all = every.filter((i) => !hosted(i, every) && i.m.kind !== "lintel");
  const lintels = every.filter((i) => i.m.kind === "lintel");
  /** the receivers near a bearing on plan: only these are looked at closely */
  const boxes = all
    .filter((r) => isLineReceiver(r.m) || isPointReceiver(r.m))
    .map((r) => {
      const g = designSeg(r, design);
      const [x, y] = [0, 1].map((d) => [r.a[d], r.b[d], g.a[d], g.b[d]]);
      return { r, x0: Math.min(...x) - 1, x1: Math.max(...x) + 1, y0: Math.min(...y) - 1, y1: Math.max(...y) + 1 };
    });
  const nearby = ({ a, b = a }: Bearing) => {
    const [x0, x1] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
    const [y0, y1] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
    return boxes.flatMap((v) => (v.x0 <= x1 && v.x1 >= x0 && v.y0 <= y1 && v.y1 >= y0 ? [v.r] : []));
  };
  const mark = (id: string) => p.members.find((m) => m.id === id)?.mark ?? id;
  const issues: LoadPathIssue[] = [];
  const notes: string[] = [];
  // receiver id → location → hits
  const byRecv = new Map<string, Map<number, (Hit & { src: Inst; b: Bearing })[]>>();
  const raw: RawHit[] = [];
  // a support truly below (a post under a beam corner) wins over flush framing at the same point; then the highest
  const under = (r: Inst, b: Bearing) => topAt(r, b.b ? [(b.a[0] + b.b[0]) / 2, (b.a[1] + b.b[1]) / 2] : b.a);
  const rank = (r: Inst, b: Bearing) => (!b.high && under(r, b) <= b.z + FLUSH_TOL ? 1000 : 0) + under(r, b);
  // of the beams flush with the bearing, the one it ends on wins over a higher one that is only within reach
  const onLine = (r: Inst, b: Bearing) => +(isLineReceiver(r.m) && along(b.a, r.a, r.b).off < FLUSH_TOL);
  const flushRank = (r: Inst, b: Bearing) => (rank(r, b) >= 1000 ? 0 : onLine(r, b) * 500) + rank(r, b);
  const roofBeam = (i: Inst) => i.m.kind === "beam" && ROOF_BEAM.has(i.m.role);
  /** a ledger is bolted to the side of a wall or beam */
  const beside = (b: Bearing, recv: Inst, src: Inst) =>
    src.m.kind === "ledger" && recv.m.id !== src.m.id && recv.bottom < b.z && under(recv, b) > b.z;
  const fits = (b: Bearing, recv: Inst, src: Inst) =>
    beside(b, recv, src) ||
    (recv.m.id !== src.m.id &&
      // a ledger carries the framing that ends on it, not the wall over it
      (recv.m.kind !== "ledger" || AREAS.has(src.m.kind)) &&
      under(recv, b) <= b.zMax + (roofBeam(src) && recv.m.kind === "beam" ? MIXED : 1e-9) &&
      under(recv, b) >= b.z - (isPost(src.m) && isPost(recv.m) ? MAX_STACK : MAX_GAP) &&
      (b.climb === undefined || Math.abs(topAt(recv, b.b!) - topAt(recv, b.a) - b.climb) < 1));

  /** a header drawn in the wall: along it, under its top, even where the top plates are left out */
  const within = (src: Inst, r: Inst) =>
    isBeam(src.m) &&
    WALLS.has(r.m.kind) &&
    bearingsOf(src, design).every((e) => r.top > e.z + FLUSH_TOL && !!pointOn(e, r, design));

  // a beam end on a wall line in plan that is not on top of the wall: a header within the wall's height bears
  // on the jamb studs at its end; a ridge beam above the wall top bears on a post in the gable-end framing
  const wallBearing = (b: Bearing, src: Inst) => {
    if (!isBeam(src.m)) return undefined;
    const ridge = src.m.kind === "beam" && (src.m.role === "ridge" || src.m.role === "purlin");
    // near a corner the crossing wall is within reach too: the wall the beam lies in comes first
    const ends = bearingsOf(src, design);
    return nearby(b)
      .filter((r) => r.m.id !== src.m.id && WALLS.has(r.m.kind))
      .map((r) => {
        const via: RawHit["via"] =
          b.z > r.bottom + 0.5 && (r.top > b.zMax || within(src, r))
            ? "jamb"
            : ridge && b.z > r.top
              ? "gable"
              : undefined;
        const link = via ? pointOn(b, r, design) : undefined;
        return { r, via, link: link ? { ...link, label: via === "jamb" ? "jamb studs" : "gable post" } : undefined };
      })
      .filter((h): h is { r: Inst; via: "jamb" | "gable"; link: Omit<LinkedLoad, "id"> } => !!h.link)
      .map((h) => ({ ...h, lies: +ends.every((e) => !!pointOn(e, h.r, design)) }))
      .sort((x, y) => y.lies - x.lies || y.r.top - x.r.top)[0];
  };
  const below = (b: Bearing, src: Inst) =>
    nearby(b)
      .filter((r) => fits(b, r, src))
      .map((r) => ({ r, link: pointOn(b, r, design) }))
      .filter((h) => h.link && !(under(h.r, b) > b.z + FLUSH_TOL && within(src, h.r)))
      .sort((x, y) => flushRank(y.r, b) - flushRank(x.r, b))[0];
  // headers drawn as beams inside a wall, by wall: both ends on its jamb studs
  const headers = new Map<Inst, Inst[]>();
  for (const src of all.filter((i) => isBeam(i.m))) {
    const on = bearingsOf(src, design).map((b) => (below(b, src) ? undefined : wallBearing(b, src)));
    if (on.length < 2 || on.some((w) => w?.via !== "jamb" || w.r !== on[0]!.r)) continue;
    headers.set(on[0]!.r, [...(headers.get(on[0]!.r) ?? []), src]);
  }

  for (const src of all) {
    for (const b of bearingsOf(src, design)) {
      const at: Vec = [r3(b.b ? (b.a[0] + b.b[0]) / 2 : b.a[0]), r3(b.b ? (b.a[1] + b.b[1]) / 2 : b.a[1]), r3(b.z)];
      const add = (
        recv: Inst,
        link: Omit<LinkedLoad, "id">,
        weight: number,
        range?: [number, number],
        via?: RawHit["via"],
      ) => {
        raw.push({
          src,
          recv,
          support: b.support,
          a: b.a,
          b: b.b,
          range,
          z: b.z,
          climb: b.climb,
          via,
          link: { ...link, sourceId: src.m.id },
          covered: entered(recv.m, src.m),
        });
        for (const h of [...overOpenings(recv, link, weight, range), ...overLintels(recv, link, range)]) {
          const locs = byRecv.get(h.recv.m.id) ?? new Map();
          byRecv.set(h.recv.m.id, locs);
          locs.set(h.recv.k, [
            ...(locs.get(h.recv.k) ?? []),
            { recv: h.recv, link: { ...h.link, sourceId: src.m.id }, weight: h.weight, src, b },
          ]);
        }
      };
      // what lands on a wall over a drawn header is the header's load; the wall gets it back at the jambs
      const overOpenings = (
        recv: Inst,
        link: Omit<LinkedLoad, "id">,
        weight: number,
        range?: [number, number],
      ): Hit[] => {
        const inWall = src.m.kind === "beam" && headers.get(recv)?.includes(src) ? [] : (headers.get(recv) ?? []);
        if (!range) {
          const h = inWall.map((r) => ({ recv: r, link: pointOn(b, r, design) })).find((x) => x.link);
          return [h ? { recv: h.recv, link: h.link!, weight } : { recv, link, weight }];
        }
        const out: Hit[] = [];
        let from = range[0];
        const plf = weight / (range[1] - range[0]);
        const piece = (r: Inst, x: number, y: number) =>
          y - x > 1e-6 && out.push({ recv: r, link: lineOn(b, r, x, y, design), weight: plf * (y - x) });
        const over = inWall.flatMap((r) => {
          const ov = overlap(b, r, design);
          const [lo, hi] = ov ? [Math.max(ov[0], range[0]), Math.min(ov[1], range[1])] : [0, 0];
          return hi - lo > 1e-6 ? [{ r, lo, hi }] : [];
        });
        for (const { r, lo, hi } of over.sort((x, y) => x.lo - y.lo)) {
          piece(recv, from, lo);
          piece(r, Math.max(from, lo), hi);
          from = Math.max(from, hi);
        }
        piece(recv, from, range[1]);
        return out;
      };
      // a lintel carries what the wall over it takes there, besides the wall: it hands nothing on
      const overLintels = (recv: Inst, link: Omit<LinkedLoad, "id">, range?: [number, number]): Hit[] =>
        lintels
          .filter((r) => WALLS.has(recv.m.kind) && r.top > recv.bottom && r.top < recv.top + 0.1)
          .flatMap((r): Hit[] => {
            const ov = range && overlap(b, r, design);
            const [lo, hi] = ov ? [Math.max(ov[0], range[0]), Math.min(ov[1], range[1])] : [0, 0];
            if (hi - lo > 0.1) return [{ recv: r, link: lineOn(b, r, lo, hi, design), weight: 0 }];
            if (!range && link.kind === "point" && pointOn(b, r, design))
              fail(
                `lands over the opening of ${r.m.mark}, which is designed for line loads: draw a concrete beam there`,
              );
            return [];
          });
      // in plan below the bearing but at the wrong elevation: name it, it is usually an input slip
      const misfitOf = () =>
        nearby(b)
          .filter((r) => r.m.id !== src.m.id && !fits(b, r, src))
          .filter((r) => Math.abs(under(r, b) - b.z) <= 3 && (b.line ? overlap(b, r, design) : pointOn(b, r, design)))
          .sort((x, y) => Math.abs(under(x, b) - b.z) - Math.abs(under(y, b) - b.z))[0];
      const foot = src.m.kind === "stair" && !b.support;
      // the head of a stair wants a header: a wall under the flight is not made for it
      const head = src.m.kind === "stair" && !!b.support;
      const fail = (text: string, a: P2 = b.a, e?: P2) => {
        const near = misfitOf();
        issues.push({
          memberId: src.m.id,
          mark: src.m.mark,
          support: b.name,
          at,
          text: near
            ? `${text} (${near.m.mark} is below in plan but its top is at EL ${r3(under(near, b))} ft, the bearing at EL ${r3(b.z)} ft — check heights / elevations)`
            : text,
          gap: head ? undefined : { a, b: e, z: b.z, standing: STANDING.has(src.m.kind) || foot, misfit: !!near },
        });
      };
      if (!b.line) {
        const hit = below(b, src);
        const wall = hit ? undefined : wallBearing(b, src);
        if (hit) add(hit.r, hit.link!, total(b.r.byType));
        else if (wall) add(wall.r, wall.link, total(b.r.byType), undefined, wall.via);
        else fail("no beam, wall, post or footing found below");
        continue;
      }
      // a bearing line: the highest receivers first, each taking what is still uncovered
      const cands = nearby(b)
        .filter((r) => fits(b, r, src))
        .map((r) => ({ r, ov: overlap(b, r, design) }))
        .filter((c) => c.ov)
        .sort((x, y) => rank(y.r, b) - rank(x.r, b));
      let free: [number, number][] = [[0, len2(sub(b.b!, b.a))]];
      for (const c of cands) {
        const [lo, hi] = c.ov!;
        const parts = free.map(([f0, f1]) => [Math.max(f0, lo), Math.min(f1, hi)]).filter(([x, y]) => y - x > 0.5);
        for (const [x, y] of parts)
          add(c.r, lineOn(b, c.r, x, y, design), shareAt(b, (x + y) / 2) * total(b.r.perFoot) * (y - x), [x, y]);
        free = free.flatMap(([f0, f1]) =>
          [
            [f0, Math.min(f1, lo)],
            [Math.max(f0, hi), f1],
          ].filter(([x, y]) => y - x > 1e-6),
        ) as [number, number][];
      }
      const u = along(b.b!, b.a, b.b!).u;
      const pt = (v: number): P2 => [r3(b.a[0] + u[0] * v), r3(b.a[1] + u[1] * v)];
      // a partition stands on the floor framing or the slab: its weight is in their partition load; the foot of a
      // stair stands on the slab
      const onFloor = (q: P2) =>
        every.some((i) => {
          const floor = foot ? i.m.kind === "slabOnGrade" : AREAS.has(i.m.kind) || ON_GRADE.has(i.m.kind);
          if (!floor || Math.abs(i.top - b.z) > MAX_GAP) return false;
          const { s, c, of } = areaBox(i.m.plan, i.a, i.b);
          const [v, w] = of(q);
          return v > s[0] - 0.5 && v < s[1] + 0.5 && w > c[0] - 0.5 && w < c[1] + 0.5;
        });
      // purlins on a steel truss: the truss is designed for the roof area it carries, so nothing is linked
      const trussAt = (q: P2) =>
        every.find((i) => {
          if (src.m.kind !== "purlin" || i.m.kind !== "steelTruss") return false;
          const { s, c, of } = areaBox(i.m.plan, i.a, i.b);
          const [v, w] = of(q);
          const step = (c[1] - c[0]) / Math.max(1, Math.round((c[1] - c[0]) / i.m.spacing));
          const k = (w - c[0]) / step;
          const rise = b.z - i.bottom;
          return (
            v > s[0] - 0.5 &&
            v < s[1] + 0.5 &&
            w > c[0] - 0.5 &&
            w < c[1] + 0.5 &&
            Math.abs(k - Math.round(k)) * step < 0.5 &&
            rise > 0 &&
            rise < i.m.chordDepth + i.m.rise + 1.5
          );
        });
      for (const [x, y] of free) {
        const truss = trussAt(pt((x + y) / 2));
        if (truss)
          raw.push({
            src,
            recv: truss,
            support: b.support,
            a: b.a,
            b: b.b,
            range: [x, y],
            z: b.z,
            link: { sourceId: src.m.id, support: b.support, label: "", factor: 1, kind: "line" },
            covered: true,
          });
        else if (y - x > 1 && !((foot || isPartition(src.m)) && onFloor(pt((x + y) / 2))))
          fail(
            head
              ? `${r3(y - x)} ft of the head of the flight has no beam: cut the floor opening there, or draw its header`
              : `${r3(y - x)} ft of the bearing line has no beam, wall or footing below`,
            pt(x),
            pt(y),
          );
      }
    }
  }

  // design span vs plan length: the reactions land where the design puts them, so a mismatch is an input slip
  for (const i of all.filter((x) => x.k === 0 && isBeam(x.m))) {
    const L = len2(sub(i.b, i.a));
    const T = analysisLength(i, design);
    const s0 = i.m.plan?.s0;
    const where = [r3((i.a[0] + i.b[0]) / 2), r3((i.a[1] + i.b[1]) / 2), r3(i.top)] as Vec;
    if (s0 === undefined && Math.abs(T - L) > 1)
      issues.push({
        memberId: i.m.id,
        mark: i.m.mark,
        support: "span",
        at: where,
        text: `designed for ${r3(T)} ft but drawn ${r3(L)} ft long on plan — check the span, or set where the design span starts along the beam (plan location)`,
      });
    if (s0 !== undefined && s0 + T > L + 0.5)
      issues.push({
        memberId: i.m.id,
        mark: i.m.mark,
        support: "span",
        at: where,
        text: `design span ${r3(T)} ft from ${r3(s0)} ft runs past the ${r3(L)} ft drawn on plan`,
      });
  }

  const carried = new Set(
    p.members.filter((m) => m.kind !== "lintel").flatMap((m) => m.links.map((l) => `${l.sourceId}|${l.support}`)),
  );
  const existing = new Set(p.members.flatMap((m) => m.links.map((l) => `${m.id}|${l.sourceId}|${l.support}`)));
  const proposals: LinkProposal[] = [];
  for (const [recvId, locs] of byRecv) {
    // a typical member: the location it is already linked at, else its most heavily loaded one
    // (keeps a second pass from linking a second location as the loads grow)
    const score = (hs: Hit[]) =>
      hs.filter((h) => existing.has(`${recvId}|${h.link.sourceId}|${h.link.support}`)).length * 1e12 +
      hs.reduce((s, h) => s + h.weight, 0);
    const [k, hits] = [...locs].sort((x, y) => score(y[1]) - score(x[1]))[0];
    if (locs.size > 1) {
      const r = hits[0].recv;
      notes.push(
        `${mark(recvId)} (typical, ${locs.size} loaded locations): linked at its governing location (${r3(r.a[0])}, ${r3(r.a[1])})${k ? "" : " — its own plan location"}`,
      );
    }
    for (const h of hits)
      proposals.push({
        receiverId: recvId,
        receiverMark: mark(recvId),
        sourceId: h.src.m.id,
        sourceMark: h.src.m.mark,
        support: h.b.support,
        supportName: h.b.name,
        link: h.link,
        status: existing.has(`${recvId}|${h.src.m.id}|${h.b.support}`)
          ? "exists"
          : h.recv.m.kind !== "lintel" && carried.has(`${h.src.m.id}|${h.b.support}`)
            ? "elsewhere"
            : entered(h.recv.m, h.src.m)
              ? "covered"
              : "new",
        at: [
          r3(h.b.b ? (h.b.a[0] + h.b.b[0]) / 2 : h.b.a[0]),
          r3(h.b.b ? (h.b.a[1] + h.b.b[1]) / 2 : h.b.a[1]),
          r3(h.b.z),
        ],
      });
  }
  const found = new Set(proposals.map((q) => `${q.receiverId}|${q.sourceId}|${q.support}`));
  const placed = new Set(p.members.filter((m) => m.plan).map((m) => m.id));
  const manualOnly = p.members
    .filter((m) => placed.has(m.id))
    .flatMap((m) =>
      m.links
        .filter((l) => placed.has(l.sourceId) && !found.has(`${m.id}|${l.sourceId}|${l.support}`))
        .map((l) => ({ receiverMark: m.mark, sourceMark: mark(l.sourceId), support: l.support })),
    );
  return { proposals, hits: raw, manualOnly, issues, notes };
}

/** the project with the new proposed links added (existing links are kept as they are) */
export function applyLinks(p: Project, proposals: LinkProposal[]): Project {
  const add = new Map<string, LinkedLoad[]>();
  for (const q of proposals.filter((x) => x.status === "new"))
    add.set(q.receiverId, [...(add.get(q.receiverId) ?? []), { ...q.link, id: newId("k") } as LinkedLoad]);
  return {
    ...p,
    members: p.members.map((m) =>
      add.has(m.id) ? ({ ...m, links: [...m.links, ...add.get(m.id)!] } as MemberSpec) : m,
    ),
  };
}

/** the links of a member to others on the model */
export const placedLinks = (p: Project) => {
  const on = new Set(p.members.filter((m) => m.plan).map((m) => m.id));
  return (m: MemberSpec) => (on.has(m.id) ? m.links.filter((l) => on.has(l.sourceId)) : []);
};
/** without the links between the members on the model, to be found again from the geometry */
export const unlinked = (p: Project): Project => {
  const placed = placedLinks(p);
  return {
    ...p,
    members: p.members.map((m) => {
      const drop = new Set(placed(m));
      return drop.size ? ({ ...m, links: m.links.filter((l) => !drop.has(l)) } as MemberSpec) : m;
    }),
  };
};

/**
 * Links every support the geometry finds. A typical member takes the links of its most heavily loaded
 * location, which is known only once the loads above have come down: the links are found again from
 * the linked design until they stop changing.
 */
export function autoLink(p: Project): { project: Project; added: number; hits: RawHit[] } {
  const key = (q: LinkProposal[]) =>
    q
      .map(
        (x) =>
          `${x.receiverId}|${x.sourceId}|${x.support}|${x.link.x ?? ""}|${x.link.x1 ?? ""}|${x.link.x2 ?? ""}|${x.link.taper ?? ""}`,
      )
      .sort()
      .join();
  let last = "";
  let project = p;
  let added = 0;
  let hits: RawHit[] = [];
  // shortcut: 12 passes (a load moves down about one tier per pass), raise it for frames over 12 stories
  for (let i = 0; i < 12; i++) {
    const found = findLoadPath(p, designProject(project));
    hits = found.hits;
    const fresh = found.proposals.filter((x) => x.status === "new");
    if (key(fresh) === last) break;
    last = key(fresh);
    project = applyLinks(p, fresh);
    added = fresh.length;
  }
  return { project, added, hits };
}

export interface TakedownRow {
  id: string;
  mark: string;
  kind: MemberSpec["kind"];
  unit: "lb" | "plf";
  byType: LoadVector;
  sources: string[];
}

/**
 * Gravity takedown: the linked load arriving at each post, column and footing, unfactored by load type
 * (posts, columns, pads: total lb; strip footings: peak plf of the line loads, point loads listed apart).
 */
export function takedown(p: Project, design: ProjectDesign): TakedownRow[] {
  return p.members
    .filter((m) => POSTS.has(m.kind) || m.kind === "footing")
    .flatMap((m) => {
      const linked = design.outcomes.get(m.id)?.linked ?? [];
      if (!linked.length) return [];
      const line = m.kind === "footing" && m.type !== "pad";
      const byType = Object.fromEntries(LOAD_TYPES.map((t) => [t, 0])) as LoadVector;
      if (line) {
        // strip footing: the peak plf along it (line loads on different stretches do not add)
        const L = m.plan ? Math.hypot((m.plan.x2 ?? m.plan.x1) - m.plan.x1, (m.plan.y2 ?? m.plan.y1) - m.plan.y1) : 0;
        const lines = linked.filter((l) => l.kind === "line");
        const cuts = [...new Set([0, L, ...lines.flatMap((l) => [l.x1 ?? 0, l.x2 ?? L])])].sort((a, b) => a - b);
        for (const t of LOAD_TYPES)
          byType[t] = Math.max(
            0,
            ...cuts.slice(1).map((x, i) => {
              const at = (x + cuts[i]) / 2;
              return lines
                .filter((l) => l.type === t && (l.x1 ?? 0) <= at && at <= (l.x2 ?? L))
                .reduce((s2, l) => s2 + (l.w ?? 0), 0);
            }),
          );
      } else
        for (const l of linked)
          byType[l.type] += l.kind === "point" ? (l.P ?? 0) : (l.w ?? 0) * ((l.x2 ?? 0) - (l.x1 ?? 0));
      const sources = [
        ...new Set(
          linked.map((l) => (l.source ? (p.members.find((x) => x.id === l.source!.memberId)?.mark ?? "") : "")),
        ),
      ].filter(Boolean);
      const P = line ? linked.filter((l) => l.kind === "point").reduce((s2, l) => s2 + (l.P ?? 0), 0) : 0;
      if (P > 0.5) sources.push(`+ ${Math.round(P)} lb in point loads (all types)`);
      return [
        { id: m.id, mark: m.mark, kind: m.kind, unit: line ? ("plf" as const) : ("lb" as const), byType, sources },
      ];
    });
}
