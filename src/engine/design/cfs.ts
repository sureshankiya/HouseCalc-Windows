/**
 * Cold-formed steel section strength, AISI S100-16 (ASD / LRFD), kip and in.
 *
 *  - Sections: SSMA studs (S, lipped C), tracks (T, unlipped C) and lipped Z purlins, centre-line
 *    geometry with rounded corners (inside radius R), thin-walled properties computed numerically
 *    (A, I, centroid, shear centre, J, C_w).
 *  - Local buckling, effective width (Appendix 1): stiffened flange with a simple-lip edge stiffener
 *    (1.3: S, I_a, R_I, n, k), lip as an unstiffened element (k = 0.43, uniform at the lip-root
 *    stress — conservative for the stress gradient), web under stress gradient (1.1.2: k, b₁, b₂),
 *    unstiffened track flanges (k = 0.43); iterated on the neutral axis; S_e at the compression
 *    fibre stress F_n (tension-first yielding allowed for). M_nℓ = S_e F_n (F2.3.1).
 *  - Lateral-torsional buckling F2.1: F_cre for singly symmetric C (C_b r_o A √(σ_ey σ_t)/S_f) or
 *    point-symmetric Z (C_b π² E d I_yc / (2 S_f L²)); F_n per F2.1 (2.78 F_y / 0.56 F_y).
 *  - Distortional buckling F4.1 with M_crd = S_f F_crd from the analytical flange model of
 *    Section 2.3.3.3 (k_φfe, k_φwe, k_φfg, k_φwg; L = min(L_cr, L_m), k_φ = 0, β = 1.0).
 *  - Shear G2.1: F_v by h/t against √(E k_v/F_y), k_v = 5.34.
 *
 * shortcut: AISI S100-16 provisions entered from memory (the Specification was not available in this
 * session); results carry CFS_VERIFY until checked against S100 / the SSMA-SFIA tables.
 */

export const CFS_VERIFY = "VERIFY: AISI S100-16 provisions entered without the Specification text";
export const E_CFS = 29500;
const G_CFS = 11300;
const MU = 0.3;

export type CfsShapeType = "S" | "T" | "Z";

export interface CfsGeometry {
  type: CfsShapeType;
  /** out-to-out depth, flange width, lip length (out-to-out), in */
  D: number;
  B: number;
  d: number;
  t: number;
  /** inside bend radius, in */
  R: number;
  /** lip angle to the flange, degrees (90 for SSMA studs) */
  theta: number;
}

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  tag: "web" | "flangeT" | "flangeB" | "lipT" | "lipB" | "corner";
}

export interface CfsProps {
  A: number;
  /** centroid, from mid-depth of the web centre line */
  xc: number;
  yc: number;
  Ix: number;
  Iy: number;
  Ixy: number;
  Sx: number;
  rx: number;
  ry: number;
  J: number;
  Cw: number;
  /** shear centre relative to the centroid, in */
  xo: number;
  yo: number;
  ro: number;
}

/* ------------------------------ geometry ------------------------------ */

/** centre-line path (straight segments; corners as 12 chords), lower half reversed + upper half */
export function cfsPath(g: CfsGeometry): Seg[] {
  const { D, B, t, R, type } = g;
  const h = D - t;
  // flange centre line: to the lip centre line (B − t) or to the free edge (B − t/2)
  const b = type === "T" ? B - t / 2 : B - t;
  const rc = R + t / 2;
  const th = ((type === "T" ? 0 : g.theta) * Math.PI) / 180;
  const c = g.d - t / 2;
  const half = (sy: 1 | -1): Seg[] => {
    // from the web mid-depth toward the flange at y = sy h/2; flange to +x (S, T; Z top) or −x (Z bottom)
    const sx = type === "Z" && sy < 0 ? -1 : 1;
    const out: Seg[] = [];
    let x = 0;
    let y = 0;
    let a = sy > 0 ? Math.PI / 2 : -Math.PI / 2;
    const line = (L: number, tag: Seg["tag"]) => {
      if (L <= 1e-9) return;
      const x1 = x + L * Math.cos(a);
      const y1 = y + L * Math.sin(a);
      out.push({ x0: x, y0: y, x1, y1, tag });
      [x, y] = [x1, y1];
    };
    const arc = (turn: number) => {
      if (rc <= 1e-9 || Math.abs(turn) < 1e-9) {
        a += turn;
        return;
      }
      const n = 12;
      for (let k = 0; k < n; k++) {
        const chord = 2 * rc * Math.sin(Math.abs(turn) / n / 2);
        a += turn / n / 2;
        line(chord, "corner");
        a += turn / n / 2;
      }
    };
    // turning from the web (vertical) into the flange (toward sx): +90° or −90°
    const toFlange = (sy > 0 ? -1 : 1) * sx * (Math.PI / 2);
    const tanHalf = Math.tan(th / 2);
    line(h / 2 - rc, "web");
    arc(toFlange);
    const lipped = type !== "T";
    line(b - rc - (lipped ? rc * tanHalf : 0), sy > 0 ? "flangeT" : "flangeB");
    if (lipped) {
      // lip turns back toward the web side of the flange plane by θ
      arc(Math.sign(toFlange) * th);
      line(c - rc * tanHalf, sy > 0 ? "lipT" : "lipB");
    }
    return out;
  };
  const lower = half(-1)
    .reverse()
    .map((s) => ({ ...s, x0: s.x1, y0: s.y1, x1: s.x0, y1: s.y0 }));
  return [...lower, ...half(1)];
}

const len = (s: Seg) => Math.hypot(s.x1 - s.x0, s.y1 - s.y0);

/** area and second moments about the origin's axes, then about the centroid */
function areaProps(segs: Seg[], t: number) {
  let A = 0;
  let Sx = 0;
  let Sy = 0;
  let Ixx = 0;
  let Iyy = 0;
  let Ixy = 0;
  for (const s of segs) {
    const L = len(s);
    const a = L * t;
    const [xm, ym] = [(s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2];
    const [dx, dy] = [s.x1 - s.x0, s.y1 - s.y0];
    A += a;
    Sx += a * ym;
    Sy += a * xm;
    Ixx += a * (ym * ym + (dy * dy) / 12);
    Iyy += a * (xm * xm + (dx * dx) / 12);
    Ixy += a * (xm * ym + (dx * dy) / 12);
  }
  const xc = Sy / A;
  const yc = Sx / A;
  return { A, xc, yc, Ix: Ixx - A * yc * yc, Iy: Iyy - A * xc * xc, Ixy: Ixy - A * xc * yc };
}

/** ∫ f g dA over a segment with f, g linear: L t (f0 g0/3 + (f0 g1 + f1 g0)/6 + f1 g1/3) */
const lin2 = (L: number, t: number, f0: number, f1: number, g0: number, g1: number) =>
  L * t * ((f0 * g0) / 3 + (f0 * g1 + f1 * g0) / 6 + (f1 * g1) / 3);

/** gross thin-walled properties: sectorial coordinates for the shear centre and C_w */
export function cfsProps(g: CfsGeometry): CfsProps {
  const segs = cfsPath(g);
  const t = g.t;
  const p = areaProps(segs, t);
  const sect = (px: number, py: number) => {
    const w: number[] = [0];
    segs.forEach((s, i) => {
      w.push(w[i] + ((s.x0 - px) * (s.y1 - py) - (s.x1 - px) * (s.y0 - py)));
    });
    return w;
  };
  // pole at the centroid → shear centre
  const w = sect(p.xc, p.yc);
  let Iwx = 0;
  let Iwy = 0;
  segs.forEach((s, i) => {
    const L = len(s);
    Iwx += lin2(L, t, w[i], w[i + 1], s.y0 - p.yc, s.y1 - p.yc);
    Iwy += lin2(L, t, w[i], w[i + 1], s.x0 - p.xc, s.x1 - p.xc);
  });
  const det = p.Ix * p.Iy - p.Ixy * p.Ixy;
  // x_s = ∫ωy dA / I_x, y_s = −∫ωx dA / I_y for principal axes; general form with I_xy
  const xo = (p.Iy * Iwx - p.Ixy * Iwy) / det;
  const yo = -(p.Ix * Iwy - p.Ixy * Iwx) / det;
  // pole at the shear centre, normalised
  const ws = sect(p.xc + xo, p.yc + yo);
  let Iw = 0;
  let Iww = 0;
  segs.forEach((s, i) => {
    const L = len(s);
    Iw += (L * t * (ws[i] + ws[i + 1])) / 2;
    Iww += lin2(L, t, ws[i], ws[i + 1], ws[i], ws[i + 1]);
  });
  const Cw = Iww - (Iw * Iw) / p.A;
  const J = segs.reduce((a, s) => a + (len(s) * t ** 3) / 3, 0);
  const rx = Math.sqrt(p.Ix / p.A);
  const ry = Math.sqrt(p.Iy / p.A);
  return {
    ...p,
    Sx: p.Ix / (g.D / 2 - p.yc),
    rx,
    ry,
    J,
    Cw,
    xo,
    yo,
    ro: Math.sqrt(rx * rx + ry * ry + xo * xo + yo * yo),
  };
}

/* ------------------------------ effective width ------------------------------ */

const rho = (lam: number) => (lam <= 0.673 ? 1 : Math.max(0, (1 - 0.22 / lam) / lam));
const lambda = (k: number, w: number, t: number, f: number) => (1.052 / Math.sqrt(k)) * (w / t) * Math.sqrt(f / E_CFS);

/**
 * Appendix 1, 1.3: uniformly compressed flange (flat width w) with a simple-lip edge stiffener (flat d_l,
 * overall lip depth D), at stress f; the lip itself as an unstiffened element (k = 0.43) at f.
 */
export function flangeWithLip(wf: number, wl: number, t: number, f: number, thetaDeg: number, D: number) {
  const lamL = lambda(0.43, wl, t, f);
  const dsp = rho(lamL) * wl;
  const S = 1.28 * Math.sqrt(E_CFS / f);
  const wt = wf / t;
  if (wt <= 0.328 * S)
    return {
      b: wf,
      ds: dsp,
      RI: 1,
      k: 4,
      lines: [
        `flange w/t = ${wt.toFixed(2)} ≤ 0.328S = ${(0.328 * S).toFixed(2)}: fully effective, d_s = d_s' = ${dsp.toFixed(3)} in`,
      ],
    };
  const th = (thetaDeg * Math.PI) / 180;
  const Ia = Math.min(399 * t ** 4 * (wt / S - 0.328) ** 3, t ** 4 * (115 * (wt / S) + 5));
  const Is = (wl ** 3 * t * Math.sin(th) ** 2) / 12;
  const RI = Math.min(1, Is / Ia);
  const n = Math.max(1 / 3, 0.582 - wt / (4 * S));
  const Dw = D / wf;
  const k = Math.min(4, (Dw <= 0.25 ? 3.57 : 4.82 - 5 * Dw) * RI ** n + 0.43);
  const lam = lambda(k, wf, t, f);
  const b = rho(lam) * wf;
  const ds = dsp * RI;
  return {
    b,
    ds,
    RI,
    k,
    lines: [
      `edge stiffener: S = 1.28√(E/f) = ${S.toFixed(2)}, I_a = ${Ia.toExponential(3)} in⁴, I_s = ${Is.toExponential(3)} in⁴, R_I = ${RI.toFixed(3)}, n = ${n.toFixed(3)}, k = ${k.toFixed(3)}`,
      `flange w/t = ${wt.toFixed(2)}, λ = ${lam.toFixed(3)}, b = ρw = ${b.toFixed(3)} in; lip d_s' = ${dsp.toFixed(3)}, d_s = d_s' R_I = ${ds.toFixed(3)} in`,
    ],
  };
}

export interface EffectiveResult {
  /** compression-fibre stress used, ksi */
  f: number;
  Ie: number;
  /** distance from the effective neutral axis to the compression / tension fibre */
  yc: number;
  yt: number;
  Se: number;
  /** moment at f (compression fibre), kip-in */
  M: number;
  lines: string[];
}

/** effective section in major-axis bending, compression at the top, compression-fibre stress f (ksi) */
export function effectiveSection(g: CfsGeometry, f: number): EffectiveResult {
  const segs = cfsPath(g);
  const t = g.t;
  const top = g.D / 2;
  let yna = areaProps(segs, t).yc;
  let out: Seg[] = segs;
  let lines: string[] = [];
  for (let it = 0; it < 60; it++) {
    const sig = (y: number) => (f * (y - yna)) / (top - yna);
    lines = [];
    out = [];
    const fl = segs.find((s) => s.tag === "flangeT")!;
    const lip = segs.find((s) => s.tag === "lipT");
    const web = segs.find((s) => s.tag === "web" && s.y1 > s.y0 && s.y0 >= -1e-9)!;
    const webLow = segs.find((s) => s.tag === "web" && s.y1 > s.y0 && s.y0 < -1e-9)!;
    const ff = Math.max(sig(fl.y0), 1e-6);
    const wf = len(fl);
    // lip (unstiffened, k = 0.43 at the root stress) and the edge stiffener of the flange
    let bFl = wf;
    let dsLip = lip ? len(lip) : 0;
    if (g.type === "T") {
      const lam = lambda(0.43, wf, t, ff);
      bFl = rho(lam) * wf;
      lines.push(
        `flange (unstiffened, k = 0.43): w/t = ${(wf / t).toFixed(2)}, λ = ${lam.toFixed(3)}, b = ${bFl.toFixed(3)} in`,
      );
    } else if (lip) {
      const e = flangeWithLip(wf, len(lip), t, ff, g.theta, g.d);
      bFl = e.b;
      dsLip = e.ds;
      lines.push(...e.lines);
    }
    // web under stress gradient (upper flat end f1, lower flat end f2)
    const yTop = web.y1;
    const yBot = webLow.y0;
    const f1 = sig(yTop);
    const f2 = sig(yBot);
    const wWeb = yTop - yBot;
    let cut: [number, number] | undefined;
    if (f1 > 0) {
      if (f2 < 0) {
        const psi = Math.abs(f2 / f1);
        const k = 4 + 2 * (1 + psi) ** 3 + 2 * (1 + psi);
        const lam = lambda(k, wWeb, t, f1);
        const be = rho(lam) * wWeb;
        const b1 = be / (3 + psi);
        const b2 = g.D / g.B <= 4 ? (psi > 0.236 ? be / 2 : be - b1) : be / (1 + psi) - b1;
        const comp = yTop - yna;
        if (b1 + b2 < comp) cut = [yTop - b1, yna + b2];
        lines.push(
          `web: ψ = ${psi.toFixed(3)}, k = ${k.toFixed(2)}, h/t = ${(wWeb / t).toFixed(1)}, λ = ${lam.toFixed(3)}, b_e = ${be.toFixed(3)}, b₁ = ${b1.toFixed(3)}, b₂ = ${b2.toFixed(3)} in — ${cut ? `ineffective ${(cut[0] - cut[1]).toFixed(3)} in` : "fully effective"}`,
        );
      } else {
        const lam = lambda(4, wWeb, t, f1);
        const be = rho(lam) * wWeb;
        if (be < wWeb) cut = [yTop - be / 2, yBot + be / 2];
        lines.push(`web fully in compression: k = 4, b_e = ${be.toFixed(3)} in`);
      }
    }
    for (const s of segs) {
      if (s === fl) {
        // flange is level: only its effective length matters
        const r = bFl / wf;
        out.push({ ...s, x1: s.x0 + (s.x1 - s.x0) * r, y1: s.y0 + (s.y1 - s.y0) * r });
      } else if (lip && s === lip) {
        const r = dsLip / len(s);
        out.push({ ...s, x1: s.x0 + (s.x1 - s.x0) * r, y1: s.y0 + (s.y1 - s.y0) * r });
      } else if ((s === web || s === webLow) && cut) {
        const [hi, lo] = cut;
        if (s.y0 < lo) out.push({ ...s, y1: Math.min(s.y1, lo) });
        if (s.y1 > hi) out.push({ ...s, y0: Math.max(s.y0, hi) });
      } else out.push(s);
    }
    const p = areaProps(out, t);
    const done = Math.abs(p.yc - yna) < 1e-8;
    yna = p.yc;
    if (done) break;
  }
  const p = areaProps(out, t);
  const yc = top - yna;
  const yt = yna + g.D / 2;
  return { f, Ie: p.Ix, yc, yt, Se: p.Ix / yc, M: (p.Ix * f) / yc, lines };
}

/** effective section at F_n with first yield in tension allowed for (F2.3.1, Procedure I) */
export function nominalLocal(g: CfsGeometry, Fy: number, Fn: number) {
  let e = effectiveSection(g, Fn);
  // tension fibre reaches F_y first: lower the compression stress until it does not exceed F_y
  for (let i = 0; i < 30 && (e.f * e.yt) / e.yc > Fy * (1 + 1e-9); i++) e = effectiveSection(g, (Fy * e.yc) / e.yt);
  return e;
}

/** I_e at the compression-fibre stress where the effective section carries M (serviceability L2) */
export function effectiveAt(g: CfsGeometry, M: number, Fy: number) {
  let f = Math.min(Fy, M / cfsProps(g).Sx);
  let e = effectiveSection(g, f);
  for (let i = 0; i < 40; i++) {
    const fn = Math.min(Fy, (M * e.yc) / e.Ie);
    if (Math.abs(fn - f) < 1e-6) break;
    f = fn;
    e = effectiveSection(g, f);
  }
  return e;
}

/* ------------------------------ global, distortional, shear ------------------------------ */

/** F2.1 lateral-torsional buckling stress F_cre (ksi); L in in. (K = 1), C_b */
export function ltbFcre(g: CfsGeometry, p: CfsProps, L: number, Cb: number) {
  if (g.type === "Z") return (Cb * Math.PI ** 2 * E_CFS * g.D * (p.Iy / 2)) / (2 * p.Sx * L * L);
  const sey = (Math.PI ** 2 * E_CFS) / (L / p.ry) ** 2;
  const st = (G_CFS * p.J + (Math.PI ** 2 * E_CFS * p.Cw) / (L * L)) / (p.A * p.ro * p.ro);
  return (Cb * p.ro * p.A * Math.sqrt(sey * st)) / p.Sx;
}

/** F2.1 F_n from F_cre */
export function ltbFn(Fy: number, Fcre: number) {
  if (Fcre >= 2.78 * Fy) return Fy;
  if (Fcre > 0.56 * Fy) return (10 / 9) * Fy * (1 - (10 * Fy) / (36 * Fcre));
  return Fcre;
}

/** Section 2.3.3.3 analytical distortional buckling of a lipped C / Z flange in bending; L_m = brace spacing (in.) */
export function distortional(g: CfsGeometry, p: CfsProps, Fy: number, Lm = Infinity) {
  const t = g.t;
  const b = g.B - t;
  const d = g.d - t / 2;
  const th = (g.theta * Math.PI) / 180;
  const ho = g.D;
  // flange + lip as a column; junction with the web at the origin, flange along +x, lip back toward the web side
  const parts = [
    { A: b * t, x: b / 2, y: 0, Ixo: (b * t ** 3) / 12, Iyo: (t * b ** 3) / 12, Ixyo: 0 },
    {
      A: d * t,
      x: b + (d / 2) * Math.cos(th),
      y: -(d / 2) * Math.sin(th),
      Ixo: (t * d ** 3 * Math.sin(th) ** 2) / 12,
      Iyo: (t * d ** 3 * Math.cos(th) ** 2) / 12,
      Ixyo: (-t * d ** 3 * Math.sin(th) * Math.cos(th)) / 12,
    },
  ];
  const Af = parts[0].A + parts[1].A;
  const xc = (parts[0].A * parts[0].x + parts[1].A * parts[1].x) / Af;
  const yc = (parts[0].A * parts[0].y + parts[1].A * parts[1].y) / Af;
  let Ixf = 0;
  let Iyf = 0;
  let Ixyf = 0;
  for (const q of parts) {
    Ixf += q.Ixo + q.A * (q.y - yc) ** 2;
    Iyf += q.Iyo + q.A * (q.x - xc) ** 2;
    Ixyf += q.Ixyo + q.A * (q.x - xc) * (q.y - yc);
  }
  const Jf = (b * t ** 3) / 3 + (d * t ** 3) / 3;
  const Cwf = 0;
  // shear centre of the flange-lip angle at their junction (b, 0)
  const xof = b - xc;
  const yof = 0 - yc;
  const hxf = 0 - xc;
  const e = xof - hxf;
  const base = Ixf * e * e + Cwf - ((Ixyf * Ixyf) / Iyf) * e * e;
  const Lcr = (((4 * Math.PI ** 4 * ho * (1 - MU * MU)) / t ** 3) * base + (Math.PI ** 4 * ho ** 4) / 720) ** 0.25;
  const L = Math.min(Lcr, Lm);
  const pl = Math.PI / L;
  const kfe =
    pl ** 4 * (E_CFS * Ixf * e * e + E_CFS * Cwf - E_CFS * ((Ixyf * Ixyf) / Iyf) * e * e) + pl ** 2 * G_CFS * Jf;
  const kwe =
    ((E_CFS * t ** 3) / (12 * (1 - MU * MU))) * (3 / ho + pl ** 2 * ((19 * ho) / 60) + pl ** 4 * (ho ** 3 / 240));
  const kfg =
    pl ** 2 * (Af * (e * e * (Ixyf / Iyf) ** 2 - 2 * yof * e * (Ixyf / Iyf) + hxf * hxf + yof * yof) + Ixf + Iyf);
  const xi = 2; // symmetric bending: ξ_web = (f₁ − f₂)/f₁
  const r = L / ho;
  const kwg =
    ((ho * t * Math.PI ** 2) / 13440) *
    (((45360 * (1 - xi) + 62160) * r * r + 448 * Math.PI ** 2 + (1 / (r * r)) * (53 + 3 * (1 - xi)) * Math.PI ** 4) /
      (Math.PI ** 4 + 28 * Math.PI ** 2 * r * r + 420 * r ** 4));
  const Fcrd = (kfe + kwe) / (kfg + kwg);
  const My = p.Sx * Fy;
  const Mcrd = p.Sx * Fcrd;
  const ld = Math.sqrt(My / Mcrd);
  const Mnd = ld <= 0.673 ? My : (1 - 0.22 * Math.sqrt(Mcrd / My)) * Math.sqrt(Mcrd / My) * My;
  return { Lcr, L, Fcrd, Mcrd, My, ld, Mnd, kfe, kwe, kfg, kwg };
}

/** G2.1 nominal shear of the web, kip */
export function shearCfs(g: CfsGeometry, Fy: number) {
  const t = g.t;
  const h = g.D - 2 * (g.R + t);
  const ht = h / t;
  const kv = 5.34;
  const a = Math.sqrt((E_CFS * kv) / Fy);
  const Fv =
    ht <= a ? 0.6 * Fy : ht <= 1.51 * a ? (0.6 * Math.sqrt(E_CFS * kv * Fy)) / ht : (0.904 * E_CFS * kv) / (ht * ht);
  return { h, ht, Fv, Vn: Fv * h * t };
}

/* ------------------------------ SSMA designations ------------------------------ */

/** SSMA design thickness by mils (minimum base-metal / 0.95) */
export const SSMA_T: Record<number, number> = {
  18: 0.0188,
  27: 0.0283,
  30: 0.0312,
  33: 0.0346,
  43: 0.0451,
  54: 0.0566,
  68: 0.0713,
  97: 0.1017,
  118: 0.1242,
};
/** SSMA stud lip by flange code, in */
const SSMA_LIP: Record<number, number> = { 125: 0.188, 137: 0.375, 162: 0.5, 200: 0.625, 250: 0.625, 300: 0.625 };
const flangeOf = (code: number) => (code === 162 ? 1.625 : code === 137 ? 1.375 : code === 125 ? 1.25 : code / 100);

/** SSMA designation "600S162-54" / "600T200-54" → geometry; inside radius 1.5t; track depth = nominal + 2t */
export function ssmaGeometry(designation: string, lip?: number): CfsGeometry {
  const m = /^(\d{3,4})([ST])(\d{3})-(\d{2,3})$/.exec(designation.trim());
  if (!m) throw new Error(`${designation}: not an SSMA designation (e.g. 600S162-54, 600T200-54)`);
  const type = m[2] as "S" | "T";
  const mils = Number(m[4]);
  const t = SSMA_T[mils] ?? mils / 1000 / 0.95;
  const nominal = Number(m[1]) / 100;
  const fc = Number(m[3]);
  return {
    type,
    D: type === "T" ? nominal + 2 * t : nominal,
    B: flangeOf(fc),
    d: type === "T" ? 0 : (lip ?? SSMA_LIP[fc] ?? 0.5),
    t,
    R: 1.5 * t,
    theta: 90,
  };
}

/** product list offered in the editors: studs and tracks, 250–1200 depth, 33–118 mil */
export const SSMA_STUDS: string[] = [250, 350, 362, 400, 550, 600, 800, 1000, 1200].flatMap((dp) =>
  [125, 162, 200, 250, 300]
    .filter((f) => !(f === 125 && dp > 362))
    .flatMap((f) => [33, 43, 54, 68, 97, 118].map((mi) => `${dp}S${f}-${mi}`)),
);
export const SSMA_TRACKS: string[] = [250, 350, 362, 400, 550, 600, 800, 1000, 1200].flatMap((dp) =>
  [125, 150, 200, 250, 300].flatMap((f) => [33, 43, 54, 68, 97, 118].map((mi) => `${dp}T${f}-${mi}`)),
);

/** allowable (ASD) section strengths of a fully braced member, lb and lb-in (SSMA table basis) */
export function cfsAllowable(g: CfsGeometry, FyKsi: number, Lm = Infinity) {
  const p = cfsProps(g);
  const loc = nominalLocal(g, FyKsi, FyKsi);
  const Ma = loc.M / 1.67;
  const dist = g.type === "T" ? undefined : distortional(g, p, FyKsi, Lm);
  const v = shearCfs(g, FyKsi);
  const serv = effectiveAt(g, Ma, FyKsi);
  return {
    props: p,
    local: loc,
    Ma: Ma * 1000,
    Mad: dist ? (dist.Mnd / 1.67) * 1000 : undefined,
    dist,
    Va: (v.Vn / 1.6) * 1000,
    shear: v,
    Ixe: serv.Ie,
    Sxe: loc.Se,
  };
}

/* ------------------------------ screws (J4.3) ------------------------------ */

/** nominal screw diameters, in (No. 8, 10, 12, 14 / 1/4) */
export const SCREW_D: Record<string, number> = { "No. 8": 0.164, "No. 10": 0.19, "No. 12": 0.216, "No. 14": 0.25 };

/**
 * AISI S100-16 J4.3.1 connection shear per screw, limited by tilting and bearing (kip, in, ksi):
 * t₁ in contact with the screw head, t₂ not. t₂/t₁ ≤ 1.0: min(4.2√(t₂³d)F_u2, 2.7t₁dF_u1, 2.7t₂dF_u2);
 * t₂/t₁ ≥ 2.5: min(2.7t₁dF_u1, 2.7t₂dF_u2); linear between. Ω = 3.0. Screw shear P_ss/3.0 (J4.3.2).
 */
export function screwShear(t1: number, t2: number, d: number, Fu1: number, Fu2: number, Pss?: number) {
  const tilt = 4.2 * Math.sqrt(t2 ** 3 * d) * Fu2;
  const b1 = 2.7 * t1 * d * Fu1;
  const b2 = 2.7 * t2 * d * Fu2;
  const lo = Math.min(tilt, b1, b2);
  const hi = Math.min(b1, b2);
  const r = t2 / t1;
  const Pns = r <= 1 ? lo : r >= 2.5 ? hi : lo + ((hi - lo) * (r - 1)) / 1.5;
  const Pa = Math.min(Pns, Pss ?? Infinity) / 3.0;
  return {
    tilt,
    b1,
    b2,
    ratio: r,
    Pns,
    Pa,
    governs:
      Pss !== undefined && Pss < Pns ? "screw shear P_ss" : r < 2.5 && tilt === lo && lo < hi ? "tilting" : "bearing",
    inScope: d >= 0.08 && d <= 0.25,
  };
}
