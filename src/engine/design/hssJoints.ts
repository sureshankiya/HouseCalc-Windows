/**
 * AISC 360 Chapter K: rectangular HSS-to-HSS truss connections (Table K3.2) and their limits of
 * applicability (Table K3.2A). Branches fully welded, centerlines meeting on the chord centerline.
 *
 * shortcut: equations entered from AISC 360-16 Table K3.2 from memory — the Specification could not be
 * downloaded in this session — so every record is marked VERIFY; check against 360-22 Ch. K before issue.
 * Round HSS (Table K3.1), X- and overlapped K-connections are not covered.
 */

import { fmt } from "../core/fmt";
import type { SteelShape } from "../data/steel";
import { rec, type LimitState } from "./connections";
import { shearMajor, type SteelMethod } from "./steel";

export const K_VERIFY = "VERIFY: AISC 360-16 Table K3.2 entered without the Specification text";

export interface JointMember {
  s: SteelShape;
  Fy: number;
  Fu: number;
  grade: string;
}

export interface JointBranch {
  m: JointMember;
  /** angle between branch and chord, degrees */
  theta: number;
  /** required axial force, kip (+ tension) */
  P: number;
}

const plast = { phi: 1.0, omega: 1.5 };
const plastK = { phi: 0.9, omega: 1.67 };
const punch = { phi: 0.95, omega: 1.58 };
const crip = { phi: 0.75, omega: 2.0 };
const ref = "AISC 360 Table K3.2 (VERIFY)";

/** Q_f: chord in tension 1.0; in compression 1.3 − 0.4 U/β ≤ 1.0 with U = |P_ro| / (F_c A_g) (M_ro = 0, pin-jointed) */
export function qfRect(chord: JointMember, Pro: number, beta: number, m: SteelMethod) {
  if (Pro >= 0) return { Qf: 1, U: 0, text: "chord in tension at the joint: Q_f = 1.0" };
  const Fc = m === "LRFD" ? chord.Fy : 0.6 * chord.Fy;
  const U = Math.abs(Pro) / (Fc * chord.s.A);
  const Qf = Math.min(1, 1.3 - (0.4 * U) / beta);
  return {
    Qf,
    U,
    text: `U = |P_ro|/(F_c A_g) = ${fmt(Math.abs(Pro), 2)} / (${fmt(Fc, 1)} × ${fmt(chord.s.A, 3)}) = ${fmt(U, 3)}; Q_f = 1.3 − 0.4U/β = ${fmt(Qf, 3)} ≤ 1.0`,
  };
}

const sq = (s: SteelShape) => Math.abs(s.d - s.bf) < 1e-6;
const b_eoi = (ch: JointMember, br: JointMember) => {
  const { bf: B, tw: t } = ch.s;
  return Math.min(br.s.bf, (10 / (B / t)) * ((ch.Fy * t) / (br.Fy * br.s.tw)) * br.s.bf);
};

/** T- or Y-connection, one branch */
export function rectTY(ch: JointMember, br: JointBranch, Pro: number, m: SteelMethod, E: number): LimitState[] {
  const { bf: B, d: H, tw: t } = ch.s;
  const { bf: Bb, d: Hb, tw: tb } = br.m.s;
  const sin = Math.sin((br.theta * Math.PI) / 180);
  const beta = Bb / B;
  const gamma = B / (2 * t);
  const lb = Hb / sin;
  const eta = lb / B;
  const q = qfRect(ch, Pro, beta, m);
  const P = Math.abs(br.P);
  const head = `β = B_b/B = ${fmt(Bb, 3)}/${fmt(B, 3)} = ${fmt(beta, 3)}; γ = B/2t = ${fmt(gamma, 2)}; l_b = H_b/sin θ = ${fmt(lb, 3)} in; η = l_b/B = ${fmt(eta, 3)}`;
  const out: LimitState[] = [];
  if (beta <= 0.85) {
    const Rn = (ch.Fy * t * t * ((2 * eta) / (1 - beta) + 4 / Math.sqrt(1 - beta)) * q.Qf) / sin;
    out.push(
      rec("k-plast", "Chord wall plastification (β ≤ 0.85)", ref, Rn, plast, m, P, [
        head,
        q.text,
        `P_n sin θ = F_y t² [2η/(1 − β) + 4/√(1 − β)] Q_f → P_n = ${fmt(Rn, 2)} k`,
      ]),
    );
    return out;
  }
  if (beta <= 1 - 1 / gamma || B / t < 10) {
    const beop = Math.min(beta, (5 * beta) / gamma);
    const Rn = (0.6 * ch.Fy * t * B * (2 * eta + 2 * beop)) / sin;
    out.push(
      rec("k-punch", "Shear yielding (punching) of chord face", ref, Rn, punch, m, P, [
        head,
        `β_eop = 5β/γ ≤ β = ${fmt(beop, 3)}; P_n sin θ = 0.6 F_y t B (2η + 2β_eop) → P_n = ${fmt(Rn, 2)} k`,
      ]),
    );
  } else if (beta < 0.999)
    throw new Error(
      `${br.m.s.name} on ${ch.s.name}: 1 − 1/γ < β < 1.0 is outside HouseCalc's Table K3.2 cases — detail the joint`,
    );
  else {
    const k = 1.5 * t;
    const Ry = (2 * ch.Fy * t * (5 * k + lb)) / sin;
    out.push(
      rec("k-side", "Local yielding of chord sidewalls (β = 1.0)", ref, Ry, plast, m, P, [
        head,
        `k = 1.5t = ${fmt(k, 3)} in; P_n sin θ = 2 F_y t (5k + l_b) → P_n = ${fmt(Ry, 2)} k`,
      ]),
    );
    if (br.P < 0) {
      const Rc = (1.6 * t * t * (1 + (3 * lb) / (H - 3 * t)) * Math.sqrt(E * ch.Fy) * q.Qf) / sin;
      out.push(
        rec("k-crip", "Local crippling of chord sidewalls (β = 1.0, compression)", ref, Rc, crip, m, P, [
          head,
          q.text,
          `P_n sin θ = 1.6 t² [1 + 3l_b/(H − 3t)] √(E F_y) Q_f → P_n = ${fmt(Rc, 2)} k`,
        ]),
      );
    }
  }
  const be = b_eoi(ch, br.m);
  const Rb = br.m.Fy * tb * (2 * Hb + 2 * be - 4 * tb);
  out.push(
    rec("k-branch", "Local yielding of branch, uneven load distribution (β > 0.85)", ref, Rb, punch, m, P, [
      `b_eoi = 10/(B/t) × (F_y t)/(F_yb t_b) × B_b ≤ B_b = ${fmt(be, 3)} in`,
      `P_n = F_yb t_b (2H_b + 2b_eoi − 4t_b) = ${fmt(Rb, 2)} k`,
    ]),
  );
  return out;
}

/** gapped K-connection, two branches */
export function rectKGap(
  ch: JointMember,
  brs: [JointBranch, JointBranch],
  g: number,
  Pro: number,
  m: SteelMethod,
  E: number,
): LimitState[] {
  const { bf: B, tw: t } = ch.s;
  const gamma = B / (2 * t);
  const beff = brs.reduce((a, b) => a + b.m.s.bf + b.m.s.d, 0) / (4 * B);
  const q = qfRect(ch, Pro, beff, m);
  const out: LimitState[] = [];
  brs.forEach((br, i) => {
    const { bf: Bb, d: Hb, tw: tb } = br.m.s;
    const sin = Math.sin((br.theta * Math.PI) / 180);
    const beta = Bb / B;
    const eta = Hb / sin / B;
    const P = Math.abs(br.P);
    const tag = `${br.m.s.name} (${br.P >= 0 ? "tension" : "compression"}, θ = ${fmt(br.theta, 1)}°)`;
    const Rn = (ch.Fy * t * t * 9.8 * beff * Math.sqrt(gamma) * q.Qf) / sin;
    out.push(
      rec(`k-plast-${i}`, `Chord wall plastification, branch ${tag}`, ref, Rn, plastK, m, P, [
        `β_eff = Σ(B_b + H_b)/4B = ${fmt(beff, 3)}; γ = B/2t = ${fmt(gamma, 2)}; gap g = ${fmt(g, 3)} in`,
        q.text.replace("U/β", "U/β_eff"),
        `P_n sin θ = F_y t² (9.8 β_eff γ^0.5) Q_f → P_n = ${fmt(Rn, 2)} k`,
      ]),
    );
    if (!sq(br.m.s) && Bb < B - 2 * t) {
      const beop = Math.min(beta, (5 * beta) / gamma);
      const Rp = (0.6 * ch.Fy * t * B * (2 * eta + beta + beop)) / sin;
      out.push(
        rec(`k-punch-${i}`, `Shear yielding (punching), branch ${tag}`, ref, Rp, punch, m, P, [
          `P_n sin θ = 0.6 F_y t B (2η + β + β_eop), β_eop = ${fmt(beop, 3)} → P_n = ${fmt(Rp, 2)} k`,
        ]),
      );
    }
    if (!sq(br.m.s) && B / t < 15) {
      const be = b_eoi(ch, br.m);
      const Rb = br.m.Fy * tb * (2 * Hb + Bb + be - 4 * tb);
      out.push(
        rec(`k-branch-${i}`, `Local yielding of branch, uneven load, ${tag}`, ref, Rb, punch, m, P, [
          `b_eoi = ${fmt(be, 3)} in; P_n = F_yb t_b (2H_b + B_b + b_eoi − 4t_b) = ${fmt(Rb, 2)} k`,
        ]),
      );
    }
  });
  if (!sq(ch.s)) {
    const v = shearMajor(ch.s, ch.Fy, E);
    const V = Math.max(...brs.map((b) => Math.abs(b.P) * Math.sin((b.theta * Math.PI) / 180)));
    out.push(
      rec("k-gap", "Shear yielding of chord in the gap (Ch. G)", ref, v.Vn, v.factor, m, V, [
        `V_r = max P sin θ = ${fmt(V, 2)} k; V_n = 0.6 F_y A_w C_v2 = ${fmt(v.Vn, 2)} k`,
      ]),
    );
  }
  return out;
}

/**
 * Gaps between adjacent branch toes on the chord face, e = 0. Branch i crosses the face at
 * (H/2) cot θ_i × lean_i along the chord (lean = ±1, 0 for a vertical) and occupies ± H_bi / 2 sin θ_i;
 * for two branches leaning apart this is (H/2) sin(θ1 + θ2)/(sin θ1 sin θ2) − H_b1/2sin θ1 − H_b2/2sin θ2.
 */
export function toeGaps(H: number, brs: Array<JointBranch & { lean: number }>) {
  const r = (x: number) => (x * Math.PI) / 180;
  const at = brs
    .map((b) => ({ b, x: ((H / 2) * b.lean) / Math.tan(r(b.theta)), h: b.m.s.d / (2 * Math.sin(r(b.theta))) }))
    .sort((p, q) => p.x - q.x);
  return at.slice(1).map((q, i) => ({ a: at[i].b, b: q.b, g: q.x - at[i].x - at[i].h - q.h }));
}

/** Table K3.2A limits not met (empty when the joint is inside the table) */
export function rectLimits(ch: JointMember, brs: JointBranch[], E: number, gap?: number): string[] {
  const bad: string[] = [];
  const { bf: B, d: H, tw: t } = ch.s;
  const gamma = B / (2 * t);
  const duct = (x: JointMember) => x.Fy / x.Fu <= 0.8 || x.grade.startsWith("A500C");
  if (B / t > 35 || H / t > 35) bad.push(`chord B/t, H/t = ${fmt(B / t, 1)}, ${fmt(H / t, 1)} > 35`);
  if (H / B < 0.5 || H / B > 2) bad.push(`chord H/B = ${fmt(H / B, 2)} outside 0.5–2.0`);
  if (ch.Fy > 52) bad.push(`chord F_y = ${ch.Fy} ksi > 52`);
  if (!duct(ch)) bad.push(`chord F_y/F_u = ${fmt(ch.Fy / ch.Fu, 3)} > 0.8`);
  for (const b of brs) {
    const s = b.m.s;
    const sl = Math.max(s.bf, s.d) / s.tw;
    const lim = b.P < 0 ? Math.min(35, 1.25 * Math.sqrt(E / b.m.Fy)) : 35;
    if (b.theta < 30) bad.push(`${s.name}: θ = ${fmt(b.theta, 1)}° < 30°`);
    if (sl > lim) bad.push(`${s.name}: b/t = ${fmt(sl, 1)} > ${fmt(lim, 1)}`);
    if (s.d / s.bf < 0.5 || s.d / s.bf > 2) bad.push(`${s.name}: H_b/B_b outside 0.5–2.0`);
    if (b.m.Fy > 52) bad.push(`${s.name}: F_yb > 52 ksi`);
    if (!duct(b.m)) bad.push(`${s.name}: F_yb/F_ub > 0.8`);
    const wr = gap === undefined ? 0.25 : 0.1 + gamma / 50;
    if (Math.min(s.bf, s.d) / B < wr) bad.push(`${s.name}: B_b/B = ${fmt(Math.min(s.bf, s.d) / B, 3)} < ${fmt(wr, 3)}`);
  }
  if (gap !== undefined) {
    const beff = brs.reduce((a, b) => a + b.m.s.bf + b.m.s.d, 0) / (4 * B);
    const tsum = brs.reduce((a, b) => a + b.m.s.tw, 0);
    const [w1, w2] = brs.map((b) => b.m.s.bf);
    if (beff < 0.35) bad.push(`β_eff = ${fmt(beff, 3)} < 0.35`);
    if (gap / B < 0.5 * (1 - beff))
      bad.push(`ζ = g/B = ${fmt(gap / B, 3)} < 0.5(1 − β_eff) = ${fmt(0.5 * (1 - beff), 3)}`);
    if (gap < tsum) bad.push(`gap g = ${fmt(gap, 3)} in < t_b1 + t_b2 = ${fmt(tsum, 3)} in (overlap not covered)`);
    if (Math.min(w1, w2) < 0.63 * Math.max(w1, w2)) bad.push("smaller B_b < 0.63 × larger B_b");
  }
  return bad;
}
