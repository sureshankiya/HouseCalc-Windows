import { beforeAll, describe, expect, it } from "vitest";
import { solveFrame, type FrameElement, type FrameNode } from "@/engine/analysis/frame3d";
import { designProject } from "@/engine/project/design";
import { DEFAULT_HOUSE, houseWizard } from "@/engine/project";
import { newProject } from "@/engine/project/example";
import { sizeStripBars } from "@/lib/autosize";
import type { Project } from "@/engine/project/schema";
import { toEtabs } from "@/lib/etabs";
import { combineCases, vectorOf, type CaseId, type FrameCombo } from "@/lib/frameLateral";
import { analyseFrame, type FrameResult } from "@/lib/frameModel";
import { liftOff, subgrade, type FrameSoil } from "@/lib/frameSoil";
import { onStruts, readStaad, toSap2000, toStaad } from "@/lib/interop";
import { checkModel } from "@/lib/modelCheck";
import { drawOn, type DrawSettings, type Target } from "@/lib/modelDraw";
import { levelRows, type DrawKind } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const E = 2.85e6;
/** a footing B × h (ft, in) and L ft long along X, on springs of ks (pci) every `step` ft */
function beamOnSoil(L: number, B: number, h: number, ks: number, step: number, stiff = 1) {
  const n = Math.round(L / step);
  const Iz = ((B * 12 * h ** 3) / 12) * stiff;
  const sec = { E, G: 0.4 * E, A: B * 12 * h, Iz, Iy: Iz, J: Iz };
  const A = (i: number) => B * step * (i === 0 || i === n ? 0.5 : 1);
  const nodes: FrameNode[] = Array.from({ length: n + 1 }, (_, i) => ({
    x: i * step,
    y: 0,
    z: 0,
    kz: ks * 144 * A(i),
    ...(i ? {} : { fix: [true, true, false, true, false, true] }),
  }));
  const els: FrameElement[] = Array.from({ length: n }, (_, i) => ({ i, j: i + 1, ...sec }));
  return { nodes, els, A, n, EI: E * Iz };
}

describe("beam on soil springs against closed-form solutions", () => {
  it("long footing, load in the middle: Δ = Pβ / 2k, M = P / 4β (Hetényi)", () => {
    const { nodes, els, n, EI } = beamOnSoil(120, 1.5, 18, 30, 0.5);
    const P = 20000;
    const sol = solveFrame(nodes, els, [{ id: "D", loads: [{ kind: "node", node: n / 2, F: [0, 0, -P, 0, 0, 0] }] }]);
    const k = 30 * 18; // lb/in per in
    const beta = (k / (4 * EI)) ** 0.25;
    const [c] = sol.cases;
    expect(-c.d[n / 2][2] / ((P * beta) / (2 * k))).toBeCloseTo(1, 2);
    expect(Math.abs(c.end[n / 2][0][5]) / (P / (4 * beta) / 12)).toBeCloseTo(1, 1);
    expect(c.R.reduce((s, r) => s + r[2], 0)).toBeCloseTo(P, 4);
  });

  // stiff footing, load outside the middle third: contact 3 (L/2 − e), q = 2 (P + W) / (B · contact)
  const L = 12;
  const B = 3;
  const lift = (P: number, x: number, W: number) => {
    const step = 0.25;
    const { nodes, els, A, n } = beamOnSoil(L, B, 24, 30, step, 1e4);
    const sol = solveFrame(nodes, els, [
      { id: "D", loads: [{ kind: "node", node: Math.round(x / step), F: [0, 0, -P, 0, 0, 0] }] },
    ]);
    const springs = nodes.map((_, i) => ({ node: i, A: A(i), W: (W * A(i)) / (B * L) }));
    const soil = { ks: 30, springs, strips: [], direct: new Map(), source: "" } as FrameSoil;
    const combo = { label: "D", factors: { D: 1 } } as FrameCombo;
    const r = liftOff(sol, soil, new Map<CaseId, number>([["D", 0]]), [combo]);
    const at = (i: number) => sol.cases[0].d[i][2] + (r.cases[0]?.d[i][2] ?? 0);
    const q = springs.map((s, i) => Math.max(0, s.W / s.A - 30 * 144 * at(i)));
    return { r, q, n, step, R: sol.cases[0].R.reduce((s, v, i) => s + v[2] + (r.cases[0]?.R[i][2] ?? 0), 0) };
  };
  it("lets go of the soil that would pull: q max and contact length of an eccentric load", () => {
    const P = 30000;
    const { r, q, step, R } = lift(P, 10, 0); // e = 4 ft
    const contact = 3 * (L / 2 - 4);
    expect(r.combos[0].factors).toEqual({ D: 1, "~1": 1 });
    expect(Math.max(...q) / ((2 * P) / (B * contact))).toBeCloseTo(1, 1);
    expect(Math.abs(q.filter((v) => v > 0).length * step - contact)).toBeLessThan(2 * step);
    expect(R).toBeCloseTo(P, 3);
  });
  it("the weight of the footing holds it down; a load inside the middle third changes nothing", () => {
    // e = P · 4 / (P + W) = 2 ft = L / 6 with W = P: just in contact
    const { r, q } = lift(30000, 10, 30600);
    expect(r.cases).toHaveLength(0);
    expect(Math.min(...q)).toBeGreaterThan(0);
    expect(Math.max(...q) / ((2 * 60600) / (B * L))).toBeCloseTo(1, 1);
  });
});

const seg = (x1: number, y1: number, x2: number, y2: number): Target => ({ a: [x1, y1], b: [x2, y2] });
const pt = (x: number, y: number): Target => ({ a: [x, y] });
function draw(p: Project, kind: DrawKind, level: number, at: Target[], o: Partial<DrawSettings> = {}): Project {
  const { id, z, height } = levelRows(p)[level];
  const s: DrawSettings = { levelId: id, z, height, offset: 0, section: "", marks: "typical", ...o };
  return follow(p, drawOn(p, kind, at, s).project).project;
}

describe("strip footings on soil springs in the 3D frame", () => {
  let house: Project;
  let rigid: FrameResult;
  let r: FrameResult;
  beforeAll(() => {
    house = twoStoryHouseProject();
    const d = designProject(house);
    rigid = analyseFrame({ ...house, footingSprings: undefined }, d);
    r = analyseFrame({ ...house, footingSprings: true }, d);
  });

  it("k_s from the allowable pressure, or as entered", () => {
    expect(subgrade(house).ks).toBeCloseTo(1500 / 48, 6);
    const p = { ...house, criteria: { ...house.criteria, soil: { ...house.criteria.soil, ks: 100 } } };
    expect(subgrade(p)).toEqual({ ks: 100, source: "entered" });
  });

  it("is off by default: no springs, no strips", () => {
    expect(rigid.soil).toBeUndefined();
    expect(rigid.model.nodes.some((n) => n.kz)).toBe(false);
  });

  it("every case is in equilibrium, and the footings take what the rigid supports took", () => {
    expect(r.sol.auto.filter((a) => a.dof < 3)).toEqual([]);
    r.model.cases.forEach((c, i) => {
      let applied = 0;
      let gross = 1;
      for (const l of c.loads) {
        const P = l.kind === "node" ? -l.F[2] : l.kind === "point" ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1);
        applied += P;
        gross += Math.abs(P);
      }
      expect(Math.abs(r.sol.cases[i].R.reduce((s, v) => s + v[2], 0) - applied)).toBeLessThan(1e-6 * gross);
      expect(Math.abs(r.reactions.reduce((s, q) => s + q.v[c.id as CaseId], 0) - applied)).toBeLessThan(1e-6 * gross);
    });
    for (const f of rigid.footings) {
      const g = r.footings.find((q) => q.mark === f.mark && q.k === f.k)!;
      expect(Math.abs(g.asd - f.asd) / f.asd, f.mark).toBeLessThan(0.02);
    }
  });

  it("the soil area is the area of the footings, the pads cast with them once", () => {
    let area = 0;
    for (const m of house.members)
      if (m.kind === "footing")
        area += m.type === "pad" ? 2 * 16 : m.B * Math.hypot(m.plan!.x2! - m.plan!.x1, m.plan!.y2! - m.plan!.y1);
    // less the strips inside the pads: PF-1 at (24, 14) has 2 ft of F-5 and of F-7, at (48, 14) 4 ft of F-6
    area -= 2 * 2.5 + 2 * 2 + 4 * 2.5;
    expect(r.model.soil!.springs.reduce((s, q) => s + q.A, 0)).toBeCloseTo(area, 3);
  });

  it("the pressure under a strip carries its loads: checks pass on every strip of the house", () => {
    expect(r.soil!.strips.map((s) => s.mark).sort()).toEqual(["F-1", "F-2", "F-3", "F-4", "F-5", "F-6", "F-7"]);
    for (const s of r.soil!.strips) {
      expect(s.pass, s.mark).toBe(true);
      expect(s.contact.share).toBe(1);
      expect(s.pressure.demand).toBeGreaterThan(400);
      expect(s.settlement.max).toBeLessThan(0.25);
    }
  });

  it("the model check names a strip that fails, and nothing when all pass", () => {
    const at = (q: Project) => checkModel(q, designProject(q)).filter((f) => f.kind === "Footing");
    expect(at(house)).toEqual([]);
    const weak = structuredClone(house);
    // the strip, and the footing of the same line under its shear walls
    const both = ["F-6", ...r.model.soil!.strips.find((s) => s.mark === "F-6")!.wide.flatMap((q) => q.mark ?? [])];
    expect(both.length).toBe(2);
    for (const m of weak.members)
      if ((m.kind === "footing" || m.kind === "holdownFooting") && both.includes(m.mark))
        m.longitudinal = { size: "#5", top: 2, bottom: 2 };
    const [found, ...more] = at(weak);
    expect(more).toEqual([]);
    expect(found.text).toMatch(/^F-6 on soil springs fails: bending, bottom, D\/C 1\.\d\d/);
    expect(at({ ...weak, footingSprings: undefined })).toEqual([]);
  });

  it("exports: STAAD springs read back, and the struts of the other files, give the same movements", () => {
    const same = (d: number[][][]) =>
      r.model.cases.forEach((_, c) =>
        r.model.nodes.forEach((_, n) => expect(Math.abs(d[c][n][2] - r.sol.cases[c].d[n][2])).toBeLessThan(2e-4)),
      );
    const text = toStaad(r, "T");
    expect(text.match(/KFY/g)!.length).toBeGreaterThan(200);
    const back = readStaad(text);
    expect(back.warnings).toEqual([]);
    same(back.sol.cases.map((c) => c.d));
    const { model } = onStruts(r);
    expect(model.nodes.some((n) => n.kz)).toBe(false);
    same(solveFrame(model.nodes, model.els, model.cases).cases.map((c) => c.d));
    const n = r.model.soil!.springs.length;
    expect(toSap2000(r, "T")).toContain(`Frame=${r.model.els.length + n} `);
    expect(toEtabs(r, "T", [{ name: "L1", z: 0 }])).toMatch(/Struts 1 ft long/);
  });

  it("where the overturning of the shear walls lifts a footing: no soil pulls, and each combination balances", () => {
    const sized = houseWizard(newProject(), { ...DEFAULT_HOUSE });
    // hold-down footings 2 ft narrower than sized (sized wider since w_D leaves out the wall weight), so one lifts
    const p = {
      ...sized,
      members: sized.members.map((m) => (m.kind === "holdownFooting" ? { ...m, B: m.B - 2 } : m)),
    };
    const w = analyseFrame({ ...p, footingSprings: true }, designProject(p));
    const { springs, ks } = w.model.soil!;
    const lifted = w.combos.filter((c) => Object.keys(c.factors).some((t) => t.startsWith("~")));
    expect(lifted.length).toBeGreaterThan(0);
    expect(Math.min(...w.soil!.strips.map((s) => s.contact.share))).toBeLessThan(1);
    const sum = (i: number) => w.sol.cases[i].R.reduce((s, v) => s + v[2], 0);
    for (const c of lifted) {
      // the correction takes nothing from the total
      const id = Object.keys(c.factors).find((t) => t.startsWith("~")) as CaseId;
      expect(Math.abs(sum(w.ix.get(id)!))).toBeLessThan(1);
      for (const s of springs) {
        const u = combineCases(
          vectorOf(w.ix, (i) => w.sol.cases[i].d[s.node][2]),
          c,
        );
        const R = combineCases(
          vectorOf(w.ix, (i) => w.sol.cases[i].R[s.node][2]),
          c,
        );
        // on the soil: the spring; off it: the weight of the footing hangs there
        const hang = (c.factors.D ?? 0) * s.W;
        const k = ks * 144 * s.A;
        expect(Math.abs(R - Math.max(-hang, -k * u))).toBeLessThan(1 + 1e-3 * k * Math.abs(u));
      }
    }
  });

  it("the footing designed under a shear wall gives the strip of its line its size and bars", () => {
    const p = houseWizard(newProject(), { ...DEFAULT_HOUSE });
    const w = analyseFrame({ ...p, footingSprings: true }, designProject(p));
    const strip = w.soil!.strips.find((s) => s.mark === "F-4")!;
    const f = p.members.find((m) => m.mark === "F-4")!;
    const under = p.members.find((m) => strip.under[0].startsWith(`${m.mark} `))!;
    if (f.kind !== "footing" || under.kind !== "holdownFooting") throw new Error("not the footings");
    expect(under.B).toBeGreaterThan(f.B);
    expect(under.h).toBeGreaterThan(f.h);
    const els = w.model.objs.find((o) => o.key === strip.key)!.els;
    for (const e of els) expect(w.model.els[e].A).toBeCloseTo(under.B * 12 * under.h, 6);
    // its bars: 2 #4 at the bottom, less than the minimum steel, cover 4/3 of the moment
    const d = under.h - p.criteria.concrete.cover - 0.25;
    const a = (0.4 * 60000) / (0.85 * p.criteria.concrete.fc * under.B * 12);
    expect(under.longitudinal).toMatchObject({ size: "#4", bottom: 2 });
    expect(strip.bottom.capacity).toBeCloseTo((0.75 * 0.9 * 0.4 * 60000 * (d - a / 2)) / 12, -1);
  });

  it("bars for the wizard house: every strip passes, nothing but the bars changes, the footings of a line share them", () => {
    const p = houseWizard(newProject(), { ...DEFAULT_HOUSE });
    const q = sizeStripBars(p);
    const d = designProject(q);
    const w = analyseFrame(q, d);
    expect(w.soil!.strips.filter((s) => !s.pass)).toEqual([]);
    expect(q.members.filter((m) => !d.outcomes.get(m.id)?.result?.pass)).toEqual([]);
    const bare = (x: Project) => x.members.map((m) => ({ ...m, longitudinal: undefined }));
    expect(bare(q)).toEqual(bare(p));
    const bars = (x: Project, mark: string) => {
      const m = x.members.find((y) => y.mark === mark)!;
      return m.kind === "footing" || m.kind === "holdownFooting" ? m.longitudinal : undefined;
    };
    for (const s of w.soil!.strips)
      for (const { mark } of w.model.soil!.strips.find((x) => x.key === s.key)!.wide)
        if (mark) expect(bars(q, mark)).toEqual(bars(q, s.mark));
    // a footing that is there already keeps its bars, and so does a line that passes
    const old = { ...p, members: p.members.map((m) => (m.mark === "F-1" ? { ...m, status: "existing" as const } : m)) };
    expect(bars(sizeStripBars(old), "F-1")).toEqual(bars(p, "F-1"));
    expect(sizeStripBars(q).members).toEqual(q.members);
  });

  it("a short strip under one post presses evenly, and a wall with uplift on a light footing lifts off", () => {
    let p = newProject();
    p.structures[0].levels = [0, 10].map((elevation, i) => ({
      id: `L${i}`,
      name: `Level ${i + 1}`,
      number: i + 1,
      elevation,
    }));
    p = draw(p, "footing" as DrawKind, 0, [seg(0, 0, 4, 0), seg(16, 0, 20, 0)]);
    p = draw(p, "beam", 1, [seg(2, 0, 18, 0)], { section: "6x12" });
    p = draw(p, "post", 0, [pt(2, 0), pt(18, 0)], { height: 10 - 11.5 / 12 });
    for (const m of p.members)
      if (m.kind === "beam") m.extra = [{ kind: "point", type: "L", label: "P", P: 8000, x: 8 }];
    const f = p.members.find((m) => m.kind === "footing")!;
    if (f.kind !== "footing") throw new Error();
    const run = (q: Project) => analyseFrame({ ...q, footingSprings: true }, designProject(q));
    const a = run(p);
    expect(a.soil!.strips).toHaveLength(2);
    const [s] = a.soil!.strips;
    const load = a.footings.find((q) => q.k === 0)!.asd;
    const W = a.model.soil!.springs.reduce((t, q) => t + q.W, 0) / 2;
    expect(s.pressure.demand / ((load + W) / (f.B * 4))).toBeGreaterThan(1);
    expect(s.pressure.demand / ((load + W) / (f.B * 4))).toBeLessThan(1.05);
    expect(s.loose).toBeUndefined();
    // 8 kip of uplift at the beam: more than all the weight
    const up = structuredClone(p);
    for (const m of up.members)
      if (m.kind === "beam") m.extra = [{ kind: "point", type: "W", label: "P", P: -20000, x: 8 }];
    const b = run(up);
    expect(b.soil!.lifted).toBeGreaterThan(0);
    expect(b.soil!.strips.every((q) => q.loose && !q.pass)).toBe(true);
  });
});
