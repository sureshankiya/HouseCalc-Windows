/**
 * Example: an L-shaped two-story house on bearing walls, drawn with the tools of the 3D model.
 *
 * Main block 48 ft × 28 ft with a 24 ft × 16 ft garage wing behind it, both two stories, slab on grade:
 *  - stud bearing walls on every exterior line and on the interior lines, stacked over the two stories,
 *    with headers over the doors and windows; a steel beam and two posts over the great room, where the
 *    second-floor bearing wall has no wall below it;
 *  - wood shear walls with hold-downs on six wall lines in each story, stacked, over continuous strip
 *    footings; each first-story shear wall has its length of footing checked for overturning;
 *  - 2x12 floor joists with a stair opening (flush trimmer and header) and a balcony cantilever;
 *  - rafters tied by the ceiling joists over the main block, trusses over the wing.
 *
 * Plan origin: southwest corner; X east, Y north; the grid lines are the wall lines of the lateral system; Z = 0 at the top of the
 * footings and the first-story plates. Sizes are entered here and checked by tests/twoStoryHouse.test.ts.
 */

import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import { defaultLateral, generateWeights } from "@/engine/project/lateral";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { newId, newMemberSpec } from "@/engine/project/templates";
import { minKings } from "@/engine/members/wall";
import { drawOn, type Target } from "./modelDraw";
import { levelRows, type DrawKind } from "./modelEdit";
import { reconnect } from "./modelFollow";
import { storyLevels } from "./modelGroup";

type Kind = MemberSpec["kind"];
type Of<K extends Kind> = Extract<MemberSpec, { kind: K }>;
type Seg = [x1: number, y1: number, x2: number, y2: number];
interface Opening {
  type: "door" | "window";
  /** left edge from the start of the wall and width, ft */
  x: number;
  w: number;
  head: number;
  sill?: number;
}
type LineKey = "1" | "2" | "3" | "A" | "B" | "C";
/** a stretch of a wall line of one story, with its openings and its shear walls */
interface WallRun {
  name: string;
  at: Seg;
  type: "exterior bearing" | "exterior" | "interior bearing" | "interior";
  line?: LineKey;
  openings: Opening[];
  shear: Shear[];
}
interface Shear {
  from: number;
  b: number;
  /** panel edge nailing, in o.c. */
  nail: number;
  holdown: string;
}
/** a wall line of the lateral system */
interface Line {
  dir: "X" | "Y";
  /** position, start and length of the line on plan, ft */
  pos: number;
  from: number;
  length: number;
  /** tributary width of the lateral load, ft */
  trib: number;
  /** its strip footing: width (ft), depth and bottom below grade (in), #5 bars top and bottom */
  footing: { B: number; h: number; depth: number; bars: number };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const IN = 1 / 12;
/** floor to floor, and floor to the roof plate, ft; the floor joists are 2x12 */
const HEIGHTS = [10, 9];
const JOIST = 11.25 * IN;
const PLATE = [r3(HEIGHTS[0] - JOIST), HEIGHTS[1]];
const STORY = ["first story", "second story"];
/** floor area and outside wall length of the L, sf and ft */
const AREA = 48 * 28 + 24 * 16;
const PERIMETER = 184;

const door = (x: number, w: number, head = 6.875): Opening => ({ type: "door", x, w, head });
const window = (x: number, w: number): Opening => ({ type: "window", x, w, head: 6.875, sill: 3 });
const sw = (from: number, b: number, nail: number, holdown: string): Shear => ({ from, b, nail, holdown });
const run = (
  name: string,
  at: Seg,
  type: WallRun["type"],
  line: LineKey | undefined,
  openings: Opening[],
  shear: Shear[],
): WallRun => ({ name, at, type, line, openings, shear });

const RUNS: WallRun[][] = [
  [
    run(
      "Front",
      [0, 0, 48, 0],
      "exterior bearing",
      "1",
      [window(4, 5), door(19, 4), door(26.5, 8)],
      [sw(9.5, 9, 4, "HDU5"), sw(35.5, 10, 4, "HDU5")],
    ),
    run("Garage separation", [0, 28, 24, 28], "interior bearing", "2", [door(20.5, 3)], [sw(3.5, 16, 4, "HDU5")]),
    run("Rear", [24, 28, 48, 28], "exterior bearing", "2", [door(1, 8)], [sw(10, 11, 4, "HDU5")]),
    run("Garage front", [0, 44, 24, 44], "exterior bearing", "3", [door(1, 15, 7)], [sw(16.5, 7, 3, "HDU11")]),
    run("Center", [0, 14, 24, 14], "interior bearing", undefined, [door(8, 4)], []),
    run(
      "West",
      [0, 0, 0, 44],
      "exterior bearing",
      "A",
      [window(4, 4), window(22, 4)],
      [sw(9.5, 11, 6, "HDU2"), sw(30, 12, 6, "HDU2")],
    ),
    run("Stair", [24, 14, 24, 28], "interior bearing", "B", [], [sw(0.25, 13.5, 4, "HDU5")]),
    run("Garage side", [24, 28, 24, 44], "exterior bearing", "B", [door(0.5, 3)], [sw(3.75, 12, 4, "HDU5")]),
    run("East", [48, 0, 48, 28], "exterior", "C", [window(3, 4), window(21, 4)], [sw(8, 12, 4, "HDU5")]),
  ],
  [
    run(
      "Front",
      [0, 0, 48, 0],
      "exterior bearing",
      "1",
      [window(4, 5), window(19, 4), door(27, 6)],
      [sw(9.5, 9, 6, "HDU2"), sw(35.5, 10, 6, "HDU2")],
    ),
    run("Wing", [0, 28, 24, 28], "interior bearing", "2", [door(20.5, 3)], [sw(3.5, 16, 6, "HDU2")]),
    run("Rear", [24, 28, 48, 28], "exterior bearing", "2", [window(3, 5)], [sw(10, 11, 6, "HDU2")]),
    run("Garage front", [0, 44, 24, 44], "exterior", "3", [window(5, 6)], [sw(16.5, 7, 4, "HDU2")]),
    run("Center", [0, 14, 48, 14], "interior bearing", undefined, [door(8, 4), door(30, 4)], []),
    run(
      "West",
      [0, 0, 0, 44],
      "exterior bearing",
      "A",
      [window(4, 4), window(22, 4)],
      [sw(9.5, 11, 6, "HDU2"), sw(30, 12, 6, "HDU2")],
    ),
    run("Stair", [24, 14, 24, 28], "interior", "B", [], [sw(0.25, 13.5, 6, "HDU2")]),
    run("Garage side", [24, 28, 24, 44], "exterior bearing", "B", [window(0.5, 3)], [sw(3.75, 12, 6, "HDU2")]),
    run("East", [48, 0, 48, 28], "exterior", "C", [window(3, 4), window(21, 4)], [sw(8, 12, 6, "HDU2")]),
  ],
];

const strip = (B: number, h: number, bars: number) => ({ B, h, depth: h + 6, bars });
const LINES: Record<LineKey, Line> = {
  "1": { dir: "X", pos: 0, from: 0, length: 48, trib: 17.2, footing: strip(3, 18, 3) },
  "2": { dir: "X", pos: 28, from: 0, length: 48, trib: 22, footing: strip(3, 18, 3) },
  "3": { dir: "X", pos: 44, from: 0, length: 24, trib: 8, footing: strip(1.75, 24, 3) },
  A: { dir: "Y", pos: 0, from: 0, length: 44, trib: 14.7, footing: strip(1.5, 18, 2) },
  B: { dir: "Y", pos: 24, from: 14, length: 30, trib: 24, footing: strip(2.5, 24, 3) },
  C: { dir: "Y", pos: 48, from: 0, length: 28, trib: 12, footing: strip(1.5, 18, 2) },
};
const lineId = (k: LineKey, s: number) => `L${k}-${s + 1}`;

const KEYS = Object.keys(LINES) as LineKey[];
/** a stretch of a wall line, on plan */
const along = (k: LineKey, from: number, length: number): Seg => {
  const { dir, pos } = LINES[k];
  return dir === "X" ? [from, pos, from + length, pos] : [pos, from, pos, from + length];
};
const sizeOf = ({ B, h, depth, bars }: Line["footing"]) => ({
  B,
  h,
  depth,
  longitudinal: { size: "#5", top: bars, bottom: bars },
});

const target = ([a, b, c, d]: Seg): Target => ({ a: [a, b], b: [c, d] });
/** a stretch of a wall, on plan */
const part = ([x1, y1, x2]: Seg, from: number, length: number): Seg =>
  x1 === x2 ? [x1, r3(y1 + from), x1, r3(y1 + from + length)] : [r3(x1 + from), y1, r3(x1 + from + length), y1];
const sawn = (size: string, plies = 1) => ({
  kind: "sawn" as const,
  species: "DF-L" as const,
  grade: "No.2" as const,
  size,
  plies,
});
const lvl = (plies: number, d: number) => ({
  kind: "scl" as const,
  product: "LVL 2.0E" as const,
  plies,
  plyWidth: 1.75,
  d,
});

export function twoStoryHouseProject(): Project {
  let p = newProject("Two-Story House on Bearing Walls and Shear Walls");
  p.info = {
    ...p.info,
    address: "456 Example Avenue, Escondido, CA",
    jobRef: "HC-0002",
    client: "Example Owner",
    jurisdiction: "City of Escondido",
    date: "2026-12-24",
  };
  p.structures = [
    {
      id: "S1",
      name: "Main house",
      levels: storyLevels(HEIGHTS).map((l, i) => ({ ...l, name: ["First floor", "Second floor", "Roof"][i] })),
    },
  ];
  p.grids = [...KEYS.map((k) => ({ name: k, ...LINES[k] })), { name: "1.5", dir: "X" as const, pos: 14 }].map(
    ({ name, dir, pos }) =>
      dir === "X" ? { name, x1: -4, y1: pos, x2: 52, y2: pos } : { name, x1: pos, y1: -4, x2: pos, y2: 48 },
  );
  p.slab = {
    thickness: 4,
    reinforcement: '#3 @ 18" o.c. each way at mid-depth',
    vaporRetarder: "10 mil polyethylene, lapped 12 in. and taped",
    base: "4 in. crushed rock",
    joints: "Sawcut contraction joints at 15 ft max. each way",
  };
  p.lateral = lateralOf(p);
  const levels = levelRows(p);

  /** draw a kind at places on a level (one mark for all of one size), with values over the template's */
  const draw = <K extends Kind>(
    kind: DrawKind,
    level: number,
    at: Target[],
    description: string,
    patch: Partial<Of<K>> = {},
    o: { offset?: number; dir?: "X" | "Y" } = {},
  ): string => {
    const { z, height, id: levelId } = levels[level];
    const r = drawOn(p, kind, at, { levelId, z, height, section: "", marks: "typical", ...o });
    const { id } = r.refs[0];
    p = set(r.project, id, { description, ...patch });
    return id;
  };
  /** a member that is not on the model: connections, diaphragms, checks of a drawn member */
  const add = <K extends Kind>(
    kind: Parameters<typeof newMemberSpec>[1],
    level: number,
    description: string,
    patch: Partial<Of<K>>,
  ): string => {
    const m = {
      ...newMemberSpec(p, kind, "S1", levels[level].id),
      id: newId("m"),
      description,
      ...patch,
    } as MemberSpec;
    p = { ...p, members: [...p.members, m] };
    return m.id;
  };

  // ---------------------------------------------------------------- roof
  const rafter = draw<"rafter">(
    "rafter",
    2,
    [target([0, 0, 48, 28])],
    "Main roof rafters, ridge board, tied by the ceiling joists",
    { size: "2x8", spacing: 16, ridge: "board", plateSeat: 5.5, seatCut: 1.5, tieSpacing: 16, windPressure: -20 },
    { dir: "Y" },
  );
  draw<"ceilingJoist">(
    "ceilingJoist",
    2,
    [target([0.125, 0, 48, 28])],
    "Ceiling joists / rafter ties, lapped over the center wall",
    {
      size: "2x6",
      spacing: 16,
      spans: [14, 14],
      bearing: [5.5, 3.5, 5.5],
      tensionFrom: rafter,
      heel: { nail: "16d-common", count: 8, rafterThickness: 1.5 },
    },
    { dir: "Y", offset: 5.5 * IN },
  );
  const truss = draw<"woodTruss">(
    "woodTruss",
    2,
    [target([0, 28, 24, 44])],
    "Wing roof trusses, bearing on the west and garage-side walls",
    { bearingLen: 5.5 },
    { dir: "X" },
  );

  // ---------------------------------------------------------------- second floor
  const floor = (at: Seg[], what: string, patch: Partial<Of<"joist">> = {}) =>
    draw<"joist">(
      "joist",
      1,
      at.map(target),
      `Second-floor joists ${what}`,
      { size: "2x12", spacing: 16, ...patch },
      { dir: "Y" },
    );
  const two = { spans: [14, 14], bearing: [5.5, 5.5, 5.5] };
  floor([[0, 0, 18, 28]], "over the bedrooms, continuous over the center wall", two);
  floor([[18, 0, 24, 14]], "in front of the stair");
  floor([[18, 24, 24, 28]], "between the stair opening and the garage wall");
  floor([[0, 28, 24, 44]], "over the garage");
  floor([[24, -3, 36, 28]], "over the great room, with the 3 ft balcony cantilever", { ...two, leftCantilever: 3 });
  floor([[36, 0, 48, 28]], "over the great room, continuous over the steel beam", two);
  draw<"beam">("beam", 1, [target([18, 24, 24, 24])], "Stair opening header, flush with the joists", {
    material: sawn("2x12", 2),
  });
  draw<"beam">("beam", 1, [target([18, 14, 18, 28])], "Stair opening trimmer, flush with the joists", {
    material: sawn("2x12", 2),
  });
  draw<"steelBeam">(
    "steelBeam",
    1,
    [target([24, 14, 48, 14])],
    "Great-room beam under the second-floor bearing wall",
    { shape: "W14x38" },
    { offset: -JOIST },
  );

  // ---------------------------------------------------------------- bearing walls and headers, top down
  const walls: string[][] = [[], []];
  for (const s of [1, 0])
    for (const w of RUNS[s]) {
      const ext = w.type.startsWith("exterior");
      walls[s].push(
        draw<"wall">("wall", s, [target(w.at)], `${w.name}, ${w.type} wall, ${STORY[s]}`, {
          size: ext || s === 0 ? "2x6" : "2x4",
          grade: "No.2",
          self: { assemblyId: ext ? "WD1" : "WD2" },
          wind: ext ? { mode: "computed", zone: 4 } : { mode: "none" },
          openings: w.openings.map((o, i) => ({
            label: `${o.type === "door" ? "D" : "W"}${i + 1}`,
            type: o.type,
            x1: o.x,
            x2: r3(o.x + o.w),
            head: o.head,
            sill: o.sill,
            kings: minKings(o.w) ?? 5,
          })),
        }),
      );
      for (const o of w.openings)
        draw<"beam">(
          "header",
          s,
          [target(part(w.at, o.x, o.w))],
          `${w.name} wall, ${o.w} ft ${o.type} header, ${STORY[s]}`,
          {
            material: o.w > 12 ? lvl(3, 14) : o.w > 6 ? lvl(3, 11.875) : sawn("4x10"),
            deflection: { preset: s ? "roof-nonplaster" : "floor" },
          },
          { offset: r3(PLATE[s] - 3 * IN) },
        );
    }

  // ---------------------------------------------------------------- great-room posts, foundation
  draw<"post">("post", 0, [{ a: [24, 14] }, { a: [48, 14] }], "Great-room beam post in the wall", {
    material: { ...sawn("6x6"), grade: "No.1" },
    bearing: { on: "concrete" },
  });
  draw<"footing">(
    "pad",
    0,
    [{ a: [24, 14] }, { a: [48, 14] }],
    "Pad under the great-room post, cast with the strip footings",
    {
      B: 4,
      L: 4,
      h: 18,
      depth: 24,
      rebar: { size: "#5", count: 6 },
      stories: 2,
      frost: false,
    },
  );
  const footing = (at: Seg, what: string, f: Line["footing"]) =>
    draw<"footing">("footing", 0, [target(at)], what, { ...sizeOf(f), stories: 2 });
  for (const k of KEYS)
    footing(along(k, LINES[k].from, LINES[k].length), `Strip footing on line ${k}`, LINES[k].footing);
  footing([0, 14, 24, 14], "Strip footing under the center wall", strip(2, 18, 2));
  p = reconnect(p);
  const gravity = designProject(p);

  // ---------------------------------------------------------------- shear walls: segments of the walls above, stacked
  const hardware = (model: string) => p.hardware.find((h) => h.model.startsWith(model))!.id;
  const upper = new Map<string, string>();
  const ground = new Map<LineKey, string[]>();
  for (const s of [1, 0])
    RUNS[s].forEach((w, i) => {
      for (const g of w.shear) {
        const line = LINES[w.line!];
        const at = part(w.at, g.from, g.b);
        const key = at.join();
        const id = draw<"shearWall">(
          "shearWall",
          s,
          [target(at)],
          `${w.name} shear wall on line ${w.line}, ${STORY[s]}`,
          {
            lineId: lineId(w.line!, s),
            x: r3(at[line.dir === "X" ? 0 : 1] - line.from),
            sides: [{ key: "SI-15/32-8d", spacing: g.nail }],
            stud: { species: "DF-L", grade: "No.2", size: "2x6", spacing: 16 },
            endPost: { size: "2x6", plies: g.holdown === "HDU11" ? 3 : 2, holeDia: 0.75 },
            sillSize: "2x6",
            self: { assemblyId: w.type.startsWith("exterior") ? "WD1" : "WD2" },
            top: onTop(gravity, walls[s][i], g),
            holdownId: hardware(g.holdown),
            upliftFrom: s ? undefined : upper.get(key),
            sill: s
              ? { type: "framing", d: 0.625, spacing: 48, embed: 7, edge: 1.75 }
              : { type: "cast-in", d: 0.625, spacing: 24, embed: 7, edge: 2.75 },
          },
        );
        if (s) {
          upper.set(key, id);
          add<"transfer">("transfer", s, `${w.name} shear wall on line ${w.line}: sole plate to the floor framing`, {
            interface: "sole-plate",
            source: { kind: "wall", id },
            connector: {
              type: "nails",
              nail: "16d-common",
              ts: 1.5,
              tm: 1.5,
              species: "DF-L",
              toenail: false,
              rows: 1,
            },
            spacing: 4,
          });
        } else ground.set(w.line!, [...(ground.get(w.line!) ?? []), id]);
      }
    });

  // the strip footings under them, one rigid length under all shear walls of a line
  for (const k of KEYS) {
    const [first, ...more] = ground.get(k)!;
    const [x1, y1, x2, y2] = along(k, LINES[k].from, LINES[k].length);
    add<"holdownFooting">(
      "holdownFooting",
      0,
      `Strip footing on line ${k} under its shear wall${more.length ? "s" : ""}`,
      {
        sourceId: first,
        alsoIds: more.length ? more : undefined,
        Lf: LINES[k].length,
        ...sizeOf(LINES[k].footing),
        plan: { x1, y1, x2, y2, z: 0 },
      },
    );
  }

  // ---------------------------------------------------------------- diaphragms, roof ties
  for (const [level, kind] of [
    [2, "roofDiaphragm"],
    [1, "floorDiaphragm"],
  ] as const)
    for (const dir of ["X", "Y"] as const)
      add<"diaphragm">(kind, level, `${level === 2 ? "Roof" : "Second-floor"} diaphragm, ${dir}-direction load`, {
        storyId: `ST${level}`,
        dir,
        unblockedCase: dir === "X" ? 1 : 2,
      });
  for (const [sourceId, what] of [
    [rafter, "Rafter"],
    [truss, "Truss"],
  ])
    add<"connector">("connector", 2, `${what} to top plate, uplift`, {
      hardwareId: hardware("H2.5A"),
      quantity: 1,
      sourceId,
      support: 0,
    });
  p.frameReport = true;
  p.buildingReport = true;
  return p;
}

const set = (p: Project, id: string, patch: Partial<MemberSpec>): Project => ({
  ...p,
  members: p.members.map((m) => (m.id === id ? ({ ...m, ...patch } as MemberSpec) : m)),
});

/** gravity load of a bearing wall on a shear wall in it, plf: the average over its length */
function onTop(design: ReturnType<typeof designProject>, wallId: string, g: Shear): Of<"shearWall">["top"] {
  const r = design.outcomes.get(wallId)?.result;
  const top = { D: 0, L: 0, Lr: 0, S: 0 };
  if (r?.kind !== "wall") return top;
  for (const seg of r.segments) {
    const on = Math.min(seg.x2, g.from + g.b) - Math.max(seg.x1, g.from);
    if (on > 0) for (const t of ["D", "L", "Lr", "S"] as const) top[t] += (seg.w[t] * on) / g.b;
  }
  return { D: r3(top.D), L: r3(top.L), Lr: r3(top.Lr), S: r3(top.S) };
}

/** the building for the lateral loads: seismic weights from the floor area of the L, six wall lines a story */
function lateralOf(p: Project): Project["lateral"] {
  const stories = HEIGHTS.map((height, s) => ({
    id: `ST${s + 1}`,
    name: ["First story", "Second story"][s],
    height,
    items: [],
  }));
  const lateral: NonNullable<Project["lateral"]> = {
    ...defaultLateral(p),
    enabled: true,
    Lx: 48,
    Ly: 44,
    ridge: "X",
    pitch: 4,
    roofRise: 4.67,
    stories,
    lines: HEIGHTS.flatMap((_, s) =>
      KEYS.map((k) => {
        const { dir, pos, from, length, trib } = LINES[k];
        return {
          id: lineId(k, s),
          name: `Line ${k}, ${STORY[s]}`,
          storyId: stories[s].id,
          dir,
          trib,
          pos,
          length,
          openings: RUNS[s]
            .filter((w) => w.line === k)
            .flatMap((w) =>
              w.openings.map((o, i) => ({
                id: `${lineId(k, s)}-${w.name}-${i}`,
                label: "",
                type: o.type,
                x: r3(w.at[dir === "X" ? 0 : 1] - from + o.x),
                w: o.w,
                h: r3(o.head - (o.sill ?? 0)),
                sill: o.sill ?? 0,
              })),
            ),
        };
      }),
    ),
  };
  lateral.stories.forEach((st, i) => {
    st.items = generateWeights(p, lateral, i).map((it) => ({
      ...it,
      qty: it.kind === "area" ? AREA : it.assemblyId === "WD1" ? PERIMETER : PERIMETER / 2,
    }));
  });
  return lateral;
}
