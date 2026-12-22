import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import { analyseFrame } from "@/lib/frameModel";

describe("3D frame model of the placed members (215 Paden Drive)", () => {
  const p = padenDriveProject();
  const r = analyseFrame(p, designProject(p));

  it("is stable, fully supported on the footings, and in equilibrium in every load case", () => {
    expect(r.sol.auto.filter((a) => a.dof < 3)).toEqual([]);
    expect(r.model.supports.every((s) => s.why === "footing")).toBe(true);
    for (const [i, c] of r.model.cases.entries()) {
      let applied = 0;
      for (const l of c.loads)
        applied += l.kind === "node" ? -l.F[2] : l.kind === "point" ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1);
      const R = r.sol.cases[i].R.reduce((s, v) => s + v[2], 0);
      expect(Math.abs(R - applied)).toBeLessThan(1e-6 * applied);
    }
  });

  it("matches the member-by-member design: posts and pads within 1%, girders within 8%", () => {
    const get = (mark: string, q: string) => r.compare.find((c) => c.mark === mark && c.quantity.startsWith(q))!;
    for (const mark of ["P-1", "P-2", "P-3", "P-4", "PF-1", "PF-2", "PF-3", "PF-4"]) {
      const c = get(mark, mark.startsWith("P-") ? "P axial" : "Total");
      expect(Math.abs(c.frame - c.design) / c.design).toBeLessThan(0.01);
    }
    // the walls on the girders stop at the posts in plan (the hand links spread them over the full beam)
    for (const mark of ["B-1", "B-2", "B-3", "B-4"]) {
      const c = get(mark, "M max");
      expect(c.frame).toBeLessThanOrEqual(c.design * 1.001);
      expect(c.frame).toBeGreaterThan(c.design * 0.92);
    }
  });

  it("gives frame diagrams for every beam location", () => {
    const beams = r.model.objs.filter((o) => o.role === "beam");
    expect(beams.length).toBeGreaterThan(0);
    for (const o of beams) expect(r.elements.get(o.key)?.Mmax.length).toBeGreaterThan(2);
  });
});

describe("3D frame sheet in the calculation package", () => {
  it("is optional: left out by default, listed after the load-path summary when included", async () => {
    const { buildPackage } = await import("@/components/report/package");
    const p = padenDriveProject();
    expect(buildPackage(p, designProject(p)).map((e) => e.kind)).not.toContain("frame");
    const q = { ...p, frameReport: true };
    const kinds = buildPackage(q, designProject(q)).map((e) => e.kind);
    expect(kinds.indexOf("frame")).toBe(kinds.indexOf("loadpath") + 1);
  });
});

describe("3D frame: a typical footing placed at two locations", () => {
  it("is compared location by location, not as one total against one design", () => {
    // Paden PF-2 removed and PF-1 placed again at its location
    const p = padenDriveProject();
    const pf2 = p.members.find((m) => m.mark === "PF-2")!;
    const pf1 = p.members.find((m) => m.mark === "PF-1")!;
    pf1.plan = { ...pf1.plan!, also: [{ x1: pf2.plan!.x1, y1: pf2.plan!.y1, z: pf2.plan!.z }] };
    p.members = p.members.filter((m) => m !== pf2);
    const r = analyseFrame(p, designProject(p));
    const rows = r.compare.filter((c) => c.mark === "PF-1");
    expect(rows.map((c) => c.k)).toEqual([0, 1]);
    // location 0 carries only its own post, as before the change
    expect(Math.abs(rows[0].frame - rows[0].design) / rows[0].design).toBeLessThan(0.01);
  });
});

describe("3D frame: headers inside walls (house wizard)", () => {
  it("bear on the jamb studs and take the top-plate loads through cripples, not frame-added supports", async () => {
    const { DEFAULT_HOUSE, houseWizard, newProject } = await import("@/engine/project");
    const p = houseWizard(newProject("W"), { ...DEFAULT_HOUSE });
    const r = analyseFrame(p, designProject(p));
    const headers = p.members.filter((m) => m.kind === "beam" && m.role === "header").map((m) => m.mark);
    expect(headers.length).toBeGreaterThan(0);
    expect(r.model.supports.filter((s) => headers.includes(s.mark))).toEqual([]);
    expect(r.sol.auto.filter((a) => a.dof < 3)).toEqual([]);
    // the roof over the opening reaches the header (it used to carry only its own weight)
    const c = r.compare.find((x) => x.mark === "H-1" && x.quantity.startsWith("M max"))!;
    expect(Math.abs(c.frame - c.design) / c.design).toBeLessThan(0.15);
  });
});
