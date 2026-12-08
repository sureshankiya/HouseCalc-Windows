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
