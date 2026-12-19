/**
 * H# — cold-formed steel wall opening framing for wind (AISI S100-16, ASD): head, sill and jambs.
 *
 *  - Head / sill span the opening width between the jambs, webs flat (strong-axis bending under wind):
 *    tributary height head = (H − h_head)/2 + (h_head − h_sill)/2, sill = h_sill/2 + (h_head − h_sill)/2.
 *    Single, back-to-back or boxed (stud + track); M_a, V_a, I summed over the pieces.
 *  - Jambs span the wall height: stud-side strip s/2 uniform plus the head and sill reactions as point
 *    loads at their heights (analysis/beam.ts); number of studs needed for M, V and deflection.
 *  - Strength 0.6W (ASD); deflection at 0.42 × C&C (IBC Table 1604.3 note f) against L / n.
 *  - Section strengths per AISI S100 from cfs.ts (local, distortional, G2.1 shear), I_xe at M_a.
 */

import { fmt } from "../core/fmt";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { analyseBeam } from "../analysis/beam";
import { governingCheck, type Check } from "../design/wood";
import { CFS_VERIFY, cfsAllowable, ssmaGeometry } from "../design/cfs";
import { ccPressure } from "../loads/wind";
import type { DesignContext, LoadLine } from "./common";
import type { MemberResultBase } from "./types";

export type OpeningBuild = "single" | "backToBack" | "boxed";

export interface OpeningMemberInput {
  /** SSMA stud, e.g. 600S162-54 */
  designation: string;
  build: OpeningBuild;
  /** boxed: the track, e.g. 600T150-54 */
  track?: string;
}

export interface CfsOpeningInput {
  id: string;
  mark: string;
  description: string;
  /** opening width, head and sill heights above the floor (sill 0 = door), wall height, ft */
  width: number;
  headHeight: number;
  sillHeight: number;
  wallHeight: number;
  /** wall stud spacing, in */
  spacing: number;
  Fy: number;
  /** C&C wall pressure, strength level, psf (replaced by the site wind when windZone is set) */
  W: number;
  windZone?: 4 | 5;
  deflWindFactor: number;
  head: OpeningMemberInput;
  sill: OpeningMemberInput;
  jamb: { designation: string; n?: number };
  /** deflection limits L / n */
  headDeflLimit: number;
  jambDeflLimit: number;
}

export interface OpeningPieceStrength {
  label: string;
  /** per built-up member: M_a (lb-in), V_a (lb), I_xe (in⁴) */
  Ma: number;
  Va: number;
  I: number;
  pieces: Array<{ designation: string; Ma: number; Mad?: number; Va: number; Ixe: number }>;
}

export interface OpeningSpanResult {
  role: "head" | "sill" | "jamb";
  strength: OpeningPieceStrength;
  /** tributary width or height, ft; design pressure psf; strength-level plf */
  trib: number;
  W: number;
  w: number;
  span: number;
  /** ASD 0.6W demands (lb-in, lb), deflection at deflWindFactor W (in) */
  M: number;
  V: number;
  d: number;
  allow: number;
  /** jambs: studs required / used */
  nReq?: number;
  n?: number;
  /** jambs: the plan's uniform (opening/2 + s/2) full-height moment, lb-in, for comparison */
  Muniform?: number;
  /** reactions at each end, 0.6W, lb */
  R: number;
}

export interface CfsOpeningResult extends MemberResultBase {
  kind: "cfsOpening";
  input: CfsOpeningInput;
  head: OpeningSpanResult;
  sill?: OpeningSpanResult;
  jamb: OpeningSpanResult;
  /** schedule descriptions */
  text: { head: string; sill?: string; jamb: string };
}

const E = 29_500_000;

export function memberText(m: OpeningMemberInput) {
  return m.build === "single"
    ? m.designation
    : m.build === "backToBack"
      ? `(2) ${m.designation} back-to-back`
      : `${m.designation} + ${m.track ?? "track"} boxed`;
}

function builtUp(label: string, m: OpeningMemberInput, FyKsi: number): OpeningPieceStrength {
  const des =
    m.build === "single"
      ? [m.designation]
      : m.build === "backToBack"
        ? [m.designation, m.designation]
        : [m.designation, m.track];
  if (des.some((d) => !d)) throw new Error(`${label}: boxed member needs a track designation`);
  const pieces = des.map((d) => {
    const c = cfsAllowable(ssmaGeometry(d!), FyKsi);
    return { designation: d!, Ma: Math.min(c.Ma, c.Mad ?? Infinity), Mad: c.Mad, Va: c.Va, Ixe: c.Ixe };
  });
  return {
    label,
    pieces,
    Ma: pieces.reduce((a, p) => a + p.Ma, 0),
    Va: pieces.reduce((a, p) => a + p.Va, 0),
    I: pieces.reduce((a, p) => a + p.Ixe, 0),
  };
}

export function designCfsOpening(ctx: DesignContext, input: CfsOpeningInput): CfsOpeningResult {
  const u = input;
  if (!(u.headHeight > u.sillHeight)) throw new Error("Head height must be above the sill height");
  if (!(u.wallHeight > u.headHeight)) throw new Error("Wall height must be above the head height");
  const FyK = u.Fy / 1000;
  const assumptions: AssumptionEntry[] = [];
  const flags: string[] = [];
  const lines: LoadLine[] = [];
  const H = u.wallHeight;
  const opH = u.headHeight - u.sillHeight;
  const sLft = u.spacing / 12;

  // C&C wall pressure by element effective wind area A = L × max(trib, L/3)
  const pressure = (L: number, trib: number, what: string) => {
    if (!u.windZone) return u.W;
    if (!ctx.windCC) throw new Error("Wind C&C pressure requested but site wind is not set up");
    const A = L * Math.max(trib, L / 3);
    const cc = ccPressure(ctx.windCC.qEff, A, u.windZone, ctx.windCC.thetaDeg, ctx.windCC.GCpi);
    assumptions.push(
      fromDefault(
        `Wind (C&C), ${what}`,
        `ASCE 7 Fig. 30.3-1 zone ${u.windZone}, A = ${fmt(L, 2)} × max(${fmt(trib, 2)}, ${fmt(L / 3, 2)}) = ${fmt(A, 1)} ft², q_h K_d = ${fmt(ctx.windCC.qEff, 2)} psf → ${fmt(cc.p, 1)} psf (min. 16 psf)`,
        "ASCE 7 §30.3",
      ),
    );
    return cc.p;
  };

  const horiz = (role: "head" | "sill", m: OpeningMemberInput, trib: number): OpeningSpanResult => {
    const L = u.width;
    const W = pressure(L, trib, role);
    const w = W * trib;
    lines.push({
      type: "W",
      label: `${role === "head" ? "Head" : "Sill"} (C&C)`,
      expr: `${fmt(W, 1)} psf × ${fmt(trib, 3)} ft`,
      value: w,
      unit: "plf",
    });
    const st = builtUp(role === "head" ? "Head" : "Sill", m, FyK);
    const wa = 0.6 * w;
    const wd = (u.deflWindFactor * w) / 12; // lb/in
    const Lin = L * 12;
    return {
      role,
      strength: st,
      trib,
      W,
      w,
      span: L,
      M: (wa * L * L * 12) / 8,
      V: (wa * L) / 2,
      d: (5 * wd * Lin ** 4) / (384 * E * st.I),
      allow: Lin / u.headDeflLimit,
      R: (wa * L) / 2,
    };
  };

  const head = horiz("head", u.head, (H - u.headHeight) / 2 + opH / 2);
  const sill = u.sillHeight > 0 ? horiz("sill", u.sill, u.sillHeight / 2 + opH / 2) : undefined;

  // jamb: stud-side strip s/2 + head / sill reactions (strength level) as point loads
  const jb = builtUp("Jamb stud", { designation: u.jamb.designation, build: "single" }, FyK);
  const bTrib = u.width / 2 + sLft / 2;
  const Wj = pressure(H, bTrib, "jamb");
  const strip = (Wj * sLft) / 2;
  const Rh = (head.w * u.width) / 2;
  const Rs = sill ? (sill.w * u.width) / 2 : 0;
  lines.push(
    {
      type: "W",
      label: "Jamb, stud-side strip s/2",
      expr: `${fmt(Wj, 1)} psf × ${fmt(sLft / 2, 3)} ft`,
      value: strip,
      unit: "plf" as const,
    },
    {
      type: "W",
      label: `Jamb, head reaction at ${fmt(u.headHeight, 2)} ft`,
      expr: `${fmt(head.w, 1)} plf × ${fmt(u.width, 2)} ft / 2`,
      value: Rh,
      unit: "lb" as const,
    },
    ...(sill
      ? [
          {
            type: "W" as const,
            label: `Jamb, sill reaction at ${fmt(u.sillHeight, 2)} ft`,
            expr: `${fmt(sill.w, 1)} plf × ${fmt(u.width, 2)} ft / 2`,
            value: Rs,
            unit: "lb" as const,
          },
        ]
      : []),
  );
  const an = analyseBeam({ spans: [H] }, E * jb.I, [
    { type: "W", kind: "udl", x1: 0, x2: H, w1: strip },
    { type: "W", kind: "point", x: u.headHeight, P: Rh },
    ...(sill ? [{ type: "W" as const, kind: "point" as const, x: u.sillHeight, P: Rs }] : []),
  ]);
  const r = an.byType.W;
  const Mj = 0.6 * Math.max(...r.M.map(Math.abs)) * 12; // lb-in
  const Vj = 0.6 * Math.max(...r.R.map(Math.abs));
  const dj1 = u.deflWindFactor * Math.max(...r.defl.map(Math.abs)); // one stud
  const allowJ = (H * 12) / u.jambDeflLimit;
  const nReq = Math.max(1, Math.ceil(Mj / jb.Ma - 1e-9), Math.ceil(Vj / jb.Va - 1e-9), Math.ceil(dj1 / allowJ - 1e-9));
  const n = u.jamb.n ?? nReq;
  const jamb: OpeningSpanResult = {
    role: "jamb",
    strength: jb,
    trib: bTrib,
    W: Wj,
    w: Wj * bTrib,
    span: H,
    M: Mj,
    V: Vj,
    d: dj1 / n,
    allow: allowJ,
    nReq,
    n,
    Muniform: (0.6 * Wj * bTrib * H * H * 12) / 8,
    R: Vj,
  };

  const checks: Check[] = [];
  const ck = (c: Omit<Check, "CD" | "pass">) => checks.push({ CD: 1, pass: c.ratio <= 1 + 1e-9, ...c });
  for (const s of [head, sill].filter((x): x is OpeningSpanResult => !!x)) {
    const nm = s.role === "head" ? "Head" : "Sill";
    ck({
      name: `${nm} bending M / M_a`,
      demand: s.M,
      capacity: s.strength.Ma,
      ratio: s.M / s.strength.Ma,
      combo: "0.6W",
      unit: "lb-in",
    });
    ck({
      name: `${nm} shear V / V_a`,
      demand: s.V,
      capacity: s.strength.Va,
      ratio: s.V / s.strength.Va,
      combo: "0.6W",
      unit: "lb",
    });
    ck({
      name: `${nm} deflection ≤ L / ${fmt(u.headDeflLimit, 0)} (${fmt(u.deflWindFactor, 2)} W)`,
      category: "serviceability",
      demand: s.d,
      capacity: s.allow,
      ratio: s.d / s.allow,
      combo: `${fmt(u.deflWindFactor, 2)}W`,
      unit: "in",
    });
  }
  ck({
    name: `Jamb bending M / (${n} M_a)`,
    demand: Mj,
    capacity: n * jb.Ma,
    ratio: Mj / (n * jb.Ma),
    combo: "0.6W",
    unit: "lb-in",
  });
  ck({
    name: `Jamb shear V / (${n} V_a)`,
    demand: Vj,
    capacity: n * jb.Va,
    ratio: Vj / (n * jb.Va),
    combo: "0.6W",
    unit: "lb",
  });
  ck({
    name: `Jamb deflection ≤ H / ${fmt(u.jambDeflLimit, 0)} (${fmt(u.deflWindFactor, 2)} W, ${n} studs)`,
    category: "serviceability",
    demand: jamb.d,
    capacity: allowJ,
    ratio: jamb.d / allowJ,
    combo: `${fmt(u.deflWindFactor, 2)}W`,
    unit: "in",
  });
  if (u.jamb.n !== undefined && u.jamb.n < nReq) flags.push(`Jambs: ${nReq} studs required, ${u.jamb.n} entered`);
  flags.push(
    "Wind only: head gravity load and the jamb axial load from it are not included — check the header for gravity and the jambs as CS studs with the header reaction",
  );
  assumptions.push(
    fromDefault(
      "Section strength (AISI S100)",
      `Each piece min(M_nℓ, M_nd)/1.67 (fully braced, k_φ = 0), V_n/1.60 (G2.1), I_xe at M_a; built-up strength = sum of the pieces (connected to act together) — ${CFS_VERIFY}`,
      "AISI S100-16 F2.3, F4, G2.1",
      true,
    ),
    fromDefault(
      "Bracing",
      "Head and sill braced by the cripple studs and sheathing; jambs by sheathing or bridging (no lateral-torsional buckling)",
      "engineering judgment",
      true,
    ),
  );
  const text = {
    head: memberText(u.head),
    sill: sill ? memberText(u.sill) : undefined,
    jamb: `(${n}) ${u.jamb.designation}`,
  };
  return {
    id: u.id,
    mark: u.mark,
    kind: "cfsOpening",
    title: "Cold-formed steel opening framing",
    callout: `${fmt(u.width, 2)} ft × ${fmt(opH, 2)} ft opening — head ${text.head}${text.sill ? `, sill ${text.sill}` : ""}, jambs ${text.jamb}`,
    pass: checks.every((c) => c.pass),
    governing: governingCheck(checks),
    checks,
    reactions: [],
    loadLines: lines,
    assumptions,
    flags,
    input: u,
    head,
    sill,
    jamb,
    text,
  };
}
