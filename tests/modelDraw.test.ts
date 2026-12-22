import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type { BeamSpec, PostSpec, Project, WallSpec } from "@/engine/project/schema";
import { analyseFrame } from "@/lib/frameModel";
import { findLoadPath } from "@/lib/loadPath";
import {
  assignLoad,
  assignSection,
  clearLoads,
  divideMember,
  drawOn,
  gridTargets,
  joinMembers,
  moveJoint,
  targetAt,
  targetsIn,
  type DrawSettings,
} from "@/lib/modelDraw";
import { gridsFromSpacings, locations, setLevelElevation, type P2 } from "@/lib/modelEdit";
import { follow, followSizes, isConnected } from "@/lib/modelFollow";
import { generateFrame } from "@/lib/modelGroup";

const blank = (): Project => {
  const p: Project = { ...newProject(), members: [], lateral: undefined, grids: gridsFromSpacings([14, 10], [12]) };
  return setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
};
const at = (levelId: string, z: number, offset = 0): DrawSettings => ({
  levelId,
  z,
  offset,
  height: 10,
  section: "",
  marks: "typical",
});
const within =
  (x1: number, y1: number, x2: number, y2: number) =>
  ([x, y]: P2) =>
    x >= x1 && x <= x2 && y >= y1 && y <= y2;
/** each edit as the 3D model makes it: the design and the load path follow */
const edit = (p: Project, fn: (p: Project) => Project) => follow(p, fn(p)).project;
const draw = (p: Project, kind: string, shape: "point" | "line" | "area", o: DrawSettings) =>
  edit(p, (q) => drawOn(q, kind, targetsIn(gridTargets(q.grids, shape), within(-1, -1, 25, 13)), o).project);
const beams = (p: Project) => p.members.filter((m): m is BeamSpec => m.kind === "beam");

/** pads, posts, beams and joists drawn by hand on a 2 × 1 bay grid */
const built = () => {
  let p = blank();
  p = draw(p, "pad", "point", at("L1", 0));
  p = draw(p, "post", "point", at("L1", 0));
  p = draw(p, "beam", "line", at("RF", 10, -9.25 / 12));
  return draw(p, "joist", "area", { ...at("RF", 10), dir: "Y" });
};

describe("quick drawing on the grid", () => {
  it("finds intersections, segments and bays, by click and by window", () => {
    const g = blank().grids;
    expect([gridTargets(g, "point").length, gridTargets(g, "line").length, gridTargets(g, "area").length]).toEqual([
      6, 7, 2,
    ]);
    expect(targetAt(gridTargets(g, "line"), [6, 0.4], "line", 1)).toEqual({ a: [0, 0], b: [14, 0] });
    expect(targetAt(gridTargets(g, "area"), [20, 5], "area", 0)).toEqual({ a: [14, 0], b: [24, 12] });
    expect(targetsIn(gridTargets(g, "point"), within(10, -1, 30, 13))).toHaveLength(4);
  });

  it("draws one mark per length, and nothing twice", () => {
    const o = at("RF", 10);
    const t = gridTargets(blank().grids, "line");
    const r = drawOn(blank(), "beam", t, { ...o, section: "(3) 2x12" });
    expect(beams(r.project).map((b) => [b.spans, 1 + (b.plan?.also?.length ?? 0)])).toEqual([
      [[12], 3],
      [[14], 2],
      [[10], 2],
    ]);
    expect(beams(r.project).every((b) => b.material.kind === "sawn" && b.material.plies === 3)).toBe(true);
    expect(drawOn(r.project, "beam", t, o)).toMatchObject({ skipped: 7, refs: [] });
    expect(beams(drawOn(blank(), "beam", t, { ...o, marks: "new" }).project)).toHaveLength(7);
  });
});

describe("a model drawn by hand", () => {
  it("is connected as it is drawn: the design equals the 3D frame", () => {
    const p = built();
    expect(isConnected(p)).toBe(true);
    const d = designProject(p);
    expect(findLoadPath(p, d).issues).toEqual([]);
    // posts run to the underside of the beams, drawn after them
    const post = p.members.find((m): m is PostSpec => m.kind === "post")!;
    expect(post.height).toBeCloseTo(10 - 9.25 / 12 - 9.25 / 12, 2);
    const r = analyseFrame(p, d);
    const by = new Map<string, [number, number]>();
    for (const c of r.compare) {
      const k = `${c.mark} ${c.quantity}`;
      by.set(k, [c.design, Math.max(c.frame, by.get(k)?.[1] ?? 0)]);
    }
    expect(by.size).toBeGreaterThan(5);
    for (const [k, [design, frame]] of by) expect(Math.abs(frame - design), k).toBeLessThan(0.002 * design + 1);
  });

  it("moves a joint with everything at it; spans, heights and loads follow", () => {
    const p = built();
    const q = edit(p, (x) => moveJoint(x, [14, 0], [16, 0]).project);
    expect(locations(q).filter((l) => l.a[0] === 16 && l.a[1] === 0 && l.b[0] === 16 && l.b[1] === 0)).toHaveLength(2);
    // 16 ft and the now skewed cross beam get their own length; the 8 ft one stays covered by its 10 ft mark
    const drawn = beams(q).flatMap((b) =>
      locations(q)
        .filter((l) => l.id === b.id)
        .map((l) => [Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), b.spans[0]]),
    );
    expect(drawn).toHaveLength(7);
    for (const [L, span] of drawn) expect(span).toBeGreaterThan(L - 0.05);
    expect(drawn.filter(([L, span]) => Math.abs(span - L) > 0.05)).toEqual([[8, 10]]);
    expect(isConnected(q)).toBe(true);
    // one story only
    expect(
      moveJoint(p, [14, 0], [16, 0], [-1, 1]).refs.every((r) => locations(p).find((l) => l.id === r.id)!.z === 0),
    ).toBe(true);
    expect(() => moveJoint(p, [14, 0], [0, 0])).toThrow(/no (length|width)/);
  });

  it("a post drawn under a beam makes it continuous; a design entered on purpose is left alone", () => {
    let p = blank();
    const line = { a: [0, 0] as P2, b: [24, 0] as P2 };
    p = edit(p, (q) => drawOn(q, "beam", [line], at("RF", 10)).project);
    expect(beams(p)[0].spans).toEqual([24]);
    for (const x of [0, 14, 24]) p = edit(p, (q) => drawOn(q, "post", [{ a: [x, 0] }], at("L1", 0)).project);
    expect(beams(p)[0]).toMatchObject({ spans: [14, 10] });
    expect(beams(p)[0].bearing).toHaveLength(3);
    expect(p.members.filter((m) => m.kind === "post" && m.links.length)).toHaveLength(3);
    const own = { ...p, members: p.members.map((m) => (m.kind === "beam" ? { ...m, spans: [12] } : m)) } as Project;
    expect(beams(edit(own, (q) => moveJoint(q, [24, 0], [26, 0]).project))[0].spans).toEqual([12]);
  });
});

describe("sizes changed in the properties", () => {
  const deeper = (p: Project, size: string) =>
    followSizes(p, {
      ...p,
      members: p.members.map((m) => (m.kind === "beam" ? { ...m, material: { ...m.material, size } } : m)) as never,
    });
  const post = (p: Project) => p.members.find((m): m is PostSpec => m.kind === "post")!;

  it("a deeper beam shortens the posts under it, unless their height was entered", () => {
    const p = built();
    const q = deeper(p, "4x12");
    expect(post(p).height - post(q).height).toBeCloseTo(2 / 12, 2);
    expect(post(deeper(q, "4x10")).height).toBeCloseTo(post(p).height, 2);
    const typed = { ...p, members: p.members.map((m) => (m.kind === "post" ? { ...m, height: 9 } : m)) } as Project;
    expect(followSizes(p, typed)).toBe(typed);
    expect(post(deeper(typed, "4x12")).height).toBe(9);
  });

  it("a member with its own design, placed on the model, keeps its span", () => {
    const p = drawOn(blank(), "beam", [{ a: [0, 0], b: [14, 0] }], at("RF", 10)).project;
    const off = { ...p, members: p.members.map((m) => ({ ...m, plan: undefined })) } as Project;
    const id = p.members[0].id;
    const q = edit(off, (x) => drawOn(x, `loc:${id}`, [{ a: [0, 0], b: [15, 0] }], at("RF", 10)).project);
    expect(beams(q)[0]).toMatchObject({ spans: [14], plan: { x2: 15 } });
  });
});

describe("divide and join", () => {
  const loaded = () => {
    let p = drawOn(blank(), "beam", [{ a: [0, 0], b: [24, 0] }], at("RF", 10)).project;
    const id = p.members[0].id;
    p = assignLoad(p, [id], { kind: "line", type: "D", w: 100 }).project;
    p = assignLoad(p, [id], { kind: "line", type: "L", w: 200, x1: 10, x2: 20 }).project;
    return { p: assignLoad(p, [id], { kind: "point", type: "L", P: 1000, x: 14 }).project, id };
  };

  it("each piece takes its share of the loads, and joining gives the member back", () => {
    const { p, id } = loaded();
    const r = divideMember(p, { id, k: 0 }, [14]);
    const [a, b] = r.refs.map((x) => r.project.members.find((m) => m.id === x.id) as BeamSpec);
    expect([a.id, a.spans, b.spans, a.mark === b.mark]).toEqual([id, [14], [10], false]);
    expect(a.extra).toMatchObject([{ w: 100 }, { w: 200, x1: 10 }]);
    expect(b.extra).toMatchObject([{ w: 100 }, { w: 200, x2: 6 }, { P: 1000, x: 0 }]);
    const total = (m: BeamSpec) =>
      m.extra.reduce(
        (s, e) => s + (e.kind === "point" ? e.P! : e.w! * ((e.x2 ?? m.spans.reduce((x, y) => x + y)) - (e.x1 ?? 0))),
        0,
      );
    expect(total(a) + total(b)).toBeCloseTo(100 * 24 + 200 * 10 + 1000, 6);
    const j = joinMembers(r.project, r.refs).project;
    expect(beams(j)).toHaveLength(1);
    expect(beams(j)[0]).toMatchObject({ spans: [14, 10], plan: { x1: 0, x2: 24 } });
    expect(total(beams(j)[0])).toBeCloseTo(100 * 24 + 200 * 10 + 1000, 6);
    // nothing under the joint: one span again once the design follows the model
    expect(beams(follow(r.project, j).project)[0].spans.reduce((s, v) => s + v)).toBe(24);
  });

  it("refuses what it cannot cut or join", () => {
    const { p, id } = loaded();
    expect(() => divideMember(p, { id, k: 0 }, [0.2])).toThrow(/6 in/);
    const two = drawOn(p, "beam", [{ a: [0, 12], b: [24, 12] }], at("RF", 10));
    expect(() => joinMembers(two.project, [{ id, k: 0 }, ...two.refs])).toThrow(/not on the line/);
    let w = drawOn(blank(), "wall", [{ a: [0, 0], b: [24, 0] }], at("L1", 0)).project;
    const wall = w.members[0] as WallSpec;
    w = { ...w, members: [{ ...wall, openings: [{ label: "D1", x1: 10, x2: 13, kings: 1 }] }] };
    expect(() => divideMember(w, { id: wall.id, k: 0 }, [12])).toThrow(/opening D1/);
    const r = divideMember(w, { id: wall.id, k: 0 }, [8]);
    expect((r.project.members[1] as WallSpec).openings).toMatchObject([{ x1: 2, x2: 5 }]);
  });
});

describe("assign", () => {
  it("gives sections and loads to a selection and says how many took them", () => {
    const p = built();
    const ids = p.members.map((m) => m.id);
    const nBeams = beams(p).length;
    expect(assignSection(p, ids, "(3) 2x12").n).toBe(nBeams);
    const area = assignLoad(p, ids, { kind: "area", dead: 20, live: 60 });
    const joists = area.project.members.filter((m) => m.kind === "joist");
    expect(area.n).toBe(joists.length);
    expect(joists[0]).toMatchObject({ dead: { psf: 20 }, live: { psf: 60 } });
    const trib = assignLoad(p, ids, { kind: "area", dead: 20, live: 60, trib: 6 }).project;
    expect(beams(trib)[0].area).toMatchObject([{ trib: 6, dead: { psf: 20 }, live: { psf: 60 } }]);
    expect(assignLoad(p, ids, { kind: "line", type: "D", w: 50, x1: 40 }).n).toBe(0);
    expect(clearLoads(trib, ids).n).toBe(nBeams);
  });
});

it("an edit of a large frame stays quick", () => {
  const p = generateFrame(newProject(), {
    xs: Array(6).fill(12),
    ys: Array(4).fill(14),
    heights: [10, 10],
    column: "post",
    beam: "beam",
    joists: true,
    pads: true,
  });
  expect(isConnected(p)).toBe(true);
  const t = performance.now();
  const q = edit(p, (x) => moveJoint(x, [12, 14], [13, 14]).project);
  console.log(
    "edit",
    Math.round(performance.now() - t),
    "ms",
    locations(q).length,
    "locations",
    q.members.length,
    "marks",
  );
  expect(isConnected(q)).toBe(true);
});
