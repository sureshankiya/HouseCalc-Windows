import { describe, expect, it } from "vitest";
import type { LoadVector } from "../src/engine/core/loads";
import { risersFor, type StairResult } from "../src/engine/members/stair";
import { designProject } from "../src/engine/project/design";
import { newProject } from "../src/engine/project/example";
import type { Project, StairSpec } from "../src/engine/project/schema";
import { newMemberSpec } from "../src/engine/project/templates";
import { connectionSchedule } from "../src/lib/connections";
import { projectDetails } from "../src/lib/details";
import { planSheets } from "../src/lib/framingPlans";
import { isBeam } from "../src/lib/kinds";
import { findLoadPath, instances } from "../src/lib/loadPath";
import { buildMember, type Placed } from "../src/lib/model3d";
import { drawMember, levelRows, toSeg, type DrawKind, type DrawOptions, type P2 } from "../src/lib/modelEdit";
import { follow, followSizes } from "../src/lib/modelFollow";
import { storyLevels } from "../src/lib/modelGroup";
import { cutOpening, openingHost } from "../src/lib/modelOpening";
import { setStoryHeight } from "../src/lib/modelSetup";
import { addStair, stairPlan, type StairOptions } from "../src/lib/modelStair";
import { flightOn } from "../src/lib/stairs";

const DF12 = { kind: "sawn", species: "DF-L", grade: "No.2", size: "2x12", plies: 1 } as const;
const stairSpec = (p: Project, over: Partial<StairSpec> = {}): StairSpec => ({
  ...(newMemberSpec(p, "stair", p.structures[0].id, p.structures[0].levels[0].id) as StairSpec),
  ...over,
});
const design = (over: Partial<StairSpec> = {}, cycleId: Project["cycleId"] = "IBC2021"): StairResult => {
  const p: Project = { ...newProject(), cycleId };
  const m = stairSpec(p, over);
  const r = designProject({ ...p, members: [m] }).outcomes.get(m.id)!;
  if (!r.result) throw new Error(r.error);
  return r.result as StairResult;
};
const check = (r: StairResult, name: string) => r.checks.find((c) => c.name.startsWith(name))!;

describe("stair stringers", () => {
  // AWC DCA 6 (2015) commentary: 5.1 in. left under the notches of a 2x12 at 7.75:10, size factor of the 2x12. Its
  // longest cut stringer (6 ft 0 in.) and longest solid stringer (13 ft 3 in.), 18 in. apart under 50 psf, come
  // to the same bending stress with that depth
  it("carries on the depth left under the notches, as the AWC deck guide", () => {
    const at = { rise: (14 * 7.75) / 12, risers: 14, treadDepth: 10, material: DF12 };
    const [cut, solid] = [design({ ...at, cut: true }), design({ ...at, cut: false })];
    expect(cut.throat).toBeCloseTo(5.1, 1);
    expect(solid.throat).toBe(11.25);
    const stress = (r: StairResult, L: number) => (12 * 50 * 1.5 * L ** 2) / 8 / r.design.mat.S;
    expect(stress(cut, 6) / stress(solid, 13.25)).toBeCloseTo(1, 1);
    expect(cut.design.factors.CF).toBe(1);
  });

  it("agrees with a hand calculation of a cut stringer", () => {
    // 9 ft in 14 risers of 7.714 in., 13 treads of 10 in.: 10 ft 10 in.; (3) 2x12 in 36 in.: 17.25 in. apart
    const r = design({ material: DF12 });
    const L = 130 / 12;
    const cos = 10 / Math.hypot(108 / 14, 10);
    expect(r.flight.run).toBeCloseTo(L, 9);
    expect(r.spacing).toBeCloseTo(17.25 / 12, 9);
    const d = 11.25 - ((108 / 14) * 10) / Math.hypot(108 / 14, 10);
    expect(r.throat).toBeCloseTo(d, 9);
    // 10 + 40 psf on 17.25 in., the weight of the whole 2x12 along the slope
    const sw = r.design.mat.selfWeight / cos;
    const w = (50 * 17.25) / 12 + sw;
    const M = (w * L ** 2) / 8;
    const fb = (12 * M) / ((1.5 * d ** 2) / 6);
    // three stringers 24 in. apart at most: C_r = 1.15
    expect(check(r, "Bending").demand).toBeCloseTo(fb, 0);
    expect(r.design.factors.Cr).toBe(1.15);
    // vertical deflection of a slope under 57.5 plf of live load: 5 w L⁴ / (384 E I cos)
    const wL = (40 * 17.25) / 12;
    const I = (1.5 * d ** 3) / 12;
    const live = (5 * (wL / 12) * (L * 12) ** 4) / (384 * 1.6e6 * I * cos);
    expect(check(r, "Deflection, live").demand).toBeCloseTo(live, 3);
    // the header gets the flight over its width: half of 50 psf on the run, half the weight of three stringers
    const head = r.reactions[1];
    expect(head.name).toBe("Head");
    expect(head.perFoot!.L).toBeCloseTo((40 * L) / 2, 3);
    expect(head.perFoot!.D).toBeCloseTo((10 * L) / 2 + (3 * sw * L) / 2 / 3, 3);
    // and the stringer its own share
    expect(head.byType.L).toBeCloseTo((wL * L) / 2, 3);
  });

  it("carries the extra loads of every stringer to the header", () => {
    const extra = [{ kind: "point" as const, type: "D" as const, label: "Landing post", P: 100, x: 0 }];
    const [a, b] = [design(), design({ extra: [{ ...extra[0], x: design().flight.run / 2 }] })];
    expect(b.reactions[1].perFoot!.D - a.reactions[1].perFoot!.D).toBeCloseTo((3 * 50) / 3, 3);
  });

  it("checks a sawn tread flat, for 300 lb on it or the uniform load", () => {
    const r = design({ material: DF12, stringers: 2, treads: { species: "DF-L", grade: "No.2", size: "2x12" } });
    // 34.5 in. between two stringers: 300 lb at the middle of an 11.25 x 1.5 board, its weight on it
    const t = r.tread!;
    expect(t.mat.S).toBeCloseTo((11.25 * 1.5 ** 2) / 6, 9);
    const M = (300 * 34.5) / 4 + (t.mat.selfWeight / 12) * (34.5 ** 2 / 8);
    expect(check(r, "Tread — Bending").demand).toBeCloseTo(M / t.mat.S, 0);
    expect(t.factors.Cfu).toBe(1.2);
    expect(design().tread).toBeUndefined();
  });

  it("holds risers, treads and width to the stair limits of the residential code", () => {
    expect(risersFor(9)).toBe(14);
    expect(risersFor((14 * 7.75) / 12)).toBe(14);
    expect(design().pass).toBe(true);
    const steep = design({ risers: 13 });
    expect(check(steep, "Greatest riser height").pass).toBe(false);
    expect(steep.pass).toBe(false);
    expect(check(design({ treadDepth: 9.5 }), "Least tread depth").pass).toBe(false);
    expect(check(design({ width: 2.75 }), "Least clear width").pass).toBe(false);
    expect(check(design({ rise: 13, risers: 21 }), "Greatest rise of").pass).toBe(false);
    // the 2024 edition moved the section
    expect(check(design(), "Greatest riser height").name).toContain("IRC R311.7");
    expect(check(design({}, "2025"), "Greatest riser height").name).toContain("CRC R318.7");
  });

  it("offers a stringer that works, and says so when nothing is left under the notches", () => {
    // a storey-high flight on cut 2x12s fails: the AWC guide stops them at 6 ft
    expect(design({ material: DF12 }).pass).toBe(false);
    expect(design({ material: DF12, stringers: 4 }).alternatives?.lightest).toBe("2x14");
    expect(() => design({ material: { ...DF12, size: "2x6" } })).toThrow(/under the notches/);
  });
});

/** a floor on two walls 14 ft apart with an opening for the flight along the joists; its header at y = 13 */
const stairwell = () => {
  let p = newProject();
  p = { ...p, structures: p.structures.map((s, i) => (i ? s : { ...s, levels: storyLevels([9, 9]) })) };
  const rows = levelRows(p);
  const edit = (fn: (p: Project) => Project) => void (p = follow(p, fn(p)).project);
  const draw = (kind: DrawKind, level: number, a: P2, b: P2, o: Partial<DrawOptions> = {}) =>
    edit((q) => drawMember(q, kind, rows[level].id, a, b, { z: rows[level].z, height: 9, ...o }).project);
  draw("wall", 0, [0, 0], [24, 0]);
  draw("wall", 0, [0, 14], [24, 14]);
  draw("joist", 1, [0, 0], [24, 14], { dir: "Y" });
  edit((q) => cutOpening(q, openingHost(q, rows[1].id, [8, 2], [11, 13]), [8, 2], [11, 13]).project);
  const stair = () => p.members.find((m) => m.kind === "stair") as StairSpec;
  return { edit, draw, rows, stair, now: () => p };
};
const OPTIONS: StairOptions = { from: "top", rise: 0, tread: 10, width: 3, stringers: 3 };

describe("stairs in the model", () => {
  it("goes down from the header it is clicked at, and loads it", () => {
    const w = stairwell();
    const on = (p: Project) => {
      const at = instances(p).find(
        (i) => isBeam(i.m) && toSeg([9.5, 13], i.a, i.b) < 0.3 && Math.abs(i.a[1] - i.b[1]) < 1,
      )!;
      const r = designProject(p).outcomes.get(at.m.id)!.result as unknown as { reactions: { byType: LoadVector }[] };
      return { id: at.m.id, L: r.reactions.reduce((s, x) => s + x.byType.L, 0) };
    };
    const before = on(w.now());
    // the corner at the header, then down and across
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    const m = w.stair();
    expect(m).toMatchObject({ rise: 9, risers: 14, levelId: w.rows[0].id });
    // 13 treads of 10 in. south of the header, 3 ft wide, up toward it
    expect(m.plan).toMatchObject({ x2: 8, y2: 13, x1: 11, dir: "Y", z: 0 });
    expect(m.plan!.y1).toBeCloseTo(13 - 130 / 12, 2);
    // the head: 40 psf on half the run and 3 ft
    const after = on(w.now());
    expect(after.id).toBe(before.id);
    expect(after.L - before.L).toBeCloseTo((40 * 3 * (130 / 12)) / 2, 0);
    const links = w.now().members.flatMap((x) => x.links.filter((l) => l.sourceId === m.id));
    expect(links).toMatchObject([{ support: 1, kind: "line" }]);
  });

  it("stands on a slab, or wants a footing under its foot", () => {
    const w = stairwell();
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    const foot = () => findLoadPath(w.now(), designProject(w.now())).issues.filter((i) => i.memberId === w.stair().id);
    expect(foot()).toMatchObject([{ support: "Foot", gap: { standing: true } }]);
    w.draw("slabOnGrade", 0, [0, 0], [24, 14]);
    expect(foot()).toEqual([]);
    // a flight with nothing at its head says so
    w.edit((q) => addStair(q, w.rows[0], [20, 7], [22, 1], OPTIONS).project);
    const loose = findLoadPath(w.now(), designProject(w.now())).issues;
    expect(loose.some((i) => i.support === "Head" && /cut the floor opening/.test(i.text) && !i.gap)).toBe(true);
  });

  it("is drawn from floor to floor, on the notched depth", () => {
    const w = stairwell();
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    const m = w.stair();
    const { physical, panels, analytical } = buildMember(m as Placed, undefined, [0, 0])!;
    const boards = physical.filter((s) => Math.abs(s.a[2] - s.b[2]) < 1e-9);
    const stringers = physical.filter((s) => Math.abs(s.a[2] - s.b[2]) > 1e-9);
    expect(stringers.length).toBe(3);
    const throat = 14 - ((108 / 14) * 10) / Math.hypot(108 / 14, 10);
    expect(stringers[0].d * 12).toBeCloseTo(throat, 6);
    // the last riser ends at the floor above but for the thickness of a tread; the first starts on the floor
    const tops = boards.map((s) => s.a[2] + s.d / 2);
    expect(Math.max(...tops)).toBeCloseTo(9 - 1 / 12, 6);
    expect(Math.min(...boards.map((s) => s.a[2] - s.d / 2))).toBeCloseTo(0, 6);
    // 13 treads at even steps
    const treads = boards.filter((s) => s.w > 0.5).map((s) => s.a[2] + s.d / 2);
    expect(treads.length).toBe(13);
    treads.forEach((z, i) => expect(z).toBeCloseTo(((i + 1) * 9) / 14, 6));
    // two sides of 13 teeth on 3 stringers, none below the floor
    expect(panels!.length).toBe(78);
    expect(Math.min(...panels!.flatMap((q) => q.pts.map((v) => v[2])))).toBeGreaterThan(-1e-9);
    expect(analytical.lines.length).toBe(3);
  });

  it("keeps its head in place when its treads, risers or width change, and follows the floor above", () => {
    const w = stairwell();
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    const change = (over: Partial<StairSpec>) => {
      const p = w.now();
      const next = { ...p, members: p.members.map((m) => (m.kind === "stair" ? { ...m, ...over } : m)) } as Project;
      return followSizes(p, next).members.find((m) => m.kind === "stair") as StairSpec;
    };
    const head = { x2: 8, y2: 13 };
    const wide = change({ width: 3.5, treadDepth: 11 });
    expect(wide.plan).toMatchObject({ ...head, x1: 11.5 });
    expect(wide.plan!.y1).toBeCloseTo(13 - 143 / 12, 2);
    // the story a foot higher: 10 ft in 16 risers of 7-1/2 in.
    const up = follow(w.now(), setStoryHeight(w.now(), w.rows[0].id, 10)).project;
    const m = up.members.find((x) => x.kind === "stair") as StairSpec;
    expect([m.rise, m.risers]).toEqual([10, 16]);
    expect(m.plan!.y1).toBeCloseTo(13 - 150 / 12, 2);
    // from the bottom up, and at an angle
    const s = stairPlan(w.stair(), [0, 0], [1, 6], "bottom");
    expect(s).toMatchObject({ x1: 0, y1: 0, x2: 3, dir: "Y" });
    const t = flightOn(stairPlan(w.stair(), [0, 0], [6, 7], "bottom", 45));
    expect(t.u[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect([t.run, t.width].map((v) => Math.round(v * 100) / 100)).toEqual([10.83, 3]);
  });

  it("is on the plan of the floor it goes up to, dashed on its own, with its schedule row and details", () => {
    const w = stairwell();
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    w.draw("slabOnGrade", 0, [0, 0], [24, 14]);
    const d = designProject(w.now());
    const sheets = planSheets(w.now(), d);
    const framing = sheets.find((s) => s.kind === "framing")!;
    const row = framing.schedule.rows.find((r) => r[0] === "STAIR-1")!;
    expect(row.slice(1, 4)).toEqual(["STAIR STRINGERS", "(3) 1-3/4X14 LSL 1.55E CUT STRINGERS", "1"]);
    expect(row[4]).toMatch(/^14 RISERS @ 7-11\/16"; 13 TREADS @ 10"; 3′-0″ WIDE X 10′-10″ RUN; .*7-7\/8" MIN\. UNDER/);
    expect(sheets.find((s) => s.kind === "walls")!.below.map((l) => l.m.mark)).toEqual(["STAIR-1"]);
    expect(
      projectDetails(w.now(), d)
        .filter((x) => x.marks.includes("STAIR-1"))
        .map((x) => x.title),
    ).toEqual(["STAIR STRINGER AT SLAB", "STAIR STRINGER AT HEAD"]);
  });

  it("hangs each stringer from the header: no hanger is taken without one listed for stairs", () => {
    const w = stairwell();
    w.edit((q) => addStair(q, w.rows[0], [8, 13], [10, 5], OPTIONS).project);
    const joint = (p: Project) => connectionSchedule(p, designProject(p)).find((x) => x.sourceId === w.stair().id)!;
    const j = joint(w.now());
    expect(j).toMatchObject({ code: "hanger", supportName: "Head", status: "select", unit: "lb" });
    // one stringer: half the run by its spacing under 40 psf
    const spacing = (36 - 1.75) / 2 / 12;
    expect(j.R.L).toBeCloseTo((40 * spacing * (130 / 12)) / 2, 0);
    expect(j.places[0].along!.map((x) => Math.round(x * 100) / 100)).toEqual([0.07, 1.5, 2.93]);
    const [q] = w.now().hardware.filter((h) => h.kind === "hanger");
    const listed = { ...q, id: "own", description: "stair stringer hanger", size: undefined, down: { "100": 1000 } };
    expect(joint({ ...w.now(), hardware: [listed] })).toMatchObject({ status: "suggested", hardwareId: "own" });
  });
});
