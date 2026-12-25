import { describe, expect, it } from "vitest";
import type { Project } from "@/engine/project";
import { newProject } from "@/engine/project/example";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import { drawMember, gridPoints, gridsFromSpacings, setLevelElevation } from "@/lib/modelEdit";
import { drawPlan, planSheets } from "@/lib/framingPlans";
import { framingPlansDxf, permitSetDxf, planPermitSet, planSheetSvg, sheetSet } from "@/lib/dxf";

const info = { project: "P", address: "A", client: "", jobRef: "J", date: "1/1/2027", revision: "0", preparedBy: "E" };

/** two 12 ft bays by 16 ft: joists on beams on posts on pads, a stud wall and a shear wall on the first floor */
function drawn(): Project {
  let p: Project = { ...newProject(), lateral: undefined, grids: gridsFromSpacings([12, 12], [16]), members: [] };
  p = setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
  const put = (r: { project: Project }) => (p = r.project);
  const o = { z: 10, height: 9 };
  put(drawMember(p, "joist", "RF", [0, 0], [24, 16], { ...o, dir: "Y" }));
  for (const y of [0, 16]) put(drawMember(p, "beam", "RF", [0, y], [24, y], { ...o, offset: -9.25 / 12 }));
  for (const g of gridPoints(p.grids)) {
    put(drawMember(p, "post", "L1", g.at, undefined, { z: 0, height: 10 }));
    put(drawMember(p, "pad", "L1", g.at, undefined, { z: 0, height: 10 }));
  }
  put(drawMember(p, "wall", "L1", [0, 16], [24, 16], { z: 0, height: 10 }));
  put(drawMember(p, "shearWall", "L1", [24, 0], [24, 16], { z: 0, height: 10 }));
  return p;
}

describe("framing plans from the 3D model", () => {
  it("draws a foundation plan, a wall layout plan and the framing plan of the level above", () => {
    const p = drawn();
    const sheets = planSheets(p, designProject(p));
    expect(sheets.map((s) => s.title)).toEqual(["FOUNDATION PLAN", "WALL LAYOUT PLAN", "ROOF FRAMING PLAN"]);
    const [fnd, walls, roof] = sheets;
    // pads and the posts standing on them; identical rows scheduled once with every mark
    expect(fnd.items.filter((l) => l.m.kind === "footing")).toHaveLength(6);
    expect(fnd.items.filter((l) => l.m.kind === "post")).toHaveLength(6);
    const posts = fnd.schedule.rows.filter((r) => r[1] === "POST");
    expect(posts.reduce((n, r) => n + Number(r[3]), 0)).toBe(6);
    expect(posts.length).toBeLessThan(6);
    expect(fnd.notes.lines.some((l) => /SOIL BEARING PRESSURE/.test(l))).toBe(true);
    expect(walls.items.map((l) => l.m.kind).sort()).toEqual([...Array(6).fill("post"), "shearWall", "wall"].sort());
    // the framing plan shows the walls and posts below it dashed
    expect(roof.items.map((l) => l.m.kind).sort()).toEqual(["beam", "beam", "joist"]);
    expect(roof.below).toHaveLength(walls.items.length);
  });

  it("sets a callout clear of the beams that land on its member", () => {
    let p: Project = { ...newProject(), lateral: undefined, members: [] };
    for (const [a, b] of [
      [
        [0, 0],
        [24, 0],
      ],
      [
        [12, 0],
        [12, 12],
      ],
      [
        [12, 0],
        [12, -12],
      ],
    ] as [[number, number], [number, number]][])
      p = drawMember(p, "beam", "RF", a, b, { z: 10, height: 9 }).project;
    const sheet = planSheets(p, designProject(p)).find((s) => s.title === "ROOF FRAMING PLAN")!;
    const callouts: { x: number; s: string; rot?: number }[] = [];
    const beams: [number, number][][] = [];
    const none = () => {};
    drawPlan(
      {
        solid: none,
        circle: none,
        rect: none,
        line: none,
        pline: (_, q) => beams.push(q),
        text: (layer, x, _y, _h, s, o) => layer === "S-ANNO-TEXT" && callouts.push({ x, s, rot: o?.rot }),
      },
      sheet,
      { x0: 0, y0: 0, x1: 24, y1: 20 },
    );
    const girder = callouts.find((c) => !c.rot)!;
    expect(girder.s).toContain(": ");
    // the two beams meet it at its middle: its text ends short of them
    const mid = beams.find((q) => q[0][0] === q[1][0])![0][0];
    expect(Math.abs(girder.x - mid)).toBeGreaterThan(0.5);
  });

  it("marks a sheet NOT FOR CONSTRUCTION while a member drawn on it fails", () => {
    const p = padenDriveProject();
    const sheets = planSheets(p, designProject(p));
    expect(sheets.map((s) => s.title)).toEqual([
      "FOUNDATION PLAN",
      "ADU FLOOR FRAMING PLAN",
      "ADU FLOOR WALL LAYOUT PLAN",
      "ROOF FRAMING PLAN",
    ]);
    for (const s of sheets) expect(s.notes.lines[0].startsWith("NOT FOR CONSTRUCTION")).toBe(s.failing.length > 0);
  });

  it("numbers the plans into the set: an index row with the plan's title keeps its number", () => {
    const p: Project = {
      ...newProject(),
      drawingIndex: [
        { number: "S-1", title: "Foundation plan" },
        { number: "S-2", title: "Site plan" },
      ],
    };
    const set = sheetSet(p, ["DETAILS"], 1, ["FOUNDATION PLAN", "ROOF FRAMING PLAN"]);
    expect(set.map((s) => [s.number, s.title, s.kind])).toEqual([
      ["S-0", "GENERAL NOTES AND SPECIFICATIONS", "notes"],
      ["S-1", "FOUNDATION PLAN", "framing"],
      ["S-2", "SITE PLAN", "plan"],
      ["S-3", "ROOF FRAMING PLAN", "framing"],
      ["S-4", "DETAILS", "details"],
      ["S-5", "STRUCTURAL SCHEDULES", "schedules"],
    ]);
  });

  it("adds the plans to the permit set, unless the engineer has plan sheets of their own; DXF and SVG", () => {
    const p = drawn();
    const d = designProject(p);
    expect(planPermitSet(p, d).plans).toHaveLength(3);
    expect(planPermitSet({ ...p, framingPlans: false }, d).plans).toEqual([]);
    expect(planPermitSet({ ...p, drawingIndex: [{ number: "S-1", title: "SITE PLAN" }] }, d).plans).toEqual([]);
    const on = { ...p, framingPlans: true };
    const set = planPermitSet(on, d);
    expect(set.planNumbers).toEqual(["S-1", "S-2", "S-3"]);
    expect(set.notes.index.map((r) => r[1])).toContain("ROOF FRAMING PLAN");
    const dxf = permitSetDxf(on, d, [], info);
    expect(dxf).toContain("PROPOSED ROOF FRAMING PLAN");
    expect(dxf).toContain("S-GRID");
    expect(framingPlansDxf(p, d, info).match(/\nPROPOSED [A-Z ]+PLAN\n/g)).toHaveLength(3);
    const svg = planSheetSvg(set.plans[0], info, "S-1");
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("FOUNDATION SCHEDULE");
  });
});
