/**
 * Floor and roof openings (stairs, skylights, attic access, chimneys), cut in a drawn framing area the way they
 * are framed: the members on both sides run through, tail members stop at a header at each end of the opening,
 * and the headers hang from doubled trimmers. Nothing is kept as "an opening": the pieces are members with
 * designs of their own, and their spans, links and loads follow the drawing (modelFollow).
 */

import type { MemberSpec, Project } from "@/engine/project/schema";
import { nextMark } from "@/engine/project/marks";
import { duplicateMember, newMemberSpec } from "@/engine/project/templates";
import { AREAS, BEAMS, isTruss, WALLS } from "./kinds";
import { instances, MAX_GAP, ONE_SHARE, topAt } from "./loadPath";
import { areaBox, ijoistDepth } from "./model3d";
import { cutItems } from "./modelDraw";
import { deleteLocation, inArea, levelRows, locations, toSeg, type Located, type LocRef, type P2 } from "./modelEdit";
import { sameLoc } from "./modelGroup";
import { levelOf } from "./modelSetup";

type Framing = Extract<MemberSpec, { kind: "joist" | "ijoist" | "ceilingJoist" | "rafter" }>;
type Beam = Extract<MemberSpec, { kind: "beam" }>;
type Range = [number, number];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const LINES = new Set<MemberSpec["kind"]>([...BEAMS, ...WALLS]);
/** an edge of the opening this close to an edge of the framing is on it, ft */
const EDGE = 0.5;
const MIN = 1;

/** the framing area of a level an opening is drawn over: the selected one, else the only one there */
export function openingHost(p: Project, levelId: string, a: P2, b: P2, sel?: LocRef, only?: "rafter"): Located {
  const mid: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const rows = levelRows(p);
  const here = locations(p).filter(
    (l) =>
      (only ? l.m.kind === only : AREAS.has(l.m.kind)) &&
      inArea(l, mid, only && EDGE) &&
      ((sel && sameLoc(l, sel)) || levelOf(l, rows) === levelId),
  );
  const mine = here.find((l) => sel && sameLoc(l, sel)) ?? (here.length === 1 ? here[0] : undefined);
  if (mine) return mine;
  if (!here.length)
    throw new Error(
      only
        ? "Draw the front of the dormer over the rafters of the work level"
        : "Draw the opening over the joists or rafters of the work level",
    );
  const marks = [...new Set(here.map((l) => l.m.mark))].join(" and ");
  throw new Error(`${marks} are both here: select the one to cut, then draw ${only ? "the dormer" : "the opening"}`);
}

/** cut the opening between two corners in one framing area; `refs`: every member made */
export function cutOpening(
  p: Project,
  ref: LocRef,
  a: P2,
  b: P2,
): { project: Project; refs: LocRef[]; headers: string[]; trimmers: string[]; tails: string[] } {
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (!l || !AREAS.has(l.m.kind)) throw new Error("Draw the opening over joists or rafters");
  if (isTruss(l.m))
    throw new Error(`${l.m.mark} are trusses: they are not cut. The truss manufacturer frames the opening`);
  if (l.m.kind === "concreteSlab" || l.m.kind === "purlin")
    throw new Error(`${l.m.mark}: the opening tool cuts wood framing. Draw the slab or purlins around the opening`);
  const m = l.m as Framing;
  const pl = m.plan!;
  const roof = m.kind === "rafter" && (pl.rise ?? 0) > 0;
  if (roof && pl.roof === "hip")
    throw new Error(`${m.mark} is a hip roof: draw the slope with the opening as rafters of its own, then cut it`);
  if (pl.into || p.members.some((x) => x.plan?.into === m.id))
    throw new Error(`${m.mark} is joined to another roof: draw the headers and trimmers of the opening as beams`);
  if (roof && m.ridge === "board")
    throw new Error(
      `${m.mark} leans on a ridge board, which cannot carry the trimmers of an opening: set the ridge to a beam first`,
    );

  const box = areaBox(pl, l.a, l.b);
  const [s0, s1] = box.s;
  const [c0, c1] = box.c;
  const [p1, p2] = [box.of(a), box.of(b)];
  const drawn = [0, 1].map((k): Range => [Math.min(p1[k], p2[k]), Math.max(p1[k], p2[k])]);
  if (drawn.some(([x, y]) => y - x < MIN)) throw new Error("An opening is at least 1 ft each way");

  // the slope it is in: a gable roof has two, up to the ridge from either side
  const gable = roof && pl.roof !== "shed";
  const mid = (s0 + s1) / 2;
  const left = (drawn[0][0] + drawn[0][1]) / 2 < mid;
  const [r0, r1] = gable ? (left ? [s0, mid] : [mid, s1]) : [s0, s1];
  if (gable && (left ? drawn[0][1] > mid + EDGE : drawn[0][0] < mid - EDGE))
    throw new Error("The opening goes over the ridge: cut each slope on its own");
  const fit = ([x, y]: Range, [lo, hi]: Range): Range => {
    if (x < lo - EDGE || y > hi + EDGE)
      throw new Error(`The opening goes past the edge of ${m.mark}: draw it inside one framing area`);
    return [x < lo + EDGE ? lo : x, y > hi - EDGE ? hi : y];
  };
  const [o0, o1] = fit(drawn[0], [r0, r1]);
  const [d0, d1] = fit(drawn[1], [c0, c1]);

  // top of the framing at s, and the low end of the slope
  const low = gable ? (left ? s0 : s1) : roof ? box.of(l.a)[0] : r0;
  const pitch = roof ? (pl.rise ?? 0) / (gable ? mid - s0 : s1 - s0) : 0;
  const top = (s: number) => r3(l.z + pitch * (gable ? mid - s0 - Math.abs(s - mid) : Math.abs(s - low)));
  const at = (s: number, c: number): P2 => box.at(s, c).map(r3) as P2;
  const { also: _also, s0: _s0, ...plan } = pl;
  void _also;
  void _s0;

  let q = p;
  const refs: LocRef[] = [];
  const put = (made: MemberSpec) => {
    q = { ...q, members: [...q.members, made] };
    refs.push({ id: made.id, k: 0 });
    return made.mark;
  };
  /** a part of the framing over sa → sb and ca → cb, as a mark of its own */
  const part = (what: string, [sa, sb]: Range, [ca, cb]: Range) => {
    const [x, y] = top(sb) < top(sa) ? [sb, sa] : [sa, sb];
    const [q1, q2] = [at(x, ca), at(y, cb)];
    const eave = Math.abs(top(x) - l.z) < 0.01;
    const base = { ...duplicateMember(q, m), links: [], description: `${what} at the opening in ${m.mark}` };
    const loc = { ...plan, dir: box.dir, x1: q1[0], y1: q1[1], x2: q2[0], y2: q2[1], z: top(x) };
    // the purlins and walls under this part, from its low end
    const from = Math.abs(x - (gable ? (x < mid ? s0 : s1) : low));
    const on = m.kind === "rafter" ? m.supports?.map((v) => r3(v - from)) : undefined;
    const under = on?.filter((v) => v >= 0.5 && v <= sb - sa - 0.5);
    if (m.kind === "rafter")
      return put({
        ...base,
        plan: roof ? { ...loc, roof: "shed", rise: r3(pitch * (sb - sa)) } : loc,
        run: r3(roof ? sb - sa : (sb - sa) / 2),
        supports: under?.length ? under : undefined,
        // on a header: a hanger, with the least bearing on wood
        ...(eave ? {} : { overhang: 0, seatCut: 0, plateSeat: Math.min(m.plateSeat, 1.5) }),
      } as MemberSpec);
    return put({
      ...base,
      plan: loc,
      spans: [r3(sb - sa)],
      bearing: [m.bearing[0], m.bearing[m.bearing.length - 1]],
      extra: cutItems(m.extra, sa - s0, sb - s0, s1 - s0),
      ...("leftCantilever" in m ? { leftCantilever: undefined, rightCantilever: undefined } : {}),
      ...("openings" in m ? { openings: undefined } : {}),
      // a joist cut at the opening ties no rafters
      ...(m.kind === "ceilingJoist" ? { tensionFrom: undefined, heel: undefined } : {}),
    } as MemberSpec);
  };
  /** a doubled joist or rafter, flush with the framing */
  const flush = (what: string, q1: P2, q2: P2, z: number, more: Partial<Beam> = {}) => {
    const level = q.structures.flatMap((s) => s.levels).find((v) => v.id === m.levelId)?.number ?? 1;
    return put({
      ...(newMemberSpec(q, "beam", m.structureId, m.levelId) as Beam),
      mark: nextMark(q, "flush", level),
      description: `${what} at the opening in ${m.mark}`,
      role: "flush",
      material:
        m.kind === "ijoist"
          ? { kind: "scl", product: "LVL 2.0E", plies: 2, plyWidth: 1.75, d: ijoistDepth(m.depth) }
          : { kind: "sawn", species: m.species, grade: m.grade, size: m.size, plies: 2 },
      spans: [r3(Math.hypot(q2[0] - q1[0], q2[1] - q1[1]))],
      deflection: m.deflection,
      plan: { x1: q1[0], y1: q1[1], x2: q2[0], y2: q2[1], z },
      ...more,
    });
  };

  // an edge of the opening along a wall or beam that carries the framing there needs no trimmer or header
  const all = instances(p);
  const me = all.find((i) => i.m.id === l.id && i.k === l.k)!;
  const depth = roof ? me.top - me.bottom - (pl.rise ?? 0) : me.top - me.bottom;
  const carried = (...ends: Range[]) =>
    all.some(
      (i) =>
        LINES.has(i.m.kind) &&
        ends.every(([s, c]) => {
          const v = at(s, c);
          const t = topAt(i, v);
          return toSeg(v, i.a, i.b) <= EDGE && t <= top(s) + 0.1 && t >= top(s) - depth - MAX_GAP;
        }),
    );

  const across: Range = [d0, d1];
  const tails = (
    [
      [r0, o0],
      [o1, r1],
    ] as Range[]
  )
    .filter(([x, y]) => y - x > 1e-6)
    .map((s) => ({ s, mark: "", end: s[0] === r0 ? o0 : o1 }));
  for (const t of tails) t.mark = part("Tail members", t.s, across);
  if (gable) part("Members of the other slope", left ? [mid, s1] : [s0, mid], across);

  const headers = tails
    .filter((t) => !carried([t.end, d0], [t.end, d1]))
    .map((t) => flush("Header", at(t.end, d0), at(t.end, d1), top(t.end)));

  // trimmers: a mark for both sides, each with the load of one member; the headers hang from them
  const sides = headers.length ? across.filter((c) => !carried([o0, c], [o1, c])) : [];
  const trimmers: string[] = [];
  if (sides.length) {
    const [from, to] = roof && low === r1 ? [r1, r0] : [r0, r1];
    const own =
      m.kind === "rafter"
        ? { dead: { basis: "sloped" as const, ...m.dead }, roofLive: m.roofLive, snow: m.snow, rise: m.rise }
        : { dead: m.dead, live: m.live };
    trimmers.push(
      flush("Trimmer", at(from, sides[0]), at(to, sides[0]), top(from), {
        area: [{ label: `${m.mark}, ${ONE_SHARE}`, trib: r3(m.spacing / 12), ...own }],
        ...(m.kind === "rafter" ? {} : { extra: m.extra }),
        ...(roof ? { pitch: r3(pitch * 12) } : {}),
      }),
    );
    const t = q.members[q.members.length - 1];
    if (sides[1] !== undefined) {
      const [e, f] = [at(from, sides[1]), at(to, sides[1])];
      const also = [{ x1: e[0], y1: e[1], x2: f[0], y2: f[1] }];
      q = { ...q, members: q.members.map((x) => (x === t ? ({ ...t, plan: { ...t.plan!, also } } as MemberSpec) : x)) };
    }
  }

  // the members beside the opening keep the mark
  const full = (
    [
      [c0, d0],
      [d1, c1],
    ] as Range[]
  ).filter(([x, y]) => y - x > 1e-6);
  if (!full.length) q = deleteLocation(q, ref, "member");
  else {
    const low1 = roof && !gable && low === s1;
    const [x, y] = low1 ? [s1, s0] : [s0, s1];
    const locs = full.map(([ca, cb]) => {
      const [q1, q2] = [at(x, ca), at(y, cb)];
      return { x1: q1[0], y1: q1[1], x2: q2[0], y2: q2[1], z: l.z };
    });
    q = {
      ...q,
      members: q.members.map((v) => {
        if (v.id !== m.id) return v;
        const was = [{ ...plan }, ...(pl.also ?? [])].map((c) => ({ ...c, z: c.z ?? pl.z }));
        was.splice(l.k, 1, ...(locs as typeof was));
        const [first, ...rest] = was;
        const { x1, y1, x2, y2, z } = first;
        return {
          ...v,
          plan: {
            ...plan,
            dir: box.dir,
            ...{ x1, y1, x2, y2, z },
            also: rest.length
              ? rest.map((c) => ({ x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, ...(c.z === z ? {} : { z: c.z }) }))
              : undefined,
          },
        } as MemberSpec;
      }),
    };
  }
  return { project: q, refs, headers, trimmers, tails: tails.map((t) => t.mark) };
}
