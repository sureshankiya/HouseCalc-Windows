/** Errors found by the calculation audit: each expected value is worked by hand here, not taken from the program. */
import { describe, expect, it } from "vitest";
import { analyseBeam, staticsAt, type BeamLoad } from "@/engine/analysis/beam";
import {
  elementForces,
  solveFrame,
  type FrameElement,
  type FrameLoad,
  type FrameNode,
} from "@/engine/analysis/frame3d";
import { asdCombinations } from "@/engine/core/combos";
import { steelShape } from "@/engine/data/steel";
import { loadVector } from "@/engine/core/loads";
import { diaphragmValues } from "@/engine/data/diaphragm";
import { sideValues } from "@/engine/data/sdpws";
import { designBasePlate } from "@/engine/design/basePlate";
import { designColumn, type ColumnInput } from "@/engine/design/column";
import { masonryShear } from "@/engine/design/masonry";
import { designWoodBeam, resolveWood } from "@/engine/design/wood";
import { defaultAssemblies } from "@/engine/loads/dead";
import { driftHeight, snowLoads } from "@/engine/loads/snow";
import { mwfrsBandForce } from "@/engine/loads/wind";
import type { DesignContext } from "@/engine/members";
import { designFooting } from "@/engine/members/footing";
import { designMasonryWall, type MasonryWallInput } from "@/engine/members/masonryWall";
import { designShearWall, type ShearWallDemand, type ShearWallInput } from "@/engine/members/shearWall";

const ctx: DesignContext = {
  cycleId: "2025",
  liveBasis: "IRC",
  assemblies: defaultAssemblies(),
  roofLive: { L0: 20, reduce: false },
  snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
  Kcr: 1,
  SDS: 1,
  concrete: { fc: 2500, fy: 60000 },
};

describe("beam and frame analysis", () => {
  it("a line load from +100 to −100 plf bends the beam although its sum is zero", () => {
    const loads: BeamLoad[] = [{ type: "D", kind: "linear", x1: 0, x2: 12, w1: 100, w2: -100 }];
    const r = analyseBeam({ spans: [12] }, 1e8, loads).byType.D;
    expect(r.R[0]).toBeCloseTo(200, 6);
    expect(r.R[1]).toBeCloseTo(-200, 6);
    // M(x) = 200 x − 50 x² + 100 x³ / 36
    for (const x of [2, 6, 9])
      expect(staticsAt(x, [0, 12], r.R, loads, "L").M).toBeCloseTo(200 * x - 50 * x * x + (100 * x ** 3) / 36, 5);
  });

  it("fixed right end: w l² / 8 at the wall", () => {
    const r = analyseBeam({ spans: [12], fixedRight: true }, 1e8, [{ type: "D", kind: "udl", x1: 0, x2: 12, w1: 100 }]);
    expect(r.byType.D.M.at(-1)).toBeCloseTo(-1800, 4);
  });

  it("two loads a hair apart act as their sum", () => {
    const at = (x2: number) =>
      analyseBeam({ spans: [12] }, 1e8, [
        { type: "D", kind: "point", x: 4, P: 1000 },
        { type: "D", kind: "point", x: x2, P: 1000 },
      ]).byType.D;
    expect(Math.max(...at(4.0004).M)).toBeCloseTo((2000 * 4 * 8) / 12, 0);
  });

  it("3D frame: deflection inside a member, 5 w l⁴ / 384 E I and P l³ / 48 E I", () => {
    const pin: FrameNode["fix"] = [true, true, true, true, false, false];
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 0, fix: pin },
      { x: 20, y: 0, z: 0, fix: pin },
    ];
    const el: FrameElement = { i: 0, j: 1, E: 1.6e6, G: 1e5, A: 20, Iy: 20, Iz: 300, J: 10 };
    const down: [number, number, number] = [0, 0, -1];
    const mid = (loads: FrameLoad[]) => {
      const s = solveFrame(nodes, [el], [{ id: "D", loads }]);
      return Math.max(...elementForces(el, 0, s, s.cases[0], loads, 24).dy.map(Math.abs));
    };
    const EI = 1.6e6 * 300;
    expect(mid([{ kind: "dist", el: 0, x1: 0, x2: 20, w1: 50, w2: 50, dir: down }])).toBeCloseTo(
      (5 * (50 / 12) * 240 ** 4) / (384 * EI),
      3,
    );
    expect(mid([{ kind: "point", el: 0, x: 10, P: 800, dir: down }])).toBeCloseTo((800 * 240 ** 3) / (48 * EI), 3);
  });
});

describe("wood", () => {
  it("shear of a short overhang is not dropped: V = 1,000 lb at the support, 1.5 V / b d", () => {
    const r = designWoodBeam({
      material: { kind: "sawn", species: "DF-L", grade: "No.2", size: "2x12", plies: 1 },
      geometry: { spans: [12], rightCantilever: 0.9 },
      loads: [
        { type: "D", kind: "udl", x1: 0, x2: 12, w1: 10 },
        { type: "D", kind: "point", x: 12.9, P: 1000 },
      ],
      includeSelfWeight: false,
      conditions: { wetService: false, incised: false, repetitive: false, flatUse: false },
      lu: { top: 0, bottom: 0 },
      bearingLengths: [1.5, 1.5],
      defl: { live: 360, total: 240 },
      Kcr: 1,
      nds: "NDS-2018",
    });
    expect(r.shear.demand).toBeGreaterThan(85);
    expect(r.shear.demand).toBeLessThanOrEqual((1.5 * 1000) / (1.5 * 11.25) + 0.1);
  });

  const mat = resolveWood({ kind: "sawn", species: "DF-L", grade: "No.1", size: "6x6", plies: 1 }, "NDS-2018");
  const post = (over: Partial<ColumnInput>) =>
    designColumn({
      mat,
      cond: { wetService: false, incised: false, repetitive: false },
      length: 96,
      le1: 96,
      le2: 96,
      P: loadVector({ D: 10000 }),
      combos: asdCombinations({ asce7: "ASCE 7-22" }).slice(0, 1),
      present: { D: true },
      ...over,
    }).governing;

  it("eccentric post: moment increased by 1 + 0.234 f_c / F_cE1 (NDS Eq. 15.4-1)", () => {
    const g = post({ e: 0.5 });
    const fc = 10000 / 30.25;
    const fb = (10000 * 0.5) / (5.5 ** 3 / 6);
    expect(g.fc).toBeCloseTo(fc, 3);
    const expected = (fc / g.FcPrime) ** 2 + (fb * (1 + (0.234 * fc) / g.FcE1)) / (g.FbPrime * (1 - fc / g.FcE1));
    expect(g.interaction).toBeCloseTo(expected, 4);
  });

  it("post with moment: f_c / F_cE2 + (f_b / F_bE)² (NDS Eq. 3.9-4)", () => {
    const g = post({ e: 0.5, lu: 96 });
    expect(g.stability).toBeGreaterThan(10000 / 30.25 / g.FcE2);
    expect(g.ratio).toBeGreaterThanOrEqual(g.stability);
  });
});

describe("pad footing longer than wide", () => {
  it("bends along the long side: q_u B c² / 2 with c = (L − c₁) / 2; punching with the mean depth", () => {
    const r = designFooting(ctx, {
      id: "f",
      mark: "PF-1",
      description: "",
      type: "pad",
      B: 3,
      L: 6,
      h: 12,
      depth: 18,
      c1: 6,
      c2: 6,
      fc: 3000,
      fy: 60000,
      cover: 3,
      rebar: { size: "#4", spacing: 8 },
      extra: [{ kind: "point", type: "D", label: "Column", P: 20000 }],
      qa: 2000,
      qaSource: "soils report",
      soilDensity: 110,
      stories: 1,
    });
    const qu = (1.4 * 20000) / 18;
    expect(r.concrete.along).toBe("L");
    expect(r.concrete.Mu / 12).toBeCloseTo((qu * 3 * 2.75 ** 2) / 2, 0);
    expect(r.concrete.d).toBeCloseTo(12 - 3 - 0.25, 3);
    expect(r.concrete.twoWay!.d).toBeCloseTo(12 - 3 - 0.5, 3);
  });
});

describe("wind and snow", () => {
  it("suction on a low roof does not take away from the wind on the walls (Fig. 28.3-1)", () => {
    const band = { width: 40, wallHeight: 10, roofHeight: 5 };
    const F = (roofHeight: number) => mwfrsBandForce(20, { ...band, roofHeight }, 10, true, 4).F;
    expect(F(5)).toBeCloseTo(F(0), 6);
  });

  it("minimum snow of low-slope roofs: 30 psf in ASCE 7-22 Risk Category II, 20 I_s in ASCE 7-16", () => {
    const i = { pg: 40, Ce: 1, Ct: 1, Is: 1, slippery: false, rise: 0.25, W: 15, gable: false };
    expect(snowLoads({ ...i, edition: "ASCE 7-22", RC: "II" }).pm).toBe(30);
    expect(snowLoads({ ...i, edition: "ASCE 7-22", RC: "IV" }).pm).toBe(40);
    expect(snowLoads({ ...i, edition: "ASCE 7-16" }).pm).toBe(20);
  });

  it("ASCE 7-16 drift height: √I_s and l_u of 20 ft at least", () => {
    const hd = 0.43 * Math.cbrt(20) * 50 ** 0.25 - 1.5;
    expect(driftHeight("ASCE 7-16", 40, 12).hd).toBeCloseTo(hd, 6);
    expect(driftHeight("ASCE 7-16", 40, 12, undefined, 1.2).hd).toBeCloseTo(Math.sqrt(1.2) * hd, 6);
  });
});

describe("shear walls and diaphragms (SDPWS-2021 as published by AWC)", () => {
  const dem: ShearWallDemand = {
    lineName: "L",
    share: 1,
    Eh: 1000,
    QE: 1000,
    W: 500,
    rho: 1,
    SDS: 1,
    Cd: 4,
    Ie: 1,
    Omega0: 3,
    hsx: 9,
    driftFactor: 0.02,
    seismicSDC: "D",
  };
  const wall = (over: Partial<ShearWallInput>): ShearWallInput => ({
    id: "w",
    mark: "SW1",
    description: "",
    lineId: "l",
    b: 3,
    h: 9,
    sides: [{ key: "SH-15/32-10d", spacing: 4 }],
    stud: { species: "DF-L", grade: "No.2", size: "2x4", spacing: 16 },
    endPost: { size: "4x4", plies: 1, holeDia: 0 },
    top: { D: 100, L: 0, Lr: 0, S: 0 },
    self: { psf: 12 },
    overturning: "endpost",
    sill: { type: "cast-in", d: 0.625, spacing: 48, embed: 7, edge: 1.75 },
    sillSize: "2x4",
    windService: { factor: 0.42, limitN: 180 },
    ...over,
  });
  const run = (over: Partial<ShearWallInput> = {}, d: Partial<ShearWallDemand> = {}) =>
    designShearWall(ctx, wall(over), { ...dem, ...d });

  it("table values: v_n / 1.4 and G_a", () => {
    expect(sideValues("SH-15/32-10d", 4)).toMatchObject({ vs: 920, vw: 1290, Ga: 30 });
    expect(sideValues("SI-15/32-8d", 2)).toMatchObject({ vs: 1460, vw: 2045, Ga: 37 });
    expect(sideValues("SH-7/16-8d", 3)).toMatchObject({ vs: 900, vw: 1260, Ga: 28 });
    expect(diaphragmValues("SH-15/32-10d", true, "4/6", 1)).toMatchObject({ vs: 770, vw: 1080 });
  });

  it("wall over 2:1: 1.25 − 0.125 h / b alone in its line, 2 b / h where it shares the line by capacity", () => {
    expect(run().Car).toBeCloseTo(1.25 - 0.125 * 3, 6);
    expect(run({}, { mates: "equal" }).Car).toBeCloseTo(0.875, 6);
    expect(run({}, { mates: "similar" }).Car).toBeCloseTo(2 / 3, 6);
  });

  it("Hem-Fir framing × 0.93 (footnote 3)", () => {
    const r = run({ stud: { species: "HF", grade: "No.2", size: "2x4", spacing: 16 } });
    expect(r.vsc).toBeCloseTo(920 * 0.93, 6);
    expect(r.vwc).toBeCloseTo(1290 * 0.93, 6);
  });

  it("materials barred from seismic forces fail in SDC D and E", () => {
    const fails = (key: string, seismicSDC: string) =>
      run({ b: 9, sides: [{ key, spacing: 4 }] }, { seismicSDC }).checks.some((c) => /not permitted/.test(c.name));
    expect(fails("PB-5/8-10d", "D")).toBe(true);
    expect(fails("PB-5/8-10d", "C")).toBe(false);
    expect(fails("GWB-5/8-4-blocked", "D")).toBe(false);
    expect(fails("GWB-5/8-4-blocked", "E")).toBe(true);
  });

  it("different materials: stiffness of the capacity used, not the sum of both faces", () => {
    const Gac = (a: string, b: string) => run({ b: 9, sides: [a, b].map((key) => ({ key, spacing: 4 })) }).Gac;
    expect(Gac("SH-7/16-8d", "GWB-5/8-4-blocked")).toBe(22); // 980 > 2 × 350
    expect(Gac("SH-3/8-6d", "GWB-5/8-4-blocked")).toBe(15); // 840 > 700
  });
});

const cmuWall: MasonryWallInput = {
  id: "x",
  mark: "CW-1",
  description: "",
  material: "cmu",
  L: 12,
  h: 9,
  support: "pinned-pinned",
  t: 8,
  cmu: {
    fm: 2000,
    fmSource: "entered",
    mortar: "S",
    FbFactor: 0.45,
    shearDeformation: true,
    block: { hb: 8, lb: 16, tf: 1.25, tw: 1.25, te: 1.25, nWeb: 1, nEnd: 2, gammaBlock: 115, gammaGrout: 140 },
  },
  fy: 60000,
  vertical: { size: "#5", spacing: 16, layout: "center" },
  horizontal: { size: "#5", count: 1, spacing: 24 },
  extra: [{ kind: "line", type: "D", label: "DL", w: 500 }],
  eccentricity: 0,
  wind: { W: 20, Wp: 0 },
  seismic: { include: true, Eadd: 0, SDC: "D", Ie: 1, SDS: 1 },
  inPlane: { W: 0, E: 20000 },
};

describe("audit: steel base plate and masonry shear wall", () => {
  it("weld round a pipe: A = π D, S = π D² / 4, shear on half the length", () => {
    const r = designBasePlate(
      {
        method: "ASD",
        col: steelShape("Pipe4STD"),
        N: 12,
        B: 12,
        tp: 1,
        Fy: 36,
        fc: 2.5,
        A2: 144,
        rod: { d: 0.75, Fu: 58, nTension: 2, nShear: 4, e1: 1.5, groutPad: false, washer: 0.25 },
        weld: { w: 0.25, FEXX: 70 },
      },
      { P: -5, M: 20, V: 3 },
    );
    // D = 4.5 in: 5 / 14.137 + 20 / 15.904 = 1.6112; 3 / 7.0686 = 0.4244
    expect(r.weld.fn).toBeCloseTo(1.6112, 3);
    expect(r.weld.fv).toBeCloseTo(0.4244, 3);
    expect(r.weld.fr).toBeCloseTo(1.6662, 3);
  });

  it("special reinforced masonry shear wall: half the masonry term, 1.5 × the seismic shear, not its moment", () => {
    // (4 − 1.75 × 0.5) √2000 = 139.754
    expect(masonryShear({ fm: 2000, An: 96, MVd: 0.5, P: 0 }).Fvm).toBeCloseTo(69.877, 2);
    expect(masonryShear({ fm: 2000, An: 96, MVd: 0.5, P: 0, special: true }).Fvm).toBeCloseTo(34.938, 2);
    const run = (SDC: string) =>
      designMasonryWall(ctx, { ...cmuWall, seismic: { ...cmuWall.seismic, SDC } }).inPlaneRes!;
    const [c, d] = [run("C"), run("D")];
    expect(d.V / c.V).toBeCloseTo(1.5, 6);
    expect(d.M).toBeCloseTo(c.M, 6);
  });
});
