import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { applyLinks, findLoadPath, takedown } from "@/lib/loadPath";

const strip = (p: Project): Project => ({ ...p, members: p.members.map((m) => ({ ...m, links: [] }) as MemberSpec) });

describe("load path from plan geometry (215 Paden Drive)", () => {
  it("finds every link the engineer entered by hand, and nothing else", () => {
    const p = padenDriveProject();
    const r = findLoadPath(p, designProject(p));
    expect(r.proposals).toHaveLength(p.members.reduce((s, m) => s + m.links.length, 0));
    expect(r.proposals.every((q) => q.status === "exists")).toBe(true);
    expect(r.manualOnly).toEqual([]);
    expect(r.issues).toEqual([]);
    // girder corners land on the posts below them, not on the girder they frame into
    const p1 = r.proposals.filter((q) => q.receiverMark === "P-1").map((q) => q.sourceMark);
    expect(p1.sort()).toEqual(["B-2", "B-4"]);
  });

  it("rebuilds the takedown to the footings from the geometry alone", () => {
    const p = padenDriveProject();
    const before = takedown(p, designProject(p));
    // no links at all: the load path is found level by level (trusses → walls → beams → posts → pads)
    let q = strip(p);
    for (let i = 0; i < 6; i++) {
      const lp = findLoadPath(q, designProject(q));
      if (!lp.proposals.some((x) => x.status === "new")) break;
      q = applyLinks(q, lp.proposals);
    }
    const after = takedown(q, designProject(q));
    expect(after.map((r) => r.mark).sort()).toEqual(before.map((r) => r.mark).sort());
    // the hand links put walls 2W-3 / 2W-4 on the full girder length; the geometry puts them over the
    // 21.417 ft the walls are drawn, so the takedown is the same within 0.5 % and never larger
    for (const r of before) {
      const a = after.find((x) => x.id === r.id)!;
      for (const t of ["D", "L", "S"] as const) {
        expect(a.byType[t]).toBeLessThanOrEqual(r.byType[t] + 1e-6);
        expect(a.byType[t]).toBeGreaterThanOrEqual(r.byType[t] * 0.995 - 1e-6);
      }
    }
    // applying again adds nothing
    expect(findLoadPath(q, designProject(q)).proposals.every((x) => x.status === "exists")).toBe(true);
  });

  it("does not add a link a member already carries as its own tributary load (no double counting)", () => {
    const p = strip(padenDriveProject());
    p.members = p.members.map((m) =>
      m.mark === "B-1" && m.kind === "beam"
        ? { ...m, area: [{ label: "Floor", trib: 11, dead: { psf: 15, basis: "horizontal" as const } }] }
        : m,
    ) as MemberSpec[];
    const r = findLoadPath(p, designProject(p));
    const fj = r.proposals.find((q) => q.receiverMark === "B-1" && q.sourceMark === "FJ-1")!;
    expect(fj.status).toBe("covered");
    expect(
      applyLinks(p, r.proposals)
        .members.find((m) => m.mark === "B-1")!
        .links.map((l) => l.sourceId),
    ).not.toContain(fj.sourceId);
  });

  it("names the member at the wrong elevation when a bearing finds nothing below", () => {
    const p = padenDriveProject();
    p.members = p.members.map((m) => (m.mark === "P-1" && m.kind === "post" ? { ...m, height: 9 } : m));
    const r = findLoadPath(p, designProject(p));
    const gap = r.issues.find((g) => g.mark === "B-2");
    expect(gap?.text).toMatch(/P-1 is below in plan but its top is at EL 9 ft/);
  });
});

describe("shear walls in the gravity load path", () => {
  it("return the gravity at their base as a line reaction (bearing wall to footing)", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const p = exampleProject();
    const d = designProject(p);
    const sw = p.members.find((m) => m.kind === "shearWall")!;
    const r = d.outcomes.get(sw.id)!.result!.reactions[0];
    expect(r.name).toBe("Base (line, gravity)");
    expect(r.perFoot!.D).toBeGreaterThan(0);
    expect(r.byType.D).toBeCloseTo(r.perFoot!.D * (sw as { b: number }).b, 6);
  });
});
