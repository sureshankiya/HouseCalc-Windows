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

describe("stud top connections (fix plan 5.5)", () => {
  it("J4.3.1 screw shear: tilting for t₂/t₁ ≤ 1, interpolation between 1.0 and 2.5, bearing at ≥ 2.5", () => {
    const a = C.screwShear(0.0566, 0.0566, 0.19, 65, 65);
    expect(a.tilt).toBeCloseTo(1.6024, 3);
    expect(a.b1).toBeCloseTo(1.8873, 3);
    expect(a.Pns).toBeCloseTo(a.tilt, 9);
    expect(a.Pa).toBeCloseTo(1.6024 / 3, 3);
    expect(a.governs).toBe("tilting");
    const b = C.screwShear(0.0346, 0.0566, 0.19, 65, 45);
    expect(b.ratio).toBeCloseTo(1.636, 3);
    expect(b.Pns).toBeCloseTo(1.1093 + ((1.1537 - 1.1093) * (0.0566 / 0.0346 - 1)) / 1.5, 3);
    const c = C.screwShear(0.0346, 0.0866, 0.19, 65, 65);
    expect(c.Pns).toBeCloseTo(Math.min(c.b1, c.b2), 9);
    expect(C.screwShear(0.0566, 0.0566, 0.19, 65, 65, 1.2).Pa).toBeCloseTo(0.4, 9);
  });

  it("stud wall: top reaction against the deflection track, slip clip and screws", async () => {
    const { exampleProject, contextOf } = await import("@/engine/project");
    const { designCfsWall } = await import("@/engine/members/cfsWall");
    const base = {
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
    };
    const ctx = contextOf(exampleProject());
    const dt = designCfsWall(ctx, { ...base, top: { type: "deflectionTrack", trackPa: 100 } });
    expect(dt.top!.R).toBeCloseTo(0.6 * 40 * 6, 6);
    expect(dt.pass).toBe(false);
    expect(dt.flags.some((f) => f.startsWith("Deflection track alone cannot carry R = 144 lb"))).toBe(true);
    const none = designCfsWall(ctx, { ...base, top: { type: "deflectionTrack" } });
    expect(none.flags.some((f) => f.startsWith("Deflection track: enter the track-leg allowable"))).toBe(true);
    const sc = { n: 2, size: "No. 10", t1: 0.0566, Fu1: 65000, t2: 0.0566, Fu2: 65000, Pss: 1500 };
    const clip = designCfsWall(ctx, {
      ...base,
      top: { type: "slipClip", clip: { model: "SC-1", Pa: 500 }, screws: sc },
    });
    const scr = clip.checks.find((c) => c.name.startsWith("Top: (2) No. 10 screws"))!;
    expect(scr.capacity).toBeCloseTo((2 * 1500) / 3, 6); // P_ss = 1,500 lb < P_ns = 1,602 lb
    expect(scr.name).toContain("screw shear P_ss");
    expect(clip.checks.find((c) => c.name.startsWith("Top: slip clip SC-1"))!.ratio).toBeCloseTo(144 / 500, 6);
    expect(clip.pass).toBe(true);
  });
});

describe("stud top connection — sheet and markdown", () => {
  it("renders the J4.3 rows and round-trips", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ReportPackage } = await import("@/components/report/ReportPackage");
    const { buildPackage } = await import("@/components/report/package");
    const { designProject } = await import("@/engine/project/design");
    const { newMemberSpec } = await import("@/engine/project/templates");
    const { applyMarkdown, projectToMarkdown } = await import("@/engine/project/markdown");
    const { exampleProject, newProject } = await import("@/engine/project");
    const p = exampleProject();
    const s = p.structures[0];
    const m = newMemberSpec(p, "cfsWall", s.id, s.levels[0].id);
    if (m.kind !== "cfsWall") throw new Error("kind");
    m.W = 30;
    m.top = {
      type: "slipClip",
      clip: { model: "SC-1", Pa: 500 },
      source: "test",
      screws: { n: 2, size: "No. 10", t1: 0.0566, Fu1: 65000, t2: 0.0566, Fu2: 65000, Pss: 1500 },
    };
    p.members.push(m);
    const design = designProject(p);
    expect(design.outcomes.get(m.id)!.error).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(ReportPackage, { project: p, design, entries: buildPackage(p, design) }),
    );
    expect(html).toContain("Stud top connection — slip clip");
    expect(html).toContain("Screws (J4.3.1)");
    const r = applyMarkdown(newProject("blank"), projectToMarkdown(p), { mode: "new" });
    expect(r.ok && r.report.errors).toEqual([]);
    if (r.ok) {
      const back = r.project.members.find((x) => x.id === m.id);
      expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(m)));
    }
  });
});
