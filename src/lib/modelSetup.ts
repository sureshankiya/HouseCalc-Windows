/**
 * Grid lines and stories edited one at a time, as in ETABS: a line or a story moves and what is drawn
 * on it goes along (or stays, carry false). Pure project edits.
 */

import type { Project, SectionLine } from "@/engine/project/schema";
import { newId } from "@/engine/project/templates";
import { levelRows, locations, setLocation, shapeOfMember, type LevelRow, type Located, type P2 } from "./modelEdit";
import { moveGroup } from "./modelGroup";

type Grid = NonNullable<Project["grids"]>[number];
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const EXT = 4; // ft a line runs past the last line it crosses
const ON_LINE = 0.3; // ft: ends drawn to a post face or a plate edge belong to the line too

/** X: a line at a constant X; Y: at a constant Y; undefined: a skewed line */
export const gridAxis = (g: Grid): "X" | "Y" | undefined =>
  Math.abs(g.x1 - g.x2) < 1e-6 ? "X" : Math.abs(g.y1 - g.y2) < 1e-6 ? "Y" : undefined;
export const gridAt = (g: Grid) => (gridAxis(g) === "Y" ? g.y1 : g.x1);

/** a line's extent along itself, and with another extent */
const extent = (g: Grid): [number, number] => {
  const v = gridAxis(g) === "X" ? [g.y1, g.y2] : [g.x1, g.x2];
  return [Math.min(...v), Math.max(...v)];
};
const lineOf = (name: string, axis: "X" | "Y", at: number, [lo, hi]: [number, number]): Grid =>
  axis === "X" ? { name, x1: at, y1: lo, x2: at, y2: hi } : { name, x1: lo, y1: at, x2: hi, y2: at };
/** the crossing lines run on far enough to meet a line at a new place */
const reach = (g: Grid, axis: "X" | "Y", at: number): Grid => {
  const own = gridAxis(g);
  if (!own || own === axis) return g;
  const [lo, hi] = extent(g);
  return at < lo || at > hi ? lineOf(g.name, own, gridAt(g), [Math.min(lo, at - EXT), Math.max(hi, at + EXT)]) : g;
};

export function moveGrid(p: Project, i: number, at: number, carry = true): Project {
  const g = p.grids?.[i];
  const axis = g && gridAxis(g);
  if (!g || !axis) return p;
  if (p.grids!.some((o, k) => k !== i && gridAxis(o) === axis && Math.abs(gridAt(o) - at) < 0.25))
    throw new Error("Another grid line is already there");
  const old = gridAt(g);
  const c = axis === "X" ? 0 : 1;
  const [lo, hi] = extent(g);
  let q: Project = {
    ...p,
    grids: p.grids!.map((o, k) => (k === i ? lineOf(o.name, axis, r3(at), extent(o)) : reach(o, axis, at))),
  };
  if (!carry) return q;
  const on = (v: P2) => Math.abs(v[c] - old) <= ON_LINE && v[1 - c] >= lo - ON_LINE && v[1 - c] <= hi + ON_LINE;
  for (const l of locations(p)) {
    // a framing area has its sides on the line, not its two stored corners only
    const area = shapeOfMember(p, l.id) === "area";
    const go = [l.a, l.b].map((v) => (area ? Math.abs(v[c] - old) <= ON_LINE : on(v)));
    if (!go[0] && !go[1]) continue;
    const [a, b] = [l.a, l.b].map((v, k): P2 => {
      const w: P2 = [...v];
      if (go[k]) w[c] = r3(v[c] + at - old);
      return w;
    });
    const long = l.m.plan?.x2 !== undefined;
    if (long && (area ? Math.abs(a[c] - b[c]) : Math.hypot(a[0] - b[0], a[1] - b[1])) < 0.25)
      throw new Error(`${l.m.mark} would have no length: move the line less`);
    q = setLocation(q, l, a, b, l.z);
  }
  return q;
}

export function addGrid(p: Project, axis: "X" | "Y", at: number, name: string): Project {
  const grids = p.grids ?? [];
  if (!name.trim()) throw new Error("Name the grid line");
  if (grids.some((g) => g.name === name.trim())) throw new Error(`Grid ${name.trim()} exists already`);
  if (grids.some((g) => gridAxis(g) === axis && Math.abs(gridAt(g) - at) < 0.25))
    throw new Error("Another grid line is already there");
  const alike = grids.filter((g) => gridAxis(g) === axis).map(extent);
  const across = grids.filter((g) => gridAxis(g) && gridAxis(g) !== axis).map(gridAt);
  const ext: [number, number] = alike.length
    ? [Math.min(...alike.map((e) => e[0])), Math.max(...alike.map((e) => e[1]))]
    : across.length
      ? [Math.min(...across) - EXT, Math.max(...across) + EXT]
      : [-EXT, EXT];
  return { ...p, grids: [...grids.map((g) => reach(g, axis, at)), lineOf(name.trim(), axis, r3(at), ext)] };
}

export const removeGrid = (p: Project, i: number): Project => {
  const grids = p.grids?.filter((_, k) => k !== i);
  return { ...p, grids: grids?.length ? grids : undefined };
};
export function renameGrid(p: Project, i: number, name: string): Project {
  if (p.grids?.some((g, k) => k !== i && g.name === name)) throw new Error(`Grid ${name} exists already`);
  return { ...p, grids: p.grids?.map((g, k) => (k === i ? { ...g, name } : g)) };
}

// ---------------------------------------------------------------- stories

type Datums = { id: string; z: number }[];

/** the next level down in the same structure */
export const levelBelow = (rows: LevelRow[], at?: LevelRow): LevelRow | undefined =>
  rows.filter((r) => at && r.structureId === at.structureId && r.z < at.z).sort((a, b) => b.z - a.z)[0];
/** the level a location is on: its member's, or for a typical copy on another story the nearest datum */
export const levelOf = (l: Located, rows: ReturnType<typeof levelRows>) => {
  if (l.k === 0 || Math.abs(l.z - l.m.plan!.z) < 0.01) return l.m.levelId;
  const own = rows.filter((r) => r.structureId === l.m.structureId);
  return own.sort((a, b) => Math.abs(a.z - l.z) - Math.abs(b.z - l.z))[0]?.id;
};

/** shift levels by d; every datum of the structure becomes an entered one, so none is inferred anew */
function shiftLevels(p: Project, ids: string[], d: number, datums: Datums, carry: boolean): Project {
  const rows = levelRows(p, datums);
  const structureId = rows.find((r) => r.id === ids[0])?.structureId;
  const q: Project = {
    ...p,
    structures: p.structures.map((s) =>
      s.id !== structureId
        ? s
        : {
            ...s,
            levels: s.levels.map((l) => ({
              ...l,
              elevation: r3(rows.find((r) => r.id === l.id)!.z + (ids.includes(l.id) ? d : 0)),
            })),
          },
    ),
  };
  if (!carry || !d) return q;
  const refs = locations(p).filter((l) => ids.includes(levelOf(l, rows) ?? ""));
  return moveGroup(q, refs, [0, 0, d]);
}

const inStructure = (p: Project, id: string, datums: Datums) => {
  const rows = levelRows(p, datums);
  const at = rows.find((r) => r.id === id);
  if (!at) throw new Error("Choose a level");
  const own = rows.filter((r) => r.structureId === at.structureId);
  return { own, i: own.indexOf(at), at };
};

/** a story's height: every level above it goes up or down */
export function setStoryHeight(p: Project, id: string, h: number, datums: Datums = [], carry = true): Project {
  const { own, i, at } = inStructure(p, id, datums);
  if (!(h >= 1)) throw new Error("Story height: at least 1 ft");
  if (i === own.length - 1) return p;
  const up = own.slice(i + 1).map((r) => r.id);
  return shiftLevels(p, up, h - (own[i + 1].z - at.z), datums, carry);
}

/** one level's elevation: its own members go along, the other levels stay */
export function moveLevel(p: Project, id: string, z: number, datums: Datums = [], carry = true): Project {
  const { own, i, at } = inStructure(p, id, datums);
  if ((i > 0 && z < own[i - 1].z + 1) || (i < own.length - 1 && z > own[i + 1].z - 1))
    throw new Error("A level stays between the levels below and above it (1 ft apart at least)");
  return shiftLevels(p, [id], z - at.z, datums, carry);
}

/** a new story on top of a level's: it starts where the next level is now, and the levels above go up */
export function insertStory(p: Project, belowId: string, name: string, h: number, datums: Datums = []): Project {
  const { own, i, at } = inStructure(p, belowId, datums);
  if (!name.trim()) throw new Error("Name the level");
  if (!(h >= 1)) throw new Error("Story height: at least 1 ft");
  const up = own.slice(i + 1).map((r) => r.id);
  const z = own[i + 1]?.z ?? r3(at.z + h);
  const q = shiftLevels(p, up.length ? up : [belowId], up.length ? h : 0, datums, true);
  return {
    ...q,
    structures: q.structures.map((s) =>
      s.id !== at.structureId
        ? s
        : {
            ...s,
            levels: [
              ...s.levels.map((l) => (up.includes(l.id) ? { ...l, number: l.number + 1 } : l)),
              { id: newId("lv"), name: name.trim(), number: at.number + 1, elevation: z },
            ].sort((a, b) => a.number - b.number),
          },
    ),
  };
}

/** a line of a building section, by the next letter; I, O and Q are skipped as on grids */
export function addSection(p: Project, a: P2, b: P2): { project: Project; name: string } {
  const old = p.sections ?? [];
  const all = [..."ABCDEFGHJKLMNPRSTUVWXYZ"];
  const name = [...all, ...all.map((l) => l + l)].find((l) => !old.some((s) => s.name === l)) ?? `S${old.length + 1}`;
  const line = { name, x1: r3(a[0]), y1: r3(a[1]), x2: r3(b[0]), y2: r3(b[1]) };
  return { project: withSections(p, [...old, line]), name };
}

/** the section lines replaced: each has a name of its own and a length */
export function withSections(p: Project, sections: SectionLine[]): Project {
  for (const s of sections)
    if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 1) throw new Error(`Section ${s.name}: the line is under 1 ft long`);
  const names = sections.map((s) => s.name.trim().toUpperCase());
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(`There is a section ${twice} already`);
  return { ...p, sections: sections.length ? sections.map((s, i) => ({ ...s, name: names[i] })) : undefined };
}

/**
 * finish grade from the depth below grade the strip footings are designed for, ft: only where that leaves the
 * lowest floor above grade (the model may show a footing higher than it is designed)
 */
export function gradeOf(p: Project, floor: number): number | undefined {
  const at = p.members.flatMap((m) =>
    m.kind === "footing" && m.type === "strip" && m.plan ? [m.plan.z + (m.depth - m.h) / 12] : [],
  );
  const z = Math.min(...at);
  return at.length && z < floor - 0.3 ? z : undefined;
}
