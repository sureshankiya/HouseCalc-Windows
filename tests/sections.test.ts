import { describe, expect, it } from "vitest";
import { newProject } from "@/engine/project/example";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import type { Project, SectionLine } from "@/engine/project/schema";
import { framingPlansDxf, permitSetDxf, planPermitSet, planSheetSvg, SvgPen, type ModelSheet } from "@/lib/dxf";
import { drawPlan } from "@/lib/framingPlans";
import { buildModel3D } from "@/lib/model3d";
import { drawMember, setLevelElevation, type DrawKind, type DrawOptions, type P2 } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { addSection, gradeOf, withSections } from "@/lib/modelSetup";
import { Recorder, type Rect } from "@/lib/noteLayout";
import { areaOf, cutModel } from "@/lib/sectionCut";
import { drawSection, sectionSheets } from "@/lib/sections";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const info = { project: "P", address: "A", client: "", jobRef: "J", date: "1/1/2027", revision: "0", preparedBy: "E" };
const line = (x1: number, y1: number, x2: number, y2: number, name = "A"): SectionLine => ({ name, x1, y1, x2, y2 });

/** members drawn on an empty model with the first floor at 0 and the roof at 10 ft, with values over the template's */
function model(...drawn: [DrawKind, P2, P2 | undefined, DrawOptions, object?][]): Project {
  let p: Project = { ...newProject(), lateral: undefined, slab: undefined, members: [] };
  p = setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
  for (const [kind, a, b, o, patch] of drawn) {
    const r = drawMember(p, kind, o.z > 5 ? "RF" : "L1", a, b, o);
    p = follow(p, r.project).project;
    if (patch)
      p = follow(p, {
        ...p,
        members: p.members.map((m) => (m.id === r.id ? { ...m, ...patch } : m)),
      } as Project).project;
  }
  return p;
}
const cut = (p: Project, l: SectionLine) => cutModel(buildModel3D(p, designProject(p))!, l);
const box = (q: P2[]) => {
  const [s, z] = [q.map((v) => v[0]), q.map((v) => v[1])];
  return { s0: Math.min(...s), s1: Math.max(...s), z0: Math.min(...z), z1: Math.max(...z) };
};
const IN = 1 / 12;

describe("what a section line cuts", () => {
  /** 2x10 joists at 16 in. spanning 16 ft along Y over a 24 ft long strip footing on X */
  const p = model(
    ["joist", [0, 0], [24, 16], { z: 10, height: 9, dir: "Y" }, { size: "2x10", spacing: 16 }],
    ["footing", [0, 8], [24, 8], { z: 0, height: 9 }, { type: "strip", B: 2, h: 12 }],
  );

  it("cuts members across at their true size", () => {
    const c = cut(p, line(-2, 4, 26, 4));
    const joists = c.cuts.filter((x) => x.m.kind === "joist" && x.mat === "wood" && x.end);
    expect(joists.length).toBeGreaterThanOrEqual(19); // 24 ft at 16 in. o.c.
    for (const j of joists) expect(areaOf(j.poly)).toBeCloseTo((1.5 * 9.25) / 144, 4);
    // the footing on y = 8 is out of the 2'-6" that is seen behind the cut
    expect([...c.cuts, ...c.seen].some((x) => x.m.kind === "footing")).toBe(false);
    expect(cut(p, line(-2, 6, 26, 6)).seen.some((x) => x.m.kind === "footing")).toBe(true);
    // it looks to the left of the line: the other way round the footing is behind the viewer
    expect(cut(p, line(26, 6, -2, 6)).seen.some((x) => x.m.kind === "footing")).toBe(false);
  });

  it("cuts the footing across, along and at 45 degrees", () => {
    const concrete = (l: SectionLine) =>
      cut(p, l)
        .cuts.filter((x) => x.mat === "concrete")
        .map((x) => box(x.poly));
    const [a] = concrete(line(6.3, -2, 6.3, 18));
    // 24 in. wide about y = 8, which is 10 ft along the line; 12 in. deep
    expect([a.s0, a.s1, a.z1 - a.z0].map((v) => Math.round(v * 1000) / 1000)).toEqual([9, 11, 1]);
    const [b] = concrete(line(-2, 8, 26, 8));
    expect(b.s1 - b.s0).toBeCloseTo(24, 3);
    const [c] = concrete(line(2, -2, 22, 18));
    expect(c.s1 - c.s0).toBeCloseTo(2 * Math.SQRT2, 3);
  });

  it("is mirrored when the line is turned", () => {
    const at = (l: SectionLine) =>
      cut(p, l)
        .cuts.filter((x) => x.mat === "concrete")
        .map((x) => box(x.poly))[0];
    const one = at(line(6.3, -2, 6.3, 20));
    const two = at(line(6.3, 20, 6.3, -2));
    expect(two.s0).toBeCloseTo(22 - one.s1, 6);
    expect(two.z0).toBeCloseTo(one.z0, 6);
  });

  it("does not draw what stands behind something else", () => {
    // a post 5 ft behind the line is seen; not when a strip of concrete wall stands in front of it
    const o = { z: 0, height: 9 };
    const post = model(["post", [10, 5], undefined, o]);
    expect(cut(post, line(0, 0, 20, 0)).seen.some((x) => x.m.kind === "post")).toBe(true);
    const behind = model(["post", [10, 5], undefined, o], ["concreteWall", [4, 1], [16, 1], { ...o, height: 10 }]);
    const c = cut(behind, line(0, 0, 20, 0));
    const wall = box(c.seen.filter((x) => x.m.kind !== "post").flatMap((x) => [x.a, x.b]));
    for (const l of c.seen.filter((x) => x.m.kind === "post"))
      for (const q of [l.a, l.b]) expect(q[1] < wall.z0 + 1e-3 || q[1] > wall.z1 - 1e-3).toBe(true);
  });

  it("gives the pitch of a rafter cut along, whatever the angle of the line", () => {
    const roof = model(["rafter", [0, 0], [24, 24], { z: 10, height: 9, dir: "Y" }, { rise: 6, overhang: 0 }]);
    for (const l of [line(8.1, -2, 8.1, 26), line(7, -2, 9, 26)]) {
      const pitched = cut(roof, l).cuts.filter((x) => x.pitch !== undefined && x.m.kind === "rafter");
      expect(pitched.length).toBeGreaterThan(0);
      for (const x of pitched) expect(x.pitch! * 12).toBeCloseTo(6, 3);
    }
  });
});

describe("section lines of the project", () => {
  it("get the next letter; a name is used once and a line has a length", () => {
    let p = newProject();
    for (let i = 0; i < 9; i++) p = addSection(p, [0, i], [10, i]).project;
    expect(p.sections!.map((s) => s.name).join("")).toBe("ABCDEFGHJ"); // no I
    expect(() => withSections(p, [line(0, 0, 9, 0, "A"), line(0, 1, 9, 1, "a ")])).toThrow(/section A already/);
    expect(() => addSection(p, [0, 0], [0.5, 0])).toThrow(/under 1 ft/);
    expect(withSections(p, []).sections).toBeUndefined();
  });

  it("draw grade from the design depth of the footings, or as entered", () => {
    const at = (depth: number) =>
      model(
        ["footing", [0, 0], [24, 0], { z: -1, height: 9 }, { type: "strip", h: 12, depth }],
        ["wall", [0, 0], [24, 0], { z: 0, height: 10 }],
      );
    // top of footing at -1 ft, bottom at -2 ft: 18 in. below grade puts grade at -0.5 ft
    expect(gradeOf(at(18), 0)).toBeCloseTo(-0.5, 6);
    // 24 in. below grade would put it at the floor: the model is not as designed, so none is drawn
    expect(gradeOf(at(24), 0)).toBeUndefined();
    const p = { ...at(24), sections: [{ ...line(6, -3, 6, 3), grade: -8 * IN }] };
    expect(sectionSheets(p)[0].views[0].grade?.z).toBeCloseTo(-8 * IN, 6);
  });
});

/** the texts of a sheet that lie on one another */
const clashes = (r: Recorder) => {
  const t = r.texts;
  const on = (a: Rect, b: Rect) => a[0] < b[2] - 0.01 && b[0] < a[2] - 0.01 && a[1] < b[3] - 0.01 && b[1] < a[3] - 0.01;
  return t.flatMap((a, i) => t.slice(i + 1).filter((b) => on(a, b)));
};

describe("building sections on the sheets", () => {
  const two = { ...twoStoryHouseProject(), framingPlans: true };
  const paden = {
    ...padenDriveProject(),
    framingPlans: true,
    sections: [line(-3, 9, 30, 9), line(12, -3, 12, 25, "B")],
  };
  const sets = [two, paden].map((p) => {
    const d = designProject(p);
    return { p, d, set: planPermitSet(p, d) };
  });

  it("follow the plans in the set, with their markers on every plan", () => {
    const { set } = sets[0];
    const kinds = set.sheets.map((s) => s.kind);
    expect(kinds.lastIndexOf("framing")).toBeLessThan(kinds.indexOf("details"));
    const at = set.plans.findIndex((s) => s.kind === "sections");
    expect(at).toBe(set.plans.length - 1);
    const number = set.planNumbers[at];
    expect(set.sheets.find((s) => s.number === number)?.title).toBe("BUILDING SECTIONS");
    expect(set.notes.index).toContainEqual([number, "BUILDING SECTIONS"]);
    expect(set.cuts.map((c) => [c.name, c.sheet])).toEqual([
      ["A", number],
      ["B", number],
    ]);
    const svg = planSheetSvg(set.plans[0], info, set.planNumbers[0], { refs: set.refs, cuts: set.cuts });
    // both ends of both lines
    expect(svg.split(`>${number}</text>`)).toHaveLength(5);
  });

  it("take the title of the engineer's own index row", () => {
    const { p, d } = sets[0];
    const own = planPermitSet({ ...p, drawingIndex: [{ number: "S-9", title: "Typical sections" }] }, d);
    const at = own.plans.findIndex((s) => s.kind === "sections");
    expect([own.planNumbers[at], own.plans[at].title]).toEqual(["S-9", "TYPICAL SECTIONS"]);
  });

  it("place every note and tag, with no text on another", () => {
    for (const { set } of sets)
      set.plans.forEach((s: ModelSheet) => {
        if (s.kind === "sections")
          for (const v of s.views) {
            const r = new Recorder(new SvgPen());
            expect(drawSection(r, v, [0.8, 0.8, 33.2, 12], "S-6", set.refs).listed).toEqual([]);
            expect(clashes(r)).toEqual([]);
          }
        else {
          const r = new Recorder(new SvgPen());
          drawPlan(r, s, { x0: 0.8, y0: 0.8, x1: 25, y1: 23.2 }, set.cuts);
          expect(clashes(r)).toEqual([]);
        }
      });
  });

  it("carry the sizes of the design, the levels and the details", () => {
    const { p, d, set } = sets[0];
    const at = set.plans.findIndex((s) => s.kind === "sections");
    const svg = planSheetSvg(set.plans[at], info, set.planNumbers[at], { refs: set.refs, cuts: set.cuts });
    for (const t of ["BUILDING SECTION A", "FIRST FLOOR EL. 0", "SECOND FLOOR EL. +10", "FJ-1: FLOOR JOISTS", "1W-1"])
      expect(svg).toContain(t);
    expect(svg).toContain(`SEE ${set.refs.get("FJ-1")}`);
    // a size changed in the design is the size on the section
    const wider = p.members.map((m) => (m.mark === "FJ-1" ? { ...m, size: "2x14" } : m)) as Project["members"];
    const q = { ...p, members: wider };
    const sheet = planPermitSet(q, d).plans[at];
    expect(planSheetSvg(sheet, info, "S-6")).toContain("2X14 DF-L NO.2");
    const dxf = permitSetDxf(p, d, [], info);
    for (const t of ["S-SECT", "S-SECT-BYND", "S-SECT-LINE", "BUILDING SECTIONS"]) expect(dxf).toContain(`\n${t}\n`);
    expect(framingPlansDxf(p, d, info)).toContain("\nBUILDING SECTION B\n");
  });

  it("leaves the set as it was when no section line is drawn", () => {
    const { p, d } = sets[0];
    const none = planPermitSet({ ...p, sections: undefined }, d);
    expect(none.plans.some((s) => s.kind === "sections")).toBe(false);
    expect(none.cuts).toEqual([]);
  });
});
