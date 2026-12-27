import { beforeAll, describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { combineCases, frameCombos } from "@/lib/frameLateral";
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
    near(beam("CB-1").hog.capacity, 159710);
    near(beam("CB-1").shear.capacity, 45310);
    for (const [mark, P, Mx, My, phiM, ratio] of [
      ["CC-1", 14169, 1879, 21658, 89695, 0.262],
      ["CC-2", 25713, 2229, 5388, 94027, 0.081],
      ["CC-3", 32525, 26, 56185, 96532, 0.582],
      ["CC-4", 60996, 56, 15382, 106513, 0.145],
    ] as const) {
      const c = r.concrete!.columns.find((q) => q.mark === mark)!;
      near(c.P, P);
      expect(Math.abs(c.Mx - Mx)).toBeLessThan(3);
      near(c.My, My);
      near(c.phiMy, phiM);
      near(c.ratio, ratio, 0.005);
      near(c.axial.capacity, 450100);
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

  it("a column with too little steel for the joint moments is named by the model check", () => {
    const q = change("CC-3", { bars: { size: "#5", nb: 2, nh: 2 } });
    const own = designProject(q).outcomes.get(q.members.find((m) => m.mark === "CC-3")!.id)!.result!;
    // without the joint moments its strength is enough
    for (const c of own.checks.filter((x) => /Axial/.test(x.name))) expect(c.pass).toBe(true);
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
