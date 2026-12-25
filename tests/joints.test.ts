import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type { MasonryWallResult } from "@/engine/members/masonryWall";
import type { Project } from "@/engine/project/schema";
import { connectionSchedule, createConnectors, jointSticks, placesOf } from "@/lib/connections";
import { drawOn } from "@/lib/modelDraw";
import { setLevelElevation, type P2 } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";

/** steel girder on steel columns, a steel beam from it to a CMU wall, joists from the wall to a wood beam on posts */
function frame(): Project {
  let p: Project = { ...newProject(), members: [], lateral: undefined };
  p = setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
  const draw = (kind: string, a: P2, b?: P2) => {
    const up = ["steelBeam", "joist", "beam"].includes(kind);
    const r = drawOn(p, kind, [{ a, b }], {
      levelId: up ? "RF" : "L1",
      z: up ? 10 : 0,
      offset: 0,
      height: 10,
      section: "",
      marks: "new",
    });
    p = follow(p, r.project).project;
  };
  draw("steelBeam", [0, 0], [20, 0]);
  for (const x of [0, 20]) {
    draw("steelColumn", [x, 0]);
    draw("pad", [x, 0]);
  }
  draw("steelBeam", [10, 0], [10, 14]);
  draw("cmuWall", [0, 14], [20, 14]);
  draw("footing", [0, 14], [20, 14]);
  draw("joist", [0, 14], [20, 26]);
  draw("beam", [0, 26], [20, 26]);
  draw("steelColumn", [0, 26]);
  draw("post", [20, 26]);
  draw("concreteColumn", [10, 26]);
  return p;
}

describe("connections of the model", () => {
  const p = frame();
  const before = connectionSchedule(p, designProject(p));
  const of = (js: typeof before, s: string, r: string) => js.find((j) => j.sourceMark === s && j.receiverMark === r)!;

  it("names each joint by what meets there", () => {
    const code = (s: string, r: string) => of(before, s, r)?.code;
    expect([
      code("SB-2", "SB-1"),
      code("SB-1", "SC-1"),
      code("SC-1", "PF-1"),
      code("SB-2", "CW-1"),
      code("CW-1", "F-1"),
      code("FJ-1", "CW-1"),
      code("FJ-1", "B-1"),
      code("B-1", "SC-3"),
      code("B-1", "P-1"),
      code("B-1", "CC-1"),
    ]).toEqual([
      "shearTab",
      "capPlate",
      "basePlate",
      "bearingPlate",
      "dowels",
      "seat",
      "hanger",
      "saddle",
      "cap",
      "saddle",
    ]);
    // one mark per kind of connection, wherever it occurs
    expect(of(before, "SC-1", "PF-1").mark).toBe(of(before, "SC-2", "PF-2").mark);
    expect(new Set(before.map((j) => j.mark)).size).toBe(new Set(before.map((j) => `${j.type}${j.hardware}`)).size);
  });

  it("places a hanger at every joist, and draws every fabricated joint at its bearing", () => {
    const hangers = of(before, "FJ-1", "B-1");
    expect(placesOf(hangers)).toBe(16);
    expect(hangers.places[0].at[1]).toBeCloseTo(26, 6);
    // into the joists, which run toward the wall at y = 14
    expect(hangers.places[0].dir[1]).toBeCloseTo(-1, 6);
    for (const j of before.filter((x) => !["seat", "sole", "onBeam"].includes(x.code)))
      for (const q of j.places) {
        const sticks = jointSticks(j, q, p);
        expect(sticks.length, `${j.sourceMark} ${j.receiverMark}`).toBeGreaterThan(0);
        for (const s of sticks) expect([...s.a, ...s.b, s.w, s.d].every(Number.isFinite)).toBe(true);
      }
  });

  it("creates each connection at a size that passes, once", () => {
    const q = createConnectors(p, before);
    const made = q.members.slice(p.members.length);
    expect(made.map((m) => m.kind).sort()).toEqual(
      ["basePlate", "basePlate", "beamBearing", "connector", "connector", "steelConnection"].sort(),
    );
    const d = designProject(q);
    for (const m of made) expect(d.outcomes.get(m.id)?.result?.pass, m.mark).toBe(true);
    const after = connectionSchedule(q, d);
    expect(after.filter((j) => j.status === "suggested" || j.status === "select")).toEqual([]);
    expect(createConnectors(q, after).members).toHaveLength(q.members.length);
    // the shear tab is made for the web it is welded to and the beam it carries
    const tab = made.find((m) => m.kind === "steelConnection")!;
    expect(tab.supporting.label).toContain("SB-1");
  });

  it("spreads a point load over the masonry under it, and hands it on at its place", () => {
    const d = designProject(p);
    const wall = d.outcomes.get(p.members.find((m) => m.mark === "CW-1")!.id)!.result as MasonryWallResult;
    const P = d.outcomes.get(p.members.find((m) => m.mark === "SB-2")!.id)!.result!.reactions[1].byType.D;
    const { h } = wall.input;
    const line = wall.reactions[0].byType.D - wall.self.w * h;
    // 8 in. plate at 2 vertical to 1 horizontal down to mid-height
    expect(wall.top.D - line).toBeCloseTo(P / (8 / 12 + h / 2), 3);
    expect(wall.reactions[1]).toMatchObject({ x: 10 });
    expect(wall.reactions[1].byType.D).toBeCloseTo(P, 6);
  });
});
