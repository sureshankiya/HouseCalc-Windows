/** PU-# cold-formed Z / C purlin (fix plan 5.1): analysis, strength regions, R-factor, nesting. */
import { describe, expect, it } from "vitest";
import { contextOf, exampleProject } from "@/engine/project";
import { designPurlin, rFactor, type PurlinInput } from "@/engine/members/purlin";

const ctx = contextOf(exampleProject());
const base: PurlinInput = {
  id: "p",
  mark: "PU-1",
  description: "",
  shape: "C",
  D: 8,
  B: 2.5,
  d: 0.75,
  theta: 90,
  t: 0.075,
  R: 0.1875,
  Fy: 55000,
  spans: [20],
  spacing: 5,
  sagRods: 1,
  roof: "throughFastened",
  deadPsf: 3,
  roofLive: 20,
  snow: 0,
  Wup: 0,
  Wdown: 0,
  deflWindFactor: 0.42,
  deflLimit: 180,
  Cb: 1,
};
/** 8Z3.25 × 0.120 in, sag rods at third points (QDS New 70); lip / radius are assumptions */
const z120: PurlinInput = {
  ...base,
  shape: "Z",
  B: 3.25,
  d: 0.91,
  theta: 50,
  t: 0.12,
  R: 0.25,
  spans: [16],
  sagRods: 2,
  roofLive: 0,
  Wup: 60,
};

describe("purlin — simple span", () => {
  it("gravity: M = wL²/8 against the deck-braced top flange (local, distortional)", () => {
    const r = designPurlin(ctx, base);
    const w = 3 * 5 + r.selfWeight + 20 * 5;
    expect(r.gov.combo.label).toBe("D + Lr");
    expect(r.gov.M).toBeCloseTo((w * 400 * 12) / 8, 0);
    expect(r.gov.x).toBeCloseTo(10, 6);
    const s = r.spans[0];
    expect(s.top).toBeCloseTo(Math.min(s.MaLocal, s.Mad), 6);
    expect(r.gov.Ma).toBeCloseTo(s.top, 6);
    // deflection 5wL⁴/384EI under Lr with I_xe
    expect(r.defl.live).toBeCloseTo((5 * (100 / 12) * 240 ** 4) / (384 * 29.5e6 * r.Idefl), 3);
  });

  it("uplift on a through-fastened roof: R-factor (I6.2.1), simple span 6.5 < D ≤ 8.5 → 0.65", () => {
    const r = designPurlin(ctx, { ...base, roofLive: 0, Wup: 40 });
    expect(r.rLimits.every((l) => l.ok)).toBe(true);
    const s = r.spans[0];
    expect(s.R).toBe(0.65);
    expect(s.bottomUplift).toBeCloseTo(0.65 * s.MaLocal, 6);
    const up = r.rows.find((x) => x.wind === "up" && x.combo.label === "0.6D + 0.6W")!;
    expect(up.M).toBeLessThan(0);
    expect(up.Ma).toBeCloseTo(s.bottomUplift, 6);
    const w = 0.6 * (15 + r.selfWeight) - 0.6 * 200;
    expect(up.M).toBeCloseTo((w * 400 * 12) / 8, 0);
    expect(rFactor("Z", 8, true)).toBe(0.7);
    expect(rFactor("C", 10, false)).toBe(0.4);
  });

  it("standing seam: top flange braced only at the sag rods (F2.1 at L_y)", () => {
    const tf = designPurlin(ctx, base).spans[0];
    const ss = designPurlin(ctx, { ...base, roof: "standingSeam" }).spans[0];
    expect(ss.Ly).toBeCloseTo(120, 9);
    expect(ss.top).toBeCloseTo(Math.min(ss.MaLtb, ss.Mad), 6);
    expect(ss.top).toBeLessThan(tf.top);
    expect(ss.R).toBeUndefined();
  });
});

describe("QDS New 70 — 8Z3.25x120, 16 ft, sag rods at third points", () => {
  it("D/B = 2.46 < 2.8: R-factor not permitted, uplift by F2.1 / F4 at L_y = 64 in", () => {
    const r = designPurlin(ctx, z120);
    const s = r.spans[0];
    expect(s.Ly).toBeCloseTo(64, 9);
    expect(r.rLimits.find((l) => l.label.startsWith("2.8 ≤ D/B"))!.ok).toBe(false);
    expect(s.R).toBeUndefined();
    expect(s.bottomUplift).toBeCloseTo(Math.min(s.MaLtb, s.Mad), 6);
    expect(r.flags.some((f) => f.startsWith("R-factor method (I6.2.1) not applicable"))).toBe(true);
    // with the assumed lip / radius the computed fully braced M_a is below the 157 k-in of the hand calc
    expect(s.MaLocal / 1000).toBeGreaterThan(140);
    expect(s.MaLocal / 1000).toBeLessThan(157);
  });

  it("manufacturer M_a = 157 k-in where loaded: used as the local strength", () => {
    const r = designPurlin(ctx, { ...z120, table: { Ma: 157000, source: "test", verified: true } });
    expect(r.spans[0].MaLocal).toBe(157000);
    expect(r.spans[0].MaLtb).toBeLessThanOrEqual(157000);
  });

  it("nested two-span: M_a × 2 only within the lap, reported start / end", () => {
    const r = designPurlin(ctx, { ...z120, spans: [16, 16], lap: 2 });
    expect(r.nested).toEqual([[14, 18]]);
    expect(r.flags.some((f) => f.includes("14.00 to 18.00 ft"))).toBe(true);
    const single = designPurlin(ctx, { ...z120, spans: [16, 16], lap: 0 });
    // the support moment is resisted by two purlins: the governing section moves out of the lap
    expect(single.gov.x).toBeCloseTo(16, 6);
    expect(single.gov.basis).not.toContain("nested");
    expect(r.gov.x < 14 || r.gov.x > 18 || r.gov.basis.includes("× 2 (nested)")).toBe(true);
    expect(r.gov.ratio).toBeLessThanOrEqual(single.gov.ratio + 1e-9);
    expect(r.interaction).toBeDefined();
    expect(r.interaction!.Ma).toBeCloseTo(2 * r.spans[0].MaLocal, 6);
  });
});

describe("purlin — project wiring", () => {
  it("new member → design → package sheet, markdown round trip", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ReportPackage } = await import("@/components/report/ReportPackage");
    const { buildPackage } = await import("@/components/report/package");
    const { designProject } = await import("@/engine/project/design");
    const { newMemberSpec } = await import("@/engine/project/templates");
    const { applyMarkdown, projectToMarkdown } = await import("@/engine/project/markdown");
    const { newProject } = await import("@/engine/project");
    const p = exampleProject();
    const s = p.structures[0];
    const m = newMemberSpec(p, "purlin", s.id, s.levels[0].id);
    expect(m.mark).toBe("PU-1");
    p.members.push(m);
    const design = designProject(p);
    const o = design.outcomes.get(m.id)!;
    expect(o.error).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
    );
    expect(html).toContain("Cold-formed steel Z purlin");
    expect(html).toContain("R-factor method limits (I6.2.1)");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
    if (r.ok) {
      const back = r.project.members.find((x) => x.id === m.id);
      expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(m)));
    }
  });
});
