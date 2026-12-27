/**
 * Example: a one-story reinforced concrete building, 40 ft × 24 ft, 2 × 2 bays, for comparison with STAAD.Pro
 * (.std export): one-way roof-deck slab on concrete beams cast with concrete columns, on pad footings.
 *
 * Gravity frame: the walls that resist wind and seismic are not a part of the example.
 * Plan origin: southwest corner; X east, Y north; Z = 0 at the top of the footings.
 */

import { newProject } from "@/engine/project/example";
import type { Project } from "@/engine/project/schema";
import { reconnect } from "./modelFollow";
import { storyLevels } from "./modelGroup";
import { IN, Sketch, target } from "./sampleTools";

const [X, Y] = [
  [0, 20, 40],
  [0, 12, 24],
];
const SLAB = 6;

export function rccBuildingProject(): Project {
  const p = newProject("One-Story Concrete Building");
  p.info = {
    ...p.info,
    address: "100 Example Street, Example City, CA",
    jobRef: "HC-0004",
    client: "Example Owner",
    jurisdiction: "City of Example",
    date: "2026-12-27",
  };
  p.criteria = {
    ...p.criteria,
    soil: { ...p.criteria.soil, bearing: 2000, source: "Presumptive, CBC Table 1806.2, Class 4", class: "4" },
    concrete: { ...p.criteria.concrete, fc: 4000, fy: 60000 },
  };
  p.structures = [
    {
      id: "S1",
      name: "Concrete building",
      levels: storyLevels([12]).map((l, i) => ({ ...l, id: `L${i}`, name: ["Ground", "Roof deck"][i] })),
    },
  ];
  p.grids = [
    ...X.map((x, i) => ({ name: `${i + 1}`, x1: x, y1: -4, x2: x, y2: 28 })),
    ...Y.map((y, i) => ({ name: "ABC"[i], x1: -4, y1: y, x2: 44, y2: y })),
  ];
  p.framingPlans = true;
  p.frameReport = true;
  p.rigidConcrete = true;
  const s = new Sketch(p);
  const [BASE, ROOF] = [0, 1];
  const columns = (xs: number[], ys: number[]) => xs.flatMap((x) => ys.map((y) => ({ a: [x, y] as [number, number] })));

  s.draw<"concreteSlab">(
    "concreteSlab",
    ROOF,
    [target([0, 0, 40, 24])],
    "Roof-deck slab, one-way, continuous over grid B",
    {
      ...{ h: SLAB, spans: [12, 12], live: { psf: 40 }, dead: { psf: 20 } },
      bottom: { size: "#4", spacing: 12 },
      top: { size: "#4", spacing: 12 },
    },
    { dir: "Y" },
  );
  // the bars that "Design reinforcement" gives (tests/rccBuilding.test.ts)
  const beam = (
    at: [number, number, number, number],
    spans: number[],
    what: string,
    [bottom, top]: [number, number],
    h: number,
  ) =>
    s.draw<"concreteBeam">(
      "concreteBeam",
      ROOF,
      [target(at)],
      what,
      {
        ...{ b: 12, h, spans, support: 14 },
        bottom: { size: "#6", count: bottom },
        top: { size: "#6", count: top },
        stirrup: { size: "#3", end: h === 20 ? 8 : 6, rest: h === 20 ? 8 : 6 },
        deflection: { preset: "floor" },
      },
      { offset: -SLAB * IN },
    );
  beam([0, 12, 40, 12], [20, 20], "Center beam on grid B, under the slab", [2, 4], 20);
  for (const [y, grid] of [
    [0, "A"],
    [24, "C"],
  ] as const)
    beam([0, y, 40, y], [20, 20], `Edge beam on grid ${grid}`, [2, 2], 20);
  X.forEach((x, i) => beam([x, 0, x, 24], [12, 12], `Tie beam on grid ${i + 1}`, [2, 2], 16));
  const footed = (xs: number[], ys: number[], what: string, B: number, count: number, nb = 2) => {
    const at = columns(xs, ys);
    s.draw<"concreteColumn">("concreteColumn", BASE, at, `Column, ${what}`, {
      ...{ b: 14, h: 14, fc: 4000 },
      bars: { size: "#6", nb, nh: 3 },
      ties: { size: "#3", spacing: 12 },
    });
    s.draw<"footing">("pad", BASE, at, `Pad, ${what}`, {
      ...{ B, L: B, h: 14, depth: 24 },
      rebar: { size: "#5", count },
    });
  };
  footed([0, 40], [0, 24], "corners", 3.5, 4);
  footed([20], [0, 24], "grid 2 at A and C", 4.5, 5);
  footed([0, 40], [12], "grid B at 1 and 3", 4.5, 5, 3);
  footed([20], [12], "center", 6.5, 7);
  return reconnect(s.p);
}
