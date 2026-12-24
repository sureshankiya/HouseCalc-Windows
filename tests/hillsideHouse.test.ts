import { beforeAll, describe, expect, it } from "vitest";
import { packageChecks } from "@/components/report/package";
import { analyseProjectBuilding } from "@/engine/project/building";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { sizeFailing } from "@/lib/autosize";
import { connectionSchedule } from "@/lib/connections";
import { analyseFrame } from "@/lib/frameModel";
import { hillsideHouseProject } from "@/lib/hillsideHouse";
import { findLoadPath } from "@/lib/loadPath";
import { checkModel } from "@/lib/modelCheck";

let p: Project;
let d: ProjectDesign;
let f: ReturnType<typeof analyseFrame>;
beforeAll(() => {
  p = hillsideHouseProject();
  d = designProject(p);
  f = analyseFrame(p, d);
}, 60_000);
const of = <K extends MemberSpec["kind"]>(kind: K) =>
  p.members.filter((m): m is Extract<MemberSpec, { kind: K }> => m.kind === kind);
const byMark = (mark: string) => p.members.find((m) => m.mark === mark)!;

/** every kind but: a manufactured truss by its reactions, a proprietary panel, anchors in existing concrete, and
 * connections entered without a member (all covered by the woodTruss, shearWall and connections here) */
const KINDS: MemberSpec["kind"][] = [
  ...(["rafter", "ceilingJoist", "woodTruss", "joist", "ijoist", "beam", "wall", "post", "shearWall"] as const),
  ...(["steelBeam", "steelColumn", "steelTruss", "purlin", "angleBrace", "cfsWall", "cfsOpening"] as const),
  ...(["concreteBeam", "concreteColumn", "concreteSlab", "slabOnGrade", "masonryWall", "retainingWall"] as const),
  ...(["lintel", "footing", "crawlSpace", "ledger", "guardPost", "diaphragm", "transfer", "uplift"] as const),
  ...(["sillAnchor", "connector", "basePlate", "beamBearing", "steelConnection", "handCalc"] as const),
];

describe("hillside house: every member and connection type in one model", () => {
  it("has every kind of member", () => {
    const has = new Set(p.members.map((m) => m.kind));
    expect(KINDS.filter((k) => !has.has(k))).toEqual([]);
  });

  it("every member is designed and passes; nothing is left open in the model or the load path", () => {
    expect([...d.outcomes.values()].filter((o) => !o.result?.pass).map((o) => o.error ?? o.spec.mark)).toEqual([]);
    expect(checkModel(p, d).map((q) => q.text)).toEqual([]);
    expect(findLoadPath(p, d).issues).toEqual([]);
    expect(
      packageChecks(p, d)
        .filter((c) => !c.ok && !c.verifyItems)
        .map((c) => c.text),
    ).toEqual([]);
  });

  it("lateral: the second story is smaller than the first; no wall line has less than in the 3D building model", () => {
    expect(p.lateral!.stories.map((s) => s.plan)).toEqual([undefined, { x: 0, y: 0, Lx: 48, Ly: 28 }]);
    expect(d.lateral!.warnings).toEqual([]);
    const b = analyseProjectBuilding(p, d);
    expect(
      b.compare
        .filter((l) => l.modelE > 1.01 * l.designE || l.modelW > 1.01 * l.designW)
        .map((l) => [l.name, l.designE, l.modelE]),
    ).toEqual([]);
  });

  it("every connection of the model is designed, or made as the code or a detail says", () => {
    const open = connectionSchedule(p, d).filter((j) => j.status === "select" || j.status === "suggested");
    expect(open.map((j) => `${j.sourceMark} ${j.supportName} on ${j.receiverMark}`)).toEqual([]);
  });

  it("the 3D frame is in equilibrium on the soil springs, and every strip footing passes", () => {
    f.model.cases.forEach((c, i) => {
      const applied = c.loads.reduce(
        (s, l) => s + (l.kind === "node" ? -l.F[2] : l.kind === "point" ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1)),
        0,
      );
      expect(f.sol.cases[i].R.reduce((s, r) => s + r[2], 0)).toBeCloseTo(applied, 1);
    });
    expect(f.soil!.strips.filter((s) => !s.pass).map((s) => s.mark)).toEqual([]);
  });

  it("a header takes the hip roof over its opening, also where the wall ends just above it", () => {
    const h = of("beam").find((m) => m.description === "South wall, 5 ft window header, upper story")!;
    const from = h.links.map((l) => p.members.find((m) => m.id === l.sourceId)!.mark);
    expect(from).toEqual(expect.arrayContaining(["R-1", "CJ-1"]));
  });

  it("a steel beam is checked for what is under it", () => {
    const [great, eave] = [byMark("SB-1"), byMark("SB-3")] as Extract<MemberSpec, { kind: "steelBeam" }>[];
    expect(great.bearing.map((b) => b.support)).toEqual(["steel", "steel"]);
    expect(eave.bearing.map((b) => b.support)).toEqual(["steel", "steel", "steel"]);
  });

  it("the optimizer finds lighter sizes that pass, and keeps the depth of floors and the material of beams", async () => {
    const rows = await sizeFailing(p, () => {}, true);
    const next = new Map(rows.map((r) => [r.id, r.option!.member]));
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      const [m, x] = [p.members.find((q) => q.id === r.id)!, next.get(r.id)!];
      if (m.kind === "beam" && x.kind === "beam") expect(x.material.kind).toBe(m.material.kind);
      if (m.kind === "joist" && x.kind === "joist") expect(x.size).toBe(m.size);
    }
    const q = { ...p, members: p.members.map((m) => next.get(m.id) ?? m) };
    const after = designProject(q);
    expect(q.members.filter((m) => !after.outcomes.get(m.id)?.result?.pass).map((m) => m.mark)).toEqual([]);
  }, 60_000);
});

describe("a masonry or concrete wall on a strip footing on soil springs", () => {
  it("bends with it: the two share the moment by stiffness, so the footing keeps a small part", () => {
    const s = f.soil!.strips.find((x) => x.mark === "F-4")!;
    const wall = s.walls.find((w) => w.mark === "CW-4")!;
    expect(wall.bending.demand).toBeGreaterThan(10 * Math.max(s.bottom.demand, s.top.demand));
    // the horizontal bars over the height of the wall, A_s f_y (H − a) / 2: concrete, and CMU at the garage
    const strips = f.soil!.strips.flatMap((x) => x.walls);
    const cmu = strips.find((w) => (byMark(w.mark) as Extract<MemberSpec, { kind: "masonryWall" }>).cmu)!;
    for (const w of [wall, cmu]) {
      const m = byMark(w.mark) as Extract<MemberSpec, { kind: "masonryWall" }>;
      const H = m.h * 12;
      const As = ({ "#4": 0.2, "#5": 0.31 }[m.horizontal.size] ?? NaN) * m.horizontal.count;
      const T = (As * H * m.fy) / m.horizontal.spacing;
      const a = T / ((m.cmu ? 0.8 * m.cmu.fm : 0.85 * m.concrete!.fc) * m.t);
      expect(w.bending.capacity).toBeCloseTo((0.9 * T * (H - a)) / 24, 3);
    }
  });

  it("a point load that came down the wall spreads into the footing over the length of wall it reached", () => {
    const r = d.outcomes.get(byMark("F-4").id)!.result as { loadLines: { label: string }[] };
    const base = d.outcomes.get(byMark("CW-4").id)!.result!.reactions.find((x) => (x.over ?? 0) > 4)!;
    const h = (byMark("F-4") as Extract<MemberSpec, { kind: "footing" }>).h;
    expect(r.loadLines.some((l) => l.label.includes(`spread over ${(base.over! + (2 * h) / 12).toFixed(2)} ft`))).toBe(
      true,
    );
  });
});
