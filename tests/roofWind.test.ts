import { describe, expect, it } from "vitest";
import { roofGCp, roofWind, type RoofShape, type RoofWindAt, type RoofZone } from "@/engine/loads/wind";
import type { Asce7Edition } from "@/engine/loads/snow";
import {
  contextOf,
  designProject,
  newMemberSpec,
  type MemberSpec,
  type NewMemberKind,
  type Project,
} from "@/engine/project";
import { packageChecks } from "@/components/report/package";
import { exampleProject } from "@/engine/project/example";
import { DEFAULT_HOUSE, houseWizard } from "@/engine/project/wizard";
import { passingSizes } from "@/lib/autosize";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const AREAS = [10, 20, 50, 100];
/** 0.6 q_h of the IRC tables: V = 130 mph, h = 30 ft, Exposure B, K_d 0.85 */
const Q = 0.6 * 0.00256 * 0.7 * 0.85 * 130 ** 2;

/** outward pressures printed in 2021 IRC (ASCE 7-16) and 2024 IRC (ASCE 7-22) Table R301.2.1(1), psf, A = 10 / 20 / 50 / 100 ft² */
const PUBLISHED: Array<[Asce7Edition, RoofShape, number, RoofZone[], number[]]> = [
  ["ASCE 7-16", "gable", 5, ["1"], [29.1, 27.1, 24.5, 22.6]],
  ["ASCE 7-16", "gable", 5, ["2"], [38.3, 35.9, 32.6, 30.1]],
  ["ASCE 7-16", "gable", 5, ["3"], [52.2, 47.2, 40.6, 35.6]],
  ["ASCE 7-16", "gable", 15, ["1", "2e"], [33.7, 33.7, 20.6, 10.5]],
  ["ASCE 7-16", "gable", 15, ["2n", "2r", "3e"], [49.2, 42.4, 33.5, 26.7]],
  ["ASCE 7-16", "gable", 15, ["3r"], [58.4, 50.1, 39.0, 30.6]],
  ["ASCE 7-16", "gable", 25, ["1", "2e"], [26.0, 26.0, 22.1, 19.0]],
  ["ASCE 7-16", "gable", 25, ["2n", "2r", "3e"], [41.4, 36.3, 29.5, 24.4]],
  ["ASCE 7-16", "gable", 25, ["3r"], [49.2, 41.4, 30.6, 30.6]],
  ["ASCE 7-16", "gable", 35, ["1", "2e", "2r"], [30.6, 26.0, 19.8, 15.1]],
  ["ASCE 7-16", "gable", 35, ["2n", "3r"], [33.7, 30.1, 25.4, 21.8]],
  ["ASCE 7-16", "gable", 35, ["3e"], [41.4, 36.8, 30.6, 26.0]],
  ["ASCE 7-16", "hip", 15, ["1"], [30.6, 30.6, 23.7, 18.2]],
  ["ASCE 7-16", "hip", 15, ["2r"], [39.9, 35.9, 30.7, 26.7]],
  ["ASCE 7-16", "hip", 15, ["2e", "3"], [43.0, 38.7, 32.9, 28.6]],
  ["ASCE 7-16", "hip", 25, ["1"], [24.4, 21.6, 17.9, 15.1]],
  ["ASCE 7-16", "hip", 25, ["2e", "2r", "3"], [33.7, 30.1, 25.4, 21.8]],
  ["ASCE 7-16", "hip", 45, ["1"], [26.0, 23.0, 19.2, 16.2]],
  // at 50 ft² the table already has the value the curve reaches at 55 ft² (ours: 16.0)
  ["ASCE 7-16", "hip", 45, ["2e"], [30.9, 24.4, NaN, 15.1]],
  ["ASCE 7-16", "hip", 45, ["2r"], [39.1, 32.8, 24.5, 18.2]],
  ["ASCE 7-16", "hip", 45, ["3"], [41.7, 31.4, 18.2, 18.2]],
  ["ASCE 7-22", "gable", 15, ["1"], [33.7, 29.0, 22.7, 18.0]],
  ["ASCE 7-22", "gable", 15, ["2"], [44.5, 38.4, 30.4, 24.3]],
  ["ASCE 7-22", "gable", 15, ["3"], [58.4, 50.1, 39.0, 30.6]],
  ["ASCE 7-22", "gable", 25, ["1"], [26.0, 23.5, 20.2, 17.7]],
  ["ASCE 7-22", "gable", 25, ["2"], [41.4, 35.4, 27.4, 21.3]],
  ["ASCE 7-22", "gable", 25, ["3"], [49.2, 41.7, 31.9, 24.4]],
  ["ASCE 7-22", "gable", 35, ["1"], [30.6, 26.0, 19.8, 15.1]],
  ["ASCE 7-22", "gable", 35, ["2"], [33.7, 30.1, 25.4, 21.8]],
  ["ASCE 7-22", "gable", 35, ["3"], [41.4, 36.1, 29.0, 23.6]],
  ["ASCE 7-22", "hip", 15, ["1"], [30.6, 27.0, 22.3, 18.7]],
  ["ASCE 7-22", "hip", 15, ["2"], [39.9, 35.9, 30.7, 26.8]],
  ["ASCE 7-22", "hip", 15, ["3"], [43.0, 38.7, 33.0, 28.7]],
  ["ASCE 7-22", "hip", 25, ["1"], [24.4, 21.6, 17.9, 15.1]],
  ["ASCE 7-22", "hip", 25, ["2", "3"], [33.7, 29.0, 22.9, 18.2]],
  ["ASCE 7-22", "hip", 45, ["1"], [26.0, 22.2, 17.3, NaN]],
  ["ASCE 7-22", "hip", 45, ["2"], [30.6, 26.0, NaN, 15.1]],
  ["ASCE 7-22", "hip", 45, ["3"], [NaN, NaN, NaN, 18.2]],
];
/** inward pressures of the same tables; ASCE 7-16 gable 20° to 27° left out: the figure itself starts at 2 ft², the table at 10 */
const INWARD: Array<[Asce7Edition, RoofShape, number, number[]]> = [
  ["ASCE 7-16", "gable", 5, [7.4, 7.0, 6.3, 5.9]],
  ["ASCE 7-16", "gable", 15, [11.3, 10.1, 8.6, 7.4]],
  ["ASCE 7-16", "gable", 35, [16.7, 14.8, 12.4, 10.5]],
  ["ASCE 7-16", "hip", 15, [13.6, 11.7, 9.3, 7.4]],
  ["ASCE 7-16", "hip", 45, [13.0, 11.3, 9.1, 7.4]],
  ["ASCE 7-22", "gable", 15, [12.1, 11.0, 9.6, 8.5]],
  ["ASCE 7-22", "gable", 35, [16.7, 15.3, 13.4, 11.9]],
  ["ASCE 7-22", "hip", 25, [13.6, 11.7, 9.3, 7.4]],
];

describe("roof C&C coefficients (ASCE 7 Fig. 30.3-2)", () => {
  it("give the pressures printed in the 2021 and 2024 IRC tables", () => {
    for (const [asce7, shape, theta, zones, p] of PUBLISHED)
      for (const zone of zones)
        AREAS.forEach((A, i) => {
          if (Number.isNaN(p[i])) return;
          const mine = Q * (0.18 - roofGCp(A, zone, theta, { asce7, shape }).neg);
          expect(Math.abs(mine - p[i]), `${asce7} ${shape} ${theta}° zone ${zone} A ${A}: ${mine}`).toBeLessThan(
            0.03 * p[i],
          );
        });
    for (const [asce7, shape, theta, p] of INWARD)
      AREAS.forEach((A, i) => {
        const mine = Q * (0.18 + roofGCp(A, "1", theta, { asce7, shape }).pos);
        expect(Math.abs(mine - p[i]), `${asce7} ${shape} ${theta}° A ${A}: ${mine}`).toBeLessThan(0.25);
      });
  });

  it("agree with a published gable-roof example, overhangs included (ASCE 7-16, θ = 23°, A = 50 ft²)", () => {
    const at = (zone: RoofZone) => roofGCp(50, zone, 23, { asce7: "ASCE 7-16", shape: "gable" });
    expect(at("1").pos).toBeCloseTo(0.37, 2);
    expect(at("2e").neg).toBeCloseTo(-1.26, 2);
    expect(at("2n").neg).toBeCloseTo(-1.73, 2);
    const oh = (w: RoofWindAt) =>
      roofWind({ qEff: 32.71, h: 60, a: 4, GCpi: 0 }, "ASCE 7-16", w, { thetaDeg: 23, A: 50, run: 14, overhang: 2 })
        .up[0];
    expect(oh("gable").GCp).toBeCloseTo(-1.93, 1);
    expect(oh("gable").p).toBeCloseTo(63.2, 0);
    expect(oh("gableEnd").GCp).toBeCloseTo(-2.47, 2);
  });

  it("agree with the ASCE 7-16 wind guide: overhang p = q_h [(GCp) − (GCpi)], θ = 14°, q_h = 19.4 psf", () => {
    const oh = (w: RoofWindAt, A: number) =>
      roofWind({ qEff: 19.4, h: 20, a: 4 }, "ASCE 7-16", w, { thetaDeg: 14, A, run: 20, overhang: 3 }).up[0].p;
    expect(oh("gable", 566)).toBeCloseTo(32.6, 1);
    expect(oh("gable", 10)).toBeCloseTo(52.0, 1);
    expect(oh("gableEnd", 10)).toBeCloseTo(83.0, 1);
  });

  it("agree with the ASCE 7-16 wind guide on one slope: θ = 14°, q_h = 19.4 psf, a = 4 ft (Table G7-10)", () => {
    const at = (w: RoofWindAt, A: number) =>
      roofWind({ qEff: 19.4, h: 20, a: 4 }, "ASCE 7-16", w, { thetaDeg: 14, A, run: 40, overhang: 7, mono: true });
    const p = (w: RoofWindAt, A: number) =>
      at(w, A).up.map((k) => [`${k.zone}${k.overhang ? " oh" : ""}`, +k.p.toFixed(1), k.x2]);
    // joist 2 (field) and joist 1 (side edge); the low edge strip, a wide, lies in the 7 ft overhang
    // the guide simplifies zone 2n of the overhang to 32.6; the zone 2n curve of the figure is kept here
    expect(p("gable", 566)).toEqual([
      ["2e oh", 32.6, 4],
      ["1 oh", 32.6, 7],
      ["1", 24.8, 39],
      ["2", 26.8, 47],
    ]);
    expect(p("gableEnd", 566)).toEqual([
      ["3e oh", 32.6, 4],
      ["2n oh", 42.3, 7],
      ["2", 26.8, 39],
      ["3", 42.3, 47],
    ]);
    const panel = Object.fromEntries([...p("gable", 10), ...p("gableEnd", 10)].map(([z, v]) => [z, v]));
    expect(panel).toMatchObject({ "1": 28.7, "2": 34.5, "3": 59.8, "1 oh": 52, "2e oh": 52, "3e oh": 83 });
    expect(19.4 * (at("gable", 10).down.GCp + 0.18)).toBeGreaterThan(11.3);
    expect(at("gable", 10).figure).toBe("ASCE 7-16 Fig. 30.3-5B, 30.3-2B");
    expect(at("gable", 566).down.GCp).toBeCloseTo(0.3, 6);
  });

  it("agree with a published 3° to 10° single-slope example (A = 10 ft², q_h = 51.1 psf)", () => {
    const g = (zone: RoofZone, A = 10) => roofGCp(A, zone, 4.76, { asce7: "ASCE 7-16", shape: "mono" });
    expect((["1", "2", "2'", "3", "3'"] as const).map((z) => g(z).neg)).toEqual([-1.1, -1.3, -1.6, -1.8, -2.6]);
    expect((["1", "2", "2'", "3", "3'"] as const).map((z) => g(z, 100).neg)).toEqual([-1.1, -1.2, -1.5, -1.2, -1.6]);
    expect(51.1 * (g("1").pos + 0.18)).toBeCloseTo(24.53, 2);
    expect(51.1 * (0.18 - g("1").neg)).toBeCloseTo(65.41, 2);
  });

  it("ASCE 7-22 overhang over 7°: the roof coefficient plus the adjacent wall's", () => {
    const w = roofWind({ qEff: 20, h: 20, a: 4 }, "ASCE 7-22", "gable", { thetaDeg: 25, A: 10, run: 14, overhang: 2 });
    expect(w.up[0].GCp).toBeCloseTo(-1.5 - 1.0, 6);
    expect(w.soffit).toBe(1);
  });
});

describe("zones met from the eave to the ridge", () => {
  const zones = (ed: Asce7Edition, at: RoofWindAt, thetaDeg: number, mono = false) =>
    roofWind({ qEff: 20, h: 20, a: 3 }, ed, at, { thetaDeg, A: 60, run: 40, overhang: 2, mono }).up.map((k) => k.zone);
  it("follow the figure of each edition", () => {
    expect(zones("ASCE 7-16", "gable", 18)).toEqual(["2e", "2e", "1", "2r"]);
    expect(zones("ASCE 7-16", "gableEnd", 18)).toEqual(["3e", "3e", "2n", "3r"]);
    expect(zones("ASCE 7-16", "hip", 25)).toEqual(["2e", "2e", "1", "2r"]);
    expect(zones("ASCE 7-22", "gable", 18)).toEqual(["1", "1", "2"]);
    expect(zones("ASCE 7-22", "gableEnd", 18)).toEqual(["2", "2", "3"]);
    expect(zones("ASCE 7-22", "gableEnd", 35)).toEqual(["3", "3", "2"]);
    expect(zones("ASCE 7-22", "hip", 18)).toEqual(["3", "3", "1", "2"]);
    // up to 7°: 0.6h = 12 ft edge zones; one slope has an edge at the high end too
    expect(zones("ASCE 7-22", "gable", 5)).toEqual(["2", "2", "1"]);
    expect(zones("ASCE 7-22", "gable", 2, true)).toEqual(["2", "2", "1", "2"]);
  });
  it("one slope: the zones of Fig. 30.3-5A and 5B, a = 3 ft at the low edge and 2a at the high edge", () => {
    for (const ed of ["ASCE 7-16", "ASCE 7-22"] as const) {
      expect(zones(ed, "gable", 5, true)).toEqual(["2", "2", "1", "2'"]);
      expect(zones(ed, "gableEnd", 5, true)).toEqual(["3", "3", "2'", "3'"]);
      expect(zones(ed, "gable", 14, true)).toEqual([ed === "ASCE 7-16" ? "2e" : "2", "2", "1", "2"]);
      expect(zones(ed, "gableEnd", 14, true)).toEqual([ed === "ASCE 7-16" ? "3e" : "2", "2", "3"]);
      // a hip setting left from another roof shape means the same position
      expect(zones(ed, "hipEnd", 14, true)).toEqual(zones(ed, "gableEnd", 14, true));
    }
    const at = (w: RoofWindAt, thetaDeg: number) =>
      roofWind({ qEff: 20, h: 20, a: 3 }, "ASCE 7-22", w, { thetaDeg, A: 60, run: 40, overhang: 0, mono: true }).up;
    expect(at("gable", 14).map((k) => k.x2)).toEqual([3, 34, 40]);
    expect(at("gable", 5).map((k) => k.x2)).toEqual([3, 34, 40]);
    expect(at("gableEnd", 5).map((k) => k.x2)).toEqual([6, 34, 40]);
    expect(at("gableEnd", 14).map((k) => k.x2)).toEqual([34, 40]);
  });
  it("cover the member without gaps and keep the 16 psf minimum", () => {
    const w = roofWind({ qEff: 4, h: 20, a: 3 }, "ASCE 7-22", "hipEnd", {
      thetaDeg: 30,
      A: 60,
      run: 11,
      overhang: 1.5,
    });
    expect(w.up[0].x1).toBe(0);
    expect(w.up[w.up.length - 1].x2).toBeCloseTo(12.5, 9);
    w.up.slice(1).forEach((k, i) => expect(k.x1).toBeCloseTo(w.up[i].x2, 9));
    expect(w.up.every((k) => k.p === 16)).toBe(true);
    expect(w.down.p).toBe(16);
  });
  it("refuse what the figures do not cover instead of guessing", () => {
    const f = (o: object) =>
      roofWind({ qEff: 20, h: 20, a: 3 }, "ASCE 7-22", "gable", { thetaDeg: 20, A: 60, run: 12, overhang: 1, ...o });
    expect(() => f({ thetaDeg: 50 })).toThrow(/45°/);
    expect(() => f({ mono: true, thetaDeg: 31 })).toThrow(/30° for a single-slope/);
    expect(() => f({ mono: true, thetaDeg: 30 })).not.toThrow();
    expect(() => f({ thetaDeg: 45 })).not.toThrow();
  });
});

describe("computed wind on rafters, trusses and their ties", () => {
  const project = (V: number, extra: Array<Partial<MemberSpec> & { kind: NewMemberKind }>): Project => {
    const p = exampleProject();
    p.criteria.wind.V = V;
    p.members = extra.map(
      ({ kind, ...m }, i) => ({ ...newMemberSpec(p, kind, "S1", "RF"), id: `t${i}`, ...m }) as MemberSpec,
    );
    return p;
  };
  const run = (p: Project, id = "t0") => {
    const o = designProject(p).outcomes.get(id)!;
    expect(o.error).toBeUndefined();
    return o.result!;
  };

  it("rafter: the plate and ridge uplift add up to the pressure over the plan, and follow the wind speed", () => {
    for (const ridge of ["beam", "board"] as const) {
      const at = (V: number) => {
        const p = project(V, [
          { kind: "rafter", windRoof: "gableEnd", ridge, rise: 6, run: 14, overhang: 2, spacing: 24 },
        ]);
        const site = contextOf(p).windCC!;
        const L = 14 / Math.cos(Math.atan(0.5));
        const w = roofWind(site, "ASCE 7-22", "gableEnd", {
          thetaDeg: (Math.atan(0.5) * 180) / Math.PI,
          A: (L * L) / 3,
          run: 14,
          overhang: 2,
        });
        const total = -2 * w.up.reduce((s, k) => s + k.p * (k.x2 - k.x1), 0);
        const r = run(p);
        expect(r.reactions[0].byType.W + r.reactions[1].byType.W).toBeCloseTo(total, 3);
        // a ridge board holds nothing up or down: the plate tie takes it all
        if (ridge === "board") expect(r.reactions[0].byType.W).toBeCloseTo(total, 3);
        return r;
      };
      const [slow, fast] = [at(110), at(150)];
      expect(fast.reactions[0].byType.W).toBeLessThan(1.7 * slow.reactions[0].byType.W);
      expect(fast.reactions[0].minNet).toBeLessThan(slow.reactions[0].minNet);
    }
  });

  it("rafter: the downward wind is checked too, and a ridge board under net uplift asks for a ridge strap", () => {
    const p = project(150, [{ kind: "rafter", windRoof: "gableEnd", ridge: "board", rise: 6, run: 14, overhang: 1 }]);
    const r = run(p);
    const D = r.reactions[0].byType.D;
    expect(r.reactions[0].maxDown).toBeGreaterThan(D);
    expect(r.loadLines.some((l) => /downward/.test(l.label) && l.value > 0)).toBe(true);
    // moment about the plate: T h = (0.6 W − 0.6 D) run / 2, for the pressures above the plate less the overhang
    const flag = r.flags.find((f) => /ridge strap/.test(f))!;
    if (r.kind !== "rafter") throw new Error("kind");
    const [w, d] = [r.design.reactions[1].maxByType.W, r.design.reactions[1].maxByType.D];
    const T = (-0.6 * (w + d)) / Math.sin(Math.atan(0.5));
    expect(Number(/for ([\d,]+) lb/.exec(flag)![1].replace(",", ""))).toBeCloseTo(T, -1);
  });

  it("the downward wind goes down the load path: rafter to beam to post to pad, and through a wall", () => {
    const load = (sourceId: string, kind: "line" | "point", support = 0, o = {}) => ({
      id: `k-${sourceId}-${support}`,
      sourceId,
      support,
      label: "",
      factor: 1,
      kind,
      ...o,
    });
    const build = (rafter: Partial<MemberSpec>) =>
      project(150, [
        { kind: "rafter", ridge: "beam", rise: 6, run: 14, overhang: 2, spacing: 24, ...rafter },
        { kind: "beam", spans: [12], area: [], walls: [], extra: [], links: [load("t0", "line")] },
        { kind: "post", links: [load("t1", "point")] },
        { kind: "pad", B: 3, L: 3, h: 12, links: [load("t2", "point")] },
        // the rafters stand on 6 of the wall's 16 ft
        { kind: "wall", length: 16, area: [], walls: [], extra: [], links: [load("t0", "line", 0, { x1: 0, x2: 6 })] },
        { kind: "footing", links: [load("t4", "line")] },
      ] as Array<Partial<MemberSpec> & { kind: NewMemberKind }>);
    const p = build({ windRoof: "gableEnd" });
    const [rafter, beam, post, pad, wall, strip] = ["t0", "t1", "t2", "t3", "t4", "t5"].map((id) => run(p, id));
    const w = rafter.reactions[0].Wdown!;
    expect(w.w).toBeCloseTo((w.P * 12) / 24, 3);
    expect(w.P).toBeGreaterThan(0);
    expect(beam.reactions[0].Wdown!.P).toBeCloseTo(6 * w.w!, 3);
    expect(post.reactions[0].Wdown!.P).toBeCloseTo(6 * w.w!, 3);
    // the uplift goes on as before, and the largest load down now has the wind in it
    for (const r of [beam, post]) {
      const { byType, maxDown, maxDownCombo, minNet } = r.reactions[0];
      expect(byType.W).toBeCloseTo(6 * rafter.reactions[0].perFoot!.W, 3);
      expect(minNet).toBeCloseTo(0.6 * byType.D + 0.6 * byType.W, 3);
      expect(maxDownCombo).toBe("D + 0.75L + 0.45W + 0.75Lr (W down)");
      expect(maxDown).toBeCloseTo(byType.D + 0.75 * byType.Lr + 0.45 * 6 * w.w!, 3);
    }
    const soil = (r: typeof pad) => r.checks.find((c) => /Soil bearing/.test(c.name))!;
    if (pad.kind !== "footing") throw new Error("kind");
    const { D, Lr } = pad.applied;
    expect(soil(pad).demand).toBeCloseTo((D + pad.weights.total + 0.75 * Lr + 0.45 * 6 * w.w!) / 9, 4);
    expect(pad.checks.some((c) => /Uplift/.test(c.name) && /^0\.6D \+ 0\.6W/.test(c.combo))).toBe(true);
    // the line load at the base of the wall is the one of its loaded stretch
    expect(wall.reactions[0].Wdown!.w).toBeCloseTo(w.w!, 3);
    expect(soil(strip).combo).toMatch(/0\.45W/);
    // a typed pressure has no downward side: nothing is designed twice
    const typed = build({ windRoof: undefined, windPressure: 20 });
    for (const id of ["t0", "t1", "t2", "t3", "t4", "t5"]) {
      const r = run(typed, id);
      expect(r.reactions.every((x) => !x.Wdown)).toBe(true);
      expect(r.checks.some((c) => /\(W (up|down)\)/.test(c.combo))).toBe(false);
    }
  });

  it("ledger and steel stud wall: the wind pushing down is part of their vertical load", () => {
    const wind = (W: number) => [
      { kind: "line", type: "D", label: "Roof", w: 100 },
      { kind: "line", type: "Lr", label: "Roof", w: 200 },
      ...(W ? [{ kind: "line", type: "W", label: "Roof wind", w: W }] : []),
    ];
    const at = (kind: NewMemberKind, W: number, o = {}) =>
      run(project(110, [{ kind, extra: wind(W), ...o } as Partial<MemberSpec> & { kind: NewMemberKind }]));
    for (const [kind, o] of [
      ["ledger", {}],
      ["cfsWall", { W: 0, height: 9 }],
    ] as const) {
      const [none, push, lift] = [0, 200, -200].map((W) => at(kind, W, o).reactions[0].maxDown);
      expect(push).toBeCloseTo(100 + 0.75 * 200 + 0.45 * 200, 6);
      expect(none).toBeCloseTo(300, 6);
      expect(lift).toBeCloseTo(300, 6);
    }
    // up at the ledger: 0.6 D + 0.6 W
    expect(at("ledger", -200).reactions[0].minNet).toBeCloseTo(0.6 * 100 - 0.6 * 200, 6);
  });

  it("a typed pressure keeps its value, and a blank one stays unchecked", () => {
    const typed = run(project(150, [{ kind: "rafter", ridge: "beam", windRoof: undefined, windPressure: -20 }]));
    expect(typed.loadLines.find((l) => l.type === "W")!.expr).toContain("-20");
    const blank = run(project(150, [{ kind: "rafter", ridge: "beam", windRoof: undefined, windPressure: undefined }]));
    expect(blank.loadLines.some((l) => l.type === "W")).toBe(false);
  });

  it("trusses: heel uplift equals the pressure over the plan; both directions reach the members", () => {
    const w = (p: Project, span: number, spacing: number, overhang: number, thetaDeg: number) => {
      const a = roofWind(contextOf(p).windCC!, "ASCE 7-22", "gableEnd", {
        thetaDeg,
        A: span * Math.max(spacing, span / 3),
        run: span / 2,
        overhang,
      });
      return { up: -spacing * a.up.reduce((s, k) => s + k.p * (k.x2 - k.x1), 0), down: a.down.p };
    };
    const p = project(140, [
      { kind: "woodTruss", windRoof: "gableEnd", span: 28, pitch: 4, overhang: 1.5, spacing: 24 },
      { kind: "steelTruss", windRoof: "gableEnd", span: 60, rise: 10, overhang: 2, spacing: 6 },
    ]);
    const wood = run(p, "t0");
    const e = w(p, 28, 2, 1.5, (Math.atan(4 / 12) * 180) / Math.PI);
    wood.reactions.forEach((r) => expect(r.byType.W).toBeCloseTo(e.up, 2));
    const steel = run(p, "t1");
    const s = w(p, 60, 6, 2, (Math.atan(10 / 30) * 180) / Math.PI);
    steel.reactions.forEach((r) => expect(r.byType.W).toBeCloseTo(s.up, 1));
    if (steel.kind !== "steelTruss" || wood.kind !== "woodTruss") throw new Error("kind");
    expect(steel.loads.Wd).toBeCloseTo(6 * s.down, 6);
    expect(wood.rows.some((r) => /W down/.test(r.Tcombo + r.Ccombo))).toBe(true);
  });

  it("wizard house: ties and straps down to the sill, stronger ones in a stronger wind", () => {
    const at = (V: number, exposure: "B" | "C", roof: "rafters" | "trusses") => {
      const base = exampleProject();
      base.criteria.wind = { ...base.criteria.wind, V, exposure };
      const p = houseWizard(base, { ...DEFAULT_HOUSE, stories: 2, roof });
      const d = designProject(p);
      expect([...d.outcomes.values()].filter((o) => !o.result?.pass).map((o) => o.error ?? o.spec.mark)).toEqual([]);
      expect(packageChecks(p, d).find((c) => /net uplift/i.test(c.text))!.ok).toBe(true);
      const path = p.members.find((m) => m.kind === "uplift")!;
      if (path.kind !== "uplift") throw new Error("kind");
      expect(path.levels).toHaveLength(3);
      return path.levels.map((l) => (l.connector.type === "hardware" ? l.connector.hardwareId : ""));
    };
    expect(at(110, "B", "trusses")[0]).toBe("H2.5A");
    expect(at(140, "C", "trusses")[0]).not.toBe("H2.5A");
    at(110, "B", "rafters");
  });

  it("the size tools see the same roof wind as the project (plan size and height kept)", () => {
    const p = twoStoryHouseProject();
    const r = p.members.find((m) => m.kind === "rafter")!;
    const now = designProject(p).outcomes.get(r.id)!.result!;
    const option = passingSizes(p, r, 20).find((o) => o.label.includes("2x8"))!;
    expect(option.ratio).toBeCloseTo(now.governing.ratio, 9);
  });

  it("the tie at the plate is checked for the computed uplift", () => {
    const p = project(150, [
      { kind: "rafter", windRoof: "gableEnd", ridge: "board", rise: 6, run: 14, spacing: 24 },
      { kind: "connector", hardwareId: "H2.5A", sourceId: "t0", support: 0 },
    ]);
    const [raf, tie] = [run(p, "t0"), run(p, "t1")];
    const up = tie.checks.find((c) => /uplift/i.test(c.name))!;
    expect(up.demand).toBeCloseTo(-raf.reactions[0].minNet, 0);
  });
});
