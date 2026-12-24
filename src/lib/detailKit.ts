/** What the details are drawn with, full size in inches: lines, wood and concrete in section, bolts, walls, notes. */
import { fmt, fmtFtIn, fmtInFraction } from "@/engine/core/fmt";
import { nailDef } from "@/engine/design/dowel";
import type { PlyConnectionInput } from "@/engine/design/plies";
import type { AnyResult } from "@/engine/project";
import { lettered } from "./penTools";

export type Pt = [number, number];
export type Prim =
  | { t: "line"; a: Pt; b: Pt; hidden?: boolean }
  | { t: "rect"; x: number; y: number; w: number; h: number }
  /** wood member in section (rectangle with a cross) */
  | { t: "wood"; x: number; y: number; w: number; h: number }
  /** concrete (outline with stipple) */
  | { t: "conc"; x: number; y: number; w: number; h: number }
  /** finish grade with earth hatch below */
  | { t: "earth"; x1: number; x2: number; y: number }
  | { t: "circle"; c: Pt; r: number }
  | { t: "dim"; a: Pt; b: Pt; off: number; text: string };

export interface Detail {
  title: string;
  marks: string[];
  prims: Prim[];
  /** callouts with a leader to the point they describe */
  notes: Array<{ text: string; at: Pt }>;
  /** "*" footnotes under the drawing */
  foot?: string[];
  /**
   * one of the engineer's library details (detailTemplates.json) drawn as issued, N.T.S.; each
   * pair is [pattern matching a note's text, or "#n" for the template's n-th note, replacement
   * from the calculations ("" removes the note)]
   */
  tpl?: { id: string; text: Array<[string, string]> };
  /** sheet the detail belongs on */
  cat?: DetailCat;
  /** typical detail drawn from one of several members of different size: not to scale */
  nts?: boolean;
}

/** detail sheets in the engineer's order and wording (portfolio sets: S-7 TYP. FTG. CONNECTION DETAILS …) */
export const DETAIL_SHEETS = {
  foundation: "TYP. FTG. CONNECTION DETAILS",
  lateral: "TYP. SHEAR WALL & HOLDOWN DETAILS",
  wall: "TYPICAL WALL FRAMING DETAILS",
  floor: "FLOOR FRAMING TYP. DETAILS",
  roof: "ROOF FRAMING TYP. DETAILS",
  concrete: "REINFORCED CONCRETE DETAILS",
  steel: "STEEL CONNECTION DETAILS",
} as const;
export type DetailCat = keyof typeof DETAIL_SHEETS;

export const inch = (v: number) => `${fmtInFraction(v)}"`;
/** as lettered on a sheet: capitals, 15/32", 9'-0 3/4" */
export const up = (s: string) =>
  lettered(
    s
      .replace(/(\d+(?:\.\d+)?) ft\b\.?/g, (_, n) => fmtFtIn(Number(n)))
      // a decimal inch size that is a whole number of sixteenths
      .replace(/\b(\d+\.\d+)(?= ?(?:in\b|"|″))/g, (t) =>
        Number.isInteger(Number(t) * 16) ? fmtInFraction(Number(t)) : t,
      ),
  )
    .toUpperCase()
    .replace(/×/g, "X")
    .replace(/ IN²/g, " SQ IN")
    .replace(/(?<!#\d*)(\d) IN\.?(?=[\s,;)]|$)/g, '$1"')
    .replace(/([A-Z])_([A-Z])/g, "$1$2")
    .replace(/(\d)\.0+:12/g, "$1:12")
    // feet and inches as dimensioned on the drawings: 1'-11 3/4", 9'-0 3/4"
    .replace(/(\d)'-(\d+)-(\d+\/\d+")/g, "$1'-$2 $3")
    .replace(/(\d)'-(\d+\/\d+")/g, "$1'-0 $2");
/** dressed size of a nominal sawn size "2x10" → [1.5, 9.25] */
export function dressed(size: string): [number, number] {
  const m = /(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/i.exec(size);
  if (!m) return [3.5, 11.25];
  const n = [Number(m[1]), Number(m[2])];
  const timber = n[0] >= 5 && n[1] >= 5;
  const d = (x: number) => (x <= 1 ? 0.75 : timber || x < 7 ? x - 0.5 : x - 0.75);
  return [d(n[0]), d(n[1])];
}

export class Draw {
  prims: Prim[] = [];
  notes: Detail["notes"] = [];
  foot: string[] = [];
  line(a: Pt, b: Pt, hidden = false) {
    this.prims.push({ t: "line", a, b, hidden });
  }
  rect(x: number, y: number, w: number, h: number) {
    this.prims.push({ t: "rect", x, y, w, h });
  }
  wood(x: number, y: number, w: number, h: number) {
    this.prims.push({ t: "wood", x, y, w, h });
  }
  conc(x: number, y: number, w: number, h: number) {
    this.prims.push({ t: "conc", x, y, w, h });
  }
  earth(x1: number, x2: number, y = 0) {
    if (x2 > x1) this.prims.push({ t: "earth", x1, x2, y });
  }
  circle(c: Pt, r: number) {
    this.prims.push({ t: "circle", c, r });
  }
  dim(a: Pt, b: Pt, off: number, text: string) {
    this.prims.push({ t: "dim", a, b, off, text: up(text) });
  }
  note(text: string, at: Pt) {
    this.notes.push({ text: up(text), at });
  }
  /** vertical anchor bolt / rod from y1 down to y2 with a hook or head at the bottom */
  anchor(x: number, y1: number, y2: number, d: number, end: "hook" | "head" | "none" = "head") {
    this.line([x - d / 2, y1], [x - d / 2, y2]);
    this.line([x + d / 2, y1], [x + d / 2, y2]);
    if (end === "hook") this.line([x - d / 2, y2], [x + 3, y2]);
    if (end === "head") this.rect(x - d, y2 - d / 2, 2 * d, d / 2);
  }
  /** stud wall in elevation between y1 and y2 (studs as vertical lines) */
  studs(x1: number, x2: number, y1: number, y2: number, s: number, b = 1.5) {
    for (let x = x1; x <= x2 - b + 1e-6; x += s) this.rect(x, y1, b, y2 - y1);
  }
  footnote(text: string) {
    this.foot.push(up(text));
  }
  done(title: string, mark: string): Detail {
    return { title: up(title), marks: [mark], prims: this.prims, notes: this.notes, foot: this.foot };
  }
}

export const plyText = (c: PlyConnectionInput) =>
  c.fastener === "nail"
    ? `${c.rows} rows ${nailDef(c.nail ?? "16d-common").label} @ ${fmt(c.spacing, 0)}" o.c., staggered`
    : `${c.rows} rows ${inch(c.boltDia ?? 0.5)} dia. through-bolts w/ washers @ ${fmt(c.spacing, 0)}" o.c., staggered`;

export type R<K extends AnyResult["kind"]> = Extract<AnyResult, { kind: K }>;

/** zig-zag break line from a to b (member cut by the detail boundary) */
export function brk(D: Draw, a: Pt, b: Pt) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u: Pt = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const n: Pt = [-u[1], u[0]];
  const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const z = Math.min(1.2, L / 5);
  const p = (s: number, o: number): Pt => [m[0] + u[0] * s + n[0] * o, m[1] + u[1] * s + n[1] * o];
  D.line(a, p(-z, 0));
  D.line(p(-z, 0), p(-z / 3, 1.4 * z));
  D.line(p(-z / 3, 1.4 * z), p(z / 3, -1.4 * z));
  D.line(p(z / 3, -1.4 * z), p(z, 0));
  D.line(p(z, 0), b);
}

/** rectangle whose listed sides are cut (break lines) */
export function cut(D: Draw, x: number, y: number, w: number, h: number, sides: string) {
  const c = {
    b: [
      [x, y],
      [x + w, y],
    ],
    r: [
      [x + w, y],
      [x + w, y + h],
    ],
    t: [
      [x + w, y + h],
      [x, y + h],
    ],
    l: [
      [x, y + h],
      [x, y],
    ],
  } as Record<string, [Pt, Pt]>;
  for (const k of ["b", "r", "t", "l"])
    (sides.includes(k) ? brk : (d: Draw, a: Pt, b: Pt) => d.line(a, b))(D, c[k][0], c[k][1]);
}

/** stud wall in section under y = top: plates (wood X), stud face, sheathing outside (x side), gypsum inside */
export function wallBelow(
  D: Draw,
  x: number,
  top: number,
  d: number,
  o: { plates?: number; h?: number; sheath?: boolean; gyp?: boolean } = {},
) {
  const n = o.plates ?? 2;
  const h = o.h ?? 30;
  for (let i = 0; i < n; i++) D.wood(x, top - 1.5 * (i + 1), d, 1.5);
  const y0 = top - 1.5 * n - h;
  cut(D, x, y0, d, h, "b");
  if (o.sheath ?? true) cut(D, x - 0.5, y0, 0.5, h + 1.5 * n, "b");
  if (o.gyp ?? true) cut(D, x + d, y0, 0.5, h, "b");
  return y0;
}

/** stud wall in section over y = base: sole plate(s), stud, sheathing, gypsum */
export function wallAbove(
  D: Draw,
  x: number,
  base: number,
  d: number,
  o: { plates?: number; h?: number; sheath?: boolean; gyp?: boolean } = {},
) {
  const n = o.plates ?? 1;
  const h = o.h ?? 24;
  for (let i = 0; i < n; i++) D.wood(x, base + 1.5 * i, d, 1.5);
  cut(D, x, base + 1.5 * n, d, h, "t");
  if (o.sheath ?? true) cut(D, x - 0.5, base, 0.5, h + 1.5 * n, "t");
  if (o.gyp ?? true) cut(D, x + d, base + 1.5 * n, 0.5, h, "t");
}

/** sheathing / subfloor strip on top of y from x1 to x2 with nails at spacing */
export function deck(D: Draw, x1: number, x2: number, y: number, t = 0.75, nailAt?: number[]) {
  cut(D, x1, y, x2 - x1, t, "r");
  for (const x of nailAt ?? []) nail(D, [x, y + t + 0.3], [x, y - 1.6]);
}

/** joist hanger outline around the end of a member of depth h bearing at x (facing +x) */
export function hangerShape(D: Draw, x: number, y: number, h: number) {
  D.line([x, y - 0.3], [x + 2.5, y - 0.3]);
  D.line([x + 2.5, y - 0.3], [x + 2.5, y + h * 0.8]);
  D.line([x, y + h * 0.85], [x, y - 0.3]);
  for (let k = 1; k < 4; k++) D.circle([x + 1.6, y + (k * h * 0.75) / 4], 0.2);
}

/** bolt seen from the side: shank, washer and nut each end */
export function boltSide(D: Draw, x1: number, x2: number, y: number, d: number) {
  D.line([x1, y - d / 2], [x2, y - d / 2]);
  D.line([x1, y + d / 2], [x2, y + d / 2]);
  for (const x of [x1, x2]) D.rect(x - (x === x1 ? 0.6 : 0), y - 1.2 * d, 0.6, 2.4 * d);
}

/** nail seen from the side: shank a → b, head at a */
export function nail(D: Draw, a: Pt, b: Pt) {
  D.line(a, b);
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const n: Pt = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
  D.line([a[0] - n[0] * 0.3, a[1] - n[1] * 0.3], [a[0] + n[0] * 0.3, a[1] + n[1] * 0.3]);
}

/** wood screw seen from the side: shank a → b with thread ticks, head at a */
export function screw(D: Draw, a: Pt, b: Pt) {
  nail(D, a, b);
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u: Pt = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const n: Pt = [-u[1], u[0]];
  for (let s = L * 0.35; s < L - 0.2; s += 0.35) {
    const p: Pt = [a[0] + u[0] * s, a[1] + u[1] * s];
    D.line(
      [p[0] - n[0] * 0.15, p[1] - n[1] * 0.15],
      [p[0] + n[0] * 0.15 + u[0] * 0.15, p[1] + n[1] * 0.15 + u[1] * 0.15],
    );
  }
}

/** bolt seen end-on: washer and hex nut */
export function boltEnd(D: Draw, c: Pt, d: number) {
  D.circle(c, Math.max(0.55, 1.3 * d));
  const r = 0.85 * d;
  const pts: Pt[] = Array.from({ length: 6 }, (_, i) => [
    c[0] + r * Math.cos((i * Math.PI) / 3),
    c[1] + r * Math.sin((i * Math.PI) / 3),
  ]);
  pts.forEach((p, i) => D.line(p, pts[(i + 1) % 6]));
}

/** fastener heads seen end-on (nails / screws in a plate or strap) */
export function heads(D: Draw, pts: Pt[]) {
  for (const p of pts) D.circle(p, 0.22);
}
