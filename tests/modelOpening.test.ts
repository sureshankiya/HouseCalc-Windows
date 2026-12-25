import { describe, expect, it } from "vitest";
import { newProject } from "@/engine/project";
import { designProject } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame } from "@/lib/frameModel";
import { takedown } from "@/lib/loadPath";
import { checkModel } from "@/lib/modelCheck";
import { drawMember, levelRows, type DrawKind, type DrawOptions, type P2 } from "@/lib/modelEdit";
import { follow, reconnect } from "@/lib/modelFollow";
import { rotateGroup, storyLevels } from "@/lib/modelGroup";
import { cutOpening, openingHost } from "@/lib/modelOpening";

type M<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;
/** a model drawn by hand, the design following each step */
class Model {
  p: Project;
  constructor(stories: number[]) {
    const p = newProject();
    this.p = { ...p, structures: p.structures.map((s, i) => (i ? s : { ...s, levels: storyLevels(stories) })) };
  }
  do(fn: (p: Project) => Project) {
    this.p = follow(this.p, fn(this.p)).project;
  }
  draw(kind: DrawKind, level: number, a: P2, b?: P2, o: Partial<DrawOptions> = {}, patch: object = {}) {
    const row = levelRows(this.p)[level];
    let id = "";
    this.do((p) => {
      const r = drawMember(p, kind, row.id, a, b, { z: row.z, height: row.height, ...o });
      id = r.id;
      return { ...r.project, members: r.project.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) } as Project;
    });
    return id;
  }
  get<K extends MemberSpec["kind"]>(mark: string) {
    return this.p.members.find((m) => m.mark === mark) as M<K>;
  }
  level = (i: number) => levelRows(this.p)[i].id;
}
const reactions = (p: Project, id: string) =>
  (
    designProject(p).outcomes.get(id)!.result as {
      reactions: { byType: Record<string, number>; perFoot?: Record<string, number> }[];
    }
  ).reactions;

const floor = () => {
  const m = new Model([9, 9]);
  m.draw("wall", 0, [0, 0], [24, 0]);
  m.draw("wall", 0, [0, 14], [24, 14]);
  const j = m.draw("joist", 1, [0, 0], [24, 14], { dir: "Y" }, { size: "2x12", spacing: 16 });
  return { m, j };
};

describe("floor openings", () => {
  it("frames a stair opening: joists beside it, tail joists, headers on doubled trimmers", () => {
    const { m, j } = floor();
    const mark = m.p.members.find((x) => x.id === j)!.mark;
    const before = m.p;
    let r!: ReturnType<typeof cutOpening>;
    m.do((p) => (r = cutOpening(p, { id: j, k: 0 }, [8, 4], [12, 9])).project);
    // 0 → 8 and 12 → 24 keep the mark; 4 ft and 5 ft tails at the two ends
    const main = m.get<"joist">(mark);
    expect([main.plan!.x1, main.plan!.x2, main.plan!.also!.map((c) => [c.x1, c.x2])]).toEqual([0, 8, [[12, 24]]]);
    expect(main.spans).toEqual([14]);
    expect(r.tails.map((t) => m.get<"joist">(t).spans)).toEqual([[4], [5]]);
    expect(r.headers.map((t) => m.get<"beam">(t).spans)).toEqual([[4], [4]]);
    const trim = m.get<"beam">(r.trimmers[0]);
    expect([r.trimmers.length, trim.spans, trim.plan!.also!.length]).toEqual([1, [14], 1]);
    expect(trim.material).toMatchObject({ size: "2x12", plies: 2 });

    // by hand: header w = tail reaction; trimmer = one joist share + the two header reactions
    const d = designProject(m.p);
    const live = 40;
    const h1 = reactions(m.p, m.get(r.headers[0]).id)[0].byType.L;
    const h2 = reactions(m.p, m.get(r.headers[1]).id)[0].byType.L;
    expect(h1).toBeCloseTo((live * 4 * 4) / 2 / 2, 0);
    expect(h2).toBeCloseTo((live * 5 * 4) / 2 / 2, 0);
    const RA = (live * (16 / 12) * 14) / 2 + (h1 * 10) / 14 + (h2 * 5) / 14;
    expect(reactions(m.p, trim.id)[0].byType.L).toBeCloseTo(RA, 0);
    // everything drawn is supported but for the walls, which stand on nothing yet
    const slips = checkModel(m.p, d).filter(
      (f) => !f.refs.some((x) => m.p.members.find((v) => v.id === x.id)?.kind === "wall"),
    );
    expect(slips).toEqual([]);
    expect(m.p.members.every((x) => !d.outcomes.get(x.id)?.error)).toBe(true);
    expect(before.members).toHaveLength(3);
  });

  it("leaves out the trimmer along a wall and the header on a beam", () => {
    const { m, j } = floor();
    m.draw("wall", 0, [0, 0], [0, 14]);
    const r = cutOpening(m.p, { id: j, k: 0 }, [0.2, 0.3], [4, 6]);
    expect([r.tails.length, r.headers.length, r.trimmers.length]).toEqual([1, 1, 1]);
    const t = r.project.members.find((x) => x.mark === r.trimmers[0])!;
    expect([t.plan!.x1, t.plan!.also]).toEqual([4, undefined]);
  });

  it("says why it cannot cut", () => {
    const { m, j } = floor();
    const ref = { id: j, k: 0 };
    expect(() => cutOpening(m.p, ref, [20, 4], [30, 9])).toThrow(/goes past the edge/);
    expect(() => cutOpening(m.p, ref, [20, 4], [20.5, 9])).toThrow(/at least 1 ft/);
    expect(() => openingHost(m.p, m.level(1), [40, 4], [44, 9])).toThrow(/over the joists or rafters/);
    expect(openingHost(m.p, m.level(1), [8, 4], [12, 9]).id).toBe(j);
    const t = m.draw("truss", 2, [0, 0], [24, 14], { dir: "Y" });
    expect(() => cutOpening(m.p, { id: t, k: 0 }, [8, 4], [12, 9])).toThrow(/trusses/);
  });
});

describe("roof openings and slopes", () => {
  const roof = () => {
    const m = new Model([9]);
    m.draw("wall", 0, [0, 0], [30, 0]);
    m.draw("wall", 0, [0, 24], [30, 24]);
    const r = m.draw("rafter", 1, [0, 0], [30, 24], { dir: "Y" }, { size: "2x10", spacing: 24 });
    const b = m.draw(
      "ridge",
      1,
      [0, 12],
      [30, 12],
      { offset: 4 },
      { material: { kind: "scl", product: "LVL 2.0E", plies: 3, plyWidth: 1.75, d: 16 } },
    );
    return { m, r, b };
  };

  it("a ridge beam carries the rafters on both sides", () => {
    const { m, r, b } = roof();
    const ridge = reactions(m.p, r)[1].perFoot!.Lr;
    expect(m.p.members.find((x) => x.id === b)!.links.map((l) => l.factor)).toEqual([2]);
    expect(reactions(m.p, b)[0].byType.Lr).toBeCloseTo((2 * ridge * 30) / 2, 0);
    // a project connected before both slopes were counted: said, and put right by connecting again
    const once = (x: MemberSpec) => ({ ...x, links: x.links.map((l) => ({ ...l, factor: 1 })) }) as MemberSpec;
    const old = { ...m.p, members: m.p.members.map((x) => (x.id === b ? once(x) : x)) };
    const said = (p: Project) => checkModel(p, designProject(p)).filter((f) => f.text.includes("one slope only"));
    expect(said(old)).toHaveLength(1);
    expect(said(m.p)).toEqual([]);
    expect(
      reconnect(old)
        .members.find((x) => x.id === b)!
        .links.map((l) => l.factor),
    ).toEqual([2]);
  });

  it("frames a skylight in one slope: sloped trimmers from the wall to the ridge beam", () => {
    const { m, r, b } = roof();
    const total = () => {
      const d = designProject(m.p);
      return m.p.members
        .filter((x) => x.kind === "wall" || x.id === b)
        .reduce(
          (s, x) =>
            s +
            (d.outcomes.get(x.id)!.linked ?? []).reduce(
              (q, l) => (l.type === "Lr" ? q + (l.kind === "point" ? l.P! : l.w! * ((l.x2 ?? 30) - (l.x1 ?? 0))) : q),
              0,
            ),
          0,
        );
    };
    const was = total();
    let c!: ReturnType<typeof cutOpening>;
    m.do((p) => (c = cutOpening(p, { id: r, k: 0 }, [10, 4], [14, 8])).project);
    const trim = m.get<"beam">(c.trimmers[0]);
    expect([trim.pitch, trim.spans, trim.plan!.y1, trim.plan!.y2]).toEqual([4, [12], 0, 12]);
    const [t1, t2] = c.tails.map((t) => m.get<"rafter">(t));
    expect([t1.run, t1.overhang, t2.run, t2.overhang, t2.plan!.roof]).toEqual([4, 1.5, 4, 0, "shed"]);
    // the header is on the slope: 4 in 12 for 8 ft above the eave
    expect(m.get(c.headers[1]).plan!.z - trim.plan!.z).toBeCloseTo((8 * 4) / 12, 2);
    const d = designProject(m.p);
    expect(m.p.members.filter((x) => d.outcomes.get(x.id)?.error)).toEqual([]);
    const slips = checkModel(m.p, d).filter(
      (f) => !f.refs.some((x) => ["wall"].includes(m.p.members.find((v) => v.id === x.id)!.kind) || x.id === b),
    );
    expect(slips).toEqual([]);
    // the walls and the ridge beam get what they had, less the opening, plus the trimmers' own share
    const open = 20 * 4 * 4;
    const share = 2 * 20 * 2 * 12;
    expect(total()).toBeGreaterThan(was - open + share * 0.95);
    expect(total()).toBeLessThan(was - open + share * 1.05);
  });

  it("gives the sloped trimmers the same moments and reactions in the 3D frame", () => {
    const { m, r, b } = roof();
    for (const x of [0, 30]) {
      m.draw("post", 0, [x, 12], undefined, { height: 12 });
      m.draw("pad", 0, [x, 12]);
    }
    let c!: ReturnType<typeof cutOpening>;
    m.do((p) => (c = cutOpening(p, { id: r, k: 0 }, [10, 4], [14, 8])).project);
    const fr = analyseFrame(m.p, designProject(m.p));
    const rows = fr.compare.filter((x) => [...c.trimmers, ...c.headers].includes(x.mark) || x.memberId === b);
    expect(rows).toHaveLength(2 * (1 + 2 + 2));
    for (const x of rows) expect(x.frame / x.design, `${x.mark} ${x.quantity}`).toBeCloseTo(1, 1);
    // no node is free to move
    expect(fr.sol.auto.filter((a) => a.dof < 3)).toEqual([]);
  });

  it("deflects a sloped beam by 1 / cos θ more than a level one", () => {
    const { m, r } = roof();
    let c!: ReturnType<typeof cutOpening>;
    m.do((p) => (c = cutOpening(p, { id: r, k: 0 }, [10, 4], [14, 8])).project);
    const trim = m.get<"beam">(c.trimmers[0]);
    const of = (pitch: number) => {
      const p = {
        ...m.p,
        members: m.p.members.map((x) => (x.id === trim.id ? { ...x, pitch, selfWeight: false } : x)),
      } as Project;
      return designProject(p).outcomes.get(trim.id)!.result!.checks;
    };
    const [slope, level] = [of(4), of(0)];
    slope.forEach((s, i) => {
      const k = s.name.toLowerCase().includes("deflection") ? Math.hypot(1, 4 / 12) : 1;
      expect(s.ratio).toBeCloseTo(level[i].ratio * k, 4);
    });
  });

  it("a shed roof bears at its low and high sides", () => {
    const m = new Model([9]);
    const lo = m.draw("wall", 0, [0, 0], [20, 0], {}, { plateHeight: 9 });
    const hi = m.draw("wall", 0, [0, 12], [20, 12], {}, { plateHeight: 13 });
    const r = m.draw("rafter", 1, [0, 0], [20, 12], { dir: "Y", roof: "shed" });
    const raf = m.p.members.find((x) => x.id === r) as M<"rafter">;
    expect([raf.run, raf.plan!.rise, raf.gable, raf.ridge]).toEqual([12, 4, false, "beam"]);
    // its wind is the single-slope figure, with the high edge strip on the high wall
    expect(raf.windRoof).toBe("gableEnd");
    const d = designProject(m.p).outcomes.get(r)!.result!;
    const up = d.loadLines.filter((l) => /uplift/.test(l.label)).map((l) => /zone (\S+?)[ :]/.exec(l.label)![1]);
    expect(up[up.length - 1]).toBe("3");
    expect(d.reactions[1].byType.W).toBeLessThan(0);
    const links = (id: string) =>
      m.p.members.find((x) => x.id === id)!.links.map((l) => [l.sourceId, l.support, l.factor]);
    expect(links(lo)).toEqual([[r, 0, 1]]);
    expect(links(hi)).toEqual([[r, 1, 1]]);
  });
});

describe("framing at an angle", () => {
  it("designs the same whatever way the house is turned", () => {
    const { m, j } = floor();
    m.do((p) => cutOpening(p, { id: j, k: 0 }, [8, 4], [12, 9]).project);
    m.draw("footing", 0, [0, 0], [24, 0]);
    m.draw("footing", 0, [0, 14], [24, 14]);
    const refs = m.p.members.flatMap((x) =>
      [0, ...(x.plan!.also ?? []).map((_, i) => i + 1)].map((k) => ({ id: x.id, k })),
    );
    const turned = follow(m.p, rotateGroup(m.p, refs, [5, 3], 30, 0, "typical").project).project;
    expect(turned.members.find((x) => x.id === j)!.plan!.angle).toBe(30);
    const rows = (p: Project) =>
      takedown(p, designProject(p)).map((r) => [r.mark, ...Object.values(r.byType).map((v) => Math.round(v / 5))]);
    expect(rows(turned)).toEqual(rows(m.p));
    const ratios = (p: Project) =>
      p.members.map((x) => [x.mark, designProject(p).outcomes.get(x.id)!.result!.governing.ratio.toFixed(2)]);
    expect(ratios(turned)).toEqual(ratios(m.p));
    const frame = (p: Project) => analyseFrame(p, designProject(p)).footings.map((f) => Math.round(f.asd / 20));
    expect(frame(turned)).toEqual(frame(m.p));
    // back by 30 degrees: square to X and Y again
    const back = rotateGroup(turned, refs, [5, 3], -30, 0, "typical").project;
    expect(back.members.find((x) => x.id === j)!.plan!.angle).toBeUndefined();
  });
});
