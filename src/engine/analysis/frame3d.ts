/**
 * Linear-elastic 3D frame analysis by the direct stiffness method (the formulation of STAAD.Pro /
 * ETABS frame objects): 2-node beam-column elements, Euler-Bernoulli, or Timoshenko where the shear areas are
 * given, 6 DOF per node (UX UY UZ RX RY RZ),
 * member end releases by static condensation, nodal loads and partial trapezoidal / point member loads
 * in any global direction, one solution per load case.
 *
 * Units: coordinates ft, E / G psi, A in², I / J in⁴, distributed loads plf, point loads lb, nodal
 * moments lb-ft. Results: displacements in / rad, forces lb, moments lb-ft. Global Z is up.
 *
 * Local axes (STAAD convention for a Z-up model): x along i → j; for a non-vertical member z is
 * horizontal (x × Z) and y = z × x points up, so gravity bends it about local z (major axis, Iz);
 * for a vertical member y is global X. Internal forces: N tension +, Vy = Σ forces along +y left of the
 * cut, Mz sagging + (bottom fibre in tension for a horizontal member).
 *
 * The global system is solved by a skyline LDLᵀ factorization after reverse Cuthill-McKee node
 * ordering. A node may stand on a vertical soil spring (kz). A DOF with no stiffness (a node where every member end is released, or a mechanism) is
 * restrained automatically and reported, as the commercial programs do.
 */

export type Vec3 = [number, number, number];
export type Six = [number, number, number, number, number, number];
/** true = restrained (support) / released (member end) */
export type Dofs = [boolean, boolean, boolean, boolean, boolean, boolean];

export interface FrameNode {
  x: number;
  y: number;
  z: number;
  fix?: Dofs;
  /** vertical spring to the ground, lb/in */
  kz?: number;
}

export interface FrameElement {
  i: number;
  j: number;
  E: number;
  G: number;
  A: number;
  /** minor (local y-axis) and major (local z-axis) moments of inertia, in⁴ */
  Iy: number;
  Iz: number;
  J: number;
  /** shear areas for loads along local y and z, in²; absent: no shear deformation */
  Ay?: number;
  Az?: number;
  relI?: Dofs;
  relJ?: Dofs;
}

export type FrameLoad =
  | { kind: "node"; node: number; F: Six }
  /** distributed on [x1, x2] ft from end i, plf, along the global direction dir */
  | { kind: "dist"; el: number; x1: number; x2: number; w1: number; w2: number; dir: Vec3 }
  | { kind: "point"; el: number; x: number; P: number; dir: Vec3 };

export interface FrameCase {
  id: string;
  loads: FrameLoad[];
}

export interface CaseSolution {
  id: string;
  /** node displacements: in (UX UY UZ), rad (RX RY RZ) */
  d: Six[];
  /** support reactions (restrained DOFs, auto restraints and springs included): lb, lb-ft */
  R: Six[];
  /** member end forces on the member, local axes: [i end (Fx Fy Fz Mx My Mz), j end], lb and lb-ft */
  end: [Six, Six][];
}

export interface FrameSolution {
  cases: CaseSolution[];
  /** DOFs restrained for lack of stiffness: node and DOF (0-5) */
  auto: { node: number; dof: number }[];
  dofs: number;
  axes: { ex: Vec3; ey: Vec3; ez: Vec3; L: number }[];
}
export interface SolvedFrame extends FrameSolution {
  /** more load cases on the same factorized stiffness */
  respond: (cases: FrameCase[]) => CaseSolution[];
}

const FT = 12;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export function localAxes(a: Vec3, b: Vec3): { ex: Vec3; ey: Vec3; ez: Vec3; L: number } {
  const v = sub(b, a);
  const L = Math.hypot(...v);
  const ex = unit(v);
  const vertical = Math.abs(ex[2]) > 0.999;
  const ez = vertical ? unit(cross(ex, [1, 0, 0])) : unit(cross(ex, [0, 0, 1]));
  const ey = cross(ez, ex);
  return { ex, ey, ez, L };
}

/** Φ = 12 E I / (G A_s L²) of bending along local y and z; 0 without shear deformation */
const phiOf = (e: FrameElement, L: number): [number, number] => [
  e.Ay ? (12 * e.E * e.Iz) / (e.G * e.Ay * L ** 2) : 0,
  e.Az ? (12 * e.E * e.Iy) / (e.G * e.Az * L ** 2) : 0,
];

/** local 12×12 stiffness, lb / in units */
function localK(e: FrameElement, L: number): number[][] {
  const k = Array.from({ length: 12 }, () => new Array(12).fill(0));
  const set = (r: number, c: number, v: number) => {
    k[r][c] += v;
    if (r !== c) k[c][r] += v;
  };
  const EA = (e.E * e.A) / L;
  const GJ = (e.G * e.J) / L;
  set(0, 0, EA);
  set(6, 6, EA);
  set(0, 6, -EA);
  set(3, 3, GJ);
  set(9, 9, GJ);
  set(3, 9, -GJ);
  const [fy, fz] = phiOf(e, L);
  const z = (e.E * e.Iz) / (1 + fy);
  set(1, 1, (12 * z) / L ** 3);
  set(7, 7, (12 * z) / L ** 3);
  set(1, 7, (-12 * z) / L ** 3);
  set(1, 5, (6 * z) / L ** 2);
  set(1, 11, (6 * z) / L ** 2);
  set(5, 7, (-6 * z) / L ** 2);
  set(7, 11, (-6 * z) / L ** 2);
  set(5, 5, ((4 + fy) * z) / L);
  set(11, 11, ((4 + fy) * z) / L);
  set(5, 11, ((2 - fy) * z) / L);
  const y = (e.E * e.Iy) / (1 + fz);
  set(2, 2, (12 * y) / L ** 3);
  set(8, 8, (12 * y) / L ** 3);
  set(2, 8, (-12 * y) / L ** 3);
  set(2, 4, (-6 * y) / L ** 2);
  set(2, 10, (-6 * y) / L ** 2);
  set(4, 8, (6 * y) / L ** 2);
  set(8, 10, (6 * y) / L ** 2);
  set(4, 4, ((4 + fz) * y) / L);
  set(10, 10, ((4 + fz) * y) / L);
  set(4, 10, ((2 - fz) * y) / L);
  return k;
}

/** fixed-end forces (on the member, local, lb / lb-in) of a local force vector p at a in from end i */
function fefPoint(p: Vec3, a: number, L: number, out: number[]) {
  const b = L - a;
  const [px, py, pz] = p;
  out[0] -= (px * b) / L;
  out[6] -= (px * a) / L;
  out[1] -= (py * b * b * (L + 2 * a)) / L ** 3;
  out[7] -= (py * a * a * (L + 2 * b)) / L ** 3;
  out[5] -= (py * a * b * b) / L ** 2;
  out[11] += (py * a * a * b) / L ** 2;
  out[2] -= (pz * b * b * (L + 2 * a)) / L ** 3;
  out[8] -= (pz * a * a * (L + 2 * b)) / L ** 3;
  out[4] += (pz * a * b * b) / L ** 2;
  out[10] -= (pz * a * a * b) / L ** 2;
}

const GAUSS: [number, number][] = [
  [-Math.sqrt(3 / 5), 5 / 9],
  [0, 8 / 9],
  [Math.sqrt(3 / 5), 5 / 9],
];

/** a member load in local components, in / lb units: points and linear pieces */
interface LocalLoad {
  /** in from end i */
  x1: number;
  x2: number;
  /** lb/in at x1, x2 (local x y z); a point load has x1 = x2 and w1 = force, lb */
  w1: Vec3;
  w2: Vec3;
  point: boolean;
}

/** fixed-end forces with shear deformation: the end rotations of the simple span stay, the end stiffness changes */
function shearFef(f: number[], L: number, [fy, fz]: [number, number]): number[] {
  for (const [phi, v, m, s] of [
    [fy, 1, 5, 1],
    [fz, 2, 4, -1],
  ]) {
    if (!phi) continue;
    // both ends together, the part that shear deformation takes off
    const d = ((phi / 2) * (f[m] + f[m + 6])) / (1 + phi);
    f[m] -= d;
    f[m + 6] -= d;
    f[v] -= (s * 2 * d) / L;
    f[v + 6] += (s * 2 * d) / L;
  }
  return f;
}

function fefOf(loads: LocalLoad[], L: number): number[] {
  const f = new Array(12).fill(0);
  for (const ld of loads) {
    if (ld.point) {
      fefPoint(ld.w1, Math.min(L, Math.max(0, ld.x1)), L, f);
      continue;
    }
    // exact for a linear load: the point-load formulas are cubic in a
    const h = (ld.x2 - ld.x1) / 2;
    const c = (ld.x1 + ld.x2) / 2;
    for (const [g, wt] of GAUSS) {
      const x = c + g * h;
      const t = (x - ld.x1) / (2 * h || 1);
      const w: Vec3 = [0, 1, 2].map((k) => (ld.w1[k] + (ld.w2[k] - ld.w1[k]) * t) * wt * h) as Vec3;
      fefPoint(w, x, L, f);
    }
  }
  return f;
}

/** static condensation of released DOFs: K* = Kkk − Kkr Krr⁻¹ Krk, F* = Fk − Kkr Krr⁻¹ Fr */
function condense(k: number[][], f: number[], rel: number[]): void {
  if (!rel.length) return;
  const keep = [...Array(12).keys()].filter((i) => !rel.includes(i));
  const n = rel.length;
  // Krr⁻¹ [Krk | Fr] by Gauss-Jordan
  const M = rel.map((r) => [...rel.map((c) => k[r][c]), ...keep.map((c) => k[r][c]), f[r]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const p = M[col][col];
    if (Math.abs(p) < 1e-12) throw new Error("Member end releases make the member a mechanism");
    for (let c = 0; c < M[col].length; c++) M[col][c] /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const fct = M[r][col];
      if (fct) for (let c = 0; c < M[r].length; c++) M[r][c] -= fct * M[col][c];
    }
  }
  const knew = keep.map((r) => keep.map((c, ci) => k[r][c] - rel.reduce((s, q, qi) => s + k[r][q] * M[qi][n + ci], 0)));
  const fnew = keep.map((r) => f[r] - rel.reduce((s, q, qi) => s + k[r][q] * M[qi][n + keep.length], 0));
  for (let r = 0; r < 12; r++) for (let c = 0; c < 12; c++) k[r][c] = 0;
  keep.forEach((r, ri) => {
    keep.forEach((c, ci) => (k[r][c] = knew[ri][ci]));
    f[r] = fnew[ri];
  });
  for (const r of rel) f[r] = 0;
}

const releasedOf = (e: FrameElement) => [
  ...(e.relI ?? []).flatMap((v, i) => (v ? [i] : [])),
  ...(e.relJ ?? []).flatMap((v, i) => (v ? [i + 6] : [])),
];

/** transform rows: local = λ · global for each 3-block */
function toLocal(lam: Vec3[], v: number[]): number[] {
  const out = new Array(12).fill(0);
  for (let b = 0; b < 4; b++)
    for (let r = 0; r < 3; r++) out[3 * b + r] = dot(lam[r], [v[3 * b], v[3 * b + 1], v[3 * b + 2]]);
  return out;
}
function toGlobal(lam: Vec3[], v: number[]): number[] {
  const out = new Array(12).fill(0);
  for (let b = 0; b < 4; b++)
    for (let c = 0; c < 3; c++)
      out[3 * b + c] = lam[0][c] * v[3 * b] + lam[1][c] * v[3 * b + 1] + lam[2][c] * v[3 * b + 2];
  return out;
}

/** member loads of one element in local components, in / lb units */
function localLoads(loads: FrameLoad[], el: number, lam: Vec3[]): LocalLoad[] {
  const out: LocalLoad[] = [];
  const loc = (d: Vec3, s: number): Vec3 => [dot(lam[0], d) * s, dot(lam[1], d) * s, dot(lam[2], d) * s];
  for (const l of loads) {
    if (l.kind === "node" || l.el !== el) continue;
    if (l.kind === "point") out.push({ x1: l.x * FT, x2: l.x * FT, w1: loc(l.dir, l.P), w2: [0, 0, 0], point: true });
    else if (l.x2 > l.x1)
      out.push({ x1: l.x1 * FT, x2: l.x2 * FT, w1: loc(l.dir, l.w1 / FT), w2: loc(l.dir, l.w2 / FT), point: false });
  }
  return out;
}

/** reverse Cuthill-McKee node order (smaller skyline) */
function rcm(n: number, els: FrameElement[]): number[] {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const e of els) {
    adj[e.i].push(e.j);
    adj[e.j].push(e.i);
  }
  const seen = new Array(n).fill(false);
  const order: number[] = [];
  const byDeg = [...Array(n).keys()].sort((a, b) => adj[a].length - adj[b].length);
  for (const s of byDeg) {
    if (seen[s]) continue;
    seen[s] = true;
    const q = [s];
    while (q.length) {
      const v = q.shift()!;
      order.push(v);
      for (const w of [...new Set(adj[v])].sort((a, b) => adj[a].length - adj[b].length))
        if (!seen[w]) {
          seen[w] = true;
          q.push(w);
        }
    }
  }
  return order.reverse();
}

export function solveFrame(nodes: FrameNode[], els: FrameElement[], cases: FrameCase[]): SolvedFrame {
  const nn = nodes.length;
  const axes = els.map((e) =>
    localAxes([nodes[e.i].x, nodes[e.i].y, nodes[e.i].z], [nodes[e.j].x, nodes[e.j].y, nodes[e.j].z]),
  );
  for (const [k, a] of axes.entries()) if (a.L < 1e-6) throw new Error(`Element ${k + 1} has zero length`);

  // equation numbers: node order by RCM, restrained DOFs get none
  const eq = Array.from({ length: nn }, () => new Array(6).fill(-1));
  let n = 0;
  for (const v of rcm(nn, els)) for (let d = 0; d < 6; d++) if (!nodes[v].fix?.[d]) eq[v][d] = n++;

  const lamOf = (k: number): Vec3[] => [axes[k].ex, axes[k].ey, axes[k].ez];
  const Kloc = els.map((e, k) => localK(e, axes[k].L * FT));
  const rel = els.map(releasedOf);
  // condensed stiffness (load-independent): condense a zero load vector once
  const Kc = Kloc.map((k, idx) => {
    const kk = k.map((r) => [...r]);
    condense(kk, new Array(12).fill(0), rel[idx]);
    return kk;
  });
  // K_global = Tᵀ k T, T = blockdiag(λ, λ, λ, λ)
  const Kg = Kc.map((k, idx) => {
    const lam = lamOf(idx);
    const T = Array.from({ length: 12 }, (_, r) =>
      Array.from({ length: 12 }, (_, c) => (Math.floor(r / 3) === Math.floor(c / 3) ? lam[r % 3][c % 3] : 0)),
    );
    const kT = k.map((row) => T[0].map((_, c) => row.reduce((s, v, m) => s + v * T[m][c], 0)));
    return T[0].map((_, r) => T[0].map((_, c) => kT.reduce((s, row, m) => s + T[m][r] * row[c], 0)));
  });

  // skyline profile
  const first = new Array(n).fill(Infinity);
  const dofsOf = (e: FrameElement) => [...eq[e.i], ...eq[e.j]];
  for (const e of els) {
    const ds = dofsOf(e).filter((d) => d >= 0);
    const lo = Math.min(...ds);
    for (const d of ds) first[d] = Math.min(first[d], lo);
  }
  for (let j = 0; j < n; j++) if (!Number.isFinite(first[j])) first[j] = j;
  const ptr = new Int32Array(n + 1);
  for (let j = 0; j < n; j++) ptr[j + 1] = ptr[j] + (j - first[j] + 1);
  const A = new Float64Array(ptr[n]);
  const at = (i: number, j: number) => ptr[j] + (i - first[j]); // i ≤ j
  els.forEach((e, k) => {
    const ds = dofsOf(e);
    for (let r = 0; r < 12; r++)
      for (let c = 0; c < 12; c++) {
        const i = ds[r];
        const j = ds[c];
        if (i < 0 || j < 0 || i > j) continue;
        A[at(i, j)] += Kg[k][r][c];
      }
  });
  nodes.forEach((v, i) => {
    const q = eq[i][2];
    if (v.kz && q >= 0) A[at(q, q)] += v.kz;
  });
  const diag0 = Float64Array.from({ length: n }, (_, j) => A[at(j, j)]);
  const scale = Math.max(1e-30, ...diag0.map(Math.abs));

  // LDLᵀ (Bathe's active-column method); a vanishing pivot is restrained (its DOF has no stiffness)
  const auto: { node: number; dof: number }[] = [];
  const BIG = 1e30;
  for (let j = 0; j < n; j++) {
    const fj = first[j];
    for (let i = fj + 1; i < j; i++) {
      const m = Math.max(first[i], fj);
      let s = 0;
      for (let r = m; r < i; r++) s += A[at(r, i)] * A[at(r, j)];
      A[at(i, j)] -= s;
    }
    let d = A[at(j, j)];
    for (let i = fj; i < j; i++) {
      const g = A[at(i, j)];
      const l = g / A[at(i, i)];
      A[at(i, j)] = l;
      d -= l * g;
    }
    if (!(d > 1e-10 * Math.max(Math.abs(diag0[j]), scale * 1e-12))) {
      d = BIG;
      for (let v = 0; v < nn; v++) {
        const k = eq[v].indexOf(j);
        if (k >= 0) auto.push({ node: v, dof: k });
      }
    }
    A[at(j, j)] = d;
  }
  const solve = (b: Float64Array) => {
    for (let j = 0; j < n; j++) {
      let s = b[j];
      for (let i = first[j]; i < j; i++) s -= A[at(i, j)] * b[i];
      b[j] = s;
    }
    for (let j = 0; j < n; j++) b[j] /= A[at(j, j)];
    for (let j = n - 1; j >= 0; j--) {
      const v = b[j];
      for (let i = first[j]; i < j; i++) b[i] -= A[at(i, j)] * v;
    }
    return b;
  };
  const autoSet = new Set(auto.map((a) => `${a.node}|${a.dof}`));

  const solveCase = (cs: FrameCase): CaseSolution => {
    const F = new Float64Array(n);
    const nodal: Six[] = nodes.map(() => [0, 0, 0, 0, 0, 0]);
    for (const l of cs.loads)
      if (l.kind === "node") for (let d = 0; d < 6; d++) nodal[l.node][d] += d < 3 ? l.F[d] : l.F[d] * FT;
    // member loads: condensed fixed-end forces, sent to the nodes reversed
    const fef = els.map((_, k) => {
      const loads = localLoads(cs.loads, k, lamOf(k));
      const f = shearFef(fefOf(loads, axes[k].L * FT), axes[k].L * FT, phiOf(els[k], axes[k].L * FT));
      if (!loads.length) return f;
      condense(
        Kloc[k].map((r) => [...r]),
        f,
        rel[k],
      );
      return f;
    });
    els.forEach((e, k) => {
      const g = toGlobal(lamOf(k), fef[k]);
      for (let d = 0; d < 6; d++) {
        nodal[e.i][d] -= g[d];
        nodal[e.j][d] -= g[d + 6];
      }
    });
    nodal.forEach((v, i) =>
      v.forEach((x, d) => {
        if (eq[i][d] >= 0) F[eq[i][d]] += x;
      }),
    );
    const u = solve(F);
    const d: Six[] = nodes.map((_, i) => eq[i].map((q, k) => (q >= 0 && !autoSet.has(`${i}|${k}`) ? u[q] : 0)) as Six);
    const end: [Six, Six][] = els.map((e, k) => {
      const dl = toLocal(lamOf(k), [...d[e.i], ...d[e.j]]);
      const f = Kc[k].map((row, r) => row.reduce((s, v, c) => s + v * dl[c], 0) + fef[k][r]);
      const m = (v: number[]) => [v[0], v[1], v[2], v[3] / FT, v[4] / FT, v[5] / FT] as Six;
      return [m(f.slice(0, 6)), m(f.slice(6))];
    });
    // reactions: member end forces gathered at the node less the applied nodal loads
    const R: Six[] = nodes.map(() => [0, 0, 0, 0, 0, 0]);
    els.forEach((e, k) => {
      const ends = end[k];
      const g = toGlobal(
        lamOf(k),
        [...ends[0], ...ends[1]].map((v, i) => (i % 6 >= 3 ? v * FT : v)),
      );
      for (let q = 0; q < 6; q++) {
        R[e.i][q] += g[q];
        R[e.j][q] += g[q + 6];
      }
    });
    const Rout: Six[] = R.map(
      (r, i) =>
        r.map((v, q) => {
          const restrained = !!nodes[i].fix?.[q] || autoSet.has(`${i}|${q}`) || (q === 2 && !!nodes[i].kz);
          if (!restrained) return 0;
          // member loads already went to the nodes as −fef; the solver's nodal loads include them
          const applied = cs.loads.reduce(
            (s, l) => s + (l.kind === "node" && l.node === i ? (q < 3 ? l.F[q] : l.F[q] * FT) : 0),
            0,
          );
          const val = v - applied;
          return q < 3 ? val : val / FT;
        }) as Six,
    );
    return { id: cs.id, d, R: Rout, end };
  };
  const respond = (more: FrameCase[]) => more.map(solveCase);
  return { cases: respond(cases), auto, dofs: n, axes, respond };
}

/** internal forces and deflection along one element for one case, at stations x (ft from end i) */
export interface ElementForces {
  x: number[];
  N: number[];
  Vy: number[];
  Vz: number[];
  T: number[];
  My: number[];
  Mz: number[];
  /** deflection along local y and z, in (relative to nothing: absolute, end displacements included) */
  dy: number[];
  dz: number[];
}

/**
 * Stations: the ends, every load point and edge, and `n` equal divisions. Forces from statics on the
 * free body left of the cut; deflection by double integration of M / EI, less M / (G A_s) where the element has
 * shear areas, matched to the end translations.
 */
export function elementForces(
  e: FrameElement,
  k: number,
  sol: FrameSolution,
  cs: CaseSolution,
  loads: FrameLoad[],
  n = 20,
  /** extra stations, ft (other cases' load edges, so the cases can be combined station by station) */
  extra: number[] = [],
): ElementForces {
  const ax = sol.axes[k];
  const lam: Vec3[] = [ax.ex, ax.ey, ax.ez];
  const L = ax.L;
  const ls = localLoads(loads, k, lam).map((l) => ({ ...l, x1: l.x1 / FT, x2: l.x2 / FT })); // ft, lb/in → per ft below
  const cuts = new Set<number>([0, L]);
  for (let i = 1; i < n; i++) cuts.add((L * i) / n);
  for (const v of [...ls.flatMap((l) => [l.x1, l.x2]), ...extra]) if (v > 1e-6 && v < L - 1e-6) cuts.add(v);
  const x = [...cuts].sort((a, b) => a - b);
  const [fi] = cs.end[k];
  // resultant (force, moment arm) of loads left of s, local components; distributed in lb/in → lb/ft ×12
  const left = (s: number, at = false) => {
    const F: Vec3 = [0, 0, 0];
    const M: Vec3 = [0, 0, 0]; // Σ F·(s − ξ) for y and z
    for (const l of ls) {
      if (l.point) {
        if (l.x1 < s - 1e-9 || (at && l.x1 <= s + 1e-9) || (s >= L - 1e-9 && l.x1 <= L))
          for (let c = 0; c < 3; c++) {
            F[c] += l.w1[c];
            M[c] += l.w1[c] * (s - l.x1);
          }
        continue;
      }
      const a = l.x1;
      const b = Math.min(l.x2, s);
      if (b <= a) continue;
      const wAt = (c: number, xx: number) => (l.w1[c] + ((l.w2[c] - l.w1[c]) * (xx - l.x1)) / (l.x2 - l.x1)) * FT;
      for (let c = 0; c < 3; c++) {
        const wa = wAt(c, a);
        const wb = wAt(c, b);
        const f = ((wa + wb) / 2) * (b - a);
        F[c] += f;
        M[c] += f * (s - b) + ((b - a) ** 2 * (2 * wa + wb)) / 6;
      }
    }
    return { F, M };
  };
  const out: ElementForces = { x, N: [], Vy: [], Vz: [], T: [], My: [], Mz: [], dy: [], dz: [] };
  for (const s of x) {
    const { F, M } = left(s);
    out.N.push(-(fi[0] + F[0]));
    out.Vy.push(fi[1] + F[1]);
    out.Vz.push(fi[2] + F[2]);
    out.T.push(-fi[3]);
    out.Mz.push(-fi[5] + s * fi[1] + M[1]);
    out.My.push(-fi[4] - s * fi[2] - M[2]);
  }
  // deflection: v'' = Mz / EIz, w'' = −My / EIy (lb-in, in), fitted to the end translations. The moment between two
  // stations is the cubic with its end values and slopes (the shears), so the integration is exact for linear loads
  const di = toLocal(lam, [...cs.d[e.i], ...cs.d[e.j]]);
  const integ = (M: number[], V: number[], c: number, EI: number, As?: number) => {
    let slope = 0;
    const v = [0];
    for (let i = 1; i < x.length; i++) {
      const h = (x[i] - x[i - 1]) * FT;
      const [k0, k1] = [(M[i - 1] * FT) / EI, (M[i] * FT) / EI];
      // the shear just right of the first station: with a point load at it
      const [q0, q1] = [(V[i - 1] + left(x[i - 1], true).F[c] - left(x[i - 1]).F[c]) / EI, V[i] / EI];
      v.push(v[i - 1] + slope * h + (h * h * (7 * k0 + 3 * k1)) / 20 + (h ** 3 * (3 * q0 - 2 * q1)) / 60);
      slope += (h * (k0 + k1)) / 2 + (h * h * (q0 - q1)) / 12;
    }
    return As ? v.map((q, i) => q - ((M[i] - M[0]) * FT) / (e.G * As)) : v;
  };
  const fit = (v: number[], a: number, b: number) => v.map((vi, i) => vi + a + (b - a - v[v.length - 1]) * (x[i] / L));
  out.dy = fit(integ(out.Mz, out.Vy, 1, e.E * e.Iz, e.Ay), di[1], di[7]);
  out.dz = fit(
    integ(
      out.My.map((m) => -m),
      out.Vz,
      2,
      e.E * e.Iy,
      e.Az,
    ),
    di[2],
    di[8],
  );
  return out;
}
