/**
 * STR-# stair stringers — sawn lumber, cut (notched) or solid with hangers / cleats.
 *
 *  - Geometry: riser R and tread T give θ = tan⁻¹(R / T); horizontal span L between
 *    the bottom bearing (slab / landing) and the top support (header / rim);
 *    sloped length L_s = L / cos θ
 *  - Cut stringer: throat depth (perpendicular to the slope) d_e = d − R T / √(R² + T²);
 *    the effective section b × d_e is used for bending, shear and stiffness
 *    (teeth ignored — conservative)
 *  - Loads on plan: tread / finish dead load, stair live load (IRC Table R301.5 /
 *    IBC Table 1607.1), stringer self weight; interior stringer tributary width
 *    = stair width / (n − 1)
 *  - Analysis along the slope, components perpendicular to the stringer:
 *    w⊥ = w cos² θ;  M = w⊥ L_s² / 8 = w L² / 8;  V = w⊥ L_s / 2
 *  - NDS ASD: F_b' = F_b C_D C_M C_t C_L C_F C_r (C_L = 1.0: compression edge braced
 *    by the treads), F_v' = F_v C_D, shear f_v = 3V / (2 b d_e), deflection
 *    Δ = 5 w⊥ L_s⁴ / (384 E' I_e) against the floor limits; bearing at each end
 *  - Riser / tread limits: IRC R311.7.5 or IBC 1011.5.2 (detailing)
 */

import { getCycle } from "../core/codes";
import { asdCombinations, combine, loadDurationFactor, relevantCombinations } from "../core/combos";
import { fmt } from "../core/fmt";
import { loadVector, zeroLoads, type LoadType } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { lumberData, type Grade, type Species } from "../data/sawn";
import { sawnDressed, woodDensity } from "../data/sections";
import { governingCheck, type Check } from "../design/wood";
import { liveLoad } from "../loads/live";
import { asce7Of, ndsOf, resolveDeflection, type DeflectionInput, type DesignContext, type LoadLine } from "./common";
import type { CalcLine, CalcSheetData } from "./sillAnchor";
import type { MemberReaction, MemberResultBase } from "./types";

export interface StairStringerInput {
  id: string;
  mark: string;
  description: string;
  species: Species;
  grade: Grade;
  size: string;
  /** cut (notched) stringer; false = solid stringer with tread hangers / cleats */
  cut: boolean;
  /** riser height and tread depth (run), in */
  riser: number;
  tread: number;
  /** horizontal span between bearings, ft */
  span: number;
  /** clear stair width, ft, and number of stringers */
  width: number;
  count: number;
  /** tread, finish and guard dead load on plan, psf */
  dead: number;
  /** stair live load override, psf (default: IRC Table R301.5 / IBC Table 1607.1) */
  live?: number;
  deflection: DeflectionInput;
  /** bearing length at the bottom and top, in */
  bearing: [number, number];
  /** minimum throat (effective) depth, in — project criterion */
  minThroat: number;
  wetService?: boolean;
}

export interface StairStringerResult extends MemberResultBase, CalcSheetData {
  kind: "stairStringer";
  input: StairStringerInput;
}

export function designStairStringer(ctx: DesignContext, s: StairStringerInput): StairStringerResult {
  if (s.count < 2) throw new Error("Stair stringer: enter at least 2 stringers");
  const cy = getCycle(ctx.cycleId);
  const nds = ndsOf(ctx);
  const irc = ctx.liveBasis === "IRC";
  const ld = lumberData(s.species, s.grade, s.size, nds);
  const { b, d } = sawnDressed(s.size);
  const theta = Math.atan(s.riser / s.tread);
  const cos = Math.cos(theta);
  const thDeg = (theta * 180) / Math.PI;
  const notch = s.cut ? (s.riser * s.tread) / Math.hypot(s.riser, s.tread) : 0;
  const de = d - notch;
  if (de <= 0) throw new Error(`Stair stringer ${s.mark}: notch ${fmt(notch, 2)} in exceeds the depth`);
  const Ls = s.span / cos;
  const trib = s.width / (s.count - 1);

  // loads on plan, plf of horizontal span
  const live = s.live ?? liveLoad("stairs", ctx.liveBasis, cy).psf;
  const liveRef = s.live !== undefined ? "Entered by engineer" : liveLoad("stairs", ctx.liveBasis, cy).ref;
  const density = woodDensity(ld.G);
  const swPlan = (density * b * d) / 144 / cos;
  const w = zeroLoads();
  w.D = s.dead * trib + swPlan;
  w.L = live * trib;
  const loadLines: LoadLine[] = [
    {
      type: "D",
      label: "Treads, finishes (plan)",
      expr: `${fmt(s.dead, 1)} psf × ${fmt(trib, 3)} ft`,
      value: s.dead * trib,
      unit: "plf",
      ref: "Entered by engineer",
    },
    {
      type: "D",
      label: "Stringer self weight (plan)",
      expr: `${fmt(density, 1)} pcf × ${fmt(b, 2)} × ${fmt(d, 2)} in / 144 / cos θ`,
      value: swPlan,
      unit: "plf",
    },
    {
      type: "L",
      label: "Stair live load (plan)",
      expr: `${fmt(live, 0)} psf × ${fmt(trib, 3)} ft`,
      value: w.L,
      unit: "plf",
      ref: liveRef,
    },
  ];

  // explicit false: loadDurationFactor counts a missing key as present
  const present: Partial<Record<LoadType, boolean>> = { D: true, L: true, Lr: false, S: false, W: false, E: false };
  const combos = relevantCombinations(asdCombinations({ asce7: asce7Of(ctx) }), present);
  const cM = s.wetService ? ld.CM : { Fb: 1, Fv: 1, Fcperp: 1, E: 1 };
  const Cr = s.count >= 3 && trib <= 2 ? 1.15 : 1;
  const Se = (b * de * de) / 6;
  const Ie = (b * de ** 3) / 12;
  const rows = combos.map((c) => {
    const CD = loadDurationFactor(c, present);
    const wc = combine(w, c);
    const M = (wc * s.span * s.span) / 8; // lb-ft
    const V = (wc * cos * Ls) / 2; // lb, perpendicular to the stringer
    const fb = (M * 12) / Se;
    const Fb = ld.ref.Fb * CD * cM.Fb * ld.CF.Fb * Cr;
    const fv = (1.5 * V) / (b * de);
    const Fv = ld.ref.Fv * CD * cM.Fv;
    return { c, CD, wc, M, V, fb, Fb, fv, Fv, rb: fb / Fb, rv: fv / Fv };
  });
  const gb = rows.reduce((a, x) => (x.rb > a.rb ? x : a));
  const gv = rows.reduce((a, x) => (x.rv > a.rv ? x : a));
  const E = ld.ref.E * cM.E;
  const lim = resolveDeflection(s.deflection);
  const defl = (wp: number) => (5 * ((wp * cos * cos) / 12) * (Ls * 12) ** 4) / (384 * E * Ie);
  const dL = defl(w.L);
  const dT = defl(w.D + w.L);
  const aL = (Ls * 12) / lim.live;
  const aT = (Ls * 12) / lim.total;

  // bearing (vertical end reaction on the seat)
  const Rv = (t: number) => (t * s.span) / 2;
  const Rmax = Math.max(...combos.map((c) => combine(loadVector({ D: Rv(w.D), L: Rv(w.L) }), c)));
  const Fcp = ld.ref.Fcperp * cM.Fcperp;
  const bearing = s.bearing.map((lb) => ({ lb, fc: Rmax / (b * lb) }));

  // riser / tread
  const maxR = irc ? 7.75 : 7;
  const minT = irc ? 10 : 11;
  const stairRef = irc ? `${cy.residential} R311.7.5` : `${cy.building} 1011.5.2`;

  const calc: CalcLine[] = [
    {
      head: "Geometry",
      desc: "Riser / tread",
      expr: `R = ${fmt(s.riser, 3)} in; T = ${fmt(s.tread, 3)} in; θ = tan⁻¹(R / T) = ${fmt(thDeg, 2)}°`,
    },
    {
      desc: "Span",
      expr: `L = ${fmt(s.span, 3)} ft (horizontal); L_s = L / cos θ = ${fmt(Ls, 3)} ft`,
    },
    {
      desc: "Stringers",
      expr: `${s.count} stringers, stair width ${fmt(s.width, 2)} ft; interior tributary width = width / (n − 1) = ${fmt(trib, 3)} ft`,
    },
    {
      desc: "Section",
      expr: s.cut
        ? `${s.size} ${s.species} ${s.grade}: b = ${fmt(b, 2)} in, d = ${fmt(d, 2)} in; notch R T / √(R² + T²) = ${fmt(notch, 3)} in; throat d_e = ${fmt(de, 3)} in`
        : `${s.size} ${s.species} ${s.grade}: b = ${fmt(b, 2)} in, d = ${fmt(d, 2)} in (solid stringer, treads on hangers / cleats)`,
    },
    {
      desc: "Effective section",
      expr: `S_e = b d_e² / 6 = ${fmt(Se, 2)} in³; I_e = b d_e³ / 12 = ${fmt(Ie, 2)} in⁴`,
    },
    {
      head: `Material — ${ld.tableLabel}`,
      desc: "Reference values",
      expr: `F_b = ${fmt(ld.ref.Fb, 0)} psi; F_v = ${fmt(ld.ref.Fv, 0)} psi; F_c⊥ = ${fmt(ld.ref.Fcperp, 0)} psi; E = ${fmt(ld.ref.E, 0)} psi`,
    },
    {
      desc: "Adjustment factors",
      expr: `C_F = ${fmt(ld.CF.Fb, 2)}; C_r = ${fmt(Cr, 2)}${Cr > 1 ? " (3 or more stringers ≤ 24 in. o.c., NDS 4.3.9)" : ""}; C_M = ${s.wetService ? "wet service" : "1.0 (dry)"}; C_L = 1.0 (compression edge braced by treads); C_t = C_i = 1.0`,
    },
    {
      head: "Loads and combinations",
      desc: "Plan loads",
      expr: `w_D = ${fmt(w.D, 1)} plf; w_L = ${fmt(w.L, 1)} plf`,
    },
    {
      desc: "Combinations",
      expr: rows.map((r) => `${r.c.label}: ${fmt(r.wc, 1)} plf (C_D = ${fmt(r.CD, 2)})`).join("; "),
    },
    {
      head: "Bending — NDS 3.3",
      desc: "Moment",
      expr: `M = w L² / 8 = ${fmt(gb.wc, 1)} × ${fmt(s.span, 3)}² / 8 = ${fmt(gb.M, 0)} lb-ft (${gb.c.label})`,
    },
    {
      desc: "Bending stress",
      expr: `f_b = M / S_e = ${fmt(gb.fb, 0)} psi ≤ F_b' = F_b C_D C_M C_F C_r = ${fmt(gb.Fb, 0)} psi; D/C = ${fmt(gb.rb, 3)}`,
      pass: gb.rb <= 1,
    },
    {
      head: "Shear — NDS 3.4",
      desc: "Shear (perpendicular to stringer)",
      expr: `V = w cos θ L_s / 2 = ${fmt(gv.V, 0)} lb; f_v = 3V / (2 b d_e) = ${fmt(gv.fv, 1)} psi ≤ F_v' = ${fmt(gv.Fv, 1)} psi; D/C = ${fmt(gv.rv, 3)}`,
      pass: gv.rv <= 1,
    },
    {
      head: `Deflection — ${lim.ref}`,
      desc: "Live",
      expr: `Δ_L = 5 w⊥ L_s⁴ / (384 E I_e) = ${fmt(dL, 3)} in ≤ L_s / ${lim.live} = ${fmt(aL, 3)} in`,
      pass: dL <= aL,
    },
    {
      desc: "Total",
      expr: `Δ_T = ${fmt(dT, 3)} in ≤ L_s / ${lim.total} = ${fmt(aT, 3)} in`,
      pass: dT <= aT,
    },
    ...bearing.map((x, i) => ({
      head: i === 0 ? "Bearing — NDS 3.10.2" : undefined,
      desc: i === 0 ? "Bottom bearing" : "Top bearing",
      expr: `R = ${fmt(Rmax, 0)} lb; f_c⊥ = R / (b l_b) = ${fmt(Rmax, 0)} / (${fmt(b, 2)} × ${fmt(x.lb, 2)}) = ${fmt(x.fc, 0)} psi ≤ F_c⊥' = ${fmt(Fcp, 0)} psi`,
      pass: x.fc <= Fcp,
    })),
    {
      head: `Stair geometry — ${stairRef}`,
      desc: "Riser / tread limits",
      expr: `R = ${fmt(s.riser, 3)} in ≤ ${fmt(maxR, 2)} in; T = ${fmt(s.tread, 3)} in ≥ ${fmt(minT, 0)} in`,
      pass: s.riser <= maxR && s.tread >= minT,
    },
  ];
  if (s.cut)
    calc.push({
      desc: "Throat depth (project criterion)",
      expr: `d_e = ${fmt(de, 3)} in ≥ ${fmt(s.minThroat, 2)} in`,
      pass: de >= s.minThroat,
    });

  const chk = (
    name: string,
    demand: number,
    capacity: number,
    combo: string,
    CD: number,
    unit: string,
    category?: Check["category"],
  ): Check => ({
    name,
    category,
    demand,
    capacity,
    ratio: demand / capacity,
    pass: demand <= capacity,
    combo,
    CD,
    unit,
  });
  const checks: Check[] = [
    chk("Bending (NDS 3.3)", gb.fb, gb.Fb, gb.c.label, gb.CD, "psi"),
    chk("Shear (NDS 3.4)", gv.fv, gv.Fv, gv.c.label, gv.CD, "psi"),
    chk(`Deflection, live (L/${lim.live})`, dL, aL, "L", 1, "in", "serviceability"),
    chk(`Deflection, total (L/${lim.total})`, dT, aT, "D + L", 1, "in", "serviceability"),
    ...bearing.map((x, i) =>
      chk(`Bearing at ${i === 0 ? "bottom" : "top"} (NDS 3.10.2)`, x.fc, Fcp, "D + L", 1, "psi"),
    ),
    chk(`Riser height (${stairRef})`, s.riser, maxR, "—", 1, "in", "detailing"),
    chk(`Tread depth (${stairRef})`, minT, s.tread, "—", 1, "in", "detailing"),
  ];
  if (s.cut) checks.push(chk("Throat depth (project criterion)", s.minThroat, de, "—", 1, "in", "detailing"));

  const reactions: MemberReaction[] = ["Bottom (landing / slab)", "Top (header / rim)"].map((name, i) => {
    const byType = loadVector({ D: Rv(w.D), L: Rv(w.L) });
    return {
      support: i,
      name,
      x: i === 0 ? 0 : Ls,
      byType,
      maxDown: Rmax,
      maxDownCombo: "D + L",
      minNet: Rv(w.D) * 0.6,
      minNetCombo: "0.6D",
    };
  });
  const governing = governingCheck(checks);
  const callout = `${s.size} ${s.species} ${s.grade} ${s.cut ? "cut" : "solid"} stringers, ${s.count} total`;
  return {
    id: s.id,
    mark: s.mark,
    kind: "stairStringer",
    title: "Stair stringer",
    callout,
    pass: checks.every((c) => c.pass),
    governing,
    checks,
    reactions,
    loadLines,
    assumptions: [
      fromDefault("Analysis", "Simply supported along the slope; interior stringer designed (governs)", "Method"),
      fromDefault(
        "Cut stringer section",
        s.cut ? "Effective section to the throat; tread teeth not counted" : "Solid section",
        "NDS 3.1.2",
      ),
      fromDefault(
        "Concentrated tread load",
        "300 lb tread load (IRC Table R301.5 / IBC 1607) checked by the tread, not the stringer",
        "Method",
      ),
    ],
    flags: [
      "Top of stringer: hanger or ledger to the header / rim per the connection schedule; bottom: bear on slab / landing with PT plate or kicker",
    ],
    input: s,
    sheetTitle: `Stair stringer design (${nds})`,
    material: `ANSI/AWC ${nds} and Supplement; ${irc ? cy.residential : cy.building}`,
    combos: `${cy.asce7} §2.4 ASD combinations`,
    calc,
    summary: [
      ["Stringers", callout],
      ["Governing check", `${governing.name} — D/C ${fmt(governing.ratio, 3)}`],
      ["Reaction per stringer", `${fmt(Rmax, 0)} lb (D + L) each end`],
    ],
    limits: [
      `Stair geometry, headroom, handrails and guards per ${irc ? `${cy.residential} R311.7, R312` : `${cy.building} 1011, 1014, 1015`}.`,
    ],
  };
}
