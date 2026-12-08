import { describe, expect, it } from "vitest";
import { exampleProject } from "@/engine/project/example";
import { designProject } from "@/engine/project/design";
import { buildModel3D } from "@/lib/model3d";

describe("3D model from the lateral model", () => {
  it("places stories, wall lines, shear walls and the roof", () => {
    const p = exampleProject();
    const m = buildModel3D(p, designProject(p))!;
    expect(m.Lx).toBe(40);
    expect(m.levels.map((l) => l.z)).toEqual([0, 9]);
    expect(m.roof).toEqual({ ridge: "X", eave: 9, rise: 4 });
    const lnb = m.lines.find((l) => l.id === "LNB")!;
    expect([lnb.x0, lnb.y0, lnb.length]).toEqual([40, 0, 24]);
    const sw = m.shearWalls.find((w) => w.label === "1SW-2")!;
    expect([sw.dir, sw.x0, sw.y0, sw.length, sw.height]).toEqual(["X", 26, 0, 14, 9]);
    expect(m.shearWalls.every((w) => w.state === "PASS" || w.state === "FAIL" || w.state === "ERR")).toBe(true);
    expect(m.unplaced).toEqual([]);
  });

  it("is undefined without a lateral model", () => {
    expect(buildModel3D({ ...exampleProject(), lateral: undefined })).toBeUndefined();
  });
});

describe("3D model from members placed on plan (215 Paden Drive)", () => {
  it("places every member and keeps the plan location through save / open", async () => {
    const { padenDriveProject } = await import("@/engine/project/padenDrive");
    const { parseProject, serializeProject } = await import("@/engine/project/storage");
    const r = parseProject(serializeProject(padenDriveProject()));
    expect(r.ok).toBe(true);
    const p = (r as { project: ReturnType<typeof padenDriveProject> }).project;
    const m = buildModel3D(p, designProject(p))!;
    expect(m.members.map((x) => x.label)).toEqual(p.members.map((x) => x.mark));
    // physical: 2x10 @ 16 in. across 27 ft = 21 joists + 2 rim boards + subfloor;
    // trusses @ 24 in. = 14 × 7 pieces (2 top chords, bottom chord, 4 webs) + 2 roof sheathing planes
    const fj = m.members.find((x) => x.label === "FJ-1")!;
    expect(fj.physical).toHaveLength(24);
    expect(m.members.find((x) => x.label === "T-1")!.physical).toHaveLength(100);
    const post = m.members.find((x) => x.label === "P-1")!.physical[0];
    expect(post.a).toEqual([0.229, 0.229, 0]);
    expect(post.b[2]).toBe(8);
    expect(m.bounds.min[2]).toBeCloseTo(-2.25, 6); // pad bottom: 1 ft pedestal + 15 in. pad
    // analytical: the typical joist is one element with two supports, its loads and reactions
    const e = fj.analytical.element!;
    expect(e.typical).toBe(true);
    expect(e.supports).toHaveLength(2);
    expect(e.Mmax.some((v) => v > 0)).toBe(true);
    expect(e.loads.D?.length).toBeGreaterThan(0);
    expect(fj.analytical.supports).toHaveLength(2);
    expect(fj.analytical.reactions.length).toBeGreaterThan(0);
    // posts, girders and pads meet at shared nodes (merged within NODE_TOL)
    const b1 = m.members.find((x) => x.label === "B-1")!;
    const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.6;
    for (const [a, b] of b1.analytical.lines) {
      expect(m.nodes.some((n) => near(n.at, a))).toBe(true);
      expect(m.nodes.some((n) => near(n.at, b))).toBe(true);
    }
    expect(m.nodes.length).toBeLessThan(m.members.reduce((s, x) => s + 2 * x.analytical.lines.length, 0));
    expect(m.roof).toBeUndefined();
  });
});

describe("3D model of a house-wizard building", () => {
  it("places a large two-story house: walls stacked on the floor, roof on the plates, no double framing", async () => {
    const { DEFAULT_HOUSE, houseWizard, newProject } = await import("@/engine/project");
    const o = { ...DEFAULT_HOUSE, length: 120, width: 48, roof: "trusses" as const, floor: "ijoist" as const };
    const p = houseWizard(newProject("W"), o);
    const m = buildModel3D(p, designProject(p))!;
    const byLabel = (l: string) => m.members.find((x) => x.label === l)!;
    // every member with geometry is placed; diaphragms, transfers and connectors are not drawn
    expect(p.members.filter((x) => !x.plan).every((x) => ["diaphragm", "transfer", "connector"].includes(x.kind))).toBe(
      true,
    );
    const ij = p.members.find((x) => x.kind === "ijoist")!;
    const upper = p.members.find((x) => x.kind === "wall" && x.levelId === "L2")!;
    // second story bears on the subfloor: plate + I-joist depth + 3/4 in.
    const depth = parseFloat((ij as { depth: string }).depth.replace("-7/8", ".875").replace("-1/2", ".5"));
    expect(upper.plan!.z).toBeCloseTo(o.plate + (depth + 0.75) / 12, 2);
    expect(ij.plan!.z).toBeCloseTo(o.plate + depth / 12, 2);
    const truss = p.members.find((x) => x.kind === "woodTruss")!;
    expect(truss.plan!.z).toBeCloseTo(upper.plan!.z + o.plate, 2);
    // a shear wall in a bearing wall: end posts and its panel only
    const front = m.members.find((x) => x.kind === "shearWall" && x.levelId === "L1")!;
    expect(front.physical.length).toBeLessThan(8);
    // a header member in the opening: the wall does not draw its own header as well
    const wall = byLabel(m.members.find((x) => x.kind === "wall")!.label);
    const lintels = wall.physical.filter((s) => s.a[2] === s.b[2] && s.d > 0.5 && s.mat === "wood");
    expect(lintels).toHaveLength(0);
    expect(m.memberLevels.map((l) => l.id)).toEqual(["L1", "L2", "RF"]);
    expect(m.nodes.length).toBeGreaterThan(100);
  });
});
