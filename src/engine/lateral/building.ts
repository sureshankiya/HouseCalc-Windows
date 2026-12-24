/**
 * Building lateral analysis: a 3D rigid-diaphragm model of the building, as ETABS sets up a light-frame
 * structure (diaphragm constraint at each level, shear walls as springs).
 *
 *  - DOFs: UX, UY (in) and RZ (rad) of each diaphragm at its centre of mass.
 *  - Each wall line is a spring of the secant stiffness k of its shear walls (Σ Q_E / δ_xe).
 *    It acts along the line between the diaphragm above and the diaphragm or base below.
 *    A shear wall at an angle to X and Y is a spring of its own, along its own axis.
 *  - Modal: K φ = ω² M φ. Story mass m = W / g. Polar inertia m (Lx² + Ly²) / 12, uniform plan.
 *    Results are periods and effective modal mass ratios.
 *  - Static cases:
 *    - ELF F_x at the centre of mass, displaced ±0.05 of the plan dimension (§12.8.4.2);
 *    - wind at the plan centre.
 *  - Drift (§12.8.6, Table 12.12-1): Δ = C_d δ_xe / I_e at the plan edges, checked against Δ_a.
 *  - Torsion: δ_max / δ_avg of the edge story drifts (Table 12.3-1 Type 1a / 1b).
 *  - P-delta (§12.8.7):
 *    - θ = P_x Δ I_e / (V_x h_sx C_d) (Eq. 12.8-16);
 *    - θ_max = 0.5 / (β C_d) ≤ 0.25 (Eq. 12.8-17), β = 1.0;
 *    - second-order drifts from (K − K_G), with story geometric stiffness P_x / h_sx.
 * Units: lb, in, rad, s; plan positions ft.
 */

import type { Dir, PlanRect } from "./analysis";
import { axisOf, type RigidLine } from "./rigid";

export interface BuildingStory {
  id: string;
  name: string;
  /** story height, ft */
  h: number;
  /** seismic weight at the diaphragm above, lb */
  W: number;
  /** centre of mass, ft */
  cm: { x: number; y: number };
  /** the diaphragm above, where it is not the whole plan */
  plan?: PlanRect;
  /** ELF force at the level, strength level (Q_E), lb */
  Fx: number;
  /** wind force at the level, strength level, lb */
  wind: Record<Dir, number>;
  /** gravity load at the level for P-delta (load factors ≤ 1.0), lb */
  P: number;
}

export interface BuildingLine {
  id: string;
  name: string;
  storyId: string;
  dir: Dir;
  /** plan position, ft: Y of an X line, X of a Y line */
  pos: number;
  /** secant stiffness, lb/in */
  k: number;
  skew?: RigidLine["skew"];
}
/** share of a line's stiffness in a direction, and its plan position for it, ft */
const part = (l: BuildingLine, d: Dir) => axisOf(l)[d === "X" ? 0 : 1] ** 2;
const posIn = (l: BuildingLine, d: Dir) => (l.skew ? (d === "X" ? l.skew.at.y : l.skew.at.x) : l.pos);

export interface BuildingInput {
  /** bottom story first */
  stories: BuildingStory[];
  lines: BuildingLine[];
  plan: { Lx: number; Ly: number };
  Cd: number;
  Ie: number;
  /** Table 12.12-1 factor × h_sx */
  driftFactor: number;
  /** ratio of shear demand to capacity, §12.8.7 (1.0 conservative) */
  beta?: number;
}

export interface Mode {
  n: number;
  T: number;
  /** mode shape, per story [UX in, UY in, RZ rad], mass-normalised */
  phi: number[];
  /** effective modal mass ratios */
  mass: { X: number; Y: number; RZ: number };
  dominant: "X" | "Y" | "RZ";
}

export type CaseId = "EX+" | "EX-" | "EY+" | "EY-" | "WX" | "WY";

export interface StoryResponse {
  id: string;
  /** displacement of the centre of mass, in; rotation, rad */
  u: number;
  rz: number;
  /** story drift at the centre of mass and at the two plan edges (low, high), in */
  drift: number;
  edges: [number, number];
  driftMax: number;
  /** δ_max / δ_avg of the edge drifts */
  ratio: number;
  /** second-order drift (K − K_G), max of the edges, in */
  drift2: number;
}

export interface CaseResult {
  id: CaseId;
  kind: "seismic" | "wind";
  dir: Dir;
  /** point of application relative to the centre of mass, ft (along the axis perpendicular to dir) */
  ecc: number;
  stories: StoryResponse[];
  /** wall-line force, lb */
  lines: Record<string, number>;
}

export interface DriftCheck {
  storyId: string;
  dir: Dir;
  case: CaseId;
  /** elastic drift δ_xe, design drift Δ = C_d δ_xe / I_e and allowable Δ_a, in */
  dxe: number;
  delta: number;
  allow: number;
  ratio: number;
  pass: boolean;
}

export interface PDeltaCheck {
  storyId: string;
  dir: Dir;
  Px: number;
  Vx: number;
  delta: number;
  hsx: number;
  theta: number;
  thetaMax: number;
  /** 1 / (1 − θ) and the ratio of second- to first-order drift from the analysis */
  ad: number;
  analysis: number;
  status: "ignore" | "amplify" | "unstable";
}

export interface TorsionCheck {
  storyId: string;
  dir: Dir;
  case: CaseId;
  ratio: number;
  type: "none" | "1a" | "1b";
}

export interface BuildingResult {
  input: BuildingInput;
  modes: Mode[];
  cases: CaseResult[];
  drift: DriftCheck[];
  pdelta: PDeltaCheck[];
  torsion: TorsionCheck[];
  /** stiffness and rigidity centre of each story, lb/in and ft */
  rigidity: Array<{ storyId: string; kX: number; kY: number; cr: { x: number; y: number } }>;
}

const G = 386.09;

/** Jacobi eigen-decomposition of a symmetric matrix: eigenvalues and column eigenvectors. */
export function jacobiEigen(a0: number[][]): { values: number[]; vectors: number[][] } {
  const n = a0.length;
  const a = a0.map((r) => [...r]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] ** 2;
    if (off < 1e-22 * Math.max(1, ...a.map((r, i) => r[i] ** 2))) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return { values: a.map((r, i) => r[i]), vectors: v };
}

/** Gauss elimination with partial pivoting; throws on a singular matrix. */
function solve(K: number[][], b: number[], what: string): number[] {
  const n = b.length;
  const A = K.map((r, i) => [...r, b[i]]);
  const scale = Math.max(...K.map((r, i) => Math.abs(r[i])), 1e-30);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9 * scale) throw new Error(what);
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = A[r][n];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

export function analyseBuilding(inp: BuildingInput): BuildingResult {
  const S = inp.stories;
  const N = S.length;
  const n = 3 * N;
  if (!N) throw new Error("Building analysis: no stories");
  const plans = S.map((s) => s.plan ?? { x: 0, y: 0, ...inp.plan });
  const at = new Map(S.map((s, i) => [s.id, i]));
  const lines = inp.lines.filter((l) => at.has(l.storyId) && l.k > 0);
  for (const s of S)
    for (const d of ["X", "Y"] as Dir[])
      if (!lines.some((l) => l.storyId === s.id && part(l, d) > 0.01))
        throw new Error(`Building analysis: ${s.name} has no ${d}-direction wall line with a designed shear wall`);

  /** coefficients of the displacement along dir of the point (x, y) of diaphragm s (base: none) */
  const pt = (s: number, dir: Dir, x: number, y: number): number[] => {
    const a = new Array(n).fill(0);
    if (s < 0) return a;
    const c = S[s].cm;
    if (dir === "X") {
      a[3 * s] = 1;
      a[3 * s + 2] = -(y - c.y) * 12;
    } else {
      a[3 * s + 1] = 1;
      a[3 * s + 2] = (x - c.x) * 12;
    }
    return a;
  };
  const rel = (s: number, dir: Dir, x: number, y: number) => {
    const t = pt(s, dir, x, y);
    const b = pt(s - 1, dir, x, y);
    return t.map((v, i) => v - b[i]);
  };
  const dotv = (a: number[], u: number[]) => a.reduce((s, v, i) => s + v * u[i], 0);
  const addOuter = (K: number[][], a: number[], k: number) => {
    for (let i = 0; i < n; i++) if (a[i]) for (let j = 0; j < n; j++) if (a[j]) K[i][j] += k * a[i] * a[j];
  };
  const lineVec = (l: BuildingLine) => {
    const [c, s] = axisOf(l);
    const [x, y] = [rel(at.get(l.storyId)!, "X", 0, posIn(l, "X")), rel(at.get(l.storyId)!, "Y", posIn(l, "Y"), 0)];
    return x.map((v, i) => c * v + s * y[i]);
  };

  const K = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const l of lines) addOuter(K, lineVec(l), l.k);

  // P-delta geometric stiffness: P_x / h_sx on each story's relative translation and twist
  const r2 = plans.map((q) => ((q.Lx * q.Lx + q.Ly * q.Ly) / 12) * 144);
  const KG = Array.from({ length: n }, () => new Array(n).fill(0));
  const Px = S.map((_, i) => S.slice(i).reduce((a, s) => a + s.P, 0));
  S.forEach((s, i) => {
    const kg = Px[i] / (s.h * 12);
    addOuter(KG, rel(i, "X", s.cm.x, s.cm.y), kg);
    addOuter(KG, rel(i, "Y", s.cm.x, s.cm.y), kg);
    const a = new Array(n).fill(0);
    a[3 * i + 2] = 1;
    if (i > 0) a[3 * i - 1] = -1;
    addOuter(KG, a, kg * r2[i]);
  });
  const K2 = K.map((r, i) => r.map((v, j) => v - KG[i][j]));

  // modal analysis
  const mass = S.flatMap((s, i) => {
    const m = s.W / G;
    return [m, m, m * r2[i]];
  });
  if (mass.some((m) => !(m > 0))) throw new Error("Building analysis: every level needs a seismic weight");
  const iS = mass.map((m) => 1 / Math.sqrt(m));
  const A = K.map((r, i) => r.map((v, j) => v * iS[i] * iS[j]));
  const eig = jacobiEigen(A);
  const totM = S.reduce((a, s) => a + s.W / G, 0);
  const totJ = S.reduce((a, s, i) => a + (s.W / G) * r2[i], 0);
  const order = eig.values.map((_, i) => i).sort((a, b) => eig.values[a] - eig.values[b]);
  if (eig.values[order[0]] <= 1e-9 * Math.max(...eig.values))
    throw new Error("Building analysis: the lateral system is unstable (a story cannot resist torsion)");
  const modes: Mode[] = order.map((k, idx) => {
    const phi = eig.vectors.map((row, i) => row[k] * iS[i]);
    const gen = phi.reduce((a, v, i) => a + v * v * mass[i], 0);
    const L = (o: number) => phi.reduce((a, v, i) => a + (i % 3 === o ? v * mass[i] : 0), 0);
    const ratio = { X: L(0) ** 2 / gen / totM, Y: L(1) ** 2 / gen / totM, RZ: L(2) ** 2 / gen / totJ };
    const dominant = (["X", "Y", "RZ"] as const).reduce((b, d) => (ratio[d] > ratio[b] ? d : b), "X");
    return { n: idx + 1, T: (2 * Math.PI) / Math.sqrt(eig.values[k]), phi, mass: ratio, dominant };
  });

  // static load cases
  const defs: Array<{ id: CaseId; kind: "seismic" | "wind"; dir: Dir; sign: number }> = [
    { id: "EX+", kind: "seismic", dir: "X", sign: 1 },
    { id: "EX-", kind: "seismic", dir: "X", sign: -1 },
    { id: "EY+", kind: "seismic", dir: "Y", sign: 1 },
    { id: "EY-", kind: "seismic", dir: "Y", sign: -1 },
    { id: "WX", kind: "wind", dir: "X", sign: 0 },
    { id: "WY", kind: "wind", dir: "Y", sign: 0 },
  ];
  const cases: CaseResult[] = defs.map((d) => {
    const P = new Array(n).fill(0);
    let ecc = 0;
    S.forEach((s, i) => {
      const F = d.kind === "seismic" ? s.Fx : s.wind[d.dir];
      // offset of the force from the centre of mass, perpendicular to dir
      const off =
        d.kind === "seismic"
          ? d.sign * 0.05 * (d.dir === "X" ? plans[i].Ly : plans[i].Lx)
          : d.dir === "X"
            ? plans[i].y + plans[i].Ly / 2 - s.cm.y
            : plans[i].x + plans[i].Lx / 2 - s.cm.x;
      if (i === N - 1) ecc = off;
      if (d.dir === "X") {
        P[3 * i] += F;
        P[3 * i + 2] += -F * off * 12;
      } else {
        P[3 * i + 1] += F;
        P[3 * i + 2] += F * off * 12;
      }
    });
    const msg = "Building analysis: the lateral stiffness matrix is singular";
    const u = solve(K, P, msg);
    let u2: number[] | undefined;
    try {
      u2 = solve(K2, P, msg);
    } catch {
      u2 = undefined;
    }
    const edgesOf = (i: number, v: number[]): [number, number] => {
      const { x, y, Lx, Ly } = plans[i];
      return d.dir === "X"
        ? [dotv(rel(i, "X", 0, y), v), dotv(rel(i, "X", 0, y + Ly), v)]
        : [dotv(rel(i, "Y", x, 0), v), dotv(rel(i, "Y", x + Lx, 0), v)];
    };
    const stories = S.map((s, i): StoryResponse => {
      const edges = edgesOf(i, u);
      const avg = (edges[0] + edges[1]) / 2;
      const driftMax = Math.max(Math.abs(edges[0]), Math.abs(edges[1]));
      const e2 = u2 ? edgesOf(i, u2) : [Infinity, Infinity];
      return {
        id: s.id,
        u: u[3 * i + (d.dir === "X" ? 0 : 1)],
        rz: u[3 * i + 2],
        drift: dotv(rel(i, d.dir, s.cm.x, s.cm.y), u),
        edges,
        driftMax,
        ratio: Math.abs(avg) > 1e-12 ? driftMax / Math.abs(avg) : Infinity,
        drift2: Math.max(Math.abs(e2[0]), Math.abs(e2[1])),
      };
    });
    const lf: Record<string, number> = {};
    for (const l of lines) lf[l.id] = l.k * dotv(lineVec(l), u);
    return { id: d.id, kind: d.kind, dir: d.dir, ecc, stories, lines: lf };
  });

  // drift, torsion and P-delta checks (seismic cases)
  const drift: DriftCheck[] = [];
  const torsion: TorsionCheck[] = [];
  const pdelta: PDeltaCheck[] = [];
  const beta = inp.beta ?? 1;
  const thetaMax = Math.min(0.5 / (beta * inp.Cd), 0.25);
  S.forEach((s, i) => {
    for (const dir of ["X", "Y"] as Dir[]) {
      const cs = cases.filter((c) => c.kind === "seismic" && c.dir === dir);
      const gov = cs.reduce((b, c) => (c.stories[i].driftMax > b.stories[i].driftMax ? c : b));
      const r = gov.stories[i];
      const dxe = r.driftMax;
      const delta = (inp.Cd * dxe) / inp.Ie;
      const allow = inp.driftFactor * s.h * 12;
      drift.push({ storyId: s.id, dir, case: gov.id, dxe, delta, allow, ratio: delta / allow, pass: delta <= allow });
      const tor = cs.reduce((b, c) => (c.stories[i].ratio > b.stories[i].ratio ? c : b));
      const tr = tor.stories[i].ratio;
      torsion.push({
        storyId: s.id,
        dir,
        case: tor.id,
        ratio: tr,
        type: tr > 1.4 ? "1b" : tr > 1.2 ? "1a" : "none",
      });
      const Vx = S.slice(i).reduce((a, x) => a + x.Fx, 0);
      const theta = (Px[i] * delta * inp.Ie) / (Vx * s.h * 12 * inp.Cd);
      pdelta.push({
        storyId: s.id,
        dir,
        Px: Px[i],
        Vx,
        delta,
        hsx: s.h,
        theta,
        thetaMax,
        ad: theta < 1 ? 1 / (1 - theta) : Infinity,
        analysis: dxe > 0 ? r.drift2 / dxe : 1,
        status: theta > thetaMax ? "unstable" : theta > 0.1 ? "amplify" : "ignore",
      });
    }
  });

  const rigidity = S.map((s) => {
    const ls = lines.filter((l) => l.storyId === s.id);
    const sum = (d: Dir, f: (l: BuildingLine) => number) => ls.reduce((a, l) => a + part(l, d) * f(l), 0);
    const kX = sum("X", (l) => l.k);
    const kY = sum("Y", (l) => l.k);
    return {
      storyId: s.id,
      kX,
      kY,
      cr: { x: sum("Y", (l) => l.k * posIn(l, "Y")) / kY, y: sum("X", (l) => l.k * posIn(l, "X")) / kX },
    };
  });

  return { input: { ...inp, lines }, modes, cases, drift, pdelta, torsion, rigidity };
}
