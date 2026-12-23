import { describe, expect, it } from "vitest";
import { newProject } from "@/engine/project";
import { designProject } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame } from "@/lib/frameModel";
import { instances } from "@/lib/loadPath";
import { checkModel } from "@/lib/modelCheck";
import { addOpening, drawOn, type Target } from "@/lib/modelDraw";
import { beamLayout, gridsFromSpacings, levelRows, locations } from "@/lib/modelEdit";
import { follow } from "@/lib/modelFollow";
import { storyLevels } from "@/lib/modelGroup";

const L = (x1: number, y1: number, x2: number, y2: number): Target => ({ a: [x1, y1], b: [x2, y2] });
const P = (x: number, y: number): Target => ({ a: [x, y] });
const DROP = -9.25 / 12;

/** a house drawn as in the 3D model, one tool at a time, the design following every edit */
function site(xs: number[], ys: number[]) {
  let p: Project = { ...newProject("House"), grids: gridsFromSpacings(xs, ys) };
  p = { ...p, structures: [{ ...p.structures[0], levels: storyLevels([9, 9]) }] };
  const rows = levelRows(p);
  const edit = (q: Project) => (p = follow(p, q).project);
  return {
    get p() {
      return p;
    },
    edit,
    draw: (kind: string, level: number, at: Target[], o: { offset?: number; dir?: "X" | "Y" } = {}) =>
      edit(
        drawOn(p, kind, at, {
          levelId: rows[level].id,
          z: rows[level].z,
          height: rows[level].height,
          offset: o.offset ?? 0,
          dir: o.dir,
          section: "",
          marks: "typical",
        }).project,
      ),
  };
}
const of = <K extends MemberSpec["kind"]>(p: Project, kind: K) =>
  p.members.filter((m): m is Extract<MemberSpec, { kind: K }> => m.kind === kind);
const findings = (p: Project) => checkModel(p, designProject(p)).map((f) => f.text);

/** every member designed, everything carried down to a footing, and applied load = reactions */
function sound(p: Project) {
  const d = designProject(p);
  expect(p.members.filter((m) => d.outcomes.get(m.id)?.error).map((m) => d.outcomes.get(m.id)!.error)).toEqual([]);
  const f = analyseFrame(p, d);
  expect(f.model.supports.filter((s) => s.why !== "footing").map((s) => s.text)).toEqual([]);
  f.model.cases.forEach((k, i) => {
    const up = f.sol.cases[i].R.reduce((a, r) => a + r[2], 0);
    const down = k.loads.reduce(
      (a, l) =>
        a -
        (l.kind === "node"
          ? l.F[2]
          : l.kind === "point"
            ? l.P * l.dir[2]
            : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1) * l.dir[2]),
      0,
    );
    expect(Math.abs(up - down), k.id).toBeLessThan(1e-4 * Math.max(1, down));
  });
}

describe("complex houses", () => {
  it("an L-shaped two-story house on bearing walls is designed and carried to the ground", () => {
    const h = site([12, 12, 12, 12], [14, 14, 14]);
    const ext = [L(0, 0, 48, 0), L(24, 28, 48, 28), L(0, 42, 24, 42), L(0, 0, 0, 42), L(48, 0, 48, 28)];
    const walls = [...ext, L(24, 28, 24, 42), L(0, 28, 24, 28)];
    const bays = (y1: number, y2: number, x: number) =>
      Array.from({ length: x / 12 }, (_, i) => L(12 * i, y1, 12 * (i + 1), y2));
    const floor = [...bays(0, 14, 48), ...bays(14, 28, 48), ...bays(28, 42, 24)];
    for (const s of [0, 1]) {
      h.draw("wall", s, walls);
      h.draw("post", s, [P(12, 14), P(24, 14), P(36, 14)]);
      h.draw("beam", s + 1, bays(14, 14, 48), { offset: DROP });
    }
    h.draw("joist", 1, floor, { dir: "Y" });
    h.draw("ceilingJoist", 2, floor, { dir: "Y" });
    h.draw("footing", 0, walls);
    h.draw("pad", 0, [P(12, 14), P(24, 14), P(36, 14)]);
    const wall = locations(h.p).find((l) => l.m.kind === "wall")!;
    h.edit(addOpening(h.p, wall, 8, { type: "window", width: 5, head: 6.875, sill: 3 }).project);
    sound(h.p);
    expect(findings(h.p)).toEqual([]);
    // the walls the beams land on have studs under them and reach the floor above, not the beam's underside
    const under = of(h.p, "wall").filter((w) => w.packs.length);
    expect(under.length).toBe(4);
    expect(Math.min(...of(h.p, "wall").map((w) => w.plateHeight))).toBeGreaterThan(9 - 9.25 / 12 - 0.01);
  });

  it("a skewed wall, a steel beam under a wall above, a deck cantilever and a post on a beam", () => {
    const h = site([12, 12, 12, 12], [14, 14]);
    const base = [L(0, 0, 48, 0), L(0, 0, 0, 28), L(0, 28, 36, 28), L(48, 0, 48, 16), L(36, 28, 48, 16)];
    h.draw("wall", 0, base);
    h.draw("post", 0, [P(12, 14), P(24, 14), P(36, 14)]);
    h.draw("steelBeam", 1, [L(0, 14, 24, 14)], { offset: DROP });
    h.draw("beam", 1, [L(24, 14, 36, 14), L(36, 14, 48, 14)], { offset: DROP });
    h.draw("joist", 1, [L(0, 14, 24, 28), L(24, 14, 36, 28)], { dir: "Y" });
    h.draw("joist", 1, [L(0, -2, 24, 14), L(24, 0, 48, 14)], { dir: "Y" });
    // the joists that run 2 ft past the wall are designed as a cantilever
    expect(of(h.p, "joist").map((j) => [j.leftCantilever ?? 0, ...j.spans, j.rightCantilever ?? 0])).toContainEqual([
      2, 14, 0,
    ]);
    expect(of(h.p, "steelBeam")[0].spans).toEqual([12, 12]);
    h.draw("wall", 1, [L(0, 14, 24, 14), L(0, 28, 36, 28), L(0, 14, 0, 28)]);
    h.draw("post", 1, [P(24, 14), P(30, 14), P(36, 14)]);
    h.draw("beam", 2, [L(24, 14, 30, 14), L(30, 14, 36, 14)], { offset: DROP });
    h.draw("ceilingJoist", 2, [L(0, 14, 36, 28)], { dir: "Y" });
    h.draw("footing", 0, base);
    h.draw("pad", 0, [P(12, 14), P(24, 14), P(36, 14)]);
    sound(h.p);
    expect(findings(h.p)).toEqual([]);
  });

  it("joists over a dropped beam are continuous; through a beam at their own height they are reported", () => {
    const h = site([12, 12], [14, 14]);
    h.draw("wall", 0, [L(0, 0, 24, 0), L(0, 28, 24, 28), L(0, 0, 0, 28), L(24, 0, 24, 28)]);
    h.draw("beam", 1, [L(0, 14, 24, 14)], { offset: DROP });
    const dropped = h.p;
    h.draw("joist", 1, [L(0, 0, 24, 28)], { dir: "Y" });
    expect(of(h.p, "joist")[0].spans).toEqual([14, 14]);
    expect(findings(h.p).filter((t) => /runs through/.test(t))).toEqual([]);

    const flush: Project = {
      ...h.p,
      members: h.p.members.map((m) => (m.kind === "beam" ? { ...m, plan: { ...m.plan!, z: m.plan!.z - DROP } } : m)),
    };
    expect(findings(flush).filter((t) => /runs through B-1/.test(t)).length).toBe(1);
    // its layout does not count the beam it cannot sit on
    expect(beamLayout(of(flush, "joist")[0], instances(flush))?.spans).toEqual([28]);
    expect(of(dropped, "joist")).toEqual([]);
  });
});
