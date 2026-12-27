import { describe, expect, it } from "vitest";
import { analyseBeam } from "@/engine/analysis/beam";
import { elementForces, solveFrame, type Dofs, type FrameElement, type FrameNode } from "@/engine/analysis/frame3d";

const E = 1.6e6;
const b = 3.5;
const d = 11.25;
const sec = { E, G: E / 16, A: b * d, Iz: (b * d ** 3) / 12, Iy: (d * b ** 3) / 12, J: 300 };
const EI = E * sec.Iz;
const F = false;
const T = true;
const pin: Dofs = [T, T, T, T, F, F];
const roller: Dofs = [F, T, T, F, F, F];
const fixed: Dofs = [T, T, T, T, T, T];
const down: [number, number, number] = [0, 0, -1];
const near = (a: number, b: number, tol = 0.002) =>
  expect(Math.abs(a - b)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(b)));

describe("3D frame solver (direct stiffness)", () => {
  it("simple span, UDL: wL²/8, wL/2, 5wL⁴/384EI (two elements)", () => {
    const L = 16;
    const w = 400;
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 10, fix: pin },
      { x: L / 2, y: 0, z: 10 },
      { x: L, y: 0, z: 10, fix: roller },
    ];
    const els: FrameElement[] = [
      { i: 0, j: 1, ...sec },
      { i: 1, j: 2, ...sec },
    ];
    const loads = [0, 1].map((el) => ({ kind: "dist" as const, el, x1: 0, x2: L / 2, w1: w, w2: w, dir: down }));
    const s = solveFrame(nodes, els, [{ id: "D", loads }]);
    const c = s.cases[0];
    near(c.R[0][2], (w * L) / 2);
    near(c.R[2][2], (w * L) / 2);
    near(-c.d[1][2], (5 * w * (L * 12) ** 4) / 12 / (384 * EI));
    const f = elementForces(els[0], 0, s, c, loads);
    near(f.Mz[f.Mz.length - 1], (w * L * L) / 8);
    near(f.Vy[0], (w * L) / 2);
    // deflection at the quarter point by double integration: w x (L³ − 2Lx² + x³) / 24EI
    const i = f.x.findIndex((x) => Math.abs(x - L / 4) < 1e-9);
    const x = (L / 4) * 12;
    near(-f.dy[i], ((w / 12) * x * ((L * 12) ** 3 - 2 * L * 12 * x * x + x ** 3)) / (24 * EI), 0.005);
  });

  it("two-span continuous beam with a partial trapezoid and a point load matches the beam engine", () => {
    const loadsBeam = [
      { type: "D" as const, kind: "linear" as const, x1: 2, x2: 9, w1: 200, w2: 500 },
      { type: "D" as const, kind: "point" as const, x: 15, P: 3000 },
    ];
    const ref = analyseBeam({ spans: [10, 8] }, EI, loadsBeam).byType.D;
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 0, fix: [T, T, T, F, T, F] },
      { x: 0, y: 10, z: 0, fix: [T, F, T, F, F, F] },
      { x: 0, y: 18, z: 0, fix: [T, F, T, F, F, F] },
    ];
    // along Y this time: the axes must not care
    const els: FrameElement[] = [
      { i: 0, j: 1, ...sec },
      { i: 1, j: 2, ...sec },
    ];
    const s = solveFrame(nodes, els, [
      {
        id: "D",
        loads: [
          { kind: "dist", el: 0, x1: 2, x2: 9, w1: 200, w2: 500, dir: down },
          { kind: "point", el: 1, x: 5, P: 3000, dir: down },
        ],
      },
    ]);
    const c = s.cases[0];
    near(c.R[0][2], ref.R[0], 0.001);
    near(c.R[1][2], ref.R[1], 0.001);
    near(c.R[2][2], ref.R[2], 0.001);
    // moment over the interior support (hogging) and the trapezoid-span moment profile
    const ana = analyseBeam({ spans: [10, 8] }, EI, loadsBeam);
    const loads0 = [{ kind: "dist" as const, el: 0, x1: 2, x2: 9, w1: 200, w2: 500, dir: down }];
    const f = elementForces(els[0], 0, s, c, loads0);
    near(f.Mz[f.Mz.length - 1], ref.M[findAt(ana.x, 10)], 0.002);
    // at a station both share, in the trapezoid span
    const xs = ana.x.filter((x) => x > 1.5 && x < 9.5 && f.x.some((y) => Math.abs(y - x) < 1e-6));
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) {
      const k = findAt(f.x, x);
      near(f.Mz[k], ref.M[findAt(ana.x, x)], 0.002);
      near(-f.dy[k], ref.defl[findAt(ana.x, x)], 0.01);
    }
  });

  it("cantilever column: tip load PL³/3EI, base moment PL", () => {
    const H = 10;
    const P = 1000;
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 0, fix: fixed },
      { x: 0, y: 0, z: H },
    ];
    const els: FrameElement[] = [{ i: 0, j: 1, ...sec }];
    const s = solveFrame(nodes, els, [{ id: "W", loads: [{ kind: "node", node: 1, F: [P, 0, 0, 0, 0, 0] }] }]);
    const c = s.cases[0];
    const Iv = Math.abs(s.axes[0].ey[0]) > 0.5 ? sec.Iz : sec.Iy; // local y is global X for a vertical member
    near(c.d[1][0], (P * (H * 12) ** 3) / (3 * E * Iv));
    near(Math.abs(c.R[0][4]), P * H);
    near(c.R[0][0], -P);
  });

  it("shear deformation (Timoshenko): closed forms for a cantilever, a simple and a propped span", () => {
    const [E, G, A, I, As, L] = [3600, 1500, 240, 8000, 200, 240].map((v, i) => (i < 2 ? v * 1000 : v));
    const el = { E, G, A, Iy: I, Iz: I, J: I, Ay: As, Az: As };
    const T = true;
    const F = false;
    const held: Dofs = [T, T, T, T, T, T];
    const down = [0, 0, -1] as [number, number, number];
    const w = 1200; // lb/ft
    const q = w / 12;
    const node = (x: number, fix?: Dofs): FrameNode => ({ x, y: 0, z: 0, ...(fix ? { fix } : {}) });
    const load = (els: number) =>
      Array.from({ length: els }, (_, k) => ({
        ...{ kind: "dist" as const, el: k, x1: 0, x2: 20 / els, w1: w, w2: w, dir: down },
      }));
    // cantilever with a load at the tip: PL³/3EI + PL/GAs
    const tip = solveFrame(
      [node(0, held), node(20)],
      [{ i: 0, j: 1, ...el }],
      [{ id: "D", loads: [{ kind: "node", node: 1, F: [0, 0, -5000, 0, 0, 0] }] }],
    );
    expect(-tip.cases[0].d[1][2]).toBeCloseTo((5000 * L ** 3) / (3 * E * I) + (5000 * L) / (G * As), 9);
    // simple span: 5wL⁴/384EI + wL²/8GAs at the middle, one element
    const pin: Dofs = [T, T, T, T, F, T];
    const simple = solveFrame([node(0, pin), node(20, pin)], [{ i: 0, j: 1, ...el }], [{ id: "D", loads: load(1) }]);
    const f = elementForces({ i: 0, j: 1, ...el }, 0, simple, simple.cases[0], load(1), 24);
    expect(-Math.min(...f.dy)).toBeCloseTo((5 * q * L ** 4) / (384 * E * I) + (q * L ** 2) / (8 * G * As), 9);
    // propped cantilever: the reaction at the prop from the two deflections of the free cantilever
    const free = (q * L ** 4) / (8 * E * I) + (q * L ** 2) / (2 * G * As);
    const unit = L ** 3 / (3 * E * I) + L / (G * As);
    for (const n of [1, 4]) {
      const s = solveFrame(
        Array.from({ length: n + 1 }, (_, i) => node((20 * i) / n, i === 0 ? held : i === n ? pin : undefined)),
        Array.from({ length: n }, (_, i) => ({ i, j: i + 1, ...el })),
        [{ id: "D", loads: load(n) }],
      );
      expect(s.cases[0].R[n][2]).toBeCloseTo(free / unit, 5);
    }
  });

  it("plan L-shaped grid (bending + torsion): tip deflection PL³/3EI·2 + PL³/GJ", () => {
    const L = 8;
    const P = 500;
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 0, fix: fixed },
      { x: L, y: 0, z: 0 },
      { x: L, y: L, z: 0 },
    ];
    const els: FrameElement[] = [
      { i: 0, j: 1, ...sec },
      { i: 1, j: 2, ...sec },
    ];
    const s = solveFrame(nodes, els, [{ id: "D", loads: [{ kind: "node", node: 2, F: [0, 0, -P, 0, 0, 0] }] }]);
    const Li = L * 12;
    const expected = (2 * P * Li ** 3) / (3 * EI) + (P * Li * Li * Li) / (sec.G * sec.J);
    near(-s.cases[0].d[2][2], expected);
    near(Math.abs(s.cases[0].R[0][3]), P * L); // torsion at the root of member 1
  });

  it("released ends (beam on beam, pinned post): statics, and the free rotations are restrained automatically", () => {
    // girder 0-1-2 on posts; joist beam 3-1 hangs on the girder at midspan
    const nodes: FrameNode[] = [
      { x: 0, y: 0, z: 9, fix: pin },
      { x: 6, y: 0, z: 9 },
      { x: 12, y: 0, z: 9, fix: roller },
      { x: 6, y: 10, z: 9, fix: [F, T, T, F, F, F] },
    ];
    const rel: Dofs = [F, F, F, F, T, T];
    const els: FrameElement[] = [
      { i: 0, j: 1, ...sec },
      { i: 1, j: 2, ...sec },
      { i: 3, j: 1, ...sec, relI: rel, relJ: rel },
    ];
    const w = 300;
    const loads = [{ kind: "dist" as const, el: 2, x1: 0, x2: 10, w1: w, w2: w, dir: down }];
    const s = solveFrame(nodes, els, [{ id: "D", loads }]);
    const c = s.cases[0];
    near(c.R[3][2], 1500);
    near(c.R[0][2], 750);
    near(c.R[2][2], 750);
    const f = elementForces(els[0], 0, s, c, []);
    near(f.Mz[f.Mz.length - 1], 1500 * 3); // P L / 4 = 1500 × 12 / 4
  });
});

function findAt(xs: number[], x: number) {
  return xs.findIndex((v) => Math.abs(v - x) < 1e-6);
}
