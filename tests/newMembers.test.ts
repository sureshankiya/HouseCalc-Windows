/** New analysis / design modules: hip & valley rafters, stair stringers, combined footings, steel. */
import { describe, expect, it } from "vitest";
import { defaultAssemblies } from "@/engine/loads/dead";
import type { DesignContext } from "@/engine/members";
import { designHipValley, type HipValleyInput } from "@/engine/members/hipValley";

export const ctx: DesignContext = {
  cycleId: "IBC2024",
  liveBasis: "IRC",
  assemblies: defaultAssemblies(),
  roofLive: { L0: 20, reduce: false },
  snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
  Kcr: 1.0,
  SDS: 0.2,
};

const hip: HipValleyInput = {
  id: "hv",
  mark: "HR-1",
  description: "",
  type: "hip",
  material: { kind: "scl", product: "LVL 2.0E", plies: 2, plyWidth: 1.75, d: 11.875 },
  rise: 6,
  run: 14,
  overhang: 0,
  dead: { psf: 15, basis: "horizontal" },
  roofLive: true,
  snow: false,
  deflection: { preset: "roof-no-ceiling" },
  bearing: [3, 3],
  luTop: 0,
  luBottom: 0,
};

describe("HR / VR — hip and valley rafters", () => {
  it("equal-pitch geometry and statics of the triangular jack load (hand check)", () => {
    const r = designHipValley(ctx, hip);
    expect(r.geom.planLength).toBeCloseTo(14 * Math.SQRT2, 6);
    expect(Math.tan((r.geom.thetaDeg * Math.PI) / 180)).toBeCloseTo(0.5 / Math.SQRT2, 6);
    // A = R² / 2 = 98 ft²; roof live 20 psf → 1960 lb, triangle rising to the ridge: 1/3 plate, 2/3 ridge
    const [plate, ridge] = r.reactions;
    expect(plate.byType.Lr + ridge.byType.Lr).toBeCloseTo(1960, 0);
    expect(ridge.byType.Lr / plate.byType.Lr).toBeCloseTo(2, 3);
    // simple-span moment of a triangular load: M = 2 W L / (9√3) = 0.1283 W L (plan length)
    const M = (2 * 1960 * r.geom.planLength) / (9 * Math.sqrt(3));
    expect(Math.max(...r.design.analysis.byType.Lr.M)).toBeCloseTo(M, -1);
  });
  it("valley reverses the triangle", () => {
    const r = designHipValley(ctx, { ...hip, type: "valley" });
    expect(r.reactions[0].byType.Lr / r.reactions[1].byType.Lr).toBeCloseTo(2, 3);
    expect(r.title).toBe("Valley rafter");
  });
  it("offers a larger member when the section fails", () => {
    const r = designHipValley(ctx, {
      ...hip,
      run: 10,
      material: { kind: "sawn", species: "DF-L", grade: "No.2", size: "2x8", plies: 1 },
    });
    expect(r.pass).toBe(false);
    expect(r.alternatives?.lightest).toBeTruthy();
  });
});

import { designStairStringer } from "@/engine/members/stairStringer";

describe("STR — stair stringer", () => {
  const base = {
    id: "st",
    mark: "STR-1",
    description: "",
    species: "DF-L" as const,
    grade: "No.2" as const,
    size: "2x12",
    cut: true,
    riser: 7.5,
    tread: 10,
    span: 10,
    width: 3,
    count: 3,
    dead: 10,
    deflection: { preset: "floor" as const },
    bearing: [3, 3] as [number, number],
    minThroat: 3.5,
  };
  it("throat depth, bending and shear on the effective section (hand check)", () => {
    const r = designStairStringer(ctx, base);
    // notch = R T / √(R² + T²) = 75 / 12.5 = 6.0 in → d_e = 11.25 − 6.0 = 5.25 in
    const de = 5.25;
    const S = (1.5 * de * de) / 6;
    const b = r.checks.find((c) => c.name.startsWith("Bending"))!;
    // interior stringer: 1.5 ft trib; D = 10 × 1.5 + self weight; L = 40 × 1.5 = 60 plf (IRC stairs)
    const sw = r.loadLines[1].value;
    const M = ((15 + sw + 60) * 100) / 8;
    expect(b.demand).toBeCloseTo((M * 12) / S, 1);
    // F_b' = 900 × 1.0 × 1.0 (C_F 2x12) × 1.15 (C_r)
    expect(b.capacity).toBeCloseTo(900 * 1.15, 1);
    expect(r.reactions[0].byType.L).toBeCloseTo(300, 6);
  });
  it("flags riser over the IRC limit", () => {
    const r = designStairStringer(ctx, { ...base, riser: 8.25 });
    expect(r.checks.find((c) => c.name.startsWith("Riser"))!.pass).toBe(false);
  });
});

import { designCombinedFooting, type CombinedFootingInput } from "@/engine/members/combinedFooting";

describe("CF / GB — combined footing and grade beam", () => {
  const cf: CombinedFootingInput = {
    id: "cf",
    mark: "CF-1",
    description: "",
    mode: "footing",
    L: 12,
    B: 4,
    bw: 12,
    h: 18,
    supports: [],
    columns: [
      { x: 1, c: 12 },
      { x: 11, c: 12 },
    ],
    bottom: { size: "#5", count: 5 },
    top: { size: "#6", count: 6 },
    transverse: { size: "#5", spacing: 12 },
    cover: 3,
    soilOver: 0,
    extra: [
      { kind: "point", type: "D", label: "C1 D", P: 20000, x: 1 },
      { kind: "point", type: "L", label: "C1 L", P: 10000, x: 1 },
      { kind: "point", type: "D", label: "C2 D", P: 20000, x: 11 },
      { kind: "point", type: "L", label: "C2 L", P: 10000, x: 11 },
    ],
    fc: 3000,
    fy: 60000,
    qa: 2000,
    qaSource: "IBC Table 1806.2",
    soilDensity: 110,
  };
  it("symmetric two-column footing: uniform pressure, hogging between columns (hand check)", () => {
    const r = designCombinedFooting(ctx, cf);
    // service D + L: (60 + 0.15 × 4 × 1.5 × 12) kip / 48 ft²
    const q = r.checks.find((c) => c.name.startsWith("Soil bearing"))!;
    expect(q.demand).toBeCloseTo((60000 + 150 * 4 * 1.5 * 12) / 48, 0);
    // 1.2D + 1.6L: 40 kip per column, w = 80 / 12 kip/ft; M(6) = w 6² / 2 − 40 × 5 = −80 kip-ft
    const top = r.checks.find((c) => c.name.startsWith("Flexure, top"))!;
    expect(top.demand).toBeCloseTo(80000, -2);
    const bot = r.checks.find((c) => c.name.startsWith("Flexure, bottom"))!;
    expect(bot.demand).toBeCloseTo(80000 / 12 / 2, -1);
  });
  it("grade beam on two piers: wL²/8 and pier reactions", () => {
    const r = designCombinedFooting(ctx, {
      ...cf,
      mode: "gradeBeam",
      L: 10,
      bw: 12,
      h: 24,
      supports: [0, 10],
      columns: [],
      transverse: undefined,
      stirrups: { size: "#3", legs: 2, spacing: 10 },
      extra: [{ kind: "line", type: "D", label: "Wall", w: 1000 }],
    });
    const bot = r.checks.find((c) => c.name.startsWith("Flexure, bottom"))!;
    expect(bot.demand).toBeCloseTo((1.4 * 1300 * 100) / 8, -1);
    expect(r.reactions[0].byType.D).toBeCloseTo(6500, 0);
  });
});

import { designSteelConnection, type SteelConnectionInput } from "@/engine/members/steelConnection";

describe("SCN — steel connections", () => {
  const tab: SteelConnectionInput = {
    id: "c",
    mark: "SCN-1",
    description: "",
    type: "shearTab",
    method: "LRFD",
    beam: "W12x26",
    beamGrade: "A992",
    extra: [
      { kind: "point", type: "D", label: "SB-1 D", P: 8000 },
      { kind: "point", type: "L", label: "SB-1 L", P: 8000 },
    ],
    moments: [],
    bolts: { d: 0.75, grade: "A325-N", n: 3, s: 3, Lev: 1.5, Leh: 1.5 },
    plate: { t: 0.375, grade: "A36-PL", a: 3 },
    weld: { w: 0.25, FEXX: 70 },
  };
  it("shear tab: eccentric bolt group (elastic), plate shear yield and rupture (hand check)", () => {
    const r = designSteelConnection(ctx, tab);
    const get = (s: string) => r.checks.find((c) => c.name.startsWith(s))!;
    // R_u = 1.2 × 8 + 1.6 × 8 = 22.4 kip; C = 1 / √((1/3)² + (3 × 3 / 18)²) = 1.664
    const C = 1 / Math.hypot(1 / 3, 0.5);
    expect(get("Bolt shear").demand).toBeCloseTo(22.4, 3);
    expect(get("Bolt shear").capacity).toBeCloseTo(0.75 * 54 * ((Math.PI * 0.75 ** 2) / 4) * C, 2);
    expect(get("Shear yielding").capacity).toBeCloseTo(0.6 * 36 * 0.375 * 9, 2);
    expect(get("Shear rupture").capacity).toBeCloseTo(0.75 * 0.6 * 58 * 0.375 * (9 - 3 * 0.875), 2);
    expect(r.pass).toBe(true);
  });
  it("moment connection: flange force M / (d − t_f) and column J10 checks", () => {
    const r = designSteelConnection(ctx, {
      ...tab,
      type: "moment",
      column: "W12x26",
      columnGrade: "A992",
      moments: [{ type: "W", M: 40000, label: "Wind" }],
    });
    const fl = r.checks.find((c) => c.name.startsWith("Beam flange tensile"))!;
    expect(fl.demand).toBeCloseTo((1.0 * 40 * 12) / (12.2 - 0.38), 1);
    expect(r.checks.some((c) => c.name.startsWith("Panel zone"))).toBe(true);
  });
});

import { designSteelBrace } from "@/engine/members/steelBrace";
import { compression } from "@/engine/design/steel";
import { steelShape } from "@/engine/data/steel";

describe("SBR — steel braces, struts and rods", () => {
  const base = {
    id: "b",
    mark: "SBR-1",
    description: "",
    method: "LRFD" as const,
    shape: "HSS4x4x1/4",
    grade: "A500C",
    L: 12,
    Kx: 1,
    Ky: 1,
    forces: [{ type: "W" as const, P: -20000, label: "Collector" }],
    U: 1,
    holes: 0,
  };
  it("compression uses Ch. E with L_c = K L; tension both D2 limits", () => {
    const r = designSteelBrace(ctx, {
      ...base,
      forces: [
        { type: "W", P: 20000, label: "T" },
        { type: "D", P: -2000, label: "C" },
      ],
    });
    const s = steelShape("HSS4x4x1/4");
    const ty = r.checks.find((c) => c.name.startsWith("Tensile yielding"))!;
    expect(ty.capacity).toBeCloseTo(0.9 * 50 * s.A, 3);
    // 1.0W + 0.9D: 20 − 1.8 = 18.2 kip
    expect(ty.demand).toBeCloseTo(18.2, 3);
    const c = r.checks.find((x) => x.name.startsWith("Compression ("))!;
    expect(c.capacity).toBeCloseTo(0.9 * compression(s, 50, 29000, 144, 144).Pn, 3);
    expect(c.demand).toBeCloseTo(1.4 * 2, 3);
  });
  it("threaded rod: 0.75 F_u A_b, tension only", () => {
    const r = designSteelBrace(ctx, {
      ...base,
      shape: "ROD",
      rod: { d: 0.75, Fu: 58 },
      forces: [{ type: "D", P: 5000, label: "Hanger" }],
    });
    expect(r.checks[0].capacity).toBeCloseTo(0.75 * 0.75 * 58 * ((Math.PI * 0.75 ** 2) / 4), 3);
    expect(r.pass).toBe(true);
  });
});

import { analyseFrame } from "@/engine/analysis/frame";
import { designSteelFrame, swayK, type SteelFrameInput } from "@/engine/members/steelFrame";

describe("2D frame solver — closed-form portal frames", () => {
  const h = 120;
  const L = 240;
  const Ic = 200;
  const Ib = 400;
  const pin: [boolean, boolean, boolean] = [true, true, false];
  const nodes = [
    { x: 0, y: 0, fix: pin },
    { x: 0, y: h },
    { x: L, y: h },
    { x: L, y: 0, fix: pin },
  ];
  const A = 1e6; // axially rigid, as the closed forms assume
  const elems = [
    { i: 0, j: 1, E: 29000, A, I: Ic },
    { i: 1, j: 2, E: 29000, A, I: Ib },
    { i: 3, j: 2, E: 29000, A, I: Ic },
  ];
  it("two-hinged portal, UDL on the beam: H = wL² / (4h(2k + 3)), k = I_b h / (I_c L)", () => {
    const w = -0.1;
    const r = analyseFrame(nodes, elems, { udl: [{ elem: 1, wy: w }] });
    const k = (Ib * h) / (Ic * L);
    expect(Math.abs(r.R[0][0])).toBeCloseTo((0.1 * L * L) / (4 * h * (2 * k + 3)), 3);
    expect(r.R[0][1]).toBeCloseTo((0.1 * L) / 2, 6);
    // midspan sagging moment = wL²/8 − H h
    const mid = r.elements[1].M[10];
    expect(mid).toBeCloseTo((0.1 * L * L) / 8 - Math.abs(r.R[0][0]) * h, 2);
  });
  it("two-hinged portal, lateral P at the beam: H = P/2 each, V = ± P h / L", () => {
    const r = analyseFrame(nodes, elems, { nodal: [{ node: 1, Fx: 10 }] });
    expect(r.R[0][0]).toBeCloseTo(-5, 6);
    expect(r.R[3][0]).toBeCloseTo(-5, 6);
    expect(Math.abs(r.R[0][1])).toBeCloseTo((10 * h) / L, 6);
  });
  it("sway alignment chart: G_A = G_B = 1.0 → K ≈ 1.32", () => {
    expect(swayK(1, 1)).toBeCloseTo(1.316, 2);
  });
});

describe("MF — steel moment frame", () => {
  const mf: SteelFrameInput = {
    id: "mf",
    mark: "MF-1",
    description: "",
    method: "LRFD",
    H: 9,
    L: 16,
    base: "fixed",
    column: "W8x31",
    columnGrade: "A992",
    beam: "W12x26",
    beamGrade: "A992",
    colLb: 9,
    beamLb: 16,
    extra: [
      { kind: "line", type: "D", label: "Wall + roof", w: 400 },
      { kind: "line", type: "L", label: "Floor", w: 300 },
    ],
    lateral: [{ type: "W", H: 4000, label: "Wind line 3" }],
    selfWeight: true,
    deflection: { preset: "floor" },
    windDrift: { factor: 0.6, limit: 400 },
    Cd: 3,
    Ie: 1,
  };
  it("designs the frame, both lateral directions, B2 ≥ 1, base reactions balance gravity", () => {
    const r = designSteelFrame(ctx, mf);
    const D = r.reactions[0].byType.D + r.reactions[1].byType.D;
    expect(D).toBeCloseTo(400 * 16 + 26 * 16 + 2 * 31 * 9, 0);
    expect(r.checks.some((c) => c.name.startsWith("Column combined"))).toBe(true);
    expect(r.checks.find((c) => c.name.startsWith("B2"))!.demand).toBeGreaterThanOrEqual(1);
    expect(r.checks.find((c) => c.name.startsWith("Wind drift"))).toBeTruthy();
  });
});

import { designProject, exampleProject, newMemberSpec, projectSchema } from "@/engine/project";

describe("new members in a project", () => {
  it("every new template validates, takes the right mark and designs without error", () => {
    const p = exampleProject();
    const s = p.structures[0];
    const lv = s.levels[0];
    const kinds = [
      "hipRafter",
      "valleyRafter",
      "stairStringer",
      "combinedFooting",
      "gradeBeam",
      "steelConnection",
      "steelBrace",
      "steelFrame",
    ] as const;
    for (const k of kinds) p.members.push(newMemberSpec(p, k, s.id, lv.id));
    expect(() => projectSchema.parse(p)).not.toThrow();
    const added = p.members.slice(-kinds.length);
    expect(added.map((m) => m.mark.replace(/-\d+$/, ""))).toEqual(["HR", "VR", "SS", "CF", "GB", "SCN", "SBR", "MF"]);
    const d = designProject(p);
    for (const m of added) {
      const o = d.outcomes.get(m.id)!;
      expect(o.error, `${m.mark}: ${o.error}`).toBeUndefined();
      expect(o.result?.checks.length).toBeGreaterThan(0);
    }
  });
});

describe("STR — load duration", () => {
  it("no roof live on a stair: every combination has C_D ≤ 1.0", () => {
    const r = designStairStringer(ctx, {
      id: "s",
      mark: "SS-1",
      description: "",
      species: "DF-L",
      grade: "No.2",
      size: "2x12",
      cut: true,
      riser: 7.5,
      tread: 10,
      span: 6,
      width: 3,
      count: 3,
      dead: 10,
      deflection: { preset: "floor" },
      bearing: [3, 3],
      minThroat: 3.5,
    });
    expect(r.calc.find((c) => c.desc === "Combinations")!.expr).not.toMatch(/1\.25/);
    expect(r.pass).toBe(true);
  });
});
