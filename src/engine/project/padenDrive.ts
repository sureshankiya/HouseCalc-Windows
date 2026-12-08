/**
 * 215 Paden Drive, Spring Valley, CA — second-floor ADU over the existing garage, rebuilt from
 * the permit drawings (S-1 floor joist plan, S-2 roof truss layout, S-3 foundation details,
 * A-7 elevations) with every member placed on plan for the 3D model.
 *
 * From the drawings: ADU 27'-0" (E-W) × 22'-4" (N-S); four 6x6 PT corner posts on 4'-0" ×
 * 4'-0" × 15" pads with 12" × 12" pedestals, (6) #5 bottom, (4) #4 top each way; 6x6 PT floor
 * girders between the posts ("floor girder per plan"); floor joists 2x10 DF-L No.2 @ 16" o.c.
 * spanning N-S (S-1 / S-3 notes); 8'-0" ADU walls; pre-fabricated roof trusses @ 24" o.c.,
 * 6:12 gable, ridge E-W (S-2); 8'-0" existing story under the ADU (A-7).
 *
 * Plan origin: SW outside corner of the ADU framing; X east, Y north; Z = 0 at the top of the
 * pedestals (existing floor level).
 *
 * Assumptions (not on the sheets, each printed in the member description): girders and posts
 * DF-L No.1; walls 2x6 DF-L No.2 @ 16" o.c.; 1'-6" eave overhang; truss reactions from the
 * default roof and ceiling assemblies with 20 psf roof live load, no wind uplift; window and door
 * positions not modelled (not dimensioned on the elevations).
 *
 * Drawing conflicts found (modelled as noted, to be resolved by the engineer of record):
 *  - S-1 plan callout "TJI 210 @ 16" O.C." vs S-1 / S-3 notes "2X10 DF-L NO.2 @ 16" O.C."
 *    (modelled: 2x10); S-2 roof plan repeats "TJI 210 @ 24" O.C.";
 *  - S-2 notes "trusses @ 24" O.C." vs S-2 sections "2X10 RAFTERS @ 16" O.C." with a 2X14 ridge
 *    beam and S-3 corner section "2X12 RAFTER" (modelled: trusses);
 *  - S-3 notes "12"X12" pedestal" vs S-3 section "10" square or round pedestal" (modelled: 12");
 *  - S-3 allowable soil bearing 5 ksf with no soils report referenced (CBC Table 1806.2
 *    presumptive value for class 5 is 1,500 psf) — modelled as drawn, VERIFY;
 *  - S-3 notes cite IBC 2018 / ACI 318-14; the drawing set is 2022 CRC.
 */

import { assemblyDesignValue } from "../loads/dead";
import { defaultHardware } from "../data/hardware";
import { newProject } from "./example";
import type { LinkedLoad, MemberSpec, Project } from "./schema";

/** plan values to 0.001 ft, as typed in the editor */
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const W = 27; // ADU E-W, ft
const D = r3(22 + 4 / 12); // ADU N-S, ft
const e = r3(2.75 / 12); // 6x6 / 2x6 centreline from the outside face, ft
const POST_H = 8; // existing story, top of pedestal to underside of girder, ft
const GIRDER_TOP = r3(POST_H + 5.5 / 12);
const FLOOR_TOP = r3(GIRDER_TOP + 9.25 / 12);
const WALL_BASE = r3(FLOOR_TOP + 0.625 / 12);
const PLATE = 8;
const PITCH = 6;
const OVERHANG = 1.5;

export function padenDriveProject(): Project {
  const p = newProject("215 Paden Drive — ADU over existing garage");
  p.info = {
    ...p.info,
    address: "215 Paden Dr, Spring Valley, CA 91977",
    jobRef: "PADEN-215",
    client: "Owner",
    jurisdiction: "County of San Diego",
    date: "2026-12-08",
  };
  p.cycleId = "2022";
  p.criteria = {
    ...p.criteria,
    roofLive: { L0: 20, reduce: false },
    soil: {
      bearing: 5000,
      source: "S-3 foundation note: allowable soil bearing 5 ksf — no soils report referenced, VERIFY",
      class: "5",
      density: 120,
    },
    concrete: { fc: 4000, fy: 60000, cover: 3 },
  };
  p.hardware = defaultHardware();
  p.structures = [
    {
      id: "S1",
      name: "ADU",
      levels: [
        { id: "L1", name: "Foundation / existing garage", number: 1 },
        { id: "L2", name: "ADU floor", number: 2 },
        { id: "RF", name: "Roof", number: 3 },
      ],
    },
  ];
  p.lateral = undefined;

  const psf = (id: string) => {
    const a = p.assemblies.find((x) => x.id === id);
    return a ? assemblyDesignValue(a) : 0;
  };
  const cos = 12 / Math.hypot(12, PITCH);
  const roofD = psf("RD1") / cos; // sloped → horizontal
  const ceilD = psf("CD1");
  const trib = D / 2 + OVERHANG;
  const sp = 2; // truss spacing, ft
  const R = (x: number) => Math.round(x);
  const truss = { D: R(roofD * trib * sp + ceilD * (D / 2) * sp), Lr: R(20 * trib * sp) };

  const lv = (levelId: string) => ({ structureId: "S1", levelId, status: "new" as const });
  const line = (id: string, sourceId: string, support: number, label: string): LinkedLoad => ({
    id,
    kind: "line",
    sourceId,
    support,
    label,
    factor: 1,
  });
  const point = (id: string, sourceId: string, support: number, label: string): LinkedLoad => ({
    id,
    kind: "point",
    sourceId,
    support,
    label,
    x: 0,
    factor: 1,
  });

  const wall = (
    id: string,
    mark: string,
    description: string,
    length: number,
    plan: NonNullable<MemberSpec["plan"]>,
    links: LinkedLoad[],
    gable: boolean,
  ): MemberSpec => ({
    kind: "wall",
    id,
    mark,
    description,
    ...lv("L2"),
    links,
    species: "DF-L",
    grade: "No.2",
    size: "2x6",
    spacing: 16,
    plateHeight: PLATE,
    topPlates: 2,
    bottomPlates: 1,
    length,
    sheathing: "both",
    self: { assemblyId: "WD1" },
    area: gable
      ? [{ label: "Gable-end truss (1'-0\" trib)", trib: 1, dead: { assemblyId: "RD1" }, roofLive: true }]
      : [],
    walls: [],
    extra: [],
    wind: { mode: "computed", zone: 4 },
    deflN: 240,
    packs: [],
    openings: [],
    plan,
  });

  const girder = (
    id: string,
    mark: string,
    description: string,
    span: number,
    plan: NonNullable<MemberSpec["plan"]>,
    links: LinkedLoad[],
    edgeFloor: boolean,
  ): MemberSpec => ({
    kind: "beam",
    id,
    mark,
    description,
    ...lv("L2"),
    links,
    role: "beam",
    material: { kind: "sawn", species: "DF-L", grade: "No.1", size: "6x6", plies: 1 },
    spans: [span],
    area: edgeFloor
      ? [
          {
            label: 'Floor, half joist spacing (8")',
            trib: 8 / 12,
            dead: { assemblyId: "FD1" },
            live: { use: "living" },
          },
        ]
      : [],
    walls: [],
    extra: [],
    bearing: [5.5, 5.5],
    luTop: 16 / 12,
    luBottom: span,
    deflection: { preset: "floor" },
    selfWeight: true,
    plan,
  });

  const corners: Array<{ n: number; x: number; y: number; where: string; links: LinkedLoad[] }> = [
    { n: 1, x: e, y: e, where: "SW", links: [point("pl1a", "pd-b2", 0, "B-2"), point("pl1b", "pd-b4", 0, "B-4")] },
    {
      n: 2,
      x: r3(W - e),
      y: e,
      where: "SE",
      links: [point("pl2a", "pd-b2", 1, "B-2"), point("pl2b", "pd-b3", 0, "B-3")],
    },
    {
      n: 3,
      x: r3(W - e),
      y: r3(D - e),
      where: "NE",
      links: [point("pl3a", "pd-b1", 1, "B-1"), point("pl3b", "pd-b3", 1, "B-3")],
    },
    {
      n: 4,
      x: e,
      y: r3(D - e),
      where: "NW",
      links: [point("pl4a", "pd-b1", 0, "B-1"), point("pl4b", "pd-b4", 1, "B-4")],
    },
  ];

  p.members = [
    {
      kind: "truss",
      id: "pd-t1",
      mark: "T-1",
      description: `Pre-fabricated roof trusses @ 24" o.c., 6:12 gable, ridge E-W (S-2). Reactions by HouseCalc for the
 load path (truss designer to confirm): RD1 ${roofD.toFixed(1)} psf on plan over ${trib.toFixed(2)} ft (1'-6" overhang assumed),
 CD1 ${ceilD} psf ceiling, Lr 20 psf; wind uplift not included.`.replace(/\n /g, " "),
      ...lv("RF"),
      links: [],
      spacing: 24,
      girder: false,
      plies: 1,
      span: D,
      designRef: "Deferred submittal — engineered truss shop drawings (S-2)",
      bearings: [
        { name: "South wall 2W-2", x: 0, D: truss.D, L: 0, Lr: truss.Lr, S: 0, W: 0, width: 1.5 },
        { name: "North wall 2W-1", x: D, D: truss.D, L: 0, Lr: truss.Lr, S: 0, W: 0, width: 1.5 },
      ],
      plate: { species: "DF-L", grade: "No.2", size: "2x6" },
      plan: { x1: 0, y1: 0, x2: W, y2: D, z: WALL_BASE + PLATE, dir: "Y", rise: r3((D / 2) * (PITCH / 12)) },
    },
    wall(
      "pd-w1",
      "2W-1",
      "North exterior bearing wall (trusses). Stud grade assumed DF-L No.2.",
      W,
      {
        x1: 0,
        y1: r3(D - e),
        x2: W,
        y2: r3(D - e),
        z: WALL_BASE,
      },
      [line("lw1", "pd-t1", 1, "Roof trusses T-1")],
      false,
    ),
    wall(
      "pd-w2",
      "2W-2",
      "South exterior bearing wall (trusses). Stud grade assumed DF-L No.2.",
      W,
      {
        x1: 0,
        y1: e,
        x2: W,
        y2: e,
        z: WALL_BASE,
      },
      [line("lw2", "pd-t1", 0, "Roof trusses T-1")],
      false,
    ),
    wall(
      "pd-w3",
      "2W-3",
      "East gable-end wall. Stud grade assumed DF-L No.2.",
      D - 4 * e,
      {
        x1: r3(W - e),
        y1: r3(2 * e),
        x2: r3(W - e),
        y2: r3(D - 2 * e),
        z: WALL_BASE,
      },
      [],
      true,
    ),
    wall(
      "pd-w4",
      "2W-4",
      "West gable-end wall. Stud grade assumed DF-L No.2.",
      D - 4 * e,
      {
        x1: e,
        y1: r3(2 * e),
        x2: e,
        y2: r3(D - 2 * e),
        z: WALL_BASE,
      },
      [],
      true,
    ),
    {
      kind: "joist",
      id: "pd-fj1",
      mark: "FJ-1",
      description:
        'ADU floor joists 2x10 DF-L No.2 @ 16" o.c. spanning N-S between girders B-2 and B-1 (S-1 / S-3 notes). CONFLICT: S-1 plan callout reads "TJI 210 @ 16" O.C."',
      ...lv("L2"),
      links: [],
      species: "DF-L",
      grade: "No.2",
      size: "2x10",
      spacing: 16,
      spans: [r3(D - 2 * e)],
      dead: { assemblyId: "FD1" },
      live: { use: "living" },
      extra: [],
      bearing: [5.5, 5.5],
      luBottom: 8,
      rule441: false,
      deflection: { preset: "floor" },
      plan: { x1: 0, y1: 0, x2: W, y2: D, z: FLOOR_TOP, dir: "Y" },
    },
    girder(
      "pd-b1",
      "B-1",
      'North floor girder 6x6 PT (S-3 "floor girder per plan"), posts P-4 to P-3. Grade assumed DF-L No.1.',
      r3(W - 2 * e),
      { x1: 0, y1: r3(D - e), x2: W, y2: r3(D - e), z: GIRDER_TOP },
      [line("lb1a", "pd-fj1", 1, "Floor joists FJ-1"), line("lb1b", "pd-w1", 0, "Wall 2W-1")],
      false,
    ),
    girder(
      "pd-b2",
      "B-2",
      "South floor girder 6x6 PT, posts P-1 to P-2. Grade assumed DF-L No.1.",
      r3(W - 2 * e),
      { x1: 0, y1: e, x2: W, y2: e, z: GIRDER_TOP },
      [line("lb2a", "pd-fj1", 0, "Floor joists FJ-1"), line("lb2b", "pd-w2", 0, "Wall 2W-2")],
      false,
    ),
    girder(
      "pd-b3",
      "B-3",
      "East floor girder 6x6 PT, posts P-2 to P-3, under gable wall 2W-3. Grade assumed DF-L No.1.",
      r3(D - 2 * e),
      { x1: r3(W - e), y1: e, x2: r3(W - e), y2: r3(D - e), z: GIRDER_TOP },
      [line("lb3", "pd-w3", 0, "Wall 2W-3")],
      true,
    ),
    girder(
      "pd-b4",
      "B-4",
      "West floor girder 6x6 PT, posts P-1 to P-4, under gable wall 2W-4. Grade assumed DF-L No.1.",
      r3(D - 2 * e),
      { x1: e, y1: e, x2: e, y2: r3(D - e), z: GIRDER_TOP },
      [line("lb4", "pd-w4", 0, "Wall 2W-4")],
      true,
    ),
    ...corners.map((c): MemberSpec => ({
      kind: "post",
      id: `pd-p${c.n}`,
      mark: `P-${c.n}`,
      description: `${c.where} corner post 6x6 PT, top of pedestal to girders (S-3). Grade assumed DF-L No.1.`,
      ...lv("L1"),
      links: c.links,
      material: { kind: "sawn", species: "DF-L", grade: "No.1", size: "6x6", plies: 1 },
      height: POST_H,
      Ke: 1,
      extra: [],
      bearing: { on: "concrete" },
      selfWeight: true,
      plan: { x1: c.x, y1: c.y, z: 0 },
    })),
    ...corners.map((c): MemberSpec => ({
      kind: "footing",
      id: `pd-pf${c.n}`,
      mark: `PF-${c.n}`,
      description: `Pad under P-${c.n}: 4'-0" × 4'-0" × 15" with (6) #5 bottom each way and 12" × 12" pedestal (S-3). (4) #4 top bars each way per S-3 not used in the check.`,
      ...lv("L1"),
      links: [point(`lf${c.n}`, `pd-p${c.n}`, 0, `Post P-${c.n}`)],
      type: "pad",
      B: 4,
      L: 4,
      h: 15,
      depth: 27,
      soilOver: 12,
      c1: 12,
      c2: 12,
      rebar: { size: "#5", count: 6 },
      extra: [],
      stories: 2,
      frost: false,
      pier: { height: 12, bars: { size: "#4", count: 4 }, bearing: { b: 5.5, l: 5.5, Fcperp: 625 } },
      plan: { x1: c.x, y1: c.y, z: -1 },
    })),
  ];
  return p;
}
