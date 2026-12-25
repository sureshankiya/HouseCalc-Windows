/**
 * CS-# — cold-formed steel stud wall (optional module), per stud.
 *
 * Allowable strengths come from the stud manufacturer's / SSMA load tables for the
 * section, height and bracing (P_a, M_a, V_a, web crippling at the track), entered with
 * their source — the AISI S100 section strength (effective width, distortional buckling)
 * is not computed here. HouseCalc computes the demands and the checks:
 *
 *  - Axial per stud from the line loads above × stud spacing; wind (C&C) on the stud
 *    as a simple span, w = W s.
 *  - ASCE 7 §2.4 ASD combinations; P / P_a, M / M_a, V / V_a, track bearing.
 *  - Combined axial and bending (AISI S100-16 Eq. H1.2-1): P / P_a + B₁ M / M_a ≤ 1.0, with
 *    the second-order amplifier B₁ = C_m / (1 − α P / P_e), α = 1.6 (ASD), C_m = 1.0,
 *    P_e = π² E I_x / (K L)².
 *  - Deflection under the wind (IBC Table 1604.3 note: 0.42 × C&C permitted) against
 *    the chosen H / n limit.
 *  - Gross I_x from the SSMA designation (linear method, rounded corners R = 1.5t, SSMA design
 *    thickness) unless entered.
 */

import { asdCombinations, relevantCombinations, type Combination } from "../core/combos";
import { fmt } from "../core/fmt";
import { LOAD_TYPES, loadVector, zeroLoads, type LoadType } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { governingCheck, type Check } from "../design/wood";
import { CFS_VERIFY, SCREW_D, cfsAllowable, screwShear, ssmaGeometry } from "../design/cfs";
import { ccPressure } from "../loads/wind";
import { asce7Of, type DesignContext, type ExtraLoad, type LoadLine } from "./common";
import type { MemberResultBase } from "./types";

export interface CfsWallInput {
  id: string;
  mark: string;
  description: string;
  /** SSMA designation, e.g. 350S162-54 */
  designation: string;
  /** lip length, in (SSMA S162: 0.500 in) */
  lip: number;
  Fy: number;
  /** stud height, ft */
  height: number;
  /** stud spacing, in */
  spacing: number;
  /** line loads at the top of the wall, plf (links + entries) */
  extra: ExtraLoad[];
  /** wind on the wall, C&C strength-level, psf (replaced by the site C&C pressure when windZone is set) */
  W: number;
  /** ASCE 7 Fig. 30.3-1 wall zone: W from the site q_h, A = h × max(s, h/3) */
  windZone?: 4 | 5;
  /** wind load factor for deflection (IBC Table 1604.3 note: 0.42) */
  deflWindFactor: number;
  /** deflection limit H / n */
  deflLimit: number;
  /** allowable strengths from the load table (ASD) */
  table: {
    Pa: number;
    /** blank: computed per AISI S100 (min of local and distortional) */
    Ma?: number;
    /** blank: computed per AISI S100 G2.1 */
    Va?: number;
    /** web crippling / track bearing allowable per stud end, lb */
    Pwc?: number;
    source: string;
    verified: boolean;
  };
  /** gross moment of inertia from the table, in⁴ (overrides the computed value) */
  IxTable?: number;
  /** effective length factor for P_e */
  K: number;
  /** parapet: stud cantilevered above the top support (bypass clip) */
  cantilever?: {
    /** length above the top support, ft */
    length: number;
    /** parapet pressure, strength-level psf */
    W: number;
    /** tip deflection limit L / n with L = 2 × cantilever (IBC Table 1604.3 note) */
    deflLimit: number;
  };
  /** stud top connection, checked for the top reaction per stud */
  top?: CfsTopConnection;
}

export interface CfsTopConnection {
  type: "screwedTrack" | "deflectionTrack" | "slipClip";
  /** deflection track: allowable stud reaction on the track legs, lb (manufacturer table / SFIA) */
  trackPa?: number;
  /** slip clip: model and allowable per clip, lb (manufacturer) */
  clip?: { model: string; Pa: number };
  source?: string;
  /** screwed track / slip clip: screws per stud, t₁ = part under the head, t₂ = the other (in, psi) */
  screws?: { n: number; size: string; t1: number; Fu1: number; t2: number; Fu2: number; Pss?: number };
}

export interface CfsTopResult {
  R: number;
  combo: string;
  screw?: ReturnType<typeof screwShear> & { n: number; d: number };
}

export interface CfsSection {
  D: number;
  B: number;
  d: number;
  t: number;
  mils: number;
  A: number;
  Ix: number;
  Sx: number;
}

export interface CfsComboRow {
  combo: Combination;
  P: number;
  M: number;
  V: number;
  /** parapet: moment at the top support and reaction at the bypass clip (lb-in, lb) */
  Ms?: number;
  Rtop?: number;
  B1: number;
  ratio: number;
}

export interface CfsWallResult extends MemberResultBase {
  kind: "cfsWall";
  input: CfsWallInput;
  section: CfsSection;
  Ix: number;
  Pe: number;
  perStud: Record<LoadType, number>;
  w: number;
  rows: CfsComboRow[];
  gov: CfsComboRow;
  axialGov: CfsComboRow;
  bendGov: CfsComboRow;
  defl: { w: number; d: number; allow: number };
  /** allowable moment and shear used (table / ESR entry, else computed per AISI S100), lb-in, lb */
  Ma: number;
  Va: number;
  computed: ReturnType<typeof cfsAllowable>;
  /** I for deflection: table, else I_xe at M_a (AISI S100 L2) */
  Idefl: number;
  /** parapet tip deflection under the deflection wind factor, in */
  cantDefl?: { w: number; d: number; allow: number };
  top?: CfsTopResult;
}

const E_STEEL = 29_500_000;

/**
 * SSMA design thickness = minimum base-metal thickness / 0.95 (SSMA Product Technical Guide,
 * ICC-ES ER-3064P): 33 mil 0.0346, 43 mil 0.0451, 54 mil 0.0566, 68 mil 0.0713, 97 mil 0.1017 in.
 */
export const SSMA_DESIGN_THICKNESS: Record<number, number> = {
  33: 0.0346,
  43: 0.0451,
  54: 0.0566,
  68: 0.0713,
  97: 0.1017,
};

/**
 * SSMA designation "350S162-54" → gross section by the linear (centre-line) method with
 * rounded corners, inside bend radius 1.5 t (reproduces the SSMA tabulated A and I_x —
 * 350S162-54: A = 0.415 in², I_x = 0.804 in⁴).
 */
export function ssmaSection(designation: string, lip: number): CfsSection {
  const m = /^(\d{3,4})S(\d{3})-(\d{2,3})$/.exec(designation.trim());
  if (!m) throw new Error(`${designation}: not an SSMA stud designation (e.g. 350S162-54)`);
  const D = Number(m[1]) / 100;
  const flangeCode = Number(m[2]);
  const B = flangeCode === 162 ? 1.625 : flangeCode === 137 ? 1.375 : flangeCode === 125 ? 1.25 : flangeCode / 100;
  const mils = Number(m[3]);
  const t = SSMA_DESIGN_THICKNESS[mils] ?? mils / 1000 / 0.95;
  const rc = 1.5 * t + t / 2; // center-line corner radius
  const h = D - t;
  const b = B - t;
  const c = lip - t / 2;
  // integrate along the centre line of the upper half (web, corner, flange, corner, lip); mirror
  let A = 0;
  let Ix = 0;
  const n = 400;
  const add = (y: number, ds: number) => {
    A += 2 * t * ds;
    Ix += 2 * t * ds * y * y;
  };
  const line = (y0: number, y1: number, len: number) => {
    for (let k = 0; k < n; k++) add(y0 + ((y1 - y0) * (k + 0.5)) / n, len / n);
  };
  const arc = (yc: number, a0: number, a1: number) => {
    for (let k = 0; k < n; k++) {
      const a = a0 + ((a1 - a0) * (k + 0.5)) / n;
      add(yc + rc * Math.sin(a), (rc * Math.abs(a1 - a0)) / n);
    }
  };
  line(0, h / 2 - rc, h / 2 - rc);
  arc(h / 2 - rc, Math.PI, Math.PI / 2);
  line(h / 2, h / 2, b - 2 * rc);
  arc(h / 2 - rc, Math.PI / 2, 0);
  line(h / 2 - rc, h / 2 - c, c - rc);
  return { D, B, d: lip, t, mils, A, Ix, Sx: Ix / (D / 2) };
}

export function designCfsWall(ctx: DesignContext, input: CfsWallInput): CfsWallResult {
  const assumptions: AssumptionEntry[] = [];
  let w = input;
  if (input.windZone) {
    if (!ctx.windCC) throw new Error("Wind C&C pressure requested but site wind is not set up");
    const A = input.height * Math.max(input.spacing / 12, input.height / 3);
    const cc = ccPressure(ctx.windCC.qEff, A, input.windZone, ctx.windCC.thetaDeg, ctx.windCC.GCpi);
    w = { ...input, W: cc.p };
    assumptions.push(
      fromDefault(
        "Wind (C&C)",
        `ASCE 7 Fig. 30.3-1 zone ${input.windZone}, A = ${fmt(A, 1)} ft², q_h K_d = ${fmt(ctx.windCC.qEff, 2)} psf, GCp ${fmt(cc.pos, 2)} / ${fmt(cc.neg, 2)}, GCpi ±${fmt(cc.GCpi, 2)} → ${fmt(cc.p, 1)} psf (min. 16 psf, §30.2.2)`,
        "ASCE 7 §30.3",
      ),
    );
  }
  const sec = ssmaSection(w.designation, w.lip);
  const Ix = w.IxTable ?? sec.Ix;
  const comp = cfsAllowable(ssmaGeometry(w.designation, w.lip), w.Fy / 1000);
  const Ma = w.table.Ma ?? Math.min(comp.Ma, comp.Mad ?? Infinity);
  const Va = w.table.Va ?? comp.Va;
  const Idefl = w.IxTable ?? comp.Ixe;
  const L = w.height * 12;
  const lines: LoadLine[] = [];
  const flags: string[] = [];
  const top = zeroLoads();
  for (const e of w.extra) {
    if (e.kind !== "line") throw new Error(`${e.label}: stud walls take line loads (plf)`);
    top[e.type] += e.w ?? 0;
    lines.push({
      type: e.type,
      label: e.label,
      expr: `${fmt(e.w ?? 0, 1)} plf at the top`,
      value: e.w ?? 0,
      unit: "plf",
    });
  }
  const perStud = zeroLoads();
  for (const tp of LOAD_TYPES) perStud[tp] = (top[tp] * w.spacing) / 12;
  const wW = (w.W * w.spacing) / 12; // plf on the stud, strength-level wind
  if (w.W)
    lines.push({
      type: "W",
      label: "Wind on the stud (C&C)",
      expr: `${fmt(w.W, 1)} psf × ${fmt(w.spacing / 12, 3)} ft`,
      value: wW,
      unit: "plf",
    });
  const cant = w.cantilever;
  const wP = cant ? (cant.W * w.spacing) / 12 : 0; // plf on the parapet length
  if (cant)
    lines.push({
      type: "W",
      label: `Parapet wind on the stud, ${fmt(cant.length, 3)} ft above the top support`,
      expr: `${fmt(cant.W, 1)} psf × ${fmt(w.spacing / 12, 3)} ft`,
      value: wP,
      unit: "plf",
    });
  const Pe = (Math.PI ** 2 * E_STEEL * Ix) / (w.K * L) ** 2;
  const present: Partial<Record<LoadType, boolean>> = { D: true, W: w.W > 0 };
  // roof wind on the stud: the push counts, the relief of the uplift does not
  for (const tp of LOAD_TYPES) if (perStud[tp] > 0) present[tp] = true;
  const combos = relevantCombinations(
    asdCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!present.W, includeSeismic: false }),
    present,
  );
  const rows: CfsComboRow[] = combos.map((c) => {
    let P = 0;
    for (const tp of LOAD_TYPES)
      if (tp !== "E") P += (c.factors[tp] ?? 0) * (tp === "W" ? Math.max(0, perStud.W) : perStud[tp]);
    const wq = (c.factors.W ?? 0) * wW; // plf
    const H = w.height;
    let M = (wq * H * H * 12) / 8; // lb-in
    let V = (wq * H) / 2;
    const B1 = P > 0 ? (P >= Pe / 1.6 ? Infinity : 1 / (1 - (1.6 * P) / Pe)) : 1;
    let cantRow: Pick<CfsComboRow, "Ms" | "Rtop"> = {};
    if (cant) {
      // back-span w_b H²/8 with the parapet unloaded (its relief ignored); support M_s = w_p a²/2;
      // R_top = w_b H/2 + w_p a (H + a/2)/H with both loaded
      const wp = (c.factors.W ?? 0) * wP;
      const a = cant.length;
      const Ms = (wp * a * a * 12) / 2;
      const Rtop = (wq * H) / 2 + (wp * a * (H + a / 2)) / H;
      M = Math.max(M, Ms);
      V = Math.max(V, wp * a, Math.abs(Rtop - wp * a));
      cantRow = { Ms, Rtop };
    }
    const ratio = Math.max(0, P) / w.table.Pa + (B1 * M) / Ma;
    return { combo: c, P, M, V, B1, ratio, ...cantRow };
  });
  const gov = rows.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  const axialGov = rows.reduce((a, b) => (b.P > a.P ? b : a));
  const bendGov = rows.reduce((a, b) => (b.M > a.M ? b : a));
  const dw = w.deflWindFactor * wW; // plf
  const d = (5 * (dw / 12) * L ** 4) / (384 * E_STEEL * Idefl);
  const allow = L / w.deflLimit;
  let cantDefl: CfsWallResult["cantDefl"];
  if (cant) {
    // tip: cantilever + rotation at the top support from M_s on the back-span (back-span wind relief ignored)
    const wd = (w.deflWindFactor * wP) / 12; // lb/in
    const a = cant.length * 12;
    const Ms = (wd * a * a) / 2;
    const d = (wd * a ** 4) / (8 * E_STEEL * Idefl) + (a * Ms * L) / (3 * E_STEEL * Idefl);
    cantDefl = { w: w.deflWindFactor * wP, d, allow: (2 * a) / cant.deflLimit };
  }

  const checks: Check[] = [];
  const ck = (c: Omit<Check, "CD" | "pass">) => checks.push({ CD: 1, pass: c.ratio <= 1 + 1e-9, ...c });
  ck({
    name: "Axial P / P_a (table)",
    demand: axialGov.P,
    capacity: w.table.Pa,
    ratio: axialGov.P / w.table.Pa,
    combo: axialGov.combo.label,
    unit: "lb",
  });
  if (bendGov.M > 0)
    ck({
      name: `Bending M / M_a (${w.table.Ma ? "table" : "AISI S100 F2.3 / F4"})`,
      demand: bendGov.M,
      capacity: Ma,
      ratio: bendGov.M / Ma,
      combo: bendGov.combo.label,
      unit: "lb-in",
    });
  if (bendGov.V > 0)
    ck({
      name: `Shear V / V_a (${w.table.Va ? "table" : "AISI S100 G2.1"})`,
      demand: bendGov.V,
      capacity: Va,
      ratio: bendGov.V / Va,
      combo: bendGov.combo.label,
      unit: "lb",
    });
  if (w.table.Pwc)
    ck({
      name: "Web crippling / track bearing (table)",
      demand: Math.max(axialGov.P, bendGov.V),
      capacity: w.table.Pwc,
      ratio: Math.max(axialGov.P, bendGov.V) / w.table.Pwc,
      combo: axialGov.P >= bendGov.V ? axialGov.combo.label : bendGov.combo.label,
      unit: "lb",
    });
  ck({
    name: "Combined P / P_a + B₁ M / M_a (AISI S100-16 H1.2)",
    demand: gov.ratio,
    capacity: 1,
    ratio: gov.ratio,
    combo: gov.combo.label,
    unit: "",
  });
  if (cant) {
    const ms = rows.reduce((a, b) => ((b.Ms ?? 0) > (a.Ms ?? 0) ? b : a));
    ck({
      name: "Parapet: moment at the top support M_s / M_a",
      demand: ms.Ms ?? 0,
      capacity: Ma,
      ratio: (ms.Ms ?? 0) / Ma,
      combo: ms.combo.label,
      unit: "lb-in",
    });
    ck({
      name: `Parapet tip deflection ≤ 2a / ${fmt(cant.deflLimit, 0)} (${fmt(w.deflWindFactor, 2)} W)`,
      category: "serviceability",
      demand: cantDefl!.d,
      capacity: cantDefl!.allow,
      ratio: cantDefl!.d / cantDefl!.allow,
      combo: `${fmt(w.deflWindFactor, 2)}W`,
      unit: "in",
    });
    const rt = rows.reduce((a, b) => ((b.Rtop ?? 0) > (a.Rtop ?? 0) ? b : a));
    if (!w.top)
      flags.push(
        `Bypass clip at the top support: R = ${fmt(rt.Rtop ?? 0, 0)} lb per stud (${rt.combo.label}, ASD) — select the clip for this reaction`,
      );
  }
  // top connection: R per stud = bypass reaction (parapet) or w H / 2
  let topConn: CfsTopResult | undefined;
  if (w.top) {
    const tc = w.top;
    const rt = rows.reduce((a, b) => ((b.Rtop ?? b.V) > (a.Rtop ?? a.V) ? b : a));
    const R = rt.Rtop ?? rt.V;
    topConn = { R, combo: rt.combo.label };
    const what = { screwedTrack: "screwed track", deflectionTrack: "deflection track", slipClip: "slip clip" }[tc.type];
    if (tc.type === "deflectionTrack") {
      if (tc.trackPa)
        ck({
          name: "Top: deflection-track legs (table / SFIA)",
          demand: R,
          capacity: tc.trackPa,
          ratio: R / tc.trackPa,
          combo: rt.combo.label,
          unit: "lb",
        });
      else
        flags.push(
          `Deflection track: enter the track-leg allowable for R = ${fmt(R, 0)} lb per stud (manufacturer table / SFIA method) — not checked`,
        );
      if (tc.trackPa && R > tc.trackPa)
        flags.push(
          `Deflection track alone cannot carry R = ${fmt(R, 0)} lb per stud (allowable ${fmt(tc.trackPa, 0)} lb): use a slip clip at each stud`,
        );
    }
    if (tc.type === "slipClip") {
      if (!tc.clip) throw new Error("Slip clip: enter the clip model and allowable");
      ck({
        name: `Top: slip clip ${tc.clip.model} (manufacturer)`,
        demand: R,
        capacity: tc.clip.Pa,
        ratio: R / tc.clip.Pa,
        combo: rt.combo.label,
        unit: "lb",
      });
    }
    if (tc.type !== "deflectionTrack") {
      const sc = tc.screws;
      if (!sc) throw new Error(`${what}: enter the screws`);
      const d = SCREW_D[sc.size];
      if (!d) throw new Error(`${sc.size}: screw size not in the list (${Object.keys(SCREW_D).join(", ")})`);
      const v = screwShear(
        sc.t1,
        sc.t2,
        d,
        sc.Fu1 / 1000,
        sc.Fu2 / 1000,
        sc.Pss === undefined ? undefined : sc.Pss / 1000,
      );
      topConn.screw = { ...v, n: sc.n, d };
      const cap = sc.n * v.Pa * 1000;
      ck({
        name: `Top: (${sc.n}) ${sc.size} screws, ${what} (AISI S100 J4.3, ${v.governs})`,
        demand: R,
        capacity: cap,
        ratio: R / cap,
        combo: rt.combo.label,
        unit: "lb",
      });
      if (!v.inScope) flags.push(`${sc.size}: d = ${fmt(d, 3)} in outside J4 (0.08 ≤ d ≤ 0.25 in)`);
      if (sc.Pss === undefined)
        flags.push(`${sc.size} screws: enter the manufacturer's screw shear P_ss (J4.3.2) — not checked`);
    }
    assumptions.push(
      fromDefault(
        "Top connection",
        `${what}${tc.source ? ` (${tc.source})` : ""}; R = ${fmt(R, 0)} lb per stud (${rt.combo.label}); screws edge distance ≥ 1.5d and spacing ≥ 3d (J4.1) assumed — ${CFS_VERIFY}`,
        "AISI S100-16 J4.3; manufacturer",
        true,
      ),
    );
  }
  if (w.W)
    ck({
      name: `Deflection ≤ H / ${fmt(w.deflLimit, 0)} (${fmt(w.deflWindFactor, 2)} W)`,
      category: "serviceability",
      demand: d,
      capacity: allow,
      ratio: d / allow,
      combo: `${fmt(w.deflWindFactor, 2)}W`,
      unit: "in",
    });
  assumptions.push(
    fromDefault(
      "Allowable strengths",
      `P_a = ${fmt(w.table.Pa, 0)} lb (${w.table.source}); M_a = ${fmt(Ma, 0)} lb-in, V_a = ${fmt(Va, 0)} lb at ${fmt(w.height, 2)} ft`,
      w.table.source,
      !w.table.verified,
    ),
    ...(w.table.Ma === undefined || w.table.Va === undefined
      ? [
          fromDefault(
            "Section strength (AISI S100)",
            `${w.table.Ma === undefined ? `M_a = min(M_nℓ, M_nd)/1.67 = min(${fmt(comp.Ma, 0)}, ${fmt(comp.Mad ?? 0, 0)}) lb-in — effective width (S_xe = ${fmt(comp.Sxe, 3)} in³), distortional with no rotational restraint (L_cr = ${fmt(comp.dist?.Lcr ?? 0, 1)} in); ` : ""}${w.table.Va === undefined ? `V_a = V_n/1.60 = ${fmt(comp.Va, 0)} lb (G2.1); ` : ""}I_xe = ${fmt(comp.Ixe, 3)} in⁴ at M_a — ${CFS_VERIFY}`,
            "AISI S100-16 F2.3, F4, G2.1, App. 1, 2.3.3.3",
            true,
          ),
        ]
      : []),
    fromDefault(
      "Section",
      `${w.designation}: D = ${fmt(sec.D, 3)} in, B = ${fmt(sec.B, 3)} in, lip ${fmt(sec.d, 3)} in, t = ${fmt(sec.t, 4)} in (SSMA design thickness, ${sec.mils} mil), F_y = ${fmt(w.Fy / 1000, 0)} ksi; I_x = ${fmt(Ix, 3)} in⁴ ${w.IxTable ? "(table)" : "(linear method, inside radius 1.5t — SSMA basis)"}`,
      w.IxTable ? w.table.source : "SSMA designation",
      !w.IxTable,
    ),
    fromDefault(
      "Bracing",
      "Studs braced against weak-axis and torsional buckling by sheathing or bridging as assumed in the load table; tracks fastened to the structure",
      "manufacturer / SSMA load table basis",
      true,
    ),
  );
  if (!w.table.verified)
    flags.push(`${w.designation}: confirm P_a, M_a with the current manufacturer / SSMA table (VERIFY)`);
  if (w.Fy < 50000 && sec.mils >= 54)
    flags.push(`${sec.mils} mil studs are commonly 50 ksi — confirm F_y with the specification`);
  return {
    id: w.id,
    mark: w.mark,
    kind: "cfsWall",
    title: "Cold-formed steel stud wall",
    callout: `${w.designation} (F_y ${fmt(w.Fy / 1000, 0)} ksi) @ ${fmt(w.spacing, 0)} in. o.c., ${fmt(w.height, 2)} ft${cant ? ` + ${fmt(cant.length, 3)} ft parapet cantilever` : ""}`,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [
      {
        support: 0,
        name: "Base (line)",
        x: 0,
        byType: loadVector({ ...top }),
        perFoot: loadVector({ ...top }),
        maxDown: Math.max(...rows.map((r) => (r.P * 12) / w.spacing)),
        maxDownCombo: axialGov.combo.label,
        minNet: Math.min(...rows.map((r) => (r.P * 12) / w.spacing)),
        minNetCombo: rows.reduce((a, b) => (b.P < a.P ? b : a)).combo.label,
      },
    ],
    loadLines: lines,
    assumptions,
    flags,
    input: w,
    section: sec,
    Ix,
    Pe,
    perStud,
    w: wW,
    rows,
    gov,
    axialGov,
    bendGov,
    defl: { w: dw, d, allow },
    Ma,
    Va,
    computed: comp,
    Idefl,
    cantDefl,
    top: topConn,
  };
}
