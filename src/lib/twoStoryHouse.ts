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

import { newProject } from "@/engine/project/example";
import type { Project } from "@/engine/project/schema";
import { lateralFromModel, takeLateral } from "./lateralModel";
import { reconnect } from "./modelFollow";
import { storyLevels } from "./modelGroup";
import {
  bars5,
  door,
  IN,
  lvl,
  r3,
  run,
  sawn,
  Sketch,
  sw,
  target,
  window,
  type Of,
  type Seg,
  type WallRun,
} from "./sampleTools";

type LineKey = "1" | "2" | "3" | "A" | "B" | "C";
/** a wall line of the lateral system */
interface Line {
  dir: "X" | "Y";
  /** position, start and length of the line on plan, ft */
  pos: number;
  from: number;
  length: number;
  /** its strip footing: width (ft), depth and bottom below grade (in), #5 bars top and bottom */
  footing: { B: number; h: number; depth: number; bars: number };
}

/** floor to floor, and floor to the roof plate, ft; the floor joists are 2x12 */
const HEIGHTS = [10, 9];
const JOIST = 11.25 * IN;
const PLATE = [r3(HEIGHTS[0] - JOIST), HEIGHTS[1]];
const STORY = ["first story", "second story"];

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
    run("East", [48, 0, 48, 28], "exterior", "C", [window(3, 4), window(21, 4)], [sw(8, 12, 3, "HDU8")]),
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
  "1": { dir: "X", pos: 0, from: 0, length: 48, footing: strip(3.25, 18, 3) },
  "2": { dir: "X", pos: 28, from: 0, length: 48, footing: strip(3.25, 18, 3) },
  "3": { dir: "X", pos: 44, from: 0, length: 24, footing: strip(1.75, 24, 3) },
  A: { dir: "Y", pos: 0, from: 0, length: 44, footing: strip(1.5, 18, 2) },
  B: { dir: "Y", pos: 24, from: 14, length: 30, footing: strip(2.5, 24, 3) },
  C: { dir: "Y", pos: 48, from: 0, length: 28, footing: strip(1.75, 18, 3) },
};
const KEYS = Object.keys(LINES) as LineKey[];
/** a stretch of a wall line, on plan */
const along = (k: LineKey, from: number, length: number): Seg => {
  const { dir, pos } = LINES[k];
  return dir === "X" ? [from, pos, from + length, pos] : [pos, from, pos, from + length];
};
const sizeOf = ({ B, h, depth, bars }: Line["footing"]) => ({ B, h, depth, longitudinal: bars5(bars) });

export function twoStoryHouseProject(): Project {
  const p = newProject("Two-Story House on Bearing Walls and Shear Walls");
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
  // through the main block and the wing, looking west; along the main block, looking north
  p.sections = [
    { name: "A", x1: 12.4, y1: -4, x2: 12.4, y2: 48 },
    { name: "B", x1: -4, y1: 20.3, x2: 52, y2: 20.3 },
  ];
  const house = new Sketch(p);

  // ---------------------------------------------------------------- roof
  const rafter = house.draw<"rafter">(
    "rafter",
    2,
    [target([0, 0, 48, 28])],
    "Main roof rafters, ridge board, tied by the ceiling joists",
    { size: "2x8", spacing: 16, ridge: "board", plateSeat: 5.5, seatCut: 1.5, tieSpacing: 16 },
    { dir: "Y" },
  );
  house.draw<"ceilingJoist">(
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
  const truss = house.draw<"woodTruss">(
    "woodTruss",
    2,
    [target([0, 28, 24, 44])],
    "Wing roof trusses, bearing on the west and garage-side walls",
    { bearingLen: 5.5 },
    { dir: "X" },
  );

  // ---------------------------------------------------------------- second floor
  const floor = (at: Seg[], what: string, patch: Partial<Of<"joist">> = {}) =>
    house.draw<"joist">(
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
  house.draw<"beam">("beam", 1, [target([18, 24, 24, 24])], "Stair opening header, flush with the joists", {
    material: sawn("2x12", 2),
  });
  house.draw<"beam">("beam", 1, [target([18, 14, 18, 28])], "Stair opening trimmer, flush with the joists", {
    material: sawn("2x12", 2),
  });
  house.draw<"steelBeam">(
    "steelBeam",
    1,
    [target([24, 14, 48, 14])],
    "Great-room beam under the second-floor bearing wall",
    { shape: "W14x38" },
    { offset: -JOIST },
  );

  // ---------------------------------------------------------------- bearing walls and headers, top down
  for (const s of [1, 0])
    for (const w of RUNS[s])
      house.wall(w, s, STORY[s], {
        plate: PLATE[s],
        size: w.type.startsWith("exterior") || s === 0 ? "2x6" : "2x4",
        header: (b) => (b > 12 ? lvl(3, 14) : b > 6 ? lvl(3, 11.875) : sawn("4x10")),
        roof: s > 0,
      });

  // ---------------------------------------------------------------- great-room posts, foundation
  house.draw<"post">("post", 0, [{ a: [24, 14] }, { a: [48, 14] }], "Great-room beam post in the wall", {
    material: { ...sawn("6x6"), grade: "No.1" },
    bearing: { on: "concrete" },
  });
  house.draw<"footing">(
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
    house.draw<"footing">("footing", 0, [target(at)], what, { ...sizeOf(f), stories: 2 });
  for (const k of KEYS)
    footing(along(k, LINES[k].from, LINES[k].length), `Strip footing on line ${k}`, LINES[k].footing);
  footing([0, 14, 24, 14], "Strip footing under the center wall", strip(2, 18, 2));
  house.p = reconnect(house.p);

  // ---------------------------------------------------------------- shear walls: segments of the walls above, stacked.
  // their wall lines, weights and gravity loads are taken from the model
  const ground = new Map<string, string[]>();
  for (const s of [1, 0])
    for (const w of RUNS[s]) {
      const ids = house.shear(w, s, STORY[s], s === 0);
      if (!s) ground.set(w.line!, [...(ground.get(w.line!) ?? []), ...ids]);
    }
  house.p = lateralFromModel(takeLateral(house.p)).project;

  // the strip footings under them, one rigid length under all shear walls of a line
  for (const k of KEYS) {
    const [first, ...more] = ground.get(k)!;
    const [x1, y1, x2, y2] = along(k, LINES[k].from, LINES[k].length);
    house.add<"holdownFooting">(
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
      house.add<"diaphragm">(kind, level, `${level === 2 ? "Roof" : "Second-floor"} diaphragm, ${dir}-direction load`, {
        storyId: house.p.lateral!.stories[level - 1].id,
        dir,
        unblockedCase: dir === "X" ? 1 : 2,
      });
  const tie = (model: string) => ({ type: "hardware" as const, hardwareId: house.hardware(model) });
  for (const [sourceId, what, spacing, supports] of [
    [rafter, "Rafter", 16, [0]],
    [truss, "Truss", 24, [0, 1]],
  ] as const) {
    for (const support of supports)
      house.add<"connector">("connector", 2, `${what} to top plate, uplift`, {
        hardwareId: house.hardware("H2.5A"),
        quantity: 1,
        sourceId,
        support,
      });
    house.add<"uplift">("uplift", 2, `Wind uplift path of the ${what.toLowerCase()}s down to the footing`, {
      sourceId,
      support: 0,
      levels: [
        { label: `${what} to the top plate`, deadAbove: 0, connector: tie("H2.5A"), spacing },
        { label: "Second-story studs to the first story", deadAbove: 100, connector: tie("CS16"), spacing: 48 },
        { label: "First-story studs to the sill plate", deadAbove: 250, connector: tie("CS16"), spacing: 48 },
      ],
    });
  }
  return { ...house.p, frameReport: true, footingSprings: true, buildingReport: true };
}
