/** AISI S100 cold-formed steel section strength (fix plan 5.2) — closed-form and hand checks */
import { describe, expect, it } from "vitest";
import * as C from "@/engine/design/cfs";
import { ssmaSection } from "@/engine/members/cfsWall";

describe("thin-walled properties", () => {
  it("square-corner plain channel h = 6, b = 2, t = 0.1: centroid, shear centre, C_w, J", () => {
    const p = C.cfsProps({ type: "T", D: 6.1, B: 2.05, d: 0, t: 0.1, R: -0.05, theta: 90 });
    expect(p.A).toBeCloseTo(1.0, 9);
    expect(p.xc).toBeCloseTo(4 / 10, 9); // b²/(2b + h)
    expect(p.xo).toBeCloseTo(-(0.4 + (3 * 4) / (12 + 6)), 9); // e = 3b²/(6b + h) from the web
    expect(p.Cw).toBeCloseTo((0.1 * 8 * 36 * (6 + 12)) / (12 * 18), 9); // t b³ h² (3b + 2h)/(12(6b + h))
    expect(p.J).toBeCloseTo((10 * 0.1 ** 3) / 3, 12);
  });

  it("SSMA 350S162-54: rounded-corner gross A = 0.415 in², I_x = 0.804 in⁴ (as the existing stud calculation)", () => {
    const g = C.ssmaGeometry("350S162-54");
    const p = C.cfsProps(g);
    const old = ssmaSection("350S162-54", 0.5);
    expect(p.A).toBeCloseTo(old.A, 3);
    expect(p.Ix).toBeCloseTo(old.Ix, 3);
    expect(p.A).toBeCloseTo(0.415, 3);
    expect(p.Ix).toBeCloseTo(0.804, 3);
  });

  it("track depth is the inside dimension: 600T200-54 D = 6 + 2t", () => {
    expect(C.ssmaGeometry("600T200-54").D).toBeCloseTo(6 + 2 * 0.0566, 9);
    expect(C.SSMA_STUDS).toContain("600S162-54");
    expect(C.SSMA_TRACKS).toContain("600T125-54");
  });
});

describe("effective width and strengths", () => {
  it("flange with a simple lip (App. 1, 1.3) against the hand sequence", () => {
    const [wf, wl, t, f, D] = [1.175, 0.41, 0.0346, 33, 0.5];
    const e = C.flangeWithLip(wf, wl, t, f, 90, D);
    const E = 29500;
    const S = 1.28 * Math.sqrt(E / f);
    const wt = wf / t;
    const Ia = Math.min(399 * t ** 4 * (wt / S - 0.328) ** 3, t ** 4 * (115 * (wt / S) + 5));
    const RI = Math.min(1, (wl ** 3 * t) / 12 / Ia);
    const n = Math.max(1 / 3, 0.582 - wt / (4 * S));
    const k = Math.min(4, (D / wf <= 0.25 ? 3.57 : 4.82 - 5 * (D / wf)) * RI ** n + 0.43);
    const lam = (1.052 / Math.sqrt(k)) * wt * Math.sqrt(f / E);
    const b = lam <= 0.673 ? wf : ((1 - 0.22 / lam) / lam) * wf;
    expect(e.k).toBeCloseTo(k, 12);
    expect(e.b).toBeCloseTo(b, 12);
    expect(e.b).toBeLessThan(wf);
  });

  it("shear G2.1: 600S162-54, 50 ksi", () => {
    const g = C.ssmaGeometry("600S162-54");
    const v = C.shearCfs(g, 50);
    const h = 6 - 2 * (1.5 * 0.0566 + 0.0566);
    const ht = h / 0.0566;
    const a = Math.sqrt((29500 * 5.34) / 50);
    const Fv =
      ht <= a ? 30 : ht <= 1.51 * a ? (0.6 * Math.sqrt(29500 * 5.34 * 50)) / ht : (0.904 * 29500 * 5.34) / ht ** 2;
    expect(v.Vn).toBeCloseTo(Fv * h * 0.0566, 9);
  });

  it("600S162-54, 50 ksi: S_xe < S_x, M_a = M_nℓ/1.67, distortional by F4.1 from M_crd", () => {
    const g = C.ssmaGeometry("600S162-54");
    const a = C.cfsAllowable(g, 50);
    expect(a.Sxe).toBeLessThan(a.props.Sx);
    expect(a.Ma).toBeCloseTo((a.Sxe * 50 * 1000) / 1.67, 6);
    const d = a.dist!;
    const r = Math.sqrt(d.Mcrd / d.My);
    expect(d.Mnd).toBeCloseTo(d.ld <= 0.673 ? d.My : (1 - 0.22 * r) * r * d.My, 9);
    expect(a.Mad!).toBeLessThan(a.Ma);
    expect(d.Lcr).toBeGreaterThan(10);
    expect(d.Lcr).toBeLessThan(20);
  });

  it("stud wall with M_a and V_a blank uses the computed strengths and flags VERIFY", async () => {
    const { exampleProject, contextOf } = await import("@/engine/project");
    const { designCfsWall } = await import("@/engine/members/cfsWall");
    const r = designCfsWall(contextOf(exampleProject()), {
      id: "c",
      mark: "CS-1",
      description: "",
      designation: "600S162-54",
      lip: 0.5,
      Fy: 50000,
      height: 12,
      spacing: 16,
      extra: [],
      W: 30,
      deflWindFactor: 0.42,
      deflLimit: 360,
      table: { Pa: 3000, source: "test", verified: true },
      K: 1,
    });
    expect(r.Ma).toBeCloseTo(Math.min(r.computed.Ma, r.computed.Mad!), 9);
    expect(r.Va).toBeCloseTo(r.computed.Va, 9);
    expect(r.checks.some((c) => c.name.startsWith("Shear V / V_a (AISI S100"))).toBe(true);
    expect(r.assumptions.find((x) => x.item === "Section strength (AISI S100)")!.verify).toBe(true);
  });
});
