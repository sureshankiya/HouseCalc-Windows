import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import { padenDriveProject } from "@/engine/project/padenDrive";
import type { BeamSpec, PostSpec } from "@/engine/project/schema";
import { passingSizes } from "@/lib/autosize";
import { analyseFrame, frameChoices, frameView } from "@/lib/frameModel";
import { inputChecks } from "@/lib/inputChecks";
import { findLoadPath } from "@/lib/loadPath";
import { drawMember, locations, setLocation } from "@/lib/modelEdit";
import {
  copyGroup,
  deleteGroup,
  generateFrame,
  matchMembers,
  moveGroup,
  replicateStory,
  selectBy,
} from "@/lib/modelGroup";

const frame = generateFrame(newProject(), {
  xs: [14, 12],
  ys: [10, 10],
  heights: [10, 10],
  column: "post",
  beam: "beam",
  joists: true,
  pads: true,
});
const design = designProject(frame);

describe("frame generator", () => {
  it("carries every story to the footings: member design = 3D frame, in equilibrium", () => {
    expect(findLoadPath(frame, design).issues).toEqual([]);
    const r = analyseFrame(frame, design);
    expect(r.model.supports.every((s) => s.why === "footing")).toBe(true);
    // a typical mark is designed for its most loaded location
    const by = new Map<string, { d: number; f: number }>();
    for (const c of r.compare) {
      const k = `${c.mark} ${c.quantity}`;
      by.set(k, { d: c.design, f: Math.max(c.frame, by.get(k)?.f ?? 0) });
    }
    expect(by.size).toBeGreaterThan(20);
    for (const [k, v] of by) expect(Math.abs(v.f - v.d), k).toBeLessThan(0.001 * v.d + 1);
    // case by case and combination by combination, the supports carry what is applied
    const sum = (choice: string) => frameView(r, design, choice, frame).reactions.reduce((s, x) => s + x.value, 0);
    const { cases, combos } = frameChoices(r);
    expect(cases).toEqual(["D", "L"]);
    const DL = combos.find((c) => /^D ?\+ ?L$/.test(c))!;
    expect(sum(DL)).toBeCloseTo(sum("D") + sum("L"), 3);
    expect(sum("L")).toBeCloseTo(40 * 26 * 20 * 2, 0);
    const v = frameView(r, design, DL, frame);
    // interior column of the lower story: tributary 13 × 10 ft, two floors
    expect(Math.max(...v.axial.map((a) => a.N[0]))).toBeGreaterThan(2 * 40 * 13 * 10);
  });
  it("refuses an empty grid", () => {
    expect(() =>
      generateFrame(newProject(), {
        xs: [],
        ys: [10],
        heights: [9],
        column: "post",
        beam: "beam",
        joists: true,
        pads: true,
      }),
    ).toThrow();
  });
});

describe("group editing", () => {
  const p = padenDriveProject();
  const refs = selectBy(p, designProject(p), "kind", { id: p.members.find((m) => m.mark === "P-1")!.id, k: 0 });
  it("selects by kind, moves and deletes together", () => {
    expect(refs.length).toBe(4);
    const q = moveGroup(p, refs, [1, 2, 0]);
    for (const r of refs) {
      const at = (x: typeof p) => locations(x).find((l) => l.id === r.id && l.k === r.k)!.a;
      expect(at(q)).toEqual([at(p)[0] + 1, at(p)[1] + 2]);
    }
    expect(locations(deleteGroup(p, refs)).length).toBe(locations(p).length - 4);
  });
  it("copies the load path inside the group, not the loads from outside it", () => {
    const pf = p.members.filter((m) => m.mark === "P-1" || m.mark === "PF-1").map((m) => ({ id: m.id, k: 0 }));
    const { project: q, refs: made } = copyGroup(p, pf, [30, 0, 0], 2, "new");
    expect(q.members.length).toBe(p.members.length + 4);
    const [a, b] = made.map((r) => q.members.find((m) => m.id === r.id)!);
    const [post, pad] = a.kind === "post" ? [a, b] : [b, a];
    expect(post.links).toEqual([]);
    expect(pad.links.map((l) => l.sourceId)).toEqual([post.id]);
  });
  it("deletes several locations of one member without shifting the rest", () => {
    const col = frame.members.find((m) => m.kind === "post" && (m.plan?.also?.length ?? 0) === 3)!;
    const at = locations(frame).filter((l) => l.id === col.id);
    const left = locations(
      deleteGroup(frame, [
        { id: col.id, k: 0 },
        { id: col.id, k: 2 },
      ]),
    ).filter((l) => l.id === col.id);
    expect(left.map((l) => l.a)).toEqual([at[1].a, at[3].a]);
  });
  it("gives one member's section to others of its kind only", () => {
    const [a, b] = frame.members.filter((m) => m.kind === "beam");
    const big = {
      ...frame,
      members: frame.members.map((m) =>
        m.id === a.id ? ({ ...m, material: { ...(m as BeamSpec).material, size: "6x12" } } as BeamSpec) : m,
      ),
    };
    const { project: q, n } = matchMembers(
      big,
      a.id,
      frame.members.map((m) => m.id),
      "section",
    );
    expect(n).toBe(frame.members.filter((m) => m.kind === "beam").length - 1);
    expect((q.members.find((m) => m.id === b.id) as BeamSpec).material).toMatchObject({ size: "6x12" });
    expect((q.members.find((m) => m.id === b.id) as BeamSpec).spans).toEqual((b as BeamSpec).spans);
  });
  it("copies a story to another level with its own marks and load path", () => {
    const [, l2, l3] = frame.structures[0].levels;
    const bare = { ...frame, members: frame.members.filter((m) => m.levelId !== l3.id) };
    const { project: q, added } = replicateStory(bare, l2.id, [l3.id], "new");
    const src = bare.members.filter((m) => m.levelId === l2.id);
    const made = q.members.filter((m) => m.levelId === l3.id);
    expect(added).toBe(src.length);
    expect(made.length).toBe(src.length);
    expect(made[0].plan!.z - src[0].plan!.z).toBeCloseTo(10, 3);
    expect(new Set(q.members.map((m) => m.mark)).size).toBe(q.members.length);
    expect(designProject(q).circular).toEqual([]);
  });
});

describe("exact coordinates", () => {
  it("moves one location and leaves the others where they are", () => {
    const b = frame.members.find((m) => m.kind === "beam" && m.plan?.also?.length)!;
    const at = (p: typeof frame) => locations(p).filter((l) => l.id === b.id);
    for (const k of [0, 1]) {
      const q = at(setLocation(frame, { id: b.id, k }, [1, 2], [15, 2], 8));
      expect(q[k]).toMatchObject({ a: [1, 2], b: [15, 2], z: 8 });
      expect(q[1 - k]).toMatchObject({ a: at(frame)[1 - k].a, z: at(frame)[1 - k].z });
    }
  });
});

describe("size finder", () => {
  it("offers sizes that pass in the full design, lightest first", () => {
    const m = frame.members.find((x) => x.kind === "beam" && !design.outcomes.get(x.id)!.result!.pass)!;
    const o = passingSizes(frame, m, 3);
    expect(o.length).toBe(3);
    for (const s of o) {
      const r = designProject({
        ...frame,
        members: frame.members.map((x) => (x.id === m.id ? s.member : x)),
      }).outcomes.get(m.id)!.result!;
      expect(r.pass).toBe(true);
      expect(r.governing.ratio).toBeCloseTo(s.ratio, 6);
    }
  });
});

describe("input checks", () => {
  const base = drawMember(newProject(), "beam", "L1", [0, 0], [20, 0], { z: 0, height: 9 }).project;
  const beam = base.members[0] as BeamSpec;
  const area = { label: "Deck", trib: 4, live: { psf: 60 } };
  it("reports a load past the end of the member, in full or in part", () => {
    expect(inputChecks(base, { ...beam, area: [{ ...area, x1: 18, x2: 25 }] })).toEqual([
      expect.stringContaining("only 2.00 ft of its 7.00 ft is applied"),
    ]);
    expect(inputChecks(base, { ...beam, area: [{ ...area, x1: 21, x2: 25 }] })[0]).toContain("not applied");
    expect(inputChecks(base, { ...beam, area: [{ ...area, x1: 0, x2: 20 }] })).toEqual([]);
  });
  it("reports joists that are both a tributary strip and a carried reaction", () => {
    const { project: q } = drawMember(base, "joist", "L1", [0, 0], [20, 10], { z: 1, height: 9 });
    const fj = q.members[1];
    const link = { id: "k", kind: "line" as const, sourceId: fj.id, support: 0, label: "", factor: 1 };
    const strip = [{ ...area, label: `${fj.mark}, half of 10.00 ft` }];
    expect(inputChecks(q, { ...beam, area: [], links: [link] })).toEqual([]);
    expect(inputChecks(q, { ...beam, area: strip, links: [link] })[0]).toContain("may count twice");
    expect(inputChecks(q, { ...beam, area: [], links: [link, { ...link, id: "k2" }] })[0]).toContain("carried twice");
  });
  it("reports a member with no load and a reaction carried in part", () => {
    expect(inputChecks(base, { ...beam, area: [], walls: [], extra: [] })[0]).toContain("No load");
    const post = {
      ...drawMember(base, "post", "L1", [0, 0], undefined, { z: 0, height: 9 }).project.members[1],
    } as PostSpec;
    post.links = [{ id: "k", kind: "point", sourceId: beam.id, support: 0, label: "", factor: 0.8 }];
    expect(inputChecks(base, post)[0]).toContain("80%");
  });
});
