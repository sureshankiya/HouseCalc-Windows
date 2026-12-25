/**
 * Editing several members of the 3D model at once — selection by rule, group move / copy / delete,
 * one member's section or loads given to others, a story copied to other levels — and the frame
 * generator (columns, beams, joists and pads on a grid, story by story). Pure project edits.
 */

import type { MemberSpec, Project } from "@/engine/project/schema";
import type { ProjectDesign } from "@/engine/project/design";
import { duplicateMember, newId } from "@/engine/project/templates";
import {
  addLocation,
  copyLocation,
  deleteLocation,
  drawMember,
  gridsFromSpacings,
  levelRows,
  locations,
  mirrorLocation,
  moveLocation,
  setLocation,
  shapeOfMember,
  turned,
  type LocRef,
  type P2,
} from "./modelEdit";
import { autoLink } from "./loadPath";

type D3 = [number, number, number];
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export const sameLoc = (a: LocRef, b: LocRef) => a.id === b.id && a.k === b.k;

// ---------------------------------------------------------------- selection

/** the places of the members of a named group */
export function groupRefs(p: Project, name: string): LocRef[] {
  const ids = new Set(p.groups?.find((g) => g.name === name)?.ids);
  return locations(p)
    .filter((l) => ids.has(l.id))
    .map(({ id, k }) => ({ id, k }));
}

/** name the members as a group, in place of the one of that name; without members the group goes */
export function setGroup(p: Project, name: string, ids: string[]): Project {
  const groups = (p.groups ?? []).filter((g) => g.name !== name);
  if (ids.length) groups.push({ name, ids });
  return { ...p, groups: groups.length ? groups : undefined };
}

export type SelectRule = "all" | "kind" | "level" | "section" | "mark" | "failing";

const SECTION = [
  "species",
  "grade",
  "size",
  "spacing",
  "material",
  "series",
  "depth",
  "shape",
  "topPlates",
  "bottomPlates",
  "sheathing",
  "sides",
  "stud",
  "endPost",
] as const;
const LOADS = ["dead", "live", "area", "walls", "extra", "snow", "roofLive", "wind", "deflection"] as const;

const pickKeys = (m: MemberSpec, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((k) => k in m).map((k) => [k, structuredClone((m as Record<string, unknown>)[k])]));
/** beam material and footing depth mean different things: a section goes to members of one kind only */
export const sectionOf = (m: MemberSpec) =>
  m.kind === "footing" ? pickKeys(m, ["type", "B", "L", "h", "rebar", "longitudinal"]) : pickKeys(m, SECTION);

/** placed locations chosen by a rule, relative to the member already selected */
export function selectBy(p: Project, design: ProjectDesign, rule: SelectRule, ref?: LocRef): LocRef[] {
  const m = ref && p.members.find((x) => x.id === ref.id);
  const sec = m && JSON.stringify(sectionOf(m));
  return locations(p)
    .filter(({ m: x }) => {
      if (rule === "all") return true;
      if (rule === "failing") return !design.outcomes.get(x.id)?.result?.pass;
      if (!m) return false;
      if (rule === "mark") return x.id === m.id;
      if (rule === "level") return x.levelId === m.levelId && x.structureId === m.structureId;
      if (x.kind !== m.kind) return false;
      return rule === "kind" || JSON.stringify(sectionOf(x)) === sec;
    })
    .map(({ id, k }) => ({ id, k }));
}

// ---------------------------------------------------------------- group edits

export const moveGroup = (p: Project, refs: LocRef[], d: D3): Project =>
  refs.reduce((q, r) => moveLocation(q, r, d), p);

/** last locations first, so the numbers of the ones still to go do not shift */
export const deleteGroup = (p: Project, refs: LocRef[]): Project =>
  [...refs].sort((a, b) => b.k - a.k).reduce((q, r) => deleteLocation(q, r), p);

/** links inside the copied group follow the copies; loads from members outside it are not repeated */
export function relink(p: Project, from: Project, map: Map<string, string>): Project {
  const back = new Map([...map].map(([a, b]) => [b, a]));
  return {
    ...p,
    members: p.members.map((m) => {
      const src = from.members.find((x) => x.id === back.get(m.id));
      if (!src) return m;
      const into = m.plan?.into && map.get(m.plan.into);
      return {
        ...m,
        ...(into ? { plan: { ...m.plan, into } } : {}),
        links: src.links
          .filter((l) => map.has(l.sourceId))
          .map((l) => ({ ...l, id: newId("k"), sourceId: map.get(l.sourceId)! })),
      } as MemberSpec;
    }),
  };
}

/** `count` copies of the selection at equal steps; "new" copies keep the load path among themselves */
export function copyGroup(
  p: Project,
  refs: LocRef[],
  d: D3,
  count: number,
  mode: "typical" | "new",
): { project: Project; refs: LocRef[] } {
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error("Array: 1 to 100 copies");
  if (Math.hypot(...d) < 0.25) throw new Error("Copy: a step of at least 3 in.");
  return repeat(p, refs, d, count, mode);
}

function repeat(
  p: Project,
  refs: LocRef[],
  d: D3,
  count: number,
  mode: "typical" | "new",
): { project: Project; refs: LocRef[] } {
  let q = p;
  let last: LocRef[] = [];
  for (let i = 1; i <= count; i++) {
    const map = new Map<string, string>();
    last = refs.map((r) => {
      const step: D3 = [d[0] * i, d[1] * i, d[2] * i];
      // more locations of one member in the selection stay locations of its one copy
      const c = mode === "new" ? map.get(r.id) : undefined;
      if (c) {
        const l = locations(p).find((x) => sameLoc(x, r))!;
        const at = (v: P2): P2 => [v[0] + step[0], v[1] + step[1]];
        q = addLocation(q, c, at(l.a), at(l.b), l.z + step[2]);
        return { id: c, k: q.members.find((m) => m.id === c)!.plan!.also!.length };
      }
      const res = copyLocation(q, r, step, mode);
      q = res.project;
      if (mode === "new") map.set(r.id, res.id);
      return {
        id: res.id,
        k: mode === "new" ? 0 : (q.members.find((m) => m.id === res.id)?.plan?.also?.length ?? 0),
      };
    });
    if (mode === "new") q = relink(q, p, map);
  }
  return { project: q, refs: last };
}

export function mirrorGroup(
  p: Project,
  refs: LocRef[],
  a: P2,
  b: P2,
  mode: "typical" | "new",
): { project: Project; refs: LocRef[] } {
  let q = p;
  const map = new Map<string, string>();
  const made = refs.map((r) => {
    const res = mirrorLocation(q, r, a, b, mode);
    q = res.project;
    if (mode === "new" && !map.has(r.id)) map.set(r.id, res.id);
    return {
      id: res.id,
      k: mode === "new" ? 0 : (q.members.find((m) => m.id === res.id)?.plan?.also?.length ?? 0),
    };
  });
  return { project: mode === "new" ? relink(q, p, map) : q, refs: made };
}

/**
 * Turn the selection about a point by deg (counter-clockwise on plan): moved (copies 0), or copied at
 * equal angles.
 */
export function rotateGroup(
  p: Project,
  refs: LocRef[],
  c: P2,
  deg: number,
  copies: number,
  mode: "typical" | "new",
): { project: Project; refs: LocRef[] } {
  if (!Number.isFinite(deg) || Math.abs(deg % 360) < 0.01) throw new Error("Rotate: enter an angle other than 0");
  if (!Number.isInteger(copies) || copies < 0 || copies > 100) throw new Error("Rotate: 0 to 100 copies");
  const areas = new Set(refs.filter((r) => shapeOfMember(p, r.id) === "area").map((r) => r.id));
  const markOf = (id: string) => p.members.find((m) => m.id === id)!.mark;
  let q = p;
  let last = refs;
  for (let i = copies ? 1 : 0; i <= copies; i++) {
    const t = (deg * (i || 1) * Math.PI) / 180;
    const turn = ([x, y]: P2): P2 => [
      r3(c[0] + (x - c[0]) * Math.cos(t) - (y - c[1]) * Math.sin(t)),
      r3(c[1] + (x - c[0]) * Math.sin(t) + (y - c[1]) * Math.cos(t)),
    ];
    const made = copies ? repeat(q, refs, [0, 0, 0], 1, mode) : { project: q, refs };
    q = made.project;
    refs.forEach((r, n) => {
      const l = locations(p).find((x) => sameLoc(x, r))!;
      q = setLocation(q, made.refs[n], turn(l.a), turn(l.b), l.z);
    });
    // the span direction and the angle are shared by all locations of a mark
    for (const id of areas) {
      const n = refs.findIndex((r) => r.id === id);
      const to = q.members.find((m) => m.id === made.refs[n].id)!;
      const pl = to.plan!;
      const next = turned(pl, (pl.angle ?? 0) + deg * (i || 1));
      if (next.dir === pl.dir && (next.angle ?? 0) === (pl.angle ?? 0)) continue;
      const mine = made.refs.filter((r) => r.id === to.id).length;
      if (mine !== 1 + (pl.also?.length ?? 0))
        throw new Error(`The span of ${markOf(id)} turns too: use new marks, or give this location its own mark first`);
      q = { ...q, members: q.members.map((m) => (m === to ? ({ ...m, plan: { ...pl, ...next } } as MemberSpec) : m)) };
    }
    last = made.refs;
  }
  return { project: q, refs: last };
}

/** copies of the selected beams, walls and strip footings beside them, d ft apart, on the side of the point */
export function offsetGroup(
  p: Project,
  refs: LocRef[],
  side: P2,
  d: number,
  count: number,
  mode: "typical" | "new",
): { project: Project; refs: LocRef[] } {
  if (!(d >= 0.25)) throw new Error("Offset: a distance of at least 3 in.");
  const lines = locations(p).filter((l) => refs.some((r) => sameLoc(l, r)) && shapeOfMember(p, l.id) === "line");
  if (!lines.length) throw new Error("Select beams, walls or strip footings: posts and framing areas are copied");
  // members that go the same way are copied together, so that new marks keep the load path among them
  const ways = new Map<string, { n: P2; refs: LocRef[] }>();
  for (const { id, k, a, b } of lines) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const left: P2 = [(a[1] - b[1]) / L, (b[0] - a[0]) / L];
    const on = (side[0] - a[0]) * left[0] + (side[1] - a[1]) * left[1] >= 0 ? 1 : -1;
    const n: P2 = [on * left[0], on * left[1]];
    const key = n.map((v) => v.toFixed(3)).join();
    ways.set(key, { n, refs: [...(ways.get(key)?.refs ?? []), { id, k }] });
  }
  let q = p;
  const made: LocRef[] = [];
  for (const w of ways.values()) {
    const r = copyGroup(q, w.refs, [w.n[0] * d, w.n[1] * d, 0], count, mode);
    q = r.project;
    made.push(...r.refs);
  }
  return { project: q, refs: made };
}

/** give one member's section (or loads) to other members of the same kind; the number changed */
export function matchMembers(
  p: Project,
  fromId: string,
  ids: string[],
  what: "section" | "loads",
): { project: Project; n: number } {
  const src = p.members.find((m) => m.id === fromId);
  if (!src) return { project: p, n: 0 };
  const patch = what === "section" ? sectionOf(src) : pickKeys(src, LOADS);
  let n = 0;
  const members = p.members.map((m) => {
    if (m.id === fromId || !ids.includes(m.id) || m.kind !== src.kind) return m;
    if (m.kind === "footing" && src.kind === "footing" && m.type !== src.type) return m;
    n++;
    return { ...m, ...structuredClone(patch) } as MemberSpec;
  });
  return { project: n ? { ...p, members } : p, n };
}

/**
 * Copy everything placed on one level to other levels, at the same height above each datum.
 * "new": members with their own marks and the load path among them; "typical": more locations of the
 * same marks. Shear walls get marks of their own; with a lateral model entered by hand they are left out, each
 * belongs to a wall line of its own story there (taken from the model, the copy gets its line too).
 */
export function replicateStory(
  p: Project,
  fromId: string,
  toIds: string[],
  mode: "typical" | "new",
  inferred: { id: string; z: number }[] = [],
): { project: Project; added: number; skipped: string[] } {
  const rows = levelRows(p, inferred);
  const from = rows.find((r) => r.id === fromId);
  const src = p.members.filter((m) => m.levelId === fromId && m.plan);
  const byHand = (m: MemberSpec) => m.kind === "shearPanel" || (m.kind === "shearWall" && !p.lateral?.fromModel);
  const skipped = src.filter(byHand).map((m) => m.mark);
  const set = src.filter((m) => !byHand(m));
  /** a typical member may stand on other stories too: only the locations of this one are copied */
  const here = (m: MemberSpec, z: number) => Math.abs(z - m.plan!.z) < (from?.height ?? 10) / 2;
  let q = p;
  let added = 0;
  for (const id of toIds) {
    const to = rows.find((r) => r.id === id);
    if (!from || !to || id === fromId) continue;
    const dz = to.z - from.z;
    const map = new Map<string, string>();
    for (const m of set) {
      const lift = (z: number) => Math.round((z + dz) * 1000) / 1000;
      if (mode === "typical" && m.kind !== "shearWall") {
        for (const l of locations(p).filter((x) => x.id === m.id && here(m, x.z))) {
          q = addLocation(q, m.id, l.a, m.plan!.x2 === undefined ? undefined : l.b, lift(l.z));
          added++;
        }
        continue;
      }
      const c = duplicateMember(q, { ...m, levelId: id, structureId: to.structureId });
      const plan = {
        ...m.plan!,
        z: lift(m.plan!.z),
        ...(m.plan!.also
          ? {
              also: m
                .plan!.also.filter((a) => here(m, a.z ?? m.plan!.z))
                .map((a) => (a.z === undefined ? a : { ...a, z: lift(a.z) })),
            }
          : {}),
      };
      map.set(m.id, c.id);
      q = { ...q, members: [...q.members, { ...c, links: [], plan } as MemberSpec] };
      added++;
    }
    if (map.size) q = relink(q, p, map);
  }
  return { project: q, added, skipped };
}

// ---------------------------------------------------------------- frame generator

export interface FrameGrid {
  xs: number[];
  ys: number[];
  /** story heights, bottom up, ft */
  heights: number[];
  column: "post" | "steelColumn";
  beam: "beam" | "steelBeam";
  /** joists over every bay, bearing on the beams */
  joists: boolean;
  /** pad footings under the bottom columns */
  pads: boolean;
}

/** levels from story heights, bottom up: Foundation at 0, Level 2 …, Roof */
export const storyLevels = (heights: number[]) =>
  [0, ...heights].map((_, i) => ({
    id: newId("lv"),
    name: i === 0 ? "Foundation" : i === heights.length ? "Roof" : `Level ${i + 1}`,
    number: i + 1,
    elevation: heights.slice(0, i).reduce((a, h) => a + h, 0),
  }));

/**
 * A regular frame on a grid: columns at every grid point, beams on the grid lines of every floor and
 * the roof, joists spanning the shorter bay direction on top of the beams, pads below; load path linked.
 * One mark per position type (corner, edge, interior), length and level, so typical members are designed
 * once for their worst location.
 */
export function generateFrame(p0: Project, g: FrameGrid): Project {
  if (!g.xs.length || !g.ys.length || !g.heights.length || [...g.xs, ...g.ys, ...g.heights].some((v) => !(v > 1)))
    throw new Error("Enter at least one X bay, one Y bay and one story height, each over 1 ft");
  const nPts = (g.xs.length + 1) * (g.ys.length + 1) * g.heights.length;
  if (nPts > 1500) throw new Error(`${nPts} columns — use fewer bays or stories (1,500 at most)`);
  if (p0.members.some((m) => m.plan)) throw new Error("The model already has members on plan: start a new project");
  const cum = (v: number[]) => v.reduce((a, s) => [...a, a[a.length - 1] + s], [0]);
  const X = cum(g.xs);
  const Y = cum(g.ys);
  const Z = cum(g.heights);
  // members not on plan keep their structure and levels
  const used = p0.members.length > 0;
  const st = used ? { id: newId("st"), name: "Frame", levels: [] } : p0.structures[0];
  const level = storyLevels(g.heights);
  let p: Project = {
    ...p0,
    grids: gridsFromSpacings(g.xs, g.ys),
    structures: [...(used ? p0.structures : p0.structures.slice(1)), { ...st, levels: level }],
  };
  /** members already made for a position type: the next one is another location of it */
  const made = new Map<string, string>();
  const put = (
    key: string,
    kind: Parameters<typeof drawMember>[1],
    li: number,
    a: P2,
    b: P2 | undefined,
    offset = 0,
  ) => {
    const id = made.get(key);
    if (id) {
      p = addLocation(p, id, a, b);
      return;
    }
    const r = drawMember(p, kind, level[li].id, a, b, {
      z: Z[li],
      height: g.heights[li] ?? 9,
      offset,
      dir: joistDir,
    });
    made.set(key, r.id);
    p = {
      ...r.project,
      members: r.project.members.map((m) =>
        m.id !== r.id
          ? m
          : ({
              ...m,
              description: `Frame generator: ${key.split("|")[0]}`,
              // the framing on the beams is linked to them: no template loads as well
              ...("area" in m && g.joists ? { area: [] } : {}),
            } as MemberSpec),
      ),
    };
  };
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const joistDir: "X" | "Y" = mean(g.xs) <= mean(g.ys) ? "X" : "Y";
  const edge = (i: number, n: number) => (i === 0 || i === n ? "edge" : "interior");
  const drop = g.joists ? -9.25 / 12 : 0; // beams under 2x10 joists
  for (let s = 1; s < Z.length; s++) {
    if (g.joists)
      for (let i = 0; i < g.xs.length; i++)
        for (let j = 0; j < g.ys.length; j++)
          put(
            `floor joists|${joistDir === "X" ? g.xs[i] : g.ys[j]}|${s}`,
            "joist",
            s,
            [X[i], Y[j]],
            [X[i + 1], Y[j + 1]],
          );
    for (let j = 0; j < Y.length; j++)
      for (let i = 0; i < g.xs.length; i++)
        put(`${edge(j, g.ys.length)} beam along X|${g.xs[i]}|${s}`, g.beam, s, [X[i], Y[j]], [X[i + 1], Y[j]], drop);
    for (let i = 0; i < X.length; i++)
      for (let j = 0; j < g.ys.length; j++)
        put(`${edge(i, g.xs.length)} beam along Y|${g.ys[j]}|${s}`, g.beam, s, [X[i], Y[j]], [X[i], Y[j + 1]], drop);
  }
  for (let s = 0; s < g.heights.length; s++)
    for (let i = 0; i < X.length; i++)
      for (let j = 0; j < Y.length; j++) {
        const e = [edge(i, g.xs.length), edge(j, g.ys.length)];
        const pos = e.every((x) => x === "edge") ? "corner" : e.includes("edge") ? "edge" : "interior";
        put(`${pos} column|${s}`, g.column, s, [X[i], Y[j]], undefined);
        if (s === 0 && g.pads) put(`${pos} pad footing|0`, "pad", 0, [X[i], Y[j]], undefined);
      }
  return autoLink(p).project;
}
