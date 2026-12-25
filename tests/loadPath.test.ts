import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import type { MemberSpec, Project, WallSpec } from "@/engine/project/schema";
import { checkModel } from "@/lib/modelCheck";
import { addOpening, drawOn } from "@/lib/modelDraw";
import { levelRows } from "@/lib/modelEdit";
import { reconnect } from "@/lib/modelFollow";
import { storyLevels } from "@/lib/modelGroup";
import { newProject } from "@/engine/project";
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

describe("model builder", () => {
  it("rebuilds Paden Drive's links from the geometry and invents nothing", async () => {
    const { buildModel } = await import("@/lib/modelBuilder");
    const r = buildModel(strip(padenDriveProject()));
    expect(r.links).toBe(20);
    expect(r.added).toEqual([]);
    expect(r.left).toEqual([]);
  });

  it("closes the load path down to the soil: posts under the girder corners and pads under them, sized to pass", async () => {
    const { buildModel, BUILDER_TAG } = await import("@/lib/modelBuilder");
    const p0 = strip(padenDriveProject());
    const p = { ...p0, members: p0.members.filter((m) => m.kind !== "post" && m.kind !== "footing") };
    const r = buildModel(p);
    const made = r.project.members.filter((m) => m.description.startsWith(BUILDER_TAG));
    expect(made.filter((m) => m.kind === "post")).toHaveLength(4);
    expect(made.filter((m) => m.kind === "footing" && m.type === "pad")).toHaveLength(4);
    expect(made.every((m) => m.pendingInputs?.length)).toBe(true);
    const d = designProject(r.project);
    expect(made.every((m) => d.outcomes.get(m.id)?.result?.pass)).toBe(true);
    // each post stands on the level below the girders and carries two girder ends to its pad
    const post = made.find((m) => m.kind === "post")!;
    expect(post.plan!.z).toBe(0);
    expect(post.links).toHaveLength(2);
    expect(findLoadPath(r.project, d).issues).toEqual([]);
    // the takedown reaches the new pads
    expect(takedown(r.project, d).filter((t) => made.some((m) => m.id === t.id && m.kind === "footing"))).toHaveLength(
      4,
    );
  });
});

describe("connection schedule", () => {
  it("lists every joint with its connection and per-connection demand; never assumes a capacity", async () => {
    const { connectionSchedule } = await import("@/lib/connections");
    const caps = (h: { kind: string }) => h.kind === "post-cap";
    const listed = padenDriveProject();
    // a hardware list without allowables for post caps: the hardware is left to select
    const p = {
      ...listed,
      hardware: listed.hardware.map((h) => (caps(h) ? { ...h, down: undefined, uplift: undefined } : h)),
    };
    const js = connectionSchedule(p, designProject(p));
    expect(js).toHaveLength(20);
    const cap = js.find((j) => j.sourceMark === "B-2" && j.receiverMark === "P-1")!;
    expect(cap.type).toBe("Post cap");
    expect(cap.down.R).toBeGreaterThan(1000);
    expect(cap.status).toBe("select");
    // with the published allowables: the lightest end cap for the beam and post it joins
    const made = connectionSchedule(listed, designProject(listed)).find(
      (j) => j.mark === cap.mark && j.code === "cap",
    )!;
    expect(made.hardwareId).toBe("ECCQ66");
    expect(made.dc!).toBeCloseTo(made.down.R / 18905, 6);
    expect(js.find((j) => j.sourceMark === "P-1")!.type).toBe("Post base");
    expect(js.find((j) => j.sourceMark === "T-1")!.kind).toBe("tie");
  });
});

describe("a header drawn in a wall", () => {
  it("takes the loads over the opening, the wall takes the rest, and the jambs take the header", () => {
    let p: Project = newProject("House");
    p = { ...p, structures: [{ ...p.structures[0], levels: storyLevels([9, 9]) }] };
    const rows = levelRows(p);
    const draw = (kind: string, level: number, a: [number, number], b: [number, number], offset = 0) => {
      const { id: levelId, z, height } = rows[level];
      const o = { levelId, z, height, offset, dir: "Y" as const, section: "", marks: "typical" as const };
      const r = drawOn(p, kind, [{ a, b }], o);
      p = r.project;
      return r.refs[0].id;
    };
    const joists = draw("joist", 1, [0, 0], [20, 14]);
    const wall = draw("wall", 0, [0, 0], [20, 0]);
    draw("wall", 0, [0, 14], [20, 14]);
    p = addOpening(p, { id: wall, k: 0 }, 10, { type: "door", width: 8, head: 7, sill: 0 }).project;
    const plate = p.members.find((m): m is WallSpec => m.id === wall && m.kind === "wall")!.plateHeight;
    const header = draw("header", 0, [6, 0], [14, 0], plate - 0.25);
    p = reconnect(p);
    const from = (id: string, src: string) =>
      p.members.find((m) => m.id === id)!.links.filter((l) => l.sourceId === src);
    const lengths = (id: string, L: number) => from(id, joists).reduce((s, l) => s + (l.x2 ?? L) - (l.x1 ?? 0), 0);
    expect(lengths(header, 8)).toBeCloseTo(8, 2);
    expect(lengths(wall, 20)).toBeCloseTo(12, 2);
    expect(from(wall, header).map((l) => l.kind)).toEqual(["point", "point"]);
    // as drawn before headers took these loads: Check model names the header, connecting again gives it its loads
    const old = { ...p, members: p.members.map((m) => (m.id === header ? { ...m, links: [] } : m)) as MemberSpec[] };
    const named = (q: Project) => checkModel(q, designProject(q)).filter((f) => f.kind === "Load path").length;
    expect([named(p), named(old), named(reconnect(old))]).toEqual([0, 1, 0]);
  });

  it("6 in. from a corner it is still the header of its own wall, not a beam on the crossing one", () => {
    let p: Project = newProject("House");
    p = { ...p, structures: [{ ...p.structures[0], levels: storyLevels([9, 9]) }] };
    const rows = levelRows(p);
    const draw = (kind: string, level: number, a: [number, number], b: [number, number], offset = 0) => {
      const { id: levelId, z, height } = rows[level];
      const o = { levelId, z, height, offset, dir: "Y" as const, section: "", marks: "typical" as const };
      const r = drawOn(p, kind, [{ a, b }], o);
      p = r.project;
      return r.refs[0].id;
    };
    draw("wall", 0, [0, -14], [0, 0]);
    const wall = draw("wall", 0, [0, 0], [0, 16]);
    draw("wall", 0, [-20, 0], [0, 0]);
    const above = draw("wall", 1, [0, 0], [0, 16]);
    const plate = p.members.find((m): m is WallSpec => m.id === wall && m.kind === "wall")!.plateHeight;
    const header = draw("header", 0, [0, 0.5], [0, 3.5], plate - 0.25);
    p = reconnect(p);
    const links = (id: string) => p.members.find((m) => m.id === id)!.links;
    expect(links(header).map((l) => [l.sourceId, l.kind])).toEqual([[above, "line"]]);
    expect(links(wall).filter((l) => l.sourceId === header)).toHaveLength(2);
  });
});
