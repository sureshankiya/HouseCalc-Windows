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
