import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type { Project } from "@/engine/project/schema";
import { applyLinks, findLoadPath } from "@/lib/loadPath";
import { buildModel3D } from "@/lib/model3d";
import {
  arrayLocation,
  mirrorLocation,
  parsePoint,
  copyLocation,
  deleteLocation,
  drawMember,
  gridLetter,
  gridPoints,
  gridsFromSpacings,
  lengthChecks,
  levelRows,
  locations,
  moveLocation,
  parseLength,
  parseSpacings,
  setLengthFromModel,
  setLevelElevation,
  snapPoint,
  spacingsOf,
} from "@/lib/modelEdit";

describe("model editor: grids, levels, snapping", () => {
  it("parses bay spacings and lengths", () => {
    expect(parseSpacings("3@12, 10")).toEqual([12, 12, 12, 10]);
    expect(parseSpacings(`12'-6" 6"`)).toEqual([12.5, 0.5]);
    expect(parseLength(`10'6"`)).toBe(10.5);
    expect(() => parseSpacings("12 abc")).toThrow();
    expect([0, 7, 8, 13, 24].map(gridLetter)).toEqual(["A", "H", "J", "P", "AA"]);
  });

  it("builds an orthogonal grid and reads its spacings back", () => {
    const g = gridsFromSpacings([12, 12], [16], [0, 0]);
    expect(g.map((x) => x.name)).toEqual(["1", "2", "3", "A", "B"]);
    expect(spacingsOf(g)).toEqual({ xs: [12, 12], ys: [16], origin: [0, 0] });
    const pts = gridPoints(g);
    expect(pts).toHaveLength(6);
    expect(pts.find((q) => q.name === "B-3")?.at).toEqual([24, 16]);
  });

  it("snaps to grid intersections, member ends, grid lines and the increment", () => {
    const p: Project = { ...newProject(), grids: gridsFromSpacings([12, 12], [16]) };
    expect(snapPoint(p, [11.8, 0.3], 0.75)).toMatchObject({ at: [12, 0], kind: "grid", name: "A-2" });
    expect(snapPoint(p, [5.2, 0.4], 0.75)).toMatchObject({ at: [5, 0], kind: "on grid", name: "A" });
    expect(snapPoint(p, [5.2, 7.3], 0.75)).toMatchObject({ at: [5, 7.5], kind: "increment" });
    // ortho from (0, 0): the larger offset only
    expect(snapPoint(p, [7.2, 1.4], 0.1, { from: [0, 0], ortho: true }).at).toEqual([7, 0]);
  });

  it("a project with grids only has a model to draw in", () => {
    const p: Project = { ...newProject(), lateral: undefined, members: [], grids: gridsFromSpacings([12], [10]) };
    const m = buildModel3D(p);
    expect(m?.members).toEqual([]);
    expect(m?.bounds.max[0]).toBeGreaterThan(12);
  });

  it("level datums: entered, else 10 ft per level", () => {
    const p = setLevelElevation(newProject(), "RF", 9.25);
    expect(levelRows(p).map((r) => [r.id, r.z, r.height])).toEqual([
      ["L1", 0, 9.25],
      ["RF", 9.25, 9],
    ]);
  });
});

describe("model editor: drawing a structure that designs and carries its load path", () => {
  // two bays of 12 ft by one bay of 16 ft: dropped beams on grids A and B, posts at each grid point, pads
  // under them, floor joists over the bays spanning Y onto the beams
  const build = () => {
    let p: Project = { ...newProject(), grids: gridsFromSpacings([12, 12], [16]), members: [] };
    p = setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
    const o = { z: 10, height: 9 };
    const ids: Record<string, string> = {};
    const put = (key: string, r: { project: Project; id: string }) => {
      p = r.project;
      ids[key] = r.id;
    };
    put("joists", drawMember(p, "joist", "RF", [0, 0], [24, 16], { ...o, dir: "Y" }));
    const beam = { ...o, offset: -9.25 / 12 };
    put("bA", drawMember(p, "beam", "RF", [0, 0], [12, 0], beam));
    put("bA2", drawMember(p, "beam", "RF", [12, 0], [24, 0], beam));
    put("bB", drawMember(p, "beam", "RF", [0, 16], [12, 16], beam));
    put("bB2", drawMember(p, "beam", "RF", [12, 16], [24, 16], beam));
    for (const g of gridPoints(p.grids)) {
      put(`p${g.name}`, drawMember(p, "post", "L1", g.at, undefined, { z: 0, height: 10 }));
      put(`f${g.name}`, drawMember(p, "pad", "L1", g.at, undefined, { z: 0, height: 10 }));
    }
    return { p, ids };
  };

  it("sets design lengths from the drawn geometry", () => {
    const { p, ids } = build();
    const j = p.members.find((m) => m.id === ids.joists);
    expect(j?.kind === "joist" && j.spans).toEqual([16]);
    expect(j?.plan).toMatchObject({ x1: 0, y1: 0, x2: 24, y2: 16, z: 10, dir: "Y" });
    const b = p.members.find((m) => m.id === ids.bA);
    expect(b?.kind === "beam" && b.spans).toEqual([12]);
    expect(b?.plan?.z).toBeCloseTo(10 - 9.25 / 12, 2);
    // posts stop under the beam drawn above them (2x10 joists over a dropped 4x10 beam: 9.25 in. each)
    const post = p.members.find((m) => m.id === ids["pA-1"]);
    expect(post?.kind === "post" && post.height).toBeCloseTo(10 - (2 * 9.25) / 12, 2);
    expect(lengthChecks(p)).toEqual([]);
    expect(buildModel3D(p)?.members.length).toBe(p.members.length);
  });

  it("the load path closes from joists to pads, and every member designs", () => {
    const { p, ids } = build();
    const r = findLoadPath(p, designProject(p));
    const q = applyLinks(p, r.proposals);
    const d = designProject(q);
    for (const m of q.members) expect(d.outcomes.get(m.id)?.error, m.mark).toBeUndefined();
    // joist reactions reach the beams, beam reactions the posts, posts the pads
    const links = (kind: string) => q.members.filter((m) => m.kind === kind).flatMap((m) => m.links);
    expect(links("beam").length).toBe(4);
    for (const m of q.members.filter((x) => x.kind === "post" || x.kind === "footing"))
      expect(m.links.length, m.mark).toBeGreaterThan(0);
    // middle posts carry a beam from each side
    expect(q.members.find((m) => m.id === ids["pA-2"])?.links).toHaveLength(2);
  });

  it("move, copy (typical / new mark) and delete a location", () => {
    const { p, ids } = build();
    const moved = moveLocation(p, { id: ids.bA, k: 0 }, [0, 1, 0]);
    expect(moved.members.find((m) => m.id === ids.bA)?.plan).toMatchObject({ y1: 1, y2: 1 });
    // a post left without the beam above it is listed with its new clear height
    expect(lengthChecks(moved).map((c) => [c.field, c.drawn])).toContainEqual(["height", 9.229]);
    const t = copyLocation(p, { id: ids.bA, k: 0 }, [0, 8, 0], "typical");
    const bt = t.project.members.find((m) => m.id === ids.bA);
    expect(bt?.plan?.also).toEqual([{ x1: 0, y1: 8, x2: 12, y2: 8 }]);
    expect(locations(t.project).filter((l) => l.id === ids.bA)).toHaveLength(2);
    const n = copyLocation(p, { id: ids.bA, k: 0 }, [0, 8, 0], "new");
    const bn = n.project.members.find((m) => m.id === n.id);
    expect(bn?.mark).not.toBe(bt?.mark);
    expect(bn?.links).toEqual([]);
    // deleting the first of two locations promotes the second; the last one unplaces or deletes
    const d1 = deleteLocation(t.project, { id: ids.bA, k: 0 });
    expect(d1.members.find((m) => m.id === ids.bA)?.plan).toMatchObject({ y1: 8, also: undefined });
    expect(deleteLocation(d1, { id: ids.bA, k: 0 }).members.find((m) => m.id === ids.bA)?.plan).toBeUndefined();
    expect(deleteLocation(d1, { id: ids.bA, k: 0 }, "member").members.some((m) => m.id === ids.bA)).toBe(false);
  });

  it("arrays and mirrors a location, and reads typed points", () => {
    const { p, ids } = build();
    const ref = { id: ids.bA, k: 0 };
    const arr = arrayLocation(p, ref, [0, 4, 0], 3, "typical").project.members.find((m) => m.id === ids.bA);
    expect(arr?.plan?.also?.map((l) => l.y1)).toEqual([4, 8, 12]);
    expect(arrayLocation(p, ref, [0, 4, 0], 3, "new").project.members).toHaveLength(p.members.length + 3);
    expect(() => arrayLocation(p, ref, [0, 0, 0], 3, "new")).toThrow();
    const before = p.members.find((m) => m.id === ids.bA)!.plan!;
    const mir = mirrorLocation(p, ref, [0, 5], [10, 5], "typical").project.members.find((m) => m.id === ids.bA);
    expect(mir?.plan).toMatchObject({ x1: before.x1, y1: before.y1 });
    expect(mir?.plan?.also).toEqual([{ x1: before.x1, y1: 10 - before.y1, x2: before.x2, y2: 10 - before.y2! }]);
    const n = mirrorLocation(p, ref, [20, 0], [20, 9], "new");
    expect(n.project.members.find((m) => m.id === n.id)?.plan).toMatchObject({
      x1: 40 - before.x1,
      x2: 40 - before.x2!,
    });
    // a framing area turns with the mirror line, its corners too
    const joists = { id: ids.joists, k: 0 };
    const pl = p.members.find((m) => m.id === ids.joists)!.plan!;
    const about = (q: [number, number], mode: "typical" | "new") => {
      const r = mirrorLocation(p, joists, [0, 0], q, mode);
      return r.project.members.find((m) => m.id === r.id)!.plan!;
    };
    expect(about([5, 5], "new")).toMatchObject({ x1: pl.y1, y1: pl.x1, dir: pl.dir === "X" ? "Y" : "X" });
    expect(about([5, 5], "new").angle).toBeUndefined();
    expect(about([Math.sqrt(3), 1], "new").angle).toBe(-30);
    expect(() => about([5, 5], "typical")).toThrow(/use new marks/);
    expect(parsePoint(`12, 16'-6"`)).toEqual([12, 16.5]);
    expect(parsePoint("@4, -2", [1, 5])).toEqual([5, 3]);
    expect(parsePoint("@4, 0")).toBeUndefined();
    expect(parsePoint("abc")).toBeUndefined();
  });

  it("a drawn length that no longer matches the design is listed, and set only on request", () => {
    const { p, ids } = build();
    const q = moveLocation(p, { id: ids.joists, k: 0 }, [0, 0, 0]);
    const stretched = {
      ...q,
      members: q.members.map((m) => (m.id === ids.bA && m.plan ? { ...m, plan: { ...m.plan, x2: 10 } } : m)),
    } as Project;
    const c = lengthChecks(stretched).filter((x) => x.id === ids.bA);
    expect(c).toEqual([{ id: ids.bA, mark: expect.any(String), field: "span", drawn: 10, design: 12, settable: true }]);
    const fixed = setLengthFromModel(stretched, c[0]);
    const b = fixed.members.find((m) => m.id === ids.bA);
    expect(b?.kind === "beam" && b.spans).toEqual([10]);
    expect(lengthChecks(fixed).filter((x) => x.id === ids.bA)).toEqual([]);
  });
});
