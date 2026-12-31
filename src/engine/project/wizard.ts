/**
 * House wizard: the typical members of a rectangular gable-roofed wood-frame house on a slab or
 * over a crawl space, created from a few dimensions (and the openings of each wall line, when given) and linked for the load takedown (roof → walls → floor → walls
 * → footings) and the lateral analysis. Every member is an ordinary member afterwards: sizes
 * are starting points raised until the checks pass, and all inputs stay editable.
 */

import type { HardwareItem, HardwareKind } from "../data/hardware";
import { designProject } from "./design";
import { defaultLateral, generateWeights } from "./lateral";
import type { MemberSpec, Project } from "./schema";
import { newId, newMemberSpec, type NewMemberKind } from "./templates";

export interface HouseWizardInput {
  /** plan dimension along the ridge, ft */
  length: number;
  /** plan dimension across the ridge (rafter / joist span direction), ft */
  width: number;
  stories: 1 | 2;
  /** plate height of each story, ft */
  plate: number;
  roof: "rafters" | "trusses";
  /** roof pitch, rise in 12 */
  pitch: number;
  /** eave overhang, ft */
  overhang: number;
  /** second-floor framing (two-story only) */
  floor: "sawn" | "ijoist";
  /** typical door / window opening in the eave walls, ft (0: none) */
  opening: number;
  /** full-height sheathed length on each eave wall line and each gable wall line, ft */
  shearEave: number;
  shearGable: number;
  /** second-story plate height, ft (absent: `plate`) */
  plate2?: number;
  /**
   * openings by story (index 0: first story) and wall line, [left edge from the line start, width] ft;
   * the front and rear lines run along the length from the left end, the gable lines along the width
   * from the front. A line given here takes these in place of the typical opening, and its shear
   * walls are the full-height pieces between them (aspect ratio h / b up to 3.5, SDPWS 4.3.4).
   */
  openings?: Array<Partial<Record<WallSide, WizardOpening[]>>>;
  /** first floor framed over a crawl space (girders on posts and pads at mid-width) in place of a slab */
  foundation?: "slab" | "crawl";
  /** stud size of the exterior and shear walls (absent: 2x6) */
  studs?: "2x4" | "2x6";
}

/** wall lines; "center" is the interior bearing line, its openings spanned by flush beams */
export type WallSide = "front" | "rear" | "left" | "right" | "center";
/** an opening in a wall line: [left edge from the start of the line, width], ft */
export type WizardOpening = [number, number];

const plateOf = (o: HouseWizardInput, s: number) => (s > 0 ? (o.plate2 ?? o.plate) : o.plate);
const lineLength = (o: HouseWizardInput, side: WallSide) => (side === "left" || side === "right" ? o.width : o.length);

/** openings of a wall line, in order: the ones given, else the typical opening centered in an eave wall */
function openingsOf(o: HouseWizardInput, s: number, side: WallSide): Array<{ x1: number; x2: number }> {
  const given = o.openings?.[s]?.[side];
  if (given) return given.map(([x, w]) => ({ x1: x, x2: r3(x + w) })).sort((a, b) => a.x1 - b.x1);
  if ((side === "front" || side === "rear") && o.opening > 0) {
    const x1 = Math.round((o.length - o.opening) / 2);
    return [{ x1, x2: x1 + o.opening }];
  }
  return [];
}

/** shear wall segments of a line, [start, length] ft: the pieces between given openings, else one at the start */
function segmentsOf(o: HouseWizardInput, s: number, side: WallSide): Array<[number, number]> {
  if (!o.openings?.[s]?.[side]) return [[0, side === "front" || side === "rear" ? o.shearEave : o.shearGable]];
  const L = lineLength(o, side);
  const out: Array<[number, number]> = [];
  let a = 0;
  for (const op of [...openingsOf(o, s, side), { x1: L, x2: L }]) {
    const b = r3(op.x1 - a);
    // narrower piers are not counted as shear walls (h / b over 3.5)
    if (b > 0 && plateOf(o, s) / b <= 3.5 + 1e-9) out.push([r3(a), b]);
    a = Math.max(a, op.x2);
  }
  return out;
}

export const DEFAULT_HOUSE: HouseWizardInput = {
  length: 40,
  width: 28,
  stories: 2,
  plate: 9,
  roof: "rafters",
  pitch: 4,
  overhang: 1.5,
  floor: "sawn",
  opening: 6,
  shearEave: 12,
  shearGable: 12,
};

const SAWN = ["2x4", "2x6", "2x8", "2x10", "2x12"];
const HEADERS = ["4x6", "4x8", "4x10", "4x12", "6x10", "6x12", "6x14"];
const IJOIST_DEPTHS = ['9-1/2"', '11-7/8"', '14"', '16"'] as const;

/** next entry of a size ladder, or undefined at the top */
const up = <T extends string | number>(ladder: readonly T[], now: T): T | undefined => ladder[ladder.indexOf(now) + 1];

/** problems that make the wizard input unusable */
export function houseInputErrors(o: HouseWizardInput): string[] {
  const e: string[] = [];
  if (!(o.length >= 12 && o.length <= 120)) e.push("Length: 12 to 120 ft.");
  if (!(o.width >= 12 && o.width <= 48)) e.push("Width: 12 to 48 ft (one interior bearing line at mid-width).");
  if (!(o.plate >= 7 && o.plate <= 12)) e.push("Plate height: 7 to 12 ft.");
  if (!(o.pitch >= 2 && o.pitch <= 12)) e.push("Roof pitch: 2 to 12 in 12.");
  if (!(o.overhang >= 0 && o.overhang <= 4)) e.push("Overhang: 0 to 4 ft.");
  if (!(o.opening >= 0 && o.opening <= 16 && o.opening <= o.length - 8))
    e.push("Opening: 0 to 16 ft, leaving 4 ft of wall each side.");
  if (!(o.shearEave >= 3 && o.shearEave <= o.length)) e.push("Eave shear wall length: 3 ft up to the house length.");
  if (!(o.shearGable >= 3 && o.shearGable <= o.width)) e.push("Gable shear wall length: 3 ft up to the house width.");
  if (o.plate2 !== undefined && !(o.plate2 >= 7 && o.plate2 <= 12)) e.push("Second-story plate height: 7 to 12 ft.");
  const stories = Array.from({ length: o.stories }, (_, s) => s);
  // the typical opening is centered: the eave shear wall at the left end must stop short of it
  const x1 = Math.round((o.length - o.opening) / 2);
  if (o.opening > 0 && o.shearEave > x1 && stories.some((s) => !o.openings?.[s]?.front || !o.openings?.[s]?.rear))
    e.push(`Eave shear wall length: at most ${x1} ft, beside the typical opening.`);
  for (const s of stories)
    for (const side of ["front", "rear", "left", "right", "center"] as const) {
      const ops = o.openings?.[s]?.[side];
      if (!ops) continue;
      const where = `Story ${s + 1}, ${side} line:`;
      const L = lineLength(o, side);
      const sorted = [...ops].sort((a, b) => a[0] - b[0]);
      if (
        sorted.some(
          ([x, w], i) =>
            !(x >= 0 && w > 0 && x + w <= L + 1e-9) || (i > 0 && x < sorted[i - 1][0] + sorted[i - 1][1] - 1e-9),
        )
      )
        e.push(`${where} openings must lie within the ${L} ft line without overlapping.`);
      else if (side !== "center" && !segmentsOf(o, s, side).length)
        e.push(`${where} no full-height piece is left for a shear wall.`);
    }
  return e;
}

/**
 * The project with its members, levels and lateral model replaced by the generated house; project
 * information, criteria, assemblies, hardware and sheet settings are kept.
 */
export function houseWizard(base: Project, o: HouseWizardInput): Project {
  const errors = houseInputErrors(o);
  if (errors.length) throw new Error(errors.join(" "));
  const two = o.stories === 2;
  const half = o.width / 2;
  const levels = [
    { id: "L1", name: "First floor", number: 1 },
    ...(two ? [{ id: "L2", name: "Second floor", number: 2 }] : []),
    { id: "RF", name: "Roof", number: two ? 3 : 2 },
  ];
  const p: Project = {
    ...base,
    structures: [{ id: "S1", name: "Main house", levels }],
    members: [],
    lateral: undefined,
    review: [],
    slab:
      o.foundation === "crawl"
        ? base.slab
        : (base.slab ?? {
            thickness: 4,
            reinforcement: '#3 @ 18" o.c. each way at mid-depth',
            vaporRetarder: "10 mil polyethylene, lapped 12 in. and taped",
            base: "4 in. crushed rock",
            joints: "Sawcut contraction joints at 15 ft max. each way",
          }),
  };
  const stories = [
    { id: "ST1", name: "First story", height: o.plate, items: [] },
    ...(two ? [{ id: "ST2", name: "Second story", height: plateOf(o, 1), items: [] }] : []),
  ];
  const lines = stories.flatMap((s, i) => [
    { id: `LN1-${i + 1}`, name: `Line 1 (front), ${s.name}`, storyId: s.id, dir: "X" as const, trib: half, pos: 0 },
    {
      id: `LN2-${i + 1}`,
      name: `Line 2 (rear), ${s.name}`,
      storyId: s.id,
      dir: "X" as const,
      trib: half,
      pos: o.width,
    },
    {
      id: `LNA-${i + 1}`,
      name: `Line A (left), ${s.name}`,
      storyId: s.id,
      dir: "Y" as const,
      trib: o.length / 2,
      pos: 0,
    },
    {
      id: `LNB-${i + 1}`,
      name: `Line B (right), ${s.name}`,
      storyId: s.id,
      dir: "Y" as const,
      trib: o.length / 2,
      pos: o.length,
    },
  ]);
  p.lateral = {
    ...defaultLateral(p),
    enabled: true,
    Lx: o.length,
    Ly: o.width,
    ridge: "X",
    pitch: o.pitch,
    roofRise: Math.round(((half * o.pitch) / 12) * 100) / 100,
    stories,
    lines,
  };
  p.lateral.stories.forEach((s, i) => (s.items = generateWeights(p, p.lateral!, i)));

  let linkNo = 0;
  const line = (sourceId: string, support: number, label: string, x1?: number, x2?: number) => ({
    id: `wk${++linkNo}`,
    kind: "line" as const,
    sourceId,
    support,
    label,
    x1,
    x2,
    factor: 1,
  });
  const point = (sourceId: string, support: number, label: string, x: number) => ({
    id: `wk${++linkNo}`,
    kind: "point" as const,
    sourceId,
    support,
    label,
    x,
    factor: 1,
  });
  /** where each member sits in the 3D model: placed once the sizes are final (floor depth sets the upper elevations) */
  const roles = new Map<string, Role>();
  /** longest piece of footing each shear-wall footing check may take, ft */
  const hfMax = new Map<string, number>();
  /** adds a member from the standard template, with the wizard's values over it */
  const add = <K extends MemberSpec["kind"]>(
    kind: NewMemberKind,
    levelId: string,
    description: string,
    patch: Partial<Extract<MemberSpec, { kind: K }>>,
  ) => {
    const m = { ...newMemberSpec(p, kind, "S1", levelId), id: newId("wz"), description, ...patch } as MemberSpec;
    p.members.push(m);
    return m.id;
  };

  // ---------------------------------------------------------------- roof
  /** line loads the roof puts on an eave wall (side 0 front, 1 rear) and on the center wall */
  let roofOnEave: (side: 0 | 1) => Array<[string, number, string]>;
  let roofOnCenter: Array<[string, number, string]> = [];
  /** the tie of the roof framing to the plate, and the straps that carry its uplift down the walls */
  const tieDown = (sourceId: string, what: string, supports: number[]) => {
    const hw = (id: string, kind: HardwareKind) =>
      p.hardware.find((h) => h.id === id)?.id ?? p.hardware.find((h) => h.kind === kind)?.id ?? "";
    const strap = {
      deadAbove: 0,
      connector: { type: "hardware" as const, hardwareId: hw("CS16", "strap") },
      spacing: 48,
    };
    for (const support of supports)
      add<"connector">("connector", "RF", `${what}-to-plate tie for wind uplift`, {
        hardwareId: hw("H2.5A", "tie"),
        sourceId,
        support,
      });
    add<"uplift">("uplift", "RF", `Wind uplift path of the ${what.toLowerCase()}s down to the sill plate`, {
      sourceId,
      support: 0,
      levels: [
        {
          label: `${what} to the top plate`,
          deadAbove: 0,
          connector: { type: "hardware", hardwareId: hw("H2.5A", "tie") },
          spacing: 24,
        },
        ...(two ? [{ ...strap, label: "Second-story studs to the first story" }] : []),
        { ...strap, label: "First-story studs to the sill plate" },
      ],
    });
  };
  if (o.roof === "rafters") {
    const r = add<"rafter">("rafter", "RF", "Main roof rafters, ridge board, tied by the ceiling joists", {
      run: half,
      rise: o.pitch,
      overhang: o.overhang,
      ridge: "board",
      plateSeat: 5.5,
      seatCut: 1.5,
      size: half > 14 ? "2x10" : "2x8",
      tieSpacing: 24,
    });
    roles.set(r, { t: "rafter" });
    const cj = add<"ceilingJoist">("ceilingJoist", "RF", "Ceiling joists / rafter ties, lapped over the center wall", {
      spans: [half, half],
      bearing: [5.5, 3.5, 5.5],
      size: half > 14 ? "2x8" : "2x6",
      tensionFrom: r,
      heel: { nail: "16d-common", count: 8, rafterThickness: 1.5 },
    });
    roles.set(cj, { t: "ceiling" });
    roofOnEave = (side) => [
      [r, 0, "Rafters"],
      [cj, side ? 2 : 0, "Ceiling joists"],
    ];
    roofOnCenter = [[cj, 1, "Ceiling joists"]];
    tieDown(r, "Rafter", [0]);
  } else {
    const t = add<"woodTruss">("woodTruss", "RF", "Roof trusses, bearing on the eave walls", {
      span: o.width,
      pitch: o.pitch,
      overhang: o.overhang,
      bearingLen: 5.5,
    });
    roles.set(t, { t: "truss" });
    tieDown(t, "Truss", [0, 1]);
    roofOnEave = (side) => [[t, side, "Roof trusses"]];
  }
  const top = stories[stories.length - 1].id;
  add<"diaphragm">("roofDiaphragm", "RF", "Roof diaphragm, X-direction load", { storyId: top, dir: "X" });
  add<"diaphragm">("roofDiaphragm", "RF", "Roof diaphragm, Y-direction load", {
    storyId: top,
    dir: "Y",
    unblockedCase: 2,
  });

  // ---------------------------------------------------------------- stories, top down
  /** what the story above puts on [front wall, center wall, rear wall] as line loads */
  let above: Array<Array<[string, number, string]>> = [roofOnEave(0), roofOnCenter, roofOnEave(1)];
  /** stud-pack point loads of the story above on [front, center, rear]: [member, support, label, x] */
  let abovePts: Array<Array<[string, number, string, number]>> = [[], [], []];
  /** shear wall segments of the story above on each line, for the uplift carried down */
  let upperSegs: Partial<Record<LineKey, Segment[]>> = {};
  for (let s = stories.length - 1; s >= 0; s--) {
    const lv = s === 0 ? "L1" : "L2";
    const n = s + 1;
    const plate = plateOf(o, s);
    const storyName = n === 1 ? "first story" : "second story";
    const wallIds: string[] = [];
    const wallPacks: Array<Array<{ x: number; studs: number; label: string }>> = [];
    (["Front", "Center", "Rear"] as const).forEach((name, k) => {
      const exterior = k !== 1;
      const loads = above[k];
      const pts = abovePts[k];
      if (!exterior && !loads.length && !pts.length && !(two && s === 0)) {
        wallIds.push("");
        wallPacks.push([]);
        return;
      }
      const ops = openingsOf(o, s, k === 0 ? "front" : k === 1 ? "center" : "rear");
      const inside = (x: number) => ops.findIndex((op) => x > op.x1 + 1e-6 && x < op.x2 - 1e-6);
      const many = ops.length > 1;
      // a header over each opening; stud packs from above that land inside an opening bear on its header
      const headers = ops.map((op, i) => {
        const w = r3(op.x2 - op.x1);
        const what = exterior
          ? `${name} wall opening ${many ? `${i + 1} ` : ""}header`
          : `Flush beam ${many ? `${i + 1} ` : ""}over the interior bearing line opening`;
        const h = add<"beam">("header", lv, `${what}, ${storyName}`, {
          spans: [w],
          links: [
            ...loads.map(([id, sup, label]) => line(id, sup, label)),
            ...pts
              .filter(([, , , x]) => inside(x) === i)
              .map(([id, sup, label, x]) => point(id, sup, label, r3(x - op.x1))),
          ],
          // interior line: LVL flush beam in the floor depth; exterior: sawn header
          material: exterior
            ? { kind: "sawn", species: "DF-L", grade: "No.2", size: w > 8 ? "6x12" : w > 5 ? "4x10" : "4x8", plies: 1 }
            : { kind: "scl", product: "LVL 2.0E", plies: 3, plyWidth: 1.75, d: 11.875 },
          deflection: { preset: two && s === 0 ? "floor" : "roof-nonplaster" },
        });
        roles.set(h, { t: "header", s, k, x1: op.x1, x2: op.x2 });
        return h;
      });
      // stud packs: both jambs of each opening, and under the stud packs above that miss them
      const packs = ops.flatMap((op, i) =>
        (["left", "right"] as const).map((side) => ({
          x: side === "left" ? op.x1 : op.x2,
          studs: 2,
          label: `Jack + king studs, opening ${many ? `${i + 1} ` : ""}${side}`,
        })),
      );
      for (const [, , , x] of pts)
        if (inside(x) < 0 && !packs.some((pk) => Math.abs(pk.x - x) <= 1))
          packs.push({ x, studs: 2, label: `Stud pack under the stud pack above at ${x} ft` });
      packs.sort((a, b) => a.x - b.x);
      // line loads on the full-height wall between the openings
      const pieces: Array<[number, number]> = [];
      let a = 0;
      for (const op of [...ops, { x1: o.length, x2: o.length }]) {
        if (op.x1 > a + 1e-6) pieces.push([a, op.x1]);
        a = Math.max(a, op.x2);
      }
      const wall = add<"wall">(
        "wall",
        lv,
        exterior ? `${name} exterior bearing wall, ${storyName}` : `Interior bearing wall at mid-width, ${storyName}`,
        {
          length: o.length,
          plateHeight: plate,
          size: exterior ? (o.studs ?? "2x6") : "2x4",
          self: {
            assemblyId:
              p.assemblies.find((a) => a.id === (exterior ? "WD1" : "WD2"))?.id ??
              p.assemblies.find((a) => a.kind === "wall")?.id,
          },
          wind: exterior ? { mode: "computed", zone: 4 } : { mode: "none" },
          links: [
            ...loads.flatMap(([id, sup, label]) =>
              ops.length ? pieces.map(([x1, x2]) => line(id, sup, label, x1, x2)) : [line(id, sup, label)],
            ),
            ...headers.flatMap((h, i) => [point(h, 0, "Header", ops[i].x1), point(h, 1, "Header", ops[i].x2)]),
            ...pts.filter(([, , , x]) => inside(x) < 0).map(([id, sup, label, x]) => point(id, sup, label, x)),
          ],
          packs,
          openings: ops.map((op, i) => ({ label: many ? `Opening ${i + 1}` : "Typical opening", ...op, kings: 1 })),
        },
      );
      roles.set(wall, { t: "wall", s, k });
      wallIds.push(wall);
      wallPacks.push(packs);
    });

    // shear walls: the full-height segments of each line
    const segs: Partial<Record<LineKey, Segment[]>> = {};
    for (const [ln, side, name, wallIndex] of LINES) {
      const loads = wallIndex >= 0 ? above[wallIndex] : [];
      const list = segmentsOf(o, s, side);
      segs[ln] = list.map(([x, b], j) => {
        const label = `${name} shear wall${list.length > 1 ? `, segment ${j + 1}` : ""}, ${storyName}`;
        // shortcut: the chord uplift above is carried by the segment below it overlaps most (stacked ends assumed)
        const up = (upperSegs[ln] ?? [])
          .map((u) => ({ u, ov: Math.min(u.x + u.b, x + b) - Math.max(u.x, x) }))
          .filter((q) => q.ov > 0)
          .sort((q1, q2) => q2.ov - q1.ov)[0]?.u;
        const id = add<"shearWall">("shearWall", lv, label, {
          lineId: `${ln}-${n}`,
          b,
          h: plate,
          x,
          stud: { species: "DF-L", grade: "No.2", size: o.studs ?? "2x6", spacing: 16 },
          endPost: { size: o.studs ?? "2x6", plies: 2, holeDia: 0.75 },
          sillSize: o.studs ?? "2x6",
          self: {
            assemblyId: p.assemblies.find((a) => a.id === "WD1")?.id ?? p.assemblies.find((a) => a.kind === "wall")?.id,
          },
          links: [
            ...loads.map(([id, sup, l]) => line(id, sup, l)),
            // a gable line has no bearing wall: the gable shear wall above stands on this one, over their overlap
            ...(wallIndex < 0
              ? (upperSegs[ln] ?? [])
                  .filter((u) => Math.min(u.x + u.b, x + b) > Math.max(u.x, x))
                  .map((u) =>
                    line(u.id, 0, "Shear wall above", r3(Math.max(u.x, x) - x), r3(Math.min(u.x + u.b, x + b) - x)),
                  )
              : []),
          ],
          upliftFrom: up?.id,
          // upper story: sole plate on the floor framing; first story: 5/8 in. anchor bolts in the slab edge / stem wall
          sill:
            s > 0
              ? { type: "framing", d: 0.625, spacing: 48, embed: 7, edge: 1.75 }
              : { type: "cast-in", d: 0.625, spacing: 48, embed: 7, edge: 1.75 },
        });
        roles.set(id, { t: "shear", s, ln, x, b });
        if (s > 0)
          add<"transfer">("transfer", lv, `${label}: sole plate to the floor framing`, {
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
            spacing: 6,
          });
        return { id, x, b };
      });
    }
    upperSegs = segs;

    if (s > 0) {
      // the floor under this story bears on the walls of the story below
      const fj = floorJoists(lv, "Second-floor");
      add<"diaphragm">("floorDiaphragm", lv, "Second-floor diaphragm, X-direction load", {
        storyId: stories[s - 1].id,
        dir: "X",
      });
      add<"diaphragm">("floorDiaphragm", lv, "Second-floor diaphragm, Y-direction load", {
        storyId: stories[s - 1].id,
        dir: "Y",
        unblockedCase: 2,
      });
      above = [0, 1, 2].map((k) => [
        ...(wallIds[k] ? ([[wallIds[k], 0, "Bearing wall above"]] as Array<[string, number, string]>) : []),
        [fj, k, "Floor joists"],
      ]);
      // the stud packs of the walls above land on the walls below (on a header where over an opening)
      abovePts = [0, 1, 2].map((k): Array<[string, number, string, number]> =>
        wallPacks[k].map((pk, i) => [wallIds[k], i + 1, "Stud pack above", pk.x]),
      );
    } else {
      foundation(wallIds, wallPacks, segs);
    }
  }

  /** floor joists across the width, continuous over the mid-width support */
  function floorJoists(lv: string, what: string) {
    const fj =
      o.floor === "ijoist"
        ? add<"ijoist">("ijoist", lv, `${what} I-joists, continuous over the mid-width support`, {
            spans: [half, half],
            bearing: [1.75, 3.5, 1.75],
            depth: half > 16 ? '14"' : '11-7/8"',
          })
        : add<"joist">("joist", lv, `${what} joists, lapped over the mid-width support`, {
            spans: [half, half],
            bearing: [1.5, 3.5, 1.5],
            size: half > 14 ? "2x12" : "2x10",
          });
    roles.set(fj, { t: "floor", s: lv === "L1" ? 0 : 1 });
    return fj;
  }

  /**
   * footings under the first story: continuous footings on the four perimeter lines (stem walls over
   * a crawl space), a shear-wall footing check under each first-story shear wall segment, and for a
   * crawl space the first-floor joists on girders at mid-width, on posts and pads
   */
  function foundation(
    wallIds: string[],
    wallPacks: Array<Array<{ x: number }>>,
    segs: Partial<Record<LineKey, Segment[]>>,
  ) {
    const crawl = o.foundation === "crawl";
    const stem = crawl ? { stem: { width: 8, height: STEM_H } } : {};
    const fj = crawl ? floorJoists("L1", "First-floor") : "";
    // girders at mid-width in equal simple spans between posts, ends on the gable footings
    const nG = Math.ceil(o.length / 14);
    const span = r3(o.length / nG);
    const girders = crawl
      ? Array.from({ length: nG }, (_, i) => {
          const g = add<"beam">(
            "beam",
            "L1",
            `Crawl-space girder ${i + 1} of ${nG} at mid-width, flush with the joists`,
            {
              spans: [span],
              links: [
                line(fj, 1, "First-floor joists"),
                ...(wallIds[1] ? [line(wallIds[1], 0, "Bearing wall above")] : []),
                // stud packs of the bearing wall above (flush-beam jambs) within this span
                ...wallPacks[1].flatMap((pk, j) =>
                  pk.x >= i * span - 1e-6 && (pk.x < (i + 1) * span - 1e-6 || i === nG - 1)
                    ? [point(wallIds[1], j + 1, "Stud pack above", r3(pk.x - i * span))]
                    : [],
                ),
              ],
              material: { kind: "scl", product: "LVL 2.0E", plies: 3, plyWidth: 1.75, d: 11.875 },
              // on the 5-1/2 in. face of the posts and in the stem-wall pockets
              bearing: [5.5, 5.5],
              deflection: { preset: "floor" },
            },
          );
          roles.set(g, { t: "girder", x1: r3(i * span), x2: r3((i + 1) * span) });
          return g;
        })
      : [];
    girders.slice(1).forEach((g, i) => {
      const x = r3((i + 1) * span);
      const post = add<"post">("post", "L1", `Crawl-space post under the girders at ${x} ft`, {
        material: { kind: "sawn", species: "DF-L", grade: "No.2", size: "4x6", plies: 1 },
        height: POST_H,
        bearing: { on: "concrete" },
        links: [point(girders[i], 1, "Girder", 0), point(g, 0, "Girder", 0)],
      });
      roles.set(post, { t: "post", x });
      const pad = add<"footing">("pad", "L1", `Pad footing under the crawl-space post at ${x} ft`, {
        c1: 3.5,
        c2: 5.5,
        stories: o.stories,
        frost: false,
        links: [point(post, 0, "Post", 0)],
      });
      roles.set(pad, { t: "pad", x });
    });
    // girder ends in pockets of the gable stem walls, on pads (a point load the strip footing alone would not spread)
    if (crawl)
      ([0, o.length] as const).forEach((x, e) => {
        const pad = add<"footing">("pad", "L1", `Pad footing under the girder pocket at ${x} ft`, {
          c1: 8,
          c2: 8,
          stories: o.stories,
          frost: true,
          links: [e ? point(girders[nG - 1], 1, "Girder", 0) : point(girders[0], 0, "Girder", 0)],
        });
        roles.set(pad, { t: "pad", x, end: true });
      });
    (["Front", "Interior", "Rear"] as const).forEach((name, k) => {
      if (!wallIds[k] || (crawl && k === 1)) return;
      const ft = add<"footing">("footing", "L1", `${name} continuous footing${crawl ? " and stem wall" : ""}`, {
        stories: o.stories,
        ...stem,
        links: [
          line(wallIds[k], 0, "Bearing wall"),
          ...wallPacks[k].map((pk, i) => point(wallIds[k], i + 1, "Stud pack", pk.x)),
          ...(crawl ? [line(fj, k, "First-floor joists")] : []),
        ],
      });
      roles.set(ft, { t: "footing", k });
    });
    // gable lines: continuous footing under the shear walls (and the girder ends over a crawl space)
    (["LNA", "LNB"] as const).forEach((ln) => {
      const ft = add<"footing">(
        "footing",
        "L1",
        `${ln === "LNA" ? "Left" : "Right"} gable continuous footing${crawl ? " and stem wall" : ""}`,
        {
          stories: o.stories,
          ...stem,
          links: [...(segs[ln] ?? []).map((sg) => line(sg.id, 0, "Shear wall", sg.x, r3(sg.x + sg.b)))],
        },
      );
      roles.set(ft, { t: "gableFooting", ln });
    });
    // each first-story shear wall: its piece of footing checked for overturning, sliding and hold-down
    // uplift; 1 ft past each end to start, lengthened by the sizer up to half-way to the next segment
    for (const [ln, , name] of LINES) {
      const list = [...(segs[ln] ?? [])].sort((a, b) => a.x - b.x);
      const L = ln === "LN1" || ln === "LN2" ? o.length : o.width;
      list.forEach((sg, i) => {
        const lo = i ? r3((list[i - 1].x + list[i - 1].b + sg.x) / 2) : 0;
        const hi = i < list.length - 1 ? r3((sg.x + sg.b + list[i + 1].x) / 2) : L;
        const hf = add<"holdownFooting">("holdownFooting", "L1", `${name} shear wall footing at ${sg.x} ft`, {
          sourceId: sg.id,
          Lf: r3(Math.min(sg.b + 2, hi - lo)),
          B: 1.25,
          h: 12,
          depth: 18,
          ...stem,
          longitudinal: { size: "#4", top: 2, bottom: 2 },
        });
        roles.set(hf, { t: "hf", ln, x: sg.x, b: sg.b, lo, hi });
        hfMax.set(hf, r3(hi - lo));
      });
    }
  }

  // roof load path on top first, foundation last: the order the sheets print in
  return placed(matched(sized(p, hfMax, roles), roles), o, roles);
}

type LineKey = "LN1" | "LN2" | "LNA" | "LNB";
interface Segment {
  id: string;
  x: number;
  b: number;
}
/** wall lines: key, side, name, index of the bearing wall on the line (-1: gable, no bearing wall) */
const LINES = [
  ["LN1", "front", "Front", 0],
  ["LN2", "rear", "Rear", 2],
  ["LNA", "left", "Left gable", -1],
  ["LNB", "right", "Right gable", -1],
] as const;

type Role =
  | { t: "rafter" | "ceiling" | "truss" }
  | { t: "floor"; s: number }
  | { t: "wall"; s: number; k: number }
  | { t: "header"; s: number; k: number; x1: number; x2: number }
  | { t: "shear"; s: number; ln: LineKey; x: number; b: number }
  | { t: "footing"; k: number }
  | { t: "gableFooting"; ln: "LNA" | "LNB" }
  | { t: "hf"; ln: LineKey; x: number; b: number; lo: number; hi: number }
  | { t: "girder"; x1: number; x2: number }
  | { t: "post"; x: number }
  | { t: "pad"; x: number; end?: boolean };

const IN = 1 / 12;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** crawl space: stem wall height from the top of footing to the sill, in; post height, pad to girder, ft */
const STEM_H = 24;
const POST_H = 2;
/** actual depth of a sawn size or an I-joist depth, in */
const depthIn = (size: string) => {
  const sawn = size.match(/^(\d+)x(\d+)$/);
  if (sawn) return Number(sawn[2]) - (Number(sawn[1]) >= 5 || Number(sawn[2]) <= 6 ? 0.5 : 0.75);
  return parseFloat(size.replace("-1/2", ".5").replace("-7/8", ".875"));
};
const joistDepth = (m?: MemberSpec) =>
  m?.kind === "joist" ? depthIn(m.size) : m?.kind === "ijoist" ? depthIn(m.depth) : 0;

/**
 * a shear-wall footing piece is the continuous footing of its line made larger where needed: at
 * least as wide and deep as that footing, so the plan and the calculations agree
 */
function matched(p: Project, roles: Map<string, Role>): Project {
  const lineOf = (r?: Role): LineKey | undefined =>
    r?.t === "footing"
      ? r.k === 0
        ? "LN1"
        : r.k === 2
          ? "LN2"
          : undefined
      : r?.t === "gableFooting"
        ? r.ln
        : undefined;
  const strip = new Map<LineKey, { B: number; h: number }>();
  for (const m of p.members) {
    const ln = lineOf(roles.get(m.id));
    if (ln && m.kind === "footing") strip.set(ln, { B: m.B, h: m.h });
  }
  return {
    ...p,
    members: p.members.map((m): MemberSpec => {
      const r = roles.get(m.id);
      const f = r?.t === "hf" ? strip.get(r.ln) : undefined;
      return f && m.kind === "holdownFooting" ? { ...m, B: Math.max(m.B, f.B), h: Math.max(m.h, f.h) } : m;
    }),
  };
}

/**
 * plan locations for the 3D model, from the final sizes: X along the ridge (length), Y across;
 * wall centrelines on the front (Y = 0), center (Y = width / 2) and rear (Y = width) lines; first
 * story on the slab or the first floor (Z = 0), second story on the subfloor; roof framing seated on
 * the top plates; over a crawl space the girders flush with the joists, posts and footings below
 */
function placed(p: Project, o: HouseWizardInput, roles: Map<string, Role>): Project {
  const half = o.width / 2;
  const ys = [0, half, o.width];
  const floorOf = (s: number) =>
    p.members.find((m) => {
      const r = roles.get(m.id);
      return r?.t === "floor" && r.s === s;
    });
  const fd1 = joistDepth(floorOf(0));
  const fd2 = joistDepth(floorOf(1));
  const base = (s: number) => (s === 0 ? 0 : r3(o.plate + (fd2 + 0.75) * IN));
  const wallTop = r3(base(o.stories - 1) + plateOf(o, o.stories - 1));
  const rise = r3((half * o.pitch) / 12);
  const area = { x1: 0, y1: 0, x2: o.length, y2: o.width, dir: "Y" as const };
  // top of the footings: on the slab, or under the sill, rim and stem wall of a crawl space
  const ftgTop = o.foundation === "crawl" ? r3(-(0.75 + fd1 + 1.5 + STEM_H) * IN) : 0;
  const girder = p.members.find((m) => roles.get(m.id)?.t === "girder");
  const girderBottom =
    girder?.kind === "beam" ? r3(-(0.75 + (girder.material.kind === "scl" ? girder.material.d : 11.25)) * IN) : 0;
  const lineAt = (ln: LineKey, a: number, b: number, z: number) =>
    ln === "LN1" || ln === "LN2"
      ? { x1: a, y1: ln === "LN1" ? 0 : o.width, x2: b, y2: ln === "LN1" ? 0 : o.width, z }
      : { x1: ln === "LNA" ? 0 : o.length, y1: a, x2: ln === "LNA" ? 0 : o.length, y2: b, z };
  return {
    ...p,
    members: p.members.map((m): MemberSpec => {
      const r = roles.get(m.id);
      if (!r) return m;
      let plan: MemberSpec["plan"];
      if (r.t === "rafter" && m.kind === "rafter") plan = { ...area, z: r3(wallTop + depthIn(m.size) * IN), rise };
      // ceiling joists beside the rafters, not in their plane
      else if (r.t === "ceiling" && m.kind === "ceilingJoist")
        plan = { ...area, x1: 0.125, z: r3(wallTop + depthIn(m.size) * IN) };
      else if (r.t === "truss") plan = { ...area, z: wallTop, rise };
      else if (r.t === "floor") plan = { ...area, z: r.s === 0 ? r3(-0.75 * IN) : r3(o.plate + fd2 * IN) };
      else if (r.t === "wall") plan = { x1: 0, y1: ys[r.k], x2: o.length, y2: ys[r.k], z: base(r.s) };
      else if (r.t === "header")
        // header tight under the double top plate
        plan = { x1: r.x1, y1: ys[r.k], x2: r.x2, y2: ys[r.k], z: r3(base(r.s) + plateOf(o, r.s) - 3 * IN) };
      else if (r.t === "shear") plan = lineAt(r.ln, r.x, r3(r.x + r.b), base(r.s));
      else if (r.t === "footing") plan = { x1: 0, y1: ys[r.k], x2: o.length, y2: ys[r.k], z: ftgTop };
      else if (r.t === "gableFooting") plan = lineAt(r.ln, 0, o.width, ftgTop);
      else if (r.t === "hf" && m.kind === "holdownFooting") {
        // the piece centred on the wall, kept within its share of the line
        const x1 = Math.min(Math.max(r.lo, r.x - (m.Lf - r.b) / 2), r.hi - m.Lf);
        plan = lineAt(r.ln, r3(Math.max(r.lo, x1)), r3(Math.min(r.hi, x1 + m.Lf)), ftgTop);
      } else if (r.t === "girder") plan = { x1: r.x1, y1: half, x2: r.x2, y2: half, z: r3(-0.75 * IN) };
      else if (r.t === "post" || (r.t === "pad" && !r.end)) plan = { x1: r.x, y1: half, z: r3(girderBottom - POST_H) };
      else if (r.t === "pad") plan = { x1: r.x, y1: half, z: ftgTop };
      return plan ? { ...m, plan } : m;
    }),
  };
}

const SILL_SPACINGS = [48, 32, 24, 16, 12];
const EDGE_NAILING = [6, 4, 3, 2];
const NAIL_SPACINGS = [6, 4, 3, 2];
/** posts by capacity: 4x dimension lumber No.2, then timbers No.1 (No.2 timbers have a lower F_c than 4x No.2) */
const POSTS: Array<[string, "No.1" | "No.2"]> = [
  ["4x4", "No.2"],
  ["4x6", "No.2"],
  ["6x6", "No.1"],
  ["6x8", "No.1"],
  ["8x8", "No.1"],
];
/** longest bearing the sizer gives a beam, in: three jack studs under a header, the 5-1/2 in. post face under a girder */
const bearingMax = (m: MemberSpec) => (m.kind === "beam" && m.role === "header" ? 4.5 : 5.5);
/** LVL girders by capacity: [plies, depth in] */
const SCL: Array<[number, number]> = [
  [2, 9.25],
  [2, 11.875],
  [3, 11.875],
  [2, 14],
  [3, 14],
  [3, 16],
  [4, 16],
  [3, 18],
  [4, 18],
];

/** the next stronger tie or strap of the hardware list; the same one when it is the strongest */
function stronger(p: Project, id: string): string {
  const cap = (h: HardwareItem) => (h.kind === "tie" ? h.uplift : h.tension) ?? 0;
  const now = p.hardware.find((h) => h.id === id);
  const more = p.hardware
    .filter((h) => now && h.kind === now.kind && cap(h) > cap(now))
    .sort((a, b) => cap(a) - cap(b));
  return more[0]?.id ?? id;
}

/**
 * raises the members whose checks fail, one step per round, by the check that fails: a size up
 * its ladder (the lightest passing size where the check names one), closer sill anchors, closer
 * edge nailing, sheathing both faces, a stronger tie or strap, closer transfer nails, more chord splice nails, a wider footing, one
 * footing under two shear walls of a line
 */
function sized(p: Project, hfMax: Map<string, number>, roles: Map<string, Role>): Project {
  for (let pass = 0; pass < 24; pass++) {
    const d = designProject(p);
    let changed = false;
    p = {
      ...p,
      members: p.members.map((m): MemberSpec => {
        const r = d.outcomes.get(m.id)?.result;
        if (!r || r.pass) return m;
        const failing = r.checks.filter((c) => !c.pass).map((c) => c.name);
        const fails = (re: RegExp) => failing.some((n) => re.test(n));
        const light = r.alternatives?.lightest;
        let next: MemberSpec = m;
        // a wall whose only failures are stud packs or king studs: more studs there, not bigger studs everywhere
        const packOf = (nm: string) =>
          m.kind === "wall" ? m.packs.findIndex((pk) => nm.startsWith(`${pk.label} —`)) : -1;
        const kingOf = (nm: string) =>
          m.kind === "wall" ? m.openings.findIndex((op) => nm.startsWith(`King studs, ${op.label} —`)) : -1;
        const local =
          m.kind === "wall" && failing.length > 0 && failing.every((nm) => packOf(nm) >= 0 || kingOf(nm) >= 0);
        if (
          m.kind === "wall" &&
          local &&
          failing.every((nm) => (packOf(nm) >= 0 ? m.packs[packOf(nm)].studs < 4 : m.openings[kingOf(nm)].kings < 3))
        ) {
          const packs = new Set(failing.map(packOf));
          const kings = new Set(failing.map(kingOf));
          next = {
            ...m,
            packs: m.packs.map((pk, i) => (packs.has(i) ? { ...pk, studs: pk.studs + 1 } : pk)),
            openings: m.openings.map((op, i) => (kings.has(i) ? { ...op, kings: op.kings + 1 } : op)),
          };
        } else if (m.kind === "wall" && m.grade === "Stud") {
          // No.2 studs before a deeper stud
          next = { ...m, grade: "No.2" };
        } else if (m.kind === "joist" || m.kind === "rafter" || m.kind === "ceilingJoist" || m.kind === "wall") {
          const size = (light && SAWN.includes(light) ? light : undefined) ?? up(SAWN, m.size);
          if (size) next = { ...m, size };
        } else if (m.kind === "beam" && fails(/^Bearing at support/) && m.bearing.some((b) => b < bearingMax(m))) {
          // a longer bearing (another jack stud; the post face) before a bigger member
          next = { ...m, bearing: m.bearing.map((b) => Math.min(b + 1.5, bearingMax(m))) };
        } else if (m.kind === "beam" && m.material.kind === "sawn") {
          const size = up(HEADERS, m.material.size);
          if (size) next = { ...m, material: { ...m.material, size } };
        } else if (m.kind === "beam" && m.material.kind === "scl") {
          const { plies, d } = m.material;
          const nxt = SCL[SCL.findIndex(([n, dd]) => n === plies && dd === d) + 1];
          if (nxt) next = { ...m, material: { ...m.material, plies: nxt[0], d: nxt[1] } };
        } else if (m.kind === "post" && m.material.kind === "sawn") {
          const mat = m.material;
          const nxt = POSTS[POSTS.findIndex(([size]) => size === mat.size) + 1];
          if (nxt) next = { ...m, material: { ...mat, size: nxt[0], grade: nxt[1] } };
        } else if (m.kind === "footing" && m.type === "pad") {
          // the check that fails says what to change: bars, depth or plan size
          const bars = m.rebar ?? { size: "#4", count: 3 };
          if (fails(/reinforcement|A_s|Bar spacing|Flexure/) && (bars.count ?? 3) < 12)
            next = { ...m, rebar: { ...bars, count: (bars.count ?? 3) + 1 } };
          else if (fails(/shear|punching/i) && m.h < 24) next = { ...m, h: m.h + 2 };
          else if (m.B < 8) next = { ...m, B: m.B + 0.5, L: (m.L ?? m.B) + 0.5 };
        } else if (m.kind === "woodTruss") {
          const k = fails(/^Top chord/) ? "tc" : fails(/^Bottom chord/) ? "bc" : fails(/web/i) ? "web" : undefined;
          const size = k && up(SAWN, m[k].size);
          if (fails(/^Slenderness|^Web compression/) && m.webBracing !== "midpoint")
            next = { ...m, webBracing: "midpoint" };
          else if (k && size) next = { ...m, [k]: { ...m[k], size } };
        } else if (m.kind === "ijoist") {
          const depth = up(IJOIST_DEPTHS, m.depth);
          if (depth) next = { ...m, depth };
        } else if (
          m.kind === "holdownFooting" &&
          fails(/uplift, (top bars|plain)/) &&
          (m.h < 24 || (m.longitudinal && m.longitudinal.top < 4))
        ) {
          // flexure under the hold-down: depth first (weight and lever arm), then top bars, then width (weight)
          next =
            m.h < 24
              ? { ...m, h: m.h + 6 }
              : { ...m, longitudinal: { ...m.longitudinal!, top: m.longitudinal!.top + 1 } };
        } else if (
          m.kind === "holdownFooting" &&
          fails(/^(Overturning|Soil bearing|Sliding|Hold-down uplift)/) &&
          m.Lf < (hfMax.get(m.id) ?? 0) - 1e-6
        ) {
          // overturning, bearing, sliding: a longer piece of the continuous footing first (weight and lever arm)
          next = { ...m, Lf: r3(Math.min(m.Lf + 4, hfMax.get(m.id)!)) };
        } else if (m.kind === "footing" && m.type === "strip")
          // under uplift deeper as well as wider: its weight holds the wall down
          next = {
            ...m,
            B: Math.min(m.B + 0.25, 4),
            ...(fails(/^Uplift/) && m.h < 24 ? { h: m.h + 2, depth: m.depth + 2 } : {}),
          };
        else if (m.kind === "holdownFooting" && m.B < 6) next = { ...m, B: m.B + 0.5 };
        else if (m.kind === "shearWall") {
          const sp = up(SILL_SPACINGS, m.sill.spacing);
          const en = up(EDGE_NAILING, m.sides[0].spacing);
          // next stronger hold-down of the hardware list
          const hds = p.hardware
            .filter((h) => h.kind === "holdown" && (h.tension ?? 0) > 0)
            .sort((a, b) => (a.tension ?? 0) - (b.tension ?? 0));
          const now = p.hardware.find((h) => h.id === m.holdownId)?.tension ?? 0;
          const hd = hds.find((h) => (h.tension ?? 0) > now);
          // a hold-down that does not fit the post: a thicker post first (one more ply), not a bigger hold-down
          if (fails(/post size not listed/) && m.endPost.plies < 5)
            next = { ...m, endPost: { ...m.endPost, plies: m.endPost.plies + 1 } };
          else if (fails(/^Hold-down /) && !fails(/post size not listed/) && hd) next = { ...m, holdownId: hd.id };
          // end post crushing the sill: more bearing area, then a DF-L sill (F_c⊥ 625 psi)
          else if (fails(/^End post bearing/) && m.endPost.plies < 5)
            next = { ...m, endPost: { ...m.endPost, plies: m.endPost.plies + 1 } };
          else if (fails(/^End post bearing/) && (m.sillSpecies ?? "HF") !== "DF-L" && (m.sillSpecies ?? "HF") !== "SP")
            next = { ...m, sillSpecies: "DF-L" };
          // a built-up end post one ply wider keeps the wall's stud size
          else if (fails(/^End post/) && m.endPost.plies < 5)
            next = { ...m, endPost: { ...m.endPost, plies: m.endPost.plies + 1 } };
          else if (fails(/^End post/) && m.stud.grade === "No.2") next = { ...m, stud: { ...m.stud, grade: "No.1" } };
          else if (fails(/^Sill anchor/) && sp) next = { ...m, sill: { ...m.sill, spacing: sp } };
          else if (fails(/shear|drift|deflection/i) && !fails(/^Sill anchor/))
            next = en
              ? { ...m, sides: m.sides.map((x) => ({ ...x, spacing: en })) }
              : m.sides.length === 1
                ? { ...m, sides: [m.sides[0], m.sides[0]] }
                : m;
        } else if (m.kind === "connector") next = { ...m, hardwareId: stronger(p, m.hardwareId) };
        else if (m.kind === "uplift")
          next = {
            ...m,
            levels: m.levels.map((l) =>
              l.connector.type === "hardware" && failing.some((n) => n.startsWith(`${l.label}:`))
                ? { ...l, connector: { ...l.connector, hardwareId: stronger(p, l.connector.hardwareId) } }
                : l,
            ),
          };
        else if (m.kind === "transfer" && m.connector.type === "nails") {
          const sp = up(NAIL_SPACINGS, m.spacing);
          if (sp) next = { ...m, spacing: sp };
          else if (m.connector.rows < 3)
            next = { ...m, spacing: 6, connector: { ...m.connector, rows: m.connector.rows + 1 } };
        } else if (m.kind === "diaphragm" && fails(/splice/i) && m.chord.splice.nails < 32)
          next = { ...m, chord: { ...m.chord, splice: { ...m.chord.splice, nails: m.chord.splice.nails + 4 } } };
        else if (m.kind === "diaphragm" && fails(/shear|deflection/i) && !m.blocked) next = { ...m, blocked: true };
        changed ||= JSON.stringify(next) !== JSON.stringify(m);
        return next;
      }),
    };
    // a shear-wall footing still too light at 4 ft wide: one length of footing with the next wall of its line
    const joined = joinFootings(p, d, hfMax, roles);
    if (joined) {
      p = joined;
      continue;
    }
    // one sheathing and nailing per wall line (the tightest any segment needs), as scheduled
    const tightest = new Map<string, ShearSides>();
    for (const m of p.members)
      if (m.kind === "shearWall") {
        const t = tightest.get(m.lineId);
        if (!t || m.sides.length > t.length || (m.sides.length === t.length && m.sides[0].spacing < t[0].spacing))
          tightest.set(m.lineId, m.sides);
      }
    p = {
      ...p,
      members: p.members.map((m): MemberSpec => {
        const t = m.kind === "shearWall" ? tightest.get(m.lineId) : undefined;
        if (!t || m.kind !== "shearWall" || JSON.stringify(t) === JSON.stringify(m.sides)) return m;
        changed = true;
        return { ...m, sides: t };
      }),
    };
    if (!changed) break;
  }
  return p;
}

function joinFootings(
  p: Project,
  d: ReturnType<typeof designProject>,
  hfMax: Map<string, number>,
  roles: Map<string, Role>,
): Project | undefined {
  const role = (id: string) => {
    const r = roles.get(id);
    return r?.t === "hf" ? r : undefined;
  };
  const hfs = p.members.filter((m) => m.kind === "holdownFooting");
  for (const m of hfs) {
    const r = d.outcomes.get(m.id)?.result;
    const me = role(m.id);
    if (!me || !r || m.B < 4 || r.checks.every((c) => c.pass || !/^(Overturning|Soil bearing)/.test(c.name))) continue;
    const gap = (id: string) => {
      const o = role(id)!;
      return Math.min(Math.abs(o.lo - me.hi), Math.abs(me.lo - o.hi));
    };
    const next = hfs.filter((x) => x !== m && role(x.id)?.ln === me.ln).sort((x, y) => gap(x.id) - gap(y.id))[0];
    if (!next) continue;
    const other = role(next.id)!;
    const [lo, hi] = [Math.min(me.lo, other.lo), Math.max(me.hi, other.hi)];
    const x = Math.min(me.x, other.x);
    roles.set(m.id, { ...me, lo, hi, x, b: r3(Math.max(me.x + me.b, other.x + other.b) - x) });
    hfMax.set(m.id, r3(hi - lo));
    return {
      ...p,
      members: p.members
        .filter((q) => q !== next)
        .map((q) =>
          q === m
            ? {
                ...m,
                description: m.description.replace(/footing at .*/, `footing at ${me.x} and ${other.x} ft`),
                alsoIds: [...(m.alsoIds ?? []), next.sourceId, ...(next.alsoIds ?? [])],
                Lf: r3(hi - lo),
                B: 2,
              }
            : q,
        ),
    };
  }
  return undefined;
}

type ShearSides = Extract<MemberSpec, { kind: "shearWall" }>["sides"];
