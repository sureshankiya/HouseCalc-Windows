import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type {
  ConcreteBeamSpec,
  ConcreteColumnSpec,
  ConcreteSlabSpec,
  MemberSpec,
  SlabOnGradeSpec,
} from "@/engine/project/schema";
import { projectSchema } from "@/engine/project/schema";
import { newMemberSpec, type NewMemberKind } from "@/engine/project/templates";

/** design one concrete member alone; every expected number below is worked by hand from the ACI 318-19 equations */
function design<T extends MemberSpec>(kind: NewMemberKind, patch: Partial<T>) {
  const p = newProject();
  const s = p.structures[0];
  const m = { ...newMemberSpec(p, kind, s.id, s.levels[0].id), ...patch } as MemberSpec;
  const q = projectSchema.parse({ ...p, members: [m] });
  const o = designProject(q).outcomes.get(m.id)!;
  if (!o.result) throw new Error(o.error);
  return o.result;
}
const check = (r: ReturnType<typeof design>, name: string) => {
  const c = r.checks.find((x) => x.name.startsWith(name));
  if (!c) throw new Error(`${name} not in ${r.checks.map((x) => x.name).join(" | ")}`);
  return c;
};

describe("concrete beam (ACI 318-19)", () => {
  // 12 x 20, 20 ft simple span, wD = 1,000 plf (self weight off), wL = 800 plf, (3) #7 bottom, #3 stirrups at 8 in, f'c 4,000
  const r = design<ConcreteBeamSpec>("concreteBeam", {
    b: 12,
    h: 20,
    spans: [20],
    selfWeight: false,
    bottom: { size: "#7", count: 3 },
    stirrup: { size: "#3", end: 8, rest: 8 },
    extra: [
      { kind: "line", type: "D", label: "D", w: 1000 },
      { kind: "line", type: "L", label: "L", w: 800 },
    ],
  });
  it("flexure", () => {
    // wu = 1.2 x 1000 + 1.6 x 800 = 2,480 plf; Mu = wu L² / 8 = 124,000 lb-ft
    const c = check(r, "Flexure, positive");
    expect(c.demand).toBeCloseTo(124000, -1);
    // d = 20 - 1.5 - 0.375 - 0.4375 = 17.6875; a = 1.80 x 60000 / (0.85 x 4000 x 12) = 2.647; φMn = 0.9 x 108,000 x (d - a/2) / 12
    expect(c.capacity).toBeCloseTo((0.9 * 108000 * (17.6875 - 2.6471 / 2)) / 12, -1);
    expect(check(r, "Minimum steel, positive").demand).toBeCloseTo((200 * 12 * 17.6875) / 60000, 3);
  });
  it("shear at d from the face, stirrup limits", () => {
    const c = check(r, "Shear with stirrups");
    // support 12 in wide: x = 0.5 + 17.6875 / 12 = 1.974 ft; Vu = 2480 x (10 - 1.974)
    expect(c.demand).toBeCloseTo(2480 * (10 - 0.5 - 17.6875 / 12), -1);
    const Vc = 2 * Math.sqrt(4000) * 12 * 17.6875;
    const Vs = (0.22 * 60000 * 17.6875) / 8;
    expect(c.capacity).toBeCloseTo(0.75 * (Vc + Vs), 0);
    expect(check(r, "Stirrup spacing, end").capacity).toBeCloseTo(17.6875 / 2, 3);
  });
  it("deflection with the effective inertia of 24.2.3.5", () => {
    const E = 57000 * Math.sqrt(4000);
    const n = 29e6 / E;
    const d = 17.6875;
    const rn = (n * 1.8) / (12 * d);
    const k = Math.sqrt(2 * rn + rn * rn) - rn;
    const Icr = (12 * (k * d) ** 3) / 3 + n * 1.8 * (d - k * d) ** 2;
    const Ig = (12 * 20 ** 3) / 12;
    const Mcr = (7.5 * Math.sqrt(4000) * Ig) / 10 / 12;
    const Ie = (M: number) => Icr / (1 - ((2 * Mcr) / (3 * M)) ** 2 * (1 - Icr / Ig));
    const delta = (w: number, I: number) => (5 * (w / 12) * 240 ** 4) / (384 * E * I);
    const dD = delta(1000, Ie(50000));
    const dT = delta(1800, Ie(90000));
    expect(check(r, "Deflection, immediate").demand).toBeCloseTo(dT - dD, 3);
    expect(check(r, "Deflection, long-term").demand).toBeCloseTo(2 * (dD + 0.25 * (dT - dD)) + (dT - dD), 3);
  });
  it("reactions go on by load type", () => {
    expect(r.reactions.map((x) => [Math.round(x.byType.D), Math.round(x.byType.L)])).toEqual([
      [10000, 8000],
      [10000, 8000],
    ]);
  });
  it("a second layer of bars lowers d; light steel, wide stirrups and a short section fail", () => {
    const two = design<ConcreteBeamSpec>("concreteBeam", { b: 12, h: 20, bottom: { size: "#8", count: 6 } });
    expect(two.kind === "concreteBeam" && two.layers.bottom).toBe(2);
    const bad = design<ConcreteBeamSpec>("concreteBeam", {
      b: 24,
      h: 24,
      bottom: { size: "#4", count: 2 },
      stirrup: { size: "#3", end: 16, rest: 16 },
      extra: [{ kind: "line", type: "L", label: "L", w: 3000 }],
    });
    expect(check(bad, "Flexure, positive").pass).toBe(false);
    expect(check(bad, "Stirrup spacing, end").pass).toBe(false);
  });
});

describe("concrete one-way slab", () => {
  it("two spans: moments per foot, thickness and temperature steel", () => {
    const r = design<ConcreteSlabSpec>("concreteSlab", { h: 6, spans: [12, 12], dead: { psf: 25 }, live: { psf: 40 } });
    // no patterned dead load: M- = 1.2 D L² / 8 + 1.6 L L² / 8 with both spans loaded
    expect(check(r, "Flexure, negative").demand).toBeCloseTo((1.2 * 100 + 1.6 * 40) * 18, 0);
    // #4 @ 12: As = 0.20, d = 6 - 0.75 - 0.25 = 5; a = 0.2941; φMn = 0.9 x 12000 x (5 - 0.147) / 12
    expect(check(r, "Flexure, negative").capacity).toBeCloseTo(
      (0.9 * 12000 * (5 - 12000 / (2 * 0.85 * 4000 * 12))) / 12,
      0,
    );
    expect(check(r, "Shrinkage").demand).toBeCloseTo(0.0018 * 12 * 6, 6);
    expect(r.pass).toBe(true);
    expect(r.reactions[1].perFoot?.D).toBeCloseTo(1.25 * 100 * 12, 0);
  });
});

describe("concrete column", () => {
  const load = (P: number) => [{ kind: "point" as const, type: "L" as const, label: "L", P }];
  it("axial strength, bearing and the least eccentricity", () => {
    const r = design<ConcreteColumnSpec>("concreteColumn", { extra: load(60000), selfWeight: false });
    const Ast = 4 * 0.44;
    expect(check(r, "Axial compression").capacity).toBeCloseTo(
      0.65 * 0.8 * (0.85 * 4000 * (144 - Ast) + 60000 * Ast),
      0,
    );
    expect(check(r, "Axial compression").demand).toBeCloseTo(96000, 0);
    if (r.kind !== "concreteColumn") throw new Error();
    // kl/r = 108 / 3.6 = 30 < 34: short; M2,min = Pu (0.6 + 0.03 x 12)
    const gov = r.rows.reduce((a, b) => (b.Pu > a.Pu ? b : a));
    expect(gov.x.slender).toBe(false);
    expect(gov.x.Mc).toBeCloseTo(96000 * 0.96, 0);
    expect(r.pass).toBe(true);
  });
  it("a balanced point by strain compatibility; a tall column is magnified", () => {
    const r = design<ConcreteColumnSpec>("concreteColumn", { height: 14, extra: load(60000), selfWeight: false });
    if (r.kind !== "concreteColumn") throw new Error();
    const gov = r.rows.reduce((a, b) => (b.Pu > a.Pu ? b : a));
    const Lu = 168;
    const E = 57000 * Math.sqrt(4000);
    const Pc = (Math.PI ** 2 * 0.4 * E * 1728) / Lu ** 2; // live load only: β_dns = 0
    expect(gov.x.delta).toBeCloseTo(1 / (1 - 96000 / (0.75 * Pc)), 3);
    // the curve holds the balanced point: c = 0.003 / (0.003 + fy/Es) x d
    const d = 12 - 1.5 - 0.375 - 0.375;
    const c = (0.003 / (0.003 + 60000 / 29e6)) * d;
    const a = 0.85 * c;
    const d1 = 12 - d;
    const f1 = Math.min(60000, (29e6 * 0.003 * (c - d1)) / c) - 0.85 * 4000;
    const Pn = 0.85 * 4000 * a * 12 + 0.88 * f1 - 0.88 * 60000;
    const Mn = 0.85 * 4000 * a * 12 * (6 - a / 2) + 0.88 * (f1 + 60000) * (6 - d1);
    const [P, M] = [(0.65 * Pn) / 1000, (0.65 * Mn) / 12000];
    const k = r.curve.x.findIndex((q, i) => i > 1 && q[1] <= P);
    const [m0, p0] = r.curve.x[k - 1];
    const [m1, p1] = r.curve.x[k];
    expect(m0 + ((m1 - m0) * (P - p0)) / (p1 - p0)).toBeCloseTo(M, 0);
  });
});

describe("slab on grade", () => {
  it("garage wheel load by Westergaard's interior stress", () => {
    const r = design<SlabOnGradeSpec>("slabOnGrade", {
      h: 4,
      wheel: { P: 3000, area: 20.25 },
      live: { use: "garage" },
    });
    const E = 57000 * Math.sqrt(3000);
    const l = ((E * 64) / (12 * (1 - 0.0225) * 100)) ** 0.25;
    const a = Math.sqrt(20.25 / Math.PI);
    const b = Math.sqrt(1.6 * a * a + 16) - 2.7;
    // the general form 3 (1 + ν) P / (2 π h²) (ln(l / b) + 0.6159) with ν = 0.15
    const f = ((3 * 1.15 * 4800) / (2 * Math.PI * 16)) * (Math.log(l / b) + 0.6159);
    expect(check(r, "Flexure under").demand / f).toBeCloseTo(1, 2);
    expect(check(r, "Flexure under").capacity).toBeCloseTo(3 * Math.sqrt(3000), 3);
  });
});
