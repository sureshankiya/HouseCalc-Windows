import { beforeAll, describe, expect, it } from "vitest";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type { ShearWallResult } from "@/engine/members/shearWall";
import type { Project } from "@/engine/project/schema";
import { toEtabs } from "@/lib/etabs";
import { frameCombos } from "@/lib/frameLateral";
import { analyseFrame, frameChoices, frameView, type FrameResult } from "@/lib/frameModel";
import { toSap2000, toStaad } from "@/lib/interop";
import { checkModel } from "@/lib/modelCheck";
import { drawOn, type DrawSettings, type Target } from "@/lib/modelDraw";
import { levelRows, type DrawKind } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const seg = (x1: number, y1: number, x2: number, y2: number): Target => ({ a: [x1, y1], b: [x2, y2] });
const pt = (x: number, y: number): Target => ({ a: [x, y] });
function draw(p: Project, kind: DrawKind, level: number, at: Target[], o: Partial<DrawSettings> = {}): Project {
  const { id, z, height } = levelRows(p)[level];
  const s: DrawSettings = { levelId: id, z, height, offset: 0, section: "", marks: "typical", ...o };
  return follow(p, drawOn(p, kind, at, s).project).project;
}
/** a 16 × 12 ft room on posts: walls on four beams, an 8 ft shear wall in the middle of each */
function onPosts(beam: string): Project {
  let p = newProject();
  p.structures[0].levels = [0, 10, 19].map((elevation, i) => ({
    id: `L${i}`,
    name: `Level ${i + 1}`,
    number: i + 1,
    elevation,
  }));
  const corners = [pt(0, 0), pt(16, 0), pt(0, 12), pt(16, 12)];
  const sides = [seg(0, 0, 16, 0), seg(0, 12, 16, 12), seg(0, 0, 0, 12), seg(16, 0, 16, 12)];
  p = draw(p, "pad", 0, corners);
  p = draw(p, "beam", 1, sides, { section: beam });
  p = draw(p, "post", 0, corners, { height: 10 - 11.875 / 12 });
  p = draw(p, "wall", 1, sides, { height: 9 });
  p = draw(p, "rafter", 2, [seg(0, 0, 16, 12)], { dir: "Y" });
  p = draw(p, "ceilingJoist", 2, [seg(0, 0, 16, 12)], { dir: "Y" });
  return draw(p, "shearWall", 1, [seg(4, 0, 12, 0), seg(4, 12, 12, 12), seg(0, 2, 0, 10), seg(16, 2, 16, 10)], {
    height: 9,
  });
}

describe("wind and seismic combinations of the frame", () => {
  const ctx = { ...designProject(newProject()).ctx, SDS: 1 };
  it("take each direction both ways, with the factors of ASCE 7 §2.4.1 and §2.4.5", () => {
    const c = frameCombos(ctx, ["D", "L", "WX", "EX", "EY"], false);
    const f = (label: string) => c.find((x) => x.label === label)?.factors;
    expect(f("0.6D - 0.6WX")).toEqual({ D: 0.6, WX: -0.6 });
    expect(f("0.46D + 0.7EY")).toEqual({ D: 0.46, EY: 0.7 });
    expect(f("1.105D + 0.75L - 0.525EX")).toEqual({ D: 1.105, L: 0.75, EX: -0.525 });
    expect(c.filter((x) => x.factors.EX)).toHaveLength(6);
    expect(c.filter((x) => x.factors.WX)).toHaveLength(6);
  });
  it("walls at an angle: 100 % + 30 % seismic, 75 % + 75 % wind; entered wind acts with every wind direction", () => {
    const c = frameCombos(ctx, ["D", "W", "WX", "WY", "EX", "EY"], true);
    expect(c.find((x) => x.label === "0.46D + 0.7(EX - 0.3EY)")?.factors).toMatchObject({ EX: 0.7, EY: -0.21 });
    expect(c.find((x) => x.label === "0.6D + 0.6(W - 0.75WX + 0.75WY)")?.factors).toMatchObject({
      W: 0.6,
      WX: -0.45,
      WY: 0.45,
    });
    expect(c.filter((x) => x.factors.EX || x.factors.EY).every((x) => x.factors.EX && x.factors.EY)).toBe(true);
    expect(c.filter((x) => x.factors.WX || x.factors.WY).every((x) => x.factors.W)).toBe(true);
  });
  it("no wind or seismic case: gravity only", () => {
    expect(frameCombos(ctx, ["D", "L"], false).map((x) => x.label)).toEqual(["D", "D + L"]);
  });
});

describe("shear walls on beams and posts", () => {
  let p: Project;
  let d: ProjectDesign;
  let r: FrameResult;
  beforeAll(() => {
    p = onPosts("(4) 1-3/4 × 11-7/8 LVL 2.0E");
    d = designProject(p);
    r = analyseFrame(p, d);
  });
  const member = (mark: string) => r.lateral!.members.find((m) => m.mark === mark)!;

  it("the overturning V h / b of each wall is in the frame and balances at its supports", () => {
    expect(r.model.cases.map((c) => c.id)).toEqual(expect.arrayContaining(["WX", "WY", "EX", "EY"]));
    for (const w of r.lateral!.walls) {
      const res = d.outcomes.get(w.wall.memberId)!.result as ShearWallResult;
      const c = w.wall.V.EX ? "EX" : "EY";
      expect(w.wall.V[c]).toBeCloseTo(res.demand.Eh, 6);
      expect(w.wall.P[c]).toBeCloseTo((res.demand.Eh * res.input.h) / 8, 6);
      expect(w.carried).toBe(true);
    }
    for (const o of r.lateral!.overturning) expect(o.R / o.M).toBeCloseTo(1, 6);
    for (const s of r.lateral!.stories) {
      // each line takes the larger of its flexible and rigid force: the story shear or a little more
      for (const q of [s.onE / s.E, s.onW / s.W]) {
        expect(q).toBeGreaterThan(1 - 1e-6);
        expect(q).toBeLessThan(1.1);
      }
    }
  });

  it("the beam takes the couple with overstrength, the post M / L with it, the pad M / L without", () => {
    const { omega, Omega0, rho, walls } = r.lateral!;
    expect(omega).toBeCloseTo(Omega0 / rho, 9);
    const w = walls.find((x) => x.wall.V.EY)!.wall;
    const M = w.V.EY! * w.h;
    // the 12 ft beam: chords at 2 and 10 ft; the corner studs of the wall take about 1 % straight to the posts
    const b = member("B-2");
    const couple = Math.abs(b.loads.reduce((s, l) => s + l.P! * l.x!, 0)) / (omega * M);
    expect(couple).toBeGreaterThan(0.98);
    expect(couple).toBeLessThan(1.0001);
    expect(b.loads.reduce((s, l) => s + l.P!, 0)).toBeCloseTo(0, 3);
    expect(Math.abs(member("P-1").loads[0].P!) / ((omega * M) / 12)).toBeCloseTo(1, 2);
    // the pad's governing way may be the wind one, with the roof wind pushing down
    const pad = member("PF-1");
    const Mpad = w.V[pad.way.slice(-2) as "EY" | "WY"]! * w.h;
    expect(Math.abs(pad.loads[0].P!) / (Mpad / 12)).toBeCloseTo(1, 2);
  });

  it("the beam's own design checks it at C_D = 1.6 in the combinations with E or W", () => {
    const b = member("B-2");
    const type = b.loads[0].type;
    const again = designProject({
      ...p,
      lateral: undefined,
      members: p.members.map((m) => (m.mark === "B-2" && m.kind === "beam" ? { ...m, extra: b.loads } : m)),
    });
    const m = p.members.find((x) => x.mark === "B-2")!;
    const res = again.outcomes.get(m.id)!.result;
    if (res?.kind !== "beam") throw new Error();
    const rows = res.design.combos.filter((c) => c.combo.factors[type]);
    expect(rows.every((c) => c.CD === 1.6)).toBe(true);
    const named = res.checks.filter((c) => new RegExp(`[\\d ]${type}\\b`).test(c.combo)).map((c) => c.ratio);
    expect(b.worst!.ratio).toBeCloseTo(
      Math.max(...rows.flatMap((c) => [c.fbRatio, c.fbRatioNeg, c.fvRatio]), ...named),
      6,
    );
  });

  it("the member designs are compared with gravity only; the results view shows the cases", () => {
    expect(r.compare.every((c) => !/[WE][XY]/.test(c.combo))).toBe(true);
    expect(frameChoices(r).cases).toContain("EX");
    // one end of each wall lifts in the case alone
    const v = frameView(r, d, "EY", p);
    expect(Math.min(...v.reactions.map((q) => q.value))).toBeLessThan(-100);
  });

  it("the model check names a beam that the overturning makes fail, and nothing when all pass", () => {
    const lateral = (q: Project) =>
      checkModel(q, designProject(q)).filter((f) => f.kind === "Lateral" && /B-|P-|PF-|SW-/.test(f.text));
    expect(lateral(p)).toEqual([]);
    const weak = lateral(onPosts("4x6"));
    // both beam marks, each on one line that selects its two locations
    expect(weak.map((f) => f.refs.length)).toEqual([2, 2]);
    expect(weak[0].text).toMatch(/^B-\d fails with the overturning of the shear walls on it/);
  });

  it("STAAD, SAP2000 and ETABS files carry the cases by type and their combinations", () => {
    const staad = toStaad(r, "T");
    expect(staad).toMatch(/LOADTYPE Seismic TITLE EX/);
    expect(staad).toMatch(/LOADTYPE Wind TITLE WY/);
    expect([...staad].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(toSap2000(r, "T")).toMatch(/LoadPat=EY {3}DesignType="?Quake/);
    expect(toEtabs(r, "T", levelRows(p))).toMatch(/LOADPATTERN "EX" {2}TYPE {2}"Seismic"/);
  });
});

describe("two-story house: stacked shear walls down to the strip footings", () => {
  it("story shears, overturning with the floor depth, and no beam or post takes part", () => {
    const own = twoStoryHouseProject();
    // flexible: the wall forces of a story add up to its shear exactly
    const p: Project = { ...own, lateral: { ...own.lateral!, distribution: "flexible" } };
    const d = designProject(p);
    const r = analyseFrame(p, d);
    const l = r.lateral!;
    for (const s of l.stories) expect(s.onE / s.E).toBeCloseTo(1, 6);
    // Σ over the stories of story shear × height, base to base
    const M = l.stories
      .filter((s) => s.dir === "X")
      .reduce((a, s) => a + s.E * p.lateral!.stories.find((q) => q.name === s.story)!.height, 0);
    const x = l.overturning.find((o) => o.case === "EX")!;
    expect(x.M / M).toBeGreaterThan(0.97);
    expect(x.M / M).toBeLessThan(1.03);
    expect(Math.abs(x.R / x.M - 1)).toBeLessThan(0.001);
    expect(l.members).toEqual([]);
    expect(l.walls.every((w) => w.pass)).toBe(true);
  });
});
