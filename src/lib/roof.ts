/**
 * Roof surfaces of the drawn rafter roofs. A roof is a rectangle with a slope up from its eaves: one slope, two
 * (gable) or four (hip). A roof that runs into a larger one (plan.into: a wing or a dormer) is carried on to where
 * its ridge dies into that roof, and each of the two is framed only where its surface is the higher one: they meet
 * at the valleys. From that come the pieces of every slope (rafters side by side between a lower and an upper
 * edge), the load per foot they put on each hip, valley, ridge and plate, and the beams a complete frame needs.
 *
 * Surfaces are compared at the plate (underside of the rafters), so rafters of different depth on the same plates
 * meet at the corners of the walls.
 */

import { sawnDressed } from "@/engine/data/sections";
import type { MemberSpec, Project } from "@/engine/project/schema";

type P2 = [number, number];
type P3 = [number, number, number];
type Rafter = Extract<MemberSpec, { kind: "rafter" }>;

/** a framing area in its own axes: s along the members (up the slope of a shed roof or down it), c across them, ft */
export interface AreaBox {
  dir: "X" | "Y";
  s: P2;
  c: P2;
  /** plan point at (s, c), and back */
  at: (s: number, c: number) => P2;
  of: (q: P2) => P2;
  /** plan direction of the members */
  u: P2;
}
/** the rectangle between two opposite corners, its sides turned by plan.angle; no span direction: the longer side */
export function areaBox(pl: { dir?: "X" | "Y"; angle?: number } | undefined, a: P2, b: P2): AreaBox {
  const t = ((pl?.angle ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(t), Math.sin(t)];
  const own = ([x, y]: P2): P2 => [x * cos + y * sin, y * cos - x * sin];
  const [p, q] = [own(a), own(b)];
  const dir = pl?.dir ?? (Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]) ? "X" : "Y");
  const [i, j] = dir === "X" ? [0, 1] : [1, 0];
  const range = (k: number): P2 => [Math.min(p[k], q[k]), Math.max(p[k], q[k])];
  return {
    dir,
    s: range(i),
    c: range(j),
    at: (s, c) => {
      const [x, y] = dir === "X" ? [s, c] : [c, s];
      return [x * cos - y * sin, x * sin + y * cos];
    },
    of: (v) => {
      const o = own(v);
      return [o[i], o[j]];
    },
    u: dir === "X" ? [cos, sin] : [-sin, cos],
  };
}
/** the four corners of a framing area on plan */
export const areaCorners = ({ s, c, at }: Pick<AreaBox, "s" | "c" | "at">): P2[] => [
  at(s[0], c[0]),
  at(s[1], c[0]),
  at(s[1], c[1]),
  at(s[0], c[1]),
];

/** what the rafters end on: the plate, the high side of a one-slope roof, a header, or where two slopes meet */
export type RoofEdge = "eave" | "high" | "ridge" | "hip" | "valley" | "opening" | "rake";

/** one piece of a slope: rafters side by side, each from the lower edge up to the upper edge */
export interface RoofCell {
  lower: RoofEdge;
  upper: RoofEdge;
  /** the two edges, from the first rafter to the last: plan x, y and top of the rafters, ft */
  lo: [P3, P3];
  hi: [P3, P3];
  /** horizontal length of the first and of the last rafter, and the distance between them, ft */
  len: P2;
  width: number;
  /** an eave over the larger roof: top of that roof under it (its side wall stands there), ft */
  seat?: number;
}

/** height over the plan: z = z0 + gx x + gy y */
interface Plane {
  z0: number;
  gx: number;
  gy: number;
}
interface Roof {
  m: Rafter;
  k: number;
  key: string;
  box: AreaBox;
  /** along the members and across them, as framed (carried on to where it dies into the larger roof) */
  s: P2;
  c: P2;
  /** depth of the rafters, ft */
  depth: number;
  planes: Plane[];
  into?: Roof;
  wings: Roof[];
  /** where its ridge, or the middle of its high side, meets the larger roof, and which end of c that is */
  apex?: P2;
  open?: 0 | 1;
}
/** a side of a slope piece, in the axes of the slope: along the eave, up the slope */
interface Side {
  tag: RoofEdge;
  a: P2;
  b: P2;
  by?: Roof;
}

const EPS = 1e-6;
/** pieces and gaps under 5/8 in. come from rounded coordinates, ft */
const TINY = 0.05;
const NEAR = 0.5;
/** the end of a wing may be drawn this far from the roof it runs into, ft */
const GAP = 2;

const zAt = (f: Plane, [x, y]: P2) => f.z0 + f.gx * x + f.gy * y;
const gradient = (f: Plane) => Math.hypot(f.gx, f.gy);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** the sides of a roof run along or across a slope */
const isSquare = (r: Roof, f: Plane) => {
  const cos = Math.abs(f.gx * r.box.u[0] + f.gy * r.box.u[1]) / gradient(f);
  return cos < 0.01 || cos > 0.999;
};
const cornersOf = (r: Roof) => areaCorners({ s: r.s, c: r.c, at: r.box.at });
/** in the rectangle of a roof, or tol outside it */
const over = (r: Roof, q: P2, tol: number) => {
  const [s, c] = r.box.of(q);
  return s > r.s[0] - tol && s < r.s[1] + tol && c > r.c[0] - tol && c < r.c[1] + tol;
};
const heightOf = (r: Roof, q: P2) => Math.min(...r.planes.map((f) => zAt(f, q)));

/** the drawn location of a rafter roof as surfaces; `open`: a hip roof has no slope at the end that runs into another */
function surfaces(r: Pick<Roof, "m" | "box" | "depth">, open?: 0 | 1): Plane[] {
  const pl = r.m.plan!;
  const [s0, s1] = r.box.s;
  const [c0, c1] = r.box.c;
  const run = pl.roof === "shed" ? s1 - s0 : (s1 - s0) / 2;
  // the entered pitch, unless the drawn rise differs by more than its rounding
  const drawn = (pl.rise ?? 0) / run;
  const p = Math.abs(drawn - r.m.rise / 12) * run < 0.01 ? r.m.rise / 12 : drawn;
  const z = pl.z - r.depth;
  const plane = (up: (s: number, c: number) => number): Plane => {
    const g = (x: number, y: number) => z + p * up(...r.box.of([x, y]));
    const z0 = g(0, 0);
    return { z0, gx: g(1, 0) - z0, gy: g(0, 1) - z0 };
  };
  if (pl.roof === "shed") {
    const low = r.box.of([pl.x1, pl.y1])[0];
    return [plane(low - s0 < s1 - low ? (s) => s - s0 : (s) => s1 - s)];
  }
  return [
    plane((s) => s - s0),
    plane((s) => s1 - s),
    ...(pl.roof === "hip" && open !== 0 ? [plane((_, c) => c - c0)] : []),
    ...(pl.roof === "hip" && open !== 1 ? [plane((_, c) => c1 - c)] : []),
  ];
}

/** carry a roof on (or cut it back) to where it meets the larger one; undefined when it does not reach it */
function meet(w: Roof, a: Roof): Pick<Roof, "s" | "c" | "apex" | "open" | "planes"> | undefined {
  const shed = w.m.plan!.roof === "shed";
  const mid = (w.s[0] + w.s[1]) / 2;
  const cm = (w.c[0] + w.c[1]) / 2;
  const [f] = w.planes;
  const ridge = Math.max(...w.planes.slice(0, 2).map((g) => zAt(g, w.box.at(mid, cm))));
  const rises = zAt(f, w.box.at(w.s[1], cm)) > zAt(f, w.box.at(w.s[0], cm));
  // at an angle its two valleys end past one another: carried on by half its width, the larger roof cuts it
  const half = isSquare(w, a.planes[0]) ? 0 : (shed ? w.c[1] - w.c[0] : w.s[1] - w.s[0]) / 2;
  /** first point, going along the ridge (up a single slope), at which the larger roof is as high */
  const reach = (up: boolean, slack: number): number | undefined => {
    const range = shed ? w.s : w.c;
    const start = up ? range[0] : range[1];
    const at = (t: number): P2 => {
      const v = start + (up ? t : -t);
      return shed ? w.box.at(v, cm) : w.box.at(mid, v);
    };
    let [lo, hi] = [0, Infinity];
    const keep = (g: (t: number) => number) => {
      const [g0, dg] = [g(0), g(1) - g(0)];
      if (Math.abs(dg) < 1e-9) hi = g0 < 0 ? -1 : hi;
      else if (dg > 0) lo = Math.max(lo, -g0 / dg);
      else hi = Math.min(hi, -g0 / dg);
    };
    const box = (k: 0 | 1, v: number, sign: number) => keep((t) => sign * (a.box.of(at(t))[k] - v) + TINY);
    box(0, a.s[0], 1);
    box(0, a.s[1], -1);
    box(1, a.c[0], 1);
    box(1, a.c[1], -1);
    // drawn up to the larger roof, not somewhere in line with it
    if (lo > range[1] - range[0] + GAP + half) return undefined;
    for (const g of a.planes) keep((t) => zAt(g, at(t)) - (shed ? zAt(f, at(t)) : ridge) + slack);
    return lo > TINY && lo <= hi + EPS ? start + (up ? lo : -lo) : undefined;
  };
  for (const slack of [EPS, 0.02])
    for (const up of shed ? [rises] : [true, false]) {
      const v = reach(up, slack);
      if (v === undefined) continue;
      const more = up ? half : -half;
      const cut = (r: P2): P2 => (up ? [r[0], v + more] : [v + more, r[1]]);
      return {
        s: shed ? cut(w.s) : w.s,
        c: shed ? w.c : cut(w.c),
        apex: shed ? w.box.at(v, cm) : w.box.at(mid, v),
        open: up ? 1 : 0,
        planes: surfaces(w, up ? 1 : 0),
      };
    }
  return undefined;
}

/** every drawn rafter roof with a slope, joined to the one it runs into */
function roofsOf(p: Project): Roof[] {
  const all = p.members.flatMap((m): Roof[] => {
    if (m.kind !== "rafter" || !m.plan || !((m.plan.rise ?? 0) > 0) || m.plan.x2 === undefined) return [];
    const { also, ...pl } = m.plan;
    return [pl, ...(also ?? []).map((c) => ({ ...pl, ...c, z: c.z ?? pl.z }))].flatMap((plan, k): Roof[] => {
      const box = areaBox(plan, [plan.x1, plan.y1], [plan.x2 ?? plan.x1, plan.y2 ?? plan.y1]);
      if (box.s[1] - box.s[0] < NEAR || box.c[1] - box.c[0] < NEAR) return [];
      const r = { m: { ...m, plan } as Rafter, k, key: `${m.id}#${k}`, box, s: box.s, c: box.c, wings: [] };
      const depth = sawnDressed(m.size).d / 12;
      return [{ ...r, depth, planes: surfaces({ ...r, depth }) }];
    });
  });
  // the larger roofs first: a dormer on a wing meets the wing as it is framed
  const place = (w: Roof, seen: Set<string>) => {
    const id = w.m.plan!.into;
    if (!id || w.into || seen.has(w.key)) return;
    seen.add(w.key);
    for (const a of all.filter((r) => r.m.id === id && r.m.id !== w.m.id)) {
      place(a, seen);
      const at = meet(w, a);
      if (!at) continue;
      Object.assign(w, at, { into: a });
      a.wings.push(w);
      return;
    }
  };
  for (const w of all) place(w, new Set());
  return all;
}

// ---------------------------------------------------------------- the pieces of a slope

/** cut a convex shape to the side on which h ≥ 0 */
function clip(poly: Side[], h: (v: P2) => number, tag: RoofEdge, by?: Roof): Side[] {
  const out: Side[] = [];
  let exit = -1;
  let entry: P2 | undefined;
  for (const e of poly) {
    const [ha, hb] = [h(e.a), h(e.b)];
    const x = (): P2 => {
      const t = ha / (ha - hb);
      return [lerp(e.a[0], e.b[0], t), lerp(e.a[1], e.b[1], t)];
    };
    if (ha >= 0 && hb >= 0) out.push(e);
    else if (ha >= 0) {
      const to = x();
      out.push({ ...e, b: to }, { tag, a: to, b: to, by });
      exit = out.length - 1;
    } else if (hb >= 0) {
      entry = x();
      out.push({ ...e, a: entry });
    }
  }
  if (exit >= 0 && entry) out[exit] = { ...out[exit], b: entry };
  return out.filter((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) > EPS);
}

/** height up the slope of a side at a place along the eave */
const upAt = ({ a, b }: Side, c: number) => lerp(a[1], b[1], (c - a[0]) / (b[0] - a[0]));
/** the lower and upper side of a convex shape at a place along the eave */
function chord(poly: Side[], c: number): [Side, Side] | undefined {
  const on = poly.filter(
    ({ a, b }) => Math.abs(b[0] - a[0]) > EPS && c > Math.min(a[0], b[0]) && c < Math.max(a[0], b[0]),
  );
  if (on.length < 2) return undefined;
  const by = on.sort((x, y) => upAt(x, c) - upAt(y, c));
  return [by[0], by[by.length - 1]];
}

/** one slope: its axes, its outline within its own roof, and the shapes the roofs it is joined to take out of it */
interface Slope {
  r: Roof;
  f: Plane;
  of: (q: P2) => P2;
  at: (v: P2) => P2;
  /** plan direction up the slope */
  up: P2;
  poly: Side[];
  cuts: Side[][];
}
function slopesOf(r: Roof): Slope[] {
  return r.planes.map((f) => {
    const g = gradient(f);
    const up: P2 = [f.gx / g, f.gy / g];
    const d0 = Math.min(...cornersOf(r).map(([x, y]) => x * up[0] + y * up[1]));
    const of = ([x, y]: P2): P2 => [y * up[0] - x * up[1], x * up[0] + y * up[1] - d0];
    const at = ([c, d]: P2): P2 => [up[0] * (d + d0) - up[1] * c, up[1] * (d + d0) + up[0] * c];
    const sides = (q: P2[], tag: (a: P2, b: P2) => RoofEdge, by?: Roof): Side[] =>
      q.map(of).map((a, i, v) => ({ tag: tag(a, v[(i + 1) % v.length]), a, b: v[(i + 1) % v.length], by }));
    /** how far a surface is above another, in the axes of this slope */
    const above = (hi: Plane, lo: Plane) => (v: P2) => zAt(hi, at(v)) - zAt(lo, at(v));
    const flat = (hi: Plane, lo: Plane) =>
      Math.hypot(hi.gx - lo.gx, hi.gy - lo.gy) < 2e-3 &&
      cornersOf(r).every((q) => Math.abs(zAt(hi, q) - zAt(lo, q)) < 0.03);
    let poly = sides(cornersOf(r), (a, b) =>
      Math.abs(a[0] - b[0]) < EPS ? "rake" : Math.max(a[1], b[1]) < EPS ? "eave" : "high",
    );
    for (const o of r.planes)
      if (o !== f)
        poly = clip(poly, above(o, f), (o.gx * up[0] + o.gy * up[1]) / gradient(o) < -0.999 ? "ridge" : "hip");
    const cuts = [...r.wings, ...(r.into ? [r.into] : [])]
      .map((o) => {
        // one plane through both: the wing keeps it, so its rafters run on to its own ridge
        const tie = () => (o === r.into ? -1 : 1);
        return o.planes.reduce(
          (q, g) => clip(q, flat(g, f) ? tie : above(g, f), "valley", o),
          sides(cornersOf(o), () => "opening", o),
        );
      })
      .filter((q) => q.length > 2);
    return { r, f, of, at, up, poly, cuts };
  });
}

/** where two sides cross, along the eave */
function crossing(x: Side, y: Side): number[] {
  const d = (s: Side): P2 => [s.b[0] - s.a[0], s.b[1] - s.a[1]];
  const [u, v] = [d(x), d(y)];
  const den = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(den) < 1e-9) return [];
  const w: P2 = [y.a[0] - x.a[0], y.a[1] - x.a[1]];
  const t = (w[0] * v[1] - w[1] * v[0]) / den;
  const s = (w[0] * u[1] - w[1] * u[0]) / den;
  return t > -EPS && t < 1 + EPS && s > -EPS && s < 1 + EPS ? [x.a[0] + t * u[0]] : [];
}

/** the pieces of one slope; `stops`: beams in the slope at which its rafters are cut */
function piecesOf(sl: Slope, stops: Side[] = []): (RoofCell & { by?: Roof })[] {
  const { r, f, at, poly, cuts } = sl;
  if (poly.length < 3) return [];
  const all = [...poly, ...cuts.flat(), ...stops];
  // an eave over the larger roof starts at the edge of that roof
  const rim: Side[] = r.into
    ? cornersOf(r.into)
        .map(sl.of)
        .map((a, i, v) => ({ tag: "opening", a, b: v[(i + 1) % 4] }))
    : [];
  const [c0, c1] = [Math.min(...poly.map((e) => e.a[0])), Math.max(...poly.map((e) => e.a[0]))];
  const xs = [
    ...all.flatMap((e) => [e.a[0], e.b[0]]),
    ...all.flatMap((x, i) => all.slice(i + 1).flatMap((y) => crossing(x, y))),
    ...rim.flatMap((x) => poly.flatMap((y) => crossing(x, y))),
  ]
    .filter((c) => c > c0 - EPS && c < c1 + EPS)
    .sort((a, b) => a - b)
    .filter((c, i, v) => i === 0 || c - v[i - 1] > 1e-4);
  interface Piece {
    c: P2;
    lower: Side;
    upper: Side;
    seat?: number;
  }
  const out: Piece[] = [];
  for (let i = 1; i < xs.length; i++) {
    const c = (xs[i - 1] + xs[i]) / 2;
    const whole = chord(poly, c);
    if (!whole) continue;
    let parts: [Side, Side][] = [whole];
    for (const q of cuts) {
      const gap = chord(q, c);
      if (!gap) continue;
      const [g0, g1] = gap.map((s) => upAt(s, c));
      parts = parts.flatMap(([lo, hi]): [Side, Side][] => {
        const [a, b] = [upAt(lo, c), upAt(hi, c)];
        if (g1 <= a || g0 >= b) return [[lo, hi]];
        return [...(g0 > a ? [[lo, gap[0]] as [Side, Side]] : []), ...(g1 < b ? [[gap[1], hi] as [Side, Side]] : [])];
      });
    }
    for (const s of stops)
      if (c > Math.min(s.a[0], s.b[0]) && c < Math.max(s.a[0], s.b[0]))
        parts = parts.flatMap(([lo, hi]): [Side, Side][] => {
          const d = upAt(s, c);
          return d > upAt(lo, c) + TINY && d < upAt(hi, c) - TINY
            ? [
                [lo, s],
                [s, hi],
              ]
            : [[lo, hi]];
        });
    for (const [lower, upper] of parts) {
      if (upAt(upper, c) - upAt(lower, c) < TINY) continue;
      const q = at([c, upAt(lower, c)]);
      const roof = r.into && lower.tag === "eave" && over(r.into, q, -TINY) ? heightOf(r.into, q) : undefined;
      const seat = roof !== undefined && roof < zAt(f, q) + TINY ? roof + r.into!.depth : undefined;
      const last = out.find(
        (x) =>
          x.lower === lower &&
          x.upper === upper &&
          Math.abs(x.c[1] - xs[i - 1]) < EPS &&
          (x.seat === undefined) === (seat === undefined),
      );
      if (last) last.c = [last.c[0], xs[i]];
      else out.push({ c: [xs[i - 1], xs[i]], lower, upper, seat });
    }
  }
  return out
    .filter(({ c }) => c[1] - c[0] > TINY)
    .map(({ c, lower, upper, seat }) => {
      const top = (s: Side, x: number): P3 => {
        const q = at([x, upAt(s, x)]);
        return [...q, zAt(f, q) + r.depth];
      };
      const len = c.map((x) => Math.max(0, upAt(upper, x) - upAt(lower, x))) as P2;
      const ends = (s: Side): [P3, P3] => [top(s, c[0]), top(s, c[1])];
      const by = lower.tag === "valley" ? lower.by : undefined;
      const here = seat !== undefined && r.into ? at([(c[0] + c[1]) / 2, upAt(lower, (c[0] + c[1]) / 2)]) : undefined;
      return {
        lower: lower.tag,
        upper: upper.tag,
        lo: ends(lower),
        hi: ends(upper),
        len,
        width: c[1] - c[0],
        ...(here ? { seat: heightOf(r.into!, here) + r.into!.depth } : {}),
        by,
      };
    });
}

// ---------------------------------------------------------------- beams of the roof

/** a beam a complete roof frame has: from its low end to its high end, plan and top, ft */
export interface RoofLine {
  /** the same line after an edit of the roof */
  key: string;
  role: "ridge" | "hip" | "valley" | "header" | "trimmer";
  /** marks of the roofs it belongs to */
  of: string;
  a: P3;
  b: P3;
  /** side walls of a dormer on a trimmer: from and to, ft from its low end, and their height there */
  wall?: { x: P2; h: P2 };
}

const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** a plan point on the line through a and b */
const onLine = (q: readonly number[], a: readonly number[], b: readonly number[]) => {
  const L = dist(a, b) || 1;
  return Math.abs((q[0] - a[0]) * (b[1] - a[1]) - (q[1] - a[1]) * (b[0] - a[0])) / L;
};
/** edges that lie on one line put together, each from its low end to its high end */
function whole(edges: [P3, P3][]): [P3, P3][] {
  const out: [P3, P3][] = [];
  for (const e of edges.filter(([a, b]) => dist(a, b) > TINY)) {
    // straight in height too: the two hips that meet at the top of a square roof are two beams
    const same = out.find(([a, b]) =>
      e.every((q) => {
        const t = ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / dist(a, b) ** 2;
        return onLine(q, a, b) < TINY && Math.abs(lerp(a[2], b[2], t) - q[2]) < TINY;
      }),
    );
    const ends = [...(same ?? []), ...e];
    const [o, far] = [ends[0], ends[1]];
    const s = (q: P3) => (q[0] - o[0]) * (far[0] - o[0]) + (q[1] - o[1]) * (far[1] - o[1]);
    const by = [...ends].sort((x, y) => s(x) - s(y));
    const [a, b] = [by[0], by[by.length - 1]];
    const line: [P3, P3] = a[2] > b[2] + 1e-9 ? [b, a] : [a, b];
    if (same) out[out.indexOf(same)] = line;
    else out.push(line);
  }
  return out;
}

/** a wing whose front stands on the larger roof, or whose side walls do: framed in an opening of that roof */
interface Tray {
  slope: Slope;
  /** its two sides along the eave, its front and the place it dies into the roof, up the slope */
  c: P2;
  d: P2;
}
/** the slope of the larger roof a wing runs into, and the place of its apex on it */
function hostSlope(w: Roof): { slope: Slope; apex: P2; top: number } {
  const a = w.into!;
  const [far] = [w.box.at((w.s[0] + w.s[1]) / 2, (w.c[0] + w.c[1]) / 2)];
  const L = dist(far, w.apex!) || 1;
  // just before the apex: at the ridge both slopes are as high
  const near: P2 = [0, 1].map((k) => w.apex![k] + ((far[k] - w.apex![k]) * TINY) / L) as P2;
  const slope = slopesOf(a).sort((x, y) => zAt(x.f, near) - zAt(y.f, near))[0];
  const apex = slope.of(w.apex!);
  const e = chord(slope.poly, apex[0] + 1e-4) ?? chord(slope.poly, apex[0] - 1e-4);
  return { slope, apex, top: e ? upAt(e[1], apex[0]) : apex[1] };
}
function trayOf(w: Roof, cells: RoofCell[]): Tray | undefined {
  const { slope, apex, top } = hostSlope(w);
  const q = cornersOf(w).map(slope.of);
  const front = Math.min(...q.map((v) => v[1]));
  const onRoof = cells.some((x) => x.seat !== undefined && x.width > NEAR);
  if (!isSquare(w, slope.f) || (front < NEAR && !onRoof)) return undefined;
  return {
    slope,
    c: [Math.min(...q.map((v) => v[0])), Math.max(...q.map((v) => v[0]))],
    d: [Math.max(0, front), apex[1] > top - NEAR ? top : apex[1]],
  };
}

const cellsOf = (r: Roof, stops: (sl: Slope) => Side[] = () => []) =>
  slopesOf(r).flatMap((sl) => piecesOf(sl, stops(sl)));

/** the beams of each roof; what the drawing holds already is not looked at */
function linesOf(r: Roof): RoofLine[] {
  const out: RoofLine[] = [];
  const cells = cellsOf(r);
  const mark = r.m.mark;
  const add = (role: RoofLine["role"], n: number | string, a: P3, b: P3, more: Partial<RoofLine> = {}) =>
    dist(a, b) > NEAR && out.push({ key: `${r.key}|${role}|${n}`, role, of: mark, a, b, ...more });
  const top = (f: Roof, q: P2, depth = f.depth): P3 => [...q, heightOf(f, q) + depth];

  if (r.m.plan!.roof !== "shed") {
    const mid = (r.s[0] + r.s[1]) / 2;
    const half = r.m.plan!.roof === "hip" ? (r.s[1] - r.s[0]) / 2 : 0;
    const end = (k: 0 | 1): P2 =>
      r.apex && r.open === k ? r.apex : r.box.at(mid, r.c[k] + (k ? -1 : 1) * Math.min(half, (r.c[1] - r.c[0]) / 2));
    add("ridge", 0, top(r, end(0)), top(r, end(1)));
  }
  whole(cells.flatMap((x) => (x.upper === "hip" ? [x.hi] : [])))
    .sort(([a], [b]) => a[0] - b[0] || a[1] - b[1])
    .forEach(([a, b], i) => add("hip", i, a, b));

  const main = r.into;
  if (!main) return out;
  const depth = Math.min(r.depth, main.depth);
  const tray = trayOf(r, cells);
  const { slope, apex, top: topAt } = hostSlope(r);
  const valleys = whole(cellsOf(main).flatMap((x) => (x.lower === "valley" && x.by === r ? [x.lo] : [])))
    .map(([a, b]): [P3, P3] => [
      [a[0], a[1], a[2] - main.depth + depth],
      [b[0], b[1], b[2] - main.depth + depth],
    ])
    .sort(([a], [b]) => slope.of([a[0], a[1]])[0] - slope.of([b[0], b[1]])[0]);
  const on = (c: number, d: number) => top(main, slope.at([c, d]));
  // a wing that dies into the slope below the ridge: one valley runs on to the ridge and carries the other
  if (!tray && apex[1] < topAt - NEAR) {
    const far = valleys.map(([a, b]) => {
      if (dist(b, r.apex!) > TINY) return undefined;
      const [v, x] = [slope.of([a[0], a[1]]), slope.of([b[0], b[1]])];
      const ray: Side = { tag: "valley", a: x, b: [x[0] + 100 * (x[0] - v[0]), x[1] + 100 * (x[1] - v[1])] };
      const ends = slope.poly.flatMap((e) =>
        e.tag === "rake" ? [] : crossing(ray, e).map((c) => ({ c, d: upAt(e, c), ridge: e.tag === "ridge" })),
      );
      return ends.filter((e) => e.d > x[1] + TINY)[0];
    });
    const best = far.map((e, i) => ({ e, i })).filter((x) => x.e);
    const pick = best.sort((x, y) => +y.e!.ridge - +x.e!.ridge || x.e!.d - y.e!.d || x.i - y.i)[0];
    if (pick) {
      const [x, y, z] = on(pick.e!.c, pick.e!.d);
      valleys[pick.i] = [valleys[pick.i][0], [x, y, z - main.depth + depth]];
    }
  }
  valleys.forEach(([a, b], i) => add("valley", i, a, b, { of: `${mark} and ${main.m.mark}` }));
  if (tray) {
    const of = `${mark} in ${main.m.mark}`;
    const [d0, d1] = tray.d;
    if (d0 > NEAR) add("header", "front", on(tray.c[0], d0), on(tray.c[1], d0), { of });
    if (d1 < topAt - TINY) add("header", "back", on(tray.c[0], d1), on(tray.c[1], d1), { of });
    tray.c.forEach((c, i) => {
      const e = chord(slope.poly, c + (i ? -1e-3 : 1e-3));
      if (!e) return;
      const [a, b] = [on(c, 0), on(c, upAt(e[1], c))];
      // side wall: from the roof up to the plate of the dormer
      const rises = (d: number) => {
        const q = slope.at([c + (i ? -TINY : TINY), d]);
        return heightOf(r, q) - heightOf(main, q) - main.depth;
      };
      const [h0, h1] = [rises(d0), rises(d1)];
      const x1 = h1 > 0 ? d1 : d0 + ((d1 - d0) * h0) / (h0 - h1);
      add("trimmer", i, a, b, { of, ...(h0 > TINY ? { wall: { x: [d0, x1], h: [h0, Math.max(0, h1)] } } : {}) });
    });
  }
  return out;
}

/** the slope of a drawn roof at a plan point: its axes along the eave and up, and the top of the rafters up it */
export function slopeAt(p: Project, ref: { id: string; k: number }, q: P2) {
  const r = roofsOf(p).find((x) => x.m.id === ref.id && x.k === ref.k);
  const sl = r && over(r, q, NEAR) && slopesOf(r).sort((x, y) => zAt(x.f, q) - zAt(y.f, q))[0];
  if (!sl) return undefined;
  const { of, at, up, f, poly } = sl;
  const c = of(q)[0];
  return {
    of,
    at,
    up,
    u: r.box.u,
    dir: r.box.dir,
    pitch: gradient(f) * 12,
    z: (d: number) => zAt(f, at([c, d])) + r.depth,
    /** how far up it goes there */
    top: upAt((chord(poly, c) ?? [poly[0], poly[0]])[1], c),
  };
}

/** the beams of the drawn roofs: ridges, hips, valleys, and the headers and trimmers of dormers */
export const roofLines = (p: Project): (RoofLine & { id: string; k: number })[] =>
  roofsOf(p).flatMap((r) => linesOf(r).map((l) => ({ ...l, id: r.m.id, k: r.k })));

export interface RoofShape {
  cells: RoofCell[];
  /** the rafters' horizontal run as framed, and the corners to draw a roof of one slope from, where it ends */
  run: number;
  reach?: [P2, P2];
  /** side walls of a dormer, from the roof up to its rafters */
  walls: P3[][];
}
/**
 * The slope pieces of every hip roof and every roof joined to another, by `<id>#<location>`. The rafters stop at the
 * header behind a dormer, and at a valley beam that runs on past the smaller roof, where one is drawn.
 */
export function roofShapes(p: Project): Map<string, RoofShape> {
  if (!p.members.some((m) => m.kind === "rafter" && (m.plan?.into || m.plan?.roof === "hip"))) return new Map();
  const roofs = roofsOf(p);
  const beams = p.members.flatMap((m) =>
    m.kind === "beam" && m.plan
      ? [m.plan, ...(m.plan.also ?? [])].map((c) => [
          [c.x1, c.y1],
          [c.x2 ?? c.x1, c.y2 ?? c.y1],
        ])
      : [],
  );
  const drawn = (a: P3, b: P3) => {
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return beams.some(([x, y]) => {
      const L = dist(x, y);
      if (L < NEAR || onLine(mid, x, y) > NEAR || onLine(b, x, y) > NEAR) return false;
      const s = ((mid[0] - x[0]) * (y[0] - x[0]) + (mid[1] - x[1]) * (y[1] - x[1])) / L;
      return s > 0 && s < L;
    });
  };
  const out = new Map<string, RoofShape>();
  for (const r of roofs) {
    if (r.m.plan!.roof !== "hip" && !r.into && !r.wings.length) continue;
    const lines = r.wings.flatMap((w) => linesOf(w).map((l) => ({ l, w })));
    const cells = cellsOf(r, (sl) =>
      lines.flatMap(({ l, w }): Side[] => {
        const past = l.role === "valley" && w.apex && dist(l.b, w.apex) > NEAR;
        const back = l.role === "header" && l.key.endsWith("back");
        if (!past && !back) return [];
        const a: P3 = past ? [...w.apex!, l.b[2]] : l.a;
        // the line lies in this slope, between the smaller roof and the ridge
        const mid: P2 = [(a[0] + l.b[0]) / 2, (a[1] + l.b[1]) / 2];
        if (Math.abs(zAt(sl.f, mid) - heightOf(r, mid)) > EPS || !drawn(a, l.b)) return [];
        return [{ tag: past ? "valley" : "opening", a: sl.of([a[0], a[1]]), b: sl.of([l.b[0], l.b[1]]) }];
      }),
    );
    const walls = (r.into ? linesOf(r) : []).flatMap(({ a, b, wall }): P3[][] => {
      if (!wall) return [];
      const at = (i: 0 | 1, h: number): P3 => {
        const t = wall.x[i] / dist(a, b);
        return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t) + h];
      };
      return [[at(0, 0), at(1, 0), at(1, wall.h[1]), at(0, wall.h[0])]];
    });
    const shed = r.m.plan!.roof === "shed";
    const run = (r.s[1] - r.s[0]) / (shed ? 1 : 2);
    // from the corner at its low side
    const { x1, y1 } = r.m.plan!;
    const [s, c] = r.box.of([x1, y1]).map((v, i) => (Math.abs(v - r.box[i ? "c" : "s"][0]) < TINY ? 0 : 1));
    const at = (i: number, j: number) => r.box.at(r.s[i], r.c[j]);
    out.set(r.key, { cells, walls, run, ...(shed && r.into ? { reach: [at(s, c), at(1 - s, 1 - c)] } : {}) });
  }
  return out;
}

/** the rafters of the slopes at their spacing (ft), counted from the same corner, and one at each end of a piece */
export function rafterLines(cells: RoofCell[], spacing: number): [P3, P3][] {
  const out = new Map<string, [P3, P3]>();
  const o = cells[0]?.lo[0];
  for (const { lo, hi, width } of cells) {
    const up = [0, 1].map((k) => hi[0][k] - lo[0][k] + hi[1][k] - lo[1][k]);
    const g = Math.hypot(up[0], up[1]) || 1;
    const across = (lo[1][0] - lo[0][0]) * up[1] - (lo[1][1] - lo[0][1]) * up[0] < 0 ? -1 : 1;
    const from = (across * ((lo[0][0] - o[0]) * up[1] - (lo[0][1] - o[1]) * up[0])) / g;
    const ts = [0, 1];
    for (let x = Math.ceil(from / spacing + 1e-6) * spacing; x < from + width - TINY; x += spacing)
      ts.push((x - from) / width);
    for (const t of ts) {
      const [a, b] = [lo, hi].map((e) => [0, 1, 2].map((k) => lerp(e[0][k], e[1][k], t)) as P3);
      if (dist(a, b) > NEAR) out.set([...a, ...b].map((v) => v.toFixed(2)).join(), [a, b]);
    }
  }
  return [...out.values()];
}
/** plan area of the pieces, sf, and the length of their eaves, ft */
export const cellArea = (cells: RoofCell[]) => cells.reduce((v, x) => v + ((x.len[0] + x.len[1]) / 2) * x.width, 0);
export const eaveLength = (cells: RoofCell[]) => cells.reduce((v, x) => v + (x.lower === "eave" ? x.width : 0), 0);

/** locations of roofs set to run into another one that they do not reach */
export const looseRoofs = (p: Project): { id: string; k: number }[] =>
  roofsOf(p)
    .filter((r) => r.m.plan!.into && !r.into)
    .map((r) => ({ id: r.m.id, k: r.k }));

// ---------------------------------------------------------------- load on the edges

/** a stretch of bearing under a roof: part of the rafters' reaction per foot at its two ends */
export interface RoofBearing {
  edge: RoofEdge;
  /** reaction of the rafter design: 0 at its lower end, 1 at its upper end */
  support: 0 | 1;
  a: P3;
  b: P3;
  share: P2;
  seat?: number;
}

/**
 * What the rafters of the slope pieces put on each edge, as a part of the reaction per foot of the designed
 * (longest) rafter. A jack rafter of length l carries w l / 2 to each end (w l to its lower end at a ridge board),
 * its eave overhang to the plate, and a foot of hip or valley takes the rafters of its length across the slope.
 */
export function roofBearings(m: Rafter, cells: RoofCell[]): RoofBearing[] {
  const { run, overhang: oh } = m;
  const board = m.ridge === "board";
  const lower = (l: number, eave: boolean) => {
    const full = board ? run + oh : (run + oh) ** 2 / (2 * run);
    const own = board ? l : l / 2;
    return (own + (eave ? (board ? oh : oh + oh ** 2 / (2 * run)) : 0)) / full;
  };
  const upper = (l: number, eave: boolean) => (board ? 0 : eave ? l / run : (l * run) / (run ** 2 - oh ** 2));
  type Part = RoofBearing & { s: P2; line: number };
  const parts: Part[] = [];
  const base: [P3, P3][] = [];
  const put = (edge: RoofEdge, support: 0 | 1, [a, b]: [P3, P3], f: P2, width: number, seat?: number) => {
    const L = dist(a, b);
    if (L < TINY || Math.max(...f) < 1e-6) return;
    const share = f.map((v) => (v * width) / L) as P2;
    let line = base.findIndex((o) => onLine(a, ...o) < TINY && onLine(b, ...o) < TINY);
    if (line < 0) line = base.push([a, b]) - 1;
    const [o, e] = base[line];
    const at = (q: P3) => ((q[0] - o[0]) * (e[0] - o[0]) + (q[1] - o[1]) * (e[1] - o[1])) / dist(o, e);
    const s: P2 = [at(a), at(b)];
    parts.push(
      s[0] <= s[1]
        ? { edge, support, a, b, share, s, line, seat }
        : { edge, support, a: b, b: a, share: [share[1], share[0]], s: [s[1], s[0]], line, seat },
    );
  };
  for (const x of cells) {
    const eave = x.lower === "eave";
    // a strip too short for rafters between an opening and the ridge hangs from the ridge alone
    if (x.lower === "opening" && Math.max(...x.len) < NEAR) {
      put(x.upper, 1, x.hi, [2 * upper(x.len[0], false), 2 * upper(x.len[1], false)], x.width);
      continue;
    }
    put(x.lower, 0, x.lo, [lower(x.len[0], eave), lower(x.len[1], eave)], x.width, x.seat);
    put(x.upper, 1, x.hi, [upper(x.len[0], eave), upper(x.len[1], eave)], x.width);
  }
  // both sides of a ridge or hip together, in stretches along which the load is straight
  const out: RoofBearing[] = [];
  const groups = new Map<string, Part[]>();
  for (const q of parts) {
    const key = [q.line, q.edge, q.support, q.seat === undefined].join("|");
    groups.set(key, [...(groups.get(key) ?? []), q]);
  }
  for (const g of groups.values()) {
    const xs = g
      .flatMap((q) => q.s)
      .sort((a, b) => a - b)
      .filter((v, i, all) => i === 0 || v - all[i - 1] > TINY);
    let last: (RoofBearing & { s: P2 }) | undefined;
    for (let i = 1; i < xs.length; i++) {
      const [s0, s1] = [xs[i - 1], xs[i]];
      const on = g.filter((q) => q.s[0] < s0 + TINY && q.s[1] > s1 - TINY);
      if (!on.length) continue;
      const t = (q: Part, s: number) => Math.min(1, Math.max(0, (s - q.s[0]) / (q.s[1] - q.s[0])));
      const share = [s0, s1].map((s) => on.reduce((v, q) => v + lerp(...q.share, t(q, s)), 0)) as P2;
      const pt = (s: number) => [0, 1, 2].map((k) => lerp(on[0].a[k], on[0].b[k], t(on[0], s))) as P3;
      const slope = (v: { s: P2; share: P2 }) => (v.share[1] - v.share[0]) / (v.s[1] - v.s[0]);
      const next = { edge: g[0].edge, support: g[0].support, a: pt(s0), b: pt(s1), share, s: [s0, s1] as P2 };
      if (
        last &&
        Math.abs(last.s[1] - s0) < TINY &&
        Math.abs(last.share[1] - share[0]) < 1e-3 &&
        Math.abs(slope(last) - slope(next)) < 1e-3
      )
        Object.assign(last, { b: next.b, share: [last.share[0], share[1]], s: [last.s[0], s1] });
      else {
        last = { ...next, ...(g[0].seat === undefined ? {} : { seat: Math.min(...on.map((q) => q.seat!)) }) };
        out.push(last);
      }
    }
  }
  return out;
}
