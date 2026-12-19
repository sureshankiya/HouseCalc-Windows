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
