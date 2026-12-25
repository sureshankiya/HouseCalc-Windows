import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { exampleProject, newProject } from "@/engine/project/example";
import { applyMarkdown, projectToMarkdown } from "@/engine/project/markdown";
import { rigidDistribution, type RigidLine } from "@/engine/lateral/rigid";
import { analyseProjectBuilding } from "@/engine/project/building";
import { projectSchema, type MemberSpec, type Project } from "@/engine/project/schema";
import type { ShearWallResult } from "@/engine/members/shearWall";
import { planSheets } from "@/lib/framingPlans";
import { lateralFromModel, lateralGaps, takeLateral } from "@/lib/lateralModel";
import { checkModel } from "@/lib/modelCheck";
import { drawOn, type Target } from "@/lib/modelDraw";
import { levelRows, locations, removeMember, setLocation, type DrawKind, type P2 } from "@/lib/modelEdit";
import { follow, followSizes } from "@/lib/modelFollow";
import { copyGroup, replicateStory } from "@/lib/modelGroup";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

type Of<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;
const of = <K extends MemberSpec["kind"]>(p: Project, kind: K) => p.members.filter((m): m is Of<K> => m.kind === kind);
const seg = (x1: number, y1: number, x2: number, y2: number): Target => ({ a: [x1, y1], b: [x2, y2] });

/** drawn on a level as in the Model tab: every edit is followed by the design */
function draw(p: Project, kind: DrawKind, level: number, at: Target[], dir?: "X" | "Y", height?: number): Project {
  const row = levelRows(p)[level];
  const o = { levelId: row.id, z: row.z, height: height ?? row.height, section: "", marks: "typical" as const, dir };
  return follow(p, drawOn(p, kind, at, o).project).project;
}
/** a 40 × 30 ft, one-story box with its corner at (10, 5): four bearing walls, roof, ceiling */
function box(levels = [0, 9]): Project {
  let p = newProject();
  p.structures[0].levels = levels.map((elevation, i) => ({
    id: `L${i}`,
    name: `Level ${i + 1}`,
    number: i + 1,
    elevation,
  }));
  p = draw(
    p,
    "wall",
    0,
    [seg(10, 5, 50, 5), seg(10, 35, 50, 35), seg(10, 5, 10, 35), seg(50, 5, 50, 35)],
    undefined,
    9,
  );
  p = draw(p, "rafter", levels.length - 1, [seg(10, 5, 50, 35)], "Y");
  return draw(p, "ceilingJoist", levels.length - 1, [seg(10, 5, 50, 35)], "Y");
}
const SHEAR = [seg(12, 5, 20, 5), seg(30, 5, 38, 5), seg(12, 35, 20, 35), seg(10, 15, 10, 23), seg(50, 15, 50, 23)];
const house = () => draw(box(), "shearWall", 0, SHEAR);
const move = (p: Project, id: string, a: P2, b: P2) => {
  const l = locations(p).find((x) => x.id === id)!;
  return follow(p, setLocation(p, l, a, b, l.z)).project;
};
const line = (p: Project, dir: "X" | "Y", pos: number) => p.lateral!.lines.find((l) => l.dir === dir && l.pos === pos)!;

describe("lateral model from the 3D model", () => {
  it("switches on at the first shear wall, with plan, roof, weights and wall lines of what is drawn", () => {
    const before = box();
    expect(before.lateral!.enabled).toBe(false);
    const p = house();
    const lat = p.lateral!;
    expect(lat).toMatchObject({ enabled: true, fromModel: true, Lx: 40, Ly: 30, origin: { x: 10, y: 5 }, ridge: "X" });
    const rafter = of(p, "rafter")[0];
    expect(lat.pitch).toBe(rafter.rise);
    expect(lat.roofRise).toBeCloseTo((15 * rafter.rise) / 12, 2);
    // the plates are under the ceiling joists drawn with their top at 9 ft
    const plate = of(p, "wall")[0].plateHeight;
    expect(plate).toBeCloseTo(9 - 5.5 / 12, 2);
    expect(lat.stories.map((s) => s.height)).toEqual([plate]);
    expect(lat.lines.map((l) => [l.dir, l.pos, l.trib])).toEqual([
      ["X", 0, 15],
      ["X", 30, 15],
      ["Y", 0, 20],
      ["Y", 40, 20],
    ]);
    // by hand: RD1 10 psf of roof surface with the eaves, CD1 7 psf, WD1 22 psf and WD2 10 psf over half the height
    const cos = Math.cos(Math.atan(rafter.rise / 12));
    const W = (10 * 40 * (30 + 2 * rafter.overhang)) / cos + 7 * 1200 + (22 * 140 + 10 * 70) * (plate / 2);
    const d = designProject(p);
    expect(d.lateralError).toBeUndefined();
    expect(d.lateral!.weights[0].W).toBeCloseTo(W, 0);
    // the walls of a line share its force, and each carries the line loads of the bearing wall it is in
    const sw = of(p, "shearWall");
    expect(sw.map((w) => w.x)).toEqual([2, 20, 2, 10, 10]);
    expect(new Set(sw.map((w) => w.lineId)).size).toBe(4);
    const r = sw.map((w) => d.outcomes.get(w.id)!.result as ShearWallResult);
    expect(r[0].demand.share).toBeCloseTo(0.5, 6);
    expect(r[2].demand.share).toBeCloseTo(1, 6);
    const host = d.outcomes.get(of(p, "wall")[0].id)!.result!;
    expect(host.kind === "wall" && r[0].input.top.D).toBeCloseTo(host.kind === "wall" ? host.segments[0].w.D : 0, 6);
    expect(r[0].input.top.D).toBeGreaterThan(100);
    expect(lateralGaps(p)).toEqual([]);
  });

  it("a moved wall takes its line along: tributary width and wall force follow", () => {
    const p = house();
    const north = of(p, "shearWall")[2];
    const l0 = line(p, "X", 30);
    const q = move(p, north.id, [12, 25], [20, 25]);
    expect(q.lateral!.lines.find((l) => l.id === l0.id)).toMatchObject({ name: l0.name, pos: 20, trib: 20 });
    expect(line(q, "X", 0).trib).toBe(10);
    // on its own it adds its weight to the story; its share of the story shear goes with the tributary width
    const E = (x: Project) => {
      const d = designProject(x);
      return (d.outcomes.get(north.id)!.result as ShearWallResult).demand.Eh / d.lateral!.weights[0].W;
    };
    expect(E(q) / E(p)).toBeCloseTo(20 / 15, 6);
    // off the bearing wall it was in, that wall's load is no longer on it
    expect(of(q, "shearWall")[2].topFrom).toBeUndefined();
    expect(of(p, "shearWall")[2].topFrom).toBeDefined();
  });

  it("the same model gives the same project, and entered choices stay", () => {
    const p = house();
    expect(lateralFromModel(p).project).toBe(p);
    const lat = p.lateral!;
    const own: Project = {
      ...p,
      lateral: {
        ...lat,
        rho: 1,
        distribution: "rigid",
        stories: [
          {
            ...lat.stories[0],
            name: "Main floor",
            items: [...lat.stories[0].items, { label: "Solar panels", kind: "lump", qty: 0, W: 900 }],
          },
        ],
        lines: [
          ...lat.lines.map((l, i) => (i ? l : { ...l, name: "South wall" })),
          { id: "PF", name: "Portal frame", storyId: lat.stories[0].id, dir: "X", trib: 5, pos: 12 },
        ],
      },
    };
    const q = move(followSizes(p, own), of(p, "shearWall")[2].id, [22, 35], [30, 35]).lateral!;
    expect(q).toMatchObject({ rho: 1, distribution: "rigid" });
    expect(q.stories[0].name).toBe("Main floor");
    expect(q.stories[0].items.filter((i) => i.kind === "lump").map((i) => i.W)).toEqual([900]);
    expect(q.lines.map((l) => [l.name, l.trib])).toEqual([
      ["South wall", 6],
      ["Portal frame", 15],
      [lat.lines[1].name, 9],
      [lat.lines[2].name, 20],
      [lat.lines[3].name, 20],
    ]);
  });

  it("a story copied up takes its shear walls along: lines, stacking and sole plates", () => {
    const p = draw(box([0, 10, 19]), "shearWall", 0, SHEAR);
    const up = replicateStory(p, "L0", ["L1"], "new");
    expect(up.skipped).toEqual([]);
    const q = follow(p, up.project).project;
    expect(q.lateral!.stories.map((s) => s.name)).toEqual(["First story", "Second story"]);
    expect(q.lateral!.stories[0].height).toBe(10);
    expect(q.lateral!.lines).toHaveLength(8);
    const sw = of(q, "shearWall");
    expect(sw).toHaveLength(10);
    sw.slice(0, 5).forEach((w, i) => expect(w.upliftFrom).toBe(sw[i + 5].id));
    expect(sw.map((w) => w.sill.type)).toEqual([...Array(5).fill("cast-in"), ...Array(5).fill("framing")]);
    expect(lateralGaps(q)).toEqual([]);
    // no wall below one of them: reported
    const gone = follow(q, removeMember(q, sw[0].id)).project;
    expect(lateralGaps(gone).map((g) => g.refs[0]?.id)).toEqual([sw[5].id]);
  });

  it("each place of a shear wall is a mark of its own", () => {
    const p = house();
    const [w] = of(p, "shearWall");
    const q = follow(p, copyGroup(p, [{ id: w.id, k: 0 }], [0, 12, 0], 1, "typical").project).project;
    expect(of(q, "shearWall")).toHaveLength(6);
    // a mark drawn at two places by an earlier version
    const two = {
      ...p,
      members: p.members.map((m) =>
        m === w ? { ...w, plan: { ...w.plan!, also: [{ x1: 40, y1: 35, x2: 48, y2: 35 }] } } : m,
      ),
    };
    const own = of(lateralFromModel(two).project, "shearWall");
    expect(own).toHaveLength(6);
    expect(own[5].lineId).toBe(own[2].lineId);
  });

  it("says what is missing for lateral loads", () => {
    let p = draw(box(), "shearWall", 0, SHEAR.slice(0, 3));
    // 18° from X: a wall line of its own in X, and little use in Y
    p = draw(p, "shearWall", 0, [seg(20, 10, 26, 12)]);
    expect(of(p, "shearWall")[3].lineId).toBe(line(p, "X", 6).id);
    const text = checkModel(p, designProject(p))
      .filter((f) => f.kind === "Lateral")
      .map((f) => f.text);
    expect(text).toHaveLength(1);
    expect(text[0]).toContain("no shear wall runs in the Y direction");
  });

  it("a wall at an angle takes its projected share of the lines in X and Y", () => {
    // across the corner at (50, 5): 4 ft along X and 4 ft along Y
    const p = draw(house(), "shearWall", 0, [seg(46, 5, 50, 9)]);
    const w = of(p, "shearWall")[5];
    const [lx, ly] = [line(p, "X", 0), line(p, "Y", 40)];
    expect(p.lateral!.lines).toHaveLength(4);
    expect(w.skew).toEqual({ angle: 45, at: { x: 38, y: 2 }, lineId: ly.id, x: 0 });
    expect([w.lineId, w.x]).toEqual([lx.id, 36]);
    const d = designProject({ ...p, lateral: { ...p.lateral!, distribution: "flexible" } });
    const at = (id: string) => d.lateral!.lines.find((l) => l.line.id === id)!;
    const of1 = (m: Of<"shearWall">) => (d.outcomes.get(m.id)!.result as ShearWallResult).demand;
    // by hand: 8 + 8 + 4 ft on the X line, 8 + 4 ft on the Y line; V = F × share / cos 45°
    const [X, Y] = [(at(lx.id).Eh * 4) / 20 / Math.SQRT1_2, (at(ly.id).Eh * 4) / 12 / Math.SQRT1_2];
    expect(of1(w).Eh).toBeCloseTo(Math.max(X + 0.3 * Y, 0.3 * X + Y), 0);
    const [WX, WY] = [(at(lx.id).W * 4) / 20 / Math.SQRT1_2, (at(ly.id).W * 4) / 12 / Math.SQRT1_2];
    expect(of1(w).W).toBeCloseTo(Math.max(WX, WY, 0.75 * (WX + WY)), 0);
    // the straight walls keep the rest of their line
    expect(of1(of(p, "shearWall")[0]).Eh).toBeCloseTo((at(lx.id).Eh * 8) / 20, 0);
    expect(checkModel(p, d).filter((f) => f.kind === "Lateral")).toEqual([]);
  });

  it("a new model designs each wall, square or at an angle, for the larger of the flexible and rigid forces", () => {
    const p = draw(house(), "shearWall", 0, [seg(46, 5, 50, 9)]);
    expect(p.lateral!.distribution).toBe("envelope");
    const demands = (distribution: "flexible" | "rigid" | "envelope") => {
      const d = designProject({ ...p, lateral: { ...p.lateral!, distribution } });
      return of(p, "shearWall").map((w) => (d.outcomes.get(w.id)!.result as ShearWallResult).demand);
    };
    const [flexible, rigid, envelope] = [demands("flexible"), demands("rigid"), demands("envelope")];
    envelope.forEach((v, i) => {
      // to 1 %: the stiffness of a wall is the secant at its own design force
      expect(v.Eh / Math.max(flexible[i].Eh, rigid[i].Eh)).toBeCloseTo(1, 2);
      expect(v.W / Math.max(flexible[i].W, rigid[i].W)).toBeCloseTo(1, 2);
    });
    // a file saved without the choice stays flexible
    const { distribution: _, ...old } = p.lateral!;
    expect(projectSchema.parse({ ...p, lateral: old }).lateral!.distribution).toBe("flexible");
  });

  it("a rigid diaphragm gives a wall at an angle a spring of its own", () => {
    const p = draw(house(), "shearWall", 0, [seg(46, 5, 50, 9)]);
    const d = designProject({ ...p, lateral: { ...p.lateral!, distribution: "rigid" } });
    const w = of(p, "shearWall")[5];
    const spring = d.lateral!.skewed![w.id];
    const { demand } = d.outcomes.get(w.id)!.result as ShearWallResult;
    expect([demand.Eh, demand.W]).toEqual([spring.Eh, spring.W]);
    expect(spring.Eh).toBeGreaterThan(0);
    // the walls in X hold at least the story shear, along X
    const sum = d.lateral!.lines.filter((l) => l.line.dir === "X").reduce((s, l) => s + l.Eh, 0);
    expect(sum).toBeGreaterThan(d.lateral!.rho * d.lateral!.stories[0].VE * 0.999);
    const b = analyseProjectBuilding(p, designProject(p));
    expect(b.compare.map((l) => l.name)).toContain(`${w.mark} at 45°`);
    expect(b.skipped).toEqual([]);
  });

  it("springs at an angle: the same as lines at 0° and 90°, and by hand for a pair at ± 45°", () => {
    const plan = { Lx: 40, Ly: 30 };
    const lines: RigidLine[] = [
      { id: "1", dir: "X", pos: 0, k: 9 },
      { id: "2", dir: "X", pos: 30, k: 5 },
      { id: "A", dir: "Y", pos: 0, k: 7 },
      { id: "B", dir: "Y", pos: 40, k: 3 },
    ];
    const asSkew = lines.map((l) => ({
      ...l,
      skew: l.dir === "X" ? { angle: 0, at: { x: 11, y: l.pos } } : { angle: 90, at: { x: l.pos, y: 13 } },
    }));
    const run = (ls: RigidLine[], dir: "X" | "Y") => rigidDistribution(ls, 1000, dir, { x: 20, y: 15 }, plan, true);
    for (const dir of ["X", "Y"] as const) {
      const [a, b] = [run(lines, dir), run(asSkew, dir)];
      a.lines.forEach((l, i) => expect(b.lines[i].total).toBeCloseTo(l.total, 6));
      expect([b.J, b.e]).toEqual([expect.closeTo(a.J, 6), expect.closeTo(a.e, 6)]);
    }
    const pair = [45, -45].map((angle, i) => ({
      id: `${i}`,
      dir: "X" as const,
      pos: 0,
      k: 4,
      skew: { angle, at: { x: 20, y: 15 } },
    }));
    for (const l of run(pair, "X").lines) expect(l.direct).toBeCloseTo(1000 / 2 / Math.SQRT1_2, 6);
    // one wall at 45° beside one along Y: the load in X loads both
    const [w, y] = run([pair[0], { id: "y", dir: "Y", pos: 20, k: 2 }], "X").lines;
    expect([w.direct, y.direct]).toEqual([expect.closeTo(1000 * Math.SQRT2, 6), expect.closeTo(1000, 6)]);
  });

  it("the plans show the drawn walls once: wall lines taken from them are not drawn as walls too", () => {
    const p = house();
    const sheets = planSheets(p, designProject(p));
    expect(sheets.some((x) => x.items.some((l) => l.m.kind === "wall"))).toBe(true);
    expect(sheets.flatMap((x) => [...x.walls, ...x.belowWalls])).toEqual([]);
  });

  it("leaves a lateral model entered by hand alone until it is asked for", () => {
    const p = exampleProject();
    const q = draw(p, "wall", 0, [seg(100, 0, 120, 0)]);
    expect(q.lateral).toBe(p.lateral);
    expect(takeLateral(p).lateral!.fromModel).toBe(true);
  });

  it("an entered top load replaces that of the bearing wall, and the input sheet keeps the switch", () => {
    const p = house();
    const w = of(p, "shearWall")[0];
    const q = followSizes(p, {
      ...p,
      members: p.members.map((m) => (m === w ? { ...w, top: { D: 50, L: 0, Lr: 0, S: 0 } } : m)),
    });
    expect((designProject(q).outcomes.get(w.id)!.result as ShearWallResult).input.top.D).toBe(50);
    const r = applyMarkdown(newProject(), projectToMarkdown(p), { mode: "new" });
    if (!r.ok) throw new Error("input sheet not read");
    const back = r.project;
    expect(back.lateral).toEqual(p.lateral);
    expect(lateralFromModel(back).project.lateral).toEqual(p.lateral);
  });

  it("the two-story sample: weights by hand, with the floor and eaves drawn", () => {
    const p = twoStoryHouseProject();
    const d = designProject(p);
    // floor 1,704 sf at 15 + 10 psf; 184 ft of outside walls at 22 psf, 92 ft inside at 10 psf
    expect(d.lateral!.weights[0].W).toBeCloseTo(1704 * 25 + (184 * 22 + 92 * 10) * 9.5, 0);
    expect(p.lateral!.lines.map((l) => l.name).slice(0, 6)).toEqual(
      ["1", "2", "3", "A", "B", "C"].map((k) => `Line ${k}, first story`),
    );
    expect(p.lateral!.lines.slice(0, 6).map((l) => l.trib)).toEqual([14, 22, 8, 12, 24, 12]);
  });
});
