/** Fix plan §6: final issue wording and footer. */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportPackage } from "@/components/report/ReportPackage";
import { buildPackage } from "@/components/report/package";
import { footers } from "@/components/sheets/common";
import { designProject } from "@/engine/project/design";
import { newMemberSpec } from "@/engine/project/templates";
import { exampleProject } from "@/engine/project";
import { getCycle } from "@/engine/core/codes";

const render = (issue: "final" | "check") => {
  const p = exampleProject();
  p.info.issue = issue;
  const s = p.structures[0];
  const m = newMemberSpec(p, "cfsOpening", s.id, s.levels[0].id);
  p.members.push(m);
  const design = designProject(p);
  const html = renderToStaticMarkup(
    createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
  );
  // the opening sheet alone
  const a = html.indexOf("Cold-formed steel opening framing — wind");
  return html.slice(a, html.indexOf("</article>", a));
};

describe("§6.2 final wording", () => {
  it("VERIFY notes print on the check copy only, and never as FAIL", () => {
    const check = render("check");
    const final = render("final");
    expect(check).toContain("VERIFY");
    expect(final).not.toContain("VERIFY");
    expect(final).not.toContain("Specification text");
    expect(check).not.toMatch(/Specification text[^<]*<\/span><span[^>]*>FAIL/);
    expect(final).not.toContain(">FAIL<");
  });
});

describe("§6.3 footer", () => {
  it("prints the short code name", () => {
    const p = exampleProject();
    const f = footers({ project: p, cycle: getCycle("FL2023"), section: "x" } as never);
    expect(f.center).toMatch(/Florida 2023 FBC \/ FBC-R 8th Ed\.$/);
  });
});

describe("§6.4 member notes", () => {
  it("prints the note boxed at the result in the project colour", () => {
    const p = exampleProject();
    p.info.report = { ...p.info.report, noteColor: "#c00000" };
    const s = p.structures[0];
    const m = newMemberSpec(p, "cfsOpening", s.id, s.levels[0].id);
    m.notes = "Field verify rough opening before framing.";
    p.members.push(m);
    const design = designProject(p);
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
    );
    expect(html).toContain("<b>Note:</b> Field verify rough opening before framing.");
    expect(html).toContain("border:1px solid #c00000");
    expect(html.match(/<b>Note:<\/b>/g)).toHaveLength(1);
  });
});

describe("§6.4 hand-calc sheets and cross-references", () => {
  const setup = () => {
    const p = exampleProject();
    const s = p.structures[0];
    const target = p.members[2];
    const h = newMemberSpec(p, "handCalc", s.id, s.levels[0].id);
    if (h.kind !== "handCalc") throw new Error("kind");
    h.title = "BP1 anchorage — hand check";
    h.sheetLabel = "11A";
    h.follows = target.id;
    h.notes = "See {{sheet:" + target.mark + "}}, page {{page:" + target.mark + "}}.";
    h.rows = [
      { type: "heading", text: "Breakout" },
      { type: "row", label: "N_cbg", value: "25.9 k", ratio: 0.85 },
      { type: "row", label: "Pullout", value: "by inspection", pass: true },
      { type: "table", caption: "Anchors", head: ["Bolt", "T (k)"], rows: [["A1", "4.2"]] },
    ];
    h.result = "(4) 3/4 in. F1554 Gr 36";
    p.members.push(h);
    return { p, h, target };
  };

  it("follows its member, prints its own label and takes no sequence number", () => {
    const { p, h, target } = setup();
    const entries = buildPackage(p, designProject(p));
    const i = entries.findIndex((e) => e.memberId === target.id);
    expect(entries[i + 1].memberId).toBe(h.id);
    expect(entries[i + 1].label).toBe("11A");
    expect(entries[i + 2].label).toBe(String(Number(entries[i].label) + 1));
  });

  it("renders rows, checks and the resolved references", () => {
    const { p, h, target } = setup();
    const design = designProject(p);
    const r = design.outcomes.get(h.id)!.result!;
    expect(r.checks.map((c) => c.ratio)).toEqual([0.85, 0]);
    expect(r.pass).toBe(true);
    const entries = buildPackage(p, design);
    const label = entries.find((e) => e.memberId === target.id)!.label;
    const html = renderToStaticMarkup(createElement(ReportPackage, { project: p, design, entries }));
    expect(html).toContain("BP1 anchorage — hand check");
    expect(html).toContain(`See ${label}, page sheet ${label}.`);
    const paged = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries, pages: { [`m-${target.id}`]: 42 } }),
    );
    expect(paged).toContain(`See ${label}, page 42.`);
  });

  it("unknown reference stays visible; markdown round trip", async () => {
    const { refResolver } = await import("@/components/report/package");
    const { applyMarkdown, projectToMarkdown } = await import("@/engine/project/markdown");
    const { newProject } = await import("@/engine/project");
    const { p, h } = setup();
    expect(refResolver(p, buildPackage(p, designProject(p)))("{{page:NOPE}}")).toBe("{{page:NOPE}}");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
    if (r.ok) {
      const back = r.project.members.find((x) => x.id === h.id);
      expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(h)));
    }
  });
});
