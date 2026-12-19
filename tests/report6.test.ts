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
