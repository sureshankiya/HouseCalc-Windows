/**
 * SCN-# steel connections (AISC 360 Ch. J, AISC Manual Parts 9, 10, 14; LRFD or ASD):
 *  - shearTab: single-plate shear connection, one vertical line of bolts, plate welded to
 *    the support with double fillet welds. Bolt group eccentricity e = a (bolt line to weld
 *    line) by the elastic method — conservative. Bolt shear, bearing / tearout on plate and
 *    beam web, plate shear yield / rupture, block shear, flexural yield (with shear
 *    interaction, Manual Eq. 10-5) and rupture, weld, detailing
 *  - moment: beam flanges CJP-welded to a W column flange (wind / ordinary systems), web on
 *    a shear tab. Flange force P_uf = M_u / (d − t_f); flange tension yielding; column flange
 *    local bending (J10.1), web local yielding (J10.2), web crippling (J10.3), panel zone
 *    shear (J10.6); required stiffener area where the column is inadequate
 *  - bearingPlate: beam end on a concrete wall / pier: concrete bearing (J8), plate
 *    thickness (Manual Part 14 cantilever n = B/2 − k), beam web yielding / crippling at the
 *    end (J10.2 / J10.3)
 * Shears come from point loads (links from the supported beam's reactions); moments are
 * entered by load type.
 */

import { getCycle } from "../core/codes";
import { combine } from "../core/combos";
import { fmt, fmtInFraction } from "../core/fmt";
import { LOAD_TYPES, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { E_STEEL, steelGrade, steelShape } from "../data/steel";
import { available, webLocalAtEnd, type SteelMethod } from "../design/steel";
import {
  BOLT_GRADES,
  blockShear,
  boltShear,
  boltBearing,
  concreteBearing,
  eccentricBoltLine,
  filletWeld,
  flangeLocalBending,
  holeDia,
  minEdge,
  minFillet,
  panelZoneShear,
  plateFlexure,
  shearRupture,
  shearYield,
  tensionYield,
  webCripplingInterior,
  webLocalYielding,
  type BoltGrade,
  type Limit,
} from "../design/steelConnection";
import { governingCheck, type Check } from "../design/wood";
import type { DesignContext, ExtraLoad, LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { steelCombos } from "./steel";
import type { MemberResultBase } from "./types";

export type SteelConnectionType = "shearTab" | "moment" | "bearingPlate";

export interface SteelConnectionInput {
  id: string;
  mark: string;
  description: string;
  type: SteelConnectionType;
  method: SteelMethod;
  beam: string;
  beamGrade: string;
  /** moment: W column */
  column?: string;
  columnGrade?: string;
  /** moment: beam frames within d of the column top (web yielding at the end) */
  atColumnTop?: boolean;
  /** shears (point loads, lb) by load type — links from the supported beam */
  extra: ExtraLoad[];
  /** moments by load type, lb-ft */
  moments: Array<{ type: LoadType; M: number; label: string }>;
  bolts: { d: number; grade: BoltGrade; n: number; s: number; Lev: number; Leh: number };
  plate: { t: number; grade: string; a: number };
  weld: { w: number; FEXX: number };
  /** bearing plate on concrete: N along the beam, B across, t, in; A2/A1 of the support */
  bearing?: { N: number; B: number; t: number; A2A1: number };
  /** concrete f'c, psi, and seismic design category (project criteria) */
  fc?: number;
  seismicSDC?: string;
}

export interface SteelConnectionResult extends MemberResultBase, CalcSheetData {
  kind: "steelConnection";
  input: SteelConnectionInput;
}

const TITLE: Record<SteelConnectionType, string> = {
  shearTab: "Single-plate shear connection",
  moment: "Welded beam-to-column moment connection",
  bearingPlate: "Beam bearing plate",
};

export function designSteelConnection(ctx: DesignContext, cn: SteelConnectionInput): SteelConnectionResult {
  const cy = getCycle(ctx.cycleId);
  const m = cn.method;
  const beam = steelShape(cn.beam);
  if (beam.family !== "W" && beam.family !== "C") throw new Error(`${cn.mark}: beam must be a W or C shape`);
  const bg = steelGrade(cn.beamGrade);

  // demands
  const V = zeroLoads();
  const Mv = zeroLoads();
  const loadLines: LoadLine[] = [];
  for (const e of cn.extra) {
    if (e.kind !== "point") throw new Error(`${e.label}: connections take point loads (beam reactions)`);
    V[e.type] += e.P ?? 0;
    loadLines.push({ type: e.type, label: e.label, expr: `${fmt(e.P ?? 0, 0)} lb`, value: e.P ?? 0, unit: "lb" });
  }
  for (const x of cn.moments) {
    Mv[x.type] += x.M;
    loadLines.push({ type: x.type, label: x.label, expr: `${fmt(x.M, 0)} lb-ft`, value: x.M, unit: "lb-ft" });
  }
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (V[t] || Mv[t]) present[t] = true;
  const combos = steelCombos(ctx, m, present);
  const gov = (v: LoadVector) =>
    combos.map((c) => ({ c: c.label, r: Math.abs(combine(v, c)) / 1000 })).reduce((a, x) => (x.r > a.r ? x : a));
  const Vu = gov(V);
  const Mu = gov(Mv); // kip-ft

  const calc: CalcLine[] = [];
  const checks: Check[] = [];
  const flags: string[] = [];
  const req = m === "LRFD" ? "R_u" : "R_a";
  const av = (l: Limit, k = 1) => available(l.Rn * k, l.f, m);
  const fText = (l: Limit) => (m === "LRFD" ? `φ = ${l.f.phi}` : `Ω = ${l.f.omega}`);
  const limit = (
    head: string | undefined,
    l: Limit,
    demand: number,
    combo: string,
    k = 1,
    kText = "",
    unit = "kip",
  ) => {
    const cap = av(l, k);
    calc.push({
      head,
      desc: `${l.name} (${l.ref})`,
      expr: `${l.expr}${kText}; ${m === "LRFD" ? "φR_n" : "R_n / Ω"} = ${fmt(cap, 2)} ${unit} (${fText(l)}) ≥ ${req} = ${fmt(demand, 2)} ${unit}`,
      pass: demand <= cap,
    });
    checks.push({
      name: `${l.name} (${l.ref})`,
      demand,
      capacity: cap,
      ratio: demand / cap,
      pass: demand <= cap,
      combo,
      CD: 1,
      unit,
    });
  };
  const detail = (
    desc: string,
    expr: string,
    ok: boolean,
    demand: number,
    capacity: number,
    unit: string,
    head?: string,
  ) => {
    calc.push({ head, desc, expr, pass: ok });
    checks.push({
      name: desc,
      category: "detailing",
      demand,
      capacity,
      ratio: capacity ? demand / capacity : 0,
      pass: ok,
      combo: "—",
      CD: 1,
      unit,
    });
  };

  calc.push(
    {
      head: "Members and materials",
      desc: "Beam",
      expr: `${beam.name} ${bg.label} (F_y = ${bg.Fy} ksi, F_u = ${bg.Fu} ksi): d = ${fmt(beam.d, 2)} in, t_w = ${fmt(beam.tw, 3)} in, b_f = ${fmt(beam.bf, 2)} in, t_f = ${fmt(beam.tf, 3)} in`,
    },
    {
      desc: "Required strength",
      expr: `${req} = ${fmt(Vu.r, 2)} kip (${Vu.c})${cn.type === "moment" ? `; M = ${fmt(Mu.r, 2)} kip-ft (${Mu.c})` : ""}; ${m === "LRFD" ? "LRFD, ASCE 7 §2.3" : "ASD, ASCE 7 §2.4"}`,
    },
  );

  const shearTab = () => {
    const b = cn.bolts;
    const pg = steelGrade(cn.plate.grade);
    const t = cn.plate.t;
    const dh = holeDia(b.d);
    const dn = dh + 1 / 16; // net-area hole width (B4.3)
    const Lp = 2 * b.Lev + (b.n - 1) * b.s;
    const ecc = eccentricBoltLine(b.n, b.s, cn.plate.a);
    calc.push(
      {
        head: "Single-plate connection — geometry",
        desc: "Bolts",
        expr: `${b.n} × ${fmt(b.d, 3)} in ${BOLT_GRADES[b.grade].label}, standard holes d_h = ${fmt(dh, 4)} in; s = ${fmt(b.s, 2)} in; L_ev = ${fmt(b.Lev, 2)} in; L_eh = ${fmt(b.Leh, 2)} in`,
      },
      {
        desc: "Plate",
        expr: `PL ${fmt(t, 4)} × ${fmt(Lp, 2)} in ${pg.label} (F_y = ${pg.Fy}, F_u = ${pg.Fu} ksi); a = ${fmt(cn.plate.a, 2)} in (weld to bolt line)`,
      },
      { desc: "Bolt group eccentricity", expr: ecc.expr },
    );
    const C = ecc.C;
    const ckText = ` × C ${fmt(C, 3)}`;
    limit("Bolts", boltShear(b.d, b.grade), Vu.r, Vu.c, C, ckText);
    const plEnd = boltBearing(b.d, t, pg.Fu, b.Lev - dh / 2);
    const plIn = boltBearing(b.d, t, pg.Fu, b.s - dh);
    limit(
      undefined,
      { ...(plEnd.Rn < plIn.Rn ? plEnd : plIn), name: "Bearing / tearout on plate" },
      Vu.r,
      Vu.c,
      C,
      ckText,
    );
    const web = boltBearing(b.d, beam.tw, bg.Fu, b.s - dh);
    limit(undefined, { ...web, name: "Bearing / tearout on beam web" }, Vu.r, Vu.c, C, ckText);
    const sy = shearYield(t * Lp, pg.Fy);
    limit("Plate", sy, Vu.r, Vu.c);
    limit(undefined, shearRupture(t * (Lp - b.n * dn), pg.Fu), Vu.r, Vu.c);
    const Agv = t * (Lp - b.Lev);
    limit(undefined, blockShear(Agv, Agv - t * (b.n - 0.5) * dn, t * (b.Leh - 0.5 * dn), pg.Fy, pg.Fu), Vu.r, Vu.c);
    const pf = plateFlexure(t, Lp, pg.Fy, pg.Fu, b.n, b.s, dn);
    const Mr = Vu.r * cn.plate.a;
    const Mc = av(pf.yield);
    const Vc = av(sy);
    const inter = (Vu.r / Vc) ** 2 + (Mr / Mc) ** 2;
    calc.push({
      desc: "Flexural yielding with shear (Manual Eq. 10-5)",
      expr: `M_r = ${req} a = ${fmt(Mr, 2)} kip-in; ${pf.yield.expr}; (V_r / V_c)² + (M_r / M_c)² = (${fmt(Vu.r, 2)} / ${fmt(Vc, 2)})² + (${fmt(Mr, 2)} / ${fmt(Mc, 2)})² = ${fmt(inter, 3)} ≤ 1.0`,
      pass: inter <= 1,
    });
    checks.push({
      name: "Plate flexural yielding + shear (Manual Eq. 10-5)",
      demand: inter,
      capacity: 1,
      ratio: inter,
      pass: inter <= 1,
      combo: Vu.c,
      CD: 1,
      unit: "",
    });
    limit(undefined, pf.rupture, Mr, Vu.c, 1, "", "kip-in");
    const wl = filletWeld(cn.weld.w, 2 * Lp, cn.weld.FEXX, 0);
    limit("Weld to support", { ...wl, name: "Double fillet weld" }, Vu.r, Vu.c);
    const eMin = minEdge(b.d);
    detail(
      "Edge distance ≥ Table J3.4",
      `L_ev = ${fmt(b.Lev, 2)} in, L_eh = ${fmt(b.Leh, 2)} in ≥ ${fmt(eMin, 3)} in`,
      Math.min(b.Lev, b.Leh) >= eMin,
      eMin,
      Math.min(b.Lev, b.Leh),
      "in",
      "Detailing",
    );
    detail(
      "Bolt spacing ≥ 2⅔ d (J3.3)",
      `s = ${fmt(b.s, 2)} in ≥ ${fmt((8 / 3) * b.d, 3)} in`,
      b.s >= (8 / 3) * b.d,
      (8 / 3) * b.d,
      b.s,
      "in",
    );
    detail(
      "Weld size: ≥ Table J2.4 and ≥ 5/8 t_p (Manual Part 10)",
      `w = ${fmt(cn.weld.w, 4)} in ≥ max(${fmt(minFillet(t), 4)}, ${fmt((5 / 8) * t, 4)}) in`,
      cn.weld.w >= Math.max(minFillet(t), (5 / 8) * t - 1e-9),
      Math.max(minFillet(t), (5 / 8) * t),
      cn.weld.w,
      "in",
    );
    detail(
      "Plate thickness ≤ d_b / 2 + 1/16 (rotation ductility, Manual Part 10)",
      `t_p = ${fmt(t, 4)} in ≤ ${fmt(b.d / 2 + 1 / 16, 4)} in`,
      t <= b.d / 2 + 1 / 16 + 1e-9,
      t,
      b.d / 2 + 1 / 16,
      "in",
    );
    if (cn.plate.a > 3.5)
      flags.push(
        "a > 3½ in: outside the conventional configuration (Manual Part 10) — extended configuration checks required",
      );
    return `PL ${fmtInFraction(t)} × ${fmtInFraction(Lp)} ${pg.label} w/ (${b.n}) ${fmtInFraction(b.d)} dia. ${b.grade} bolts in STD holes, ${fmtInFraction(cn.weld.w)} E${cn.weld.FEXX}XX fillet both sides`;
  };

  let callout = "";
  if (cn.type === "shearTab") callout = shearTab();
  else if (cn.type === "moment") {
    if (!cn.column) throw new Error(`${cn.mark}: select the W column`);
    const col = steelShape(cn.column);
    if (col.family !== "W") throw new Error(`${cn.mark}: welded moment connection is checked on a W column only`);
    const cg = steelGrade(cn.columnGrade ?? "A992");
    const Puf = (Mu.r * 12) / (beam.d - beam.tf);
    calc.push(
      {
        head: "Moment connection — flange force",
        desc: "Column",
        expr: `${col.name} ${cg.label}: d_c = ${fmt(col.d, 2)} in, t_wc = ${fmt(col.tw, 3)} in, t_fc = ${fmt(col.tf, 3)} in, k = ${fmt(col.kdes, 3)} in`,
      },
      {
        desc: "Flange force",
        expr: `P_uf = M / (d − t_f) = ${fmt(Mu.r * 12, 1)} / (${fmt(beam.d, 2)} − ${fmt(beam.tf, 3)}) = ${fmt(Puf, 2)} kip`,
      },
    );
    limit(
      "Beam flange — CJP groove weld, matching filler (Table J2.5: base metal governs)",
      { ...tensionYield(beam.bf * beam.tf, bg.Fy), name: "Beam flange tensile yielding" },
      Puf,
      Mu.c,
    );
    const lb = beam.tf;
    const cand: Array<[Limit, boolean]> = [
      [flangeLocalBending(cg.Fy, col.tf), beam.bf >= 0.15 * col.bf],
      [webLocalYielding(cg.Fy, col.tw, col.kdes, lb, !!cn.atColumnTop), true],
      [webCripplingInterior(col.tw, col.tf, col.d, lb, cg.Fy, E_STEEL), true],
    ];
    let minAv = Infinity;
    cand.forEach(([l, applies], i) => {
      if (!applies) return;
      limit(i === 0 ? "Column — concentrated flange forces (J10)" : undefined, l, Puf, Mu.c);
      minAv = Math.min(minAv, av(l));
    });
    const pz = panelZoneShear(cg.Fy, col.d, col.tw);
    limit("Panel zone (one-sided connection; column story shear conservatively ignored)", pz, Puf, Mu.c);
    if (Puf > minAv) {
      const Ast = (Puf - minAv) / (m === "LRFD" ? 0.9 * 36 : 36 / 1.67);
      const tst = Math.max(beam.tf / 2, col.tw / 2);
      flags.push(
        `Column inadequate for the flange force: provide full-depth A36 stiffener pairs at both flanges, A_st ≥ ${fmt(Ast, 2)} in² (J10.8), t ≥ ${fmt(tst, 3)} in — detail and weld per J10.8`,
      );
    }
    if (Puf > av(pz)) flags.push("Panel zone shear exceeds the column web: doubler plate required (J10.6)");
    flags.push(
      ["D", "E", "F"].includes(cn.seismicSDC ?? "")
        ? `SDC ${cn.seismicSDC}: seismic moment frame — AISC 341 / AISC 358 prequalified connection required (not covered)`
        : "For wind or R = 3 systems not specifically detailed for seismic resistance; seismic moment frames per AISC 341 / 358",
    );
    const web = shearTab();
    callout = `CJP beam flanges to ${col.name} flange; web: ${web}`;
  } else {
    const bp = cn.bearing;
    if (!bp) throw new Error(`${cn.mark}: enter the bearing plate`);
    const pg = steelGrade(cn.plate.grade);
    const fcK = (cn.fc ?? 2500) / 1000;
    const A1 = bp.B * bp.N;
    limit("Bearing on concrete", concreteBearing(fcK, A1, bp.A2A1), Vu.r, Vu.c);
    const n = bp.B / 2 - beam.kdes;
    const f = m === "LRFD" ? 0.9 * pg.Fy : pg.Fy / 1.67;
    const treq = Math.sqrt((2 * Vu.r * n * n) / (f * bp.B * bp.N));
    calc.push({
      head: "Plate thickness (Manual Part 14)",
      desc: "Cantilever n = B / 2 − k_des",
      expr: `n = ${fmt(bp.B, 2)} / 2 − ${fmt(beam.kdes, 3)} = ${fmt(n, 3)} in; t_req = √(2 ${req} n² / (${m === "LRFD" ? "0.9" : "1/1.67 ×"} F_y B N)) = ${fmt(treq, 3)} in ≤ t = ${fmt(bp.t, 3)} in`,
      pass: treq <= bp.t,
    });
    checks.push({
      name: "Bearing plate thickness (Manual Part 14)",
      demand: treq,
      capacity: bp.t,
      ratio: treq / bp.t,
      pass: treq <= bp.t,
      combo: Vu.c,
      CD: 1,
      unit: "in",
    });
    const wl = webLocalAtEnd(beam, bg.Fy, E_STEEL, bp.N);
    limit(
      "Beam web at the end (J10.2, J10.3)",
      { name: "Web local yielding", Rn: wl.yielding, f: { phi: 1, omega: 1.5 }, expr: wl.yieldExpr, ref: "J10.2" },
      Vu.r,
      Vu.c,
    );
    limit(
      undefined,
      { name: "Web crippling", Rn: wl.crippling, f: { phi: 0.75, omega: 2 }, expr: wl.cripExpr, ref: "J10.3" },
      Vu.r,
      Vu.c,
    );
    callout = `PL ${fmtInFraction(bp.t)} × ${fmtInFraction(bp.B)} × ${fmtInFraction(bp.N)} ${pg.label} bearing plate`;
    flags.push(
      "Anchor the plate to the wall (headed studs / anchors) for uplift and lateral restraint per the details",
    );
  }

  const governing = governingCheck(checks);
  return {
    id: cn.id,
    mark: cn.mark,
    kind: "steelConnection",
    title: TITLE[cn.type],
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions: [],
    loadLines,
    assumptions: [
      fromDefault(
        "Bolts",
        "Snug-tightened bearing-type, standard holes; deformation at the bolt hole at service load a design consideration (J3.10(a))",
        "AISC 360 J3",
      ),
      fromDefault(
        "Welds",
        `E${cn.weld.FEXX}XX electrodes; fillet weld strength without the directional increase (θ = 0°)`,
        "AISC 360 J2.4",
      ),
    ],
    flags,
    input: cn,
    sheetTitle: `${TITLE[cn.type]} (${cy.aisc360}, ${m})`,
    material: `${cy.aisc360} Ch. J; AISC Steel Construction Manual Parts 9, 10, 14`,
    combos: m === "LRFD" ? `${cy.asce7} §2.3 strength combinations` : `${cy.asce7} §2.4 ASD combinations`,
    calc,
    summary: [
      ["Connection", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
    ],
    limits: ["Welding per AWS D1.1; CJP groove welds by a qualified welder with special inspection per IBC 1705.2."],
  };
}
