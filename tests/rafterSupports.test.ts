import { describe, expect, it } from "vitest";
import { sawnDressed } from "@/engine/data/sections";
import { defaultAssemblies } from "@/engine/loads/dead";
import { designRafter, type DesignContext, type RafterInput } from "@/engine/members";
import { newProject } from "@/engine/project";
import { designProject } from "@/engine/project/design";
import type { BeamSpec, MemberSpec, Project } from "@/engine/project/schema";
import { sectionIn } from "@/lib/connections";
import { findLoadPath } from "@/lib/loadPath";
import { checkModel } from "@/lib/modelCheck";
import { drawMember, levelRows, type DrawKind, type DrawOptions, type P2 } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { storyLevels } from "@/lib/modelGroup";
import { cutOpening } from "@/lib/modelOpening";
import { addRoofBeams, supportRafters, type UnderOptions } from "@/lib/modelRoof";

const ctx: DesignContext = {
  cycleId: "2022",
  liveBasis: "IRC",
  assemblies: defaultAssemblies(),
  roofLive: { L0: 20, reduce: false },
  snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
  Kcr: 1.0,
  SDS: 1.0,
};
/** 6:12, 14 ft of run, a purlin at the middle */
const base: RafterInput = {
  id: "r1",
  mark: "R-1",
  description: "",
  species: "DF-L",
  grade: "No.2",
  size: "2x6",
  spacing: 24,
  rise: 6,
  run: 14,
  overhang: 0,
  ridge: "beam",
  plateSeat: 3.5,
  ridgeSeat: 0,
  supports: [7],
  seatCut: 0,
  dead: { assemblyId: "RD1" },
  roofLive: true,
  snow: false,
  deflection: { preset: "roof-nonplaster" },
  luBottom: 0,
  rule441: false,
  gable: true,
};
const cos = 12 / Math.hypot(12, 6);
const sin = 6 / Math.hypot(12, 6);

describe("rafters on supports between the plate and the ridge", () => {
  it("two equal spans: reactions 3/8, 10/8, 3/8 and the moment wL²/8 over the support", () => {
    const r = designRafter(ctx, base);
    const w = r.loadLines.find((l) => l.type === "D")!.value; // across the slope, plf
    const L = 7 / cos;
    // plate, ridge, support; vertical = across the slope / cos θ
    expect(r.reactions.map((x) => x.name)).toEqual(["Plate", "Ridge", "Support at 7′-0″"]);
    expect(r.reactions.map((x) => x.byType.D * cos)).toEqual(
      [0.375, 0.375, 1.25].map((k) => expect.closeTo(k * w * L, 2)),
    );
    const D = r.design.analysis.byType.D;
    expect(Math.min(...D.M)).toBeCloseTo((-w * L * L) / 8, 2);
    // roof live load on one span or both: 7/16 at the ends, 10/8 in the middle
    const lr = 20 * 2 * cos * cos * L;
    expect(r.reactions.map((x) => x.byType.Lr * cos)).toEqual(
      [0.4375, 0.4375, 1.25].map((k) => expect.closeTo(k * lr, 2)),
    );
    // the 2x6 fails over the whole run
    expect(r.pass).toBe(true);
    expect(designRafter(ctx, { ...base, supports: undefined }).pass).toBe(false);
  });

  it("ridge board: the thrust is that of the run above the support, half here", () => {
    const board = { ...base, ridge: "board" as const, size: "2x10" };
    const [on, off] = [designRafter(ctx, board), designRafter(ctx, { ...board, supports: undefined })];
    expect(on.thrust!.H.D / off.thrust!.H.D).toBeCloseTo(0.5, 6);
    // H (2 tan θ) = w · run, w vertical per foot of run
    const wv = off.reactions[0].byType.D / 14;
    expect(off.thrust!.H.D).toBeCloseTo((wv * 14) / (2 * 0.5), 2);
    expect(off.thrust!.N.D).toBeCloseTo(off.thrust!.H.D * cos + wv * 14 * sin, 2);
    // the supports and the plate carry the whole roof, and at least that
    const total = on.reactions.reduce((s, x) => s + x.byType.D, 0);
    expect(total).toBeGreaterThan(wv * 14 - 0.01);
    expect(total).toBeLessThan(wv * 14 * 1.1);
    expect(on.reactions[1].byType.D).toBe(0);
    expect(on.thrust!.le).toBeCloseTo((7 / cos) * 12, 6);
    expect(on.assumptions.map((a) => a.item)).toContain("Rafter thrust");
  });

  it("snow lies on all or some of the spans, and wind takes the area of the shorter span", () => {
    const site = { ...ctx, snow: { ...ctx.snow, pg: 40 } };
    const r = designRafter(site, { ...base, roofLive: false, snow: true, size: "2x8", rise: 4 });
    // half the snow everywhere, the other half span by span
    expect(r.design.analysis.patterns.S).toHaveLength(3);
    const one = designRafter(site, { ...base, roofLive: false, snow: true, size: "2x8", rise: 4, supports: undefined });
    expect(one.design.analysis.patterns.S).toBeUndefined();
  });

  it("refuses a support past the ridge or on another", () => {
    expect(() => designRafter(ctx, { ...base, supports: [15] })).toThrow(/between the plate and the ridge/);
    expect(() => designRafter(ctx, { ...base, supports: [7, 7.2] })).toThrow(/6 in. apart/);
  });
});

/** a 28 x 24 ft house drawn by hand, rafters on a ridge beam, the design following each step */
class House {
  p: Project;
  roof: string;
  constructor(o: Partial<DrawOptions> = {}, ridge: "beam" | "board" = "beam") {
    const p = newProject();
    this.p = { ...p, structures: p.structures.map((s, i) => (i ? s : { ...s, levels: storyLevels([9]) })) };
    this.draw("wall", [0, 0], [24, 0]);
    this.draw("wall", [24, 0], [24, 28]);
    this.draw("wall", [24, 28], [0, 28]);
    this.draw("wall", [0, 28], [0, 0]);
    this.roof = this.draw("rafter", [0, 0], [24, 28], { z: 9, dir: "Y", ...o }, { overhang: 0, ridge });
    this.set(this.roof, { size: "2x6" });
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
  under(q: P2, o: Partial<UnderOptions> = {}) {
    let r!: ReturnType<typeof supportRafters>;
    const ref = { id: this.roof, k: 0 };
    this.do((p) => (r = supportRafters(p, ref, q, { kind: "beam", from: 0, posts: 0, ...o })).project);
    return this.get(r.refs[0].id);
  }
  get = (id: string) => this.p.members.find((m) => m.id === id)!;
  set = (id: string, patch: object) =>
    this.do((p) => ({ ...p, members: p.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) }) as Project);
  raf = () => this.get(this.roof) as Extract<MemberSpec, { kind: "rafter" }>;
}

describe("purlins and knee walls on the model", () => {
  it("a purlin drawn under both slopes becomes a support of the rafters and carries them", () => {
    const h = new House();
    // rafters 14 ft of run at 4:12, underside 9 ft over the plate
    const pu = h.under([12, 7]);
    expect(pu).toMatchObject({ mark: "PU-1", role: "purlin", spans: [24], plan: { x1: 0, y1: 7, x2: 24, y2: 7 } });
    expect(pu.plan!.also).toEqual([{ x1: 0, y1: 21, x2: 24, y2: 21 }]);
    expect(pu.plan!.z).toBeCloseTo(9 + 7 * (h.raf().rise / 12), 2);
    expect(h.raf().supports).toEqual([7]);
    // on posts at a third of its length, and on the gable walls; the one without posts keeps its span
    h.draw("post", [8, 7]);
    h.draw("post", [16, 7]);
    const purlins = () => h.p.members.filter((m) => m.kind === "beam" && m.role === "purlin") as BeamSpec[];
    expect(purlins().map((m) => m.spans)).toEqual([[24], [8, 8, 8]]);
    h.draw("post", [8, 21]);
    h.draw("post", [16, 21]);
    expect(purlins().map((m) => m.spans)).toEqual([
      [8, 8, 8],
      [8, 8, 8],
    ]);
    const lp = findLoadPath(h.p, designProject(h.p));
    const at = (id: string) => lp.hits.filter((x) => x.src.m.id === id).map((x) => [x.recv.m.mark, x.support, x.via]);
    expect(at(h.roof)).toEqual(expect.arrayContaining([...purlins().map((m) => [m.mark, 2, undefined])]));
    for (const m of purlins()) {
      expect(at(m.id).filter(([mark]) => /W-/.test(String(mark)))).toHaveLength(2);
      expect(m.links).toEqual([expect.objectContaining({ sourceId: h.roof, support: 2, kind: "line", factor: 1 })]);
    }
    expect(checkModel(h.p, designProject(h.p)).filter((f) => /^PU-/.test(f.text))).toEqual([]);
    // the posts go up to the purlin, past the eave
    const post = h.p.members.find((m) => m.kind === "post") as Extract<MemberSpec, { kind: "post" }>;
    expect(post.height).toBeGreaterThan(9.5);
  });

  it("draws the purlin in lengths of three spans at most with its posts, all sized to pass", () => {
    const h = new House();
    h.set(h.roof, { rise: 8 });
    // 24 ft on posts at 5 ft at most: five spans of 4.8 ft, in lengths of 2 and 3
    h.under([12, 7], { posts: 5 });
    const of = (kind: string) => h.p.members.filter((m) => m.kind === kind && !/W-/.test(m.mark));
    const beams = of("beam") as BeamSpec[];
    expect(beams.map((m) => m.spans.length).sort()).toEqual([2, 3]);
    expect(beams.every((m) => m.spans.every((v) => v === 4.8) && m.plan!.also!.length === 1)).toBe(true);
    const [post] = of("post") as Extract<MemberSpec, { kind: "post" }>[];
    expect(post.plan!.also).toHaveLength(7);
    const depth = beams[0].material.kind === "sawn" ? sawnDressed(beams[0].material.size).d : beams[0].material.d;
    expect(post.height).toBeCloseTo(9 + 7 * (8 / 12) - depth / 12, 2);
    const d = designProject(h.p);
    for (const m of [...beams, post, h.raf()]) expect(d.outcomes.get(m.id)!.result!.pass, m.mark).toBe(true);
    // the purlins end on posts in the gable walls, 4.67 ft over their plates
    expect(findLoadPath(h.p, d).hits.filter((x) => x.via === "gable")).toHaveLength(4);
    expect(checkModel(h.p, d).filter((f) => /^PU-/.test(f.text) || /Overlap|Joints/.test(f.kind))).toEqual([]);
  });

  it("follows the roof: pitch, rafter depth, and back to one span when it is deleted", () => {
    const h = new House();
    const pu = h.under([12, 7]);
    h.set(h.roof, { rise: 6 });
    expect(h.get(pu.id).plan!.z).toBeCloseTo(9 + 3.5, 2);
    h.set(h.roof, { size: "2x8" });
    expect(h.get(pu.id).plan!.z).toBeCloseTo(9 + 3.5, 2);
    expect(h.raf().supports).toEqual([7]);
    h.do((p) => ({ ...p, members: p.members.filter((m) => m.id !== pu.id) }));
    expect(h.raf().supports).toBeUndefined();
  });

  it("a knee wall goes up to the rafters and stays there when the pitch changes", () => {
    const h = new House({}, "board");
    const w = h.under([12, 5], { kind: "wall", from: 6 }) as Extract<MemberSpec, { kind: "wall" }>;
    const rise = h.raf().rise / 12;
    expect(w.plateHeight).toBeCloseTo(9 + 6 * rise, 2);
    expect(w.plan).toMatchObject({ z: 0, y1: 6, also: [{ y1: 22 }] });
    expect(h.raf().supports).toEqual([6]);
    h.set(h.roof, { rise: 8 });
    expect(h.get(w.id)).toMatchObject({ plateHeight: expect.closeTo(9 + 6 * (8 / 12), 2) });
    const r = designProject(h.p).outcomes.get(w.id)!.result!;
    expect(r.reactions[0].byType.D).toBeGreaterThan(0);
    // an interior wall drawn to the plate is not one of them
    const inner = h.draw("wall", [0, 10], [24, 10]);
    expect(h.get(inner)).toMatchObject({ plateHeight: 9 });
    expect(h.raf().supports).toEqual([6]);
  });

  it("a post under the middle of the ridge beam: two spans, the post goes up to the beam", () => {
    const h = new House();
    h.do((p) => addRoofBeams(p, []).project);
    const beam = () => h.p.members.find((m) => m.mark === "RB-1") as BeamSpec;
    expect(beam().spans).toEqual([24]);
    const post = h.draw("post", [12, 14]);
    expect(beam().spans).toEqual([12, 12]);
    const depth = beam().plan!.z! - (h.get(post) as Extract<MemberSpec, { kind: "post" }>).height;
    expect(beam().plan!.z).toBeGreaterThan(9 + 14 * (h.raf().rise / 12));
    expect(depth * 12).toBeCloseTo(sectionIn(beam())!.d, 1);
  });

  it("a skylight: the ridge beam stays whole, the cut rafters and the trimmers rest on the purlin", () => {
    const h = new House();
    h.do((p) => addRoofBeams(p, []).project);
    h.under([12, 7]);
    let c!: ReturnType<typeof cutOpening>;
    h.do((p) => (c = cutOpening(p, { id: h.roof, k: 0 }, [9, 8.5], [12, 12])).project);
    const by = (mark: string) => h.p.members.find((m) => m.mark === mark)!;
    expect(by("RB-1")).toMatchObject({ spans: [24], plan: { x1: 0, x2: 24 } });
    const trimmer = by(c.trimmers[0]) as BeamSpec;
    expect(trimmer.spans).toEqual([7, 7]);
    expect(trimmer.rightCantilever ?? 0).toBe(0);
    const on = findLoadPath(h.p, designProject(h.p)).hits.filter((x) => x.src.m.id === trimmer.id && !x.src.k);
    expect(on.map((x) => x.recv.m.mark)).toEqual(["1W-1", "PU-1", "RB-1"]);
    // the lower part crosses the purlin, the upper one is past it
    expect(c.tails.map((t) => (by(t) as Extract<MemberSpec, { kind: "rafter" }>).supports)).toEqual([[7], undefined]);
  });

  it("under one slope only, or on part of the width, the rafters are not designed on it", () => {
    const h = new House();
    const pu = h.under([12, 7]);
    h.set(pu.id, { plan: { ...pu.plan!, also: undefined } });
    expect(h.raf().supports).toBeUndefined();
    expect(checkModel(h.p, designProject(h.p)).some((i) => /one slope only/.test(i.text))).toBe(true);
    // drawn again: under the other slope only
    const other = h.under([12, 7]).plan!;
    expect([other.y1, other.also]).toEqual([21, undefined]);
    expect(h.raf().supports).toEqual([7]);
    const s = new House({ roof: "shed" });
    expect(s.under([12, 20])).toMatchObject({ plan: { y1: 20 } });
    expect(s.raf().supports).toEqual([20]);
    expect(() => s.under([12, 8], { from: 20.2 })).toThrow(/has a support/);
    const hip = new House({ roof: "hip" });
    expect(() => hip.under([12, 7])).toThrow(/hip roofs/);
  });
});
