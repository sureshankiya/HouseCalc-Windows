/**
 * Plan underlay: an architect's plan (PDF, DXF or picture) under a level of the 3D model, to trace over by hand.
 * Nothing is read from it into the model. Its lines are only there to snap to: the center of a wall drawn as two
 * faces, line ends and crossings.
 *
 * Sheet units: PDF points, pixels or DXF units, u to the right and v up from the lower left corner.
 */

import type { Project } from "@/engine/project/schema";
import type { P2, Snap } from "./modelEdit";

export type Underlay = NonNullable<Project["underlays"]>[number];

/** four numbers for each line: u1, v1, u2, v2 */
export type Lines = number[];
export interface SheetText {
  at: P2;
  /** height and direction (unit vector), sheet units */
  h: number;
  dir: P2;
  /** of the text width, and of its height from the base line, to the left and below the point */
  back: number;
  down: number;
  rows: string[];
}
export interface Drawing {
  w: number;
  h: number;
  /** ft per sheet unit, where the file says so */
  ft?: number;
  lines: Lines;
  /** drawn, but not snapped to: arcs and circles as chords */
  curves: Lines;
  texts: SheetText[];
}

const IN = 1 / 12;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------- placing

const turn = (deg: number): P2 => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
/** the plan point of a point of the sheet, ft */
export const toPlan = (u: Underlay, [a, b]: P2): P2 => {
  const [c, s] = turn(u.rot);
  return [u.x + u.scale * (a * c - b * s), u.y + u.scale * (a * s + b * c)];
};
export const toSheet = (u: Underlay, [x, y]: P2): P2 => {
  const [c, s] = turn(u.rot);
  const [dx, dy] = [(x - u.x) / u.scale, (y - u.y) / u.scale];
  return [dx * c + dy * s, dy * c - dx * s];
};

export const movedSheet = (u: Underlay, from: P2, to: P2): Underlay => ({
  ...u,
  x: r3(u.x + to[0] - from[0]),
  y: r3(u.y + to[1] - from[1]),
});
/** the plan points a and b are `ft` apart; a stays where it is */
export function scaledSheet(u: Underlay, a: P2, b: P2, ft: number): Underlay {
  const d = dist(a, b);
  if (!(d > 1e-6) || !(ft > 0)) throw new Error("Pick two different points, a known distance over 0 apart");
  const k = ft / d;
  return { ...u, scale: u.scale * k, x: a[0] + (u.x - a[0]) * k, y: a[1] + (u.y - a[1]) * k };
}
/** turned, or given another scale, about the center of the sheet */
export function aboutCenter(u: Underlay, { w, h }: Pick<Drawing, "w" | "h">, patch: { rot?: number; scale?: number }) {
  const c = toPlan(u, [w / 2, h / 2]);
  const next = { ...u, ...patch };
  return movedSheet(next, toPlan(next, [w / 2, h / 2]), c);
}

/** drawing scales of a PDF: inches on paper for a foot */
export const SCALES: [string, number][] = [
  ['1/16" = 1\'-0"', 1 / 16],
  ['3/32" = 1\'-0"', 3 / 32],
  ['1/8" = 1\'-0"', 1 / 8],
  ['3/16" = 1\'-0"', 3 / 16],
  ['1/4" = 1\'-0"', 1 / 4],
  ['3/8" = 1\'-0"', 3 / 8],
  ['1/2" = 1\'-0"', 1 / 2],
  ["1\" = 10'", 1 / 10],
  ["1\" = 20'", 1 / 20],
];
/** ft per PDF point */
export const pdfScale = (inches: number) => 1 / (72 * inches);

// ---------------------------------------------------------------- snapping

/**
 * The point of the plan that is meant near q: where the centers of two walls meet, the end or the center of a
 * wall drawn as two faces 3 to 14 in. apart, else the nearest line end or crossing. points: only the last.
 */
export function sheetSnap(u: Underlay, lines: Lines, q: P2, tol: number, points = false): Snap | undefined {
  const [a, b] = toSheet(u, q);
  const [MIN, MAX] = [(3 * IN) / u.scale, (14 * IN) / u.scale];
  const t = tol / u.scale;
  const reach = Math.max(t, MAX);
  interface Near {
    d: number;
    /** direction, and the offset of the line from q along its normal */
    c: number;
    s: number;
    off: number;
    len: number;
    ends: [P2, P2];
  }
  const near: Near[] = [];
  for (let i = 0; i < lines.length; i += 4) {
    const [x1, y1, x2, y2] = [lines[i] - a, lines[i + 1] - b, lines[i + 2] - a, lines[i + 3] - b];
    if ((x1 > reach && x2 > reach) || (x1 < -reach && x2 < -reach)) continue;
    if ((y1 > reach && y2 > reach) || (y1 < -reach && y2 < -reach)) continue;
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 1e-9) continue;
    const [c, s] = [(x2 - x1) / len, (y2 - y1) / len];
    const along = Math.min(len, Math.max(0, -(x1 * c + y1 * s)));
    const d = Math.hypot(x1 + along * c, y1 + along * s);
    if (d > reach) continue;
    // one sign for each direction, so that parallel lines have offsets to the same side
    const flip = c < -1e-6 || (Math.abs(c) <= 1e-6 && s < 0) ? -1 : 1;
    const ends: [P2, P2] = [
      [x1, y1],
      [x2, y2],
    ];
    near.push({ d, c: c * flip, s: s * flip, off: (y1 * c - x1 * s) * flip, len, ends });
  }
  near.sort((m, n) => m.d - n.d);
  near.length = Math.min(near.length, 80);
  const found = (at: P2, kind: Snap["kind"]): Snap => {
    const p = toPlan(u, [at[0] + a, at[1] + b]);
    return { at: [r3(p[0]), r3(p[1])], kind };
  };
  const nearest = (pts: P2[]) =>
    pts.filter((p) => Math.hypot(...p) <= t).sort((m, n) => Math.hypot(...m) - Math.hypot(...n))[0];
  /** where two lines, given by direction and offset, meet */
  const meet = (m: Pick<Near, "c" | "s" | "off">, n: Pick<Near, "c" | "s" | "off">): P2[] => {
    const det = m.c * n.s - m.s * n.c;
    // point p with p · (−s, c) = off for both
    return Math.abs(det) < 0.25 ? [] : [[(m.off * n.c - n.off * m.c) / det, (m.off * n.s - n.off * m.s) / det]];
  };

  if (!points) {
    // centers of the walls near by: pairs of parallel faces at least a foot long
    const faces = near.filter((n) => n.len * u.scale >= 1);
    const centers = faces
      .flatMap((m, i) =>
        faces.slice(i + 1).flatMap((n) => {
          const gap = Math.abs(m.off - n.off);
          return Math.abs(m.c * n.s - m.s * n.c) < 0.02 && gap >= MIN && gap <= MAX
            ? [{ c: m.c, s: m.s, off: (m.off + n.off) / 2 }]
            : [];
        }),
      )
      .filter((x) => Math.abs(x.off) <= t)
      .sort((m, n) => Math.abs(m.off) - Math.abs(n.off));
    const wall = centers[0];
    const corner = wall && nearest(centers.slice(1).flatMap((n) => meet(wall, n)));
    if (corner) return found(corner, "wall corner");
    if (wall) {
      // a cap or a jamb closes the wall: the middle of a short line across it
      const across = near.filter((n) => n.len >= MIN && n.len <= MAX && Math.abs(n.c * wall.c + n.s * wall.s) < 0.1);
      const end = nearest(across.map(({ ends: [p, r] }) => [(p[0] + r[0]) / 2, (p[1] + r[1]) / 2]));
      if (end) return found(end, "wall end");
      return found([-wall.s * wall.off, wall.c * wall.off], "wall center");
    }
  }
  const crossings = near
    .slice(0, 24)
    .flatMap((m, i, all) =>
      all
        .slice(i + 1)
        .flatMap((n) =>
          meet(m, n).filter((p) =>
            [m, n].every(({ ends: [e0, e1], len }) => dist(p, e0) + dist(p, e1) - len < 1e-3 * reach),
          ),
        ),
    );
  const point = nearest([...near.flatMap((n) => n.ends), ...crossings]);
  return point && found(point, "plan point");
}

// ---------------------------------------------------------------- PDF

type Mat = [number, number, number, number, number, number];
/** first n, then m */
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const at = (m: Mat, x: number, y: number): P2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** operands of each path step of pdf.js (move, line, curve, quadratic, close) */
const STEP = [2, 2, 6, 4, 0];

/**
 * The straight lines a PDF page draws, for snapping, from the pdf.js operator list. view: the page's transform
 * at scale 1 (y down from the top). Lines under 3 points (text drawn as strokes, hatch) and lines outside the
 * clipping rectangle are left out.
 */
export function pdfLines(
  list: { fnArray: number[]; argsArray: unknown[] },
  OPS: Record<string, number>,
  view: number[],
  height: number,
): Lines {
  const out: Lines = [];
  type Box = [number, number, number, number];
  let m = view as Mat;
  let clip: Box = [-Infinity, -Infinity, Infinity, Infinity];
  let clipNext = false;
  const stack: [Mat, Box][] = [];
  const boxOf = (b: ArrayLike<number>): Box => {
    const pts = [at(m, b[0], b[1]), at(m, b[2], b[1]), at(m, b[0], b[3]), at(m, b[2], b[3])];
    const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const cut = (b: Box) => {
    clip = [Math.max(clip[0], b[0]), Math.max(clip[1], b[1]), Math.min(clip[2], b[2]), Math.min(clip[3], b[3])];
  };
  const add = (p: P2, q: P2) => {
    if (dist(p, q) < 3) return;
    if (Math.max(p[0], q[0]) < clip[0] || Math.min(p[0], q[0]) > clip[2]) return;
    if (Math.max(p[1], q[1]) < clip[1] || Math.min(p[1], q[1]) > clip[3]) return;
    out.push(p[0], height - p[1], q[0], height - q[1]);
  };
  list.fnArray.forEach((fn, i) => {
    const args = list.argsArray[i] as unknown[];
    if (fn === OPS.save) stack.push([m, clip]);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) [m, clip] = stack.pop() ?? [m, clip];
    else if (fn === OPS.transform) m = mul(m, args as unknown as Mat);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([m, clip]);
      if (args?.[0]) m = mul(m, args[0] as Mat);
      if (args?.[1]) cut(boxOf(args[1] as number[]));
    } else if (fn === OPS.clip || fn === OPS.eoClip) clipNext = true;
    else if (fn === OPS.constructPath) {
      const [op, [path], minMax] = args as [number, [ArrayLike<number> | undefined], ArrayLike<number> | undefined];
      if (op !== OPS.endPath && path?.length) {
        let start: P2 = [0, 0];
        let p: P2 = [0, 0];
        for (let k = 0; k < path.length;) {
          const step = path[k++];
          const n = STEP[step];
          if (n === undefined) break;
          const q = n ? at(m, path[k + n - 2], path[k + n - 1]) : start;
          if (step === 1 || step === 4) add(p, q);
          if (step === 0) start = q;
          p = q;
          k += n;
        }
        if (op === OPS.closeStroke) add(p, start);
      }
      if (clipNext && minMax) cut(boxOf(minMax));
      clipNext = false;
    }
  });
  return out;
}

// ---------------------------------------------------------------- DXF

/** ft per unit of $INSUNITS: inches, feet, mm, cm, m */
const UNITS: Record<string, number> = { "1": IN, "2": 1, "4": 1 / 304.8, "5": 1 / 30.48, "6": 1 / 0.3048 };

interface Entity {
  type: string;
  g: [number, string][];
  /** vertices of an old-style polyline, attributes of an insert */
  sub: Entity[];
}
const val = (e: Entity, code: number) => e.g.find((x) => x[0] === code)?.[1];
const num = (e: Entity, code: number, none = 0) => {
  const v = Number(val(e, code) ?? none);
  return Number.isFinite(v) ? v : none;
};
const pt = (e: Entity, code: number): P2 => [num(e, code), num(e, code + 10)];
/** every point of a repeated group, with the bulge that follows it */
function points(e: Entity, code: number): { p: P2; bulge: number }[] {
  const out: { p: P2; bulge: number }[] = [];
  for (const [c, v] of e.g) {
    if (c === code) out.push({ p: [Number(v), 0], bulge: 0 });
    else if (c === code + 10 && out.length) out[out.length - 1].p[1] = Number(v);
    else if (c === 42 && out.length) out[out.length - 1].bulge = Number(v);
  }
  return out;
}

/** MTEXT without its formatting codes, a string for each row */
const plain = (s: string) =>
  s
    .replace(/\\P/g, "\n")
    .replace(/\\[ACFHQTWacfhqtwp][^;]*;/g, "")
    .replace(/\\S([^;]*);/g, (_, t: string) => t.replace(/[\^#]/g, "/"))
    .replace(/\\[LlOoKk~]/g, " ")
    .replace(/(^|[^\\])[{}]/g, "$1")
    .replace(/\\([\\{}])/g, "$1")
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[cC]/g, "⌀")
    .replace(/%%[uUoO]/g, "")
    .split("\n");

/**
 * The lines, arcs and text in the model space of an ASCII DXF, blocks and dimensions included.
 * shortcut: hatches, pictures and proxy (AEC) objects are not drawn, upgrade when a plan needs them
 */
export function readDxf(text: string): Drawing {
  if (text.startsWith("AutoCAD Binary DXF")) throw new Error("this is a binary DXF: save it as ASCII DXF, or as PDF");
  const raw = text.split(/\r\n|\r|\n/);
  if (!/^\s*(0|999)\s*$/.test(raw[0])) throw new Error("this is not a DXF file");
  let units = "";
  const hidden = new Set<string>();
  const blocks = new Map<string, { base: P2; list: Entity[] }>();
  const model: Entity[] = [];
  let section = "";
  let block: { base: P2; list: Entity[] } | undefined;
  let e: Entity = { type: "", g: [], sub: [] };
  let holder: Entity | undefined;
  const close = () => {
    const { type } = e;
    if (type === "SECTION") section = val(e, 2) ?? "";
    else if (section === "TABLES" && type === "LAYER") {
      if (num(e, 62, 7) < 0 || num(e, 70) & 1) hidden.add(val(e, 2) ?? "");
    } else if (type === "BLOCK") {
      block = { base: pt(e, 10), list: [] };
      blocks.set((val(e, 2) ?? "").toUpperCase(), block);
    } else if (type === "ENDBLK") block = undefined;
    else if (type === "SEQEND") holder = undefined;
    else if (type === "VERTEX" || type === "ATTRIB") holder?.sub.push(e);
    else if (section === "ENTITIES" || (section === "BLOCKS" && block)) {
      if (section === "ENTITIES" && num(e, 67) === 1) return;
      (section === "ENTITIES" ? model : block!.list).push(e);
      holder = type === "POLYLINE" || type === "INSERT" ? e : undefined;
    }
  };
  let header = "";
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const code = Number(raw[i]);
    const v = code === 1 || code === 3 ? raw[i + 1] : raw[i + 1].trim();
    if (code === 0) {
      close();
      e = { type: v, g: [], sub: [] };
      header = "";
    } else {
      e.g.push([code, v]);
      if (code === 9) header = v;
      else if (header === "$INSUNITS" && code === 70) units = v;
    }
  }
  close();

  const lines: Lines = [];
  const curves: Lines = [];
  const texts: SheetText[] = [];
  const line = (to: Lines, p: P2, q: P2) => to.push(...p, ...q);
  /** an arc about c from angle a0 through da, as chords of at most 10° */
  const arc = (m: Mat, c: P2, r: number, a0: number, da: number) => {
    const n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 18)));
    const p = (i: number) => at(m, c[0] + r * Math.cos(a0 + (da * i) / n), c[1] + r * Math.sin(a0 + (da * i) / n));
    for (let i = 0; i < n; i++) line(curves, p(i), p(i + 1));
  };
  const poly = (m: Mat, v: { p: P2; bulge: number }[], closed: boolean) => {
    for (let i = 0; i < v.length - (closed ? 0 : 1); i++) {
      const [{ p, bulge }, { p: q }] = [v[i], v[(i + 1) % v.length]];
      if (Math.abs(bulge) < 1e-9) line(lines, at(m, ...p), at(m, ...q));
      else {
        // the bulge is the tangent of a quarter of the angle; the center is left of the chord
        const da = 4 * Math.atan(bulge);
        const k = (1 - bulge * bulge) / (4 * bulge);
        const c: P2 = [(p[0] + q[0]) / 2 - k * (q[1] - p[1]), (p[1] + q[1]) / 2 + k * (q[0] - p[0])];
        arc(m, c, dist(c, p), Math.atan2(p[1] - c[1], p[0] - c[0]), da);
      }
    }
  };
  const write = (m: Mat, p: P2, h: number, dir: P2, back: number, down: number, rows: string[]) => {
    const [o, x] = [at(m, ...p), at(m, p[0] + dir[0], p[1] + dir[1])];
    const k = dist(o, x);
    if (!(h * k > 0) || !rows.some((r) => r.trim())) return;
    texts.push({ at: o, h: h * k, dir: [(x[0] - o[0]) / k, (x[1] - o[1]) / k], back, down, rows });
  };
  const draw = (list: Entity[], m0: Mat, depth: number) => {
    for (const x of list) {
      if (hidden.has(val(x, 8) ?? "") || lines.length > 8e6) continue;
      const { type } = x;
      // drawn from below: mirrored in its own coordinates
      const flip = num(x, 230, 1) < 0 && !["LINE", "MTEXT", "ELLIPSE", "SPLINE"].includes(type);
      const m = flip ? mul(m0, [-1, 0, 0, 1, 0, 0]) : m0;
      if (type === "LINE") line(lines, at(m, ...pt(x, 10)), at(m, ...pt(x, 11)));
      else if (type === "LWPOLYLINE") poly(m, points(x, 10), !!(num(x, 70) & 1));
      else if (type === "POLYLINE") {
        if (num(x, 70) & 80) continue; // meshes
        poly(
          m,
          x.sub.filter((v) => !(num(v, 70) & 16)).map((v) => ({ p: pt(v, 10), bulge: num(v, 42) })),
          !!(num(x, 70) & 1),
        );
      } else if (type === "LEADER") poly(m, points({ ...x, g: x.g.filter(([c]) => c !== 42) }, 10), false);
      else if (type === "SPLINE") {
        const v = points(x, 11).length > 1 ? points(x, 11) : points(x, 10);
        for (let i = 1; i < v.length; i++) line(curves, at(m, ...v[i - 1].p), at(m, ...v[i].p));
      } else if (type === "SOLID" || type === "TRACE")
        poly(
          m,
          [10, 11, 13, 12].map((c) => ({ p: pt(x, c), bulge: 0 })),
          true,
        );
      else if (type === "CIRCLE") arc(m, pt(x, 10), num(x, 40), 0, 2 * Math.PI);
      else if (type === "ARC") {
        const [a, b] = [num(x, 50), num(x, 51)].map((v) => (v * Math.PI) / 180);
        arc(m, pt(x, 10), num(x, 40), a, (((b - a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI);
      } else if (type === "ELLIPSE") {
        const [c, [mx, my], k] = [pt(x, 10), pt(x, 11), num(x, 40, 1)];
        const [a, b] = [num(x, 41), num(x, 42, 2 * Math.PI)];
        arc(mul(m, [mx, my, -my * k, mx * k, ...c]), [0, 0], 1, a, b > a ? b - a : b - a + 2 * Math.PI);
      } else if (type === "TEXT") textOf(x, m);
      else if (type === "MTEXT") {
        const d = val(x, 11) !== undefined ? pt(x, 11) : turn(num(x, 50));
        const L = Math.hypot(...d) || 1;
        const n = num(x, 71, 1) - 1;
        const all = x.g.filter(([c]) => c === 3 || c === 1).map((y) => y[1]);
        write(
          m,
          pt(x, 10),
          num(x, 40),
          [d[0] / L, d[1] / L],
          (n % 3) / 2,
          1 - Math.floor(n / 3) / 2,
          plain(all.join("")),
        );
      } else if ((type === "INSERT" || type === "DIMENSION") && depth < 12) {
        const b = blocks.get((val(x, 2) ?? "").toUpperCase());
        for (const s of x.sub) if (!(num(s, 70) & 1)) textOf(s, m0);
        if (!b) continue;
        if (type === "DIMENSION") {
          draw(b.list, m0, depth + 1);
          continue;
        }
        const [p, [c, s]] = [pt(x, 10), turn(num(x, 50))];
        const [sx, sy] = [num(x, 41, 1) || 1, num(x, 42, 1) || 1];
        const [cols, rows] = [num(x, 70, 1) || 1, num(x, 71, 1) || 1].map((v) => Math.min(v, 200));
        for (let i = 0; i < cols; i++)
          for (let j = 0; j < rows; j++) {
            const [ox, oy] = [i * num(x, 44), j * num(x, 45)];
            const place: Mat = [c * sx, s * sx, -s * sy, c * sy, p[0] + c * ox - s * oy, p[1] + s * ox + c * oy];
            draw(b.list, mul(m, mul(place, [1, 0, 0, 1, -b.base[0], -b.base[1]])), depth + 1);
          }
      }
    }
  };
  const textOf = (x: Entity, m: Mat) => {
    const [across, up] = [num(x, 72), num(x, 73)];
    // aligned other than left on the base line: from the second point (aligned and fit text from the first)
    const second = (across || up) && across !== 3 && across !== 5;
    const back = across === 1 || across === 4 ? 0.5 : across === 2 ? 1 : 0;
    const down = across === 4 || up === 2 ? 0.5 : up === 3 ? 1 : 0;
    write(m, pt(x, second ? 11 : 10), num(x, 40), turn(num(x, 50)), back, down, plain(val(x, 1) ?? "").slice(0, 1));
  };
  draw(model, [1, 0, 0, 1, 0, 0], 0);

  // the extents of the drawing, without the odd object far away from it: over 5 times the size of the rest
  const all = lines.concat(curves);
  if (!all.length) throw new Error("no lines in the model space of this DXF: save the plan itself, not only a layout");
  const [xs, ys] = [0, 1].map((c) => Float64Array.from(all.filter((_, i) => i % 2 === c)).sort());
  const core = [xs, ys].map((v) => {
    const odd = Math.min(Math.max(4, Math.floor(v.length * 0.01)), Math.floor((v.length - 1) / 4));
    return [v[odd], v[v.length - 1 - odd]];
  });
  const pad = 5 * Math.max(...core.map(([lo, hi]) => hi - lo));
  const [[x0, x1], [y0, y1]] = [xs, ys].map((v, i) => {
    const kept = v.filter((n) => n >= core[i][0] - pad && n <= core[i][1] + pad);
    return [kept[0], kept[kept.length - 1]];
  });
  const inside = (x: number, y: number) => x >= x0 - 1e-6 && x <= x1 + 1e-6 && y >= y0 - 1e-6 && y <= y1 + 1e-6;
  const shift = (v: Lines): Lines => {
    const out: Lines = [];
    for (let i = 0; i < v.length; i += 4)
      if (inside(v[i], v[i + 1]) || inside(v[i + 2], v[i + 3]))
        out.push(v[i] - x0, v[i + 1] - y0, v[i + 2] - x0, v[i + 3] - y0);
    return out;
  };
  return {
    w: x1 - x0,
    h: y1 - y0,
    ft: UNITS[units],
    lines: shift(lines),
    curves: shift(curves),
    texts: texts.filter((s) => inside(...s.at)).map((s) => ({ ...s, at: [s.at[0] - x0, s.at[1] - y0] as P2 })),
  };
}
