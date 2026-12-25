/**
 * The lateral model taken from the 3D model (project.lateral.fromModel): what is drawn gives
 *  - the stories: one for each height the walls stand on; the plan size: the outline of the walls and roofs;
 *  - the roof slope, rise and ridge direction: the largest roof area drawn;
 *  - the seismic weights: the floor, ceiling and roof areas (with eaves) and the walls, half of their height
 *    to the diaphragm above and half to the one below, each with the dead load it is designed for;
 *  - the wall lines: the shear walls of a story that stand in one line, with the length and the openings of
 *    the walls along it;
 *  - for each shear wall its line, its place on it, the shear wall stacked on it and the bearing wall it is in.
 * The engineer's choices (system, ρ, procedures, distribution, center of mass), lump weights, braced bays and
 * the names of stories and lines stay as entered. The same model gives the same result: nothing moves on a
 * second pass.
 *
 * shortcut: one plan rectangle for all stories, as the lateral analysis has (a set-back upper story takes the
 * wind of the whole width), upgrade when the analysis takes a plan per story
 */

import { computedTribs, type Dir } from "@/engine/lateral/analysis";
import { cmuSelfWeight } from "@/engine/design/masonry";
import { defaultLateral } from "@/engine/project/lateral";
import type { LateralSpec, MemberSpec, Project, ShearWallSpec } from "@/engine/project/schema";
import { newId } from "@/engine/project/templates";
import { onLine } from "@/engine/project/skew";
import { AREAS, ROOF, WALLS } from "./kinds";
import { hostOf } from "./loadPath";
import { ownMark } from "./modelDraw";
import { areaBox, areaCorners } from "./model3d";
import { locations, toSeg, type Located, type LocRef } from "./modelEdit";
import { cellArea, eaveLength, roofShapes, type RoofCell } from "./roof";

type Line = LateralSpec["lines"][number];
type WeightItem = LateralSpec["stories"][number]["items"][number];
type Of<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;
/** `dir`: the way it runs, X or Y; none at an angle, then `angle` in degrees from X (−90 to 90) */
type Wall = Located & { bottom: number; len: number; dir?: Dir; angle: number };

/** shear walls closer than this across their direction act as one line, ft */
const SAME_LINE = 2;
/** walls standing within this height of each other stand on one floor (a garage slab stepped down), ft */
const SAME_FLOOR = 2;
/** sine of the largest angle to X or Y at which a wall still counts as running along it */
const SKEW = 0.05;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const ORDINAL = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"];

const heightOf = (m: MemberSpec) =>
  m.kind === "wall" ? m.plateHeight : m.kind === "cfsWall" ? m.height : "h" in m ? Number(m.h) : 0;
/** across a line: its plan position; along it: where a wall starts and ends */
const across = (l: Located, dir: Dir) => (dir === "X" ? (l.a[1] + l.b[1]) / 2 : (l.a[0] + l.b[0]) / 2);
const span = (l: Located, dir: Dir): [number, number] => {
  const c = dir === "X" ? 0 : 1;
  return [Math.min(l.a[c], l.b[c]), Math.max(l.a[c], l.b[c])];
};

/** the drawn walls of the building the lateral analysis is for: the structure most of its shear walls are in */
function drawnWalls(p: Project): { walls: Wall[]; others: Wall[]; structureId?: string } {
  const all = locations(p).flatMap((l): Wall[] => {
    const [dx, dy] = [Math.abs(l.b[0] - l.a[0]), Math.abs(l.b[1] - l.a[1])];
    const len = Math.hypot(dx, dy);
    if (!WALLS.has(l.m.kind) || len < 0.25) return [];
    const dir = dy <= SKEW * len ? "X" : dx <= SKEW * len ? "Y" : undefined;
    const turn = (Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180) / Math.PI;
    return [{ ...l, bottom: l.z, len, dir, angle: r3(turn > 90 ? turn - 180 : turn <= -90 ? turn + 180 : turn) }];
  });
  const shear = all.filter((w) => w.m.kind === "shearWall");
  const by = new Map<string, number>();
  for (const w of shear.length ? shear : all) by.set(w.m.structureId, (by.get(w.m.structureId) ?? 0) + w.len);
  const structureId = [...by].sort((a, b) => b[1] - a[1])[0]?.[0];
  const mine = (w: Wall) => w.m.structureId === structureId;
  return { walls: all.filter(mine), others: shear.filter((w) => !mine(w)), structureId };
}

/** the value most of the wall length has */
function most(walls: Wall[], of: (w: Wall) => number): number {
  const by = new Map<number, number>();
  for (const w of walls) by.set(r3(of(w)), (by.get(r3(of(w))) ?? 0) + w.len);
  return [...by].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

/** the floors the walls stand on, bottom up, without foundation walls (retaining soil, or stem walls) */
function floorsOf(walls: Wall[]): { z: number; walls: Wall[] }[] {
  const out: Wall[][] = [];
  for (const w of [...walls].sort((a, b) => a.z - b.z)) {
    const last = out[out.length - 1];
    if (last && w.z - last[0].z <= SAME_FLOOR) last.push(w);
    else out.push([w]);
  }
  const buried = (w: Wall) => w.m.kind === "masonryWall" && ((w.m.soil?.height ?? 0) > 0 || w.m.h < 4);
  while (out.length > 1 && out[0].every(buried)) out.shift();
  return out.map((g) => ({ z: most(g, (w) => w.z), walls: g }));
}

// ---------------------------------------------------------------- roof and weights

interface Area extends Located {
  /** along and across the span direction, ft */
  ext: number;
  width: number;
  dir: Dir;
  /** the slopes of a hip roof or one joined to another: what is under the other roof is not there twice */
  cells?: RoofCell[];
}
const areasOf = (p: Project, structureId: string | undefined, roofs = roofShapes(p)): Area[] =>
  locations(p)
    .filter((l) => AREAS.has(l.m.kind) && l.m.structureId === structureId)
    .map((l) => {
      const { s, c, u } = areaBox(l.m.plan, l.a, l.b);
      return {
        ...l,
        dir: Math.abs(u[0]) >= Math.abs(u[1]) ? "X" : "Y",
        ext: s[1] - s[0],
        width: c[1] - c[0],
        cells: roofs.get(`${l.id}#${l.k}`)?.cells,
      };
    });

/** slope (in 12) and rise of a drawn roof area */
function slopeOf(a: Area): { pitch: number; rise: number } {
  const half = a.ext / 2;
  const rise = a.m.plan!.rise ?? 0;
  const pitch =
    a.m.kind === "rafter" ? a.m.rise : a.m.kind === "woodTruss" ? a.m.pitch : half > 0 ? (rise / half) * 12 : 0;
  return { pitch: r3(pitch), rise: r3(rise || (half * pitch) / 12) };
}

const marksOf = (list: { m: MemberSpec }[]) => {
  const marks = [...new Set(list.map((x) => x.m.mark))];
  return marks.length > 4 ? `${marks.slice(0, 3).join(", ")} and ${marks.length - 3} more` : marks.join(", ");
};

/** dead load of the areas at one diaphragm, one item for each dead load */
function areaItems(p: Project, areas: Area[], pitch: number, top: boolean): WeightItem[] {
  const groups = new Map<string, { name: string; list: Area[]; item: WeightItem }>();
  const assembly = (id?: string) => p.assemblies.find((a) => a.id === id);
  const first = (kind: "roof" | "ceiling") => p.assemblies.find((a) => a.kind === kind)?.id;
  let living = 0;
  for (const a of areas) {
    const plan = a.cells ? cellArea(a.cells) : a.ext * a.width;
    const eave = "overhang" in a.m ? a.m.overhang : 0;
    // a hip has eaves on its ends too, a single slope at its low side only
    const form = a.m.plan!.roof;
    const roof = a.cells
      ? plan + eave * eaveLength(a.cells) + (form === "hip" ? 4 * eave ** 2 : 0)
      : (a.ext + (form === "shed" ? 1 : 2) * eave) * a.width;
    const add = (kind: "Roof" | "Ceiling" | "Floor", ref: { assemblyId?: string; psf?: number; basis?: string }) => {
      const as = assembly(ref.assemblyId);
      if (!as && !(ref.psf && ref.psf > 0)) return;
      const name = as?.kind === "deck" ? "Deck" : kind;
      if (name === "Floor") living += plan;
      const slope = kind === "Roof" ? slopeOf(a).pitch : 0;
      const onSlope = (as ? as.basis : ref.basis) === "sloped" && slope > 0;
      const same = onSlope && Math.abs(slope - pitch) < 0.01;
      const key = [name, as?.id ?? ref.psf, same].join("|");
      const g = groups.get(key) ?? {
        name,
        list: [],
        item: {
          label: "",
          kind: "area" as const,
          qty: 0,
          ...(as ? { assemblyId: as.id } : { psf: ref.psf }),
          ...(same ? { sloped: true } : {}),
        },
      };
      // the analysis divides by the cosine of the one roof slope it has: another slope is entered as surface
      g.item.qty += (kind === "Roof" ? roof : plan) * (onSlope && !same ? Math.hypot(1, slope / 12) : 1);
      g.list.push(a);
      groups.set(key, g);
    };
    const { m } = a;
    if (m.kind === "rafter") add("Roof", { basis: "sloped", ...m.dead });
    else if (m.kind === "woodTruss" || m.kind === "steelTruss") {
      add("Roof", { basis: "sloped", ...m.roofDead });
      add("Ceiling", m.ceilingDead);
    } else if (m.kind === "truss") {
      add("Roof", { assemblyId: first("roof") });
      add("Ceiling", { assemblyId: first("ceiling") });
    } else if (m.kind === "ceilingJoist") add("Ceiling", m.dead);
    else if (m.kind === "concreteSlab") {
      add(top ? "Roof" : "Floor", { psf: r3((150 * m.h) / 12) });
      add(top ? "Roof" : "Floor", m.dead);
    } else if (m.kind === "purlin") add("Roof", { psf: m.deadPsf });
    else if (m.kind === "joist" || m.kind === "ijoist")
      add(top || assembly(m.dead.assemblyId)?.kind === "roof" ? "Roof" : "Floor", m.dead);
  }
  const items = [...groups.values()].map(({ name, list, item }) => ({
    ...item,
    qty: r3(item.qty),
    label: `${name}${item.assemblyId ? ` (${item.assemblyId})` : ""}: ${marksOf(list)}${name === "Roof" ? ", with eaves" : ""}`,
  }));
  if (living > 0) items.push({ label: "Partition allowance (ASCE 7 §12.7.2)", kind: "area", qty: r3(living), psf: 10 });
  return items;
}

/** dead load of the walls standing on one floor, half of their height */
function wallItems(p: Project, floor: { walls: Wall[] }, height: number, where: string): WeightItem[] {
  const stands = floor.walls.filter((w) => !hostOf(w, floor.walls));
  const inner = (id?: string) =>
    id === "WD2" || /interior|partition/i.test(p.assemblies.find((a) => a.id === id)?.name ?? "");
  const groups = new Map<string, WeightItem & { inside: boolean }>();
  const add = (ref: { assemblyId?: string; psf?: number }, half: number, qty: number, inside: boolean, note = "") => {
    const key = [ref.assemblyId ?? ref.psf, half].join("|");
    const g = groups.get(key) ?? {
      label: "",
      kind: "wall" as const,
      qty: 0,
      height: half,
      ...(ref.assemblyId ? { assemblyId: ref.assemblyId } : { psf: ref.psf }),
      inside,
    };
    g.qty += qty;
    g.label += note;
    groups.set(key, g);
  };
  const drawn = [0, 0];
  for (const w of stands) {
    // the rim at the floor above belongs to the story height
    const h = heightOf(w.m);
    const half = r3((Math.abs(h - height) <= SAME_FLOOR ? height : h) / 2);
    const ref =
      w.m.kind === "masonryWall"
        ? { psf: r3(masonryWeight(w.m)) }
        : w.m.kind === "cfsWall"
          ? { assemblyId: p.assemblies.find((a) => a.kind === "wall")?.id }
          : { assemblyId: (w.m as Of<"wall">).self.assemblyId, psf: (w.m as Of<"wall">).self.psf };
    if (!ref.assemblyId && !ref.psf) continue;
    const inside = inner(ref.assemblyId);
    drawn[+inside] += w.len;
    add(ref, half, w.len, inside);
  }
  // walls that carry nothing are often not drawn: at least the outline outside and, inside, half of it
  const [x, y] = [0, 1].map((c) => {
    const v = stands.flatMap((w) => [w.a[c], w.b[c]]);
    return Math.max(...v) - Math.min(...v);
  });
  const outline = 2 * (x + y);
  const has = (id: string) => p.assemblies.some((a) => a.id === id);
  if (has("WD1") && outline - drawn[0] > 1)
    add({ assemblyId: "WD1" }, r3(height / 2), outline - drawn[0], false, ", with the outline not drawn");
  if (has("WD2") && outline / 2 - drawn[1] > 1)
    add({ assemblyId: "WD2" }, r3(height / 2), outline / 2 - drawn[1], true, ", length at least half the outline");
  return [...groups.values()].map(({ inside, ...g }) => ({
    ...g,
    qty: r3(g.qty),
    label: `${where} ${inside ? "interior" : "exterior"} walls${g.assemblyId ? ` (${g.assemblyId})` : ""}, half height${g.label}`,
  }));
}

function masonryWeight(m: Of<"masonryWall">): number {
  if (m.material === "cmu" && m.cmu) return cmuSelfWeight({ ...m.cmu.block, t: m.t }, m.horizontal.spacing).w;
  return ((m.concrete?.gamma ?? 150) * m.t) / 12;
}

// ---------------------------------------------------------------- the whole model

/** a shear wall has the force of its own line and place: each drawn place is a mark of its own */
export function ownShearWalls(p: Project): Project {
  let q = p;
  for (const m of p.members)
    if (m.kind === "shearWall")
      for (let k = m.plan?.also?.length ?? 0; k > 0; k--) q = ownMark(q, { id: m.id, k }).project;
  return q;
}

/** wall lines that members which are not drawn refer to */
const linesByHand = (p: Project) =>
  new Set(p.members.flatMap((m) => ((m.kind === "shearWall" && !m.plan) || m.kind === "shearPanel" ? [m.lineId] : [])));

/**
 * Take the lateral model from the drawn members from now on. The area and wall weights entered before are
 * replaced, and so are the wall lines, but for braced bays and the lines of walls that are not drawn. A line
 * with a start is one the drawn walls give.
 */
export function takeLateral(p: Project): Project {
  const lat = p.lateral ?? defaultLateral(p);
  const byHand = linesByHand(p);
  const drawn = new Set(p.members.flatMap((m) => (m.kind === "shearWall" && m.plan ? [m.lineId] : [])));
  return {
    ...p,
    lateral: {
      ...lat,
      enabled: true,
      fromModel: true,
      stories: lat.stories.map((s) => ({ ...s, items: s.items.filter((it) => it.kind === "lump") })),
      lines: lat.lines
        .filter((l) => l.bays || byHand.has(l.id) || drawn.has(l.id))
        .map((l) => ({ ...l, start: !l.bays && drawn.has(l.id) ? (l.start ?? 0) : undefined })),
    },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** the lateral model of the project brought into step with its drawn members, when it is taken from them */
export function lateralFromModel(given: Project): { project: Project; notes: string[] } {
  const lat = given.lateral;
  if (!lat?.enabled || !lat.fromModel) return { project: given, notes: [] };
  const p = ownShearWalls(given);
  const { walls, structureId } = drawnWalls(p);
  if (!walls.length) return { project: p, notes: [] };
  const floors = floorsOf(walls);
  const areas = areasOf(p, structureId);

  // plan size: the outline of the walls and the roofs over them
  const roofs = areas.filter((a) => ROOF.has(a.m.kind));
  const outline = (ws: Wall[], over: Area[]) =>
    ([0, 1] as const).map((c) => {
      const v = [
        ...ws.flatMap((l) => [l.a[c], l.b[c]]),
        ...over.flatMap((l) => areaCorners(areaBox(l.m.plan, l.a, l.b)).map((q) => q[c])),
      ];
      const [lo, hi] = [Math.min(...v), Math.max(...v)];
      return { lo: r3(lo), L: r3(hi - lo) };
    });
  // one wall drawn so far has no width: the plan entered before stays until there is one
  const [x, y] = outline(walls, roofs).map((q, c) => (q.L >= 1 ? q : { lo: q.lo, L: c ? lat.Ly : lat.Lx }));

  const main = [...roofs].sort((a, b) => b.ext * b.width - a.ext * a.width)[0];
  const roof = main
    ? { ridge: main.dir === "X" ? ("Y" as const) : ("X" as const), ...slopeOf(main) }
    : { ridge: lat.ridge, pitch: lat.pitch, rise: lat.roofRise };

  // stories: from floor to floor, the top one to its plates
  const heights = floors.map((f, i) =>
    r3(i + 1 < floors.length ? floors[i + 1].z - f.z : most(f.walls, (w) => heightOf(w.m))),
  );
  const tops = floors.map((f, i) => f.z + heights[i]);
  const stories: LateralSpec["stories"] = floors.map((_, i) => ({
    ...(lat.stories[i] ?? { id: newId("st"), name: `${ORDINAL[i] ?? `No. ${i + 1}`} story` }),
    height: heights[i],
    items: [],
  }));
  // a framing area belongs to the diaphragm nearest to it; at the lowest walls' feet it sits on the ground
  const at = areas.map(
    (a) => [floors[0].z, ...tops].reduce((b, z, i, v) => (Math.abs(a.z - z) < Math.abs(a.z - v[b]) ? i : b), 0) - 1,
  );
  stories.forEach((s, i) => {
    const last = i === stories.length - 1;
    // its diaphragm: over its walls, under the walls of the next story, with the roofs at its level
    const [u, v] = outline(
      [...floors[i].walls, ...(floors[i + 1]?.walls ?? [])],
      areas.filter((a, k) => at[k] === i && ROOF.has(a.m.kind)),
    );
    const smaller = u.L >= 1 && v.L >= 1 && (x.L - u.L > 1 || y.L - v.L > 1);
    s.plan = smaller ? { x: r3(u.lo - x.lo), y: r3(v.lo - y.lo), Lx: u.L, Ly: v.L } : undefined;
    const items = [
      ...areaItems(
        p,
        areas.filter((_, k) => at[k] === i),
        roof.pitch,
        last,
      ),
      ...wallItems(p, floors[i], heights[i], s.name),
      ...(last ? [] : wallItems(p, floors[i + 1], heights[i + 1], stories[i + 1].name)),
    ];
    s.items = [
      ...items.map((it) => ({ ...it, fromModel: true })),
      ...(lat.stories[i]?.items ?? []).filter((it) => !it.fromModel),
    ];
  });

  // wall lines: the shear walls of a story and direction that stand in one line. A wall at an angle works along the
  // line in X and the line in Y that pass within SAME_LINE of its middle, by its projected length. Where there is
  // none, it makes a line of its own in the direction it runs along more
  interface Group {
    story: number;
    dir: Dir;
    pos: number;
    walls: Wall[];
    line?: Line;
  }
  const corner = (dir: Dir) => (dir === "X" ? y.lo : x.lo);
  const groups: Group[] = floors.flatMap((f, story) =>
    (["X", "Y"] as const).flatMap((dir) => {
      const out: Group[] = [];
      const on = f.walls.filter((w) => w.m.kind === "shearWall" && w.dir === dir);
      for (const w of on.sort((a, b) => across(a, dir) - across(b, dir))) {
        const last = out[out.length - 1];
        if (last && across(w, dir) - across(last.walls[0], dir) <= SAME_LINE) last.walls.push(w);
        else out.push({ story, dir, pos: 0, walls: [w] });
      }
      const skewed = f.walls.filter((w) => w.m.kind === "shearWall" && !w.dir);
      for (const w of skewed) {
        const off = (g: Group) => Math.min(...g.walls.map((o) => Math.abs(across(o, dir) - across(w, dir))));
        const near = [...out].sort((a, b) => off(a) - off(b))[0];
        const along = Math.abs(Math[dir === "X" ? "cos" : "sin"]((w.angle * Math.PI) / 180));
        if (near && off(near) <= SAME_LINE) near.walls.push(w);
        else if (along > 0.7) out.push({ story, dir, pos: 0, walls: [w] });
      }
      for (const g of out) {
        const own = g.walls.filter((w) => w.dir);
        const mean =
          sum((own.length ? own : g.walls).map((w) => across(w, dir) * w.len)) /
          sum((own.length ? own : g.walls).map((w) => w.len));
        g.pos = r3(Math.max(0, mean - corner(dir)));
      }
      return out;
    }),
  );
  // each group keeps the line its walls were on (its name, and what refers to it), else takes one near by
  const free = new Set(lat.lines);
  const storyId = (g: Group) => stories[g.story].id;
  const here = (g: Group, l: Line) => l.storyId === storyId(g) && l.dir === g.dir;
  const far = (g: Group, l: Line) => (here(g, l) ? Math.abs((l.pos ?? 1e6) - g.pos) : 1e9);
  const pairs = groups
    .flatMap((g) =>
      lat.lines.map((l) => {
        const n = g.walls.filter((w) => onLine(w.m, l.id)).length;
        return { g, l, n, d: far(g, l) };
      }),
    )
    .filter((q) => q.n > 0 || q.d <= SAME_LINE)
    .sort((a, b) => b.n - a.n || a.d - b.d);
  for (const { g, l } of pairs) {
    if (g.line || !free.has(l)) continue;
    g.line = l;
    free.delete(l);
  }
  const byHand = linesByHand(p);
  const kept = [...free].filter(
    (l) => (l.start === undefined || byHand.has(l.id)) && stories.some((s) => s.id === l.storyId),
  );

  // names: the grid line it stands on, the line above or below it, else the next free number
  const gridAt = (dir: Dir, pos: number) =>
    (p.grids ?? [])
      .filter((g) => (dir === "X" ? Math.abs(g.y1 - g.y2) < 0.01 : Math.abs(g.x1 - g.x2) < 0.01))
      .map((g) => ({ name: g.name, d: Math.abs((dir === "X" ? g.y1 : g.x1) - corner(dir) - pos) }))
      .filter((g) => g.d <= SAME_LINE)
      .sort((a, b) => a.d - b.d)[0]?.name;
  const gridNames = new Set((p.grids ?? []).map((g) => g.name));
  const short = (name: string) => name.match(/^Line (.+?)(?:, [^,]*)?$/)?.[1];
  const inStory = (s: number) => (stories.length > 1 ? `, ${stories[s].name.toLowerCase()}` : "");
  const labels = new Map<Group, string>();
  for (const g of groups) {
    const was = g.line && g.line.storyId === storyId(g) ? g.line.name : undefined;
    const grid = gridAt(g.dir, g.pos);
    // a name taken from the grid follows it; any other name stays
    if (was && !(grid && gridNames.has(short(was) ?? "") && short(was) !== grid)) labels.set(g, was);
    else if (grid) labels.set(g, `Line ${grid}${inStory(g.story)}`);
  }
  for (const g of groups) {
    if (labels.has(g)) continue;
    const stacked = groups.find((o) => o.dir === g.dir && Math.abs(o.pos - g.pos) <= SAME_LINE && labels.has(o));
    const label = stacked && short(labels.get(stacked)!);
    const used = new Set([...[...labels.values()], ...kept.map((l) => l.name)].map(short));
    let n = 1;
    while (used.has(String(n))) n++;
    labels.set(g, `Line ${label ?? n}${inStory(g.story)}`);
  }

  const notes: string[] = [];
  const derived = groups.map((g): Line => {
    const along = floors[g.story].walls.filter(
      (w) => w.dir === g.dir && Math.abs(across(w, g.dir) - corner(g.dir) - g.pos) <= 1,
    );
    const from = g.dir === "X" ? x.lo : y.lo;
    const ends = [...g.walls, ...along].flatMap((w) => span(w, g.dir));
    const start = r3(Math.max(0, Math.min(...ends) - from));
    const id = g.line?.id ?? newId("ln");
    const openings = along.flatMap((w) => {
      if (w.m.kind !== "wall") return [];
      const c = g.dir === "X" ? 0 : 1;
      const u = Math.sign(w.b[c] - w.a[c]);
      return w.m.openings.map((o, i) => ({
        id: `${id}-${w.id}-${i}`,
        label: "",
        type: o.type ?? (o.sill ? "window" : "door"),
        x: r3(Math.max(0, Math.min(w.a[c] + u * o.x1, w.a[c] + u * o.x2) - from - start)),
        w: r3(o.x2 - o.x1),
        h: r3((o.head ?? 6.833) - (o.sill ?? 0)),
        sill: o.sill ?? 0,
      }));
    });
    const line: Line = {
      ...g.line,
      id,
      name: labels.get(g)!,
      storyId: storyId(g),
      dir: g.dir,
      trib: 1,
      pos: g.pos,
      length: r3(Math.max(...ends) - from - start),
      start,
      openings,
    };
    if (g.line?.pos !== g.pos || g.line.name !== line.name)
      notes.push(`${line.name} at ${g.dir === "X" ? "y" : "x"} = ${r3(g.pos + corner(g.dir))} ft`);
    return line;
  });
  const order = (l: Line) => stories.findIndex((s) => s.id === l.storyId) * 2 + +(l.dir === "Y");
  const lines = [...derived, ...kept].sort((a, b) => order(a) - order(b) || (a.pos ?? 0) - (b.pos ?? 0));
  for (const s of stories)
    for (const dir of ["X", "Y"] as const) {
      const ls = lines.filter((l) => l.storyId === s.id && l.dir === dir);
      const q = s.plan ?? { x: 0, y: 0, Lx: x.L, Ly: y.L };
      (dir === "X" ? computedTribs(ls, q.Ly, q.y) : computedTribs(ls, q.Lx, q.x)).forEach((t, i) => {
        ls[i].trib = Math.max(0.001, r3(t.trib));
      });
    }

  const lateral: LateralSpec = {
    ...lat,
    origin: { x: x.lo, y: y.lo },
    Lx: x.L,
    Ly: y.L,
    ridge: roof.ridge,
    pitch: roof.pitch,
    roofRise: roof.rise,
    stories,
    lines,
  };

  // each shear wall: its line and place, the shear wall standing on it, the bearing wall it is a part of
  const patch = new Map<string, Partial<ShearWallSpec>>();
  // in another building: on no line
  for (const m of p.members)
    if (m.kind === "shearWall" && m.plan)
      patch.set(m.id, { lineId: "", x: undefined, upliftFrom: undefined, skew: undefined });
  groups.forEach((g, i) => {
    const from = g.dir === "X" ? x.lo : y.lo;
    for (const w of g.walls) {
      const m = w.m as ShearWallSpec;
      const [s0] = span(w, g.dir);
      // the longest shear wall of the story above that stands on it
      const over = (floors[g.story + 1]?.walls ?? [])
        .filter((o) => o.m.kind === "shearWall" && [o.a, o.b].every((v) => toSeg(v, w.a, w.b) <= 0.5))
        .sort((a, b) => b.len - a.len)[0];
      const host = hostOf(w, floors[g.story].walls);
      const joins = !lat.lines.some((l) => l.id === m.lineId && l.storyId === storyId(g));
      const on = { lineId: derived[i].id, x: r3(Math.max(0, s0 - from)) };
      const skew = w.dir
        ? undefined
        : { angle: w.angle, at: { x: r3((w.a[0] + w.b[0]) / 2 - x.lo), y: r3((w.a[1] + w.b[1]) / 2 - y.lo) } };
      const first = patch.get(m.id)!;
      if (first.lineId) {
        // its second line; the one it runs along more comes first
        const main = (g.dir === "X") === Math.abs(w.angle) <= 45;
        const [one, two] = main
          ? [on, { lineId: first.lineId, x: first.x }]
          : [{ lineId: first.lineId, x: first.x }, on];
        patch.set(m.id, { ...first, ...one, skew: { ...skew!, ...two } });
        continue;
      }
      patch.set(m.id, {
        ...on,
        skew,
        upliftFrom: over?.id,
        topFrom: host && { id: host.wall.id, x: host.x },
        // drawn with the anchor bolts of a wall on concrete: on a wood floor it has a nailed sole plate
        ...(joins && g.story > 0 && m.sill.type === "cast-in" ? { sill: { ...m.sill, type: "framing" as const } } : {}),
      });
    }
  });
  let changed = false;
  const members = p.members.map((m) => {
    const add = patch.get(m.id);
    if (!add || Object.entries(add).every(([k, v]) => same(m[k as keyof MemberSpec], v))) return m;
    changed = true;
    return { ...m, ...add } as MemberSpec;
  });
  if (!changed && same(lat, lateral)) return { project: p, notes: [] };
  return { project: { ...p, members: changed ? members : p.members, lateral }, notes };
}

/** what the drawn model still lacks for lateral loads */
export function lateralGaps(p: Project): { refs: LocRef[]; text: string; overBeam?: boolean }[] {
  if (!p.lateral?.enabled || !p.lateral.fromModel) return [];
  const { walls, others } = drawnWalls(p);
  const out: ReturnType<typeof lateralGaps> = [];
  const say = (w: Wall, text: string, overBeam?: boolean) =>
    out.push({ refs: [{ id: w.id, k: w.k }], text: `${w.m.mark} ${text}`, overBeam });
  for (const w of others)
    say(
      w,
      "belongs to another building than the one the lateral analysis is for: calculate that building as a project of its own",
    );
  if (!walls.length) return out;
  const floors = floorsOf(walls);
  floors.forEach((f, i) => {
    const story = p.lateral!.stories[i];
    if (!story) return;
    for (const dir of ["X", "Y"] as const)
      if (!p.lateral!.lines.some((l) => l.storyId === story.id && l.dir === dir))
        out.push({
          refs: [],
          text: `${story.name}: no shear wall runs in the ${dir} direction, so nothing takes the wind and seismic load in ${dir}. Draw one`,
        });
    const carried = new Set(
      (floors[i - 1]?.walls ?? []).map((w) => (w.m.kind === "shearWall" ? w.m.upliftFrom : undefined)),
    );
    for (const w of f.walls) {
      if (w.m.kind !== "shearWall") continue;
      if (i > 0 && !carried.has(w.id))
        say(
          w,
          "has no shear wall under its whole length: draw one below it, or a beam on posts under it, which the 3D frame checks for its overturning with overstrength",
          true,
        );
    }
  });
  return out;
}
