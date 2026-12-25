/**
 * Building the model by hand, as in STAAD.Pro and ETABS: quick drawing on the grid (every column, beam
 * or bay in a window), the section chosen before drawing, moving a joint with everything that meets
 * there, dividing and joining members, sections and loads assigned to a selection. Pure project edits.
 */

import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { duplicateMember, newMemberSpec, type NewMemberKind } from "@/engine/project/templates";
import { minJacks, minKings } from "@/engine/members/wall";
import { sectionOptions } from "./autosize";
import { BEAMS, FLOORS, POSTS } from "./kinds";
import { areaBox } from "./model3d";
import { matchMembers, sameLoc, sectionOf } from "./modelGroup";
import {
  addLocation,
  DRAW_SHAPE,
  drawMember,
  gridPoints,
  locations,
  removeMember,
  setLocation,
  shapeOfMember,
  toSeg,
  type DrawKind,
  type DrawOptions,
  type LocRef,
  type P2,
} from "./modelEdit";

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const near = (a: P2, b: P2, tol = 0.1) => dist(a, b) <= tol;

// ---------------------------------------------------------------- quick drawing on the grid

export interface Target {
  a: P2;
  b?: P2;
}

/** the places a point, line or area member can take on the grid: intersections, segments between them, bays */
export function gridTargets(grids: Project["grids"], shape: "point" | "line" | "area"): Target[] {
  const pts = gridPoints(grids).map((g) => g.at);
  if (shape === "point") return pts.filter((a, i) => !pts.slice(0, i).some((b) => near(a, b))).map((a) => ({ a }));
  if (shape === "line")
    return (grids ?? []).flatMap((g) => {
      const [o, e]: P2[] = [
        [g.x1, g.y1],
        [g.x2, g.y2],
      ];
      const on = pts.filter((q) => toSeg(q, o, e) < 0.01).sort((a, b) => dist(a, o) - dist(b, o));
      return on.slice(1).flatMap((b, i) => (dist(on[i], b) > 0.25 ? [{ a: on[i], b }] : []));
    });
  const uniq = (v: number[]) => [...new Set(v.map(r3))].sort((a, b) => a - b);
  const X = uniq(pts.map((q) => q[0]));
  const Y = uniq(pts.map((q) => q[1]));
  const has = (x: number, y: number) => pts.some((q) => near(q, [x, y]));
  return X.slice(1).flatMap((x2, i) =>
    Y.slice(1).flatMap((y2, j): Target[] => {
      const [x1, y1] = [X[i], Y[j]];
      return has(x1, y1) && has(x2, y1) && has(x1, y2) && has(x2, y2) ? [{ a: [x1, y1], b: [x2, y2] }] : [];
    }),
  );
}

/** the target under a click: the bay it is in, else the nearest within tol (ft) */
export function targetAt(targets: Target[], q: P2, shape: "point" | "line" | "area", tol: number): Target | undefined {
  if (shape === "area")
    return targets.find((t) => q[0] >= t.a[0] && q[0] <= t.b![0] && q[1] >= t.a[1] && q[1] <= t.b![1]);
  const d = (t: Target) => toSeg(q, t.a, t.b ?? t.a);
  return targets.filter((t) => d(t) <= tol).sort((x, y) => d(x) - d(y))[0];
}

/** the targets wholly inside a window (every corner of a bay) */
export const targetsIn = (targets: Target[], inside: (q: P2) => boolean, area = false): Target[] =>
  targets.filter(({ a, b = a }) => inside(a) && inside(b) && (!area || (inside([a[0], b[1]]) && inside([b[0], a[1]]))));

export interface DrawSettings extends DrawOptions {
  levelId: string;
  /** "": the template's section; "like:<id>": section and loads of a member; else a sectionOptions label */
  section: string;
  /** several places at once: one mark for equal lengths, or a mark each */
  marks: "typical" | "new";
}

/** a new member of a kind with the chosen section, for the section list and the properties shown while drawing */
export function sampleMember(p: Project, kind: DrawKind, levelId: string, section = ""): MemberSpec {
  const st = p.structures.find((s) => s.levels.some((l) => l.id === levelId)) ?? p.structures[0];
  return withSection(p, newMemberSpec(p, kind as NewMemberKind, st.id, levelId), section);
}

function withSection(p: Project, m: MemberSpec, section: string): MemberSpec {
  if (!section) return m;
  if (!section.startsWith("like:")) {
    const o = sectionOptions(m).find((x) => x.label === section);
    if (!o) throw new Error(`${section} is not in the section list of this kind of member`);
    return o.member;
  }
  const id = section.slice(5);
  const both = (["section", "loads"] as const).reduce((q, w) => matchMembers(q, id, [m.id], w).project, {
    ...p,
    members: [...p.members, m],
  });
  return both.members.find((x) => x.id === m.id)!;
}

/** another member of the kind is drawn between the same points at the elevation */
export const occupied = (p: Project, kind: MemberSpec["kind"], at: { a: P2; b: P2; z: number }) =>
  locations(p).some(
    (l) =>
      l.m.kind === kind &&
      Math.abs(l.z - at.z) < 0.1 &&
      ((near(l.a, at.a) && near(l.b, at.b)) || (near(l.a, at.b) && near(l.b, at.a))),
  );

/**
 * Draw a kind (or "loc:<id>": more locations of an existing member) at each target. A target that
 * already holds a member of the kind at that elevation is left alone.
 */
export function drawOn(
  p: Project,
  draw: string,
  targets: Target[],
  o: DrawSettings,
): { project: Project; refs: LocRef[]; skipped: number } {
  const loc = draw.startsWith("loc:") ? draw.slice(4) : undefined;
  const old = p.members.find((m) => m.id === loc);
  const sample = old ?? sampleMember(p, draw as DrawKind, o.levelId);
  const shape = loc ? shapeOfMember(p, loc) : DRAW_SHAPE[draw as DrawKind];
  let q = p;
  const refs: LocRef[] = [];
  let skipped = 0;
  /** new marks of this command by size, each taking the further places of that size */
  const made: { key: string; id: string }[] = [];
  for (const t of targets) {
    const b = shape === "point" ? undefined : t.b;
    let ref: LocRef | undefined;
    let next = q;
    const key = b ? (shape === "area" ? `${r3(b[0] - t.a[0])}x${r3(b[1] - t.a[1])}` : dist(t.a, b).toFixed(2)) : "";
    // a shear wall has the force of its own line and place: a mark each
    const same =
      loc ?? (o.marks === "typical" && sample.kind !== "shearWall" ? made.find((m) => m.key === key)?.id : undefined);
    if (same) {
      const m = q.members.find((x) => x.id === same)!;
      next = addLocation(q, same, t.a, b, loc ? (m.plan ? undefined : o.z + (o.offset ?? 0)) : undefined);
      ref = { id: same, k: m.plan ? (m.plan.also?.length ?? 0) + 1 : 0 };
    } else {
      const r = drawMember(q, draw as DrawKind, o.levelId, t.a, b, o);
      next = {
        ...r.project,
        members: r.project.members.map((m) => (m.id === r.id ? withSection(q, m, o.section) : m)),
      };
      ref = { id: r.id, k: 0 };
    }
    const at = locations(next).find((l) => sameLoc(l, ref!))!;
    if (occupied(q, sample.kind, at)) {
      skipped++;
      continue;
    }
    if (!same) made.push({ key, id: ref.id });
    q = next;
    refs.push(ref);
  }
  return { project: q, refs, skipped };
}

// ---------------------------------------------------------------- joints

/**
 * Move a joint: every member end, post, footing and framing-area corner at the plan point goes along,
 * within the elevations given (default: the whole stack). Offsets from the joint are kept.
 */
export function moveJoint(
  p: Project,
  at: P2,
  to: P2,
  z: [number, number] = [-Infinity, Infinity],
): { project: Project; refs: LocRef[] } {
  const TOL = 0.3; // ends drawn to a post face or a plate edge belong to the joint too
  const d: P2 = [to[0] - at[0], to[1] - at[1]];
  const refs: LocRef[] = [];
  let q = p;
  for (const l of locations(p)) {
    if (l.z < z[0] || l.z > z[1]) continue;
    const pts: [P2, P2] = [[...l.a], [...l.b]];
    if (shapeOfMember(p, l.id) === "area") {
      // in the area's own axes, so that it stays a rectangle
      const box = areaBox(l.m.plan, l.a, l.b);
      const [own, from, by] = [pts.map(box.of), box.of(at), box.of(to)];
      const i = [0, 1].find((k) => Math.abs(own[k][0] - from[0]) <= TOL);
      const j = [0, 1].find((k) => Math.abs(own[k][1] - from[1]) <= TOL);
      if (i === undefined || j === undefined) continue;
      own[i][0] += by[0] - from[0];
      own[j][1] += by[1] - from[1];
      if (Math.abs(own[0][0] - own[1][0]) < 0.25 || Math.abs(own[0][1] - own[1][1]) < 0.25)
        throw new Error(`${l.m.mark} would have no width: move the joint less, or delete the area first`);
      pts[0] = box.at(...own[0]);
      pts[1] = box.at(...own[1]);
    } else {
      const ends = [near(l.a, at, TOL), near(l.b, at, TOL)];
      if (!ends[0] && !ends[1]) continue;
      ends.forEach((on, k) => on && (pts[k] = [pts[k][0] + d[0], pts[k][1] + d[1]]));
      if (l.m.plan?.x2 !== undefined && dist(...pts) < 0.25)
        throw new Error(`${l.m.mark} would have no length: move the joint less, or delete the member first`);
    }
    const round = (v: P2): P2 => [r3(v[0]), r3(v[1])];
    q = setLocation(q, l, round(pts[0]), round(pts[1]), l.z);
    refs.push({ id: l.id, k: l.k });
  }
  return { project: q, refs };
}

/**
 * Put ends and corners within tol (ft) of a grid line onto it; the number of locations moved.
 * shortcut: lines parallel to X or Y only, extend to skewed lines when such grids are drawn on
 */
export function alignToGrid(p: Project, refs: LocRef[], tol = 0.5): { project: Project; n: number } {
  const lines = (axis: 0 | 1) =>
    (p.grids ?? []).filter((g) => Math.abs(axis ? g.y1 - g.y2 : g.x1 - g.x2) < 1e-6).map((g) => (axis ? g.y1 : g.x1));
  const on = [lines(0), lines(1)];
  const put = (v: number, axis: 0 | 1) => {
    const g = on[axis].filter((x) => Math.abs(x - v) <= tol).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0];
    return g ?? v;
  };
  let q = p;
  let n = 0;
  for (const r of refs) {
    const l = locations(p).find((x) => sameLoc(x, r));
    if (!l || l.m.plan?.angle) continue;
    const [a, b] = [l.a, l.b].map((v): P2 => [put(v[0], 0), put(v[1], 1)]);
    if (near(a, l.a, 1e-6) && near(b, l.b, 1e-6)) continue;
    if (l.m.plan?.x2 !== undefined && dist(a, b) < 0.25) continue;
    q = setLocation(q, r, a, b, l.z);
    n++;
  }
  return { project: q, n };
}

/**
 * Extend or trim a location to the line through a and b: the end nearer to the line goes on it; a member the
 * line crosses loses the part `pick` is on. A framing area moves the side that runs along the line.
 */
export function extendTo(p: Project, ref: LocRef, a: P2, b: P2, pick: P2): Project {
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (!l) return p;
  const shape = shapeOfMember(p, l.id);
  if (shape === "point") throw new Error(`${l.m.mark} has no length to extend`);
  if (l.m.kind === "stair")
    throw new Error(`${l.m.mark}: a flight is as long as its treads. Change them in Properties`);
  const cross = (u: P2, v: P2) => u[0] * v[1] - u[1] * v[0];
  /** the end to move, of two on a line with the target t between or beyond them, and the point picked at s */
  const end = (from: number, to: number, t: number, s: number) => {
    const crossed = t > Math.min(from, to) + 0.25 && t < Math.max(from, to) - 0.25;
    if (crossed) return (s < t ? from < to : from > to) ? 0 : 1;
    return Math.abs(from - t) <= Math.abs(to - t) ? 0 : 1;
  };
  const round = (v: P2): P2 => [r3(v[0]), r3(v[1])];
  let pts: [P2, P2] = [l.a, l.b];
  if (shape === "area") {
    const box = areaBox(l.m.plan, l.a, l.b);
    const own = [l.a, l.b].map((q) => box.of(q));
    const [A, B, at] = [a, b, pick].map((q) => box.of(q));
    const d = [Math.abs(B[0] - A[0]), Math.abs(B[1] - A[1])];
    // the axis the line is square to
    const ax = d[0] < 0.02 * d[1] ? 0 : d[1] < 0.02 * d[0] ? 1 : undefined;
    if (ax === undefined) throw new Error(`No side of ${l.m.mark} runs along that line`);
    const t = (A[ax] + B[ax]) / 2;
    own[end(own[0][ax], own[1][ax], t, at[ax])][ax] = t;
    if (Math.abs(own[0][ax] - own[1][ax]) < 0.25) throw new Error(`${l.m.mark} would have no width`);
    pts = [box.at(...own[0]), box.at(...own[1])];
  } else {
    const L = dist(l.a, l.b);
    const u: P2 = [(l.b[0] - l.a[0]) / L, (l.b[1] - l.a[1]) / L];
    const n = dist(a, b);
    const v: P2 = [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
    if (Math.abs(cross(u, v)) < 0.05) throw new Error(`${l.m.mark} runs along that line and does not meet it`);
    const t = cross([a[0] - l.a[0], a[1] - l.a[1]], v) / cross(u, v);
    const s = (pick[0] - l.a[0]) * u[0] + (pick[1] - l.a[1]) * u[1];
    const k = end(0, L, t, s);
    if (Math.abs(k ? t : L - t) < 0.25) throw new Error(`${l.m.mark} would have no length`);
    pts = [...pts];
    pts[k] = [l.a[0] + t * u[0], l.a[1] + t * u[1]];
  }
  const [q0, q1] = pts.map(round);
  if (near(q0, l.a, 0.005) && near(q1, l.b, 0.005)) throw new Error(`${l.m.mark} already ends on that line`);
  return setLocation(p, ref, q0, q1, l.z);
}

// ---------------------------------------------------------------- wall openings

export interface OpeningInput {
  type: "door" | "window";
  width: number;
  /** above the bottom of the wall, ft */
  head: number;
  sill: number;
}

/** where an opening centred x ft along a drawn wall goes: to the inch, clear of the ends by a stud */
export function openingAt(l: { m: MemberSpec; a: P2; b: P2 }, x: number, width: number): [number, number] {
  const L = l.m.kind === "wall" ? l.m.length : dist(l.a, l.b);
  if (!(width > 0) || width > L - 0.5)
    throw new Error(`An opening in ${l.m.mark} can be ${r3(L - 0.5)} ft wide at most`);
  const at = (x * L) / dist(l.a, l.b) - width / 2;
  const x1 = Math.max(0.25, Math.min(L - 0.25 - width, Math.round(at * 12) / 12));
  return [r3(x1), r3(x1 + width)];
}

/** a door or window in a bearing wall, with the jack and king studs of the general notes for its width */
export function addOpening(p: Project, ref: LocRef, x: number, o: OpeningInput): { project: Project; label: string } {
  const l = locations(p).find((v) => sameLoc(v, ref));
  if (l?.m.kind !== "wall") throw new Error("Click a bearing wall");
  const m = l.m;
  const [x1, x2] = openingAt(l, x, o.width);
  const sill = o.type === "door" ? undefined : o.sill;
  if (!(o.head > (sill ?? 0) + 0.5)) throw new Error("The head is at least 6 in. above the sill");
  if (o.head > m.plateHeight - 0.5)
    throw new Error(`The head is too high for the ${r3(m.plateHeight)} ft wall ${m.mark}`);
  const hit = m.openings.find((v) => x1 < v.x2 + 0.25 && x2 > v.x1 - 0.25);
  if (hit) throw new Error(`Opening ${hit.label} is there already`);
  const letter = o.type === "door" ? "D" : "W";
  let n = 1;
  while (m.openings.some((v) => v.label === `${letter}${n}`)) n++;
  const label = `${letter}${n}`;
  const made = {
    label,
    type: o.type,
    x1,
    x2,
    head: o.head,
    sill,
    jacks: minJacks(o.width),
    kings: minKings(o.width) ?? 2,
  };
  return {
    project: { ...p, members: p.members.map((v) => (v === m ? { ...m, openings: [...m.openings, made] } : v)) },
    label,
  };
}

// ---------------------------------------------------------------- divide and join

type Part = { x1?: number; x2?: number };
/** a partial load within the stretch s0 → s1 of a member of length L, measured from s0 */
const clip = <T extends Part>(v: T, s0: number, s1: number, L: number): T[] => {
  const lo = Math.max(v.x1 ?? 0, s0);
  const hi = Math.min(v.x2 ?? L, s1);
  if (hi - lo < 0.01) return [];
  return [{ ...v, x1: lo - s0 < 0.01 ? undefined : r3(lo - s0), x2: s1 - hi < 0.01 ? undefined : r3(hi - s0) }];
};
type Item = Part & { kind?: string; x?: number };
export const cutItems = <T extends Item>(v: T[], s0: number, s1: number, L: number): T[] =>
  v.flatMap((e) => {
    if (e.kind === "drift")
      throw new Error("A snow drift load is on this member: divide or join it after removing the load");
    if (e.kind !== "point") return clip(e, s0, s1, L);
    const x = e.x ?? 0;
    // a load on the cut goes to the piece that starts there; the last piece keeps its end
    return x >= s0 - 1e-6 && (x < s1 - 1e-6 || s1 > L - 1e-6) ? [{ ...e, x: r3(x - s0) }] : [];
  });
const shiftItems = <T extends Item>(v: T[], by: number, L: number): T[] =>
  v.map((e) => {
    if (e.kind === "drift")
      throw new Error("A snow drift load is on this member: divide or join it after removing the load");
    if (e.kind === "point") return { ...e, x: r3((e.x ?? 0) + by) };
    return { ...e, x1: r3((e.x1 ?? 0) + by), x2: r3((e.x2 ?? L) + by) };
  });

type Line = Extract<MemberSpec, { kind: "beam" | "steelBeam" | "wall" }>;
const lineLength = (m: Line) =>
  m.kind === "wall" ? m.length : m.spans.reduce((s, v) => s + v, (m.leftCantilever ?? 0) + (m.rightCantilever ?? 0));

function piece(m: Line, s0: number, s1: number): Line {
  const L = lineLength(m);
  const [first, last] = [s0 < 0.01, s1 > L - 0.01];
  const loads = {
    area: m.area.flatMap((a) => clip(a, s0, s1, L)),
    walls: m.walls.flatMap((a) => clip(a, s0, s1, L)),
    extra: cutItems(m.extra, s0, s1, L),
    links: cutItems(m.links, s0, s1, L),
  };
  if (m.kind === "wall") {
    const cut = m.openings.find((o) => (s0 > o.x1 && s0 < o.x2) || (s1 > o.x1 && s1 < o.x2));
    if (cut) throw new Error(`The cut goes through the opening ${cut.label}`);
    return {
      ...m,
      ...loads,
      length: r3(s1 - s0),
      openings: m.openings
        .filter((o) => o.x1 >= s0 - 0.01 && o.x2 <= s1 + 0.01)
        .map((o) => ({ ...o, x1: r3(o.x1 - s0), x2: r3(o.x2 - s0) })),
      packs: m.packs.filter((k) => k.x >= s0 && (k.x < s1 || last)).map((k) => ({ ...k, x: r3(k.x - s0) })),
    };
  }
  // the supports inside the piece stay; a cut is an end of the piece
  const sup = m.spans.reduce((v, s) => [...v, v[v.length - 1] + s], [m.leftCantilever ?? 0]);
  const at = [
    ...(first ? [] : [s0]),
    ...sup.filter((x) => (first || x > s0 + 0.25) && (last || x < s1 - 0.25)),
    ...(last ? [] : [s1]),
  ];
  const spans = at.slice(1).map((x, i) => r3(x - at[i]));
  if (!spans.length) throw new Error("Divide: a piece needs two supports; cut it nearer the span");
  const bear = m.bearing as unknown[];
  return {
    ...m,
    ...loads,
    spans,
    leftCantilever: first ? m.leftCantilever : undefined,
    rightCantilever: last ? m.rightCantilever : undefined,
    bearing: spans.length + 1 === bear.length ? bear : at.map((_, i) => bear[i === 0 ? 0 : bear.length - 1]),
    ...("openings" in m && m.openings
      ? { openings: m.openings.filter((o) => o.x >= s0 && o.x < s1).map((o) => ({ ...o, x: r3(o.x - s0) })) }
      : {}),
  } as Line;
}

export const canDivide = (m: MemberSpec | undefined): m is Line | Extract<MemberSpec, { kind: "footing" }> =>
  m?.kind === "beam" || m?.kind === "steelBeam" || m?.kind === "wall" || (m?.kind === "footing" && m.type === "strip");

/** links that carry this member's reactions to others: their support numbers go with its geometry */
const dropSource = (p: Project, ids: string[]): Project => ({
  ...p,
  members: p.members.map((m) =>
    m.links.some((l) => ids.includes(l.sourceId))
      ? ({ ...m, links: m.links.filter((l) => !ids.includes(l.sourceId)) } as MemberSpec)
      : m,
  ),
});

/**
 * Cut one location of a beam, bearing wall or strip footing at distances from its first end (ft). The
 * pieces keep the section and their share of the loads; the first keeps the mark, unless the mark has
 * other locations.
 */
export function divideMember(p: Project, ref: LocRef, cuts: number[]): { project: Project; refs: LocRef[] } {
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (!l) throw new Error("Select the member to divide");
  const m = l.m;
  const D = dist(l.a, l.b);
  const s = [0, ...[...new Set(cuts.map(r3))].sort((a, b) => a - b), D];
  if (s.length < 3 || s.slice(1).some((x, i) => x - s[i] < 0.5)) throw new Error("Divide: pieces of at least 6 in.");
  const at = (x: number): P2 => [r3(l.a[0] + ((l.b[0] - l.a[0]) * x) / D), r3(l.a[1] + ((l.b[1] - l.a[1]) * x) / D)];
  const seg = s.slice(1).map((x, i): [P2, P2] => [at(s[i]), at(x)]);
  if (m.kind === "footing" && m.type === "strip") {
    // designed per foot of length: the pieces are locations of the one footing
    let q = setLocation(p, ref, ...seg[0], l.z);
    const n = m.plan!.also?.length ?? 0;
    for (const [a, b] of seg.slice(1)) q = addLocation(q, m.id, a, b, l.z);
    return { project: q, refs: [ref, ...seg.slice(1).map((_, i) => ({ id: m.id, k: n + 1 + i }))] };
  }
  if (!canDivide(m) || m.kind === "footing") throw new Error("Divide works on beams, bearing walls and strip footings");
  const L = lineLength(m);
  if (Math.abs(L - D) > 0.5)
    throw new Error(
      `${m.mark} is drawn ${D.toFixed(2)} ft long and designed for ${L.toFixed(2)} ft: set one from the other first`,
    );
  const alone = !m.plan!.also?.length;
  let q = dropSource(p, [m.id]);
  const refs: LocRef[] = [];
  seg.forEach(([a, b], i) => {
    const k = L / D;
    const made = piece(m, s[i] * k, s[i + 1] * k);
    const { also: _also, s0: _s0, ...plan } = m.plan!;
    void _also;
    void _s0;
    const keep = alone && i === 0;
    const id = keep ? { id: m.id, mark: m.mark } : (({ id, mark }) => ({ id, mark }))(duplicateMember(q, m));
    const next = { ...made, ...id, plan: { ...plan, x1: a[0], y1: a[1], x2: b[0], y2: b[1], z: l.z } } as MemberSpec;
    q = { ...q, members: keep ? q.members.map((x) => (x.id === m.id ? next : x)) : [...q.members, next] };
    refs.push({ id: id.id, k: 0 });
  });
  if (!alone) {
    const also = m.plan!.also!;
    const rest = [{ ...m.plan!, also: undefined }, ...also].filter((_, i) => i !== ref.k);
    q = {
      ...q,
      members: q.members.map((x) =>
        x.id === m.id
          ? ({ ...x, plan: { ...m.plan!, ...rest[0], z: rest[0].z ?? m.plan!.z, also: rest.slice(1) } } as MemberSpec)
          : x,
      ),
    };
  }
  return { project: q, refs };
}

/** join beams or bearing walls drawn end to end on one line into the first: spans, lengths and loads run on */
export function joinMembers(p: Project, refs: LocRef[]): { project: Project; refs: LocRef[] } {
  const all = refs.map((r) => locations(p).find((l) => sameLoc(l, r))!);
  const main = all[0];
  if (all.length < 2) throw new Error("Join: select two or more members in a line");
  const lines = all.map((l) => {
    if (l.m.kind !== "beam" && l.m.kind !== "steelBeam" && l.m.kind !== "wall")
      throw new Error("Join works on beams and bearing walls");
    if (l.m.plan!.also?.length)
      throw new Error(`${l.m.mark} has more than one location: give this one its own mark first`);
    if (JSON.stringify([l.m.kind, sectionOf(l.m)]) !== JSON.stringify([main.m.kind, sectionOf(main.m)]))
      throw new Error(`${l.m.mark} and ${main.m.mark} have different sections`);
    return { ...l, m: l.m as Line };
  });
  const D = dist(main.a, main.b);
  const u: P2 = [(main.b[0] - main.a[0]) / D, (main.b[1] - main.a[1]) / D];
  const pos = (q: P2) => (q[0] - main.a[0]) * u[0] + (q[1] - main.a[1]) * u[1];
  const off = (q: P2) => Math.abs((q[0] - main.a[0]) * u[1] - (q[1] - main.a[1]) * u[0]);
  const row = lines.sort((x, y) => pos(x.a) - pos(y.a));
  row.forEach((l, i) => {
    if (off(l.a) > 0.25 || off(l.b) > 0.25 || Math.abs(l.z - main.z) > 0.1 || pos(l.b) < pos(l.a))
      throw new Error(`${l.m.mark} is not on the line of ${main.m.mark} (same direction and elevation)`);
    if (i && Math.abs(pos(l.a) - pos(row[i - 1].b)) > 0.25)
      throw new Error(`${l.m.mark} does not meet ${row[i - 1].m.mark}`);
  });
  const total = row.reduce((s, l) => s + lineLength(l.m), 0);
  let x = 0;
  const parts = row.map((l) => {
    const L = lineLength(l.m);
    const by = x;
    x += L;
    return {
      area: shiftItems(l.m.area, by, L),
      walls: shiftItems(l.m.walls, by, L),
      extra: shiftItems(l.m.extra, by, L),
      links: shiftItems(l.m.links, by, L),
      openings: l.m.kind === "wall" ? l.m.openings.map((o) => ({ ...o, x1: r3(o.x1 + by), x2: r3(o.x2 + by) })) : [],
      packs: l.m.kind === "wall" ? l.m.packs.map((k) => ({ ...k, x: r3(k.x + by) })) : [],
      holes: l.m.kind === "beam" ? (l.m.openings ?? []).map((o) => ({ ...o, x: r3(o.x + by) })) : [],
    };
  });
  const loads = {
    area: parts.flatMap((v) => v.area),
    walls: parts.flatMap((v) => v.walls),
    extra: parts.flatMap((v) => v.extra),
    links: parts.flatMap((v) => v.links),
  };
  const m = main.m as Line;
  const joined =
    m.kind === "wall"
      ? {
          ...m,
          ...loads,
          length: r3(total),
          openings: parts.flatMap((v) => v.openings),
          packs: parts.flatMap((v) => v.packs),
        }
      : {
          ...m,
          ...loads,
          // continuous over the joints; the supports found under it set the spans (modelFollow)
          spans: row.flatMap((l) => (l.m as Extract<Line, { spans: number[] }>).spans),
          leftCantilever: (row[0].m as typeof m).leftCantilever,
          rightCantilever: (row[row.length - 1].m as typeof m).rightCantilever,
          bearing: row.flatMap((l, i) => ((l.m as typeof m).bearing as unknown[]).slice(i ? 1 : 0)),
          ...(parts.some((v) => v.holes.length) ? { openings: parts.flatMap((v) => v.holes) } : {}),
        };
  if ("spans" in joined && joined.spans.length > 3) throw new Error("A beam is designed for up to 3 continuous spans");
  const [a, b] = [row[0].a, row[row.length - 1].b];
  const ids = row.map((l) => l.id);
  let q = dropSource(p, ids);
  for (const id of ids) if (id !== main.id) q = removeMember(q, id);
  return {
    project: {
      ...q,
      members: q.members.map((v) =>
        v.id === main.id
          ? ({ ...joined, plan: { ...m.plan!, x1: a[0], y1: a[1], x2: b[0], y2: b[1], s0: undefined } } as MemberSpec)
          : v,
      ),
    },
    refs: [{ id: main.id, k: 0 }],
  };
}

/** one location of a typical member as a member of its own: next mark, same section and loads */
export function ownMark(p: Project, ref: LocRef): { project: Project; id: string } {
  const m = p.members.find((x) => x.id === ref.id);
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (!m?.plan?.also?.length || !l) return { project: p, id: ref.id };
  const all = [{ ...m.plan, also: undefined }, ...m.plan.also];
  const { also: _also, ...plan } = m.plan;
  void _also;
  const mine = all[ref.k];
  const copy = {
    ...duplicateMember(p, m),
    links: [],
    plan: { ...plan, x1: mine.x1, y1: mine.y1, x2: mine.x2, y2: mine.y2, z: l.z },
  } as MemberSpec;
  const rest = all.filter((_, i) => i !== ref.k);
  const left = { ...m, plan: { ...plan, ...rest[0], z: rest[0].z ?? plan.z, also: rest.slice(1) } } as MemberSpec;
  return { project: { ...p, members: [...p.members.map((x) => (x.id === m.id ? left : x)), copy] }, id: copy.id };
}

// ---------------------------------------------------------------- assign

const swap = (p: Project, ids: string[], fn: (m: MemberSpec) => MemberSpec | undefined) => {
  let n = 0;
  const members = p.members.map((m) => {
    const next = ids.includes(m.id) ? fn(m) : undefined;
    if (next) n++;
    return next ?? m;
  });
  return { project: n ? { ...p, members } : p, n };
};

/** give a section (a sectionOptions label) to the members of the ids that can take it; the number changed */
export const assignSection = (p: Project, ids: string[], label: string) =>
  swap(p, ids, (m) => sectionOptions(m).find((o) => o.label === label)?.member);

export type LoadInput =
  /** plf over the length, or from x1 to x2 (ft) */
  | { kind: "line"; type: LoadType; w: number; x1?: number; x2?: number; label?: string }
  /** lb at x ft from the first end (absent: midspan; posts and pads: on top) */
  | { kind: "point"; type: LoadType; P: number; x?: number; label?: string }
  /** psf: on framing areas their own dead and live load; on beams and walls over a tributary width (ft) */
  | { kind: "area"; dead: number; live: number; trib?: number; label?: string };

export const LOAD_KINDS: Record<LoadInput["kind"], ReadonlySet<MemberSpec["kind"]>> = {
  line: new Set([...BEAMS, ...FLOORS, "wall", "ceilingJoist"]),
  point: new Set([...BEAMS, ...FLOORS, ...POSTS, "wall", "ceilingJoist", "footing"]),
  area: new Set([...BEAMS, ...FLOORS, "wall"]),
};

/** add a load to every member of the ids that can take it; the number changed */
export function assignLoad(p: Project, ids: string[], load: LoadInput): { project: Project; n: number } {
  if (load.kind !== "area" && !LOAD_TYPES.includes(load.type)) throw new Error("Choose a load type");
  return swap(p, ids, (m) => {
    if (!LOAD_KINDS[load.kind].has(m.kind) || !("extra" in m)) return undefined;
    if (load.kind === "area") {
      if (FLOORS.has(m.kind) && "live" in m)
        return { ...m, dead: { psf: load.dead }, live: { ...m.live, psf: load.live } } as MemberSpec;
      if (!("area" in m) || !(load.trib && load.trib > 0)) return undefined;
      const item = {
        label: load.label || "Area load",
        trib: load.trib,
        dead: { psf: load.dead },
        live: { psf: load.live },
      };
      return { ...m, area: [...m.area, item] } as MemberSpec;
    }
    const L = "spans" in m ? m.spans.reduce((s, v) => s + v, 0) : m.kind === "wall" ? m.length : 0;
    if (load.kind === "point" && m.kind === "footing" && m.type !== "pad") return undefined;
    if (load.kind === "line") {
      if (load.x1 !== undefined && load.x1 >= Math.min(load.x2 ?? L, L)) return undefined;
      const x2 = load.x2 === undefined ? undefined : Math.min(load.x2, L);
      return { ...m, extra: [...m.extra, { ...load, label: load.label || "Line load", x2 }] } as MemberSpec;
    }
    if (load.x !== undefined && L && load.x > L) return undefined;
    const x = load.x ?? r3(L / 2 + (("leftCantilever" in m && m.leftCantilever) || 0));
    return { ...m, extra: [...m.extra, { ...load, label: load.label || "Point load", x }] } as MemberSpec;
  });
}

/** take off the line, point and tributary loads entered on the members (carried loads and their own loads stay) */
export const clearLoads = (p: Project, ids: string[]) =>
  swap(p, ids, (m) =>
    ("extra" in m && m.extra.length) || ("area" in m && Array.isArray(m.area) && m.area.length)
      ? ({ ...m, extra: [], ...("area" in m && Array.isArray(m.area) ? { area: [] } : {}) } as MemberSpec)
      : undefined,
  );
