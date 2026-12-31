/**
 * W-# — wood stud bearing walls (StudCalc port, corrected).
 *
 * An interior wall (no wind) carries the 5 psf lateral load of IBC §1607.16, a live load
 * (C_D = 1.0), with its gravity load, checked for bending and for the deflection limit in
 * place of the wind. A non-bearing wall (partition) carries its own weight only.
 *
 * Loads along the wall come from tributary areas, walls above, entered line /
 * point loads and load-path links (repetitive members as line loads, beams and
 * headers as point loads). The wall is split into segments of constant line
 * load; the typical stud in each segment carries w × s. Point loads are carried
 * by stud packs at their positions; king studs at openings carry wind from half
 * the opening width. Openings with jack studs: the loads over the opening (line
 * loads, wall above the head, point loads within the opening by the lever rule)
 * go through the header to the jambs; the jack studs are checked as a column
 * over the head height.
 *
 * Checks (NDS, ASD, every ASCE 7 §2.4 combination with its C_D):
 *  - stud axial compression with C_P (strong axis l_e = stud length; weak axis braced by
 *    sheathing, else by blocking), NDS 3.6 / 3.7
 *  - combined axial + out-of-plane C&C wind bending, NDS Eq. 3.9-3
 *  - stud bearing on the plates, NDS 3.10.2, C_b with l_b = stud thickness (3.10.4)
 *  - out-of-plane wind deflection, 0.42 × C&C (IBC Table 1604.3 note f), with P-Δ amplification
 *  - net uplift at the stud (0.6D + 0.6W) reported for the tie-down
 * Reactions delivered: distributed base load per foot (to continuous footings) and
 * stud-pack point loads (to pads or footings).
 */

import { getCycle } from "../core/codes";
import { asdCombinations, combine, loadDurationFactor, relevantCombinations, type Combination } from "../core/combos";
import { fmt, fmtFtIn } from "../core/fmt";
import { LOAD_TYPES, addLoads, loadVector, scaleLoads, zeroLoads, type LoadType, type LoadVector } from "../core/loads";
import { fromDefault, type AssumptionEntry } from "../core/provenance";
import { designColumn, type ColumnResult } from "../design/column";
import { firstPassing, maxPassingSpacing } from "../design/sizing";
import { bearingAreaFactor, governingCheck, resolveWood, type Check, type ResolvedWood } from "../design/wood";
import type { Grade, Species } from "../data/sawn";
import { wallCCPressure } from "../loads/wind";
import {
  extraToBeamLoads,
  ndsOf,
  resolveDead,
  type DeadRef,
  type DesignContext,
  type ExtraLoad,
  type LoadLine,
  asce7Of,
} from "./common";
import type { BeamLoad } from "../analysis/beam";
import { areaWallLoads, type AreaLoad, type WallAbove } from "./distributed";
import type { MemberReaction, MemberResultBase } from "./types";

export interface StudPack {
  x: number;
  studs: number;
  label?: string;
}

export interface WallOpening {
  label: string;
  x1: number;
  x2: number;
  kings: number;
  type?: "door" | "window";
  /** head height (top of the rough opening) above the floor, ft */
  head?: number;
  /** window sill height above the floor, ft */
  sill?: number;
  /** jack (trimmer) studs each side; when set the header load is carried to the jambs and checked */
  jacks?: number;
  /** header callout, e.g. "4x8 DF-L No.2" or a beam mark */
  header?: string;
}

/** King studs each side by opening width, per the engineer's standard wood framing notes. */
export function minKings(width: number): number | undefined {
  return width <= 2 ? 1 : width <= 4 ? 2 : width <= 8 ? 3 : width <= 12 ? 4 : width <= 16 ? 5 : undefined;
}
/** Jack (trimmer) studs each side: 1 for openings under 4 ft, 2 for 4 ft and wider. */
export const minJacks = (width: number) => (width < 4 ? 1 : 2);

export interface WallHeader {
  label: string;
  opening: WallOpening;
  width: number;
  /** load on the header over the opening, plf (line loads + wall above the head) */
  w: LoadVector;
  /** point loads within the opening, by side, lb */
  points: { left: LoadVector; right: LoadVector };
  /** jamb reactions, lb */
  R: { left: LoadVector; right: LoadVector };
  /** jack studs at the more heavily loaded jamb */
  jacks: StudCheck;
}

export interface WallWind {
  mode: "none" | "computed" | "entered";
  /** entered strength-level C&C pressure, psf */
  psf?: number;
  zone?: 4 | 5;
}

export interface WallInput {
  id: string;
  mark: string;
  description: string;
  species: Species;
  grade: Grade;
  size: string;
  spacing: number;
  /** floor to top of top plates, ft */
  plateHeight: number;
  topPlates: number;
  bottomPlates: number;
  /** wall length, ft */
  length: number;
  sheathing: "both" | "one" | "none";
  /** weak-axis blocking interval when unsheathed, ft (0 = none) */
  blocking?: number;
  /** wall self weight (wall assembly, psf of wall area) */
  self: DeadRef;
  area: AreaLoad[];
  walls: WallAbove[];
  extra: ExtraLoad[];
  wind: WallWind;
  /** wind deflection limit h / n */
  deflN: number;
  packs: StudPack[];
  openings: WallOpening[];
  /** partition: own weight and the interior lateral load only */
  nonBearing?: boolean;
  wetService?: boolean;
  incised?: boolean;
}

export interface WallSegment {
  x1: number;
  x2: number;
  /** line load by type, plf (excluding wall self weight) */
  w: LoadVector;
  /** the same at the heavier end of a segment along which it varies */
  peak: LoadVector;
}

export interface StudCheck {
  label: string;
  /** studs in the pack (1 = typical stud) */
  n: number;
  x?: number;
  P: LoadVector;
  /** lateral wind on the member, plf (strength level, signed by type W) */
  windPlf: number;
  col: ColumnResult;
  bearing: { P: number; combo: string; lb: number; Cb: number; fcperp: number; Fprime: number; ratio: number };
  uplift: { T: number; combo: string };
  mat: ResolvedWood;
}

export interface WallResult extends MemberResultBase {
  kind: "wall";
  input: WallInput;
  studLength: number;
  le1: number;
  le2: number;
  selfPsf: number;
  selfLabel: string;
  wind?: {
    p: number;
    source: string;
    A: number;
    zone: 4 | 5;
    GCp?: { pos: number; neg: number };
  };
  /** interior lateral load of a wall without wind, psf */
  interior?: number;
  segments: WallSegment[];
  typical: StudCheck;
  packs: StudCheck[];
  kings: StudCheck[];
  headers: WallHeader[];
  deflection: {
    w: number;
    delta0: number;
    P: number;
    Pcr: number;
    amp: number;
    delta: number;
    limit: number;
    ratio: number;
  };
  combos: Combination[];
  /** distributed base load per foot, by type, envelope over segments */
  basePerFoot: LoadVector;
  /**
   * top plates under a member above spaced wider than the studs and not lining up with them: one reaction P (by
   * type, of members at sp in.), the governing combination Pc, M = 0.20 Pc s, V = Pc / 2, flat-use plates
   */
  plate?: {
    P: LoadVector;
    sp: number;
    Pc: number;
    combo: string;
    CD: number;
    M: number;
    S: number;
    fb: number;
    Fb: number;
    V: number;
    Av: number;
    fv: number;
    Fv: number;
    Cfu: number;
    CF: number;
  };
}

const WIND_FACTOR_FOR_DEFLECTION = 0.42;
/** IBC §1607.16: interior walls and partitions, psf minimum horizontal */
const INTERIOR_LATERAL = 5;

function present(v: LoadVector, wind: boolean): Partial<Record<LoadType, boolean>> {
  const out: Partial<Record<LoadType, boolean>> = { D: true };
  for (const t of LOAD_TYPES) if (Math.abs(v[t]) > 1e-9) out[t] = true;
  if (wind) out.W = true;
  return out;
}

/** intensity of a line load at x, plf */
const plfAt = (l: BeamLoad, x: number, length: number) => {
  const [x1, x2] = [l.x1 ?? 0, l.x2 ?? length];
  const [w1, w2] = [l.w1 ?? 0, l.kind === "linear" ? (l.w2 ?? 0) : (l.w1 ?? 0)];
  return x2 > x1 ? w1 + ((w2 - w1) * (x - x1)) / (x2 - x1) : w1;
};

/** of two loads per foot, by type: the larger downward load, the more negative wind (uplift) */
/** wind keeps its sign, uplift or push, whichever is larger */
const worse = (a: LoadVector, b: LoadVector): LoadVector => {
  const w = { ...a };
  for (const t of LOAD_TYPES) w[t] = t === "W" ? (Math.abs(b[t]) > Math.abs(a[t]) ? b[t] : a[t]) : Math.max(a[t], b[t]);
  return w;
};

/** Piecewise-constant line load along the wall; one that varies in steps of at most 2 ft at its average. */
function segmentsOf(loads: ReturnType<typeof extraToBeamLoads>["loads"], length: number): WallSegment[] {
  const xs = new Set<number>([0, length]);
  for (const l of loads)
    if (l.kind !== "point") {
      const [x1, x2] = [l.x1 ?? 0, l.x2 ?? length];
      const n = l.kind === "linear" ? Math.max(1, Math.ceil((x2 - x1) / 2)) : 1;
      for (let i = 0; i <= n; i++) xs.add(Math.min(Math.max(x1 + ((x2 - x1) * i) / n, 0), length));
    }
  const pts = [...xs].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x - a[i - 1] > 1e-6);
  const segs: WallSegment[] = [];
  for (let i = 1; i < pts.length; i++) {
    const mid = (pts[i - 1] + pts[i]) / 2;
    const here = loads.filter((l) => l.kind !== "point" && mid >= (l.x1 ?? 0) && mid <= (l.x2 ?? length));
    const at = (x: number) => {
      const w = zeroLoads();
      for (const l of here) w[l.type] += plfAt(l, x, length);
      return w;
    };
    segs.push({ x1: pts[i - 1], x2: pts[i], w: at(mid), peak: worse(at(pts[i - 1]), at(pts[i])) });
  }
  // merge equal neighbours
  const out: WallSegment[] = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && LOAD_TYPES.every((t) => Math.abs(prev.w[t] - s.w[t]) < 1e-6)) {
      prev.x2 = s.x2;
      prev.peak = worse(prev.peak, s.peak);
    } else out.push({ ...s, w: { ...s.w } });
  }
  return out;
}

const totalOf = (v: LoadVector) => v.D + v.L + Math.max(v.Lr, v.S);

function evaluate(ctx: DesignContext, wl: WallInput, size = wl.size, spacing = wl.spacing) {
  const nds = ndsOf(ctx);
  const s = spacing / 12;
  const studLength = wl.plateHeight - (1.5 * (wl.topPlates + wl.bottomPlates)) / 12;
  if (!(studLength > 0)) throw new Error("Stud length must be positive — check plate height and plates");
  const lIn = studLength * 12;
  const mat = resolveWood({ kind: "sawn", species: wl.species, grade: wl.grade, size, plies: 1 }, nds);
  const le1 = lIn;
  const le2 = wl.sheathing === "none" ? (wl.blocking && wl.blocking > 0 ? wl.blocking * 12 : lIn) : 0;

  if (wl.nonBearing && (wl.area.length || wl.walls.length || wl.extra.length))
    throw new Error("A non-bearing wall takes no load from above: remove its loads, or make it a bearing wall");

  // loads along the wall
  const dist = areaWallLoads(ctx, wl.area, wl.walls, wl.length);
  const ex = extraToBeamLoads(wl.extra, wl.length, ctx);
  const allLoads = [...dist.loads, ...ex.loads];
  const lines: LoadLine[] = [...dist.lines, ...ex.lines];
  const self = resolveDead(ctx, wl.self);
  const selfPlf = self.psf * wl.plateHeight;
  lines.push({
    type: "D",
    label: `Wall self weight — ${self.label}`,
    expr: `${fmt(self.psf, 2)} psf × ${fmt(wl.plateHeight, 2)} ft`,
    value: selfPlf,
    unit: "plf",
    ref: self.ref,
  });
  const segments = segmentsOf(allLoads, wl.length);
  const points = allLoads.filter((l) => l.kind === "point");

  // wind
  let wind: WallResult["wind"];
  let pWind = 0;
  const zone = wl.wind.zone ?? 4;
  const A = studLength * Math.max(s, studLength / 3);
  const interior = wl.nonBearing || wl.wind.mode === "none" ? INTERIOR_LATERAL : undefined;
  if (interior) {
    lines.push({
      type: "L",
      label: "Interior lateral load, out of plane",
      expr: `${fmt(interior, 0)} psf minimum horizontal`,
      value: interior,
      unit: "psf",
      ref: "IBC §1607.16",
    });
  } else if (wl.wind.mode === "entered") {
    pWind = wl.wind.psf ?? 0;
    wind = { p: pWind, source: "Entered C&C pressure (strength level)", A, zone };
  } else if (wl.wind.mode === "computed") {
    if (!ctx.windCC) throw new Error("Wind C&C pressure requested but site wind is not set up (lateral criteria)");
    const cc = wallCCPressure(ctx.windCC.qEff, A, zone, ctx.windCC.thetaDeg, ctx.windCC.GCpi);
    pWind = cc.p;
    wind = {
      p: pWind,
      source: `ASCE 7 Fig. 30.3-1 zone ${zone}, A = ${fmt(A, 1)} ft², qh = ${fmt(ctx.windCC.qEff, 2)} psf`,
      A,
      zone,
      GCp: { pos: cc.pos, neg: cc.neg },
    };
  }
  const hasWind = pWind > 0;
  const lateral = interior ?? pWind;

  const selfVec = loadVector({ D: selfPlf });
  const envelope = segments.reduce((a, sg) => worse(a, sg.peak), zeroLoads());
  const basePerFoot = addLoads(envelope, selfVec);

  const allPresent = present(
    addLoads(
      interior ? addLoads(basePerFoot, loadVector({ L: interior })) : basePerFoot,
      points.reduce((a, p) => addLoads(a, loadVector({ [p.type]: p.P ?? 0 })), zeroLoads()),
    ),
    hasWind,
  );
  const combos = relevantCombinations(
    asdCombinations({ asce7: asce7Of(ctx), SDS: ctx.SDS, includeWind: !!allPresent.W, includeSeismic: false }),
    allPresent,
  );

  const cond = { wetService: !!wl.wetService, incised: !!wl.incised, repetitive: spacing <= 24 };
  const windVec = (trib: number) => loadVector(interior ? { L: interior * trib } : { W: pWind * trib });

  const studCheck = (
    label: string,
    n: number,
    P: LoadVector,
    windTrib: number,
    atEnd: boolean,
    x?: number,
    len = lIn,
  ): StudCheck => {
    const m = n === 1 ? mat : resolveWood({ kind: "sawn", species: wl.species, grade: wl.grade, size, plies: n }, nds);
    const col = designColumn({
      mat: m,
      cond,
      length: len,
      le1: len,
      le2,
      builtUp: n > 1 ? "nailed" : undefined,
      P,
      w: lateral > 0 ? windVec(windTrib) : undefined,
      lu: 0,
      combos,
      present: allPresent,
    });
    // bearing on the plate: largest compression over the combinations
    let Pb = 0;
    let comboB = "";
    let T = 0;
    let comboT = "";
    for (const c of combos) {
      const v = combine(P, c);
      if (v > Pb) {
        Pb = v;
        comboB = c.label;
      }
      if (-v > T) {
        T = -v;
        comboT = c.label;
      }
    }
    const lb = m.b;
    const Cb = bearingAreaFactor(lb, atEnd);
    const fcperp = Pb / (m.b * m.d);
    const Fprime = m.Fcperp * col.CM.Fcperp * col.Ct * Cb;
    return {
      label,
      n,
      x,
      P,
      windPlf: lateral * windTrib,
      col,
      bearing: { P: Pb, combo: comboB, lb, Cb, fcperp, Fprime, ratio: fcperp / Fprime },
      uplift: { T, combo: comboT },
      mat: m,
    };
  };

  // typical stud: governing segment
  const studLoad = (w: LoadVector) => scaleLoads(addLoads(w, selfVec), s);
  // members above spaced wider than the studs (trusses at 24 in. on studs at 16 in.): one stud can take a whole
  // reaction, the larger of the line load × s and one full reaction (sp × w)
  const wide = wl.extra.filter((e) => e.kind === "line" && (e.spacing ?? 0) > spacing + 1e-6);
  const over = (e: ExtraLoad, sg: { x1: number; x2: number }) =>
    Math.min(e.x2 ?? wl.length, sg.x2) > Math.max(e.x1 ?? 0, sg.x1) + 1e-9;
  /** one reaction of each wide-spaced member above, by type */
  const reactionOf = (sg: { x1: number; x2: number }) => {
    const R = zeroLoads();
    for (const e of wide) if (over(e, sg)) R[e.type] += (Math.max(e.w ?? 0, e.w2 ?? e.w ?? 0) * (e.spacing ?? 0)) / 12;
    return R;
  };
  let typical: StudCheck | undefined;
  const worst = (c: StudCheck) => Math.max(c.col.governing.ratio, c.bearing.ratio);
  for (const sg of segments) {
    const extraOne = zeroLoads();
    for (const e of wide)
      if (over(e, sg)) extraOne[e.type] += (Math.max(e.w ?? 0, e.w2 ?? e.w ?? 0) * ((e.spacing ?? 0) - spacing)) / 12;
    const c = studCheck(
      segments.length > 1 ? `Typical stud, ${fmt(sg.x1, 2)}–${fmt(sg.x2, 2)} ft` : "Typical stud",
      1,
      addLoads(studLoad(sg.peak), extraOne),
      s,
      false,
    );
    if (!typical || worst(c) > worst(typical)) typical = c;
  }
  if (!typical) throw new Error("Wall has no length");

  // top plates: a member above landing between two studs, M = 0.20 P s, V = P / 2; skipped when it lines up
  let plate: WallResult["plate"];
  const misaligned = wide.filter((e) => Math.abs(((e.spacing ?? 0) / spacing) % 1) > 1e-6);
  if (misaligned.length && wl.topPlates > 0) {
    const P = zeroLoads();
    let sp = 0;
    for (const sg of segments) {
      const R = reactionOf(sg);
      if (totalOf(R) > totalOf(P)) {
        for (const t of LOAD_TYPES) P[t] = R[t];
        sp = Math.max(...wide.filter((e) => over(e, sg)).map((e) => e.spacing ?? 0));
      }
    }
    const pm = resolveWood({ kind: "sawn", species: wl.species, grade: wl.grade, size, plies: 1 }, nds);
    const S = (wl.topPlates * pm.d * pm.b ** 2) / 6;
    const Av = wl.topPlates * pm.d * pm.b;
    const pres = present(P, false);
    let best: NonNullable<WallResult["plate"]> | undefined;
    for (const c of combos) {
      const Pc = combine(P, c);
      if (!(Pc > 0)) continue;
      const CD = loadDurationFactor(c, pres);
      const M = 0.2 * Pc * spacing;
      const Fb = pm.Fb * CD * pm.CF * pm.Cfu;
      const Fv = pm.Fv * CD;
      const fb = M / S;
      const fv = (1.5 * (Pc / 2)) / Av;
      const ratio = Math.max(fb / Fb, fv / Fv);
      if (!best || ratio > Math.max(best.fb / best.Fb, best.fv / best.Fv))
        best = { P, sp, Pc, combo: c.label, CD, M, S, fb, Fb, V: Pc / 2, Av, fv, Fv, Cfu: pm.Cfu, CF: pm.CF };
    }
    plate = best;
  }

  // stud packs under point loads
  const segAt = (x: number) => segments.find((g) => x >= g.x1 - 1e-9 && x <= g.x2 + 1e-9) ?? segments[0];
  const assigned = new Map<number, LoadVector>();
  const unassigned: string[] = [];
  const headed = wl.openings.filter((o) => o.jacks);
  const onHeader = (p: (typeof points)[number]) =>
    headed.find((o) => (p.x ?? 0) > o.x1 + 1e-6 && (p.x ?? 0) < o.x2 - 1e-6);
  for (const p of points) {
    if (onHeader(p)) continue;
    let best = -1;
    let dist = Infinity;
    wl.packs.forEach((k, i) => {
      const d = Math.abs(k.x - (p.x ?? 0));
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    if (best < 0 || dist > 1.0 + 1e-9) {
      unassigned.push(`${p.label ?? "point load"} at ${fmt(p.x ?? 0, 2)} ft`);
      continue;
    }
    const v = assigned.get(best) ?? zeroLoads();
    v[p.type] += p.P ?? 0;
    assigned.set(best, v);
  }
  if (unassigned.length) throw new Error(`Point load(s) without a stud pack within 1 ft: ${unassigned.join("; ")}`);
  const packs = wl.packs.map((k, i) => {
    const Ppt = assigned.get(i) ?? zeroLoads();
    const atEnd = k.x <= 0.25 || k.x >= wl.length - 0.25;
    return {
      check: studCheck(
        k.label || `Stud pack at ${fmtFtIn(k.x)}`,
        k.studs,
        addLoads(Ppt, studLoad(segAt(k.x).w)),
        s,
        atEnd,
        k.x,
      ),
      point: Ppt,
    };
  });

  // king studs at openings: wind from half the opening plus half a stud space
  const kings = wl.openings.map((o) => {
    const trib = (o.x2 - o.x1) / 2 + s / 2;
    return studCheck(
      `King studs, ${o.label}`,
      Math.max(1, o.kings),
      scaleLoads(addLoads(segAt(o.x1).w, selfVec), s / 2),
      trib,
      false,
      o.x1,
    );
  });

  // headers: loads over the opening to the jambs; jack studs over the head height
  const headers: WallHeader[] = headed.map((o) => {
    const Lo = o.x2 - o.x1;
    if (!(Lo > 0)) throw new Error(`${o.label}: opening end must be beyond its start`);
    if (o.head !== undefined && !(o.head > 0 && o.head < wl.plateHeight))
      throw new Error(`${o.label}: head height must be between the floor and the plate height`);
    const W = zeroLoads();
    for (const g of segments) {
      const a = Math.max(g.x1, o.x1);
      const b = Math.min(g.x2, o.x2);
      if (b > a) for (const t of LOAD_TYPES) W[t] += g.w[t] * (b - a);
    }
    W.D += self.psf * (wl.plateHeight - (o.head ?? 0)) * Lo;
    const w = scaleLoads(W, 1 / Lo);
    const left = zeroLoads();
    const right = zeroLoads();
    for (const p of points)
      if (onHeader(p) === o) {
        left[p.type] += ((p.P ?? 0) * (o.x2 - (p.x ?? 0))) / Lo;
        right[p.type] += ((p.P ?? 0) * ((p.x ?? 0) - o.x1)) / Lo;
      }
    const R = { left: addLoads(scaleLoads(W, 0.5), left), right: addLoads(scaleLoads(W, 0.5), right) };
    const side = totalOf(R.left) >= totalOf(R.right) ? "left" : "right";
    const len = o.head !== undefined ? o.head * 12 - 1.5 * wl.bottomPlates : lIn;
    const jacks = studCheck(
      `Jack studs, ${o.label} (${side} jamb)`,
      o.jacks!,
      R[side],
      0,
      false,
      side === "left" ? o.x1 : o.x2,
      len,
    );
    return { label: o.label, opening: o, width: Lo, w, points: { left, right }, R, jacks };
  });

  // out-of-plane deflection of the typical stud (service wind with P-Δ)
  const E = typical.col.Eprime;
  const I = mat.I;
  const wServ = (interior ? 1 : WIND_FACTOR_FOR_DEFLECTION) * lateral * s; // plf
  const delta0 = (5 * (wServ / 12) * lIn ** 4) / (384 * E * I);
  const Pt = typical.P;
  const Pserv = Pt.D + 0.75 * Pt.L + 0.75 * Math.max(Pt.Lr, Pt.S);
  const Pcr = (Math.PI ** 2 * E * I) / (le1 * le1);
  const amp = Pserv < Pcr ? 1 / (1 - Pserv / Pcr) : Infinity;
  const delta = delta0 * amp;
  const limit = lIn / wl.deflN;

  return {
    nds,
    studLength,
    le1,
    le2,
    mat,
    self,
    selfPlf,
    lines,
    segments,
    typical,
    packs,
    kings,
    headers,
    wind,
    interior,
    combos,
    basePerFoot,
    deflection: { w: wServ, delta0, P: Pserv, Pcr, amp, delta, limit, ratio: delta / limit },
    hasWind,
    plate,
  };
}

type Evaluated = ReturnType<typeof evaluate>;

function checksOf(ev: Evaluated): Check[] {
  const checks: Check[] = [];
  const add = (sc: StudCheck, name: string) => {
    const g = sc.col.governing;
    const a = sc.col.axialGov;
    checks.push({
      name: `${name} — axial compression (NDS 3.6, 3.7)`,
      demand: a.fc,
      capacity: a.FcPrime,
      ratio: a.axial,
      pass: a.axial <= 1,
      combo: a.combo.label,
      CD: a.CD,
      unit: "psi",
    });
    if (g.fb > 0 || g.ft > 0)
      checks.push({
        name: `${name} — combined axial and bending (NDS 3.9)`,
        demand: g.interaction,
        capacity: 1,
        ratio: g.interaction,
        pass: g.interaction <= 1,
        combo: g.combo.label,
        CD: g.CD,
        unit: "",
      });
    checks.push({
      name: `${name} — bearing on plate (NDS 3.10.2)`,
      demand: sc.bearing.fcperp,
      capacity: sc.bearing.Fprime,
      ratio: sc.bearing.ratio,
      pass: sc.bearing.ratio <= 1,
      combo: sc.bearing.combo,
      CD: 1,
      unit: "psi",
    });
  };
  add(ev.typical, "Typical stud");
  checks.push({
    name: "Stud slenderness l_e/d (NDS 3.7.1.4)",
    category: "detailing",
    demand: Math.max(ev.typical.col.le1d1, ev.typical.col.le2d2),
    capacity: 50,
    ratio: Math.max(ev.typical.col.le1d1, ev.typical.col.le2d2) / 50,
    pass: Math.max(ev.typical.col.le1d1, ev.typical.col.le2d2) <= 50,
    combo: "—",
    CD: 1,
    unit: "",
  });
  ev.packs.forEach((p) => add(p.check, p.check.label));
  ev.kings.forEach((k) => add(k, k.label));
  ev.headers.forEach((h) => add(h.jacks, h.jacks.label));
  if (ev.plate) {
    const pl = ev.plate;
    checks.push(
      {
        name: `Top plates in bending, member above between two studs, M = 0.20 P s (NDS 3.3)`,
        demand: pl.fb,
        capacity: pl.Fb,
        ratio: pl.fb / pl.Fb,
        pass: pl.fb <= pl.Fb,
        combo: pl.combo,
        CD: pl.CD,
        unit: "psi",
      },
      {
        name: `Top plates in shear, V = P / 2 (NDS 3.4)`,
        demand: pl.fv,
        capacity: pl.Fv,
        ratio: pl.fv / pl.Fv,
        pass: pl.fv <= pl.Fv,
        combo: pl.combo,
        CD: pl.CD,
        unit: "psi",
      },
    );
  }
  if (ev.hasWind || ev.interior)
    checks.push({
      name: `Out-of-plane ${ev.interior ? "" : "wind "}deflection (IBC Table 1604.3)`,
      category: "serviceability",
      demand: ev.deflection.delta,
      capacity: ev.deflection.limit,
      ratio: ev.deflection.ratio,
      pass: ev.deflection.ratio <= 1,
      combo: ev.interior ? `${ev.interior} psf` : "0.42 × C&C",
      CD: 1,
      unit: "in",
    });
  return checks;
}

export function designWall(ctx: DesignContext, wl: WallInput): WallResult {
  const ev = evaluate(ctx, wl);
  const checks = checksOf(ev);
  const pass = checks.every((c) => c.pass);
  const flags: string[] = [];
  const assumptions: AssumptionEntry[] = [];
  if (wl.sheathing === "none")
    flags.push(
      `Studs not sheathed: weak-axis buckling over ${wl.blocking ? `${fmt(wl.blocking, 2)} ft (blocking)` : "the full stud length"}`,
    );
  else
    assumptions.push(
      fromDefault(
        "Weak-axis bracing",
        `Studs braced about the weak axis by ${wl.sheathing === "both" ? "sheathing both faces" : "sheathing one face"}, fastened per ${getCycle(ctx.cycleId).building} Table 2304.10.2`,
        "NDS 3.7.1",
      ),
    );
  assumptions.push(
    fromDefault(
      "Plate bearing",
      `Plates of the same species and grade as the studs; C_b with l_b = stud thickness (${fmt(ev.mat.b, 2)} in.) at interior bearing`,
      "NDS 3.10.4",
    ),
  );
  if (ev.hasWind)
    assumptions.push(
      fromDefault(
        "Wind deflection load",
        "0.42 × strength-level C&C pressure for the deflection check",
        "IBC Table 1604.3 note f",
      ),
    );
  if (ev.typical.uplift.T > 1)
    flags.push(
      `Net uplift ${fmt(ev.typical.uplift.T, 0)} lb per stud (${ev.typical.uplift.combo}) — tie studs to plates; see connector schedule`,
    );
  if (wl.packs.some((k) => k.studs > 1))
    flags.push(
      "Built-up stud packs: plies nailed together per NDS 15.3.3; full-height packs bearing on solid blocking / squash blocks to the foundation",
    );
  for (const o of wl.openings) {
    const Lo = o.x2 - o.x1;
    const what = `${o.label}${o.type ? ` (${o.type}, ${fmtFtIn(Lo)} wide)` : ""}`;
    flags.push(
      o.jacks
        ? `${what}: header ${o.header || "per framing plan"} on (${o.jacks}) jack + (${o.kings}) king studs each side`
        : `${what}: header bears on jack studs; header and jack-stud loads carried as point loads to stud packs`,
    );
    const k = minKings(Lo);
    if (k === undefined) flags.push(`${o.label}: opening wider than 16 ft — king studs per the framing plan`);
    else if (o.kings < k)
      flags.push(`${o.label}: ${o.kings} king stud(s) each side; the general notes require ${k} for this width`);
    if (o.jacks && o.jacks < minJacks(Lo))
      flags.push(
        `${o.label}: ${o.jacks} jack stud(s) each side; the general notes require ${minJacks(Lo)} for this width`,
      );
  }

  let alternatives: WallResult["alternatives"];
  if (!pass) {
    const run = (size: string, spacing = wl.spacing) => {
      const e = evaluate(ctx, wl, size, spacing);
      const c = checksOf(e);
      return { pass: c.every((k) => k.pass), governing: governingCheck(c) };
    };
    const sizes = ["2x4", "2x6", "2x8"].filter((x) => x !== wl.size);
    const lightest = firstPassing(sizes, (x) => run(x)).chosen?.candidate;
    const maxSpacing = maxPassingSpacing((sp) => run(wl.size, sp), [12, 16, 24]);
    alternatives = { lightest, maxSpacing };
  }

  // reactions: distributed base load and stud-pack point loads
  const comboMinMax = (v: LoadVector) => {
    let maxDown = -Infinity;
    let maxDownCombo = "";
    let minNet = Infinity;
    let minNetCombo = "";
    for (const c of ev.combos) {
      const x = combine(v, c);
      if (x > maxDown) {
        maxDown = x;
        maxDownCombo = c.label;
      }
      if (x < minNet) {
        minNet = x;
        minNetCombo = c.label;
      }
    }
    return { maxDown, maxDownCombo, minNet, minNetCombo };
  };
  const baseTotal = zeroLoads();
  for (const sg of ev.segments) for (const t of LOAD_TYPES) baseTotal[t] += sg.w[t] * (sg.x2 - sg.x1);
  baseTotal.D += ev.selfPlf * wl.length;
  const perFoot = ev.basePerFoot;
  const reactions: MemberReaction[] = [
    {
      support: 0,
      name: "Base (line)",
      x: 0,
      byType: baseTotal,
      perFoot,
      ...comboMinMax(perFoot),
    },
    ...ev.packs.map((p, i) => ({
      support: i + 1,
      name: p.check.label,
      x: p.check.x ?? 0,
      byType: p.point,
      ...comboMinMax(p.point),
    })),
    // point loads on a header reach the base at its jambs (line loads stay in the base line)
    ...ev.headers.flatMap((h) =>
      (["left", "right"] as const)
        .filter((k) => totalOf(h.points[k]) > 0)
        .map((k) => ({
          name: `${h.label}, ${k} jamb (point loads on the header)`,
          x: k === "left" ? h.opening.x1 : h.opening.x2,
          byType: h.points[k],
          ...comboMinMax(h.points[k]),
        })),
    ),
  ].map((r, i) => ({ ...r, support: i }));
  const typ = `${wl.size} ${wl.species} ${wl.grade} @ ${fmt(wl.spacing, wl.spacing % 1 ? 1 : 0)} in. o.c.`;
  return {
    id: wl.id,
    mark: wl.mark,
    kind: "wall",
    title: wl.nonBearing ? "Non-bearing stud wall" : "Stud bearing wall",
    callout: `${typ}, ${fmtFtIn(ev.studLength)} studs`,
    pass,
    governing: governingCheck(checks),
    checks,
    reactions,
    loadLines: ev.lines,
    assumptions,
    flags,
    alternatives,
    input: wl,
    studLength: ev.studLength,
    le1: ev.le1,
    le2: ev.le2,
    selfPsf: ev.self.psf,
    selfLabel: ev.self.label,
    wind: ev.wind,
    interior: ev.interior,
    segments: ev.segments,
    typical: ev.typical,
    packs: ev.packs.map((p) => p.check),
    kings: ev.kings,
    headers: ev.headers,
    deflection: ev.deflection,
    combos: ev.combos,
    basePerFoot: ev.basePerFoot,
    plate: ev.plate,
  };
}
