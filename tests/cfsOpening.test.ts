/** H# cold-formed steel opening framing for wind (fix plan 5.4): head, sill, jambs, H-schedule. */
import { describe, expect, it } from "vitest";
import { contextOf, exampleProject } from "@/engine/project";
import { designCfsOpening, type CfsOpeningInput } from "@/engine/members/cfsOpening";

const ctx = contextOf(exampleProject());
const win: CfsOpeningInput = {
  id: "o",
  mark: "H1",
  description: "",
  width: 6,
  headHeight: 7,
  sillHeight: 3,
  wallHeight: 12,
  spacing: 16,
  Fy: 50000,
  W: 30,
  deflWindFactor: 0.42,
  head: { designation: "600S162-54", build: "backToBack" },
  sill: { designation: "600S162-54", build: "single" },
  jamb: { designation: "600S162-54" },
  headDeflLimit: 360,
  jambDeflLimit: 600,
};

describe("CFS opening — hand calc", () => {
  it("head and sill: tributary heights, 0.6W moment and shear, built-up strength", () => {
    const r = designCfsOpening(ctx, win);
    expect(r.head.trib).toBeCloseTo(4.5, 9);
    expect(r.head.w).toBeCloseTo(135, 9);
    expect(r.head.M).toBeCloseTo(4374, 6);
    expect(r.head.V).toBeCloseTo(243, 6);
    expect(r.head.strength.pieces).toHaveLength(2);
    expect(r.head.strength.Ma).toBeCloseTo(2 * r.head.strength.pieces[0].Ma, 6);
    expect(r.sill!.trib).toBeCloseTo(3.5, 9);
    const wd = (0.42 * 135) / 12;
    expect(r.head.d).toBeCloseTo((5 * wd * 72 ** 4) / (384 * 29.5e6 * r.head.strength.I), 9);
  });

  it("jamb: strip + head / sill point reactions; studs required for M, V, Δ", () => {
    const r = designCfsOpening(ctx, win);
    expect(r.jamb.trib).toBeCloseTo(3 + 16 / 24, 9);
    expect(r.jamb.M).toBeCloseTo(0.6 * 1925 * 12, 0);
    expect(r.jamb.V).toBeCloseTo(0.6 * 525, 3);
    expect(r.jamb.Muniform).toBeCloseTo((0.6 * 30 * (3 + 16 / 24) * 144 * 12) / 8, 6);
    const st = r.jamb.strength;
    const n = r.jamb.nReq!;
    expect(r.jamb.M / (n * st.Ma)).toBeLessThanOrEqual(1);
    expect(r.jamb.d).toBeLessThanOrEqual(r.jamb.allow);
    if (n > 1) expect((r.jamb.d * n) / (n - 1) > r.jamb.allow || r.jamb.M > (n - 1) * st.Ma).toBe(true);
    expect(r.text.jamb).toBe(`(${n}) 600S162-54`);
  });

  it("door: no sill; entered jamb count below the required one fails and is flagged", () => {
    const r = designCfsOpening(ctx, { ...win, sillHeight: 0, W: 60, jamb: { designation: "600S162-54", n: 1 } });
    expect(r.sill).toBeUndefined();
    expect(r.head.trib).toBeCloseTo(2.5 + 3.5, 9);
    expect(r.jamb.nReq!).toBeGreaterThan(1);
    expect(r.pass).toBe(false);
    expect(r.flags).toContain(`Jambs: ${r.jamb.nReq} studs required, 1 entered`);
  });

  it("boxed head needs a track", () => {
    expect(() => designCfsOpening(ctx, { ...win, head: { designation: "600S162-54", build: "boxed" } })).toThrow(
      /track/,
    );
    const r = designCfsOpening(ctx, {
      ...win,
      head: { designation: "600S162-54", build: "boxed", track: "600T150-54" },
    });
    expect(r.text.head).toBe("600S162-54 + 600T150-54 boxed");
  });
});

describe("CFS opening — project wiring", () => {
  it("new member → H1, sheet and H-schedule, markdown round trip", async () => {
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
    const m = newMemberSpec(p, "cfsOpening", s.id, s.levels[0].id);
    expect(m.mark).toBe("H1");
    p.members.push(m);
    const design = designProject(p);
    expect(design.outcomes.get(m.id)!.error).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
    );
    expect(html).toContain("Cold-formed steel opening framing");
    expect(html).toContain("Cold-formed steel opening schedule");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
    if (r.ok) {
      const back = r.project.members.find((x) => x.id === m.id);
      expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(m)));
    }
  });
});
