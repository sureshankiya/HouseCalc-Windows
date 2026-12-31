import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { buildPackage, packageChecks } from "@/components/report/package";
import { ReportPackage } from "@/components/report/ReportPackage";
import type { HoldownFootingResult } from "@/engine/members/holdownFooting";
import type { ShearWallResult } from "@/engine/members/shearWall";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame } from "@/lib/frameModel";
import { buildModel3D } from "@/lib/model3d";
import { checkModel } from "@/lib/modelCheck";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

let p: Project;
let d: ProjectDesign;
beforeAll(() => {
  p = twoStoryHouseProject();
  d = designProject(p);
});
const of = <K extends MemberSpec["kind"]>(kind: K) =>
  p.members.filter((m): m is Extract<MemberSpec, { kind: K }> => m.kind === kind);
const result = <R>(m: { id: string }) => d.outcomes.get(m.id)!.result as R;
const wall = (mark: string) => result<ShearWallResult>(p.members.find((m) => m.mark === mark)!);

describe("two-story house on bearing walls, shear walls and strip footings", () => {
  it("every member is designed and passes; nothing is left open in the model or the load path", () => {
    expect([...d.outcomes.values()].filter((o) => !o.result?.pass).map((o) => o.error ?? o.spec.mark)).toEqual([]);
    expect(checkModel(p, d).map((f) => f.text)).toEqual([]);
    expect(
      packageChecks(p, d)
        .filter((c) => !c.ok && !c.verifyItems)
        .map((c) => c.text),
    ).toEqual([]);
  });

  it("shear walls stand on every wall line in both stories, stacked, over a checked strip footing", () => {
    const sw = of("shearWall");
    for (const l of p.lateral!.lines) expect(sw.some((w) => w.lineId === l.id)).toBe(true);
    const ground = sw.filter((w) => w.upliftFrom);
    expect(ground).toHaveLength(sw.length / 2);
    for (const w of ground) {
      const on = of("holdownFooting").filter((f) => [f.sourceId, ...(f.alsoIds ?? [])].includes(w.id));
      expect(on).toHaveLength(1);
      // the wall is on the drawn length of the footing
      const [a, b] = [w.plan!, on[0].plan!];
      expect(a.x1 >= b.x1 && a.y1 >= b.y1 && a.x2! <= b.x2! && a.y2! <= b.y2!).toBe(true);
    }
  });

  it("the 3D frame stands on the footings and is in equilibrium", () => {
    const f = analyseFrame(p, d);
    expect(f.model.supports.filter((s) => s.why !== "footing")).toEqual([]);
    expect(f.sol.auto.filter((a) => a.dof < 3)).toEqual([]);
    f.model.cases.forEach((c, i) => {
      const applied = c.loads.reduce(
        (s, l) => s + (l.kind === "node" ? -l.F[2] : l.kind === "point" ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1)),
        0,
      );
      expect(f.sol.cases[i].R.reduce((s, r) => s + r[2], 0)).toBeCloseTo(applied, 2);
    });
  });

  it("every header takes the roof, floor and wall over its opening", () => {
    // nothing stands on the second-story headers of the gable ends and the wing front, parallel to the framing
    const bare = of("beam").filter((m) => /header, /.test(m.description) && !m.links.length);
    expect(bare.map((m) => m.description.replace(/ wall, .*header/, "")).sort()).toEqual([
      "East, second story",
      "East, second story",
      "Garage front, second story",
      "West, second story",
      "West, second story",
    ]);
    // one header over each opening
    expect(of("beam").filter((m) => / wall, .* header, /.test(m.description))).toHaveLength(
      of("wall").reduce((n, w) => n + w.openings.length, 0),
    );
  });

  it("window heads follow the header of their own story", () => {
    const m = buildModel3D(p, d)!;
    for (const w of m.members.filter((x) => x.kind === "wall")) {
      const [z0, z1] = [w.analytical.surfaces[0][0][2], w.analytical.surfaces[0][2][2]];
      for (const o of w.analytical.openings ?? []) expect(o[0][2] >= z0 && o[2][2] < z1).toBe(true);
    }
  });

  it("the 3D model is in the full and the summary report, and can be left out", () => {
    for (const format of ["full", "summary"] as const) {
      const entries = buildPackage(p, d, format).filter((e) => e.kind === "model");
      expect(entries).toHaveLength(1);
      const html = renderToStaticMarkup(createElement(ReportPackage, { project: p, design: d, entries }));
      for (const mark of ["1SW-1", "2SW-10", "1W-1", "2W-9", "F-1 / HF-1"]) expect(html).toContain(mark);
      expect(html.match(/<svg/g)).toHaveLength(4);
      expect(buildPackage({ ...p, modelReport: false }, d, format).some((e) => e.kind === "model")).toBe(false);
    }
  });
});

describe("stacked shear walls: the overturning of the story above comes down through the wall below", () => {
  it("chord tension and compression, by hand", () => {
    const [up, low] = [wall("2SW-1"), wall("1SW-1")];
    // Q_E of the wall above over its height and the floor depth, as a couple of its chords
    const F = (up.demand.Eh * (up.input.h + 10 - low.input.h)) / up.arm;
    expect(low.demand.stacked!.E).toBeCloseTo(F, 6);
    const c = low.chord.find((r) => r.combo === "(0.6 − 0.14 SDS)D + 0.7E")!;
    const wD = (0.6 - 0.14 * low.demand.SDS) * (low.input.top.D + low.selfPlf);
    const ot = (0.7 * low.demand.Eh * low.input.h) / low.arm + 0.7 * F;
    // dead load about the middle of the far post (x_c from the wall end)
    const xc = (low.armParts.out + low.armParts.half) / 12;
    expect(c.T).toBeCloseTo(ot - (wD * low.input.b * (low.input.b / 2 - xc)) / low.arm, 4);
    expect(c.C).toBeCloseTo(ot + (c.wG * low.input.stud.spacing) / 12 / 2, 4);
  });

  it("the footing takes both stories of both walls on it", () => {
    const f = of("holdownFooting")[0];
    const r = result<HoldownFootingResult>(f);
    const walls = [f.sourceId, ...f.alsoIds!].map((id) => d.outcomes.get(id)!.result as ShearWallResult);
    const row = r.rows.find((x) => x.combo.label === "(0.6 − 0.14 SDS)D + 0.7E")!;
    const M = walls.reduce(
      (s, w) => s + w.demand.Eh * (w.input.h + f.h / 12) + w.demand.stacked!.E * Math.min(w.arm, w.demand.stacked!.arm),
      0,
    );
    expect(walls).toHaveLength(2);
    expect(row.M).toBeCloseTo(0.7 * M, 3);
    expect(row.V).toBeCloseTo(0.7 * walls.reduce((s, w) => s + w.demand.Eh, 0), 4);
    expect(r.weights.wall).toBeCloseTo(
      walls.reduce((s, w) => s + w.selfPlf * w.input.b, 0),
      6,
    );
  });
});
