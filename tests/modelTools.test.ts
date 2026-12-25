import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import { projectSchema, type BeamSpec, type JoistSpec, type Project } from "@/engine/project/schema";
import { sectionOptions } from "@/lib/autosize";
import { findLoadPath } from "@/lib/loadPath";
import { clipOf, pasteClip } from "@/lib/modelClip";
import { drawOn, extendTo, type DrawSettings } from "@/lib/modelDraw";
import { gridsFromSpacings, levelRows, locations, setLevelElevation, type P2 } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { groupRefs, offsetGroup, setGroup } from "@/lib/modelGroup";

const blank = (): Project => {
  const p: Project = { ...newProject(), members: [], lateral: undefined, grids: gridsFromSpacings([14, 10], [12]) };
  return setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
};
const on = (levelId: string, z: number, more: Partial<DrawSettings> = {}): DrawSettings => ({
  ...{ levelId, z, height: 10, section: "", marks: "new" as const },
  ...more,
});
const put = (p: Project, kind: string, a: P2, b: P2 | undefined, o: DrawSettings) =>
  follow(p, drawOn(p, kind, [{ a, b }], o).project).project;
const last = (p: Project) => p.members[p.members.length - 1];
const ends = (p: Project, id: string, k = 0) => {
  const l = locations(p).find((x) => x.id === id && x.k === k)!;
  return [l.a, l.b];
};

describe("extend and trim", () => {
  const p0 = put(blank(), "beam", [2, 0], [10, 0], on("RF", 10));
  const id = last(p0).id;
  const ref = { id, k: 0 };
  it("brings the near end of a beam to a line beyond it, and its design length along", () => {
    const p = follow(p0, extendTo(p0, ref, [14, -5], [14, 5], [9, 0])).project;
    expect(ends(p, id)).toEqual([
      [2, 0],
      [14, 0],
    ]);
    expect((p.members[0] as BeamSpec).spans).toEqual([12]);
    expect(ends(extendTo(p0, ref, [0, -5], [0, 5], [9, 0]), id)[0]).toEqual([0, 0]);
    // a line at an angle
    expect(ends(extendTo(p0, ref, [12, 0], [14, 2], [9, 0]), id)[1]).toEqual([12, 0]);
  });
  it("cuts off the part picked where the line crosses it", () => {
    const at = (x: number) => ends(extendTo(p0, ref, [6, -5], [6, 5], [x, 0]), id).map((q) => q[0]);
    expect(at(9)).toEqual([2, 6]);
    expect(at(3)).toEqual([6, 10]);
  });
  it("moves the side of a framing area that runs along the line, at an angle too", () => {
    for (const angle of [0, 30]) {
      const t = (angle * Math.PI) / 180;
      const turn = ([x, y]: P2): P2 => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)];
      const p = put(
        blank(),
        "joist",
        turn([0, 0]),
        turn([10, 12]),
        on("RF", 10, { dir: "Y", angle: angle || undefined }),
      );
      const j = last(p) as JoistSpec;
      const q = extendTo(p, { id: j.id, k: 0 }, turn([-3, 14]), turn([20, 14]), turn([5, 5]));
      const [a, b] = ends(q, j.id);
      expect(a.map((v, i) => v - turn([0, 0])[i]).every((v) => Math.abs(v) < 0.002)).toBe(true);
      expect(b.map((v, i) => v - turn([10, 14])[i]).every((v) => Math.abs(v) < 0.002)).toBe(true);
      expect(() => extendTo(p, { id: j.id, k: 0 }, turn([0, 14]), turn([20, 20]), turn([5, 5]))).toThrow(/No side/);
    }
  });
  it("refuses a line the member runs along, or already ends on", () => {
    expect(() => extendTo(p0, ref, [0, 3], [20, 3], [9, 0])).toThrow(/runs along/);
    expect(() => extendTo(p0, ref, [10, -3], [10, 3], [9, 0])).toThrow(/already ends/);
    const post = put(p0, "post", [2, 0], undefined, on("L1", 0));
    expect(() => extendTo(post, { id: last(post).id, k: 0 }, [0, 0], [0, 1], [2, 0])).toThrow(/no length/);
  });
});

describe("offset", () => {
  it("copies a wall beside itself on the side clicked", () => {
    const p = put(blank(), "wall", [0, 0], [0, 12], on("L1", 0));
    const ref = { id: last(p).id, k: 0 };
    const r = offsetGroup(p, [ref], [5, 3], 4, 2, "new");
    expect(r.refs.map((x) => ends(r.project, x.id, x.k)[0])).toEqual([[8, 0]]);
    expect(r.project.members.map((m) => m.plan!.x1)).toEqual([0, 4, 8]);
    expect(offsetGroup(p, [ref], [-5, 3], 4, 1, "typical").project.members[0].plan!.also).toEqual([
      { x1: -4, y1: 0, x2: -4, y2: 12 },
    ]);
    const post = put(p, "post", [2, 0], undefined, on("L1", 0));
    expect(() => offsetGroup(post, [{ id: last(post).id, k: 0 }], [5, 3], 4, 1, "new")).toThrow(/Select beams/);
  });
});

describe("copy and paste", () => {
  let p = blank();
  p = put(p, "pad", [0, 0], undefined, on("L1", 0));
  p = put(p, "pad", [14, 0], undefined, on("L1", 0));
  p = put(p, "post", [0, 0], undefined, on("L1", 0));
  p = put(p, "post", [14, 0], undefined, on("L1", 0));
  p = put(p, "beam", [0, 0], [14, 0], on("RF", 10));
  const refs = locations(p).map(({ id, k }) => ({ id, k }));
  const clip = clipOf(p, refs, levelRows(p))!;
  it("puts copies with their loads and load path at a point, on the levels as far apart", () => {
    const r = pasteClip(p, clip, "L1", levelRows(p), "new", [0, 12]);
    expect(r.refs).toHaveLength(5);
    const made = r.project.members.slice(5);
    expect(made.map((m) => [m.mark, m.levelId, m.plan!.x1, m.plan!.y1, m.plan!.z])).toEqual(
      p.members.map((m, i) => [made[i].mark, m.levelId, m.plan!.x1, 12, m.plan!.z]),
    );
    expect(new Set(r.project.members.map((m) => m.mark)).size).toBe(10);
    // the copied beam stands on the copied posts, and they on the copied pads
    expect(made.map((m) => m.links.map((l) => made.findIndex((x) => x.id === l.sourceId)))).toEqual([
      ...[[2], [3], [4], [4], []],
    ]);
    expect(findLoadPath(r.project, designProject(r.project)).issues).toEqual([]);
  });
  it("goes to another project, at the same place, without what it left behind", () => {
    const other = { ...blank(), info: { ...p.info, name: "Another house" } };
    const beam = clipOf(p, [{ id: p.members[4].id, k: 0 }], levelRows(p))!;
    const r = pasteClip(other, beam, "RF", levelRows(other), "typical");
    expect(r.project.members).toHaveLength(1);
    expect(r.project.members[0]).toMatchObject({ kind: "beam", links: [], levelId: "RF", plan: { x1: 0, x2: 14 } });
    expect(r.project.members[0].id).not.toBe(p.members[4].id);
  });
  it("adds places to the same marks", () => {
    const r = pasteClip(p, clip, "L1", levelRows(p), "typical", [0, 12]);
    expect(r.project.members).toHaveLength(5);
    expect(r.project.members.every((m) => m.plan!.also?.length === 1)).toBe(true);
    expect(r.refs.every((x) => x.k === 1)).toBe(true);
    expect(() => pasteClip(p, clip, "L1", levelRows(p), "typical")).toThrow(/there already/);
  });
});

describe("named groups", () => {
  it("finds every place of its members, whatever was deleted since", () => {
    let p = put(blank(), "post", [0, 0], undefined, on("L1", 0));
    p = put(p, "post", [14, 0], undefined, on("L1", 0));
    const ids = p.members.map((m) => m.id);
    p = projectSchema.parse(setGroup(p, "Porch", ids));
    expect(groupRefs(p, "Porch")).toHaveLength(2);
    const less = { ...p, members: p.members.slice(1) };
    expect(groupRefs(less, "Porch")).toEqual([{ id: ids[1], k: 0 }]);
    expect(setGroup(p, "Porch", ids.slice(1)).groups).toEqual([{ name: "Porch", ids: ids.slice(1) }]);
    expect(setGroup(p, "Porch", []).groups).toBeUndefined();
  });
});

describe("section list", () => {
  it("has the timbers up to 8x12, and refuses a section it does not have", () => {
    const p = put(blank(), "beam", [0, 0], [14, 0], on("RF", 10, { section: "6x14" }));
    expect((last(p) as BeamSpec).material).toMatchObject({ kind: "sawn", size: "6x14", plies: 1 });
    const labels = sectionOptions(last(p)).map((o) => o.label);
    for (const s of ["6x14", "8x8", "8x10", "8x12"]) expect(labels).toContain(s);
    expect(() => put(blank(), "beam", [0, 0], [14, 0], on("RF", 10, { section: "9x9" }))).toThrow(/9x9/);
  });
});
