import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import { padenDriveProject } from "@/engine/project/padenDrive";
import type { JoistSpec, MemberSpec, PostSpec, Project, WallSpec } from "@/engine/project/schema";
import { projectSchema } from "@/engine/project/schema";
import { findLoadPath, takedown } from "@/lib/loadPath";
import { areaBox, buildModel3D } from "@/lib/model3d";
import { addPacks } from "@/lib/modelBuilder";
import { checkModel, drawingSlips } from "@/lib/modelCheck";
import { addOpening, alignToGrid, drawOn, moveJoint, type DrawSettings } from "@/lib/modelDraw";
import {
  gridsFromSpacings,
  levelRows,
  locations,
  moveLocation,
  removeMember,
  setLevelElevation,
  type LocRef,
  type P2,
} from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { generateFrame, rotateGroup } from "@/lib/modelGroup";
import {
  addGrid,
  gridAt,
  gridAxis,
  insertStory,
  moveGrid,
  moveLevel,
  removeGrid,
  renameGrid,
  setStoryHeight,
} from "@/lib/modelSetup";
import { forcesTable } from "@/lib/modelTables";

/** posts, beams, joists and pads on a 2 × 1 bay grid, two stories of 10 ft */
const frame = generateFrame(newProject(), {
  xs: [14, 12],
  ys: [10],
  heights: [10, 10],
  column: "post",
  beam: "beam",
  joists: true,
  pads: true,
});
/** each edit as the 3D model makes it: the design and the load path follow */
const edit = (p: Project, fn: (p: Project) => Project) => {
  const q = follow(p, fn(p)).project;
  expect(() => projectSchema.parse(q)).not.toThrow();
  return q;
};
const issues = (p: Project) => findLoadPath(p, designProject(p)).issues.map((i) => `${i.mark} ${i.support}: ${i.text}`);
const refs = (p: Project, kind?: MemberSpec["kind"]): LocRef[] =>
  locations(p)
    .filter((l) => !kind || l.m.kind === kind)
    .map(({ id, k }) => ({ id, k }));
const xs = (p: Project, kind: MemberSpec["kind"]) =>
  [...new Set(locations(p).flatMap((l) => (l.m.kind === kind ? [l.a[0], l.b[0]] : [])))].sort((a, b) => a - b);
const line = (p: Project, name: string) => p.grids!.findIndex((g) => g.name === name);

const at = (levelId: string, z: number): DrawSettings => ({
  levelId,
  z,
  offset: 0,
  height: 10,
  section: "",
  marks: "typical",
});
const blank = (): Project => {
  const p: Project = { ...newProject(), members: [], lateral: undefined, grids: gridsFromSpacings([14, 10], [12]) };
  return setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
};
const wall = (p: Project) => p.members.find((m): m is WallSpec => m.kind === "wall")!;
const walled = edit(blank(), (p) => drawOn(p, "wall", [{ a: [0, 0], b: [14, 0] }], at("L1", 0)).project);
/** a beam at mid-length of two bearing walls */
const packed = [
  (q: Project) => drawOn(q, "wall", [{ a: [0, 12], b: [14, 12] }], { ...at("L1", 0), marks: "new" }).project,
  (q: Project) => drawOn(q, "beam", [{ a: [7, 0], b: [7, 12] }], at("RF", 10)).project,
].reduce(edit, walled);
/** the same without the stud packs drawing the beam put under it */
const beamOnWalls: Project = {
  ...packed,
  members: packed.members.map((m) => (m.kind === "wall" ? { ...m, packs: [] } : m)),
};

describe("grid lines one at a time", () => {
  it("moves a line with everything drawn on it, and the design follows", () => {
    expect(xs(frame, "post")).toEqual([0, 14, 26]);
    const q = edit(frame, (p) => moveGrid(p, line(p, "2"), 12));
    expect([xs(q, "post"), xs(q, "footing"), xs(q, "beam"), xs(q, "joist")]).toEqual(
      Array.from({ length: 4 }, () => [0, 12, 26]),
    );
    expect(gridAt(q.grids![line(q, "2")])).toBe(12);
    expect(issues(q)).toEqual([]);
    // nothing else moved, and the line alone when asked so
    expect(new Set(locations(q).map((l) => l.a[1]))).toEqual(new Set(locations(frame).map((l) => l.a[1])));
    expect(xs(moveGrid(frame, line(frame, "2"), 12, false), "post")).toEqual([0, 14, 26]);
  });
  it("crossing lines run on to a line moved past their ends", () => {
    const q = moveGrid(frame, line(frame, "3"), 40);
    const a = q.grids![line(q, "A")];
    expect(Math.max(a.x1, a.x2)).toBe(44);
  });
  it("adds, renames and removes lines; refuses doubles and members without length", () => {
    const q = addGrid(frame, "X", 20, "2.5");
    const g = q.grids![line(q, "2.5")];
    expect([gridAxis(g), g.y1, g.y2]).toEqual(["X", -4, 14]);
    expect(() => addGrid(q, "X", 20.1, "9")).toThrow(/already there/);
    expect(() => addGrid(q, "Y", 5, "2.5")).toThrow(/exists/);
    expect(() => moveGrid(frame, line(frame, "2"), 26)).toThrow(/already there/);
    expect(renameGrid(q, 0, "1A").grids![0].name).toBe("1A");
    expect(removeGrid(q, line(q, "2.5")).grids).toEqual(frame.grids);
    const only: Project = { ...frame, grids: frame.grids!.filter((x) => x.name !== "3") };
    expect(() => moveGrid(only, line(only, "2"), 26)).toThrow(/no length/);
  });
});

describe("stories", () => {
  const rows = (p: Project) => levelRows(p).map((r) => [r.name, r.z]);
  const ids = levelRows(frame).map((r) => r.id);
  const heights = (p: Project) =>
    [...new Set(p.members.filter((m): m is PostSpec => m.kind === "post").map((m) => m.height))].sort((a, b) => a - b);

  it("a taller story lifts what is above it; its posts are designed for the new height", () => {
    const h0 = heights(frame);
    const q = edit(frame, (p) => setStoryHeight(p, ids[0], 12));
    expect(rows(q).map((r) => r[1])).toEqual([0, 12, 22]);
    expect(Math.max(...heights(q))).toBeCloseTo(Math.max(...h0) + 2, 2);
    expect(issues(q)).toEqual([]);
  });
  it("one level moves alone: the story below grows, the one above shrinks", () => {
    const q = edit(frame, (p) => moveLevel(p, ids[1], 11));
    expect(rows(q).map((r) => r[1])).toEqual([0, 11, 20]);
    expect(issues(q)).toEqual([]);
    expect(() => moveLevel(frame, ids[1], 20)).toThrow(/between/);
  });
  it("inserts a story: the levels above go up with their members", () => {
    const q = insertStory(frame, ids[0], "Mezzanine", 9);
    expect(rows(q)).toEqual([
      [rows(frame)[0][0], 0],
      ["Mezzanine", 10],
      [rows(frame)[1][0], 19],
      [rows(frame)[2][0], 29],
    ]);
    const z = (p: Project, id: string) => Math.max(...locations(p).flatMap((l) => (l.m.levelId === id ? [l.z] : [])));
    expect(z(q, ids[1])).toBeCloseTo(z(frame, ids[1]) + 9, 3);
    expect(z(q, ids[0])).toBeCloseTo(z(frame, ids[0]), 3);
    // on top of the highest level nothing moves
    const t = insertStory(frame, ids[2], "Penthouse", 8);
    expect(rows(t).at(-1)).toEqual(["Penthouse", 28]);
    expect(locations(t).map((l) => l.z)).toEqual(locations(frame).map((l) => l.z));
  });
});

describe("rotate", () => {
  it("turns a whole frame a quarter: same loads, same design", () => {
    const r = edit(frame, (p) => rotateGroup(p, refs(p), [0, 0], 90, 0, "typical").project);
    expect(xs(r, "post")).toEqual([-10, 0]);
    const dirs = (p: Project) => p.members.filter((m): m is JoistSpec => m.kind === "joist").map((m) => m.plan!.dir);
    expect(dirs(r)).toEqual(dirs(frame).map((d) => (d === "X" ? "Y" : d === "Y" ? "X" : d)));
    expect(issues(r)).toEqual([]);
    const down = (p: Project) =>
      takedown(p, designProject(p))
        .filter((x) => p.members.find((m) => m.id === x.id)?.kind === "footing")
        .map((x) => [x.mark, Math.round(x.byType.D), Math.round(x.byType.L)]);
    expect(down(frame).length).toBeGreaterThan(0);
    expect(down(r)).toEqual(down(frame));
  });
  it("copies about a point at equal angles; areas turn with their span", () => {
    const beam = refs(frame, "beam").slice(0, 1);
    const r = rotateGroup(frame, beam, [0, 0], 30, 2, "new");
    const a = locations(r.project).find((l) => l.id === r.refs[0].id)!;
    const o = locations(frame).find((l) => l.id === beam[0].id && l.k === beam[0].k)!;
    const angle = (l: { a: P2; b: P2 }) => (Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180) / Math.PI;
    expect(angle(a) - angle(o)).toBeCloseTo(60, 1);
    expect(r.project.members.length).toBe(frame.members.length + 2);
    const turned = rotateGroup(frame, refs(frame, "joist"), [0, 0], 30, 0, "new").project;
    const [j, was] = [turned, frame].map((p) => locations(p).find((l) => l.m.kind === "joist")!);
    expect([j.m.plan!.angle, j.m.plan!.dir]).toEqual([30, was.m.plan!.dir]);
    const size = (l: typeof j) => {
      const { s, c } = areaBox(l.m.plan, l.a, l.b);
      return [s[1] - s[0], c[1] - c[0]].map((v) => Math.round(v * 100) / 100);
    };
    expect(size(j)).toEqual(size(was));
    expect(() => rotateGroup(frame, beam, [0, 0], 0, 1, "new")).toThrow(/angle/);
  });
});

describe("align, openings, stud packs", () => {
  it("puts ends drawn a few inches off onto the grid", () => {
    const p = drawOn(blank(), "post", [{ a: [0.3, 11.8] }, { a: [7, 5] }], at("L1", 0)).project;
    const r = alignToGrid(p, refs(p));
    expect(r.n).toBe(1);
    expect(locations(r.project).map((l) => l.a)).toEqual([
      [0, 12],
      [7, 5],
    ]);
  });
  it("cuts a window and a door in a wall with the studs of the general notes", () => {
    const ref = refs(walled)[0];
    let p = edit(walled, (q) => addOpening(q, ref, 4, { type: "window", width: 5, head: 6.875, sill: 3 }).project);
    p = edit(p, (q) => addOpening(q, ref, 13.9, { type: "door", width: 3, head: 6.875, sill: 0 }).project);
    expect(wall(p).openings).toEqual([
      { label: "W1", type: "window", x1: 1.5, x2: 6.5, head: 6.875, sill: 3, jacks: 2, kings: 3 },
      { label: "D1", type: "door", x1: 10.75, x2: 13.75, head: 6.875, sill: undefined, jacks: 1, kings: 2 },
    ]);
    const put = (x: number, width: number, head = 6.875) =>
      addOpening(p, ref, x, { type: "window", width, head, sill: 3 });
    expect(() => put(5, 3)).toThrow(/W1 is there/);
    expect(() => put(8, 14)).toThrow(/at most/);
    expect(() => put(8.5, 2, 9.9)).toThrow(/too high/);
  });
  it("drawing a beam onto stud walls puts studs under its ends, and they go with it", () => {
    const packs = (p: Project) => p.members.flatMap((m) => (m.kind === "wall" ? [m.packs.map((k) => k.x)] : []));
    expect(packs(packed)).toEqual([[7], [7]]);
    expect([...designProject(packed).outcomes.values()].filter((o) => o.error)).toEqual([]);
    expect(packs(edit(packed, (p) => moveLocation(p, refs(p, "beam")[0], [3, 0, 0])))).toEqual([[10], [10]]);
    expect(packs(edit(packed, (p) => removeMember(p, refs(p, "beam")[0].id)))).toEqual([[], []]);
  });
  it("puts a stud pack under the beam on the chosen wall only", () => {
    const p = beamOnWalls;
    const walls = p.members.filter((m) => m.kind === "wall");
    expect(walls.length).toBe(2);
    const r = addPacks(p, [walls[0].id]);
    expect(r.packs.length).toBe(1);
    const packs = r.project.members.flatMap((m) => (m.kind === "wall" ? [m.packs.map((k) => k.x)] : []));
    expect(packs[0]!.length).toBe(1);
    expect(packs[0]![0]).toBeCloseTo(7, 1);
    expect(packs[1]).toEqual([]);
  });
});

describe("check of the drawing", () => {
  it("a clean frame has no findings", () => expect(checkModel(frame, designProject(frame))).toEqual([]));
  it("finds a member drawn twice, an overlap, and joints that miss each other by inches", () => {
    const beam = locations(frame).find((l) => l.m.kind === "beam" && l.a[1] === l.b[1])!;
    const more = (a: P2, b: P2): Project => ({
      ...frame,
      members: [
        ...frame.members,
        {
          ...beam.m,
          id: "x",
          mark: "X-1",
          links: [],
          plan: { ...beam.m.plan!, x1: a[0], y1: a[1], x2: b[0], y2: b[1], z: beam.z, also: undefined },
        } as MemberSpec,
      ],
    });
    const kinds = (p: Project) => drawingSlips(p).map((f) => f.kind);
    expect(kinds(more(beam.b, beam.a))).toEqual(["Drawn twice"]);
    expect(kinds(more([beam.a[0] + 2, beam.a[1]], [beam.b[0] - 2, beam.b[1]]))).toEqual(["Overlap"]);
    const post = refs(frame, "post")[0];
    const p = locations(frame).find((l) => l.id === post.id && l.k === post.k)!;
    const off = drawingSlips(moveJoint(frame, p.a, [p.a[0] + 0.3, p.a[1]], [-1, 5]).project);
    expect(off.map((f) => f.kind)).toEqual(["Joints apart"]);
    expect(off[0]!.text).toMatch(/apart/);
    // a beam run 3 in. past the post to its face, and walls offset at a corner, are drawn on purpose
    expect(kinds(padenDriveProject())).toEqual([]);
  });
});

describe("check of the design and the supports", () => {
  it("names what stands on nothing, at its own location, and a member that could not be designed", () => {
    const pads = refs(frame, "footing");
    const gone: Project = { ...frame, members: frame.members.filter((m) => m.kind !== "footing") };
    const found = checkModel(gone, designProject(gone)).filter((f) => f.kind === "Not supported");
    expect(found.length).toBe(pads.length);
    expect(new Set(found.map((f) => `${f.refs[0]!.id}#${f.refs[0]!.k}`)).size).toBe(pads.length);
    // a wall without the stud pack its point load needs has no design
    const none = checkModel(beamOnWalls, designProject(beamOnWalls)).filter((f) => f.kind === "No design");
    expect(none.map((f) => f.refs[0]!.id)).toEqual(refs(beamOnWalls, "wall").map((r) => r.id));
    expect(none[0]!.text).toMatch(/stud pack/);
  });
});

describe("forces along a member", () => {
  it("lists the supports and tenth points; the largest moment is the diagram's", () => {
    const m = buildModel3D(frame, designProject(frame))!.members.find(
      (x) => x.kind === "beam" && x.analytical.element,
    )!;
    const e = m.analytical.element!;
    const t = forcesTable(e);
    expect(t.rows.length).toBeGreaterThanOrEqual(11);
    expect(Number(t.rows[0]![0])).toBe(0);
    expect(Number(t.rows.at(-1)![0])).toBeCloseTo(e.total, 2);
    expect(t.rows.filter((r) => r[1] === "support").length).toBe(e.supports.length);
    const mid = Math.max(...t.rows.map((r) => Number(r[2])));
    const peak = Math.max(...e.Mmax) / 1000;
    expect(mid).toBeLessThanOrEqual(peak + 0.01);
    expect(mid).toBeGreaterThan(0.9 * peak);
  });
});
