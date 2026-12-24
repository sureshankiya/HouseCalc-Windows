/**
 * A vertical section through the 3D model along a line on plan: what the plane cuts, at true size, and what is
 * seen just behind it with the hidden lines removed. Every piece of the model is a box (or a flat panel), so the
 * cut and the hidden lines are exact.
 *
 * On the section s runs along the line from its first point and z is the elevation, both ft. The section is seen
 * with the first point on the left: a line drawn from left to right on plan looks up the sheet.
 */
import type { SectionLine } from "@/engine/project/schema";
import { POSTS, TRUSSES } from "./kinds";
import type { Mat, Model3D, ModelMember, Stick, Vec } from "./model3d";
import type { P2 } from "./modelEdit";

/** how far behind the plane is drawn, ft: one repeat of joists, studs or rafters at up to 24 in. o.c. */
export const VIEW_DEPTH = 2.5;
/** posts, columns and their pads are drawn a bay deep: they carry the beams the section cuts; trusses to their webs */
const BAY = 12;
const isPost = (m: ModelMember) =>
  POSTS.has(m.kind) ||
  TRUSSES.has(m.kind) ||
  (m.kind === "footing" &&
    Math.abs(m.physical[0].b[2] - m.physical[0].a[2]) >
      Math.abs(m.physical[0].b[0] - m.physical[0].a[0]) + Math.abs(m.physical[0].b[1] - m.physical[0].a[1]));

export interface CutPiece {
  m: ModelMember;
  mat: Mat;
  poly: P2[];
  /** cut across its length (end grain), not along it */
  end: boolean;
  /** true pitch of a sloped piece, rise per ft of run, when the cut shows it */
  pitch?: number;
}
export interface SeenLine {
  m: ModelMember;
  mat: Mat;
  a: P2;
  b: P2;
}
export interface SectionCut {
  length: number;
  cuts: CutPiece[];
  seen: SeenLine[];
  /** reinforcement running along the section inside cut concrete */
  bars: SeenLine[];
}

const EPS = 1e-6;
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec): Vec => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** a box in section axes (s along the line, z up, t away from the viewer): center, unit axes, half sizes */
interface Box {
  m: ModelMember;
  mat: Mat;
  c: Vec;
  e: [Vec, Vec, Vec];
  h: Vec;
  /** true slope of its length, rise per ft of run */
  slope: number;
}

const CORNERS: Vec[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
/** the 12 edges: corners that differ in one axis, with that axis */
const EDGES = CORNERS.flatMap((_, i) => [0, 1, 2].filter((k) => !(i & (1 << k))).map((k) => [i, i | (1 << k), k]));
const cornerOf = (b: Box, q: Vec): Vec =>
  [0, 1, 2].map((k) => b.c[k] + b.e.reduce((n, e, i) => n + e[k] * b.h[i] * q[i], 0)) as Vec;

/** pieces drawn end to end on one line (the slopes of a joined roof) as one */
function merged(sticks: Stick[]): Stick[] {
  const key = (v: Vec) => v.map((x) => Math.round(x * 200)).join();
  const out: (Stick | undefined)[] = [];
  const ends = new Map<string, number>();
  for (const st of sticks) {
    const dir = unit(sub(st.b, st.a));
    const kind = `${dir.map((x) => Math.round(x * 500)).join()}|${st.w}|${st.d}|${st.mat}`;
    const i = ends.get(`${kind}|${key(st.a)}`);
    const prev = i === undefined ? undefined : out[i];
    if (prev && i !== undefined) {
      ends.delete(`${kind}|${key(st.a)}`);
      out[i] = { ...prev, b: st.b };
      ends.set(`${kind}|${key(st.b)}`, i);
    } else {
      ends.set(`${kind}|${key(st.b)}`, out.length);
      out.push(st);
    }
  }
  return out.filter((s) => s !== undefined);
}

/** convex hull, counter-clockwise */
function hull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (q: P2[]) => {
    const r: P2[] = [];
    for (const v of q) {
      while (r.length > 1 && turn(r[r.length - 2], r[r.length - 1], v) <= 1e-9) r.pop();
      r.push(v);
    }
    return r.slice(0, -1);
  };
  return p.length < 3 ? p : [...half(p), ...half([...p].reverse())];
}

export const areaOf = (p: P2[]) =>
  Math.abs(p.reduce((n, v, i) => n + v[0] * p[(i + 1) % p.length][1] - v[1] * p[(i + 1) % p.length][0], 0)) / 2;

/** the part of a polygon where f(v) ≥ 0, f linear */
function clip<V extends number[]>(poly: V[], f: (v: V) => number): V[] {
  const out: V[] = [];
  poly.forEach((v, i) => {
    const w = poly[(i + 1) % poly.length];
    const [a, b] = [f(v), f(w)];
    if (a >= 0) out.push(v);
    if (a >= 0 !== b >= 0) out.push(v.map((x, k) => x + ((w[k] - x) * a) / (a - b)) as V);
  });
  return out;
}

/**
 * the stretch of p → q (λ from 0 to 1) hidden behind a box: where the line of sight from the point back to the
 * plane passes through it. Linear in λ and in the distance µ toward the viewer, so it is a polygon in (λ, µ).
 */
function hiddenBy(p: Vec, q: Vec, b: Box): P2 | undefined {
  const d = sub(q, p);
  const reach = Math.max(p[2], q[2]);
  if (reach < 0.01) return undefined;
  let poly: P2[] = [
    [0, 0.01],
    [1, 0.01],
    [1, reach],
    [0, reach],
  ];
  poly = clip(poly, ([l, m]) => p[2] + d[2] * l - m); // not in front of the plane
  for (let i = 0; i < 3 && poly.length > 2; i++) {
    const c = dot(sub(p, b.c), b.e[i]);
    const [dl, dm] = [dot(d, b.e[i]), -b.e[i][2]];
    const h = b.h[i] + 1e-3;
    poly = clip(poly, ([l, m]) => h - (c + dl * l + dm * m));
    poly = clip(poly, ([l, m]) => h + (c + dl * l + dm * m));
  }
  if (poly.length < 3) return undefined;
  const ls = poly.map((v) => v[0]);
  const r: P2 = [Math.min(...ls), Math.max(...ls)];
  return r[1] - r[0] > 1e-6 ? r : undefined;
}

/** the stretch of p → q (0 to 1) where every f ≥ 0, each given by its values at the two ends */
function between(fs: [number, number][]): P2 | undefined {
  let [l0, l1] = [0, 1];
  for (const [a, b] of fs) {
    if (a < 0 && b < 0) return undefined;
    if (a < 0) l0 = Math.max(l0, a / (a - b));
    else if (b < 0) l1 = Math.min(l1, a / (a - b));
  }
  return l1 - l0 > 1e-6 ? [l0, l1] : undefined;
}

/** the stretch of p → q hidden behind a flat panel: inside its outline and farther than its plane */
function hiddenByPanel(p: Vec, q: Vec, pts: Vec[]): P2 | undefined {
  const v = clip(pts, (x) => x[2]); // not in front of the plane
  if (v.length < 3) return undefined;
  const n = unit(cross(sub(v[1], v[0]), sub(v[2], v[0])));
  if (Math.abs(n[2]) < 1e-3) return undefined;
  const inside = v.map((a, i) => {
    const b = v[(i + 1) % v.length];
    const f = (x: Vec) => Math.sign(n[2]) * ((b[0] - a[0]) * (x[1] - a[1]) - (b[1] - a[1]) * (x[0] - a[0]));
    return [f(p), f(q)] as [number, number];
  });
  const behind = (x: Vec) => Math.sign(n[2]) * dot(sub(x, v[0]), n) - 0.01;
  return between([...inside, [behind(p), behind(q)]]);
}

export function cutModel(model: Model3D, line: Pick<SectionLine, "x1" | "y1" | "x2" | "y2">): SectionCut {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  const out: SectionCut = { length, cuts: [], seen: [], bars: [] };
  if (length < 0.01) return out;
  const u: P2 = [(line.x2 - line.x1) / length, (line.y2 - line.y1) / length];
  /** plan directions and points to section axes */
  const turn = (v: Vec): Vec => [v[0] * u[0] + v[1] * u[1], v[2], -v[0] * u[1] + v[1] * u[0]];
  const place = (v: Vec): Vec => turn([v[0] - line.x1, v[1] - line.y1, v[2]]);
  const onLine = (poly: P2[]) =>
    clip(
      clip(poly, (v) => v[0]),
      (v) => length - v[0],
    );

  const boxes: Box[] = [];
  const concrete = new Set<ModelMember>();
  for (const m of [...model.members, ...model.framing]) {
    for (const st of merged(m.physical)) {
      const along = sub(st.b, st.a);
      const len = Math.hypot(...along);
      if (len < EPS) continue;
      const ax = unit(along);
      const up = Math.abs(ax[2]) > 0.999;
      const yaw = st.yaw ?? 0;
      const wide: Vec = up ? [Math.cos(yaw), Math.sin(yaw), 0] : unit(cross(ax, [0, 0, 1]));
      const deep: Vec = up ? [-Math.sin(yaw), Math.cos(yaw), 0] : cross(wide, ax);
      const b: Box = {
        m,
        mat: st.mat ?? "wood",
        c: place([(st.a[0] + st.b[0]) / 2, (st.a[1] + st.b[1]) / 2, (st.a[2] + st.b[2]) / 2]),
        e: [turn(ax), turn(wide), turn(deep)],
        h: [len / 2, st.w / 2, st.d / 2],
        slope: up ? 0 : along[2] / Math.hypot(along[0], along[1]),
      };
      const v = CORNERS.map((q) => cornerOf(b, q));
      const span = (k: number): P2 => [Math.min(...v.map((x) => x[k])), Math.max(...v.map((x) => x[k]))];
      const [s, t] = [span(0), span(2)];
      const far = isPost(m) || b.mat === "sheathing" || b.mat === "gypsum"; // the panels of far walls hide posts
      if (t[1] < -EPS || (t[0] > (isPost(m) ? BAY : VIEW_DEPTH) && (isPost(m) || !far)) || s[1] < 0 || s[0] > length) {
        // bars of a pad behind or in front of the plane still run through its section
        if (b.mat !== "rebar" || s[1] < 0 || s[0] > length) continue;
      }
      boxes.push(b);
      // what the plane cuts
      if (t[0] < -EPS && t[1] > EPS) {
        const hits: P2[] = [];
        for (const [i, j] of EDGES) {
          const [p, q] = [v[i], v[j]];
          if (p[2] > 0 === q[2] > 0) continue;
          const f = p[2] / (p[2] - q[2]);
          hits.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
        }
        const poly = onLine(hull(hits));
        if (poly.length < 3 || areaOf(poly) < 1e-5) continue;
        if (b.mat === "concrete" || b.mat === "masonry") concrete.add(m);
        const run = Math.hypot(b.e[0][0], b.e[0][2]) || 1;
        out.cuts.push({
          m,
          mat: b.mat,
          poly,
          end: Math.abs(b.e[0][2]) > 0.5,
          // the section runs up the slope, or it shows a flatter one
          pitch: Math.abs(b.slope) > 0.01 && Math.abs(b.e[0][0]) / run > 0.99 ? Math.abs(b.slope) : undefined,
        });
      }
    }
    for (const q of m.panels) {
      const v = q.pts.map(place);
      const hits: P2[] = [];
      v.forEach((p, i) => {
        const w = v[(i + 1) % v.length];
        if (p[2] > 0 === w[2] > 0) return;
        const f = p[2] / (p[2] - w[2]);
        hits.push([p[0] + (w[0] - p[0]) * f, p[1] + (w[1] - p[1]) * f]);
      });
      if (hits.length < 2) continue;
      hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const [a, b] = [hits[0], hits[hits.length - 1]];
      if (b[0] < 0 || a[0] > length || Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
      const n = unit(cross(sub(v[1], v[0]), sub(v[2], v[0])));
      const steep = Math.hypot(n[0], n[2]);
      const pitch = steep > 0.01 && Math.abs(n[1]) > 0.1 ? steep / Math.abs(n[1]) : 0;
      out.cuts.push({
        m,
        mat: q.mat,
        poly: [a, b],
        end: false,
        pitch: pitch && Math.abs(n[0]) / steep > 0.99 ? pitch : undefined,
      });
    }
  }

  // bars along the section in the concrete it cuts: each place once
  const drawn = new Set<string>();
  for (const b of boxes) {
    if (b.mat !== "rebar" || !concrete.has(b.m) || Math.abs(b.e[0][2]) > 0.1) continue;
    const [p, q] = [-1, 1].map((k) => cornerOf({ ...b, h: [b.h[0], 0, 0] }, [k, 0, 0]));
    const ends: P2[] = [
      [Math.max(0, Math.min(length, p[0])), p[1]],
      [Math.max(0, Math.min(length, q[0])), q[1]],
    ];
    const id = ends
      .flat()
      .map((x) => Math.round(x * 24))
      .join();
    if (drawn.has(id) || Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]) < 0.1) continue;
    drawn.add(id);
    out.bars.push({ m: b.m, mat: "rebar", a: ends[0], b: ends[1] });
  }

  // what is seen behind it: the edges of the faces toward the viewer, less what hides them
  interface Solid {
    m: ModelMember;
    mat: Mat;
    v: Vec[];
    edges: [number, number][];
    /** how far behind the plane it is drawn */
    depth: number;
    hides: (p: Vec, q: Vec) => P2 | undefined;
  }
  const things: Solid[] = boxes
    .filter((b) => b.mat !== "rebar")
    .map((b) => {
      const faces = b.e.map((e) => (Math.abs(e[2]) < 1e-6 ? 0 : -Math.sign(e[2])));
      return {
        m: b.m,
        mat: b.mat,
        v: CORNERS.map((q) => cornerOf(b, q)),
        // an edge along axis k lies on one face of each of the other two axes
        edges: EDGES.flatMap(([i, j, k]) =>
          [0, 1, 2].some((x) => x !== k && faces[x] !== 0 && CORNERS[i][x] === faces[x]) ? [[i, j] as P2] : [],
        ),
        // a roof is drawn up to its ridge
        depth: isPost(b.m) ? BAY : b.mat === "sheathing" && Math.abs(b.slope) > 0.01 ? Infinity : VIEW_DEPTH,
        hides: (p, q) => hiddenBy(p, q, b),
      };
    });
  for (const m of [...model.members, ...model.framing]) {
    // an edge between two pieces of one slope is not a line
    const flat = new Map<string, Vec[]>();
    const id = (a: Vec, b: Vec) => [a, b].map((x) => x.map((c) => Math.round(c * 50)).join()).sort().join("|"); // prettier-ignore
    const normal = (q: Vec[]) => unit(cross(sub(q[1], q[0]), sub(q[2], q[0])));
    for (const { pts } of m.panels)
      pts.forEach((a, i) => {
        const e = id(a, pts[(i + 1) % pts.length]);
        flat.set(e, [...(flat.get(e) ?? []), normal(pts)]);
      });
    const shared = (a: Vec, b: Vec) => {
      const n = flat.get(id(a, b))!;
      return n.length > 1 && Math.abs(dot(n[0], n[1])) > 0.9999;
    };
    for (const { pts, mat } of m.panels) {
      const v = pts.map(place);
      things.push({
        m,
        mat,
        v,
        edges: v.flatMap((_, i) => {
          const j = (i + 1) % v.length;
          return shared(pts[i], pts[j]) ? [] : [[i, j] as P2];
        }),
        depth: Infinity,
        hides: (p, q) => hiddenByPanel(p, q, v),
      });
    }
  }
  const solids = things.map((o) => {
    const at = (k: number, f: (...n: number[]) => number) => f(...o.v.map((x) => x[k]));
    return {
      ...o,
      s: [at(0, Math.min), at(0, Math.max)],
      z: [at(1, Math.min), at(1, Math.max)],
      t0: at(2, Math.min),
    };
  });
  const lines = new Set<string>();
  for (const o of solids) {
    if (o.mat === "gypsum" || o.t0 > o.depth) continue;
    for (const [i, j] of o.edges) {
      const [a, b] = [o.v[i], o.v[j]];
      // the part between the plane and the depth of the view, along the section line
      const part = between([
        [a[2] - 1e-4, b[2] - 1e-4],
        ...(o.depth < Infinity ? [[o.depth - a[2], o.depth - b[2]] as P2] : []),
        [a[0], b[0]],
        [length - a[0], length - b[0]],
      ]);
      if (!part) continue;
      const [p, q] = part.map((l) => a.map((x, n) => x + (b[n] - x) * l) as Vec);
      const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (L < 0.02) continue;
      const far = Math.max(p[2], q[2]);
      const [s0, s1, z0, z1] = [Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])];
      const holes: P2[] = [];
      for (const x of solids)
        if (x !== o && x.t0 < far && x.s[0] <= s1 && x.s[1] >= s0 && x.z[0] <= z1 && x.z[1] >= z0) {
          const h = x.hides(p, q);
          if (h) holes.push(h);
        }
      holes.sort((x, y) => x[0] - y[0]);
      let from = 0;
      const flat = (l: number): P2 => [p[0] + (q[0] - p[0]) * l, p[1] + (q[1] - p[1]) * l];
      const add = (l0: number, l1: number) => {
        if ((l1 - l0) * L < 0.02) return;
        const [e, f] = [flat(l0), flat(l1)].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
        const id = [...e, ...f].map((x) => Math.round(x * 200)).join();
        if (lines.has(id)) return;
        lines.add(id);
        out.seen.push({ m: o.m, mat: o.mat, a: e, b: f });
      };
      for (const [l0, l1] of holes) {
        if (l0 > from) add(from, l0);
        from = Math.max(from, l1);
      }
      add(from, 1);
    }
  }
  return out;
}

/** a point at s along a section line, on plan */
export const onPlan = (l: Pick<SectionLine, "x1" | "y1" | "x2" | "y2">, s: number): P2 => {
  const L = Math.hypot(l.x2 - l.x1, l.y2 - l.y1) || 1;
  return [l.x1 + ((l.x2 - l.x1) * s) / L, l.y1 + ((l.y2 - l.y1) * s) / L];
};
