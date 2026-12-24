/**
 * Example: a two-story hillside house that uses every member and connection type, drawn with the tools of the
 * 3D model.
 *
 *  - Main house 48 ft × 28 ft: basement of concrete walls on the west half, crawl space with stem walls and a
 *    girder on posts on the east half, two wood-framed stories and a hip roof on ridge and hip beams;
 *  - family-room wing 24 ft × 16 ft behind it, one story over the crawl space, roof trusses;
 *  - deck on the south side: ledger, beam, posts, pads, guard posts;
 *  - garage of CMU walls with a reinforced concrete terrace over it: one-way slab, beams, columns, lintel;
 *  - detached steel workshop: trusses, purlins, columns, X-braces, cold-formed steel stud front;
 *  - a cantilever retaining wall between the garden and the upper yard.
 *
 * Plan origin: southwest corner; X east, Y north; Z = 0 at the top of the basement slab. Site values (loads, soil,
 * address) are made up. Sizes are entered here and checked by tests/hillsideHouse.test.ts.
 */

import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import { fmt } from "@/engine/core/fmt";
import { zeroLoads } from "@/engine/core/loads";
import type { Project } from "@/engine/project/schema";
import { connectionSchedule, createConnectors } from "./connections";
import { lateralFromModel, takeLateral } from "./lateralModel";
import { reconnect } from "./modelFollow";
import { storyLevels } from "./modelGroup";
import { addRoofBeams } from "./modelRoof";
import {
  bars5,
  door,
  IN,
  lvl,
  patched,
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

/** levels of the house: basement slab, main floor, upper floor, roof plate, ft */
const HEIGHTS = [10, 10, 9];
const [BASE, MAIN, UPPER, ROOF] = [0, 1, 2, 3];
/** crawl space ground, garden and garage slab, ft */
const CRAWL = 6.5;
const GARDEN = 3;
/** joist depths, ft: 2x12, 2x10, 11-7/8 in. I-joist; concrete slab; sill plate */
const J12 = 11.25 * IN;
const J10 = 9.25 * IN;
const TJI = 11.875 * IN;
const SLAB = 6 * IN;

/** walls of the main story and of the upper story */
const RUNS: WallRun[][] = [
  [
    run(
      "South",
      [0, 0, 48, 0],
      "exterior bearing",
      "1",
      [window(3, 5), door(20, 3), window(26.5, 6)],
      [sw(9.5, 9, 4, "HDU5"), sw(34.5, 11, 4, "HDU5")],
    ),
    run("North", [0, 28, 24, 28], "exterior bearing", "2", [window(3, 4)], [sw(9, 13, 4, "HDU5")]),
    run("Family room opening", [24, 28, 48, 28], "interior bearing", "2", [door(2, 8)], [sw(12, 11, 4, "HDU5")]),
    run("Wing north", [24, 44, 48, 44], "exterior", "3", [window(2, 6)], [sw(10, 12, 6, "HDU2")]),
    run("Center", [0, 14, 24, 14], "interior bearing", undefined, [door(8, 4)], []),
    run("West", [0, 0, 0, 28], "exterior", "A", [window(3, 4), window(21, 4)], [sw(8, 12, 4, "HDU5")]),
    run(
      "Stair",
      [24, 0, 24, 28],
      "interior bearing",
      "B",
      [door(1, 4)],
      [sw(5.5, 8, 3, "HDU8"), sw(14.25, 13.5, 3, "HDU8")],
    ),
    run("Wing west", [24, 28, 24, 44], "exterior bearing", "B", [window(10, 4)], [sw(0.5, 8, 4, "HDU5")]),
    run("East", [48, 0, 48, 28], "exterior", "C", [window(3, 4), door(21, 3)], [sw(8, 12, 4, "HDU5")]),
    run("Wing east", [48, 28, 48, 44], "exterior bearing", "C", [window(10, 4)], [sw(0.5, 8, 4, "HDU5")]),
  ],
  [
    run(
      "South",
      [0, 0, 48, 0],
      "exterior bearing",
      "1",
      [window(3, 5), window(20, 4), door(27, 6)],
      [sw(9.5, 9, 6, "HDU2"), sw(34.5, 11, 6, "HDU2")],
    ),
    run(
      "North",
      [0, 28, 48, 28],
      "exterior bearing",
      "2",
      [window(3, 4), window(26, 6)],
      [sw(9, 13, 6, "HDU2"), sw(36, 11, 6, "HDU2")],
    ),
    run("Center", [0, 14, 48, 14], "interior bearing", undefined, [door(8, 4), door(30, 4)], []),
    run("West", [0, 0, 0, 28], "exterior bearing", "A", [window(3, 4), window(21, 4)], [sw(8, 12, 6, "HDU2")]),
    run("Stair", [24, 0, 24, 28], "interior", "B", [door(1, 4)], [sw(5.5, 8, 6, "HDU2"), sw(14.25, 13.5, 6, "HDU2")]),
    run("East", [48, 0, 48, 28], "exterior bearing", "C", [window(3, 4), window(21, 4)], [sw(8, 12, 6, "HDU2")]),
  ],
];
const STORY = ["main story", "upper story"];

const LINES = [
  { name: "1", dir: "X", pos: 0 },
  { name: "1.5", dir: "X", pos: 14 },
  { name: "1.8", dir: "X", pos: 24 },
  { name: "2", dir: "X", pos: 28 },
  { name: "3", dir: "X", pos: 44 },
  { name: "4", dir: "X", pos: 54 },
  { name: "5", dir: "X", pos: 78 },
  { name: "A", dir: "Y", pos: 0 },
  { name: "B", dir: "Y", pos: 24 },
  { name: "C", dir: "Y", pos: 48 },
  { name: "D", dir: "Y", pos: 73 },
] as const;

export function hillsideHouseProject(): Project {
  const p = newProject("Hillside House");
  p.info = {
    ...p.info,
    address: "789 Example Ridge Road, Example City, CA",
    jobRef: "HC-0003",
    client: "Example Owner",
    jurisdiction: "Example County",
    date: "2026-12-24",
  };
  p.criteria = {
    ...p.criteria,
    snow: { ...p.criteria.snow, pg: 25, pgSource: "sample value" },
    soil: { ...p.criteria.soil, bearing: 2000, source: "Presumptive, CBC Table 1806.2, Class 4", class: "4" },
    concrete: { ...p.criteria.concrete, fc: 3000 },
  };
  const levels = (id: string, heights: number[], names: string[], z0: number) =>
    storyLevels(heights).map((l, i) => ({
      ...l,
      id: `${id}-${i}`,
      name: names[i],
      elevation: z0 + (l.elevation ?? 0),
    }));
  p.structures = [
    { id: "S1", name: "House", levels: levels("house", HEIGHTS, ["Basement", "Main floor", "Upper floor", "Roof"], 0) },
    { id: "S2", name: "Garage and terrace", levels: levels("garage", [10], ["Garage floor", "Terrace"], 9.5) },
    { id: "S3", name: "Workshop", levels: levels("shop", [12], ["Workshop floor", "Workshop roof"], 10) },
  ];
  p.grids = LINES.map(({ name, dir, pos }) =>
    dir === "X"
      ? { name, x1: pos === 24 ? 46 : -4, y1: pos, x2: pos > 50 ? 28 : 78, y2: pos }
      : { name, x1: pos, y1: -16, x2: pos, y2: pos < 30 ? 82 : 48 },
  );
  p.framingPlans = true;
  p.sections = [
    { name: "A", x1: 16.4, y1: -16, x2: 16.4, y2: 48 },
    { name: "B", x1: -4, y1: 20.3, x2: 78, y2: 20.3 },
    { name: "C", x1: 36.4, y1: -4, x2: 36.4, y2: 48 },
  ];
  const s = new Sketch(p);

  // ---------------------------------------------------------------- roof
  const rafter = s.draw<"rafter">(
    "rafter",
    ROOF,
    [target([0, 0, 48, 28])],
    "Hip roof rafters on the ridge beam and hip beams",
    { size: "2x10", spacing: 16, ridge: "beam", plateSeat: 5.5, seatCut: 1.5, windPressure: -20 },
    { dir: "Y", roof: "hip", offset: 2 * IN }, // drawn for 2x8: the 2x10 sits on the same plate
  );
  s.draw<"ceilingJoist">(
    "ceilingJoist",
    ROOF,
    [target([0.125, 0, 48, 28])],
    "Ceiling joists, continuous over the center wall",
    { size: "2x6", spacing: 16, spans: [14, 14], bearing: [5.5, 3.5, 5.5] },
    { dir: "Y", offset: 5.5 * IN },
  );
  const truss = s.draw<"woodTruss">(
    "woodTruss",
    UPPER,
    [target([24, 28, 48, 44])],
    "Wing roof trusses, bearing on the wing side walls",
    { bearingLen: 5.5, windUplift: 20 },
    { dir: "X", offset: -1 },
  );

  // ---------------------------------------------------------------- upper floor
  const two = { spans: [14, 14], bearing: [5.5, 5.5, 5.5] };
  const upper = (at: Seg, what: string, patch = {}) =>
    s.draw<"joist">(
      "joist",
      UPPER,
      [target(at)],
      `Upper-floor joists ${what}`,
      { size: "2x12", spacing: 16, ...patch },
      { dir: "Y" },
    );
  upper([0, 0, 18, 28], "over the bedrooms, continuous over the center wall", two);
  upper([18, 0, 24, 14], "in front of the stair");
  upper([18, 24, 24, 28], "behind the stair");
  upper([24, 0, 48, 28], "over the great room, continuous over the steel beam", two);
  s.draw<"beam">("beam", UPPER, [target([18, 24, 24, 24])], "Stair opening header, flush with the joists", {
    material: sawn("2x12", 2),
  });
  s.draw<"beam">("beam", UPPER, [target([18, 14, 18, 28])], "Stair opening trimmer, flush with the joists", {
    material: sawn("2x12", 2),
  });
  s.draw<"steelBeam">(
    "steelBeam",
    UPPER,
    [target([24, 14, 48, 14])],
    "Great-room beam under the upper-story bearing wall",
    { shape: "W14x38" },
    { offset: -J12 },
  );

  // ---------------------------------------------------------------- bearing walls and headers, top down
  const plates = [10 - J12, 9];
  for (const k of [1, 0])
    for (const w of RUNS[k])
      s.wall(w, MAIN + k, STORY[k], {
        plate: w.name.startsWith("Wing") ? 9 : plates[k],
        size: w.type.startsWith("exterior") || k === 0 || w.name === "Center" ? "2x6" : "2x4",
        header: (b) => (b > 6 ? lvl(3, 11.875) : sawn("4x10")),
        roof: k > 0 || w.name.startsWith("Wing"),
      });
  // the gable end of the wing stands on its north wall: wall up to the ridge and half a truss space of roof
  const gable = {
    walls: [{ label: "Gable end above, height at the ridge", dead: { assemblyId: "WD1" }, height: 4.5 }],
    area: [
      { label: "Roof at the gable end", trib: 1, dead: { assemblyId: "RD1" }, roofLive: true, snow: true, rise: 4 },
    ],
  };
  for (const m of s.p.members.filter((x) => x.description?.startsWith("Wing north"))) s.p = patched(s.p, m.id, gable);
  s.draw<"wall">("partition", UPPER, [target([12, 14, 12, 28])], "Bedroom partition, non-bearing");
  s.draw<"wall">("partition", MAIN, [target([14, 14, 14, 28])], "Study partition, non-bearing");
  s.draw<"steelColumn">("steelColumn", MAIN, [{ a: [24, 14] }, { a: [48, 14] }], "Great-room column in the wall");

  // ---------------------------------------------------------------- main floor
  s.draw<"ijoist">(
    "ijoist",
    MAIN,
    [target([0, 0, 24, 28])],
    "Main-floor I-joists over the basement, continuous over the center beam",
    { spans: [14, 14], bearing: [1.75, 3.5, 1.75] },
    { dir: "Y" },
  );
  s.draw<"joist">(
    "joist",
    MAIN,
    [target([24, 0, 48, 28])],
    "Main-floor joists over the crawl space, continuous over the girder",
    { size: "2x10", spacing: 16, spans: [14, 14], bearing: [5.5, 3.5, 5.5] },
    { dir: "Y" },
  );
  s.draw<"joist">(
    "joist",
    MAIN,
    [target([24, 28, 48, 44])],
    "Family-room joists",
    { size: "2x12", spacing: 16 },
    { dir: "Y" },
  );
  s.draw<"steelBeam">(
    "steelBeam",
    MAIN,
    [target([0, 14, 24, 14])],
    "Basement beam under the center wall",
    {
      shape: "W12x19",
      spans: [12, 12],
      bearing: [6, 5, 6].map((lb) => ({ lb, support: "steel" as const })),
    },
    { offset: -TJI },
  );
  s.draw<"beam">(
    "beam",
    MAIN,
    [target([24, 14, 48, 14])],
    "Crawl-space girder on posts",
    { material: { kind: "glulam", combo: "24F-V4", b: 5.125, d: 9 }, spans: [8, 8, 8], bearing: [3.5, 5.5, 5.5, 3.5] },
    { offset: -J10 },
  );

  // ---------------------------------------------------------------- basement and crawl space
  s.draw<"steelColumn">("steelColumn", BASE, [{ a: [12, 14] }], "Basement column under the center beam");
  s.draw<"post">(
    "post",
    BASE,
    [{ a: [32, 14] }, { a: [40, 14] }],
    "Crawl-space girder post",
    {
      material: { ...sawn("6x6"), grade: "No.1" },
      bearing: { on: "concrete" },
    },
    { z: CRAWL },
  );
  const soil = (height: number) => ({ height, efp: 60, surcharge: 0 });
  const wall = (
    kind: "concreteWall" | "cmuWall",
    at: Seg,
    what: string,
    h: number,
    z = 0,
    patch: Partial<Of<"masonryWall">> = {},
  ) => s.draw<"masonryWall">(kind, BASE, [target(at)], what, { soil: soil(h), ...patch }, { z });
  const thick = { t: 10, horizontal: { size: "#4", count: 1, spacing: 9 } };
  wall("concreteWall", [0, 0, 24, 0], "South basement wall", GARDEN, 0, thick);
  wall("concreteWall", [0, 0, 0, 28], "West basement wall", 6, 0, thick);
  wall("concreteWall", [0, 28, 24, 28], "North basement wall", 8, 0, thick);
  wall("concreteWall", [24, 0, 24, 28], "Wall between the basement and the crawl space", CRAWL, 0, {
    t: 12, // the base plate of the great-room column stands on it
    vertical: { size: "#4", spacing: 12, layout: "each-face" },
    horizontal: { size: "#4", count: 2, spacing: 12 },
  });
  wall("concreteWall", [24, 0, 48, 0], "South stem wall", 1, CRAWL);
  wall("concreteWall", [48, 0, 48, 28], "East stem wall", 1, CRAWL, {
    t: 12, // the base plate of the great-room column stands on it
    vertical: { size: "#4", spacing: 12, layout: "each-face" },
    horizontal: { size: "#4", count: 2, spacing: 12 },
  });
  wall("concreteWall", [24, 28, 48, 28], "Stem wall between the crawl spaces", 0, CRAWL);
  wall("concreteWall", [24, 28, 24, 44], "Wing west stem wall", 1, CRAWL);
  wall("concreteWall", [48, 28, 48, 44], "Wing east stem wall", 1, CRAWL);
  wall("concreteWall", [24, 44, 48, 44], "Wing north stem wall", 1, CRAWL);
  const strip = (at: Seg, what: string, B: number, h: number, n: number, z = 0) =>
    s.draw<"footing">(
      "footing",
      BASE,
      [target(at)],
      what,
      { B, h, depth: h + 6, longitudinal: bars5(n), stories: 2 },
      { z },
    );
  strip([0, 0, 24, 0], "Footing of the south basement wall", 2, 12, 2);
  strip([0, 0, 0, 28], "Footing of the west basement wall", 2.5, 12, 2);
  strip([0, 28, 24, 28], "Footing of the north basement wall", 2, 12, 2);
  strip([24, 0, 24, 28], "Footing of the wall between the basement and the crawl space", 4, 15, 3);
  strip([24, 0, 48, 0], "Footing of the south stem wall", 2, 12, 2, CRAWL);
  strip([48, 0, 48, 28], "Footing of the east stem wall", 3, 12, 4, CRAWL);
  strip([24, 28, 48, 28], "Footing of the stem wall between the crawl spaces", 2, 12, 2, CRAWL);
  strip([24, 28, 24, 44], "Footing of the wing west stem wall", 1.5, 12, 2, CRAWL);
  strip([48, 28, 48, 44], "Footing of the wing east stem wall", 1.5, 12, 2, CRAWL);
  strip([24, 44, 48, 44], "Footing of the wing north stem wall", 1.5, 12, 2, CRAWL);
  s.draw<"footing">("pad", BASE, [{ a: [12, 14] }], "Pad of the basement column", {
    B: 5.5,
    L: 5.5,
    h: 15,
    depth: 18,
    rebar: { size: "#5", count: 6 },
  });
  s.draw<"footing">(
    "pad",
    BASE,
    [{ a: [32, 14] }, { a: [40, 14] }],
    "Pad of a crawl-space post",
    { B: 2.5, L: 2.5, h: 12, depth: 12, rebar: { size: "#4", count: 4 } },
    { z: CRAWL },
  );
  // on top of the footings, between the faces of the walls
  s.draw<"slabOnGrade">(
    "slabOnGrade",
    BASE,
    [target([5 / 12, 5 / 12, 23.5, 28 - 5 / 12])],
    "Basement slab on grade",
    {},
    { z: 4 / 12 },
  );
  s.draw<"crawlSpace">(
    "crawlSpace",
    BASE,
    [target([24, 0, 48, 44])],
    "Crawl space under the great room and the wing",
    { stemAboveGrade: 31, girderDepth: 9 },
    { z: CRAWL },
  );

  // ---------------------------------------------------------------- deck
  s.draw<"joist">(
    "joist",
    MAIN,
    [target([4, -12, 20, 0])],
    "Deck joists, preservative treated",
    { size: "2x10", spacing: 16, wetService: true, incised: true },
    { dir: "Y" },
  );
  s.draw<"ledger">("ledger", MAIN, [target([4, 0, 20, 0])], "Deck ledger on the basement wall");
  s.draw<"beam">(
    "beam",
    MAIN,
    [target([4, -12, 20, -12])],
    "Deck beam, preservative treated",
    { material: sawn("4x10"), spans: [8, 8] },
    { offset: -J10 },
  );
  const deckPosts = [4, 12, 20].map((x) => ({ a: [x, -12] as [number, number] }));
  s.draw<"post">(
    "post",
    BASE,
    deckPosts,
    "Deck post, preservative treated",
    {
      material: { ...sawn("6x6"), grade: "No.1" },
      bearing: { on: "concrete" },
    },
    { z: GARDEN },
  );
  s.draw<"footing">(
    "pad",
    BASE,
    deckPosts,
    "Pad of a deck post",
    { B: 2.5, L: 2.5, h: 12, depth: 18, rebar: { size: "#4", count: 4 } },
    { z: GARDEN },
  );
  s.draw<"guardPost">(
    "guardPost",
    MAIN,
    [4, 8, 12, 16, 20].map((x) => ({ a: [x, -12] as [number, number] })),
    "Deck guard post at the edge beam",
    {
      post: { species: "DF-L", grade: "No.1", size: "6x6" },
      s: 4,
      washer: 3,
      device: { model: "HDU2-SDS2.5", capacity: 3075, source: "ICC-ES ESR-2330", verified: true },
    },
  );
  s.draw<"retainingWall">(
    "retainingWall",
    BASE,
    [target([24, -2, 24, -18])],
    "Garden retaining wall",
    {},
    { z: GARDEN },
  );

  garage(s);
  workshop(s);

  s.p = reconnect(s.p);
  s.p = addRoofBeams(s.p, [rafter]).project;
  s.draw<"post">(
    "post",
    ROOF,
    [{ a: [14, 14] }, { a: [34, 14] }],
    "Post under the end of the ridge beam and the two hip beams",
    { material: { ...sawn("4x4"), grade: "No.1" } },
  );
  s.p = reconnect(s.p);
  // ---------------------------------------------------------------- shear walls: segments of the walls above, stacked
  for (const w of RUNS[1]) s.shear(w, MAIN + 1, STORY[1], false);
  /** concrete walls under the shear walls of the main story, in thick, by name */
  const under = (name: string) => (name === "Stair" || name === "East" ? 12 : /^Wing|^Family/.test(name) ? 8 : 10);
  for (const w of RUNS[0]) s.shear(w, MAIN, STORY[0], false, under(w.name));
  // the walls are designed for the larger force of a flexible and a rigid diaphragm
  const taken = takeLateral(s.p);
  s.p = lateralFromModel({ ...taken, lateral: { ...taken.lateral!, distribution: "envelope" } }).project;
  ties(s, [rafter, truss]);
  s.p = createConnectors(s.p, connectionSchedule(s.p, designProject(s.p)));
  return {
    ...s.p,
    info: { ...s.p.info, report: { ...s.p.info.report, format: "typical" } },
    frameReport: true,
    footingSprings: true,
    buildingReport: true,
  };
}

/** diaphragms, anchorage and ties that are not at the end of a drawn member */
function ties(s: Sketch, [rafter, truss]: string[]) {
  const stories = s.p.lateral!.stories;
  for (const [level, kind, what] of [
    [ROOF, "roofDiaphragm", "Roof"],
    [UPPER, "floorDiaphragm", "Upper-floor"],
  ] as const)
    for (const dir of ["X", "Y"] as const)
      s.add<"diaphragm">(kind, level, `${what} diaphragm, ${dir}-direction load`, {
        storyId: stories[level - 2].id,
        dir,
        unblockedCase: dir === "X" ? 1 : 2,
      });
  const hip = s.p.members.find((m) => m.kind === "beam" && m.role === "hip")!.id;
  const post = s.p.members.find((m) => m.kind === "post" && m.levelId === s.levels[ROOF].id)!.id;
  const connect = (model: string, sourceId: string, support: number, what: string, quantity = 1) =>
    s.add<"connector">("connector", ROOF, `${what}, uplift`, {
      hardwareId: s.hardware(model),
      quantity,
      sourceId,
      support,
    });
  connect("H2.5A", rafter, 0, "Rafter to the top plate");
  connect("LSTA24", rafter, 1, "Rafter to the ridge or hip beam, strap over the top");
  connect("H2.5A", truss, 0, "Wing truss to the top plate, left heel");
  connect("H2.5A", truss, 1, "Wing truss to the top plate, right heel");
  connect("H2.5A", hip, 0, "Hip beam to the top plate at the corner");
  connect("LSTA24", hip, 1, "Hip beam to the post, strap on each side", 2);
  connect("MSTA36", post, 0, "Ridge post to the studs below");
  // the uplift under the ridge posts goes on down through the center wall
  const design = designProject(s.p);
  for (const m of s.p.members.filter((x) => x.kind === "wall"))
    design.outcomes.get(m.id)!.result!.reactions.forEach((q, k) => {
      if (q.minNet < -500) connect("MSTA36", m.id, k, `${m.mark} ${q.name}, strap across the floor`);
    });
  s.add<"uplift">("uplift", UPPER, "Wind uplift path of the wing trusses down to the stem wall", {
    sourceId: truss,
    support: 0,
    levels: [
      { label: "Truss to the top plate", deadAbove: 0, connector: tie(s, "H2.5A"), spacing: 24 },
      { label: "Studs to the sill plate", deadAbove: 100, connector: tie(s, "CS16"), spacing: 48 },
    ],
  });
  s.add<"uplift">("uplift", ROOF, "Wind uplift path of the rafters down to the main floor", {
    sourceId: rafter,
    support: 0,
    levels: [
      { label: "Rafter to the top plate", deadAbove: 0, connector: tie(s, "H2.5A"), spacing: 16 },
      { label: "Upper-story studs to the floor below", deadAbove: 100, connector: tie(s, "CS16"), spacing: 48 },
      { label: "Main-story studs to the sill plate", deadAbove: 250, connector: tie(s, "CS16"), spacing: 48 },
    ],
  });
  s.add<"sillAnchor">("sillAnchor", MAIN, "Sill plate anchor bolts of the house, wind and seismic sill shear", {
    h: 27,
    X: { face: 48, height: 22, sill: 60 },
    Y: { face: 44, height: 22, sill: 76 },
    bolt: { d: 0.625, spacing: 32, embed: 7 },
    sill: { t: 1.5, G: 0.5, species: "DF-L (PT)" },
  });
}
const tie = (s: Sketch, model: string) => ({ type: "hardware" as const, hardwareId: s.hardware(model) });

/** a printed line of a hand calculation */
const row = (label: string, value: string) => ({ type: "row" as const, label, value });
const kip = (lb: number) => `${fmt(lb / 1000, 1)} kip`;

/** garage 24 ft × 24 ft of CMU walls on three sides, open to the south, under a concrete terrace */
function garage(s: Sketch) {
  const [FLOOR, TERRACE] = [4, 5];
  const [x0, x1, x2, y1, y2] = [49, 61, 73, 12, 24];
  s.draw<"concreteSlab">(
    "concreteSlab",
    TERRACE,
    [target([x0, 0, x2, y2])],
    "Terrace slab over the garage, one-way",
    { h: 6, spans: [12, 12], live: { use: "deck" }, dead: { psf: 25 } },
    { dir: "X" },
  );
  const beam = (at: Seg, what: string, patch: Partial<Of<"concreteBeam">> = {}) =>
    s.draw<"concreteBeam">(
      "concreteBeam",
      TERRACE,
      [target(at)],
      what,
      {
        b: 12,
        h: 18,
        spans: [12, 12],
        support: 12,
        bottom: { size: "#6", count: 3 },
        top: { size: "#6", count: 3 },
        deflection: { preset: "floor" },
        ...patch,
      },
      { offset: -SLAB },
    );
  beam([x1, 0, x1, y2], "Terrace beam, continuous over the garage columns");
  // the slab spans past it: the strip that hangs on to the beam at the edge, 6 in slab and the finish
  beam([x0, 0, x2, 0], "Garage front beam over the two doors", {
    area: [{ label: "Terrace slab, 2 ft edge strip", trib: 2, dead: { psf: 100 }, live: { use: "deck" } }],
  });
  const columns = [0, y1].map((y) => ({ a: [x1, y] as [number, number] }));
  s.draw<"concreteColumn">("concreteColumn", FLOOR, columns, "Garage column");
  const walls: [Seg, string][] = [
    [[x0, 0, x0, y2], "West garage wall"],
    [[x2, 0, x2, y2], "East garage wall"],
    [[x0, y2, x2, y2], "North garage wall"],
  ];

  // seismic load of the terrace and the walls, ASCE 7 §12.8: special reinforced masonry walls, R = 5, redundancy 1.3
  const { SDS } = s.p.criteria.seismic;
  const [R, rho, width] = [5, 1.3, 24];
  const slabW = (SLAB * 150 + 25) * (width + 0.7) ** 2;
  const beamW = 2 * width * 1.5 * 150;
  const wallW = 84 * 3 * width * (10 / 2);
  const W = slabW + beamW + wallW;
  const V = (SDS * W) / R;
  const ecc = width / 2 + 0.05 * width;
  const side = rho * V * (0.5 + 0.05) * 1.3;
  const north = rho * V;
  for (const [at, what] of walls)
    s.draw<"masonryWall">("cmuWall", FLOOR, [target(at)], what, {
      inPlane: { W: 0, E: r3(at[1] === at[3] ? north : side) },
      wind: { W: 25, Wp: 0 },
    });
  s.draw<"lintel">("lintel", FLOOR, [target([64, y2, 67, y2])], "Lintel over the garage man door", {
    openingHeight: 7,
  });
  for (const [at, what] of walls)
    s.draw<"footing">("footing", FLOOR, [target(at)], `Footing of the ${what.toLowerCase()}`, {
      B: 2,
      h: 12,
      depth: 18,
      longitudinal: bars5(2),
      stories: 1,
    });
  s.draw<"footing">("pad", FLOOR, columns, "Pad of a garage column", {
    B: 5,
    L: 5,
    h: 15,
    depth: 18,
    rebar: { size: "#5", count: 6 },
  });
  s.draw<"slabOnGrade">(
    "slabOnGrade",
    FLOOR,
    [target([x0 + 4 / 12, 0, x2 - 4 / 12, y2 - 4 / 12])],
    "Garage slab on grade",
    { h: 5, live: { use: "garage" } },
    { z: 9.5 + 5 / 12 },
  );
  s.add<"handCalc">("handCalc", FLOOR, "Garage: seismic load to the CMU walls", {
    title: "Garage lateral load",
    rows: [
      { type: "heading", text: "Seismic weight, ASCE 7 §12.7.2" },
      row("Terrace slab, 75 psf + 25 psf topping", kip(slabW)),
      row("Beams, 12 in. × 18 in.", kip(beamW)),
      row("Walls, 84 psf, half their height", kip(wallW)),
      row("W", kip(W)),
      { type: "heading", text: "Base shear, ASCE 7 §12.8.1: special reinforced masonry shear walls, R = 5" },
      row(`V = S_DS W / (R / I_e) = ${fmt(SDS, 2)} × ${kip(W)} / ${R}`, kip(V)),
      { type: "heading", text: "Walls: the terrace is a rigid diaphragm, open on the south side" },
      row("North wall, load in X: ρ V, ρ = 1.3", kip(north)),
      row(
        `Side walls, load in X: torsion V e / B, e = ${fmt(ecc, 1)} ft with the 5 % accidental part, B = ${width} ft`,
        kip((V * ecc) / width),
      ),
      row("Side walls, load in Y: V / 2 and the 5 % accidental part", kip(V * 0.55)),
      row("Side walls, design: ρ (100 % of one direction + 30 % of the other)", kip(side)),
    ],
    result: "In-plane loads of the garage walls",
  });
}

/** workshop 24 ft × 24 ft: steel trusses on eave beams and columns, purlins, X-braces, steel stud walls */
function workshop(s: Sketch) {
  const [FLOOR, EAVE] = [6, 7];
  const [x2, y0, y1, y2] = [24, 54, 66, 78];
  const truss = { chordDepth: 2.5, rise: 0.25 };
  s.draw<"purlin">(
    "purlin",
    EAVE,
    [target([0, y0, x2, y2])],
    "Roof purlins, continuous over the center truss",
    { spans: [12, 12], spacing: 4, roofLive: 20, snow: 18, Wup: 20, Wdown: 16, D: 8, t: 0.06 },
    { dir: "Y", offset: truss.chordDepth + truss.rise + 9 * IN },
  );
  s.draw<"steelTruss">(
    "steelTruss",
    EAVE,
    [target([0, y0, x2, y2])],
    "Roof trusses, parallel chords, 1/4 in. per ft",
    {
      pattern: "pitched-parallel",
      ...truss,
      panels: 6,
      spacing: 12,
      sections: {
        TC: { shape: "HSS4x4x1/4", grade: "A500C" },
        BC: { shape: "HSS4x4x1/4", grade: "A500C" },
        EV: { shape: "HSS2x2x1/8", grade: "A500C" },
        V: { shape: "HSS2x2x1/8", grade: "A500C" },
        D: { shape: "HSS2x2x1/8", grade: "A500C" },
      },
      windUplift: 20,
      windDown: 16,
    },
    { dir: "X" },
  );
  s.draw<"steelBeam">(
    "steelBeam",
    EAVE,
    [target([0, y0, 0, y2]), target([x2, y0, x2, y2])],
    "Eave beam under the trusses",
    { shape: "W10x22", spans: [12, 12] },
  );
  s.draw<"steelBeam">(
    "steelBeam",
    EAVE,
    [target([0, y0 + 6, x2, y0 + 6])],
    "Hoist beam between the eave beams, 1-ton hoist",
    {
      shape: "W8x21",
      Lb: x2,
      extra: [
        {
          kind: "point",
          type: "L",
          label: "1-ton hoist at midspan, + 25 % impact (ASCE 7 §4.6.3)",
          x: x2 / 2,
          P: 2500,
        },
        { kind: "point", type: "D", label: "Hoist and trolley", x: x2 / 2, P: 300 },
      ],
    },
  );
  const columns = [0, x2].flatMap((x) => [y0, y1, y2].map((y) => ({ a: [x, y] as [number, number] })));
  s.draw<"steelColumn">("steelColumn", FLOOR, columns, "Workshop column", { shape: "HSS4x4x1/4" });
  s.draw<"footing">("pad", FLOOR, columns, "Pad of a workshop column", {
    B: 3,
    L: 3,
    h: 12,
    depth: 18,
    rebar: { size: "#4", count: 4 },
  });

  // wind and seismic to the braces
  const { SDS } = s.p.criteria.seismic;
  const [R, width, eave] = [3.25, 24, 12];
  const windF = 16 * width * (eave / 2 + truss.chordDepth + 1);
  const W = 15 * width ** 2 + 10 * 4 * width * (eave / 2);
  const V = (SDS * W) / R;
  const brace = (at: Seg[], what: string) => {
    const L = Math.abs(at[0][2] - at[0][0]) + Math.abs(at[0][3] - at[0][1]);
    const D = Math.hypot(L, eave);
    const T = (F: number) => r3((F * 0.55 * D) / L);
    s.draw<"angleBrace">("angleBrace", FLOOR, at.map(target), what, {
      length: r3(D),
      T: { ...zeroLoads(), W: T(windF), E: T(1.3 * V) },
    });
    return T;
  };
  brace(
    [
      [0, y0, 0, y1],
      [x2, y0, x2, y1],
    ],
    "X-bracing in the side walls, tension only",
  );
  brace(
    [
      [0, y0, x2, y0],
      [0, y2, x2, y2],
    ],
    "X-bracing in the end walls, tension only",
  );
  s.add<"handCalc">("handCalc", FLOOR, "Workshop: wind and seismic load to the X-braces", {
    title: "Workshop lateral load",
    rows: [
      { type: "heading", text: "Wind, ASCE 7 §27.1.5 minimum: 16 psf on the walls" },
      row(`F_W = 16 psf × ${width} ft × (${eave} / 2 + ${truss.chordDepth + 1}) ft`, kip(windF)),
      { type: "heading", text: "Seismic, ASCE 7 §12.8.1: ordinary concentrically braced frames, R = 3.25" },
      row("W: roof 15 psf, walls 10 psf at half their height", kip(W)),
      row(`V = S_DS W / (R / I_e) = ${fmt(SDS, 2)} × ${kip(W)} / ${R}`, kip(V)),
      { type: "heading", text: "Each braced line: half of the load and 5 % accidental torsion; ρ = 1.3 for seismic" },
      row("Wind", kip(0.55 * windF)),
      row("Seismic", kip(0.55 * 1.3 * V)),
      row("Brace tension", "T = F √(L² + h²) / L, one diagonal of each X"),
    ],
    result: "Tension loads of the X-braces",
  });

  // the stud walls stand outside the columns and carry the wind only
  const out = 1.1;
  s.draw<"cfsWall">(
    "cfsWall",
    FLOOR,
    [target([-out, y0, -out, y2]), target([x2 + out, y0, x2 + out, y2])],
    "Steel stud side wall",
    {
      designation: "600S162-54",
      W: 25,
      table: { Pa: 1000, source: "wind only, no axial load", verified: true },
    },
  );
  s.draw<"footing">(
    "footing",
    FLOOR,
    [target([-out, y0, -out, y2]), target([x2 + out, y0, x2 + out, y2])],
    "Footing of the stud walls",
    { B: 1.25, h: 12, depth: 18, longitudinal: bars5(2), stories: 1 },
  );
  s.draw<"cfsOpening">("cfsOpening", FLOOR, [target([-out, y1 + 1, -out, y1 + 11])], "Workshop door in the stud wall", {
    width: 10,
    headHeight: 9,
    sillHeight: 0,
    wallHeight: eave,
    W: 25,
  });
  s.draw<"slabOnGrade">(
    "slabOnGrade",
    FLOOR,
    [target([0, y0, x2, y2])],
    "Workshop slab on grade",
    { h: 5, live: { use: "garage" } },
    { z: 10 + 5 / 12 },
  );
}
