import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportPackage } from "@/components/report/ReportPackage";
import { buildPackage } from "@/components/report/package";
import { analyseBuilding, type BuildingInput } from "@/engine/lateral/building";
import { analyseProjectBuilding } from "@/engine/project/building";
import { designProject } from "@/engine/project/design";
import { sanMiguelProject } from "@/engine/project/sanMiguel";

const G = 386.09;
const story = (id: string, W: number, Fx: number) => ({
  id,
  name: id,
  h: 9,
  W,
  cm: { x: 20, y: 15 },
  Fx,
  wind: { X: 1000, Y: 1500 },
  P: W,
});
const box = (storyId: string, k: number) => [
  { id: `${storyId}A`, name: "A", storyId, dir: "X" as const, pos: 0, k },
  { id: `${storyId}B`, name: "B", storyId, dir: "X" as const, pos: 30, k },
  { id: `${storyId}1`, name: "1", storyId, dir: "Y" as const, pos: 0, k },
  { id: `${storyId}2`, name: "2", storyId, dir: "Y" as const, pos: 40, k },
];
const base = { plan: { Lx: 40, Ly: 30 }, Cd: 4, Ie: 1, driftFactor: 0.02 };

describe("building lateral model (rigid diaphragms)", () => {
  it("one story: periods, accidental torsion, drift and P-delta by hand", () => {
    const inp: BuildingInput = { ...base, stories: [story("S1", 20000, 3000)], lines: box("S1", 10000) };
    const r = analyseBuilding(inp);
    const m = 20000 / G;
    // translation: ω² = 2k / m; torsion: Σ k d² × 144 / (m (Lx² + Ly²) / 12 × 144)
    const Tx = 2 * Math.PI * Math.sqrt(m / 20000);
    const Tz = (2 * Math.PI) / Math.sqrt((10000 * 144 * (2 * 225 + 2 * 400)) / (m * 30000));
    expect(r.modes[0].T).toBeCloseTo(Tx, 4);
    expect(r.modes[2].T).toBeCloseTo(Tz, 4);
    expect(r.modes[2].dominant).toBe("RZ");
    expect(r.modes.reduce((a, x) => a + x.mass.X, 0)).toBeCloseTo(1, 6);

    // EX+: force at y_cm + 1.5 ft → T = 4,500 lb-ft; line B (y = 30) takes 1,500 + 54 lb
    const ex = r.cases.find((c) => c.id === "EX+")!;
    expect(ex.lines.S1B).toBeCloseTo(1554, 1);
    expect(ex.lines.S1A).toBeCloseTo(1446, 1);
    expect(Math.abs(ex.lines.S12)).toBeCloseTo(72, 1);
    expect(ex.stories[0].driftMax).toBeCloseTo(0.1554, 4);
    expect(ex.stories[0].ratio).toBeCloseTo(0.1554 / 0.15, 4);

    const dX = r.drift.find((d) => d.dir === "X")!;
    expect(dX.delta).toBeCloseTo(4 * 0.1554, 4);
    expect(dX.allow).toBeCloseTo(0.02 * 108, 6);
    const pX = r.pdelta.find((d) => d.dir === "X")!;
    // θ = P_x Δ I_e / (V_x h_sx C_d)
    expect(pX.theta).toBeCloseTo((20000 * 4 * 0.1554) / (3000 * 108 * 4), 5);
    expect(pX.status).toBe("ignore");
    expect(pX.thetaMax).toBeCloseTo(0.125, 6);
    expect(pX.analysis).toBeGreaterThan(1);
    expect(pX.analysis).toBeLessThan(pX.ad + 0.001);
  });

  it("two equal stories: ω² = (3 ∓ √5)/2 · k / m (shear building)", () => {
    const inp: BuildingInput = {
      ...base,
      stories: [story("S1", 20000, 1000), story("S2", 20000, 2000)],
      lines: [...box("S1", 10000), ...box("S2", 10000)],
    };
    const r = analyseBuilding(inp);
    const k = 20000;
    const m = 20000 / G;
    const tx = r.modes.filter((x) => x.dominant === "X").map((x) => x.T);
    expect(tx[0]).toBeCloseTo((2 * Math.PI) / Math.sqrt(((3 - Math.sqrt(5)) / 2) * (k / m)), 4);
    expect(tx[1]).toBeCloseTo((2 * Math.PI) / Math.sqrt(((3 + Math.sqrt(5)) / 2) * (k / m)), 4);
    // first story carries the base shear: the X lines sum to 3,000 lb
    const ex = r.cases.find((c) => c.id === "EX-")!;
    expect(ex.lines.S1A + ex.lines.S1B).toBeCloseTo(3000, 3);
    expect(ex.lines.S2A + ex.lines.S2B).toBeCloseTo(2000, 3);
    // P-delta: P_x of story 1 is both levels
    expect(r.pdelta[0].Px).toBe(40000);
  });

  it("a story without lines in one direction is rejected", () => {
    const inp: BuildingInput = {
      ...base,
      stories: [story("S1", 20000, 3000)],
      lines: box("S1", 10000).filter((l) => l.dir === "X"),
    };
    expect(() => analyseBuilding(inp)).toThrow(/no Y-direction wall line/);
  });

  it("project model (San Miguel copy): lines from the designed shear walls, report sheet", () => {
    const p = { ...sanMiguelProject(), buildingReport: true };
    const d = designProject(p);
    const b = analyseProjectBuilding(p, d);
    expect(b.skipped).toEqual([]);
    expect(b.input.lines.length).toBe(p.lateral!.lines.length);
    // the base shear of every ELF case is carried by the lines of that direction
    const V = b.input.stories.reduce((a, s) => a + s.Fx, 0);
    const ex = b.cases.find((c) => c.id === "EX+")!;
    const sumX = b.input.lines.filter((l) => l.dir === "X").reduce((a, l) => a + ex.lines[l.id], 0);
    expect(sumX).toBeCloseTo(V, 3);
    expect(b.T.X).toBeGreaterThan(0);
    const entries = buildPackage(p, d);
    expect(entries.some((e) => e.kind === "building")).toBe(true);
    const html = renderToStaticMarkup(createElement(ReportPackage, { project: p, design: d, entries }));
    expect(html).toContain("Building lateral analysis — 3D rigid-diaphragm model");
    expect(html).toContain("Periods and effective modal mass");
    expect(html).not.toContain("could not be run");
  });
});
