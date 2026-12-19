/**
 * QDS New 70 (150 mph) regression cases — hand-calc sheets 11A (BP1), fix plan §7.2.
 * BP1: (4) 3/4 in. F1554 Gr 36 headed @ 8 × 8 in., h_ef = 12 in., 18 × 18 in. pier, f'c = 3,000 psi.
 */
import { describe, expect, it } from "vitest";
import { ANCHOR_STEELS } from "@/engine/design/anchors";
import { designAnchorGroup, type AnchorGroupInput } from "@/engine/design/anchorGroup";

const bp1: AnchorGroupInput = {
  d: 0.75,
  steel: ANCHOR_STEELS[0],
  type: "headed",
  Abrg: 0.654, // 3/4 in. hex nut
  hef: 12,
  nx: 2,
  ny: 2,
  sx: 8,
  sy: 8,
  edges: [9, 9, 9, 9],
  ha: 36,
  fc: 3000,
  cracked: true,
  condition: "B",
  seismic: false,
  groutPad: false,
};
const case2 = { Nua: 16720, nTension: 4, Vua: 15250 };
const mode = (a: ReturnType<typeof designAnchorGroup>, k: string) =>
  [...a.tension, ...a.shear].find((m) => m.key === k);

describe("QDS New 70 — BP1 anchorage (ACI 318-19 Ch. 17)", () => {
  it("h_ef' in the 18 in. pier (17.6.2.1.2): breakout and pryout", () => {
    const a = designAnchorGroup(bp1, case2);
    const ncbg = mode(a, "Ncbg")!;
    expect(ncbg.lines.join(" ")).toContain("h_ef' = max(c_a,max/1.5, s_max/3) = 3.33 in");
    expect(ncbg.lines.join(" ")).toContain("A_Nc/A_Nco = 3.24");
    expect(ncbg.nominal / 1000).toBeCloseTo(25.9, 1); // N_cbg = 25.9 k
    expect(mode(a, "Vcpg")!.design / 1000).toBeCloseTo(36.3, 1); // φV_cpg = 36.3 k
  });

  it("governing label follows the 17.8.3 interaction when it sets the ratio", () => {
    const a = designAnchorGroup(bp1, case2);
    const sum = a.tensionGov!.ratio + a.shearGov!.ratio;
    expect(sum / 1.2).toBeGreaterThan(Math.max(a.tensionGov!.ratio, a.shearGov!.ratio));
    expect(a.governing!.label).toBe("Tension–shear interaction");
    expect(a.governing!.ref).toBe("17.8.3");
    expect(a.governing!.ratio).toBeCloseTo(a.ratio, 9);
  });

  it("anchor reinforcement (17.5.2.1): pier verticals and hairpins, case 2", () => {
    const a = designAnchorGroup(
      {
        ...bp1,
        reinf: {
          fy: 60000,
          tension: { bar: "#5", n: 4, hook: true, clrSide: 2.25, clrTop: 2.0, tie: "#3" },
          shear: { bar: "#4", nPerDir: 2, legs: 2, legLength: 15, hook: true },
        },
      },
      case2,
    );
    const nrb = mode(a, "Nrb")!;
    expect(nrb).toBeDefined();
    expect(mode(a, "Ncbg")).toBeUndefined(); // breakout replaced
    expect(nrb.lines.join(" ")).toContain("available = z − c_top = 8.47 in"); // 11A part A
    expect(nrb.lines.join(" ")).toContain("= 7.87 in (25.4.3.1)"); // l_dh
    expect(mode(a, "Vrb")).toBeDefined();
    expect(mode(a, "Vcbg")).toBeUndefined();
    expect(a.phiVn / 1000).toBeCloseTo(30.26, 2); // steel in shear governs
    // pullout keeps φ = 0.70 (Condition B for pullout, Table 17.5.3(c)); the 11A sheet used 0.75 (47.04 k)
    expect(a.tensionGov!.key).toBe("Npn");
    expect((4 * a.phiNn) / 1000).toBeCloseTo(43.95, 1); // per anchor × 4
    expect(mode(a, "Nrb")!.design / 1000).toBeCloseTo(55.8, 1); // 0.75 × 4 × 0.31 × 60
    expect(a.interaction.ratio).toBeCloseTo(16.72 / 43.95 + 15.25 / 30.26, 2); // 0.885 ≤ 1.2
    expect(a.interaction.ratio).toBeLessThan(1.2);
  });
});

describe("QDS New 70 — base plate with pier block (fix plan 1.4)", () => {
  it("derives edges / h_a from the pier, uses the verticals as anchor reinforcement and checks the pier", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { loadVector } = await import("@/engine/core/loads");
    const p = exampleProject();
    const bp = p.members.find((m) => m.id === "m-bp1")!;
    if (bp.kind !== "basePlate") throw new Error("BP-1");
    Object.assign(bp, {
      P: loadVector({ W: -14000 }),
      V: loadVector({ W: 9000 }),
      rod: { ...bp.rod, d: 0.75, sx: 8, sy: 8, hef: 12, Abrg: 0.654 },
      foundation: { ...bp.foundation, edges: [1, 1, 1, 1] }, // overridden by the pier
      pier: {
        bx: 18,
        by: 18,
        height: 36,
        bars: { size: "#5", n: 4 },
        tie: { size: "#3", s: 8 },
        clr: 2.25,
        hookTop: true,
        clrTop: 2,
        footingDepth: 24,
      },
      anchorReinf: { tension: true, shear: { bar: "#4", nPerDir: 2, legs: 2, legLength: 15, hook: true } },
    });
    const base = designProject(exampleProject()).outcomes.get("m-bp1")!.result!;
    if (base.kind !== "basePlate") throw new Error("kind");
    const d = designProject(p);
    const o = d.outcomes.get("m-bp1")!;
    expect(o.error).toBeUndefined();
    const r = o.result!;
    if (r.kind !== "basePlate") throw new Error("kind");
    expect(r.govAnchor.anchors.tension.some((m) => m.key === "Nrb")).toBe(true);
    const names = r.checks.map((c) => c.name);
    expect(names.some((n) => n.startsWith("Pier tension"))).toBe(true);
    expect(names.some((n) => n.startsWith("Pier ties"))).toBe(true);
    expect(names.some((n) => n.startsWith("Pier verticals hooked"))).toBe(true);
    const ties = r.checks.find((c) => c.name.startsWith("Pier ties"))!;
    expect(ties.capacity).toBeCloseTo(10, 6); // 16 d_b = 10 in. governs
  });
});

describe("flat steel trusses (fix plan 4.7)", () => {
  it("rise = 0 is accepted for a parallel-chord truss and rejected for pitched patterns", async () => {
    const { designSteelTruss } = await import("@/engine/members/steelTruss");
    const { contextOf, exampleProject } = await import("@/engine/project");
    const ctx = { ...contextOf(exampleProject()), SDS: 1 };
    const t = {
      id: "s",
      mark: "STR-1",
      description: "",
      pattern: "pitched-parallel" as const,
      span: 40,
      rise: 0,
      chordDepth: 4,
      overhang: 0,
      panels: 8,
      spacing: 6,
      method: "ASD" as const,
      sections: {
        TC: { shape: "HSS6x6x1/4", grade: "A500C" },
        BC: { shape: "HSS6x6x1/4", grade: "A500C" },
        EV: { shape: "HSS4x4x1/4", grade: "A500C" },
        V: { shape: "HSS3x3x3/16", grade: "A500C" },
        D: { shape: "HSS3x3x3/16", grade: "A500C" },
      },
      topBracing: 0,
      bottomBracing: 0,
      roofDead: { psf: 20, basis: "horizontal" as const },
      ceilingDead: { psf: 0 },
      roofLive: false,
      snow: false,
      windDown: 0,
      windUplift: 0,
      selfWeight: false,
      netArea: 1,
      U: 1,
      deflection: { preset: "custom" as const, live: 240, total: 180 },
    };
    const r = designSteelTruss(ctx, t);
    expect(r.checks.length).toBeGreaterThan(0);
    expect(() => designSteelTruss(ctx, { ...t, pattern: "pratt" })).toThrow(/flat truss/);
  });
});

describe("tool input handling (fix plan 7.1)", () => {
  it("a bad enum value lists the allowed values and the closest match", async () => {
    const { exampleProject, projectSchema, issueText } = await import("@/engine/project");
    const p = exampleProject();
    const r1 = p.members.find((m) => m.kind === "rafter")!;
    const bad = JSON.parse(JSON.stringify(p));
    bad.members.find((m: { id: string }) => m.id === r1.id).deflection.preset = "roof-noceiling";
    const res = projectSchema.safeParse(bad);
    expect(res.success).toBe(false);
    const txt = res.success ? "" : res.error.issues.map(issueText).join("\n");
    expect(txt).toContain('"roof-noceiling" is not allowed — did you mean "roof-no-ceiling"?');
    expect(txt).toContain("Allowed: floor, roof-plaster");
  });
});

describe("QDS New 70 — wind (fix plan 2.1, 2.2)", () => {
  it("q_h at V = 150 mph, Exposure C, h = 17.3 ft (ASCE 7-22 Eq. 26.10-1)", async () => {
    const { velocityPressure } = await import("@/engine/loads/wind");
    const vp = velocityPressure("ASCE 7-22", 150, 17.3, "C", 1, 1, false);
    // K_h = 2.41 (17.3/2460)^(2/9.8) = 0.876; S-0 prints 50.8 / 43.2 psf (K_h ≈ 0.882)
    expect(vp.Kz).toBeCloseTo(0.876, 3);
    expect(vp.q).toBeCloseTo(50.5, 1);
    expect(vp.qEff).toBeCloseTo(42.9, 1);
  });

  it("C&C at A = 10 ft², q_h K_d = 43.15 psf (S-0), flat roof", async () => {
    const { ccTable } = await import("@/engine/loads/wind");
    const t = Object.fromEntries(ccTable(43.15, 10, 0).map((r) => [String(r.zone), r]));
    // roof zones 1', 1, 2, 3 — S-0: −46.7 / −81.1 / −106.9 / −145.8 psf
    expect(Math.abs(t["1'"].pNeg - 46.7)).toBeLessThan(0.15); // S-0 rounds q between 43.15 and 43.2
    expect(Math.abs(t["1"].pNeg - 81.1)).toBeLessThan(0.15); // S-0 rounds q between 43.15 and 43.2
    expect(Math.abs(t["2"].pNeg - 106.9)).toBeLessThan(0.15); // S-0 rounds q between 43.15 and 43.2
    expect(Math.abs(t["3"].pNeg - 145.8)).toBeLessThan(0.15); // S-0 rounds q between 43.15 and 43.2
    // walls with the Fig. 30.3-1 note 5 reduction (θ ≤ 10°): S-0 omits it (+51.0 / −55.2 / −68.2)
    expect(t["4"].pPos).toBeCloseTo(46.6, 1);
    expect(t["4"].pNeg).toBeCloseTo(50.5, 1);
    expect(t["5"].pNeg).toBeCloseTo(62.1, 1);
  });

  it("16 psf minimum (§30.2.2) and roof zones only for θ ≤ 7°", async () => {
    const { ccPressure, ccTable } = await import("@/engine/loads/wind");
    expect(ccPressure(5, 100, 4, 20).p).toBe(16);
    expect(ccTable(40, 10, 18.4).map((r) => r.zone)).toEqual([4, 5]);
  });
});

describe("QDS New 70 — braced bays (fix plan 2.3)", () => {
  it("V_bay, brace tension and column overturning", async () => {
    const { bayForces } = await import("@/engine/lateral/analysis");
    const line = {
      id: "L1",
      name: "Grid 1",
      storyId: "S",
      dir: "Y" as const,
      trib: 1,
      bays: { n: 2, width: 20, height: 16 },
    };
    const bf = bayForces({ line, W: 30500, Eh: 10000 })!;
    expect(bf.W.V).toBeCloseTo(15250, 6);
    expect(bf.L).toBeCloseTo(Math.hypot(20, 16), 9);
    expect(bf.W.T).toBeCloseTo((15250 * Math.hypot(20, 16)) / 20, 6);
    expect(bf.W.C).toBeCloseTo((15250 * 16) / 20, 6);
    expect(bf.E.V).toBeCloseTo(5000, 6);
  });

  it("a base plate at a brace foot takes the bay uplift and shear from the lateral line", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { bayForces } = await import("@/engine/lateral/analysis");
    const p = exampleProject();
    p.lateral!.lines[0].bays = { n: 1, width: 10, height: 9 };
    const bp = p.members.find((m) => m.id === "m-bp1")!;
    if (bp.kind !== "basePlate") throw new Error("BP-1");
    bp.brace = { lineId: p.lateral!.lines[0].id, side: "uplift" };
    const base = designProject(exampleProject()).outcomes.get("m-bp1")!.result!;
    if (base.kind !== "basePlate") throw new Error("kind");
    const d = designProject(p);
    const o = d.outcomes.get("m-bp1")!;
    expect(o.error).toBeUndefined();
    const r = o.result!;
    if (r.kind !== "basePlate") throw new Error("kind");
    const bf = bayForces(d.lateral!.lines.find((l) => l.line.id === p.lateral!.lines[0].id)!)!;
    expect(r.input.P.W - base.input.P.W).toBeCloseTo(-bf.W.C, 6);
    expect(r.input.V.W - base.input.V.W).toBeCloseTo(bf.W.V, 6);
    expect(r.input.P.E - base.input.P.E).toBeCloseTo(-bf.E.C, 6);
  });
});

describe("CFS studs with a site wind zone (fix plan 2.2)", () => {
  it("W comes from q_h, zone and A = h × max(s, h/3)", async () => {
    const { exampleProject, contextOf } = await import("@/engine/project");
    const { designCfsWall } = await import("@/engine/members/cfsWall");
    const { ccPressure } = await import("@/engine/loads/wind");
    const p = exampleProject();
    p.criteria.wind = { V: 150, exposure: "C", Kzt: 1, h: 17.3, pitch: 0 };
    const ctx = contextOf(p);
    const r = designCfsWall(ctx, {
      id: "c",
      mark: "CS-1",
      description: "",
      designation: "600S200-97",
      lip: 0.625,
      Fy: 50,
      height: 15,
      spacing: 16,
      extra: [],
      W: 0,
      windZone: 5,
      deflWindFactor: 0.42,
      deflLimit: 600,
      table: { Pa: 10000, Ma: 40000, source: "test", verified: true },
      K: 1,
    });
    const expected = ccPressure(ctx.windCC!.qEff, 15 * 5, 5, 0).p;
    expect(r.input.W).toBeCloseTo(expected, 9);
    expect(r.input.W).toBeGreaterThan(16);
  });
});
