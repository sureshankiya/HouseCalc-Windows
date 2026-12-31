/**
 * HouseCalc fix list, errors 2 to 7 (shear wall hold-downs and anchorage):
 * hold-down capacity by species and post (ESR-2330 Table 1B, Simpson HDU table), end post bearing on the sill,
 * the hold-down lever arm, anchor force in a perforated wall, Ω0 on hold-down and sill anchors.
 */

import { describe, expect, it } from "vitest";
import { defaultHardware, holdownRow } from "@/engine/data/hardware";
import { defaultAssemblies } from "@/engine/loads/dead";
import type { DesignContext } from "@/engine/members";
import { designShearWall, type ShearWallDemand, type ShearWallInput } from "@/engine/members/shearWall";

const ctx: DesignContext = {
  cycleId: "2025",
  liveBasis: "IRC",
  assemblies: defaultAssemblies(),
  roofLive: { L0: 20, reduce: false },
  snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
  Kcr: 1,
  SDS: 1,
  hardware: defaultHardware(),
  concrete: { fc: 2500, fy: 60000 },
};

const wall = (x: Partial<ShearWallInput> = {}): ShearWallInput => ({
  id: "sw",
  mark: "SW1",
  description: "",
  lineId: "l",
  b: 8,
  h: 9,
  sides: [{ key: "SI-15/32-8d", spacing: 4 }],
  stud: { species: "DF-L", grade: "No.2", size: "2x6", spacing: 16 },
  endPost: { size: "2x6", plies: 2, holeDia: 1 },
  top: { D: 200, L: 0, Lr: 0, S: 0 },
  self: { psf: 12 },
  overturning: "full",
  holdownId: "HDU2-SDS2.5",
  sill: { type: "cast-in", d: 0.625, spacing: 32, embed: 7, edge: 1.75 },
  sillSize: "2x6",
  windService: { factor: 0.42, limitN: 600 },
  ...x,
});

const demand = (x: Partial<ShearWallDemand> = {}): ShearWallDemand => ({
  lineName: "A",
  share: 1,
  Eh: 1.3 * 2308,
  QE: 2308,
  W: 2500,
  rho: 1.3,
  SDS: 1,
  Cd: 4,
  Ie: 1,
  Omega0: 2.5,
  hsx: 9,
  driftFactor: 0.02,
  seismicSDC: "D",
  ...x,
});

const hd = (id: string) => defaultHardware().find((h) => h.id === id)!;
const failing = (r: ReturnType<typeof designShearWall>) => r.checks.filter((c) => !c.pass).map((c) => c.name);

describe("fix list 2 and 3: hold-down capacity by species and post", () => {
  it("SPF and Hem-Fir end posts take the SPF/HF value", () => {
    const df = designShearWall(ctx, wall(), demand());
    const spf = designShearWall(
      ctx,
      wall({ stud: { species: "SPF", grade: "No.2", size: "2x6", spacing: 16 } }),
      demand(),
    );
    expect(df.holdown!.cap).toBe(3075);
    expect(spf.holdown!.cap).toBe(2215);
    expect(spf.holdown!.group).toBe("SPF/HF");
    expect(spf.holdown!.ratio).toBeCloseTo(spf.holdown!.T / 2215, 9);
    // the example of the fix list: 2,076 lb on an SPF wall is 0.94, not 0.68
    expect(2076 / spf.holdown!.cap).toBeCloseTo(0.937, 3);
  });

  it("HDU14 by post: 4x6 10,770 lb, 4x8 14,390 lb, 6x6 14,445 lb, 4x4 not listed", () => {
    const h = hd("HDU14-SDS2.5");
    expect(holdownRow(h, 3.5, 5.5)!.df).toBe(10770);
    expect(holdownRow(h, 5.5, 3.5)!.df).toBe(10770);
    expect(holdownRow(h, 7.25, 3.5)!.df).toBe(14390);
    expect(holdownRow(h, 5.5, 5.5)!.df).toBe(14445);
    expect(holdownRow(h, 3.5, 3.5)).toBeUndefined();
    // (5) 2x4: 7-1/2 in. along the screws
    expect(holdownRow(h, 7.5, 3.5)!.df).toBe(14390);
    // HDU11 needs 5-1/2 in. along the screws (ESR-2330 Table 1B); the old catalogue value 9,335 lb was a typo
    expect(holdownRow(hd("HDU11-SDS2.5"), 5.5, 3.5)!.df).toBe(9535);
    expect(holdownRow(hd("HDU11-SDS2.5"), 4.5, 5.5)).toBeUndefined();
  });

  it("a post the hold-down is not listed for is NOT OK, with the reason", () => {
    const r = designShearWall(
      ctx,
      wall({ holdownId: "HDU14-SDS2.5", endPost: { size: "4x4", plies: 1, holeDia: 1 } }),
      demand(),
    );
    expect(r.holdown!.cap).toBe(0);
    expect(r.pass).toBe(false);
    expect(failing(r).some((n) => /post size not listed/.test(n))).toBe(true);
    const ok = designShearWall(
      ctx,
      wall({ holdownId: "HDU14-SDS2.5", endPost: { size: "4x6", plies: 1, holeDia: 1 } }),
      demand(),
    );
    expect(ok.holdown!.cap).toBe(10770);
    // the drift uses the stiffness of the row used
    expect(ok.drift.ka).toBeCloseTo(10770 / 0.122, 6);
  });
});

describe("fix list 4: end post bearing on the sill plate", () => {
  it("f_c⊥ = C / A against Hem-Fir 405 psi (default) and DF-L 625 psi", () => {
    const hf = designShearWall(ctx, wall(), demand());
    const dfl = designShearWall(ctx, wall({ sillSpecies: "DF-L" }), demand());
    expect(hf.sillBearing.species).toBe("HF");
    expect(hf.sillBearing.Fcperp).toBe(405);
    expect(dfl.sillBearing.Fcperp).toBe(625);
    expect(hf.sillBearing.A).toBeCloseTo(2 * 1.5 * 5.5, 9);
    expect(hf.sillBearing.fc).toBeCloseTo(hf.compression.C / hf.sillBearing.A, 9);
    // the fix list example, 625 psi under a 4x6: 1.54 on Hem-Fir, 1.00 on DF-L
    expect(625 / hf.sillBearing.Fcperp).toBeCloseTo(1.543, 3);
    expect(hf.checks.some((c) => /bearing on the 2x6 HF sill/.test(c.name))).toBe(true);
  });
});

describe("fix list 5: hold-down lever arm", () => {
  it("anchor centerline to the middle of the far post", () => {
    // 3 ft wall, (2) 2x6 post, HDU2 (CL 1-5/16 in.), one stud outside the post at each end
    const r = designShearWall(
      ctx,
      wall({ b: 3, endPost: { size: "2x6", plies: 2, holeDia: 1, outside: 1.5 } }),
      demand({ Eh: 1000, QE: 1000, W: 800 }),
    );
    expect(r.arm).toBeCloseTo((36 - 2 * 1.5 - 3 - 1.3125 - 1.5) / 12, 9);
    expect(r.arm).toBeCloseTo(2.266, 3);
    // T = (V h − w_D b (b / 2 − x_c)) / a, x_c = 1.5 + 1.5 in.
    const c = r.chord.find((x) => x.combo === "0.6D + 0.6W")!;
    const wD = 0.6 * (200 + 12 * 9);
    expect(c.T).toBeCloseTo((0.6 * 800 * 9 - wD * 3 * (1.5 - 3 / 12)) / r.arm, 6);
  });

  it("the Tedds method keeps its arm b", () => {
    const r = designShearWall(ctx, wall({ overturning: "endpost" }), demand());
    expect(r.arm).toBe(8);
  });
});

describe("fix list 6: anchor force in a perforated wall", () => {
  it("uses the adjusted length C_o Σb_i, as the hold-down does", () => {
    const r = designShearWall(
      ctx,
      wall({
        b: 16,
        h: 8.083,
        perforated: { segments: [3, 3], openings: [{ width: 10, height: 5 }] },
        holdownAnchor: {
          d: 0.625,
          steel: "ASTM F1554 Grade 36",
          hef: 10,
          edges: [7.5, 7.5, 30, 30],
          plate: 2,
          cracked: true,
          omega: false,
        },
      }),
      demand({ Eh: 2000, QE: 2000, rho: 1, W: 0, seismicSDC: "B" }),
    );
    const psw = r.psw!;
    expect(psw.sumLadj).toBeLessThan(psw.sumL);
    const wDs = (0.9 - 0.2 * 1) * (200 + r.selfPlf);
    const expected = (2000 * 8.083) / (psw.Co * psw.sumLadj) - (wDs * 16) / 12 / 2;
    expect(r.hdAnchor!.Tu).toBeCloseTo(expected, 6);
    // the fix list example: 2,000 lb gives about 5,500 lb, 26 % over the full-length value
    expect((2000 * 8.083) / (psw.Co * psw.sumLadj)).toBeCloseTo(5571, -1);
  });
});

describe("fix list 7: Ω0 on anchors", () => {
  const anchor = {
    d: 0.625,
    steel: "ASTM F1554 Grade 36",
    hef: 10,
    edges: [7.5, 7.5, 30, 30] as [number, number, number, number],
    plate: 2,
    cracked: true,
    omega: false,
  };

  it("hold-down anchor without Ω0 in SDC E and no reason is NOT OK", () => {
    const r = designShearWall(ctx, wall({ holdownAnchor: anchor }), demand({ seismicSDC: "E" }));
    expect(failing(r).some((n) => /Ω0 required in SDC E/.test(n))).toBe(true);
  });

  it("with option (a) to (c) and a reason it is printed, not failed", () => {
    const r = designShearWall(
      ctx,
      wall({
        holdownAnchor: {
          ...anchor,
          omegaAlt: { clause: "a", reason: "ductile rod steel governs, stretch length 8 d" },
        },
      }),
      demand({ seismicSDC: "E" }),
    );
    expect(failing(r).some((n) => /Ω0 required/.test(n))).toBe(false);
    expect(r.assumptions.some((a) => /17\.10\.5\.3\(a\): ductile rod/.test(a.value))).toBe(true);
  });

  it("SDC B is unchanged", () => {
    const r = designShearWall(ctx, wall({ holdownAnchor: anchor }), demand({ seismicSDC: "B" }));
    expect(r.checks.some((c) => /Ω0 required/.test(c.name))).toBe(false);
  });

  it("sill bolts skip Ω0 only within the wood sill plate limits", () => {
    const within = designShearWall(ctx, wall(), demand());
    expect(within.sill.limits!.every((x) => x.ok)).toBe(true);
    expect(within.sill.concrete!.omega).toBe(1);
    // 3/4 in. bolts: over 5/8 in., so Ω0 applies to the concrete shear
    const over = designShearWall(ctx, wall({ sill: { ...wall().sill, d: 0.75 } }), demand());
    expect(over.sill.limits!.find((x) => /diameter/.test(x.text))!.ok).toBe(false);
    expect(over.sill.concrete!.omega).toBeCloseTo((2.5 * 2308) / (1.3 * 2308), 9);
    // short embedment and a thin edge distance each break a limit
    const shallow = designShearWall(ctx, wall({ sill: { ...wall().sill, embed: 6, edge: 1.5 } }), demand());
    expect(shallow.sill.limits!.filter((x) => !x.ok)).toHaveLength(2);
    // SDC B: no Ω0 whatever the limits
    const b = designShearWall(ctx, wall({ sill: { ...wall().sill, d: 0.75 } }), demand({ seismicSDC: "B" }));
    expect(b.sill.concrete!.omega).toBe(1);
  });
});
