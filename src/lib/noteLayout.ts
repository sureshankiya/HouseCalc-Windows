/**
 * Places the tags and leader notes of a finished drawing in its clear space, by the house leader rules: the text
 * clear of every line and of other text, a horizontal shoulder off the first line, one bend, a leg at 30° to 60°,
 * no two leaders crossing, no leader through text or along a line. All notes of a drawing are solved together.
 */
import type { Pen } from "./dxf";
import { arialWidth } from "./penTools";

type P2 = [number, number];
export type Rect = [x0: number, y0: number, x1: number, y1: number];

/** notes 3/32 in., on a 0.15 in. pitch */
export const NOTE = 3 / 32;
export const PITCH = 0.15;
const GAP = 0.06;

const grow = (b: Rect, d: number): Rect => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
const meet = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** passes a drawing on to the pen and keeps its lines and the boxes of its texts */
export class Recorder implements Pen {
  lines: [P2, P2][] = [];
  texts: Rect[] = [];
  /** hatched parts, drawn past the recorder: no text there, a leader may run into them */
  filled: Rect[] = [];
  constructor(private w: Pen) {}
  /** nothing drawn in the box */
  free(b: Rect) {
    return ![...this.texts, ...this.filled].some((t) => meet(t, b)) && !this.lines.some(([p, q]) => segBox(p, q, b));
  }
  /** nothing drawn within r of a point */
  clear([x, y]: P2, r: number) {
    return (
      !this.texts.some((b) => meet(b, [x - r, y - r, x + r, y + r])) &&
      !this.lines.some(([p, q]) => segGap(p, q, [x, y], [x, y]) < r)
    );
  }
  text: Pen["text"] = (layer, x, y, h, s, o = {}) => {
    const width = arialWidth(s, h);
    const from = o.center || o.ha === 1 || o.ha === 4 ? -width / 2 : o.right || o.ha === 2 ? -width : 0;
    const low = o.center || o.ha === 4 ? -h / 2 : 0;
    const r = ((o.rot ?? 0) * Math.PI) / 180;
    const c = [
      [from, low],
      [from + width, low],
      [from + width, low + h],
      [from, low + h],
    ].map(([a, b]) => [x + a * Math.cos(r) - b * Math.sin(r), y + a * Math.sin(r) + b * Math.cos(r)]);
    const at = (k: number, f: (...n: number[]) => number) => f(...c.map((p) => p[k]));
    this.texts.push([at(0, Math.min), at(1, Math.min), at(0, Math.max), at(1, Math.max)]);
    this.w.text(layer, x, y, h, s, o);
  };
  solid: Pen["solid"] = (layer, p) => {
    p.forEach((q, i) => this.lines.push([q, p[(i + 1) % p.length]]));
    this.w.solid(layer, p);
  };
  pline: Pen["pline"] = (layer, p, width) => {
    p.slice(1).forEach((q, i) => this.lines.push([p[i], q]));
    this.w.pline(layer, p, width);
  };
  circle: Pen["circle"] = (layer, x, y, r) => {
    const at = (i: number): P2 => [x + r * Math.cos((i * Math.PI) / 8), y + r * Math.sin((i * Math.PI) / 8)];
    for (let i = 0; i < 16; i++) this.lines.push([at(i), at(i + 1)]);
    this.w.circle(layer, x, y, r);
  };
  rect: Pen["rect"] = (layer, x0, y0, x1, y1) => {
    this.lines.push(
      [
        [x0, y0],
        [x1, y0],
      ],
      [
        [x1, y0],
        [x1, y1],
      ],
      [
        [x1, y1],
        [x0, y1],
      ],
      [
        [x0, y1],
        [x0, y0],
      ],
    );
    this.w.rect(layer, x0, y0, x1, y1);
  };
  line: Pen["line"] = (layer, x1, y1, x2, y2) => {
    this.lines.push([
      [x1, y1],
      [x2, y2],
    ]);
    this.w.line(layer, x1, y1, x2, y2);
  };
}

const CELL = 0.03;
/** where a drawing has ink, as a raster with summed areas: "is this box clear" in one step */
class Ink {
  private nx: number;
  private ny: number;
  private all: Int32Array;
  private words: Int32Array;
  private cells: Uint8Array;
  private filled: Rect[];
  constructor(
    private area: Rect,
    r: Recorder,
  ) {
    this.filled = r.filled;
    this.nx = Math.ceil((area[2] - area[0]) / CELL) + 1;
    this.ny = Math.ceil((area[3] - area[1]) / CELL) + 1;
    this.cells = new Uint8Array(this.nx * this.ny);
    const text = new Uint8Array(this.nx * this.ny);
    for (const [p, q] of r.lines) {
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / (CELL / 2)));
      for (let i = 0; i <= n; i++) {
        const c = this.cell(p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n);
        if (c >= 0) this.cells[c] = 1;
      }
    }
    for (const b of r.texts)
      for (let x = b[0]; x < b[2] + CELL; x += CELL)
        for (let y = b[1]; y < b[3] + CELL; y += CELL) {
          const c = this.cell(Math.min(x, b[2]), Math.min(y, b[3]));
          if (c >= 0) this.cells[c] = text[c] = 1;
        }
    this.all = this.sums(this.cells);
    this.words = this.sums(text);
  }
  private cell(x: number, y: number) {
    const i = Math.floor((x - this.area[0]) / CELL);
    const j = Math.floor((y - this.area[1]) / CELL);
    return i < 0 || j < 0 || i >= this.nx || j >= this.ny ? -1 : j * this.nx + i;
  }
  private sums(v: Uint8Array) {
    const W = this.nx + 1;
    const s = new Int32Array(W * (this.ny + 1));
    for (let j = 0; j < this.ny; j++)
      for (let i = 0, row = 0; i < this.nx; i++) {
        row += v[j * this.nx + i];
        s[(j + 1) * W + i + 1] = s[j * W + i + 1] + row;
      }
    return s;
  }
  private count(s: Int32Array, b: Rect) {
    const lim = (v: number, n: number) => Math.max(0, Math.min(n, v));
    const i0 = lim(Math.floor((b[0] - this.area[0]) / CELL), this.nx);
    const i1 = lim(Math.floor((b[2] - this.area[0]) / CELL) + 1, this.nx);
    const j0 = lim(Math.floor((b[1] - this.area[1]) / CELL), this.ny);
    const j1 = lim(Math.floor((b[3] - this.area[1]) / CELL) + 1, this.ny);
    const W = this.nx + 1;
    return i1 <= i0 || j1 <= j0 ? 0 : s[j1 * W + i1] - s[j0 * W + i1] - s[j1 * W + i0] + s[j0 * W + i0];
  }
  inside(b: Rect) {
    return b[0] >= this.area[0] && b[1] >= this.area[1] && b[2] <= this.area[2] && b[3] <= this.area[3];
  }
  busy(b: Rect) {
    return this.count(this.all, b) > 0 || this.filled.some((f) => meet(f, b));
  }
  inked(b: Rect) {
    return this.count(this.all, b) > 0;
  }
  worded(b: Rect) {
    return this.count(this.words, b) > 0;
  }
  /** lines crossed from p to q, and the longest stretch run along one, in */
  along(p: P2, q: P2): { hits: number; run: number } {
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / (CELL / 2)));
    let hits = 0;
    let run = 0;
    let now = 0;
    for (let i = 0; i <= n; i++) {
      const c = this.cell(p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n);
      if (c >= 0 && this.cells[c]) {
        if (!now) hits++;
        now += CELL / 2;
        run = Math.max(run, now);
      } else now = 0;
    }
    return { hits, run };
  }
}

/* ---------------------------------------------------------------- tags */

/** a tag of half size hw × hh at the first clear one of its spots; `to`: a leader to the member from farther off */
export interface TagAsk {
  half: P2;
  spots: { at: P2; to?: P2 }[];
  draw: (at: P2) => void;
}

/**
 * draws the tags, each at its first clear spot (its first spot when none is); one that finds none is placed
 * before the others in another try. The number without a clear spot.
 */
export function placeTags(
  r: Recorder,
  area: Rect,
  asks: TagAsk[],
  layer: string,
  /** lines that break under a tag: it still goes clear of them where it can */
  soft: [P2, P2][] = [],
): number {
  const ink = new Ink(area, r);
  const box = ({ half }: TagAsk, at: P2): Rect => [at[0] - half[0], at[1] - half[1], at[0] + half[0], at[1] + half[1]];
  /** the edge of the tag toward the member */
  const edge = ({ half }: TagAsk, at: P2, to: P2): P2 => {
    const d: P2 = [to[0] - at[0], to[1] - at[1]];
    const f = Math.min(half[0] / Math.max(Math.abs(d[0]), 1e-9), half[1] / Math.max(Math.abs(d[1]), 1e-9), 1);
    return [at[0] + d[0] * f, at[1] + d[1] * f];
  };
  type Spot = TagAsk["spots"][number];
  const place = (order: TagAsk[]) => {
    const got = new Map<TagAsk, Spot>();
    const set: Rect[] = [];
    const legs: [P2, P2][] = [];
    for (const ask of order) {
      const clear = (s: Spot, over = 0, strict = false) => {
        const b = grow(box(ask, s.at), 0.06);
        if (strict && soft.some(([p, q]) => segBox(p, q, b))) return false;
        if (!ink.inside(b) || ink.busy(b) || set.some((x) => meet(x, b)) || legs.some(([p, q]) => segBox(p, q, b)))
          return false;
        if (!s.to) return true;
        const from = edge(ask, s.at, s.to);
        const L = Math.hypot(s.to[0] - from[0], s.to[1] - from[1]);
        const near: P2 = [s.to[0] + ((from[0] - s.to[0]) * 0.05) / L, s.to[1] + ((from[1] - s.to[1]) * 0.05) / L];
        return (
          ink.along(from, near).hits <= over &&
          !set.some((x) => segBox(from, near, x)) &&
          !legs.some(([p, q]) => segGap(p, q, from, near) < 0.05)
        );
      };
      // in a tight place a leader may cross a few lines
      const s =
        ask.spots.find((x) => clear(x, 0, true)) ??
        ask.spots.find((x) => clear(x)) ??
        ask.spots.find((x) => x.to && clear(x, 4));
      if (!s) continue;
      got.set(ask, s);
      set.push(box(ask, s.at));
      if (s.to) legs.push([edge(ask, s.at, s.to), s.to]);
    }
    return got;
  };
  let order = asks;
  let best = place(order);
  for (let i = 0; i < 8 && best.size < asks.length; i++) {
    const got = i ? place(order) : best;
    if (got.size > best.size) best = got;
    order = [...order.filter((a) => !got.has(a)), ...order.filter((a) => got.has(a))];
  }
  for (const ask of asks) {
    const s = best.get(ask) ?? { at: ask.spots[0].at };
    if (s.to) r.line(layer, ...edge(ask, s.at, s.to), ...s.to);
    ask.draw(s.at);
  }
  return asks.length - best.size;
}

/* ---------------------------------------------------------------- notes with leaders */

export interface NoteAsk {
  lines: string[];
  /** where the arrow may point, best first; `out`: the way off the face there; `last`: only for want of a better one */
  tips: { at: P2; out?: P2; last?: boolean }[];
}
interface Placed {
  /** its number among the candidates of the drawing */
  id: number;
  cost: number;
  tip: P2;
  bend: P2;
  /** where the shoulder meets the text */
  end: P2;
  box: Rect;
}

const cross = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export const segGap = (p: P2, q: P2, a: P2, b: P2): number => {
  if (cross(p, q, a) * cross(p, q, b) < 0 && cross(a, b, p) * cross(a, b, q) < 0) return 0;
  const to = (v: P2, s: P2, e: P2) => {
    const d: P2 = [e[0] - s[0], e[1] - s[1]];
    const l = d[0] ** 2 + d[1] ** 2;
    const t = l ? Math.max(0, Math.min(1, ((v[0] - s[0]) * d[0] + (v[1] - s[1]) * d[1]) / l)) : 0;
    return Math.hypot(v[0] - s[0] - d[0] * t, v[1] - s[1] - d[1] * t);
  };
  return Math.min(to(p, a, b), to(q, a, b), to(a, p, q), to(b, p, q));
};
export const segBox = (p: P2, q: P2, b: Rect): boolean => {
  if ([p, q].some((v) => v[0] > b[0] && v[0] < b[2] && v[1] > b[1] && v[1] < b[3])) return true;
  const c: P2[] = [
    [b[0], b[1]],
    [b[2], b[1]],
    [b[2], b[3]],
    [b[0], b[3]],
  ];
  return c.some((v, i) => segGap(p, q, v, c[(i + 1) % 4]) === 0);
};
const legs = (n: Placed): [P2, P2][] => [
  [n.tip, n.bend],
  [n.bend, n.end],
];
/** two notes that cannot both stand: their texts or leaders cross or come too close */
const clash = (a: Placed, b: Placed) =>
  meet(grow(a.box, 0.15), b.box) ||
  legs(a).some(([p, q]) => segBox(p, q, grow(b.box, 0.06))) ||
  legs(b).some(([p, q]) => segBox(p, q, grow(a.box, 0.06))) ||
  legs(a).some(([p, q]) => legs(b).some(([s, e]) => segGap(p, q, s, e) < 0.1));

const LEGS = [0.5, 0.35, 0.7, 0.9, 1.2, 1.6];
const SHOULDERS = [0.25, 0.5, 0.9, 1.4, 2, 2.8];
const ANGLES = [45, 35, 55, 60, 30];

function candidates(ink: Ink, ask: NoteAsk): Placed[] {
  const first = arialWidth(ask.lines[0], NOTE);
  const width = Math.max(...ask.lines.map((l) => arialWidth(l, NOTE)));
  const deep = (ask.lines.length - 1) * PITCH + NOTE / 2;
  const out: Placed[] = [];
  const add = (at: P2, bend: P2, side: number, shoulder: number, base: number) => {
    const end: P2 = [bend[0] + side * shoulder, bend[1]];
    const x0 = side > 0 ? end[0] + GAP : end[0] - GAP - first;
    const box: Rect = [x0, end[1] - deep, x0 + width, end[1] + NOTE / 2];
    if (!ink.inside(box) || ink.busy(grow(box, 0.12))) return;
    // clear of the lines of its own text under the first
    if (ask.lines.length > 1 && segBox(at, bend, grow([box[0], box[1], box[2], end[1] - NOTE], 0.04))) return;
    const L = Math.hypot(bend[0] - at[0], bend[1] - at[1]);
    const from: P2 = [at[0] + ((bend[0] - at[0]) * 0.1) / L, at[1] + ((bend[1] - at[1]) * 0.1) / L];
    if (shoulder && ink.inked([Math.min(bend[0], end[0]), bend[1] - 0.05, Math.max(bend[0], end[0]), bend[1] + 0.05]))
      return;
    for (let f = 0; f <= 1.001; f += 0.1) {
      const v: P2 = [from[0] + (bend[0] - from[0]) * f, from[1] + (bend[1] - from[1]) * f];
      if (ink.worded(grow([...v, ...v], 0.06))) return;
    }
    const { hits, run } = ink.along(from, bend);
    if (run > 0.18) return;
    const cost = base + 1.5 * hits + 0.25 * shoulder + 0.4 * Math.abs(L - 0.6) + (ink.busy(grow(box, 0.2)) ? 0.5 : 0);
    out.push({ id: 0, cost, tip: at, bend, end, box });
  };
  ask.tips.forEach(({ at, out: n, last }, i) => {
    const base = 0.05 * i + (last ? 1 : 0);
    for (const side of [1, -1]) {
      if (!n || side * n[0] > 0.7)
        for (const L of [0.5, 0.8, 1.2, 1.7]) add(at, [at[0] + side * L, at[1]], side, 0, base + 0.15);
      for (const ang of ANGLES)
        for (const up of [1, -1]) {
          const d: P2 = [side * Math.cos((ang * Math.PI) / 180), up * Math.sin((ang * Math.PI) / 180)];
          if (n && d[0] * n[0] + d[1] * n[1] < 0.25) continue;
          for (const L of LEGS)
            for (const s of SHOULDERS)
              add(at, [at[0] + d[0] * L, at[1] + d[1] * L], side, s, base + 0.01 * Math.abs(ang - 45));
        }
    }
  });
  out.sort((a, b) => a.cost - b.cost);
  // the cheapest few of each spot, so that the choice covers the sheet
  const spots = new Map<string, number>();
  return out
    .filter((c) => {
      const id = `${Math.round(c.box[0] / 0.3)},${Math.round(c.box[1] / 0.2)}`;
      const n = spots.get(id) ?? 0;
      spots.set(id, n + 1);
      return n < 2;
    })
    .slice(0, 160);
}

/** draws the notes, solved together; returns those that found no clear place */
export function placeNotes(r: Recorder, area: Rect, asks: NoteAsk[], layer: string): NoteAsk[] {
  const ink = new Ink(area, r);
  const all = asks.map((a) => candidates(ink, a));
  const N = all.flat().map((c, i) => (c.id = i)).length;
  /** 1 clash, 2 none; 0 not looked at yet */
  const known = new Uint8Array(N * N);
  const clashes = (a: Placed, b: Placed) => (known[a.id * N + b.id] ||= clash(a, b) ? 1 : 2) === 1;
  const MISS = 50;
  let best: (Placed | undefined)[] = [];
  let bestCost = Infinity;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const order = asks.map((_, i) => i).sort((a, b) => all[a].length - all[b].length);
  for (let round = 0; round < 24 && bestCost > 0; round++) {
    const keys = order.map((i) => ({ i, at: rnd() })).sort((a, b) => a.at - b.at);
    const seq = round ? keys.map((x) => x.i) : order;
    const got: (Placed | undefined)[] = asks.map(() => undefined);
    const fits = (i: number, c: Placed) => got.every((g, j) => j === i || !g || !clashes(g, c));
    const choose = (i: number) => (got[i] = all[i].find((c) => fits(i, c)));
    seq.forEach(choose);
    // a note without a place takes one from a note that has another
    for (const i of seq)
      if (!got[i])
        for (const c of all[i]) {
          const out = got.flatMap((g, j) => (g && clashes(g, c) ? [j] : []));
          if (out.length !== 1) continue;
          const old = got[out[0]];
          got[i] = c;
          if (choose(out[0])) break;
          got[out[0]] = old;
          got[i] = undefined;
        }
    seq.forEach((i) => got[i] && choose(i));
    const cost = got.reduce((n, g) => n + (g?.cost ?? MISS), 0);
    if (cost < bestCost - 1e-9) [best, bestCost] = [got, cost];
  }
  asks.forEach((a, i) => {
    const n = best[i];
    if (!n) return;
    a.lines.forEach((l, k) => r.text(layer, n.box[0], n.end[1] - NOTE / 2 - k * PITCH, NOTE, l, { style: "HC-TITLE" }));
    if (Math.hypot(n.end[0] - n.bend[0], n.end[1] - n.bend[1]) > 0.01) r.line(layer, ...n.end, ...n.bend);
    r.line(layer, ...n.bend, ...n.tip);
    const L = Math.hypot(n.bend[0] - n.tip[0], n.bend[1] - n.tip[1]);
    const [ux, uy] = [(n.bend[0] - n.tip[0]) / L, (n.bend[1] - n.tip[1]) / L];
    r.solid(layer, [
      n.tip,
      [n.tip[0] + 0.125 * ux - 0.022 * uy, n.tip[1] + 0.125 * uy + 0.022 * ux],
      [n.tip[0] + 0.125 * ux + 0.022 * uy, n.tip[1] + 0.125 * uy - 0.022 * ux],
    ]);
  });
  return asks.filter((_, i) => !best[i]);
}
