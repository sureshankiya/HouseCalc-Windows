/**
 * BR-# tension-only single-angle brace bolted to a gusset (AISC 360-22).
 *
 *  - Force: entered by load type (lb, + tension) or the braced-bay tension T = V_bay L / b
 *    of a lateral line (W and E); compression ignored (tension-only system)
 *  - Angle: D2(a) yield F_y A_g; D2(b) rupture F_u A_e, A_n = A_g − (d_h + 1/16) t,
 *    U = larger of Table D3.1 case 2 (1 − x̄ / l) and case 8 (0.80 with ≥ 4 bolts, 0.60 with 3)
 *  - Slenderness L / r_z ≤ 300 (D1 user note); L halved when bolted at the crossing
 *  - Connection: bolt shear (J3.6), bearing / tear-out on angle and gusset (J3.10),
 *    block shear on the angle leg and the gusset (J4.3), Whitmore yield on the gusset (J4.1),
 *    optional gusset-to-frame fillet weld (J2.4)
 */

import { combine } from "../core/combos";
import { getCycle } from "../core/codes";
import { fmt, fmtInFraction as fr } from "../core/fmt";
import { LOAD_TYPES, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { angleShape, steelGrade } from "../data/steel";
import {
  blockShear,
  boltBearing,
  boltShear,
  boltStresses,
  filletWeld,
  governingLS,
  netHole,
  tensionRupture,
  tensionYield,
  whitmoreWidth,
  type BoltSpec,
  type LimitState,
} from "../design/connections";
import type { SteelMethod } from "../design/steel";
import { governingCheck, type Check } from "../design/wood";
import type { DesignContext, LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import { steelCombos } from "./steel";
import type { MemberResultBase } from "./types";

export interface AngleBraceInput {
  id: string;
  mark: string;
  description: string;
  shape: string;
  grade: string;
  method: SteelMethod;
  /** work-point length, ft */
  length: number;
  /** X-bracing bolted at the crossing: slenderness on half the length */
  crossing: boolean;
  /** leg bolted to the gusset */
  leg: "long" | "short";
  /** brace tension by load type, lb */
  T: LoadVector;
  /** printed source of T */
  source?: string;
  /** one line of bolts along the brace: n bolts @ s, end distance l_e, gage g from the heel (in.) */
  bolts: BoltSpec & { n: number; s: number; le: number; g: number };
  gusset: {
    t: number;
    grade: string;
    /** end distance on the gusset along the force, in */
    le: number;
    /** distance from the bolt line to the gusset edge across the force (block-shear tension plane), in */
    et: number;
    /** gusset-to-frame fillet weld (optional) */
    weld?: { w: number; L: number; FEXX: number; theta: number };
  };
}

export interface AngleBraceResult extends MemberResultBase, CalcSheetData {
  kind: "angleBrace";
  input: AngleBraceInput;
  Tu: number;
  combo: string;
  limitStates: LimitState[];
}

export function designAngleBrace(ctx: DesignContext, i: AngleBraceInput): AngleBraceResult {
  const a = angleShape(i.shape);
  const gr = steelGrade(i.grade);
  const gg = steelGrade(i.gusset.grade);
  const m = i.method;
  const b = i.bolts;
  if (b.n < 2) throw new Error(`${i.mark}: at least two bolts in the line (shear lag, Table D3.1)`);
  const legB = i.leg === "long" ? a.b1 : a.b2;
  const xbar = i.leg === "long" ? a.xbar : a.ybar;
  if (b.g >= legB) throw new Error(`${i.mark}: gage ${b.g} in. exceeds the ${legB} in. leg`);

  // demand: largest tension over the combinations
  const present: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(i.T[t]) > 1e-9) present[t] = true;
  const combos = steelCombos(ctx, m, present);
  const gov = combos.map((c) => ({ c, T: combine(i.T, c) / 1000 })).reduce((x, y) => (y.T > x.T ? y : x));
  const Tu = Math.max(0, gov.T);

  // angle
  const dn = netHole(b.d);
  const An = a.A - dn * a.t;
  const l = (b.n - 1) * b.s;
  const U2 = 1 - xbar / l;
  const U8 = b.n >= 4 ? 0.8 : b.n === 3 ? 0.6 : 0;
  const U = Math.max(U2, U8);
  const Ae = U * An;
  const { label: boltLabel } = boltStresses(b);
  const ls: LimitState[] = [
    tensionYield(a.A, gr.Fy, Tu, m, "angle gross section"),
    tensionRupture(
      Ae,
      gr.Fu,
      Tu,
      m,
      "angle net section",
      `A_n = A_g − (d_h + 1/16) t = ${fmt(a.A, 4)} − ${fmt(dn, 4)} × ${fmt(a.t, 4)} = ${fmt(An, 4)} in²; U = max(1 − x̄/l = 1 − ${fmt(xbar, 3)} / ${fmt(l, 2)} = ${fmt(U2, 3)} (case 2)${U8 ? `, ${U8} (case 8)` : ""}) = ${fmt(U, 3)}; A_e = U A_n = ${fmt(Ae, 4)} in²`,
    ),
    boltShear(b, b.n, 1, Tu, m),
    boltBearing(b.d, a.t, gr.Fu, { nLines: 1, nPerLine: b.n, s: b.s, le: b.le }, Tu, m, "angle"),
    boltBearing(b.d, i.gusset.t, gg.Fu, { nLines: 1, nPerLine: b.n, s: b.s, le: i.gusset.le }, Tu, m, "gusset"),
    blockShear(
      { t: a.t, Fy: gr.Fy, Fu: gr.Fu, d: b.d, n: b.n, s: b.s, le: b.le, lt: legB - b.g, planes: 1, holesT: 0.5 },
      Tu,
      m,
      "angle",
    ),
    blockShear(
      {
        t: i.gusset.t,
        Fy: gg.Fy,
        Fu: gg.Fu,
        d: b.d,
        n: b.n,
        s: b.s,
        le: i.gusset.le,
        lt: i.gusset.et,
        planes: 1,
        holesT: 0.5,
      },
      Tu,
      m,
      "gusset",
    ),
  ];
  const lw = whitmoreWidth(0, b.n, b.s);
  const wy = tensionYield(lw * i.gusset.t, gg.Fy, Tu, m, "gusset Whitmore section");
  wy.lines.unshift(`l_w = 2 (n − 1) s tan 30° = 2 × ${b.n - 1} × ${fmt(b.s, 2)} × 0.577 = ${fmt(lw, 3)} in`);
  ls.push(wy);
  if (i.gusset.weld) {
    const w = i.gusset.weld;
    ls.push(filletWeld(w.w, w.L, w.FEXX, w.theta, Tu, m, "gusset to frame"));
  }
  const Lsl = (i.crossing ? i.length / 2 : i.length) * 12;
  const SR = Lsl / a.rz;

  const checks: Check[] = ls.map((x) => ({
    name: `${x.label} (AISC ${x.ref})`,
    demand: x.demand,
    capacity: x.design,
    ratio: x.ratio,
    pass: x.ratio <= 1,
    combo: gov.c.label,
    CD: 1,
    unit: "kip",
  }));
  checks.push({
    name: `Slenderness L / r_z ≤ 300 (AISC D1 user note)${i.crossing ? ", L/2 at the crossing" : ""}`,
    category: "detailing",
    demand: SR,
    capacity: 300,
    ratio: SR / 300,
    pass: SR <= 300,
    combo: "—",
    CD: 1,
    unit: "",
  });
  const gls = governingLS(ls);
  const calc: CalcLine[] = [
    {
      head: "Member and connection",
      desc: "Angle",
      expr: `${a.name} ${gr.label} (F_y = ${gr.Fy} ksi, F_u = ${gr.Fu} ksi): A_g = ${fmt(a.A, 4)} in², x̄ = ${fmt(xbar, 3)} in (${i.leg} leg connected), r_z = ${fmt(a.rz, 3)} in`,
    },
    {
      desc: "Bolts",
      expr: `(${b.n}) ${fmt(b.d, 3)} in. ${boltLabel}, single shear, standard holes; s = ${fmt(b.s, 2)} in, l_e = ${fmt(b.le, 2)} in (angle), ${fmt(i.gusset.le, 2)} in (gusset), g = ${fmt(b.g, 2)} in`,
    },
    {
      desc: "Gusset",
      expr: `${fmt(i.gusset.t, 4)} in. ${gg.label} (F_y = ${gg.Fy} ksi, F_u = ${gg.Fu} ksi)`,
    },
    {
      desc: "Brace force",
      expr: `T_${m === "LRFD" ? "u" : "a"} = ${fmt(Tu, 2)} k (${gov.c.label})${i.source ? ` — ${i.source}` : ""}`,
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
  calc.push({
    head: "Slenderness — AISC D1",
    desc: "L / r_z",
    expr: `${fmt(Lsl, 1)} / ${fmt(a.rz, 3)} = ${fmt(SR, 0)} ≤ 300`,
    pass: SR <= 300,
  });
  const loadLines: LoadLine[] = LOAD_TYPES.filter((t) => Math.abs(i.T[t]) > 1e-9).map((t) => ({
    type: t,
    label: `Brace tension${i.source ? ` — ${i.source}` : ""}`,
    expr: "axial",
    value: i.T[t],
    unit: "lb",
  }));
  const assumptions: AssumptionEntry[] = [
    fromDefault("Section properties", `${a.name}: ${a.source}`, a.source, !a.checked),
    fromDefault("System", "Tension-only bracing: compression in the brace neglected", "engineer", true),
  ];
  const flags: string[] = [];
  if (present.E)
    flags.push(
      "Seismic brace force from the lateral line; system-specific requirements of AISC 341 (if applicable) not checked",
    );
  flags.push(
    "Whitmore width taken from the bolt group; confirm it fits within the gusset outline. Gusset compression (buckling) not checked — tension-only brace",
  );
  const cy = getCycle(ctx.cycleId);
  const boltTxt = b.group === "A307" ? "A307" : `${b.group === "A" ? "A325" : "A490"}-${b.threads}`;
  const callout = `${a.name} ${gr.label}, (${b.n}) ${fr(b.d)}″ ${boltTxt} bolts @ ${fr(b.s)}″ to ${fr(i.gusset.t)}″ gusset`;
  return {
    id: i.id,
    mark: i.mark,
    kind: "angleBrace",
    title: "Single-angle tension brace",
    callout,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines,
    assumptions,
    flags,
    input: i,
    Tu,
    combo: gov.c.label,
    limitStates: ls,
    sheetTitle: `Single-angle tension brace and gusset (${cy.aisc360} ${m})`,
    material: `${cy.aisc360} Ch. B, D, J; AISC Manual Part 9 (Whitmore section)`,
    combos: m === "LRFD" ? `${cy.asce7} §2.3` : `${cy.asce7} §2.4`,
    calc,
    summary: [
      ["Brace", callout],
      [
        "Governing",
        `${gls.label} (${gls.ref}) — ${fmt(gls.demand, 2)} / ${fmt(gls.design, 2)} k = ${fmt(gls.ratio, 3)}`,
      ],
    ],
    limits: [
      "Concentric work points; eccentricity of the single-angle connection accounted for by U (shear lag) only.",
      "Gusset free-edge buckling and frame-member local checks not included.",
    ],
  };
}
