/**
 * Linear-elastic 2D frame analysis by the direct stiffness method (first order).
 * Units are the caller's (HouseCalc: kip, in). Three DOF per node (u_x, u_y, θ_z);
 * prismatic Euler–Bernoulli elements with axial stiffness; uniform loads on elements in
 * global Y (gravity) and nodal loads. Element end forces are returned in local axes:
 * N (+ tension), V and M with the beam sign convention (M + sagging / tension on the
 * element's local −y face).
 */

export interface FrameNode {
  x: number;
  y: number;
  /** restrained DOF: [u_x, u_y, θ_z] */
  fix?: [boolean, boolean, boolean];
}

export interface FrameElement {
  i: number;
  j: number;
  E: number;
  A: number;
  I: number;
}

export interface FrameLoads {
  nodal?: Array<{ node: number; Fx?: number; Fy?: number; Mz?: number }>;
  /** uniform load per unit length of the element, global Y (negative = downward) */
  udl?: Array<{ elem: number; wy: number }>;
  /** point load on an element at distance a from node i, global Y */
  point?: Array<{ elem: number; a: number; Py: number }>;
}

export interface ElementResult {
  L: number;
  /** local end forces: axial tension N, shear V and moment M along the element (stations) */
  N: number;
  x: number[];
  V: number[];
  M: number[];
}

export interface FrameResult {
  /** nodal displacements [u_x, u_y, θ_z] */
  d: number[][];
  /** support reactions [R_x, R_y, M_z] per node (zero where free) */
  R: number[][];
  elements: ElementResult[];
}

/** Gaussian elimination with partial pivoting; solves K u = f in place. */
function solve(K: number[][], f: number[]): number[] {
  const n = f.length;
  const a = K.map((r, i) => [...r, f[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-12)
      throw new Error("Frame is unstable (singular stiffness matrix) — check supports and releases");
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = c + 1; r < n; r++) {
      const k = a[r][c] / a[c][c];
      for (let q = c; q <= n; q++) a[r][q] -= k * a[c][q];
    }
  }
  const u = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = a[r][n];
    for (let q = r + 1; q < n; q++) s -= a[r][q] * u[q];
    u[r] = s / a[r][r];
  }
  return u;
}

const STATIONS = 20;

/** `stations`: extra output positions per element (from node i), so several load cases share one station list. */
export function analyseFrame(
  nodes: FrameNode[],
  elems: FrameElement[],
  loads: FrameLoads,
  stations: number[][] = [],
): FrameResult {
  const nd = nodes.length * 3;
  const K = Array.from({ length: nd }, () => new Array(nd).fill(0));
  const F = new Array(nd).fill(0);
  const geo = elems.map((e) => {
    const dx = nodes[e.j].x - nodes[e.i].x;
    const dy = nodes[e.j].y - nodes[e.i].y;
    const L = Math.hypot(dx, dy);
    return { L, c: dx / L, s: dy / L };
  });
  // fixed-end forces in local axes per element: [N_i, V_i, M_i, N_j, V_j, M_j]
  const fef = elems.map(() => new Array(6).fill(0));
  const localUdl = elems.map(() => ({ wx: 0, wy: 0 }));
  const localPts: Array<Array<{ a: number; px: number; py: number }>> = elems.map(() => []);
  for (const u of loads.udl ?? []) {
    const { L, c, s } = geo[u.elem];
    // global Y load per unit length → local components (along / normal)
    const wx = u.wy * s;
    const wy = u.wy * c;
    localUdl[u.elem].wx += wx;
    localUdl[u.elem].wy += wy;
    const f = fef[u.elem];
    f[0] += (-wx * L) / 2;
    f[3] += (-wx * L) / 2;
    f[1] += (-wy * L) / 2;
    f[4] += (-wy * L) / 2;
    f[2] += (-wy * L * L) / 12;
    f[5] += (wy * L * L) / 12;
  }
  for (const p of loads.point ?? []) {
    const { L, c, s } = geo[p.elem];
    const px = p.Py * s;
    const py = p.Py * c;
    localPts[p.elem].push({ a: p.a, px, py });
    const a = p.a;
    const b = L - a;
    const f = fef[p.elem];
    f[0] += (-px * b) / L;
    f[3] += (-px * a) / L;
    f[1] += (-py * b * b * (3 * a + b)) / L ** 3;
    f[4] += (-py * a * a * (a + 3 * b)) / L ** 3;
    f[2] += (-py * a * b * b) / (L * L);
    f[5] += (py * a * a * b) / (L * L);
  }
  const kLocal = (e: FrameElement, L: number) => {
    const ea = (e.E * e.A) / L;
    const k1 = (12 * e.E * e.I) / L ** 3;
    const k2 = (6 * e.E * e.I) / L ** 2;
    const k3 = (4 * e.E * e.I) / L;
    const k4 = (2 * e.E * e.I) / L;
    return [
      [ea, 0, 0, -ea, 0, 0],
      [0, k1, k2, 0, -k1, k2],
      [0, k2, k3, 0, -k2, k4],
      [-ea, 0, 0, ea, 0, 0],
      [0, -k1, -k2, 0, k1, -k2],
      [0, k2, k4, 0, -k2, k3],
    ];
  };
  const T = (c: number, s: number) => {
    const t = Array.from({ length: 6 }, () => new Array(6).fill(0));
    for (const o of [0, 3]) {
      t[o][o] = c;
      t[o][o + 1] = s;
      t[o + 1][o] = -s;
      t[o + 1][o + 1] = c;
      t[o + 2][o + 2] = 1;
    }
    return t;
  };
  const mul = (A: number[][], B: number[][]) =>
    A.map((r) => B[0].map((_, j) => r.reduce((s, v, k) => s + v * B[k][j], 0)));
  const tr = (A: number[][]) => A[0].map((_, j) => A.map((r) => r[j]));
  const mv = (A: number[][], v: number[]) => A.map((r) => r.reduce((s, x, k) => s + x * v[k], 0));
  const dofs = (e: FrameElement) => [3 * e.i, 3 * e.i + 1, 3 * e.i + 2, 3 * e.j, 3 * e.j + 1, 3 * e.j + 2];

  elems.forEach((e, n) => {
    const { L, c, s } = geo[n];
    const t = T(c, s);
    const kg = mul(mul(tr(t), kLocal(e, L)), t);
    const fg = mv(tr(t), fef[n]);
    const ix = dofs(e);
    for (let a = 0; a < 6; a++) {
      F[ix[a]] -= fg[a];
      for (let b = 0; b < 6; b++) K[ix[a]][ix[b]] += kg[a][b];
    }
  });
  for (const l of loads.nodal ?? []) {
    F[3 * l.node] += l.Fx ?? 0;
    F[3 * l.node + 1] += l.Fy ?? 0;
    F[3 * l.node + 2] += l.Mz ?? 0;
  }
  const free: number[] = [];
  nodes.forEach((nd_, i) => [0, 1, 2].forEach((k) => (!nd_.fix?.[k] ? free.push(3 * i + k) : 0)));
  const u = new Array(nd).fill(0);
  const sol = solve(
    free.map((r) => free.map((c) => K[r][c])),
    free.map((r) => F[r]),
  );
  free.forEach((r, i) => (u[r] = sol[i]));

  const R = nodes.map(() => [0, 0, 0]);
  const elements: ElementResult[] = elems.map((e, n) => {
    const { L, c, s } = geo[n];
    const t = T(c, s);
    const ix = dofs(e);
    const ul = mv(
      t,
      ix.map((k) => u[k]),
    );
    const fl = mv(kLocal(e, L), ul).map((v, k) => v + fef[n][k]);
    // reactions: element end forces back to global, summed at restrained nodes
    const fg = mv(tr(t), fl);
    ix.forEach((k, a) => {
      const node = Math.floor(k / 3);
      if (nodes[node].fix?.[k % 3]) R[node][k % 3] += fg[a];
    });
    // internal forces along the element (beam convention): V(x) up on the left face, M sagging +
    const x = [
      ...new Set([
        ...Array.from({ length: STATIONS + 1 }, (_, i) => (i * L) / STATIONS),
        ...(stations[n] ?? []),
        ...localPts[n].map((p) => p.a),
      ]),
    ].sort((a, b) => a - b);
    const { wy } = localUdl[n];
    const V = x.map((xx) => fl[1] + wy * xx + localPts[n].filter((p) => p.a < xx).reduce((sm, p) => sm + p.py, 0));
    const M = x.map(
      (xx) =>
        -fl[2] +
        fl[1] * xx +
        (wy * xx * xx) / 2 +
        localPts[n].filter((p) => p.a < xx).reduce((sm, p) => sm + p.py * (xx - p.a), 0),
    );
    return { L, N: fl[3], x, V, M };
  });
  // nodal loads applied directly at supports pass straight into the reaction
  for (const l of loads.nodal ?? []) {
    const fx = nodes[l.node].fix;
    if (fx?.[0]) R[l.node][0] -= l.Fx ?? 0;
    if (fx?.[1]) R[l.node][1] -= l.Fy ?? 0;
    if (fx?.[2]) R[l.node][2] -= l.Mz ?? 0;
  }
  return { d: nodes.map((_, i) => [u[3 * i], u[3 * i + 1], u[3 * i + 2]]), R, elements };
}
