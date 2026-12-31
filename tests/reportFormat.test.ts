/** Expression typesetting and the full / summary report formats. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Expr } from "@/components/report/math";
import { buildPackage, refResolver } from "@/components/report/package";
import { ReportPackage, SheetView } from "@/components/report/ReportPackage";
import { designProject } from "@/engine/project/design";
import { applyMarkdown, exampleProject, projectSchema, projectToMarkdown } from "@/engine/project";
import { reportFileName } from "@/lib/exportLayout";
import { fmt } from "@/engine/core/fmt";

const html = (s: string) => renderToStaticMarkup(createElement(Expr, null, s));
const text = (s: string) => s.replace(/<[^>]+>/g, "");
const fracs = (s: string) => html(s).match(/data-frac/g)?.length ?? 0;

describe("expression typesetting", () => {
  it("stacks an unambiguous quotient and sets subscripts and radicals", () => {
    expect(fracs("f_b = M / S_x = 12,000 / 13.141 = 913 psi")).toBe(2);
    expect(html("F_b = 900 psi")).toContain("<sub>b</sub>");
    expect(html("L_p = 1.76 r_y √(E / F_y) = 2.97 ft")).toMatch(/data-root.*data-frac/);
  });
  it("leaves what a stacked fraction would change as written", () => {
    // two factors, a pair of values, a juxtaposed denominator, prose
    for (const s of ["φ_v = 1.00 / Ω_v = 1.50", "0.43 / 0.49", "x = a / b c", "Utilization = live load / total load"])
      expect(fracs(s), s).toBe(0);
  });
  it("prints every character of the engine text", () => {
    for (const s of [
      "C_L = (1 + F_bE / F_b*) / 1.9 = 0.853",
      "d = 7.890 in; b_f = 3.940 in; t_w = 0.170 in",
      "R = 1 = 2 = 3 / 4 = 0.75",
      "unbalanced (a / b = 2",
    ])
      // the fraction bar replaces " / ", its brackets go with it
      expect(text(html(s)).replace(/[\s/()]/g, ""), s).toBe(s.replace(/_/g, "").replace(/[\s/()]/g, ""));
  });
});

describe("report formats", () => {
  const p = exampleProject();
  const design = designProject(p);
  const full = buildPackage(p, design);
  const summary = buildPackage(p, design, "summary");

  it("the summary carries every member and no calculation sheet", () => {
    expect(summary.length).toBeLessThan(full.length / 3);
    expect(summary.some((e) => e.kind === "member")).toBe(false);
    expect(new Set(summary.flatMap((e) => e.memberIds ?? []))).toEqual(new Set(p.members.map((m) => m.id)));
    const out = renderToStaticMarkup(createElement(ReportPackage, { project: p, design, entries: summary }));
    for (const o of design.outcomes.values()) expect(out).toContain(`${o.result!.mark} — ${o.result!.title}`);
    expect(out).toContain("detailed calculations are in the full report");
  });
  it("the firm and logo print in every title block; the logo stays out of the input sheet", () => {
    const logo = "data:image/png;base64,iVBORw0KGgo=";
    const q = projectSchema.parse({ ...p, info: { ...p.info, firm: "Sample Engineering", logo } });
    const out = renderToStaticMarkup(createElement(ReportPackage, { project: q, design, entries: summary }));
    expect(out.match(/<image /g)).toHaveLength(summary.length);
    expect(out.match(/Sample Engineering/g)!.length).toBeGreaterThanOrEqual(summary.length);
    const md = projectToMarkdown(q);
    expect(md).not.toContain(logo);
    const back = applyMarkdown(q, md, { mode: "fill" });
    expect(back.ok && back.project.info.logo).toBe(logo);
    expect(projectSchema.safeParse({ ...p, info: { ...p.info, logo: "https://example.com/a.png" } }).success).toBe(
      false,
    );
  });
  it("the contents list has a page cell for every sheet only where the pages are known", () => {
    const cells = (pages?: Record<string, number>) =>
      renderToStaticMarkup(createElement(ReportPackage, { project: p, design, entries: summary, pages })).match(
        /data-page-of=/g,
      )?.length ?? 0;
    expect(cells({})).toBe(summary.length);
    expect(cells()).toBe(0);
  });
  it("a mark reference resolves to its results sheet", () => {
    const e = summary.find((x) => x.memberIds?.includes(p.members[0].id))!;
    expect(refResolver(p, summary)(`{{sheet:${p.members[0].mark}}}`)).toBe(e.label);
  });
  it("names the file by format", () => {
    expect(reportFileName(p, "pdf")).toMatch(/-calculations\.pdf$/);
    p.info.report = { ...p.info.report, format: "summary" };
    expect(reportFileName(p, "pdf")).toMatch(/-summary\.pdf$/);
  });
  it("typical: one sheet per design, printed for the member with the highest D/C, every member listed once", () => {
    const typical = buildPackage(p, design, "typical").filter((e) => e.kind === "member");
    const covered = typical.flatMap((e) => e.memberIds ?? [e.memberId!]);
    expect(typical.length).toBeLessThan(full.filter((e) => e.kind === "member").length);
    expect([...covered].sort()).toEqual(p.members.map((m) => m.id).sort());
    const dc = (id: string) => design.outcomes.get(id)!.result!;
    for (const e of typical.filter((x) => x.memberIds)) {
      expect(e.memberIds![0]).toBe(e.memberId);
      const top = dc(e.memberId!);
      for (const id of e.memberIds!.slice(1)) {
        expect(dc(id).kind).toBe(top.kind);
        if (dc(id).pass === top.pass) expect(dc(id).governing.ratio).toBeLessThanOrEqual(top.governing.ratio);
        else expect(top.pass).toBe(false);
      }
    }
    const e = typical.find((x) => x.memberIds)!;
    const html = renderToStaticMarkup(createElement(SheetView, { project: p, design, entries: typical, entry: e }));
    expect(html).toContain("Typical calculation, also for");
    expect(refResolver(p, typical)(`{{sheet:${dc(e.memberIds![1]).mark}}}`)).toBe(e.label);
  });
  it("compact: drawing pages off unless ticked, identical members on one sheet, every member listed once", () => {
    const compact = buildPackage(p, design, "compact");
    const kinds = (es: typeof compact) => new Set(es.map((e) => e.kind));
    expect(compact.length).toBeLessThan(full.length);
    for (const k of ["loadpath", "schedules"] as const) {
      expect(kinds(full).has(k)).toBe(true);
      expect(kinds(compact).has(k)).toBe(false);
    }
    const ticked = projectSchema.parse({
      ...p,
      info: { ...p.info, report: { format: "compact", drawingPages: true } },
    });
    expect(kinds(buildPackage(ticked, design, "compact")).has("schedules")).toBe(true);
    const members = compact.filter((e) => e.kind === "member");
    expect(members.flatMap((e) => e.memberIds ?? [e.memberId!]).sort()).toEqual(p.members.map((m) => m.id).sort());
    const r = (id: string) => design.outcomes.get(id)!.result!;
    const merged = members.filter((e) => e.memberIds);
    expect(merged.length).toBeGreaterThan(0);
    for (const e of merged)
      for (const id of e.memberIds!.slice(1)) {
        expect(r(id).callout).toBe(r(e.memberId!).callout);
        expect(r(id).governing.ratio.toFixed(3)).toBe(r(e.memberId!).governing.ratio.toFixed(3));
      }
  });
  it("compact: hides the summary blocks and prints a D/C on each shear wall, diaphragm and footing check", () => {
    const q = projectSchema.parse({ ...p, info: { ...p.info, issue: "final", report: { format: "compact" } } });
    const f = projectSchema.parse({ ...q, info: { ...q.info, report: { format: "full" } } });
    const compact = buildPackage(q, design, "compact");
    const sheet = (proj: typeof q, entries: typeof compact, kind: string) => {
      const e = entries.find((x) => x.memberId && design.outcomes.get(x.memberId)!.result!.kind === kind)!;
      return renderToStaticMarkup(createElement(SheetView, { project: proj, design, entries, entry: e }));
    };
    for (const kind of ["shearWall", "diaphragm", "footing"]) {
      const c = sheet(q, compact, kind);
      const all = sheet(f, buildPackage(f, design, "full"), kind);
      expect(c.length, kind).toBeLessThan(all.length);
      // the unit shear, drift and soil pressure lines print their own ratio
      expect((text(c).match(/D\/C = \d\.\d{3}/g) ?? []).length, kind).toBeGreaterThanOrEqual(
        kind === "footing" ? 3 : 4,
      );
    }
  });
  it("compact: shared assumptions print once in the criteria, member sheets keep only their own", () => {
    const q = projectSchema.parse({ ...p, info: { ...p.info, issue: "final", report: { format: "compact" } } });
    const entries = buildPackage(q, design, "compact");
    const page = (e: (typeof entries)[number]) =>
      text(renderToStaticMarkup(createElement(SheetView, { project: q, design, entries, entry: e })));
    const crit = page(entries.find((e) => e.kind === "criteria")!);
    expect(crit).toContain("Design inputs common to several members");
    expect(crit).toContain("Dry service, CM = 1.00");
    const r1 = entries.find((e) => e.memberId && design.outcomes.get(e.memberId)!.spec.mark === "R-1")!;
    const own = page(r1);
    expect(own).not.toContain("Dry service, CM = 1.00");
    // R-1's own assumption still prints on its sheet
    expect(own).toContain("Analyzed along the slope");
  });
  it("compact: supports alike in bearing print once, for the larger reaction", () => {
    // B-1 with a point load near support A: unequal reactions on equal bearings
    const b1 = p.members.find((m) => m.mark === "B-1")!;
    const q = projectSchema.parse({
      ...p,
      info: { ...p.info, issue: "final", report: { format: "compact" } },
      members: p.members.map((m) =>
        m === b1 ? { ...m, extra: [{ kind: "point", type: "D", P: 2000, x: 1, label: "Post above" }] } : m,
      ),
    });
    const d = designProject(q);
    const bearing = (proj: typeof q, fmt: "compact" | "full") => {
      const entries = buildPackage(proj, d, fmt);
      const e = entries.find((x) => x.memberId === b1.id)!;
      const t = text(renderToStaticMarkup(createElement(SheetView, { project: proj, design: d, entries, entry: e })));
      return t.match(/Supports? [A-Z][^—]*— R = [\d,]+ lb/g) ?? [];
    };
    const r = d.outcomes.get(b1.id)!.result!.reactions;
    expect(Math.abs(r[0].maxDown - r[1].maxDown)).toBeGreaterThan(500);
    expect(
      bearing(projectSchema.parse({ ...q, info: { ...q.info, report: { format: "full" } } }), "full"),
    ).toHaveLength(2);
    const c = bearing(q, "compact");
    expect(c).toHaveLength(1);
    expect(c[0]).toContain("Supports A and B (A governs)");
    expect(c[0]).toContain(`R = ${fmt(Math.max(r[0].maxDown, r[1].maxDown), 0)} lb`);
  });
  it("steel beam diagrams match the check values", () => {
    const r = [...design.outcomes.values()].map((o) => o.result).find((x) => x?.kind === "steelBeam");
    if (r?.kind !== "steelBeam") throw new Error("no steel beam in the example");
    const gm = r.rows.reduce((a, x) => (x.ratioM > a.ratioM ? x : a));
    expect(Math.max(...r.diagrams.Mmax) / 1000).toBeCloseTo(gm.Mpos, 6);
    expect(Math.max(...r.diagrams.Vmax.map(Math.abs), ...r.diagrams.Vmin.map(Math.abs)) / 1000).toBeCloseTo(gm.V, 6);
    expect(Math.max(...r.diagrams.defl.map(Math.abs))).toBeCloseTo(Math.max(...r.deflection.map((d) => d.total)), 6);
  });
});
