import { beforeAll, describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { combineCases, frameCombos } from "@/lib/frameLateral";
import { designBars } from "@/lib/autosize";
import { analyseFrame, statics, type FrameResult } from "@/lib/frameModel";
import { toEtabs } from "@/lib/etabs";
import { readStaad, toSap2000, toStaad } from "@/lib/interop";
import { checkModel } from "@/lib/modelCheck";
import { levelRows } from "@/lib/modelEdit";
import { rccBuildingProject } from "@/lib/rccBuilding";

let p: Project;
let r: FrameResult;
beforeAll(() => {
  p = rccBuildingProject();
  r = analyseFrame(p, designProject(p));
});
const change = (mark: string, patch: Partial<MemberSpec>): Project => ({
  ...p,
  members: p.members.map((m) => (m.mark === mark ? ({ ...m, ...patch } as MemberSpec) : m)),
});
const near = (v: number, ref: number, tol = 0.002) => expect(Math.abs(v / ref - 1)).toBeLessThan(tol);

describe("one-story concrete building", () => {
  it("every member passes, nothing is open in the model", () => {
    const design = designProject(p);
    for (const o of design.outcomes.values()) expect([o.spec.mark, o.result?.pass]).toEqual([o.spec.mark, true]);
    expect(checkModel(p, design)).toEqual([]);
    for (const s of statics(r)) expect(s.ok).toBe(true);
    // the background worker sends the result over
    expect(structuredClone(r).concrete).toEqual(r.concrete);
  });

  // the same building written from scratch in OpenSees (Timoshenko elements), each of the 64 sets of loaded spans
  it("frame moments with live load on any spans agree with an independent solution", () => {
    const beam = (mark: string) => r.concrete!.beams.find((b) => b.mark === mark)!;
    for (const [mark, sag, hog, V] of [
      ["CB-1", 66698, 102846, 27019],
      ["CB-2", 25689, 39806, 10456],
      ["CB-4", 2117, 2807, 1340],
      ["CB-5", 2142, 2506, 1293],
    ] as const) {
      const b = beam(mark);
      near(b.sag.demand, sag);
      near(b.hog.demand, hog);
      near(b.shear.demand, V);
    }
    near(beam("CB-1").hog.capacity, 130331);
    near(beam("CB-1").sag.capacity, 67728);
    near(beam("CB-1").shear.capacity, 42173);
    for (const [mark, P, Mx, My, phiM, ratio] of [
      ["CC-1", 14169, 1879, 21658, 70914, 0.3319],
      ["CC-2", 25713, 2229, 5388, 75590, 0.1008],
      ["CC-3", 32525, 26, 56185, 96532, 0.582],
      ["CC-4", 60996, 56, 15382, 89432, 0.1726],
    ] as const) {
      const c = r.concrete!.columns.find((q) => q.mark === mark)!;
      near(c.P, P);
      expect(Math.abs(c.Mx - Mx)).toBeLessThan(3);
      near(c.My, My);
      near(c.phiMy, phiM);
      near(c.ratio, ratio, 0.005);
      near(c.axial.capacity, mark === "CC-3" ? 450129 : 424228);
    }
  });

  // the exported file run in STAAD.Pro 22.09.00.115: printed forces (lb, lb-ft) and design strengths (kip)
  it("agrees with a STAAD.Pro run of the same file", () => {
    const of = (label: string, k: number, end: 0 | 1, q: number) => {
      const c = r.strength!.find((x) => x.label === label)!;
      return Math.abs(
        r.sol.cases.reduce((s, x, i) => s + (c.factors[r.model.cases[i].id as "D"] ?? 0) * x.end[k][end][q], 0),
      );
    };
    expect(of("1.2D + 1.6L", 0, 1, 1)).toBeCloseTo(33145.8, 1);
    expect(of("1.2D + 1.6L", 0, 1, 5)).toBeCloseTo(121680.42, 1);
    expect(of("1.2D + 1.6L", 2, 1, 5)).toBeCloseTo(47085.61, 1);
    expect(of("1.4D", 6, 1, 5)).toBeCloseTo(3822.82, 1);
    expect(of("1.2D + 1.6L", 20, 0, 0)).toBeCloseTo(71676.75, 1);
    const column = r.concrete!.columns.find((c) => c.mark === "CC-3")!;
    expect(column.axial.capacity / 1000).toBeCloseTo(450.129, 2);
    near(column.phiMy, 1154558 / 12, 0.005);
    near(column.ratio, 0.584, 0.005);
  });

  it("designs the bars that STAAD.Pro selects in the beams, and no more than it in the columns", async () => {
    const more = {
      ...p,
      members: p.members.map((m) =>
        m.kind === "concreteBeam"
          ? {
              ...m,
              bottom: { ...m.bottom, count: 5 },
              top: { ...m.top, count: 5 },
              stirrup: { size: "#3", end: 4, rest: 5 },
            }
          : m.kind === "concreteColumn"
            ? { ...m, bars: { ...m.bars, nb: 4, nh: 4 }, ties: { size: "#3", spacing: 6 } }
            : m,
      ),
    };
    const { members, choices } = await designBars(more);
    // the sample has the designed bars
    for (const m of members) expect(m).toEqual(p.members.find((x) => x.id === m.id));
    expect(choices.every((c) => c.ratio! <= 1)).toBe(true);
    const bars = Object.fromEntries(
      members.map((m) =>
        m.kind === "concreteBeam"
          ? [m.mark, [m.bottom.count, m.top.count]]
          : m.kind === "concreteColumn"
            ? [m.mark, 2 * m.bars.nb + 2 * (m.bars.nh - 2)]
            : [],
      ),
    );
    // the run: (2) #6 bottom and (4) #6 top at grid 2 in CB-1, (2) and (2) in the others, (8) #6 in the columns
    expect(bars).toMatchObject({ "CB-1": [2, 4], "CB-2": [2, 2], "CB-3": [2, 2], "CB-4": [2, 2], "CB-6": [2, 2] });
    expect(bars).toMatchObject({ "CC-1": 6, "CC-2": 6, "CC-3": 8, "CC-4": 6 });
  });

  it("the member sheets have the restraint of the columns: moments of STAAD.Pro at the joints within 1 %", () => {
    const design = designProject(p);
    const of = (mark: string, name: RegExp) =>
      [...design.outcomes.values()].find((o) => o.spec.mark === mark)!.result!.checks.find((c) => name.test(c.name))!;
    near(of("CB-1", /Flexure, negative/).demand, 121680, 0.01);
    near(of("CB-1", /Flexure, positive/).demand, 66698, 0.01);
    near(of("CB-2", /Flexure, negative/).demand, 47086, 0.01);
    near(of("CC-3", /Shear/).demand, 5270, 0.01);
    // on its own supports again without the option
    const free = designProject({ ...p, rigidConcrete: undefined });
    const cb1 = [...free.outcomes.values()].find((o) => o.spec.mark === "CB-1")!.result!;
    near(cb1.checks.find((c) => /Flexure, negative/.test(c.name))!.demand, 148500, 0.001);
  });

  it("a column with too little steel for the joint moments is named by the model check", () => {
    const q = change("CC-3", { bars: { size: "#5", nb: 2, nh: 2 } });
    const own = designProject(q).outcomes.get(q.members.find((m) => m.mark === "CC-3")!.id)!.result!;
    // its own sheet fails as well, with the couple of the beam at its top
    expect(own.checks.find((c) => /Axial load and bending/.test(c.name))!.pass).toBe(false);
    expect(checkModel(q, designProject(q)).map((f) => f.kind)).toContain("Concrete frame");
  });

  it("without the option the beams stay pinned on the columns", () => {
    const q = { ...p, rigidConcrete: undefined };
    const s = analyseFrame(q, designProject(q));
    expect(s.concrete).toBeUndefined();
    expect(s.model.els.every((e) => !e.Ay)).toBe(true);
    expect(s.model.els.filter((_, k) => s.model.info[k].role === "post").every((e) => e.relI && e.relJ)).toBe(true);
  });

  it("STAAD.Pro file: strength combinations and concrete design, solved the same when read back", () => {
    const std = toStaad(r, "Concrete building");
    expect(std).not.toContain("SET SHEAR"); // both have shear deformation
    expect(std).toMatch(/LOAD COMBINATION 202 1\.2D \+ 1\.6L\n1 1\.2 2 1\.6\n/);
    expect(std).toMatch(/LOAD LIST 201 202\nSTART CONCRETE DESIGN\nCODE ACI 2014\n/);
    expect(std).toMatch(/DESIGN BEAM 1 TO 12\nDESIGN COLUMN 13 TO 21\nEND CONCRETE DESIGN\nFINISH/);
    const back = readStaad(std);
    expect(back.model.els.length).toBe(21);
    r.sol.cases.forEach((c, i) =>
      c.end.forEach((e, k) =>
        e.forEach((q, j) =>
          q.forEach((v, d) => expect(Math.abs(v - back.sol.cases[i].end[k][j][d])).toBeLessThan(0.5)),
        ),
      ),
    );
  });

  it("SAP2000 and ETABS files carry the shear areas", () => {
    // 5/6 of 12 × 20 in, G = E / 2.4 here and E / 2.6 there
    const As = ((5 / 6) * 240 * r.model.els[0].G * 2.6) / r.model.els[0].E;
    const [, AS2] = toSap2000(r, "x").match(/Area=240 .* AS2=([\d.]+)/)!;
    expect(Number(AS2)).toBeCloseTo(As, 1);
    const [, e2k] = toEtabs(r, "x", levelRows(p)).match(/AREA 240 AS2 ([\d.]+)/)!;
    expect(Number(e2k)).toBeCloseTo(As, 1);
  });

  it("a load that the frame does not have leaves the combination, the combination stays", () => {
    const { ctx } = designProject(p);
    const labels = (cases: string[]) => frameCombos(ctx, cases, false, "LRFD").map((c) => c.label);
    expect(labels(["D", "L"])).toEqual(["1.4D", "1.2D + 1.6L"]);
    const c = frameCombos(ctx, ["D", "L"], false, "LRFD")[1];
    expect(combineCases({ D: 10, L: 5 } as never, c)).toBeCloseTo(20, 9);
  });
});
