/**
 * SCN-# — steel simple shear connections (AISC 360-16 / 360-22, AISC Manual Part 10),
 * LRFD or ASD, beam uncoped:
 *
 *  - single-plate shear connection (shear tab) welded to the support, one vertical row of
 *    bolts through the beam web; bolt group eccentricity e = a (weld line to bolt line) by the
 *    elastic method (conservative relative to the instantaneous-center method)
 *  - all-bolted double-angle connection, bolts in double shear through the beam web and in
 *    single shear through the support
 *
 * Limit states: bolt shear (J3.6, Table J3.2), bolt bearing / tear-out (J3.10 of 360-16,
 * J3.11 of 360-22), shear yielding and rupture of the connecting elements (J4.2), block shear
 * (J4.3), plate flexure (Manual Part 10), fillet welds (J2.4) and the detailing limits of
 * J2.2 (Table J2.4), J3.3, J3.4 (Table J3.4) and the Manual's conventional configuration.
 */

import { combine } from "../core/combos";
import { getCycle } from "../core/codes";
import { fmt, fmtInFraction } from "../core/fmt";
import { LOAD_TYPES, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { steelGrade, steelShape } from "../data/steel";
import { available, factorText, type ResistanceFactor, type SteelMethod } from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import type { DesignContext } from "./common";
import { steelCombos } from "./steel";
import type { MemberResultBase } from "./types";
import type { CalcStep } from "./woodConnection";

export interface SteelConnectionInput {
  id: string;
  mark: string;
  description: string;
  type: "shearTab" | "doubleAngle";
  method: SteelMethod;
  beam: { shape: string; grade: string };
  /** supporting element the plate is welded to / the angles bolt to */
  supporting: { label: string; t: number; Fu: number };
  bolt: {
    d: number;
    group: "A307" | "A" | "B";
    threads: "N" | "X";
    n: number;
    s: number;
    /** vertical edge distance of the plate / angles, in */
    Lev: number;
    /** horizontal edge distance of the plate / angle web legs, in */
    Leh: number;
    /** bolt line to the end of the beam, in */
    LehBeam: number;
  };
  plate: { t: number; grade: string; /** weld line to bolt line, in */ a: number };
  weld: { w: number; FEXX: number };
  angle: { leg: number; t: number; grade: string; /** gage of the support leg bolts from the heel, in */ g: number };
  R: LoadVector;
  source: string;
}

export interface SteelConnectionResult extends MemberResultBase {
  kind: "steelConnection";
  input: SteelConnectionInput;
  Ru: number;
  combo: string;
  L: number;
  steps: CalcStep[];
}

const F = {
  bolt: { phi: 0.75, omega: 2.0 },
  bearing: { phi: 0.75, omega: 2.0 },
  shearYield: { phi: 1.0, omega: 1.5 },
  rupture: { phi: 0.75, omega: 2.0 },
  flexYield: { phi: 0.9, omega: 1.67 },
  weld: { phi: 0.75, omega: 2.0 },
} satisfies Record<string, ResistanceFactor>;

/** nominal bolt shear stress F_nv, ksi (AISC 360 Table J3.2) */
export function boltFnv(group: "A307" | "A" | "B", threads: "N" | "X") {
  if (group === "A307") return 27;
  return group === "A" ? (threads === "N" ? 54 : 68) : threads === "N" ? 68 : 84;
}
/** standard hole (Table J3.3) */
export const stdHole = (d: number) => d + (d >= 1 ? 0.125 : 1 / 16);
/** minimum edge distance from the center of a standard hole (Table J3.4), in */
export function minEdge(d: number) {
  const t: Array<[number, number]> = [
    [0.5, 0.75],
    [0.625, 0.875],
    [0.75, 1],
    [0.875, 1.125],
    [1, 1.25],
    [1.125, 1.5],
    [1.25, 1.625],
  ];
  return t.find(([dd]) => d <= dd + 1e-9)?.[1] ?? 1.25 * d;
}
/** minimum fillet weld size (Table J2.4) for the thinner part joined, in */
export function minFillet(t: number) {
  return t <= 0.25 ? 1 / 8 : t <= 0.5 ? 3 / 16 : t <= 0.75 ? 1 / 4 : 5 / 16;
}
/** bolt forces in one vertical row of n bolts at s under shear P at eccentricity e (elastic method) */
export function elasticRow(n: number, s: number, e: number, P: number) {
  const ys = Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * s);
  const Iy = ys.reduce((a, y) => a + y * y, 0);
  const ymax = ((n - 1) / 2) * s;
  const Rv = P / n;
  const Rm = Iy > 0 ? (P * e * ymax) / Iy : Infinity;
  const R = Math.hypot(Rv, Rm);
  return { Iy, ymax, Rv, Rm, R, C: P / R, ys };
}

export function designSteelConnection(ctx: DesignContext, c: SteelConnectionInput): SteelConnectionResult {
  const m = c.method;
  const ed = getCycle(ctx.cycleId).aisc360;
  const bearRef = ed === "AISC 360-22" ? "J3.11" : "J3.10";
  const beam = steelShape(c.beam.shape);
  const bg = steelGrade(c.beam.grade);
  const b = c.bolt;
  if (b.n < 2) throw new Error("At least two bolts in the row");
  const dh = stdHole(b.d);
  const dn = dh + 1 / 16; // hole width for net area (B4.3b)
  const L = 2 * b.Lev + (b.n - 1) * b.s;
  const Ab = (Math.PI * b.d * b.d) / 4;
  const Fnv = boltFnv(b.group, b.threads);
  const phiText = (f: ResistanceFactor) => factorText(f, m);
  const av = (Rn: number, f: ResistanceFactor) => available(Rn, f, m);
  const ratioWord = m === "LRFD" ? "φR_n" : "R_n/Ω";

  // demand
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(c.R[t]) > 1e-9) present[t] = true;
  const combos = steelCombos(ctx, m, present);
  let Ru = 0;
  let combo = combos[0]?.label ?? "—";
  for (const k of combos) {
    const v = Math.abs(combine(c.R, k)) / 1000;
    if (v > Ru) {
      Ru = v;
      combo = k.label;
    }
  }
  const steps: CalcStep[] = [];
  const checks: Check[] = [];
  const flags: string[] = [];
  const R = m === "LRFD" ? "R_u" : "R_a";
  steps.push({ head: "Demand" });
  steps.push({
    desc: "Beam end reaction",
    expr: `${R} = ${fmt(Ru, 2)} kip (${combo}; from ${c.source || "entered loads"})`,
  });

  const strength = (
    what: string,
    ref: string,
    demand: number,
    Rn: number,
    f: ResistanceFactor,
    expr: string,
    unit = "kip",
  ) => {
    const cap = av(Rn, f);
    const ratio = demand / cap;
    steps.push({
      desc: what,
      expr: `${expr}; ${ratioWord} = ${fmt(cap, 2)} ${unit} (${phiText(f)}) ${ratio <= 1 ? "≥" : "<"} ${fmt(demand, 2)} ${unit}`,
      pass: ratio <= 1,
    });
    checks.push({
      name: `${what} (AISC ${ref})`,
      demand,
      capacity: cap,
      ratio,
      pass: ratio <= 1,
      combo,
      CD: 1,
      unit,
    });
  };
  const detail = (what: string, ref: string, need: number, have: number, unit = "in", atMost = false) => {
    const ok = atMost ? have <= need + 1e-9 : have >= need - 1e-9;
    steps.push({
      desc: what,
      expr: `${fmt(have, 3)} ${unit} ${ok ? (atMost ? "≤" : "≥") : atMost ? ">" : "<"} ${fmt(need, 3)} ${unit}`,
      pass: ok,
    });
    checks.push({
      name: `${what} (${ref})`,
      category: "detailing",
      demand: atMost ? have : need,
      capacity: atMost ? need : have,
      ratio: atMost ? have / need : need / Math.max(have, 1e-6),
      pass: ok,
      combo: "—",
      CD: 1,
      unit,
    });
  };
  const bearing = (lc: number, t: number, Fu: number) => Math.min(1.2 * lc * t * Fu, 2.4 * b.d * t * Fu);
  const T = beam.d - 2 * beam.kdes;

  steps.push({ head: "Bolts" });
  steps.push({
    desc: "Bolt",
    expr: `${fmtInFraction(b.d)} in. ${b.group === "A307" ? "ASTM A307" : `ASTM F3125 Grade ${b.group === "A" ? "A325 (Group A)" : "A490 (Group B)"}`}, threads ${b.threads === "N" ? "included (N)" : "excluded (X)"}, standard holes d_h = ${fmt(dh, 4)} in; A_b = ${fmt(Ab, 4)} in²; F_nv = ${Fnv} ksi (Table J3.2); r_n = F_nv A_b = ${fmt(Fnv * Ab, 2)} kip`,
  });
  detail("Bolt spacing ≥ 2-2/3 d", "AISC 360 J3.3", (8 / 3) * b.d, b.s);
  detail("Vertical edge distance L_ev", "AISC 360 Table J3.4", minEdge(b.d), b.Lev);
  detail("Horizontal edge distance L_eh", "AISC 360 Table J3.4", minEdge(b.d), b.Leh);
  detail("Beam web: bolt line to beam end", "AISC 360 Table J3.4", minEdge(b.d), b.LehBeam);
  detail("Connection length L ≥ T/2", "AISC Manual Part 10", T / 2, L);
  detail("Connection length L ≤ T", "AISC Manual Part 10", T, L, "in", true);

  let callout: string;
  if (c.type === "shearTab") {
    const pg = steelGrade(c.plate.grade);
    const tp = c.plate.t;
    const e = c.plate.a;
    steps.push({ head: "Bolt group, eccentricity e = a (elastic method)" });
    const g = elasticRow(b.n, b.s, e, Ru);
    steps.push({
      desc: "Critical bolt force",
      expr: `Σy² = ${fmt(g.Iy, 2)} in²; R_v = ${R}/n = ${fmt(g.Rv, 2)} kip; R_m = ${R} e y_max/Σy² = ${fmt(Ru, 2)} × ${fmt(e, 2)} × ${fmt(g.ymax, 2)}/${fmt(g.Iy, 2)} = ${fmt(g.Rm, 2)} kip; r = √(R_v² + R_m²) = ${fmt(g.R, 2)} kip; C = ${fmt(g.C, 3)}`,
    });
    strength(
      "Bolt shear, single shear (critical bolt)",
      "360 J3.6",
      g.R,
      Fnv * Ab,
      F.bolt,
      `r_n = ${fmt(Fnv * Ab, 2)} kip`,
    );
    const lcEdge = b.Lev - dh / 2;
    const lcIn = b.s - dh;
    const rbPl = Math.min(bearing(lcEdge, tp, pg.Fu), bearing(lcIn, tp, pg.Fu));
    strength(
      "Bolt bearing / tear-out on the plate (critical bolt)",
      `360 ${bearRef}`,
      g.R,
      rbPl,
      F.bearing,
      `r_n = min(1.2 l_c t F_u, 2.4 d t F_u), l_c = ${fmt(lcEdge, 3)} (edge) / ${fmt(lcIn, 3)} in; t_p = ${fmt(tp, 3)} in → ${fmt(rbPl, 2)} kip`,
    );
    const rbWeb = bearing(lcIn, beam.tw, bg.Fu);
    strength(
      "Bolt bearing / tear-out on the beam web (critical bolt)",
      `360 ${bearRef}`,
      g.R,
      rbWeb,
      F.bearing,
      `t_w = ${fmt(beam.tw, 3)} in, F_u = ${bg.Fu} ksi, l_c = ${fmt(lcIn, 3)} in → ${fmt(rbWeb, 2)} kip`,
    );
    steps.push({ head: `Plate ${fmtInFraction(tp)} x ${fmtInFraction(L)} in. (${pg.label})` });
    const Vy = 0.6 * pg.Fy * L * tp;
    strength(
      "Plate shear yielding",
      "360 J4.2(a)",
      Ru,
      Vy,
      F.shearYield,
      `R_n = 0.6 F_y A_gv = 0.6 × ${pg.Fy} × ${fmt(L * tp, 3)} = ${fmt(Vy, 2)} kip`,
    );
    const Anv = (L - b.n * dn) * tp;
    strength(
      "Plate shear rupture",
      "360 J4.2(b)",
      Ru,
      0.6 * pg.Fu * Anv,
      F.rupture,
      `A_nv = ${fmt(Anv, 3)} in²; R_n = 0.6 F_u A_nv = ${fmt(0.6 * pg.Fu * Anv, 2)} kip`,
    );
    const Agv = (L - b.Lev) * tp;
    const Anvb = Agv - (b.n - 0.5) * dn * tp;
    const Ant = (b.Leh - 0.5 * dn) * tp;
    const Rbs = Math.min(0.6 * pg.Fu * Anvb, 0.6 * pg.Fy * Agv) + pg.Fu * Ant;
    strength(
      "Plate block shear (U_bs = 1.0)",
      "360 J4.3",
      Ru,
      Rbs,
      F.rupture,
      `A_gv = ${fmt(Agv, 3)}, A_nv = ${fmt(Anvb, 3)}, A_nt = ${fmt(Ant, 3)} in²; R_n = min(0.6 F_u A_nv, 0.6 F_y A_gv) + U_bs F_u A_nt = ${fmt(Rbs, 2)} kip`,
    );
    const Mr = Ru * e;
    const Zg = (tp * L * L) / 4;
    const Mc = av(pg.Fy * Zg, F.flexYield);
    const Vc = av(Vy, F.shearYield);
    const inter = (Ru / Vc) ** 2 + (Mr / Mc) ** 2;
    steps.push({
      desc: "Plate flexural yielding with shear",
      expr: `M_r = ${R} e = ${fmt(Mr, 2)} kip-in; Z = t L²/4 = ${fmt(Zg, 3)} in³; M_c = ${fmt(Mc, 1)} kip-in (${phiText(F.flexYield)}); (V_r/V_c)² + (M_r/M_c)² = ${fmt(inter, 3)} ≤ 1.0`,
      pass: inter <= 1,
    });
    checks.push({
      name: "Plate flexural yielding + shear interaction (AISC Manual Part 10, Eq. 10-5)",
      demand: inter,
      capacity: 1,
      ratio: inter,
      pass: inter <= 1,
      combo,
      CD: 1,
      unit: "",
    });
    const Zn = Zg - tp * dn * g.ys.reduce((a, y) => a + Math.abs(y), 0);
    strength(
      "Plate flexural rupture",
      "Manual Part 10",
      Mr,
      pg.Fu * Zn,
      F.rupture,
      `M_r = ${fmt(Mr, 2)} kip-in; Z_net = ${fmt(Zn, 3)} in³; M_n = F_u Z_net = ${fmt(pg.Fu * Zn, 1)} kip-in`,
      "kip-in",
    );
    steps.push({ head: `Weld: ${fmtInFraction(c.weld.w)} in. fillet both sides, E${c.weld.FEXX}XX` });
    const Rw = 0.6 * c.weld.FEXX * 0.707 * c.weld.w * 2 * L;
    strength(
      "Fillet welds, plate to support",
      "360 J2.4",
      Ru,
      Rw,
      F.weld,
      `R_n = 0.6 F_EXX (0.707 w)(2L) = ${fmt(Rw, 2)} kip`,
    );
    detail("Weld develops the plate: w ≥ 5/8 t_p", "AISC Manual Part 10", (5 / 8) * tp, c.weld.w);
    detail("Minimum fillet weld size", "AISC 360 Table J2.4", minFillet(Math.min(tp, c.supporting.t)), c.weld.w);
    detail("Conventional configuration: t_p ≤ d/2 + 1/16", "AISC Manual Part 10", b.d / 2 + 1 / 16, tp, "in", true);
    detail("Conventional configuration: a ≤ 3-1/2 in.", "AISC Manual Part 10", 3.5, e, "in", true);
    detail("Bolts per row 2 ≤ n ≤ 12", "AISC Manual Part 10", 12, b.n, "bolts", true);
    detail("Conventional configuration: plate L_eh ≥ 2d", "AISC Manual Part 10", 2 * b.d, b.Leh);
    detail("Conventional configuration: beam web L_eh ≥ 2d", "AISC Manual Part 10", 2 * b.d, b.LehBeam);
    callout = `PL ${fmtInFraction(tp)}" x ${fmtInFraction(L)}" ${pg.label} shear tab w/ (${b.n}) ${fmtInFraction(b.d)}" dia. ${b.group === "A307" ? "A307" : b.group === "A" ? "A325" : "A490"}-${b.threads} bolts @ ${fmt(b.s, 0)}" o.c.; ${fmtInFraction(c.weld.w)}" fillet weld both sides, E${c.weld.FEXX}XX`;
  } else {
    const ag = steelGrade(c.angle.grade);
    const ta = c.angle.t;
    steps.push({ head: "Beam web side: bolts in double shear" });
    const rv = Ru / b.n;
    strength(
      "Bolt shear, double shear",
      "360 J3.6",
      rv,
      2 * Fnv * Ab,
      F.bolt,
      `per bolt ${R}/n = ${fmt(rv, 2)} kip; r_n = 2 F_nv A_b = ${fmt(2 * Fnv * Ab, 2)} kip`,
    );
    const lcEdge = b.Lev - dh / 2;
    const lcIn = b.s - dh;
    const rbA = 2 * Math.min(bearing(lcEdge, ta, ag.Fu), bearing(lcIn, ta, ag.Fu));
    strength(
      "Bolt bearing / tear-out on the two angles",
      `360 ${bearRef}`,
      rv,
      rbA,
      F.bearing,
      `t = 2 × ${fmt(ta, 3)} in; l_c = ${fmt(lcEdge, 3)} / ${fmt(lcIn, 3)} in → ${fmt(rbA, 2)} kip`,
    );
    const rbWeb = bearing(lcIn, beam.tw, bg.Fu);
    strength(
      "Bolt bearing / tear-out on the beam web",
      `360 ${bearRef}`,
      rv,
      rbWeb,
      F.bearing,
      `t_w = ${fmt(beam.tw, 3)} in → ${fmt(rbWeb, 2)} kip`,
    );
    steps.push({ head: "Support side: bolts in single shear" });
    const rs = Ru / (2 * b.n);
    strength(
      "Bolt shear, single shear",
      "360 J3.6",
      rs,
      Fnv * Ab,
      F.bolt,
      `per bolt ${R}/2n = ${fmt(rs, 2)} kip; r_n = ${fmt(Fnv * Ab, 2)} kip`,
    );
    const rbA1 = Math.min(bearing(lcEdge, ta, ag.Fu), bearing(lcIn, ta, ag.Fu));
    strength(
      "Bolt bearing / tear-out on the angle",
      `360 ${bearRef}`,
      rs,
      rbA1,
      F.bearing,
      `t = ${fmt(ta, 3)} in → ${fmt(rbA1, 2)} kip`,
    );
    const rbS = bearing(lcIn, c.supporting.t, c.supporting.Fu);
    strength(
      `Bolt bearing on the support (${c.supporting.label})`,
      `360 ${bearRef}`,
      rs,
      rbS,
      F.bearing,
      `t = ${fmt(c.supporting.t, 3)} in, F_u = ${c.supporting.Fu} ksi → ${fmt(rbS, 2)} kip`,
    );
    steps.push({
      head: `Angles 2L${fmt(c.angle.leg, 1)}x${fmt(c.angle.leg, 1)}x${fmtInFraction(ta)} x ${fmtInFraction(L)} in. (${ag.label})`,
    });
    const Vy = 2 * 0.6 * ag.Fy * L * ta;
    strength("Angle shear yielding", "360 J4.2(a)", Ru, Vy, F.shearYield, `R_n = 2 × 0.6 F_y L t = ${fmt(Vy, 2)} kip`);
    const Anv = 2 * (L - b.n * dn) * ta;
    strength(
      "Angle shear rupture",
      "360 J4.2(b)",
      Ru,
      0.6 * ag.Fu * Anv,
      F.rupture,
      `A_nv = ${fmt(Anv, 3)} in²; R_n = 0.6 F_u A_nv = ${fmt(0.6 * ag.Fu * Anv, 2)} kip`,
    );
    for (const [leg, Le] of [
      ["web legs", b.Leh],
      ["support legs", c.angle.leg - c.angle.g],
    ] as const) {
      const Agv = 2 * (L - b.Lev) * ta;
      const Anvb = Agv - 2 * (b.n - 0.5) * dn * ta;
      const Ant = 2 * (Le - 0.5 * dn) * ta;
      const Rbs = Math.min(0.6 * ag.Fu * Anvb, 0.6 * ag.Fy * Agv) + ag.Fu * Ant;
      strength(
        `Angle block shear, ${leg} (U_bs = 1.0)`,
        "360 J4.3",
        Ru,
        Rbs,
        F.rupture,
        `L_eh = ${fmt(Le, 3)} in; A_gv = ${fmt(Agv, 3)}, A_nv = ${fmt(Anvb, 3)}, A_nt = ${fmt(Ant, 3)} in² → R_n = ${fmt(Rbs, 2)} kip`,
      );
    }
    detail("Support-leg edge distance (leg − gage)", "AISC 360 Table J3.4", minEdge(b.d), c.angle.leg - c.angle.g);
    callout = `2L${fmt(c.angle.leg, 1)}x${fmt(c.angle.leg, 1)}x${fmtInFraction(ta)} x ${fmtInFraction(L)}" ${ag.label} w/ (${b.n}) ${fmtInFraction(b.d)}" dia. bolts thru beam web & (${2 * b.n}) to support, ${b.group === "A307" ? "A307" : b.group === "A" ? "A325" : "A490"}-${b.threads} @ ${fmt(b.s, 0)}" o.c.`;
    flags.push(
      "Bolt-group eccentricity neglected (conventional double-angle practice, gages ≤ 3 in.) — verify for larger gages",
    );
  }
  flags.push(
    "Beam assumed uncoped at the connection: where coped, check coped-beam block shear and flexure (AISC Manual Part 9)",
  );
  flags.push(
    `Supporting member (${c.supporting.label}) checked for bolt bearing only; local web / flange strength of the support by the EOR`,
  );
  const assumptions: AssumptionEntry[] = [
    fromDefault(
      "Bolts",
      `snug-tightened, bearing-type, threads ${b.threads === "N" ? "included in" : "excluded from"} the shear plane`,
      "AISC 360 J3.1, Table J3.2",
    ),
    fromDefault(
      "Holes",
      `standard holes, d_h = ${fmtInFraction(dh)} in.; deformation at service load a design consideration (1.2 l_c t F_u ≤ 2.4 d t F_u)`,
      `AISC 360 ${bearRef}`,
    ),
    fromDefault("Beam", `${beam.name} ${bg.label} (F_y = ${bg.Fy} ksi, F_u = ${bg.Fu} ksi), uncoped`, "project input"),
  ];
  return {
    id: c.id,
    mark: c.mark,
    kind: "steelConnection",
    title: c.type === "shearTab" ? "Single-plate shear connection" : "All-bolted double-angle connection",
    callout,
    pass: checks.every((k) => k.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines: [],
    assumptions,
    flags,
    input: c,
    Ru,
    combo,
    L,
    steps,
  };
}
