/**
 * HouseCalc fix list, errors 2 to 7 (shear wall hold-downs and anchorage):
 * hold-down capacity by species and post (ESR-2330 Table 1B, Simpson HDU table), end post bearing on the sill,
 * the hold-down lever arm, anchor force in a perforated wall, Ω0 on hold-down and sill anchors.
 * Errors 1, 8, 9, 10: hold-down footing uplift length, push of walls at an angle, a truss on one stud and the top
 * plates, open load path items in the final issue.
 */

import { describe, expect, it } from "vitest";
import { defaultHardware, holdownRow } from "@/engine/data/hardware";
import { defaultAssemblies } from "@/engine/loads/dead";
import type { DesignContext } from "@/engine/members";
import {
  designShearWall,
  type ShearWallDemand,
  type ShearWallInput,
  type ShearWallResult,
} from "@/engine/members/shearWall";
import { designBeam } from "@/engine/members/beam";
import { designHoldownFooting } from "@/engine/members/holdownFooting";
import { designWall } from "@/engine/members/wall";
import { designProject } from "@/engine/project/design";
import { exampleProject } from "@/engine/project/example";
import type { Project } from "@/engine/project/schema";
import { packageChecks } from "@/components/report/package";
import { linkHeaders } from "@/lib/linkHeaders";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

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

describe("fix list 1: hold-down footing uplift, L_e = T_u / (k_D w_D)", () => {
  it("w_D is the footing, stem and soil only; k_D = 0.9 − 0.2 S_DS for seismic", () => {
    const sw = designShearWall(ctx, wall(), demand({ SDS: 1.79, W: 100 }));
    const f = designHoldownFooting(ctx, {
      id: "hf",
      mark: "HF-1",
      description: "",
      Lf: 24,
      B: 2,
      h: 12,
      depth: 12,
      extra: [],
      fc: 2500,
      fy: 60000,
      cover: 3,
      qa: 1500,
      qaSource: "IBC Table 1806.2",
      soilDensity: 110,
      lateralBearing: 100,
      soilSource: "IBC Table 1806.2",
      wall: sw,
    });
    const u = f.uplift;
    expect(u.seismic).toBe(true);
    expect(u.wD).toBeCloseTo(150 * 1 * 2, 6); // 2 ft × 12 in. of concrete: 300 plf, no wall weight
    expect(u.kD).toBeCloseTo(0.542, 6);
    expect(u.Le).toBeCloseTo(u.Tu / (0.542 * 300), 6);
    expect(u.Mu).toBeCloseTo((u.Tu * u.Le) / 2, 6);
    // the doc's numbers: 2,966 / (0.542 × 300) = 18.2 ft, M = 2,966 × 18.24 / 2 = 27,050 lb-ft
    expect(2966 / (0.542 * 300)).toBeCloseTo(18.24, 2);
  });
});

describe("fix list 8: a wall at an angle pushes F tan θ onto the lines of the other direction", () => {
  it("45° on line B at y = 21 ft: 1,600 lb to line 1, 4,800 lb to line 2 (lever rule), 100% + 30%", () => {
    const own = twoStoryHouseProject();
    const p: Project = {
      ...own,
      lateral: { ...own.lateral!, distribution: "flexible" },
      members: own.members.map((m) =>
        m.mark === "1SW-8" && m.kind === "shearWall" ? { ...m, skew: { angle: 45, at: { x: 24, y: 21 } } } : m,
      ),
    };
    const d = designProject(p);
    const r = (mark: string) => d.outcomes.get(p.members.find((m) => m.mark === mark)!.id)!.result as ShearWallResult;
    const lineB = d.lateral!.lines.find((l) => l.line.name === "Line B, first story")!;
    // the force line B gives the wall at 45°, F = V cos θ; push F tan 45° = F
    const F = lineB.flex.Eh * r("1SW-8").demand.share;
    const push = (marks: string[]) => marks.reduce((a, m) => a + r(m).demand.push!.Eh, 0);
    expect(push(["1SW-1", "1SW-2", "1SW-3", "1SW-4"])).toBeCloseTo(F, 3);
    expect(push(["1SW-1", "1SW-2"]) / F).toBeCloseTo(7 / 28, 6);
    expect(push(["1SW-3", "1SW-4"]) / F).toBeCloseTo(21 / 28, 6);
    const w = r("1SW-1");
    const own1 = d.lateral!.lines.find((l) => l.line.name === "Line 1, first story")!.flex.Eh * w.demand.share;
    expect(w.demand.Eh).toBeCloseTo(Math.max(own1 + 0.3 * w.demand.push!.Eh, 0.3 * own1 + w.demand.push!.Eh), 3);
    expect(r("1SW-5").demand.push).toBeUndefined();
  });
});

describe("fix list 9: trusses at 24 in. on studs at 16 in.", () => {
  const stud = (trussAt: number, studAt = 16) =>
    designWall(ctx, {
      id: "w",
      mark: "BW1",
      description: "",
      species: "DF-L",
      grade: "Stud",
      size: "2x6",
      spacing: studAt,
      plateHeight: 9,
      topPlates: 2,
      bottomPlates: 1,
      length: 12,
      sheathing: "both",
      self: { psf: 22 },
      area: [],
      walls: [],
      extra: [
        { kind: "line", type: "D", label: "Trusses", w: 300, spacing: trussAt },
        { kind: "line", type: "Lr", label: "Trusses", w: 240, spacing: trussAt },
      ],
      wind: { mode: "none" },
      deflN: 240,
      packs: [],
      openings: [],
    });
  it("one stud takes a whole truss reaction; the top plates span between studs, M = 0.20 P s", () => {
    const r = stud(24);
    expect(r.typical.P.D).toBeCloseTo((300 * 24) / 12 + (22 * 9 * 16) / 12, 6);
    expect(r.typical.P.Lr).toBeCloseTo((240 * 24) / 12, 6);
    const pl = r.plate!;
    expect(pl.Pc).toBeCloseTo((300 + 240) * 2, 6); // D + Lr
    expect(pl.M).toBeCloseTo(0.2 * 1080 * 16, 6);
    expect(pl.S).toBeCloseTo((2 * 5.5 * 1.5 ** 2) / 6, 6);
    expect(pl.fb).toBeCloseTo(3456 / 4.125, 6);
    expect(pl.Cfu).toBeCloseTo(1.15, 6);
    expect(pl.Fb).toBeCloseTo(700 * 1.25 * 1.0 * 1.15, 6);
    expect(pl.fv).toBeCloseTo((1.5 * 540) / (2 * 5.5 * 1.5), 6);
    expect(r.checks.map((c) => c.name)).toContain("Top plates in shear, V = P / 2 (NDS 3.4)");
  });
  it("framing that lines up with the studs (48 on 16, 24 on 24) skips the plate check", () => {
    expect(stud(48).plate).toBeUndefined();
    expect(stud(24, 24).plate).toBeUndefined();
    expect(stud(48).typical.P.D).toBeCloseTo(300 * 4 + (22 * 9 * 16) / 12, 6);
  });
});

describe("fix list 10: open load path items print in the final issue", () => {
  it("a reaction the user says goes outside the model is printed, not open; shear walls are checked", () => {
    const p = exampleProject();
    const open = (q: Project) =>
      packageChecks(q, designProject(q))
        .filter((c) => !c.ok)
        .map((c) => c.text);
    expect(open(p).join()).not.toMatch(/not yet carried/);
    // F-4 under the gable wall taken away: the shear wall's gravity is open
    const q = { ...p, members: p.members.filter((m) => m.id !== "m-f4") };
    expect(open(q).join()).toMatch(/not yet carried.*1SW-4 Base/);
    // typed where it goes: printed, not open
    const t = {
      ...q,
      members: q.members.map((m) => (m.id === "m-sw4" ? { ...m, carry: [{ support: 0, to: "existing footing" }] } : m)),
    };
    expect(open(t).join()).not.toMatch(/not yet carried/);
    expect(packageChecks(t, designProject(t)).find((c) => /outside the model/.test(c.text))!.text).toMatch(
      /1SW-4 Base \(line, gravity\) to existing footing/,
    );
  });
  it("Link headers to jambs and footing: H-1 to the W1 jambs, the jamb packs to F-1", () => {
    const p = exampleProject();
    const cut = {
      ...p,
      members: p.members.map((m) =>
        m.id === "m-w1" && m.kind === "wall"
          ? { ...m, packs: [], links: m.links.filter((l) => l.sourceId !== "m-h1") }
          : m.id === "m-f1"
            ? { ...m, links: m.links.filter((l) => !(l.sourceId === "m-w1" && l.support > 0)) }
            : m,
      ),
    };
    const before = packageChecks(cut, designProject(cut)).find((c) => /not yet carried/.test(c.text))!;
    expect(before.text).toMatch(/H-1 /);
    const r = linkHeaders(cut);
    expect(r.linked).toEqual(["H-1 to 1W-1 Window W1"]);
    expect(r.open).toEqual([]);
    const d = designProject(r.project);
    expect(packageChecks(r.project, d).some((c) => !c.ok && /not yet carried/.test(c.text))).toBe(false);
    // F-1 gets the same load as the example, where the header was linked by hand
    const f = (q: Project, dd = designProject(q)) => dd.outcomes.get("m-f1")!.result!.governing.demand;
    expect(f(r.project, d)).toBeCloseTo(f(p), 6);
  });
});

describe("fix list 11: moving truss load on a header", () => {
  const L = 6.417;
  const h1 = (extra: Parameters<typeof designBeam>[1]["extra"]) =>
    designBeam(ctx, {
      id: "h1",
      mark: "H1",
      description: "",
      role: "header",
      material: { kind: "sawn", species: "DF-L", grade: "No.2", size: "4x8", plies: 1 },
      spans: [L],
      area: [],
      walls: [],
      extra,
      bearing: [1.5, 1.5],
      luTop: 0,
      luBottom: 0,
      deflection: { preset: "roof-nonplaster" },
      selfWeight: false,
    });
  const truss = (type: "D" | "Lr", P: number) => ({
    kind: "repeated" as const,
    type,
    label: "Trusses",
    P,
    spacing: 24,
  });
  it("H1, 4x8, 6.417 ft, trusses at 24 in.: worst moment and reaction from one run, by statics at each 1 in.", () => {
    const r = h1([truss("D", 636), truss("Lr", 501)]);
    const P = 636 + 501; // D + Lr
    let Mw = 0;
    let Rw = 0;
    for (let i = 0; i < 24; i++) {
      const xs: number[] = [];
      for (let x = i / 12; x <= L + 1e-9; x += 2) xs.push(x);
      const RA = xs.reduce((s, x) => s + (P * (L - x)) / L, 0);
      const RB = xs.length * P - RA;
      // moment is largest under a load
      for (const x0 of xs) Mw = Math.max(Mw, RA * x0 - xs.filter((x) => x < x0).reduce((s, x) => s + P * (x0 - x), 0));
      Rw = Math.max(Rw, RA, RB);
    }
    const mv = r.moving!;
    expect(mv.runs).toBe(24);
    expect(mv.M.value).toBeCloseTo(Mw, 3);
    expect(Math.max(...mv.R.map((x) => x.value))).toBeCloseTo(Rw, 3);
    expect(Math.max(...r.reactions.map((x) => x.maxDown))).toBeCloseTo(Rw, 3);
    // the checks are the worst over the places, so the governing ratio is never under the place printed
    expect(r.governing.ratio).toBeGreaterThanOrEqual(r.design.governing.ratio - 1e-9);
  });
  it("only beams take a repeated load; one spacing for all", () => {
    expect(() => h1([truss("D", 636), { ...truss("Lr", 501), spacing: 16 }])).toThrow(/one spacing/);
  });
});
