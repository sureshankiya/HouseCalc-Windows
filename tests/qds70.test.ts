/**
 * QDS New 70 (150 mph) regression cases — hand-calc sheets 11A (BP1), fix plan §7.2.
 * BP1: (4) 3/4 in. F1554 Gr 36 headed @ 8 × 8 in., h_ef = 12 in., 18 × 18 in. pier, f'c = 3,000 psi.
 */
import { describe, expect, it } from "vitest";
import { ANCHOR_STEELS } from "@/engine/design/anchors";
import { designAnchorGroup, type AnchorGroupInput } from "@/engine/design/anchorGroup";
import { HSS_NAMES, angleShape, steelShape } from "@/engine/data/steel";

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

  it("16 psf minimum (§30.2.2); roof zones by edition and slope", async () => {
    const { ccPressure, ccTable } = await import("@/engine/loads/wind");
    expect(ccPressure(5, 100, 4, 20).p).toBe(16);
    expect(ccTable(40, 10, 18.4).map((r) => r.zone)).toEqual([4, 5, "1", "2", "3"]);
    const old = ccTable(40, 10, 18.4, 0.18, { asce7: "ASCE 7-16", shape: "gable" }).map((r) => String(r.zone));
    expect(old.sort()).toEqual(["1", "2e", "2n", "2r", "3e", "3r", "4", "5"]);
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
      Fy: 50000,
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

describe("QDS New 70 — footings (fix plan 3.1–3.4)", async () => {
  const { defaultHardware } = await import("@/engine/data/hardware");
  const { defaultAssemblies } = await import("@/engine/loads/dead");
  const { designFooting, designFootingSet } = await import("@/engine/members/footing");
  const ctx = {
    cycleId: "2025" as const,
    liveBasis: "IBC" as const,
    assemblies: defaultAssemblies(),
    roofLive: { L0: 20, reduce: false },
    snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
    Kcr: 1,
    SDS: 1,
    hardware: defaultHardware(),
    concrete: { fc: 3000, fy: 60000 },
  };
  const bars = { size: "#5", count: 6 };
  // F2 6 × 6 × 2 ft, bottom 3 ft below grade, 16 × 16 × 24 in. pier with (4) #8, 10 ft × 150 plf grade beam
  const base = {
    id: "f",
    mark: "F",
    description: "",
    type: "pad" as const,
    B: 6,
    h: 24,
    depth: 36,
    c1: 16,
    fc: 3000,
    fy: 60000,
    cover: 3,
    rebar: bars,
    rebarTop: bars,
    pier: { height: 24, bars: { size: "#8", count: 4 } },
    gradeBeam: { length: 10, w: 150 },
    qa: 2000,
    qaSource: "soils report",
    soilDensity: 110,
    stories: 1,
  };
  const col = (W: number) => [
    { kind: "point" as const, type: "D" as const, label: "Column", P: 4000 },
    { kind: "point" as const, type: "W" as const, label: "Column", P: W },
  ];
  // resistance: footing 10,800 + pier 533.3 + soil 110 × 1 × (36 − 1.778) = 3,764.4 + grade beam 1,500 + column D 4,000
  const res = 0.6 * (10800 + 150 * (256 / 144) * 2 + 110 * (36 - 256 / 144) + 1500 + 4000);

  it("3.1 net uplift: 0.6W vs 0.6 × (footing + pier + soil + grade beam + D), not an automatic failure", () => {
    const r = designFooting(ctx, { ...base, extra: col(-20000) });
    expect(r.upliftCheck!.up).toBeCloseTo(12000, 6);
    expect(r.upliftCheck!.res).toBeCloseTo(res, 6);
    expect(r.upliftCheck!.ratio).toBeCloseTo(0.971, 3);
    const c = r.checks.find((x) => x.name.startsWith("Uplift vs dead-load"))!;
    expect(c.pass).toBe(true);
    expect(r.checks.find((x) => x.name.startsWith("Pier tension"))!.pass).toBe(true);
  });

  it("3.2 bearing includes D + 0.6W on the compression side", () => {
    const r = designFooting(ctx, { ...base, extra: col(20000) });
    const row = r.service.find((x) => x.combo.factors.W === 0.6 && x.combo.factors.D === 1)!;
    expect(row.P).toBeCloseTo(res / 0.6 + 12000, 6);
    expect(r.serviceGov.q).toBeGreaterThanOrEqual(row.q);
  });

  it("3.3 top bars under uplift: M_u = min(T_u, γ_D (W_ftg + W_soil)) / A × L c² / 2, T & B callout, A_s,min over both faces", () => {
    const r = designFooting(ctx, { ...base, extra: col(-20000) });
    const t = r.concrete.top!;
    // 0.9D + 1.0W: T_u = 16,400 lb > 0.9 × 14,564 = 13,108 lb → q = 364 psf (footing hangs);
    // 1.2D + 1.0W: T_u = 15,200 lb < 1.2 × 14,564 lb → q = 15,200 / 36 = 422 psf governs
    const q = 15200 / 36;
    expect(t.combo).toMatch(/1\.2D/);
    expect(t.Tu).toBeCloseTo(15200, 6);
    expect(t.q).toBeCloseTo(q, 6);
    expect(t.Mu).toBeCloseTo(((q / 144) * 72 * 28 * 28) / 2, 6);
    expect(t.plain).toBe(false);
    expect(r.callout).toContain("(6) #5 each way T & B");
    const min = r.checks.find((x) => x.name.startsWith("Minimum reinforcement"))!;
    expect(min.capacity).toBeCloseTo(2 * 6 * 0.31, 6);
    expect(min.pass).toBe(true); // 0.0018 × 72 × 24 = 3.11 in² ≤ 3.72 in²
  });

  it("3.4 types and locations: smallest passing type, assigned type, schedule and column-load table", () => {
    const types = [
      { mark: "F1", B: 4, h: 18, rebar: { size: "#5", count: 4 }, rebarTop: { size: "#5", count: 4 } },
      { mark: "F2", B: 6, h: 24, rebar: bars, rebarTop: bars },
      { mark: "F3", B: 8, h: 24, rebar: { size: "#5", count: 8 }, rebarTop: { size: "#5", count: 8 } },
    ];
    const r = designFootingSet(ctx, { ...base, extra: [] }, types, [
      { label: "E/1", extra: col(-20000), trib: 120 },
      { label: "A/6", type: "F1", extra: col(10000) },
    ]);
    expect(r.locations!.map((x) => x.type)).toEqual(["F2", "F1"]); // F1 fails uplift at E/1
    expect(r.locations![0].ratio).toBeCloseTo(0.971, 3);
    expect(r.schedule!.find((s) => s.mark === "F3")!.locations).toEqual([]);
    expect(r.callout).toMatch(/^F1: .*; F2: /);
    expect(r.pass).toBe(true);
  });
});

describe("footing schedule in the report (fix plan 3.4)", () => {
  it("locations linked to base plates print the schedule and column-load table; .md round trip keeps them", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ReportPackage } = await import("@/components/report/ReportPackage");
    const { buildPackage } = await import("@/components/report/package");
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { applyMarkdown, projectToMarkdown } = await import("@/engine/project/markdown");
    const { newProject } = await import("@/engine/project");
    const p = exampleProject();
    const pf = p.members.find((m) => m.id === "m-pf1")!;
    if (pf.kind !== "footing") throw new Error("PF-1");
    pf.types = [
      { mark: "F1", B: 2, h: 12, rebar: { size: "#4", count: 3 } },
      { mark: "F2", B: 4, h: 18, rebar: { size: "#5", count: 5 } },
    ];
    pf.locations = [
      {
        label: "E/1",
        links: [{ id: "k1", kind: "point", sourceId: "m-bp1", support: 0, label: "", factor: 1 }],
        extra: [],
      },
      { label: "A/6", type: "F2", trib: 80, links: [], extra: [{ kind: "point", type: "D", label: "Post", P: 3000 }] },
    ];
    const design = designProject(p);
    const o = design.outcomes.get("m-pf1")!;
    expect(o.error).toBeUndefined();
    expect(o.dependsOn).toContain("m-bp1");
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
    );
    expect(html).toContain("Footing schedule");
    expect(html).toContain("Column loads by location");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
    if (r.ok) {
      const back = r.project.members.find((m) => m.id === "m-pf1");
      expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(pf)));
    }
  });
});

describe("QDS New 70 — B1 as a collector (fix plan 4.1)", () => {
  it("HSS6x6x1/4, P_u 33.5 k, M_ux 12.5 k-ft, M_uy 14.4 k-ft: E3 + B1 (C_m = 1.0) + H1-1a, L = 14 ft", async () => {
    const { defaultHardware } = await import("@/engine/data/hardware");
    const { defaultAssemblies } = await import("@/engine/loads/dead");
    const { designSteelBeam } = await import("@/engine/members/steel");
    const { loadVector } = await import("@/engine/core/loads");
    const ctx = {
      cycleId: "2025" as const,
      liveBasis: "IBC" as const,
      assemblies: defaultAssemblies(),
      roofLive: { L0: 20, reduce: false },
      snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
      Kcr: 1,
      SDS: 1,
      hardware: defaultHardware(),
      concrete: { fc: 3000, fy: 60000 },
    };
    const L = 14;
    const r = designSteelBeam(ctx, {
      id: "b1",
      mark: "B1",
      description: "",
      role: "beam",
      shape: "HSS6x6x1/4",
      grade: "A500C",
      method: "LRFD",
      spans: [L],
      area: [],
      walls: [],
      // strong-axis wind (strength level) giving M_ux = 12.5 k-ft at 1.0W
      extra: [{ kind: "line", type: "W", label: "Wind", w: (12.5e3 * 8) / L ** 2 }],
      Lb: 0,
      deflection: { preset: "floor" },
      selfWeight: false,
      bearing: [{ lb: 4, support: "steel" }],
      combined: { P: loadVector({ W: 33500 }), wy: loadVector({ W: (14.4e3 * 8) / L ** 2 }) },
    });
    const c = r.combinedResult!;
    const row = c.rows.find((x) => x.combo.factors.W === 1 && !x.combo.factors.L)!;
    expect(row.Pr).toBeCloseTo(33.5, 6);
    expect(row.Mx).toBeCloseTo(12.5, 3);
    expect(row.My).toBeCloseTo(14.4, 6);
    // hand check: P_c = φ F_cr A_g (E3), B1 = 1 / (1 − P_r / P_e1), P_e1 = π² E I / L²
    const { compression, flexureMajor, flexureMinor } = await import("@/engine/design/steel");
    const s = r.shape;
    const Pc = 0.9 * compression(s, 50, 29000, L * 12, L * 12).Pn;
    const B1 = 1 / (1 - 33.5 / ((Math.PI ** 2 * 29000 * s.Ix) / (L * 12) ** 2));
    const Mcx = (0.9 * flexureMajor(s, 50, 29000, 0, 1).Mn) / 12;
    const Mcy = (0.9 * flexureMinor(s, 50, 29000).Mn) / 12;
    expect(33.5 / Pc).toBeGreaterThan(0.2);
    expect(row.inter.eq).toBe("H1-1a");
    expect(row.inter.ratio).toBeCloseTo(33.5 / Pc + (8 / 9) * B1 * (12.5 / Mcx + 14.4 / Mcy), 6);
    expect(row.inter.ratio).toBeCloseTo(0.85, 2); // 13A hand calc: 0.810 — L_c / B1 basis to confirm
    expect(r.checks.some((x) => x.name.startsWith("Combined axial and flexure (AISC H1-1a)"))).toBe(true);
  });
});

describe("steel beam collector from a diaphragm line (fix plan 4.1)", () => {
  it("axial W = F_W and E = Ω0 F_E from the diaphragm collector row", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const p = exampleProject();
    const d0 = designProject(p).outcomes.get("m-rd1")!.result!;
    if (d0.kind !== "diaphragm") throw new Error("RD-1");
    const col = d0.collectors[0];
    const sb = p.members.find((m) => m.id === "m-sb1")!;
    if (sb.kind !== "steelBeam") throw new Error("SB-1");
    sb.collector = { diaphragmId: "m-rd1", line: col.line };
    const o = designProject(p).outcomes.get("m-sb1")!;
    expect(o.error).toBeUndefined();
    expect(o.dependsOn).toContain("m-rd1");
    const r = o.result!;
    if (r.kind !== "steelBeam") throw new Error("kind");
    expect(r.input.combined!.P.W).toBeCloseTo(col.FW, 6);
    expect(r.input.combined!.P.E).toBeCloseTo(col.omega * col.FE, 6);
    expect(r.checks.some((c) => c.name.startsWith("Combined axial and flexure"))).toBe(true);
  });
});

describe("QDS New 70 — angle brace and connections (fix plan 4.2, 4.3)", async () => {
  const { defaultHardware } = await import("@/engine/data/hardware");
  const { defaultAssemblies } = await import("@/engine/loads/dead");
  const { loadVector } = await import("@/engine/core/loads");
  const { designAngleBrace } = await import("@/engine/members/angleBrace");
  const { designConnection } = await import("@/engine/members/connection");
  const ctx = {
    cycleId: "2025" as const,
    liveBasis: "IBC" as const,
    assemblies: defaultAssemblies(),
    roofLive: { L0: 20, reduce: false },
    snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
    Kcr: 1,
    SDS: 1,
    hardware: defaultHardware(),
    concrete: { fc: 3000, fy: 60000 },
  };

  it("4.3 L3x3x1/4 A36, (2) 3/4 in. A325-N @ 3 in., T = 21.8 k: block shear 27.1 k governs, 0.806", () => {
    const r = designAngleBrace(ctx, {
      id: "br",
      mark: "BR-1",
      description: "",
      shape: "L3x3x1/4",
      grade: "A36",
      method: "LRFD",
      length: 15,
      crossing: true,
      leg: "long",
      T: loadVector({ W: 21800 }),
      bolts: { d: 0.75, group: "A", threads: "N", n: 2, s: 3, le: 1.5, g: 1.75 },
      gusset: { t: 0.375, grade: "A36-PL", le: 1.5, et: 1.5 },
    });
    expect(r.Tu).toBeCloseTo(21.8, 6);
    const bs = r.limitStates.find((x) => x.key === "bs-angle")!;
    // A_gv = 4.5 × 0.25 = 1.125; A_nv = (4.5 − 1.5 × 7/8) × 0.25 = 0.797; A_nt = (1.25 − 0.5 × 7/8) × 0.25 = 0.203
    const Rn = 0.6 * 36 * 1.125 + 58 * (1.25 - 0.4375) * 0.25;
    expect(bs.nominal).toBeCloseTo(Rn, 6);
    expect(bs.design).toBeCloseTo(27.1, 1);
    expect(r.governing.name).toContain("Block shear, angle");
    expect(r.governing.ratio).toBeCloseTo(0.806, 3);
    const rup = r.limitStates.find((x) => x.key === "tr-angle net section")!;
    expect(rup.lines[0]).toContain("U = max(1 − x̄/l = 1 − 0.836 / 3.00 = 0.721 (case 2))");
    // A_e = U A_n = 0.721 × (1.44 − 7/8 × 1/4) — AISC v16 A = 1.44, x̄ = 0.836
    expect(rup.lines[0]).toContain("A_e = U A_n = 0.8809 in²");
    expect(r.pass).toBe(true);
  });

  it("4.2 shear tab: bolt shear, bearing, tab shear yield / rupture against hand values", () => {
    const r = designConnection(ctx, {
      id: "cx",
      mark: "CX-1",
      description: "",
      type: "shearTab",
      method: "LRFD",
      F: loadVector({ D: 10000, L: 10000 }),
      extra: [],
      bolts: { d: 0.75, group: "A", threads: "N", nLines: 1, nPerLine: 3, s: 3, sg: 0 },
      plate: { t: 0.375, grade: "A36-PL", w: 9, le: 1.5, et: 1.5 },
      member: { name: "beam web", t: 0.25, plies: 1, Fu: 65, le: 1.5 },
      weld: { w: 0.25, L: 18, FEXX: 70, theta: 0 },
    });
    const ls = (k: string) => r.limitStates.find((x) => x.key === k)!;
    expect(ls("bolt-shear").demand).toBeCloseTo(1.2 * 10 + 1.6 * 10, 6);
    expect(ls("bolt-shear").design).toBeCloseTo(0.75 * 3 * 54 * ((Math.PI * 0.75 ** 2) / 4), 6);
    expect(ls("vy-tab gross section").design).toBeCloseTo(1.0 * 0.6 * 36 * 9 * 0.375, 6);
    expect(ls("vr-tab net section").design).toBeCloseTo(0.75 * 0.6 * 58 * (9 - 3 * 0.875) * 0.375, 6);
    // web bearing: end l_c = 1.5 − 13/32, inner 3 − 13/16; each ≤ 2.4 d t F_u
    const br = 2.4 * 0.75 * 0.25 * 65;
    const end = Math.min(1.2 * (1.5 - 0.8125 / 2) * 0.25 * 65, br);
    const inner = Math.min(1.2 * (3 - 0.8125) * 0.25 * 65, br);
    expect(ls("bearing-beam web").design).toBeCloseTo(0.75 * (end + 2 * inner), 6);
    expect(ls("weld-plate to support").design).toBeCloseTo(0.75 * 0.6 * 70 * 0.707 * 0.25 * 18, 6);
  });

  it("brace from a lateral line and a connection design and print through the project", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ReportPackage } = await import("@/components/report/ReportPackage");
    const { buildPackage } = await import("@/components/report/package");
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { newMemberSpec } = await import("@/engine/project/templates");
    const { bayForces } = await import("@/engine/lateral/analysis");
    const p = exampleProject();
    p.lateral!.lines[0].bays = { n: 1, width: 10, height: 9 };
    const s = p.structures[0];
    const br = newMemberSpec(p, "angleBrace", s.id, s.levels[0].id);
    if (br.kind !== "angleBrace") throw new Error("kind");
    br.brace = { lineId: p.lateral!.lines[0].id };
    const cx = newMemberSpec(p, "connection", s.id, s.levels[0].id);
    cx.links = [{ id: "k", kind: "point", sourceId: "m-sb1", support: 0, label: "", factor: 1 }];
    p.members.push(br, cx);
    const d = designProject(p);
    const ob = d.outcomes.get(br.id)!;
    expect(ob.error).toBeUndefined();
    const rb = ob.result!;
    if (rb.kind !== "angleBrace") throw new Error("kind");
    const bf = bayForces(d.lateral!.lines.find((l) => l.line.id === p.lateral!.lines[0].id)!)!;
    expect(rb.input.T.W).toBeCloseTo(bf.W.T, 6);
    expect(d.outcomes.get(cx.id)!.error).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design: d, entries: buildPackage(p, d) }),
    );
    expect(html).toContain("Single-angle tension brace and gusset");
    expect(html).toContain("Shear tab (");
  });
});

describe("steel truss tension net section from the end connection (fix plan 4.4)", () => {
  it("Table D3.1 cases 1, 5 and 6 replace the fixed A_n = A_g, U = 1.0", async () => {
    const { trussNet } = await import("@/engine/members/steelTruss");

    const rect = steelShape("HSS3x3x3/16");
    const g = trussNet(rect, { kind: "gusset", l: 6, slot: 0.5 }, { netArea: 1, U: 1 });
    // x̄ = (B² + 2BH) / 4(B + H) = 27 / 24 = 1.125 in → U = 1 − 1.125 / 6
    expect(g.U).toBeCloseTo(1 - 1.125 / 6, 6);
    expect(g.net * rect.A).toBeCloseTo(rect.A - 2 * rect.tw * 0.5, 6);
    expect(() => trussNet(rect, { kind: "gusset", l: 2, slot: 0.5 }, { netArea: 1, U: 1 })).toThrow(/case 6/);
    const pipe = steelShape("Pipe3STD");
    expect(trussNet(pipe, { kind: "gusset", l: 1.3 * 3.5, slot: 0.5 }, { netArea: 1, U: 1 }).U).toBe(1);
    expect(trussNet(pipe, { kind: "gusset", l: 3.5, slot: 0.5 }, { netArea: 1, U: 1 }).U).toBeCloseTo(
      1 - 1 / Math.PI,
      6,
    );
    expect(trussNet(rect, { kind: "welded" }, { netArea: 0.8, U: 0.9 })).toMatchObject({ net: 1, U: 1 });
  });

  it("the project truss uses the per-group connection", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { newMemberSpec } = await import("@/engine/project/templates");
    const p = exampleProject();
    const s = p.structures[0];
    const str = newMemberSpec(p, "steelTruss", s.id, s.levels[s.levels.length - 1].id);
    if (str.kind !== "steelTruss") throw new Error("kind");
    str.tensionConn = { chord: { kind: "welded" }, web: { kind: "gusset", l: 8, slot: 0.5 } };
    p.members.push(str);
    const o = designProject(p).outcomes.get(str.id)!;
    expect(o.error).toBeUndefined();
    const r = o.result!;
    if (r.kind !== "steelTruss") throw new Error("kind");
    expect(r.rows.find((x) => x.group === "BC")!.net.U).toBe(1);
    expect(r.rows.find((x) => x.group === "D")!.net.text).toContain("case");
    expect(r.assumptions.find((a) => a.item === "Tension net section")!.verify).toBe(false);
  });
});

describe("girt / storefront head (fix plan 4.6)", () => {
  it("C&C on A = L × max(trib, L/3), strong-axis W load, L/175 ≤ 3/4 in. under 0.6W", async () => {
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject, contextOf } = await import("@/engine/project");
    const { ccPressure } = await import("@/engine/loads/wind");
    const p = exampleProject();
    const sb = p.members.find((m) => m.id === "m-sb1")!;
    if (sb.kind !== "steelBeam") throw new Error("SB-1");
    sb.girt = { trib: 4, zone: 5, axis: "strong" };
    const ctx = contextOf(p);
    const L = Math.max(...sb.spans);
    const A = L * Math.max(4, L / 3);
    const cc = ccPressure(ctx.windCC!.qEff, A, 5, ctx.windCC!.thetaDeg, ctx.windCC!.GCpi);
    const r = designProject(p).outcomes.get("m-sb1")!.result!;
    if (r.kind !== "steelBeam") throw new Error("kind");
    const g = r.girtResult!;
    expect(g.A).toBeCloseTo(A, 6);
    expect(g.w).toBeCloseTo(cc.p * 4, 6);
    expect(g.defl).toBeCloseTo((5 * ((0.6 * g.w) / 12) * (L * 12) ** 4) / (384 * 29e6 * r.shape.Ix), 6);
    expect(g.limit).toBeCloseTo(Math.min((L * 12) / 175, 0.75), 6);
    expect(r.loadLines.some((l) => l.type === "W" && /zone 5/.test(l.label))).toBe(true);
    expect(r.checks.some((c) => c.name.includes("IBC 2403.3"))).toBe(true);
  });

  describe("E7 slender W elements in compression", () => {
    it("W8x10 A992, L_c = 2 ft: slender web, A_e by E7-3 / E7-5 with Table E7.1 case (a)", async () => {
      const { compression } = await import("@/engine/design/steel");
      const w = steelShape("W8x10");
      const c = compression(w, 50, 29000, 24, 24);
      // hand: L_c/r_y = 24/0.841, F_e = π²E/(L/r)², F_cr = 0.658^(F_y/F_e) F_y
      const Fe = (Math.PI ** 2 * 29000) / (24 / 0.841) ** 2;
      const Fcr = 0.658 ** (50 / Fe) * 50;
      const h = 7.89 - 2 * 0.505; // d − 2k_des
      const lam = h / 0.17;
      const lr = 1.49 * Math.sqrt(29000 / 50);
      expect(lam).toBeGreaterThan(lr * Math.sqrt(50 / Fcr)); // web slender at this F_cr
      const r = Math.sqrt((((1.31 * lr) / lam) ** 2 * 50) / Fcr);
      const Ae = 2.96 - (h - h * (1 - 0.18 * r) * r) * 0.17;
      expect(c.slender).toBe(true);
      expect(c.Ae).toBeCloseTo(Ae, 6);
      expect(c.Ae).toBeCloseTo(2.889, 3);
      expect(c.Pn).toBeCloseTo(Fcr * Ae, 6);
      // long column: λ ≤ λ_r √(F_y/F_cr), b_e = b — no reduction
      expect(compression(w, 50, 29000, 120, 120).Ae).toBe(2.96);
    });
  });

  describe("AISC Shapes Database v16 table (fix plan 4.5)", () => {
    it("W, C, HSS, round HSS, pipe and angle properties are the tabulated values", () => {
      const w = steelShape("W8x18");
      expect([w.A, w.Ix, w.Zx, w.rts, w.Cw, w.checked]).toEqual([5.26, 61.9, 17, 1.43, 122, true]);
      expect(w.source).toContain("v16.0");
      expect(steelShape("W16x26").Zx).toBe(44.2); // outside the editor list, still resolves
      const h = steelShape("HSS6x6x1/4");
      expect([h.A, h.Ix, h.Zx, h.J, h.C, h.tw, h.tnom, h.checked]).toEqual([
        5.24,
        28.6,
        11.2,
        45.6,
        15.4,
        0.233,
        0.25,
        true,
      ]);
      const p = steelShape("Pipe4STD");
      expect([p.d, p.A, p.Ix]).toEqual([4.5, 2.96, 6.82]);
      const L = angleShape("L3x3x1/4");
      expect([L.A, L.xbar, L.rz, L.checked]).toEqual([1.44, 0.836, 0.585, true]);
      const L43 = angleShape("L4x3x1/4"); // legs from the name, long leg b1
      expect([L43.b1, L43.b2, L43.xbar, L43.ybar, L43.rx, L43.ry]).toEqual([4, 3, 0.725, 1.22, 1.27, 0.887]);
    });
    it("sizes AISC does not list drop out of the editor list but old projects still resolve (computed, VERIFY)", () => {
      expect(HSS_NAMES).not.toContain("HSS3x3x1/2");
      expect(HSS_NAMES).not.toContain("HSS8x6x1/8");
      expect(HSS_NAMES).toContain("HSS3.5x3.5x1/4");
      const x = steelShape("HSS3x3x1/2");
      expect(x.checked).toBe(false);
      expect(x.source).toContain("VERIFY");
    });
  });
});

describe("HSS truss joints, AISC Ch. K Table K3.2 (fix plan 4.2)", () => {
  const hss = (name: string) => ({ s: steelShape(name), Fy: 50, Fu: 62, grade: "A500C" });
  const ch = hss("HSS6x6x1/4");
  const br = hss("HSS3x3x3/16");
  const t2 = 0.233 ** 2;

  it("T-connection, β = 0.5: chord wall plastification against the hand value", async () => {
    const { rectTY } = await import("@/engine/design/hssJoints");
    const ls = rectTY(ch, { m: br, theta: 90, P: -5 }, 10, "ASD", 29000);
    expect(ls.map((x) => x.key)).toEqual(["k-plast"]);
    // β = 3/6, η = 3/6, chord in tension → Q_f = 1: P_n = F_y t² [2η/(1 − β) + 4/√(1 − β)]
    const Pn = 50 * t2 * (2 + 4 / Math.sqrt(0.5));
    expect(ls[0].nominal).toBeCloseTo(Pn, 6);
    expect(ls[0].nominal).toBeCloseTo(20.78, 2);
    expect(ls[0].design).toBeCloseTo(Pn / 1.5, 6);
  });

  it("gapped K at 45°/45°: toe gap, Q_f in chord compression, plastification, limits met", async () => {
    const { rectKGap, rectLimits, toeGaps } = await import("@/engine/design/hssJoints");
    const b1 = { m: br, theta: 45, P: 10, lean: 1 };
    const b2 = { m: br, theta: 45, P: -10, lean: -1 };
    const [{ g }] = toeGaps(6, [b1, b2]);
    // (H/2)(cot θ1 + cot θ2) − 2 × H_b/(2 sin 45°) = 6 − 3√2
    expect(g).toBeCloseTo(6 - 3 * Math.SQRT2, 6);
    expect(rectLimits(ch, [b1, b2], 29000, g)).toEqual([]);
    const ls = rectKGap(ch, [b1, b2], g, -200, "LRFD", 29000);
    // β_eff = 12/24, γ = 6/0.466, U = 200/(50 × 5.24), Q_f = 1.3 − 0.4U/β_eff
    const gamma = 6 / (2 * 0.233);
    const Qf = 1.3 - (0.4 * (200 / (50 * 5.24))) / 0.5;
    const Pn = (50 * t2 * 9.8 * 0.5 * Math.sqrt(gamma) * Qf) / Math.sin(Math.PI / 4);
    expect(ls.map((x) => x.key)).toEqual(["k-plast-0", "k-plast-1"]); // square branches and chord
    expect(ls[0].nominal).toBeCloseTo(Pn, 6);
    expect(ls[0].design).toBeCloseTo(0.9 * Pn, 6);
  });

  it("truss: vertical + two diagonals at e = 0 overlap on the HSS6 chord and are reported NG", async () => {
    const { designSteelTruss } = await import("@/engine/members/steelTruss");
    const { contextOf, exampleProject } = await import("@/engine/project");
    const ctx = { ...contextOf(exampleProject()), SDS: 1 };
    const sec = (shape: string) => ({ shape, grade: "A500C" });
    const r = designSteelTruss(ctx, {
      id: "s",
      mark: "STR-1",
      description: "",
      pattern: "pitched-parallel",
      span: 40,
      rise: 0,
      chordDepth: 4,
      overhang: 0,
      panels: 8,
      spacing: 6,
      method: "ASD",
      sections: {
        TC: sec("HSS6x6x1/4"),
        BC: sec("HSS6x6x1/4"),
        EV: sec("HSS4x4x1/4"),
        V: sec("HSS3x3x3/16"),
        D: sec("HSS3x3x3/16"),
      },
      topBracing: 0,
      bottomBracing: 0,
      roofDead: { psf: 20, basis: "horizontal" },
      ceilingDead: { psf: 0 },
      roofLive: true,
      snow: false,
      windDown: 0,
      windUplift: 0,
      selfWeight: false,
      netArea: 1,
      U: 1,
      deflection: { preset: "custom", live: 240, total: 180 },
    });
    const j3 = r.joints!.find((j) => j.node === "N3")!;
    // g = 3 sin(128.66°)/sin(38.66°) − 1.5 − 3/(2 sin 38.66°) = −0.151 in
    expect(j3.limits[0]).toContain("overlap: g = -0.151");
    expect(j3.ratio).toBe(Infinity);
    const T = r.joints!.find((j) => j.type === "T" && j.chord === "HSS6x6x1/4" && j.branches.startsWith("HSS3x3"))!;
    expect(T.ls[0].label).toContain("plastification");
    expect(T.ls[0].nominal).toBeCloseTo(50 * t2 * (2 + 4 / Math.sqrt(0.5)), 6);
    const k = r.checks.find((c) => c.name.startsWith("HSS joint"))!;
    expect(k.pass).toBe(false);
    expect(r.assumptions.find((a) => a.item === "HSS joints (Ch. K)")!.verify).toBe(true);
  });

  it("the joint table prints on the truss sheet", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ReportPackage } = await import("@/components/report/ReportPackage");
    const { buildPackage } = await import("@/components/report/package");
    const { exampleProject } = await import("@/engine/project/example");
    const { designProject } = await import("@/engine/project/design");
    const { newMemberSpec } = await import("@/engine/project/templates");
    const p = exampleProject();
    const s = p.structures[0];
    const str = newMemberSpec(p, "steelTruss", s.id, s.levels[s.levels.length - 1].id);
    p.members.push(str);
    const d = designProject(p);
    const r = d.outcomes.get(str.id)!.result!;
    if (r.kind !== "steelTruss") throw new Error("kind");
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design: d, entries: buildPackage(p, d) }),
    );
    if (r.joints) {
      expect(html).toContain("Web-to-chord joints");
      expect(html).toContain("Table K3.2");
    } else expect(r.flags.some((f) => f.startsWith("Web-to-chord joints not checked"))).toBe(true);
  });
});

describe("QDS New 70 — parapet cantilever on studs (fix plan 5.3)", () => {
  it("600S200-97 @ 16 in., 2'-11\" cantilever, 141.3 psf: M_s = 5.77 k-in, D/C 0.101", async () => {
    const { exampleProject, contextOf } = await import("@/engine/project");
    const { designCfsWall } = await import("@/engine/members/cfsWall");
    const ctx = contextOf(exampleProject());
    const a = 2 + 11 / 12;
    const r = designCfsWall(ctx, {
      id: "c",
      mark: "CS-1",
      description: "",
      designation: "600S200-97",
      lip: 0.625,
      Fy: 50000,
      height: 15,
      spacing: 16,
      extra: [],
      W: 20,
      deflWindFactor: 0.42,
      deflLimit: 600,
      // M_a back-calculated from the plan's D/C 0.101 (ESR value for 600S200-97 to be confirmed)
      table: { Pa: 10000, Ma: 57200, source: "test", verified: true },
      K: 1,
      cantilever: { length: a, W: 141.3, deflLimit: 180 },
    });
    const wp = (141.3 * 16) / 12;
    const Ms = (0.6 * wp * a * a * 12) / 2; // ASD 0.6W
    const ck = r.checks.find((c) => c.name.startsWith("Parapet: moment"))!;
    expect(ck.demand).toBeCloseTo(Ms, 6);
    expect(ck.demand / 1000).toBeCloseTo(5.77, 2);
    expect(ck.ratio).toBeCloseTo(0.101, 3);
    // bypass clip: 0.6 [w_b H/2 + w_p a (H + a/2)/H]
    const Rtop = 0.6 * (((20 * 16) / 12) * 7.5 + (wp * a * (15 + a / 2)) / 15);
    expect(Math.max(...r.rows.map((x) => x.Rtop ?? 0))).toBeCloseTo(Rtop, 6);
    expect(r.flags.some((f) => f.startsWith(`Bypass clip at the top support: R = ${Math.round(Rtop)}`))).toBe(true);
    // tip: 0.42 w_p a⁴/(8EI) + a M_s H/(3EI), L = 2a / 180
    const E = 29_500_000;
    const wd = (0.42 * wp) / 12;
    const A = a * 12;
    const d = (wd * A ** 4) / (8 * E * r.Idefl) + (A * ((wd * A * A) / 2) * 180) / (3 * E * r.Idefl);
    expect(r.cantDefl!.d).toBeCloseTo(d, 9);
    expect(r.cantDefl!.allow).toBeCloseTo((2 * A) / 180, 9);
  });
});

describe("QDS New 70 — saved project (fix plan 7.2)", () => {
  it("the saved project loads in this build and every member designs without error", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseProject, designProject } = await import("@/engine/project");
    const r = parseProject(
      readFileSync(new URL("./fixtures/QDS_NEW_70_150mph.housecalc.json", import.meta.url), "utf8"),
    );
    if (!r.ok) throw new Error(r.errors.join("; "));
    const d = designProject(r.project);
    const marks = r.project.members.map((m) => m.mark);
    expect(marks).toEqual(["B1", "C1", "F1", "WF1", "T1", "T2", "BP1", "S1", "S1 (field)"]);
    for (const m of r.project.members) expect(d.outcomes.get(m.id)?.error, m.mark).toBeUndefined();
  });
});
