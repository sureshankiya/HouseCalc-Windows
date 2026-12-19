/**
 * CX-# bolted steel connections (AISC 360-22 Chapter J), one module with sub-types:
 *
 *  - shearTab:   shear V; bolts (J3.6), bearing / tear-out on tab and supported member (J3.10),
 *                tab shear yield / rupture (J4.2), block shear on the tab (J4.3), tab weld (J2.4)
 *  - knifePlate: axial T / C through an HSS with through-bolts: bolts in double shear, bearing on the
 *                plate and on both HSS walls, plate tension yield / rupture (J4.1), block shear,
 *                Whitmore yield, plate compression (J4.4), weld
 *  - gusset:     brace force T / C: bolts, bearing on gusset and brace, block shear, Whitmore yield,
 *                gusset buckling on the Whitmore width (J4.4, K l_avg), gusset-to-frame weld
 *  - splice:     chord splice for the larger of tension and compression: bolts through splice
 *                plate(s), bearing on plates and chord, plate yield / rupture, block shear, compression
 *
 * Demand: entered forces by load type plus linked reactions (lb); shear tab takes |V|.
 */

import { combine } from "../core/combos";
import { getCycle } from "../core/codes";
import { fmt, fmtInFraction as fr } from "../core/fmt";
import { LOAD_TYPES, addLoads, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { steelGrade } from "../data/steel";
import {
  blockShear,
  boltBearing,
  boltShear,
  boltStresses,
  filletWeld,
  governingLS,
  netHole,
  plateCompression,
  shearRupture,
  shearYield,
  tensionRupture,
  tensionYield,
  whitmoreWidth,
  type BoltSpec,
  type LimitState,
} from "../design/connections";
import type { SteelMethod } from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import type { DesignContext, ExtraLoad, LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { steelCombos } from "./steel";
import type { MemberResultBase } from "./types";

export type ConnectionType = "shearTab" | "knifePlate" | "gusset" | "splice";

export interface ConnectionInput {
  id: string;
  mark: string;
  description: string;
  type: ConnectionType;
  method: SteelMethod;
  /** force by load type, lb: shear tab — shear; others — axial, + tension */
  F: LoadVector;
  /** linked reactions (point loads), added to F */
  extra: ExtraLoad[];
  /** bolt group: lines across the force × bolts per line along the force */
  bolts: BoltSpec & { nLines: number; nPerLine: number; s: number; sg: number };
  plate: {
    t: number;
    grade: string;
    /** plate width across the force (shear tab: depth h), in */
    w: number;
    /** end distance along the force, in */
    le: number;
    /** edge distance from the outer bolt line to the plate edge across the force, in */
    et: number;
    /** splice: plates (1 or 2, one each side) */
    n?: number;
    /** compression: unbraced length (gusset: l_avg), in, and K */
    l?: number;
    K?: number;
  };
  /** connected member ply: thickness, plies (knife plate in HSS: 2 walls), F_u, end distance */
  member: { name: string; t: number; plies: number; Fu: number; le: number };
  weld?: { w: number; L: number; FEXX: number; theta: number };
}

export interface ConnectionResult extends MemberResultBase, CalcSheetData {
  kind: "connection";
  input: ConnectionInput;
  limitStates: LimitState[];
}

const TITLES: Record<ConnectionType, string> = {
  shearTab: "Shear tab",
  knifePlate: "Knife plate with through-bolts",
  gusset: "Brace gusset",
  splice: "Chord splice",
};

export function designConnection(ctx: DesignContext, i: ConnectionInput): ConnectionResult {
  const m = i.method;
  const b = i.bolts;
  const pg = steelGrade(i.plate.grade);
  const cy = getCycle(ctx.cycleId);
  const F = { ...i.F };
  const lines: LoadLine[] = [];
  for (const e of i.extra) {
    if (e.kind !== "point") continue;
    F[e.type] += e.P ?? 0;
    lines.push({ type: e.type, label: e.label, expr: `${fmt(e.P ?? 0, 0)} lb`, value: e.P ?? 0, unit: "lb" });
  }
  for (const t of LOAD_TYPES)
    if (Math.abs(i.F[t]) > 1e-9)
      lines.push({ type: t, label: "Entered force", expr: `${fmt(i.F[t], 0)} lb`, value: i.F[t], unit: "lb" });
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(F[t]) > 1e-9) present[t] = true;
  const rows = steelCombos(ctx, m, present).map((c) => ({ c, P: combine(F, c) / 1000 }));
  const tens = rows.reduce((x, y) => (y.P > x.P ? y : x));
  const comp = rows.reduce((x, y) => (y.P < x.P ? y : x));
  const shear = i.type === "shearTab";
  const Pt = Math.max(0, tens.P);
  const Pc = Math.max(0, -comp.P);
  const D = Math.max(Pt, Pc);
  const Dcombo = (Pt >= Pc ? tens : comp).c.label;
  const n = b.nLines * b.nPerLine;
  const nPl = i.type === "splice" ? (i.plate.n ?? 2) : 1;
  const planes = i.type === "knifePlate" ? 2 : i.type === "splice" ? nPl : 1;
  const tp = i.plate.t * nPl;
  const dn = netHole(b.d);

  const ls: LimitState[] = [
    boltShear(b, n, planes, D, m),
    boltBearing(b.d, tp, pg.Fu, { nLines: b.nLines, nPerLine: b.nPerLine, s: b.s, le: i.plate.le }, D, m, "plate"),
    boltBearing(
      b.d,
      i.member.t * i.member.plies,
      i.member.Fu,
      { nLines: b.nLines, nPerLine: b.nPerLine, s: b.s, le: i.member.le },
      D,
      m,
      i.member.name,
    ),
  ];
  const bs = {
    t: tp,
    Fy: pg.Fy,
    Fu: pg.Fu,
    d: b.d,
    n: b.nPerLine,
    s: b.s,
    le: i.plate.le,
    lt: b.nLines > 1 ? (b.nLines - 1) * b.sg : i.plate.et,
    planes: (b.nLines > 1 ? 2 : 1) as 1 | 2,
    holesT: b.nLines > 1 ? b.nLines - 1 : 0.5,
  };
  if (shear) {
    // tab: vertical bolt line(s) along the depth h; shear on the gross / net vertical section
    ls.push(shearYield(i.plate.w * i.plate.t, pg.Fy, D, m, "tab gross section"));
    ls.push(shearRupture((i.plate.w - b.nPerLine * dn) * i.plate.t, pg.Fu, D, m, "tab net section"));
    ls.push(blockShear(bs, D, m, "tab"));
  } else {
    const Ag = i.plate.w * tp;
    const An = (i.plate.w - b.nLines * dn) * tp;
    const Ae = i.type === "splice" ? Math.min(An, 0.85 * Ag) : An;
    if (Pt > 0) {
      ls.push(tensionYield(Ag, pg.Fy, Pt, m, "plate"));
      ls.push(
        tensionRupture(
          Ae,
          pg.Fu,
          Pt,
          m,
          "plate",
          `A_n = (w − ${b.nLines} (d_h + 1/16)) t = (${fmt(i.plate.w, 3)} − ${b.nLines} × ${fmt(dn, 4)}) × ${fmt(tp, 4)} = ${fmt(An, 4)} in²${i.type === "splice" ? `; A_e = A_n ≤ 0.85 A_g = ${fmt(0.85 * Ag, 4)} in² (J4.1(b))` : ""}`,
        ),
      );
      ls.push(blockShear(bs, Pt, m, "plate"));
    }
    if (i.type !== "splice") {
      const lw = Math.min(i.plate.w, whitmoreWidth((b.nLines - 1) * b.sg, b.nPerLine, b.s));
      const wy = tensionYield(lw * tp, pg.Fy, D, m, "Whitmore section");
      wy.lines.unshift(
        `l_w = g + 2 (n − 1) s tan 30° ≤ w = ${fmt(lw, 3)} in (g = ${fmt((b.nLines - 1) * b.sg, 2)} in, n = ${b.nPerLine}, s = ${fmt(b.s, 2)} in)`,
      );
      ls.push(wy);
      if (Pc > 0)
        ls.push(
          plateCompression(lw, tp, i.plate.l ?? 0, i.plate.K ?? 0.65, pg.Fy, Pc, m, "plate on the Whitmore width"),
        );
    } else if (Pc > 0)
      ls.push(plateCompression(i.plate.w, tp, i.plate.l ?? 0, i.plate.K ?? 0.65, pg.Fy, Pc, m, "splice plate"));
  }
  if (i.weld) ls.push(filletWeld(i.weld.w, i.weld.L, i.weld.FEXX, i.weld.theta, D, m, "plate to support"));

  const checks: Check[] = ls.map((x) => ({
    name: `${x.label} (AISC ${x.ref})`,
    demand: x.demand,
    capacity: x.design,
    ratio: x.ratio,
    pass: x.ratio <= 1,
    combo: x.key.startsWith("pc-") ? comp.c.label : Dcombo,
    CD: 1,
    unit: "kip",
  }));
  const minSpacing = (8 / 3) * b.d;
  checks.push({
    name: "Bolt spacing ≥ 2⅔ d (AISC J3.3)",
    category: "detailing",
    demand: minSpacing,
    capacity: b.s,
    ratio: minSpacing / b.s,
    pass: b.s >= minSpacing,
    combo: "—",
    CD: 1,
    unit: "in",
  });
  const gls = governingLS(ls);
  const { label: boltLabel } = boltStresses(b);
  const boltTxt = b.group === "A307" ? "A307" : `${b.group === "A" ? "A325" : "A490"}-${b.threads}`;
  const plateTxt = `${nPl > 1 ? `(${nPl}) ` : ""}PL ${fr(i.plate.t)}″ × ${fr(i.plate.w)}″ ${pg.label}`;
  const callout = `${TITLES[i.type]}: ${plateTxt}, (${n}) ${fr(b.d)}″ ${boltTxt} bolts${b.nLines > 1 ? ` in ${b.nLines} lines` : ""} @ ${fr(b.s)}″${i.weld ? `, ${fr(i.weld.w)}″ fillet E${i.weld.FEXX}XX` : ""}`;
  const calc: CalcLine[] = [
    { head: "Connection", desc: "Type", expr: `${TITLES[i.type]} — ${i.description || i.mark}` },
    {
      desc: "Plate",
      expr: `${plateTxt} (F_y = ${pg.Fy} ksi, F_u = ${pg.Fu} ksi); l_e = ${fmt(i.plate.le, 2)} in, edge ${fmt(i.plate.et, 2)} in`,
    },
    {
      desc: "Bolts",
      expr: `(${n}) ${fmt(b.d, 3)} in. ${boltLabel}, ${planes === 1 ? "single" : "double"} shear, standard holes; ${b.nLines} line(s) × ${b.nPerLine} @ s = ${fmt(b.s, 2)} in${b.nLines > 1 ? `, gage ${fmt(b.sg, 2)} in` : ""}`,
    },
    {
      desc: "Connected member",
      expr: `${i.member.name}: t = ${fmt(i.member.t, 4)} in × ${i.member.plies} ply, F_u = ${fmt(i.member.Fu, 0)} ksi, l_e = ${fmt(i.member.le, 2)} in`,
    },
    {
      desc: shear ? "Shear" : "Axial force",
      expr: shear
        ? `V = ${fmt(D, 2)} k (${Dcombo})`
        : `T = ${fmt(Pt, 2)} k (${tens.c.label}); C = ${fmt(Pc, 2)} k (${comp.c.label})`,
    },
  ];
  for (const x of ls)
    x.lines.forEach((t, k) =>
      calc.push({
        head: k === 0 ? `${x.label} — AISC ${x.ref}` : undefined,
        desc: k === x.lines.length - 1 ? "Check" : "",
        expr: t,
        pass: k === x.lines.length - 1 ? x.ratio <= 1 : undefined,
      }),
    );
  const assumptions: AssumptionEntry[] = [
    fromDefault(
      "Bolts",
      "Bearing-type, snug-tightened, standard holes; deformation at the bolt holes a design consideration",
      "AISC 360 J3.10(a)",
      false,
    ),
  ];
  if (!shear && i.type !== "splice" && Pc > 0)
    assumptions.push(
      fromDefault(
        "Plate buckling",
        `K = ${fmt(i.plate.K ?? 0.65, 2)}, l = ${fmt(i.plate.l ?? 0, 2)} in on the Whitmore width (AISC Manual Part 9)`,
        "engineer",
        i.plate.K === undefined,
      ),
    );
  const flags: string[] = [];
  if (i.type === "knifePlate")
    flags.push("HSS wall local yielding / plastification at the slot (AISC 360 Ch. K) not checked — VERIFY");
  if (shear) flags.push("Eccentricity of the bolt line from the weld not included (bolts in a single vertical line)");
  return {
    id: i.id,
    mark: i.mark,
    kind: "connection",
    title: TITLES[i.type],
    callout,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines: lines,
    assumptions,
    flags,
    input: { ...i, F: addLoads(F, zeroLoads()) },
    limitStates: ls,
    sheetTitle: `${TITLES[i.type]} (${cy.aisc360} ${m})`,
    material: `${cy.aisc360} Ch. J; AISC Manual Parts 9, 10`,
    combos: m === "LRFD" ? `${cy.asce7} §2.3` : `${cy.asce7} §2.4`,
    calc,
    summary: [
      ["Connection", callout],
      [
        "Governing",
        `${gls.label} (${gls.ref}) — ${fmt(gls.demand, 2)} / ${fmt(gls.design, 2)} k = ${fmt(gls.ratio, 3)}`,
      ],
    ],
    limits: ["Concentric force on the bolt group; prying not applicable (bolts in shear only)."],
  };
}
