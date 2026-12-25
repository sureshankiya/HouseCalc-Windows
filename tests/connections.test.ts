import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportPackage } from "../src/components/report/ReportPackage";
import { buildPackage } from "../src/components/report/package";
import { elasticRow, minEdge, minFillet } from "../src/engine/members/steelConnection";
import { groupActionFactor } from "../src/engine/members/woodConnection";
import { designProject } from "../src/engine/project/design";
import { newProject } from "../src/engine/project/example";
import { applyMarkdown, projectToMarkdown } from "../src/engine/project/markdown";
import type { MemberSpec } from "../src/engine/project/schema";
import { newMemberSpec } from "../src/engine/project/templates";
import { projectDetails, steelConnection, woodConnection } from "../src/lib/details";

function project(patches: Array<[MemberSpec["kind"], object]>) {
  const p = newProject("Connections");
  const s = p.structures[0];
  const l = s.levels[0];
  for (const [k, patch] of patches)
    p.members.push({ ...newMemberSpec(p, k as never, s.id, l.id), ...patch } as MemberSpec);
  return { p, d: designProject(p) };
}
const result = (d: ReturnType<typeof designProject>, i: number) => [...d.outcomes.values()][i].result!;

describe("connection design", () => {
  it("group action factor and AISC tables", () => {
    // NDS 11.3.6 hand calculation: 3/4 in. bolts, wood to wood, n = 2 @ 3 in.
    expect(groupActionFactor(2, 3, 16.8e6, 48.4e6, 180000 * 0.75 ** 1.5)).toBeCloseTo(0.993, 3);
    expect(groupActionFactor(1, 3, 1, 1, 1)).toBe(1);
    expect(minEdge(0.75)).toBe(1);
    expect(minEdge(0.875)).toBe(1.125);
    expect(minFillet(0.375)).toBe(3 / 16);
    const g = elasticRow(3, 3, 3, 21.6);
    expect(g.R).toBeCloseTo(12.98, 2);
  });

  it("WC: bolt yield modes, C_g, member shear (hand-checked values)", () => {
    const { d } = project([
      ["woodConnection", { R: { D: 400, L: 600, Lr: 0, S: 0, W: 0, E: 0 } }],
      [
        "woodConnection",
        {
          main: { species: "DF-L", grade: "No.2", size: "4x8", plies: 1, theta: 0, end: 5.25 },
          side: { kind: "steel", t: 0.25, w: 6, end: 1.5, grade: "A36-PL" },
          shear: "double",
          n: 3,
          s: 3,
          rows: 2,
          g: 3,
          sense: "tension",
          R: { D: 1000, L: 0, Lr: 0, S: 0, W: 3000, E: 0 },
        },
      ],
    ]);
    const a = result(d, 0);
    if (a.kind !== "woodConnection") throw new Error("kind");
    expect(a.Z).toBeCloseTo(869, 0);
    expect(a.mode).toBe("IIIm");
    expect(a.Cg).toBeCloseTo(0.993, 3);
    const shear = a.checks.find((c) => c.name.startsWith("Main member: shear at connection"))!;
    expect(shear.capacity).toBeCloseTo(1060, -1);
    expect(a.pass).toBe(true);
    const b = result(d, 1);
    if (b.kind !== "woodConnection") throw new Error("kind");
    expect(b.Z).toBeCloseTo(3343, 0);
    expect(b.nf).toBe(6);
    expect(b.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "Main member: net section (NDS 3.8.1)",
        "Main member: group tear-out (NDS Appendix E)",
        "Plate: block shear (AISC 360 J4.3)",
      ]),
    );
  });

  it("WC: lag screws need 4D thread penetration; close spacing reduces C_Δ", () => {
    const { d } = project([
      [
        "woodConnection",
        {
          fastener: { type: "lag", D: 0.5, length: 2.5 },
          side: { kind: "steel", t: 0.25, w: 5, end: 1.5, grade: "A36-PL" },
        },
      ],
      [
        "woodConnection",
        { main: { species: "DF-L", grade: "No.2", size: "4x10", plies: 1, theta: 90, end: 2.25, loadedEdge: 3 } },
      ],
    ]);
    const lag = result(d, 0);
    expect(lag.checks.find((c) => c.name.startsWith("Lag screw thread penetration"))?.pass).toBe(false);
    const c = result(d, 1);
    if (c.kind !== "woodConnection") throw new Error("kind");
    expect(c.CDelta).toBeCloseTo(2.25 / 3, 3);
  });

  it("SCN: shear tab and double angle limit states", () => {
    const { d } = project([
      ["steelConnection", {}],
      ["steelConnection", { type: "doubleAngle", method: "ASD" }],
    ]);
    const tab = result(d, 0);
    if (tab.kind !== "steelConnection") throw new Error("kind");
    expect(tab.Ru).toBeCloseTo(21.6, 2);
    expect(tab.L).toBe(9);
    const block = tab.checks.find((c) => c.name.startsWith("Plate block shear"))!;
    expect(block.capacity).toBeCloseTo(0.75 * 83.86, 1);
    expect(tab.checks.some((c) => /J3\.1[01]/.test(c.name))).toBe(true);
    expect(tab.pass).toBe(true);
    const da = result(d, 1);
    if (da.kind !== "steelConnection") throw new Error("kind");
    expect(da.Ru).toBeCloseTo(15, 2); // ASD D + L
    expect(da.checks.some((c) => c.name.startsWith("Bolt shear, double shear"))).toBe(true);
  });

  it("SCN takes the supported steel beam's section from its source", () => {
    const p = newProject("SB to column");
    const s = p.structures[0];
    const l = s.levels[0];
    const sb = newMemberSpec(p, "steelBeam", s.id, l.id);
    p.members.push(sb);
    p.members.push(newMemberSpec(p, "steelConnection", s.id, l.id));
    const d = designProject(p);
    const r = [...d.outcomes.values()][1].result!;
    if (r.kind !== "steelConnection" || sb.kind !== "steelBeam") throw new Error("kind");
    expect(r.input.beam.shape).toBe(sb.shape);
    expect(r.input.source).toMatch(/SB-1 reaction A/);
  });

  it("details, schedule and report sheet; markdown round trip", () => {
    const { p, d } = project([
      ["woodConnection", {}],
      ["steelConnection", {}],
    ]);
    const w = result(d, 0);
    const st = result(d, 1);
    if (w.kind !== "woodConnection" || st.kind !== "steelConnection") throw new Error("kind");
    const wd = woodConnection(w);
    expect(wd.notes.some((n) => /A307 THROUGH-BOLTS/.test(n.text))).toBe(true);
    expect(wd.prims.some((x) => x.t === "dim")).toBe(true);
    const sd = steelConnection(st);
    expect(sd.notes.some((n) => /SHEAR TAB/.test(n.text))).toBe(true);
    const all = projectDetails(p, d);
    expect(all.some((x) => x.marks.includes("WC-1"))).toBe(true);
    expect(all.some((x) => x.marks.includes("SCN-1") && x.cat === "steel")).toBe(true);
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design: d, entries: buildPackage(p, d) }),
    );
    expect(html).toContain("Bolted, nailed and welded connections designed");
    expect(html).toContain("Single-plate shear connection");
    expect(html).toContain("Detail — SHEAR TAB CONNECTION");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
  });
});
