import { describe, expect, it } from "vitest";
import { newProject } from "@/engine/project";
import { designProject } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame } from "@/lib/frameModel";
import { inputChecks } from "@/lib/inputChecks";
import { findLoadPath } from "@/lib/loadPath";
import { drawMember, levelRows, locations, type DrawKind, type DrawOptions, type P2 } from "@/lib/modelEdit";
import { buildModel } from "@/lib/modelBuilder";
import { checkModel } from "@/lib/modelCheck";
import { follow, followSizes, isConnected, reconnect } from "@/lib/modelFollow";
import { storyLevels } from "@/lib/modelGroup";
import { addDormer, addRoofBeams, joinRoofs, type DormerOptions } from "@/lib/modelRoof";
import { buildModel3D } from "@/lib/model3d";
import { materialList } from "@/lib/takeoff";
import { cellArea, roofLines, roofShapes } from "@/lib/roof";

type M<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;
/** a model drawn by hand, the design following each step */
class Model {
  p: Project;
  constructor() {
    const p = newProject();
    this.p = { ...p, structures: p.structures.map((s, i) => (i ? s : { ...s, levels: storyLevels([9]) })) };
  }
  do(fn: (p: Project) => Project) {
    this.p = follow(this.p, fn(this.p)).project;
  }
  draw(kind: DrawKind, a: P2, b?: P2, o: Partial<DrawOptions> = {}, patch: object = {}) {
    const row = levelRows(this.p)[0];
    let id = "";
    this.do((p) => {
      const r = drawMember(p, kind, row.id, a, b, { z: row.z, height: row.height, ...o });
      id = r.id;
      return { ...r.project, members: r.project.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) } as Project;
    });
    return id;
  }
  /** walls from corner to corner */
  walls(...q: P2[]) {
    return q.slice(1).map((b, i) => this.draw("wall", q[i], b));
  }
  /** rafters bearing 9 ft up, no overhang */
  roof(a: P2, b: P2, o: Partial<DrawOptions>, patch: object = {}) {
    return this.draw("rafter", a, b, { z: 9, ...o }, { overhang: 0, ...patch });
  }
  beams(ids: string[] = []) {
    let r!: ReturnType<typeof addRoofBeams>;
    this.do((p) => (r = addRoofBeams(p, ids)).project);
    return r;
  }
  dormer(id: string, a: P2, b: P2, o: DormerOptions) {
    let r!: ReturnType<typeof addDormer>;
    this.do((p) => (r = addDormer(p, { id, k: 0 }, a, b, o)).project);
    return r;
  }
  get<K extends MemberSpec["kind"]>(mark: string) {
    return this.p.members.find((m) => m.mark === mark) as M<K>;
  }
  by = (id: string) => this.p.members.find((m) => m.id === id)!;
  /** plan ends of a member, the lower one first */
  ends(mark: string) {
    const l = locations(this.p).find((x) => x.m.mark === mark)!;
    return [l.a, l.b].map((q) => q.map((v) => Math.round(v * 100) / 100));
  }
}
const lr = (p: Project, id: string) =>
  (designProject(p).outcomes.get(id)!.result as { reactions: { byType: Record<string, number> }[] }).reactions.map(
    (r) => r.byType.Lr,
  );
const passes = (p: Project) => {
  const d = designProject(p);
  return p.members.filter((m) => !(d.outcomes.get(m.id)?.result as { pass?: boolean })?.pass).map((m) => m.mark);
};
const area = (p: Project, id: string) => cellArea(roofShapes(p).get(`${id}#0`)!.cells);
/** roof live load on all footings, from the analysis of the whole frame */
const frameLr = (p: Project) => sum(analyseFrame(p, designProject(p)).footings.map((f) => f.byType.Lr));
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

const RECT: P2[] = [
  [0, 0],
  [40, 0],
  [40, 24],
  [0, 24],
  [0, 0],
];
const hip = () => {
  const m = new Model();
  const walls = m.walls(...RECT);
  const r = m.roof([0, 0], [40, 24], { roof: "hip", dir: "Y" });
  return { m, walls, r };
};
/** 40 × 24 gable with a 16 ft wing 10 ft out of its south wall, both 4:12 on the same plate */
const tee = () => {
  const m = new Model();
  m.walls([0, 0], [12, 0], [12, -10], [28, -10], [28, 0], [40, 0], [40, 24], [0, 24], [0, 0]);
  const main = m.roof([0, 0], [40, 24], { dir: "Y" });
  const wing = m.roof([12, -10], [28, 0], { dir: "X" });
  m.do((p) => joinRoofs(p, [wing, main]).project);
  return { m, main, wing };
};

describe("hip roofs", () => {
  it("loads all four walls, the ridge and the hips; no square foot twice or missed", () => {
    const { m, walls, r } = hip();
    // plan area 40 × 24 = 960 sf
    expect(area(m.p, r)).toBeCloseTo(960, 6);
    // end wall: a triangle 24 ft long and 12 ft high, half of it to the plate: 20 psf × 144 / 2 = 1,440 lb
    // long wall: 16 ft × 6 ft and two triangles of 12 × 12 / 2: 20 × (96 + 36 + 36) = 3,360 lb
    const onPlate = (id: string) =>
      20 * 6 * sum(m.by(id).links.map((l) => ((l.x2! - l.x1!) * (l.taper ? l.taper[0] + l.taper[1] : 2)) / 2));
    expect(onPlate(walls[1])).toBeCloseTo(1440, 0);
    expect(onPlate(walls[0])).toBeCloseTo(3360, 0);
  });

  it("draws a ridge and four hips under one mark; a hip carries a triangle of load", () => {
    const { m } = hip();
    const { marks, failing } = m.beams();
    expect([marks, failing]).toEqual([["RB-1", "HB-1"], []]);
    const hb = m.get<"beam">("HB-1");
    expect(hb.role).toBe("hip");
    expect(hb.plan!.also).toHaveLength(3);
    // 12 × √2 on plan, 4 ft up
    expect(hb.spans[0]).toBeCloseTo(12 * Math.SQRT2, 2);
    expect(hb.pitch).toBeCloseTo((4 / (12 * Math.SQRT2)) * 12, 2);
    // the jacks of both sides, half their length each: 2 × 72 sf / 2 = 72 sf × 20 psf = 1,440 lb, 1/3 down, 2/3 up
    const [low, high] = lr(m.p, hb.id);
    expect(low).toBeCloseTo(480, -1);
    expect(high).toBeCloseTo(960, -1);
    // ridge: 16 ft × 12 ft × 20 psf = 3,840 lb
    expect(sum(lr(m.p, m.get("RB-1").id))).toBeCloseTo(3840, 0);
    // the whole roof: eaves 2 × (3,360 + 1,440), ridge, four hips
    expect(2 * (3360 + 1440) + 3840 + 4 * 1440).toBe(960 * 20);
    expect(passes(m.p)).toEqual([]);
  });

  it("closes down to footings on the lowest level, and the frame analysis carries the same load", () => {
    const { m } = hip();
    m.p = reconnect(buildModel(m.p).project);
    expect(isConnected(m.p)).toBe(true);
    const d = designProject(m.p);
    expect(passes(m.p)).toEqual([]);
    expect(findLoadPath(m.p, d).issues).toEqual([]);
    expect(checkModel(m.p, d)).toEqual([]);
    const low = levelRows(m.p)[0];
    for (const l of locations(m.p).filter((x) => x.m.kind === "footing" || x.m.kind === "post"))
      expect(l.z).toBeLessThan(low.z + 0.01);
    // the peaks: one post under the ridge and the two hips that meet there
    expect(locations(m.p).filter((l) => l.m.kind === "post")).toHaveLength(2);
    // every pound of the roof live load is in the soil
    expect(frameLr(m.p)).toBeCloseTo(960 * 20, -2);
  });

  it("moves its beams when the pitch or the size changes, and undoes to the same model", () => {
    const { m, r } = hip();
    m.beams();
    const steep = followSizes(m.p, {
      ...m.p,
      members: m.p.members.map((x) => (x.id === r ? ({ ...x, rise: 8 } as MemberSpec) : x)),
    });
    const hb = steep.members.find((x) => x.mark === "HB-1") as M<"beam">;
    expect(steep.members.find((x) => x.id === r)!.plan!.rise).toBeCloseTo(8, 6);
    expect(hb.pitch).toBeCloseTo((8 / (12 * Math.SQRT2)) * 12, 2);
    expect(isConnected(steep)).toBe(true);
  });
});

describe("joined roofs", () => {
  it("frames each roof up to the valleys, and the main valley goes on to the ridge", () => {
    const { m, main, wing } = tee();
    // the wing's ridge is 8/3 ft over the plate and meets the main slope 8 ft in
    const lines = roofLines(m.p);
    expect(lines.filter((l) => l.role === "valley")).toHaveLength(2);
    const ridge = lines.find((l) => l.role === "ridge" && l.id === wing)!;
    expect(ridge.b[0]).toBeCloseTo(20, 3);
    expect(ridge.b[1]).toBeCloseTo(8, 3);
    // the wing covers 10 × 16 and a triangle of 16 × 8 / 2 of the main roof, which loses that
    expect(area(m.p, wing)).toBeCloseTo(160 + 64, 3);
    expect(area(m.p, main)).toBeCloseTo(960 - 64, 3);

    const { marks, failing } = m.beams();
    expect([marks, failing]).toEqual([["RB-1", "RB-2", "VB-1", "VB-2"], []]);
    // the supporting valley runs from the corner of the wing to the main ridge, the other one stops at it
    expect(m.ends("VB-1")).toEqual([
      [28, 0],
      [16, 12],
    ]);
    expect(m.ends("VB-2")).toEqual([
      [12, 0],
      [20, 8],
    ]);
    const carried = m.get("VB-1").links.map((l) => m.by(l.sourceId).mark);
    expect(carried).toContain("RB-2");
    expect(carried).toContain("VB-2");
    expect(m.get("RB-1").links.some((l) => m.by(l.sourceId).mark === "VB-1")).toBe(true);
    expect(passes(m.p)).toEqual([]);
    expect(checkModel(m.p, designProject(m.p)).filter((c) => c.kind === "Overlap")).toEqual([]);
  });

  it("brings the whole load of both roofs down to the footings", () => {
    const { m } = tee();
    m.p = reconnect(buildModel(m.p).project);
    const d = designProject(m.p);
    expect(findLoadPath(m.p, d).issues).toEqual([]);
    // 960 + 160 sf
    expect(frameLr(m.p)).toBeCloseTo(1120 * 20, -2);
  });

  it("refuses roofs that do not meet, and one roof alone", () => {
    const m = new Model();
    const a = m.roof([0, 0], [40, 24], { dir: "Y" });
    const b = m.roof([60, 0], [80, 24], { dir: "Y" });
    expect(() => joinRoofs(m.p, [a])).toThrow(/two or more/);
    expect(() => joinRoofs(m.p, [a, b])).toThrow(/does not run into/);
  });

  it("cuts valleys for a wing at 45°", () => {
    const m = new Model();
    const main = m.roof([0, 0], [60, 24], { dir: "Y" }, { rise: 8 });
    m.do((p) => ({
      ...p,
      members: p.members.map((x) => (x.id === main ? { ...x, plan: { ...x.plan!, rise: 8 } } : x)) as MemberSpec[],
    }));
    const wing = m.roof([20, -4], [20 + 10 * Math.SQRT2, -4], { dir: "X", angle: -45 });
    m.do((p) => joinRoofs(p, [main, wing]).project);
    const v = roofLines(m.p).filter((l) => l.role === "valley");
    expect(v).toHaveLength(2);
    // where two slopes meet both have the same height: 8:12 up from y = 0
    for (const l of v)
      for (const q of [l.a, l.b]) expect(q[2]).toBeCloseTo(v[0].a[2] + ((q[1] - v[0].a[1]) * 8) / 12, 2);
  });
});

describe("dormers", () => {
  const house = () => {
    const m = new Model();
    m.walls(...RECT);
    const r = m.roof([0, 0], [40, 24], { dir: "Y" }, { rise: 8, size: "2x10", overhang: 1 });
    m.do((p) => ({
      ...p,
      members: p.members.map((x) => (x.id === r ? { ...x, plan: { ...x.plan!, rise: 8 } } : x)) as MemberSpec[],
    }));
    m.beams();
    return { m, r };
  };

  it("frames a gable dormer: front wall on a header, sides on trimmers, ridge and valleys", () => {
    const { m, r } = house();
    const d = m.dormer(r, [16, 3], [24, 3], { roof: "gable", height: 3.5, rise: 4 });
    expect(d.failing).toEqual([]);
    expect(passes(m.p)).toEqual([]);
    const roles = d.refs.map((x) => m.by(x.id)).map((x) => (x.kind === "beam" ? x.role : x.kind));
    for (const k of ["rafter", "wall", "ridge", "valley", "flush"]) expect(roles).toContain(k);
    const rafter = m.get<"rafter">(d.mark);
    expect(rafter.plan!.into).toBe(r);
    // the front wall is 3.5 ft less its rafters' plate over the main roof; the ridge is 4/12 × 4 ft above its eaves
    expect(rafter.plan!.rise).toBeCloseTo(4 / 3, 2);
    expect(m.p.members.flatMap((x) => inputChecks(m.p, x))).toEqual([]);
    // no unsupported edge of the roof is left: only the footings are missing
    const left = checkModel(m.p, designProject(m.p)).map((c) => c.text);
    expect(left.filter((t) => !/Base|studs under/.test(t))).toEqual([]);
    // its ridge stops short of the main ridge: on a header of its own, not on the beam 7 in. further
    const ridge = m.p.members.find((x) => x.kind === "beam" && x.role === "ridge" && x.mark !== "RB-1")!;
    const on = m.p.members.filter((x) => x.kind === "beam" && x.links.some((l) => l.sourceId === ridge.id));
    expect(on.map((x) => x.kind === "beam" && x.role)).toEqual(["flush"]);
    expect(on[0].plan!.also).toBeUndefined();
    // the frame gives its beams what they are designed for: a ridge from a wall up to a beam does not strut
    m.p = reconnect(buildModel(m.p).project);
    const beams = analyseFrame(m.p, designProject(m.p)).compare.filter(
      (c) => m.by(c.memberId).kind === "beam" && !m.by(c.memberId).links.some((l) => m.by(l.sourceId).kind === "wall"),
    );
    expect(beams.length).toBeGreaterThan(8);
    for (const c of beams) expect(Math.abs(c.frame / c.design - 1)).toBeLessThan(0.04);
  });

  it("frames a shed dormer, and moves it with the pitch of the main roof", () => {
    const { m, r } = house();
    const d = m.dormer(r, [16, 3], [24, 3], { roof: "shed", height: 3.5, rise: 2 });
    expect(d.failing).toEqual([]);
    expect(passes(m.p)).toEqual([]);
    const run = m.get<"rafter">(d.mark).run;
    m.do((p) => ({
      ...p,
      members: p.members.map((x) => (x.id === r ? { ...x, rise: 9 } : x)) as MemberSpec[],
    }));
    // a steeper main roof is reached sooner
    expect(m.get<"rafter">(d.mark).run).toBeLessThan(run);
    expect(isConnected(m.p)).toBe(true);
  });

  it("keeps the plate when the rafters get deeper: the roof goes up with its beams, the dormer stays joined", () => {
    const { m, r } = house();
    const d = m.dormer(r, [16, 3], [24, 3], { roof: "gable", height: 3.75, rise: 4 });
    const at = (p: Project, mark: string) => locations(p).find((l) => l.m.mark === mark)!.z;
    const front = m.p.members.find((x) => x.kind === "wall" && x.size === "2x4")! as M<"wall">;
    const deeper = followSizes(m.p, {
      ...m.p,
      members: m.p.members.map((x) => (x.id === r ? { ...x, size: "2x12" } : x)) as MemberSpec[],
    });
    // 2x10 → 2x12: 2 in.
    for (const mark of [m.by(r).mark, "RB-1", front.mark])
      expect(at(deeper, mark) - at(m.p, mark)).toBeCloseTo(2 / 12, 2);
    const wall = (p: Project, mark: string) => p.members.find((x) => x.mark === mark) as M<"wall">;
    expect(wall(deeper, "1W-1").plateHeight).toBe(m.get<"wall">("1W-1").plateHeight);
    expect(front.plateHeight - wall(deeper, front.mark).plateHeight).toBeCloseTo(2 / 12, 2);
    expect(roofShapes(deeper).has(`${m.get(d.mark).id}#0`)).toBe(true);
    expect(isConnected(deeper)).toBe(true);
  });

  it("says why a dormer does not fit", () => {
    const { m, r } = house();
    const at =
      (o: DormerOptions, b: P2 = [24, 3]) =>
      () =>
        addDormer(m.p, { id: r, k: 0 }, [16, 3], b, o);
    expect(at({ roof: "gable", height: 8, rise: 4 })).toThrow(/front wall can be 3′-9/);
    expect(at({ roof: "shed", height: 3, rise: 9 })).toThrow();
    expect(at({ roof: "gable", height: 3, rise: 4 }, [16.5, 3])).toThrow();
  });
});

describe("eave overhang in the model", () => {
  const drawn = (p: Project, id: string) => buildModel3D(p)!.members.find((m) => m.id === id)!;
  const area = (p: Project) => materialList(p, buildModel3D(p)!).rows.find((r) => r.item === "Roof sheathing")!.qty;
  const tilt = Math.hypot(1, 4 / 12);

  it("runs past the plates on every side of a hip roof, square at the corners", () => {
    const { m, r } = hip();
    const plain = drawn(m.p, r);
    m.do((p) => ({ ...p, members: p.members.map((x) => (x.id === r ? { ...x, overhang: 2 } : x)) }) as Project);
    const eaves = drawn(m.p, r);
    const xs = eaves.panels.flatMap((q) => q.pts.map((v) => v[0]));
    const ys = eaves.panels.flatMap((q) => q.pts.map((v) => v[1]));
    expect(
      [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => Math.round(v * 100)),
    ).toEqual([-200, 4200, -200, 2600]);
    expect(area(m.p)).toBeCloseTo(44 * 28 * tilt, 0);
    // the analytical model stays plate to ridge
    expect(eaves.analytical.lines).toEqual(plain.analytical.lines);
    expect(eaves.physical).toHaveLength(plain.physical.length);
  });

  it("only at the low side of a roof of one slope, below the plate", () => {
    const m = new Model();
    m.walls(...RECT);
    const r = m.roof([0, 24], [40, 0], { dir: "Y", roof: "shed" }, { overhang: 2 });
    const pts = drawn(m.p, r)
      .physical.filter((s) => s.mat === "wood")
      .flatMap((s) => [s.a, s.b]);
    const ys = pts.map((v) => v[1]);
    expect(Math.min(...ys)).toBeCloseTo(0, 2);
    expect(Math.max(...ys)).toBeCloseTo(26, 2);
    const low = pts.reduce((a, b) => (b[2] < a[2] ? b : a));
    expect(low[1]).toBeCloseTo(26, 2);
  });
});
