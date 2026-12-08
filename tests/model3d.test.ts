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
    // 2x10 @ 16 in. across 27 ft: 21 joists; trusses @ 24 in.: 14 × (2 top chords + bottom chord)
    expect(m.members.find((x) => x.label === "FJ-1")!.parts).toHaveLength(21);
    expect(m.members.find((x) => x.label === "T-1")!.parts).toHaveLength(42);
    const post = m.members.find((x) => x.label === "P-1")!.parts[0];
    expect(post.a).toEqual([0.229, 0.229, 0]);
    expect(post.b[2]).toBe(8);
    expect(m.bounds.min[2]).toBeCloseTo(-2.25, 6); // pad bottom: 1 ft pedestal + 15 in. pad
    expect(m.roof).toBeUndefined();
  });
});
