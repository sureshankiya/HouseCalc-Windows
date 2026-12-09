/** BB — steel beam bearing plate on a concrete / CMU wall; values checked by hand. */
import { describe, expect, it } from "vitest";
import { zeroLoads } from "@/engine/core/loads";
import { defaultAssemblies } from "@/engine/loads/dead";
import type { DesignContext } from "@/engine/members";
import { designBeamBearing, type BeamBearingInput } from "@/engine/members/beamBearing";
import { designProject, newMemberSpec, newProject } from "@/engine/project";

const ctx: DesignContext = {
  cycleId: "IBC2021",
  liveBasis: "IBC",
  assemblies: defaultAssemblies(),
  roofLive: { L0: 20, reduce: false },
  snow: { pg: 0, Ce: 1, Ct: 1, Is: 1, slippery: false },
  Kcr: 1.0,
  SDS: 0.2,
};

const base = (): BeamBearingInput => ({
  id: "bb",
  mark: "BB-1",
  description: "",
  method: "LRFD",
  beam: "W8x18",
  beamGrade: "A992",
  R: { ...zeroLoads(), D: 3000, L: 4000 },
  H: zeroLoads(),
  plate: { N: 6, B: 8, tp: 0.5, grade: "A36-PL" },
  wall: { material: "concrete", t: 8, fm: 2000 },
  weld: { w: 0.1875, FEXX: 70 },
  fc: 2500,
  seismic: false,
});
const chk = (r: ReturnType<typeof designBeamBearing>, s: string) => r.checks.find((c) => c.name.includes(s))!;

describe("beam bearing plate (AISC 360 J8 / J10, Manual Part 14)", () => {
  const r = designBeamBearing(ctx, base());
  it("R_u = 1.2D + 1.6L = 10.0 kip", () => expect(chk(r, "Concrete bearing").demand).toBeCloseTo(10.0, 6));
  it("J8: φP_p = 0.65 × 0.85 × 2.5 × 48 × (8/6) = 88.4 kip", () =>
    expect(chk(r, "Concrete bearing").capacity).toBeCloseTo(0.65 * 0.85 * 2.5 * 48 * (8 / 6), 6));
  it("plate: n = 4 − 0.63 = 3.37 in, t_min = √(2.22 × 10 × 3.37² / (48 × 36)) = 0.382 in", () =>
    expect(chk(r, "Plate thickness").demand).toBeCloseTo(Math.sqrt((2.22 * 10 * 3.37 ** 2) / (48 * 36)), 6));
  it("J10.2: φR_n = 50 × 0.23 × (2.5 × 0.63 + 6) = 87.1 kip", () =>
    expect(chk(r, "yielding").capacity).toBeCloseTo(50 * 0.23 * (2.5 * 0.63 + 6), 6));
  it("J10.3 (l_b/d > 0.2, J10-5b): φR_n = 59.5 kip", () => expect(chk(r, "crippling").capacity).toBeCloseTo(59.5, 1));
  it("min fillet for t = 0.33 in is 3/16 in (Table J2.4)", () => expect(chk(r, "Minimum fillet").demand).toBe(0.1875));
  it("passes", () => expect(r.pass).toBe(true));

  it("CMU, ASD: 0.33 f'm A_br = 0.33 × 2.0 × 48 × 1.333 = 42.2 kip vs R_a = D + L = 7.0 kip", () => {
    const c = designBeamBearing(ctx, { ...base(), method: "ASD", wall: { material: "cmu", t: 8, fm: 2000 } });
    const b = chk(c, "Masonry bearing");
    expect(b.demand).toBeCloseTo(7.0, 6);
    expect(b.capacity).toBeCloseTo(0.33 * 2 * 48 * (8 / 6), 6);
  });

  it("wind uplift goes to the anchors (ACI 318 Ch. 17) and the welds", () => {
    const u = designBeamBearing(ctx, {
      ...base(),
      R: { ...zeroLoads(), D: 1000, W: -6000 },
      H: { ...zeroLoads(), W: 1500 },
      anchors: {
        d: 0.625,
        steel: 0,
        nx: 1,
        ny: 2,
        sx: 0,
        sy: 5,
        hef: 6,
        type: "headed",
        Abrg: 0.7,
        eh: 3,
        ha: 48,
        cracked: true,
        condition: "B",
      },
    });
    // 0.9D + 1.0W: N_ua = 6000 − 900 = 5100 lb
    expect(u.anchorResult).toBeDefined();
    expect(chk(u, "Anchorage").ratio).toBeGreaterThan(0);
    expect(chk(u, "fillet welds").demand).toBeCloseTo(Math.hypot(5.1, 1.5), 6);
  });

  it("rejects a plate longer than the wall is thick", () =>
    expect(() => designBeamBearing(ctx, { ...base(), plate: { N: 10, B: 8, tp: 0.5, grade: "A36-PL" } })).toThrow());

  it("takes the reaction of a linked steel beam in a project", () => {
    const p = newProject();
    const s = p.structures[0];
    const lv = s.levels[0];
    p.members.push(newMemberSpec(p, "steelBeam", s.id, lv.id));
    p.members.push(newMemberSpec(p, "beamBearing", s.id, lv.id));
    const d = designProject(p);
    const bb = [...d.outcomes.values()].find((o) => o.spec.kind === "beamBearing")!;
    expect(bb.error).toBeUndefined();
    expect(bb.result!.loadLines.some((l) => /from SB-/.test(l.label))).toBe(true);
  });
});

describe("criteria sheet materials", () => {
  it("lintel, sill anchorage and crawl space are not listed as wood members", async () => {
    const { materialsOf } = await import("@/components/sheets/PackageSheets");
    const p = newProject();
    const s = p.structures[0];
    const lv = s.levels[0];
    for (const k of ["lintel", "sillAnchor", "crawlSpace", "beamBearing"] as const)
      p.members.push(newMemberSpec(p, k, s.id, lv.id));
    const d = designProject(p);
    const mats = (k: string) => {
      const o = [...d.outcomes.values()].find((x) => x.spec.kind === k)!;
      expect(o.error).toBeUndefined();
      return materialsOf(o.result!, p.criteria.concrete);
    };
    expect(mats("lintel").map(([c]) => c)).toEqual(["Concrete"]);
    expect(mats("sillAnchor").map(([c]) => c)).toEqual(["Wood", "Concrete"]);
    expect(mats("crawlSpace")).toEqual([]);
    expect(mats("beamBearing").map(([c]) => c)).toEqual(["Structural steel", "Concrete", "Anchor rods"]);
    expect(mats("lintel")[0][1]).not.toMatch(/wood/i);
  });
});
