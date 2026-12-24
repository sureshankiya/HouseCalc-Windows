/**
 * Building sections drawn from the 3D model, in the engineer's sheet style: what the section line cuts in heavy
 * lines (concrete stippled, lumber crossed), what is seen just behind it in light lines, level elevations and
 * heights on the left, grid bubbles and widths under it, wall and footing tags, framing notes with leaders, roof
 * pitch, slab on grade and finish grade, and the title with the section marker and the scale.
 *
 * Sizes and marks are those of the plans and calculations: all of it is read from the same members.
 */
import type { ProjectDesign } from "@/engine/project";
import type { MemberSpec, Project, SectionLine } from "@/engine/project/schema";
import type { Pen } from "./dxf";
import { up } from "./detailKit";
import { describe, levelName, sizeText, tag, tagSize } from "./framingPlans";
import { AREAS, FLOORS, ROOF, WALLS } from "./kinds";
import { buildModel3D, type Model3D } from "./model3d";
import type { P2 } from "./modelEdit";
import { gradeOf } from "./modelSetup";
import { NOTE, placeNotes, placeTags, Recorder, type NoteAsk, type Rect, type TagAsk } from "./noteLayout";
import { arialWidth, clearMid, earthBand, ftIn, random, stipple, wrap } from "./penTools";
import { areaOf, cutModel, type SectionCut } from "./sectionCut";

/** what one mark shows on the section: its pieces cut and its lines seen, ft */
interface Shown {
  spec: MemberSpec;
  /** the members drawn together under one tag (a footing and the check of it under a shear wall) */
  marks: string[];
  cut: P2[][];
  lines: [P2, P2][];
}
export interface SectionView {
  name: string;
  cut: SectionCut;
  shown: Shown[];
  levels: { name: string; z: number }[];
  grids: { name: string; s: number }[];
  /** finish grade, and where the building meets it on each side, ft */
  grade?: { z: number; left?: number; right?: number };
  slab?: { z: number; t: number; spans: P2[]; text: string };
  /** whether it starts and ends inside the building */
  open: [boolean, boolean];
  failing: string[];
}
export interface SectionSheet {
  key: string;
  kind: "sections";
  title: string;
  views: SectionView[];
  failing: string[];
}

const IN = 1 / 12;
const CONCRETE = new Set(["concrete", "masonry"]);
const PANEL = new Set(["sheathing", "gypsum"]);
const FOOTINGS = new Set<string>(["footing", "holdownFooting", "retainingWall"]);

const range = (v: number[]): P2 => [Math.min(...v), Math.max(...v)];
const boundsOf = (pts: P2[]): Rect => {
  const [s, z] = [range(pts.map((p) => p[0])), range(pts.map((p) => p[1]))];
  return [s[0], z[0], s[1], z[1]];
};
const pointsOf = (s: Shown): P2[] => [...s.cut.flat(), ...s.lines.flat()];

/** where the section line crosses a grid line, ft along it */
function crossing(l: SectionLine, g: { a: P2; b: P2 }): number | undefined {
  const [dx, dy] = [l.x2 - l.x1, l.y2 - l.y1];
  const [ex, ey] = [g.b[0] - g.a[0], g.b[1] - g.a[1]];
  const [L, G] = [Math.hypot(dx, dy), Math.hypot(ex, ey)];
  const d = dx * ey - dy * ex;
  if (Math.abs(d) < 0.2 * L * G) return undefined;
  const s = ((g.a[0] - l.x1) * ey - (g.a[1] - l.y1) * ex) / d;
  const t = ((g.a[0] - l.x1) * dy - (g.a[1] - l.y1) * dx) / d;
  // a grid line drawn short still sets out what stands beyond its end
  return s < 0 || s > 1 || t * G < -5 || t * G > G + 5 ? undefined : s * L;
}

function viewOf(p: Project, model: Model3D, line: SectionLine, fails: (id: string) => boolean): SectionView {
  const cut = cutModel(model, line);
  const specs = new Map(p.members.map((m) => [m.id, m]));
  const shown = new Map<string, Shown>();
  const failing = new Set<string>();
  const show = (id: string, mat: string): Shown | undefined => {
    const spec = specs.get(id);
    if (!spec) return undefined;
    if (fails(id)) failing.add(spec.mark);
    // the sheathing of a floor or roof is not where its framing is pointed at
    if (mat === "rebar" || (mat === "gypsum" && WALLS.has(spec.kind)) || (PANEL.has(mat) && AREAS.has(spec.kind)))
      return undefined;
    const s = shown.get(id) ?? { spec, marks: [spec.mark], cut: [], lines: [] };
    shown.set(id, s);
    return s;
  };
  for (const c of cut.cuts) show(c.m.id, c.mat)?.cut.push(c.poly);
  for (const c of cut.seen) show(c.m.id, c.mat)?.lines.push([c.a, c.b]);
  // footings drawn in one place are one footing
  const at = new Map<string, Shown>();
  for (const [id, s] of shown) {
    if (!FOOTINGS.has(s.spec.kind) || !s.cut.length) continue;
    const key = boundsOf(s.cut.flat())
      .map((v) => Math.round(v * 20))
      .join();
    const same = at.get(key);
    if (same) {
      same.marks.push(...s.marks);
      shown.delete(id);
    } else at.set(key, s);
  }

  const all = [...shown.values()];
  const pts = all.flatMap(pointsOf);
  const [, zMin, , zMax] = pts.length ? boundsOf(pts) : [0, 0, cut.length, 0];
  const levels: SectionView["levels"] = model.datums
    .filter((d) => all.some((s) => s.spec.levelId === d.id) && d.z > zMin - 0.5 && d.z < zMax + 0.5)
    .map((d) => ({ name: levelName(d.name), z: d.z }));
  const level = (name: string, z: number) => {
    if (Number.isFinite(z) && !levels.some((l) => Math.abs(l.z - z) < 0.3)) levels.push({ name, z });
  };
  for (const s of all)
    if (WALLS.has(s.spec.kind) && s.spec.kind !== "masonryWall") {
      const top = boundsOf(pointsOf(s))[3];
      const own = levels.find((l) => Math.abs(l.z - top) < 0.1);
      if (own && !own.name.includes("PLATE")) own.name = `${own.name}, T.O. PLATE`;
      else level("T.O. PLATE", Math.round(top * 1000) / 1000);
    }
  const concrete = cut.cuts.filter((c) => c.mat === "concrete").map((c) => boundsOf(c.poly));
  const under = cut.seen.filter((c) => c.mat === "concrete").flatMap((c) => [c.a[1], c.b[1]]);
  level("B.O. FOOTING", Math.min(...concrete.map((b) => b[1]), ...under));
  // the top of the roof as drawn: up to its ridge, unless that stands in front of the section
  const tops = [
    ...cut.cuts.map((c) => ({ ...c, z: Math.max(...c.poly.map((q) => q[1])) })),
    ...cut.seen.map((c) => ({ ...c, z: Math.max(c.a[1], c.b[1]) })),
  ].filter((c) => ROOF.has(c.m.kind));
  const deck = tops.filter((c) => c.mat === "sheathing");
  const top = Math.max(...(deck.length ? deck : tops).map((c) => c.z));
  // cut below the ridge or the hip of its roof: the height is that of the section
  const roofs = new Set(tops.map((c) => c.m));
  const ridge = Math.max(...[...roofs].flatMap((m) => m.panels.flatMap((q) => q.pts.map((v) => v[2]))));
  level(`${deck.length ? "T.O. ROOF SHEATHING" : "T.O. ROOF FRAMING"}${ridge > top + 0.3 ? " AT SECTION" : ""}`, top);
  levels.sort((a, b) => a.z - b.z);

  // a section line that ends inside the building
  const [open0, open1] = [0, cut.length].map((s) =>
    cut.cuts.some((c) => c.poly.some((q) => Math.abs(q[0] - s) < 1e-3)),
  );

  // where the building meets the ground
  const floor = model.datums.reduce((lo, d) => Math.min(lo, d.z), Infinity);
  const standing = all.filter((s) => WALLS.has(s.spec.kind) && Math.abs((s.spec.plan?.z ?? 0) - floor) < 0.1);
  const faces = (z: number): P2 | undefined => {
    const on = cut.cuts.map((c) => boundsOf(c.poly)).filter((b) => b[1] < z + 0.05 && b[3] > z - 0.05);
    const pcs = on.length ? on : standing.map((s) => boundsOf(pointsOf(s)));
    return pcs.length ? [Math.min(...pcs.map((b) => b[0])), Math.max(...pcs.map((b) => b[2]))] : undefined;
  };
  const z = line.grade ?? gradeOf(p, floor);
  const ends = z === undefined || !concrete.length ? undefined : faces(z);

  let slab: SectionView["slab"];
  const raised = all.some((s) => FLOORS.has(s.spec.kind) && Math.abs(boundsOf(pointsOf(s))[3] - floor) < 1);
  if (p.slab && !raised && standing.length) {
    const t = p.slab.thickness * IN;
    const w = standing.map((s) => boundsOf(pointsOf(s)));
    let from = open0 ? 0 : Math.min(...w.map((b) => b[0]));
    const to = open1 ? cut.length : Math.max(...w.map((b) => b[2]));
    const spans: P2[] = [];
    for (const b of concrete.filter((q) => q[1] < floor - t / 2 && q[3] > floor - t / 2).sort((a, c) => a[0] - c[0])) {
      if (b[0] > from + 0.1) spans.push([from, Math.min(b[0], to)]);
      from = Math.max(from, b[2]);
    }
    if (to > from + 0.1) spans.push([from, to]);
    if (spans.some(([a, b]) => b - a > 1))
      slab = {
        z: floor,
        t,
        spans,
        text: up(`${p.slab.thickness}" slab on grade, ${p.slab.reinforcement}, over ${p.slab.base}`),
      };
  }
  return {
    name: line.name,
    cut,
    shown: all,
    levels,
    grids: model.grids
      .flatMap((g) => {
        const s = crossing(line, g);
        return s === undefined ? [] : [{ name: g.name, s }];
      })
      .sort((a, b) => a.s - b.s),
    grade:
      z !== undefined && ends
        ? { z, left: open0 ? undefined : ends[0], right: open1 ? undefined : ends[1] }
        : undefined,
    open: [open0, open1],
    slab,
    failing: [...failing],
  };
}

/** the sheets of building sections; none until a section line is drawn */
export function sectionSheets(p: Project, d?: ProjectDesign): SectionSheet[] {
  const model = p.sections?.length ? buildModel3D(p, d) : undefined;
  if (!model) return [];
  const fails = (id: string) => {
    const o = d?.outcomes.get(id);
    return !!o && (!!o.error || (!!o.result && !o.result.pass));
  };
  const views = p.sections!.map((l) => viewOf(p, model, l, fails)).filter((v) => v.shown.length);
  // an index row the engineer has for the sections ("TYPICAL SECTIONS") becomes this sheet
  const titles = (p.drawingIndex ?? []).map((r) => r.title).filter((t) => /\bsections?\b/i.test(t) && !/plan/i.test(t));
  // two to a sheet where both are 1/4" or more
  const half = (v: SectionView) => fitted(v, SHEET[0], SHEET[1] / 2)[0] >= 0.25;
  const sheets: SectionView[][] = [];
  for (const v of views) {
    const last = sheets[sheets.length - 1];
    if (last?.length === 1 && half(last[0]) && half(v)) last.push(v);
    else sheets.push([v]);
  }
  return sheets.map((on, i) => {
    return {
      key: `sections:${i}`,
      kind: "sections" as const,
      title: levelName(
        titles[i] ??
          (sheets.length > 1
            ? `BUILDING SECTION${on.length > 1 ? "S" : ""} ${on.map((v) => v.name).join(", ")}`
            : "BUILDING SECTIONS"),
      ),
      views: on,
      failing: [...new Set(on.flatMap((v) => v.failing))],
    };
  });
}

/* ---------------------------------------------------------------- drawing */

const SCALES: [number, string][] = [
  [0.5, '1/2" = 1\'-0"'],
  [0.375, '3/8" = 1\'-0"'],
  [0.25, '1/4" = 1\'-0"'],
  [0.1875, '3/16" = 1\'-0"'],
  [0.125, '1/8" = 1\'-0"'],
  [0.09375, '3/32" = 1\'-0"'],
  [0.0625, '1/16" = 1\'-0"'],
  [0.03125, '1/32" = 1\'-0"'],
];
const CUT = "S-SECT";
const BEYOND = "S-SECT-BYND";
const HATCH = "S-DETL-HATC";
const S = "S-ANNO-SYMB";
const T = "S-ANNO-TEXT";
const D = "S-ANNO-DIMS";
const DIM_H = 1 / 8;
const TITLE = { style: "HC-TITLE" };
const elevation = (z: number) => `EL. ${z > 1e-3 ? "+" : ""}${ftIn(Math.abs(z) < 1e-3 ? 0 : z)}`;

/** the drawing area of a sheet, in */
const SHEET = [32.5, 22.5] as const;
// left: heights and level elevations; right: room for notes; under it: dimensions, grid bubbles, title
const LEVELS = 4.1;
const NOTES = 3.3;
const UNDER = 2.75;
const OVER = 0.6;
const boundsIn = (v: SectionView) =>
  boundsOf([...v.cut.cuts.flatMap((c) => c.poly), ...v.cut.seen.flatMap((l) => [l.a, l.b])]);
/** the largest scale at which a section fits an area w × h */
function fitted(v: SectionView, w: number, h: number) {
  const [s0, z0, s1, z1] = boundsIn(v);
  return (
    SCALES.find(([f]) => (s1 - s0) * f <= w - LEVELS - NOTES && (z1 - z0) * f <= h - UNDER - OVER) ??
    SCALES[SCALES.length - 1]
  );
}

/** draws the sections of a sheet in the area, one above the other; refs: mark → the details it is drawn in */
export function drawSections(w: Pen, sheet: SectionSheet, area: Rect, number: string, refs?: Map<string, string>) {
  const n = sheet.views.length;
  const h = (area[3] - area[1]) / n;
  sheet.views.forEach((v, i) =>
    drawSection(w, v, [area[0], area[3] - (i + 1) * h, area[2], area[3] - i * h], number, refs),
  );
}

/** the scale label, and the notes that found no clear place (listed under the title) */
export function drawSection(
  pen: Pen,
  v: SectionView,
  area: Rect,
  sheetNo: string,
  refs?: Map<string, string>,
): { scale: string; listed: string[] } {
  const w = new Recorder(pen);
  const solid = [...v.cut.cuts.flatMap((c) => c.poly), ...v.cut.seen.flatMap((l) => [l.a, l.b])];
  const [s0, z0, s1, z1] = boundsOf(solid);
  const aw = area[2] - area[0] - LEVELS - NOTES;
  const ah = area[3] - area[1] - UNDER - OVER;
  const [k, scale] = fitted(v, area[2] - area[0], area[3] - area[1]);
  const ox = area[0] + LEVELS + (aw - (s1 - s0) * k) / 2;
  const oy = area[1] + UNDER + (ah - (z1 - z0) * k) / 2;
  const P = ([s, z]: P2): P2 => [ox + (s - s0) * k, oy + (z - z0) * k];
  const left = ox;

  // ground first, then what is seen behind the plane, then the cut over it
  const rnd = random();
  if (v.slab)
    for (const [a, b] of v.slab.spans) {
      const [p, q] = [P([a, v.slab.z - v.slab.t]), P([b, v.slab.z])];
      stipple(w, HATCH, p, q, rnd);
      w.pline(CUT, [p, [q[0], p[1]], q, [p[0], q[1]], p], 0.012);
    }
  if (v.grade) {
    const { z, left: a, right: b } = v.grade;
    const text = `FINISH GRADE ${elevation(z)}`;
    const y = P([0, z])[1];
    const ground = (x0: number, x1: number) => {
      w.pline(CUT, [[x0, y], [x1, y]], 0.015); // prettier-ignore
      earthBand(w, HATCH, x0, x1, y);
    };
    if (a !== undefined) ground(P([a, z])[0] - 0.4, P([a, z])[0]);
    if (b !== undefined) {
      ground(P([b, z])[0], P([b, z])[0] + arialWidth(text, NOTE) + 0.3);
      w.text(T, P([b, z])[0] + 0.2, y + 0.06, NOTE, text, TITLE);
    }
  }
  for (const l of v.cut.seen) w.line(BEYOND, ...P(l.a), ...P(l.b));
  const drawn = new Set<string>();
  for (const c of v.cut.cuts) {
    const key = `${c.mat}|${c.poly.flat().map((x) => Math.round(x * 100))}`;
    if (drawn.has(key) || c.mat === "rebar") continue;
    drawn.add(key);
    const q = c.poly.map(P);
    if (PANEL.has(c.mat)) {
      q.forEach((a, i) => (q.length > 2 || !i) && w.line(CUT, ...a, ...q[(i + 1) % q.length]));
      continue;
    }
    const b = boundsOf(q);
    const thin = Math.min(b[2] - b[0], b[3] - b[1], areaOf(q) / Math.max(b[2] - b[0], b[3] - b[1]));
    if (CONCRETE.has(c.mat)) {
      const inside = (p: P2) =>
        q.every((a, i) => {
          const e = q[(i + 1) % q.length];
          return (
            (e[0] - a[0]) * (p[1] - a[1]) - (e[1] - a[1]) * (p[0] - a[0]) > 0.02 * Math.hypot(e[0] - a[0], e[1] - a[1])
          );
        });
      stipple(w, HATCH, [b[0], b[1]], [b[2], b[3]], rnd, inside);
    } else if (c.end && q.length === 4 && thin > 0.03 && c.mat !== "steel") {
      w.line(HATCH, ...q[0], ...q[2]);
      w.line(HATCH, ...q[1], ...q[3]);
    }
    if (c.mat === "steel" && q.length === 4) w.solid(CUT, q);
    w.pline(CUT, [...q, q[0]], Math.min(0.02, 0.3 * thin));
  }
  for (const b of v.cut.bars) w.pline(CUT, [P(b.a), P(b.b)], 0.012);
  for (const c of v.cut.cuts) {
    if (c.mat !== "rebar") continue;
    const [x, y] = P([
      (boundsOf(c.poly)[0] + boundsOf(c.poly)[2]) / 2,
      (boundsOf(c.poly)[1] + boundsOf(c.poly)[3]) / 2,
    ]);
    const r = Math.max(0.018, Math.sqrt(areaOf(c.poly)) * k * 0.5);
    const dot: P2[] = [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]]; // prettier-ignore
    if (!drawn.has(`bar${dot.flat().map((t) => Math.round(t * 50))}`)) w.solid(CUT, dot);
    drawn.add(`bar${dot.flat().map((t) => Math.round(t * 50))}`);
  }
  // a section line that ends inside the building ends in a break line
  for (const [i, s] of [0, v.cut.length].entries())
    if (v.open[i]) {
      const [x, y0] = P([s, z0]);
      const y1 = P([s, z1])[1];
      const m = (y0 + y1) / 2;
      w.pline(S, [[x, y0 - 0.15], [x, m - 0.12], [x - 0.08, m - 0.04], [x + 0.08, m + 0.04], [x, m + 0.12], [x, y1 + 0.15]], 0); // prettier-ignore
    }

  drawLevels(w, v, left, area[0] + 0.1, (z) => P([0, z])[1]);
  drawPitch(w, v, P);
  const under = drawGrids(w, v, P, oy, solid);

  // title: section over sheet in the marker, the title over a line, the scale under it
  const ty = under - 0.62;
  const title = `BUILDING SECTION ${v.name.toUpperCase()}`;
  const tx = left + 0.25;
  w.circle(S, tx, ty, 0.25);
  w.text(S, tx, ty + 0.115, 0.13, v.name.toUpperCase(), { center: true, ...TITLE });
  w.text(S, tx, ty - 0.1, 0.09, sheetNo, { center: true, ...TITLE });
  const end = tx + 0.4 + arialWidth(title, 3 / 16);
  w.line(S, tx - 0.25, ty, end + 0.1, ty);
  w.text(S, tx + 0.35, ty + 0.07, 3 / 16, title, TITLE);
  w.text(S, tx + 0.35, ty - 0.2, NOTE, `SCALE: ${scale}`, TITLE);
  if (v.failing.length)
    wrap(
      `NOT FOR CONSTRUCTION: ${v.failing.join(", ")} DO NOT PASS THE CALCULATIONS. REVISE THE MEMBERS AND REISSUE THIS SHEET.`,
      Math.max(30, Math.floor((area[2] - end - 0.6) / (0.8 * NOTE))),
    ).forEach((l, i) => w.text(T, end + 0.5, ty + 0.1 - i * 0.15, NOTE, l, TITLE));

  // tags of walls and footings, then the framing notes, in the space left
  const room: Rect = [area[0], area[1], area[2], area[3]];
  placeTags(w, room, tagsOf(v, P, k, w), S);
  const asks = notesOf(v, P, k, refs);
  const missed = placeNotes(w, room, asks, T);
  missed.forEach((a, i) => w.text(T, tx + 0.35, ty - 0.4 - i * 0.15, NOTE, `ALSO SHOWN: ${a.lines.join(" ")}`, TITLE));
  return { scale, listed: missed.map((a) => a.lines[0]) };
}

/** level lines with name and elevation, and the heights between them, left of the section */
function drawLevels(w: Recorder, v: SectionView, left: number, x0: number, Y: (z: number) => number) {
  if (!v.levels.length) return;
  const H = DIM_H;
  const ROW = 0.24;
  const at = v.levels.map((l) => ({ ...l, y: Y(l.z), text: `${l.name}  ${elevation(l.z)}`, to: Y(l.z) }));
  // labels one row apart, as near to their level as that allows
  for (let pass = 0; pass < 50; pass++)
    for (let i = 1; i < at.length; i++) {
      const over = ROW - (at[i].to - at[i - 1].to);
      if (over > 1e-4) {
        at[i].to += over / 2;
        at[i - 1].to -= over / 2;
      }
    }
  const string = left - 0.95;
  const all = left - 1.35;
  const bend = all - 0.2;
  for (const l of at) {
    const width = arialWidth(l.text, H);
    const from = Math.max(x0, bend - 0.25 - width);
    w.text(T, from, l.to + 0.05, H, l.text, TITLE);
    w.line(S, from, l.to, bend - 0.12, l.to);
    w.line(S, bend - 0.12, l.to, bend, l.y);
    w.line(S, bend, l.y, left - 0.12, l.y);
  }
  const tick = (x: number, y: number) => w.pline(D, [[x - 0.045, y - 0.045], [x + 0.045, y + 0.045]], 0.015); // prettier-ignore
  const height = (x: number, a: (typeof at)[number], b: (typeof at)[number]) => {
    const text = ftIn(b.z - a.z);
    const width = arialWidth(text, H);
    const across = at.map((l) => l.y);
    const mid = b.y - a.y > width + 0.12 ? clearMid(a.y, b.y, across, width / 2) : (a.y + b.y) / 2;
    if (b.y - a.y > width + 0.12) w.text(D, x - 0.05, mid, H, text, { ha: 1, rot: 90, ...TITLE });
    // a short one reads across, beside the line
    else w.text(D, x + 0.08, mid - H / 2, H, text, TITLE);
  };
  // levels too close to dimension between are left to their elevations
  const chain = at.filter((l, i) => i === 0 || i === at.length - 1 || l.y - at[i - 1].y > 0.2);
  w.line(D, string, at[0].y - 0.08, string, at[at.length - 1].y + 0.08);
  chain.forEach((l, i) => {
    tick(string, l.y);
    if (i) height(string, chain[i - 1], l);
  });
  if (chain.length > 2) {
    w.line(D, all, at[0].y - 0.08, all, at[at.length - 1].y + 0.08);
    for (const l of [at[0], at[at.length - 1]]) tick(all, l.y);
    height(all, at[0], at[at.length - 1]);
  }
}

/** grid stubs, bubbles and the widths between them under the section; the lowest point drawn */
function drawGrids(w: Recorder, v: SectionView, P: (p: P2) => P2, base: number, solid: P2[]): number {
  const span = range(solid.map((p) => p[0]));
  const on = v.grids.filter((g) => g.s > span[0] - 1.5 && g.s < span[1] + 1.5);
  const walls = v.shown.filter((s) => WALLS.has(s.spec.kind)).map((s) => boundsOf(pointsOf(s)));
  // no two grid lines cross it: from face to face of its walls, else over all of it
  const faces = [Math.min(...walls.map((b) => b[0])), Math.max(...walls.map((b) => b[2]))];
  const at = on.length > 1 ? on.map((g) => g.s) : faces[1] - faces[0] > 2 ? faces : v.open.some(Boolean) ? [] : span;
  const xs = at.map((s) => P([s, 0])[0]);
  const y1 = base - 0.75;
  const y2 = y1 - 0.38;
  const two = xs.length > 2;
  const string = (q: number[], y: number, ft: number[]) => {
    w.line(D, q[0] - 0.08, y, q[q.length - 1] + 0.08, y);
    q.forEach((x, i) => {
      w.pline(D, [[x - 0.045, y - 0.045], [x + 0.045, y + 0.045]], 0.015); // prettier-ignore
      if (!i) return;
      const text = ftIn(ft[i] - ft[i - 1]);
      const width = arialWidth(text, DIM_H);
      // a narrow one goes under the line
      const fits = x - q[i - 1] > width + 0.1;
      w.text(D, clearMid(q[i - 1], x, xs, width / 2), fits ? y + 0.05 : y - 0.05 - DIM_H, DIM_H, text, {
        ha: 1,
        ...TITLE,
      });
    });
  };
  if (at.length) string(xs, y1, at);
  if (two) string([xs[0], xs[xs.length - 1]], y2, [at[0], at[at.length - 1]]);
  const low = (two ? y2 : y1) - 0.22;
  let bottom = low;
  let last = -Infinity;
  let drop = 0;
  if (on.length < 2) xs.forEach((x) => w.line(D, x, base - 0.12, x, y1 - 0.06));
  for (const g of on) {
    const x = P([g.s, 0])[0];
    // bubbles that would touch go down a step
    drop = x - last < 0.48 ? (drop ? 0 : 0.5) : 0;
    last = x;
    const y = low - drop - 0.22;
    w.line("S-GRID", x, base - 0.12, x, y + 0.22);
    w.circle(S, x, y, 0.22);
    w.text(S, x, y, 0.15, g.name, { center: true, ...TITLE });
    bottom = Math.min(bottom, y - 0.22);
  }
  return bottom;
}

/** the pitch triangle over each slope of the roof the section shows at its true pitch */
function drawPitch(w: Recorder, v: SectionView, P: (p: P2) => P2) {
  const slopes: { rise: number; up: number; a: P2; b: P2 }[] = [];
  for (const c of v.cut.cuts) {
    if (!c.pitch || !PANEL.has(c.mat) || !AREAS.has(c.m.kind)) continue;
    // the top edge, left to right
    const pts = [...c.poly].sort((a, b) => a[0] - b[0]);
    const pick = (s: number) => pts.filter((q) => Math.abs(q[0] - s) < 0.1).reduce((a, b) => (b[1] > a[1] ? b : a));
    const [a, b] = [pick(pts[0][0]), pick(pts[pts.length - 1][0])];
    const up = Math.sign(b[1] - a[1]);
    const same = slopes.find(
      (x) =>
        x.up === up &&
        Math.abs(x.rise - c.pitch!) < 0.01 &&
        Math.abs(a[1] - x.a[1] - ((x.b[1] - x.a[1]) / (x.b[0] - x.a[0])) * (a[0] - x.a[0])) < 0.2,
    );
    if (same) {
      if (a[0] < same.a[0]) same.a = a;
      if (b[0] > same.b[0]) same.b = b;
    } else if (b[0] - a[0] > 0.5) slopes.push({ rise: c.pitch, up, a, b });
  }
  for (const { rise, up, a, b } of slopes) {
    const [p, q] = [P(a), P(b)];
    const L = q[0] - p[0];
    if (L < 1) continue;
    const run = 0.45;
    const y = (x: number) => p[1] + ((q[1] - p[1]) * (x - p[0])) / L;
    const [x0, x1] = [p[0] + L / 2 - run / 2, p[0] + L / 2 + run / 2];
    const top = Math.max(y(x0), y(x1)) + 0.12;
    const low = up > 0 ? x0 : x1;
    const high = up > 0 ? x1 : x0;
    const foot = top - run * rise;
    w.line(S, low, foot, high, top);
    w.line(S, low, top, high, top);
    w.line(S, low, top, low, foot);
    w.text(S, (x0 + x1) / 2, top + 0.05, NOTE, "12", { ha: 1, ...TITLE });
    const text = String(Math.round(rise * 12 * 100) / 100);
    w.text(S, low - up * 0.06, (top + foot) / 2 - NOTE / 2, NOTE, text, up > 0 ? { right: true, ...TITLE } : TITLE);
  }
}

/** a wall seen end on and a footing carry a tag beside them */
const isTagged = (s: Shown, k: number) => {
  const b = boundsOf(pointsOf(s));
  return FOOTINGS.has(s.spec.kind) || (WALLS.has(s.spec.kind) && (b[2] - b[0]) * k < 1);
};

function tagsOf(v: SectionView, P: (p: P2) => P2, k: number, w: Pen): TagAsk[] {
  return v.shown
    .filter((s) => isTagged(s, k))
    .map((s) => {
      const b = boundsOf(s.cut.length ? s.cut.flat() : pointsOf(s));
      const [[x0, y0], [x1, y1]] = [P([b[0], b[1]]), P([b[2], b[3]])];
      const footing = FOOTINGS.has(s.spec.kind);
      const text = footing ? `${s.marks.join(" / ")}  ${sizeText(s.spec)}` : s.spec.mark;
      const shape = s.spec.kind === "shearWall" ? "hex" : "box";
      const half = tagSize(text, shape);
      const spots: TagAsk["spots"] = [];
      const G = 0.12;
      if (footing) {
        for (const y of [y0 + half[1], (y0 + y1) / 2, y0 - half[1] - G])
          spots.push({ at: [x1 + G + half[0], y] }, { at: [x0 - G - half[0], y] });
        spots.push({ at: [(x0 + x1) / 2 + half[0] + 0.08, y0 - half[1] - G] });
        spots.push({ at: [(x0 + x1) / 2 - half[0] - 0.08, y0 - half[1] - G] });
        // under it, with a leader to its bottom
        for (const dx of [0.3, 0.5, 0.8, 1.1])
          for (const dy of [0.6 * dx, dx])
            for (const side of [1, -1]) {
              const to: P2 = [(x0 + x1) / 2, y0];
              spots.push({ at: [to[0] + side * (dx + half[0]), y0 - dy - half[1]], to });
            }
      } else
        for (const f of [0.55, 0.42, 0.68, 0.3, 0.8])
          spots.push({ at: [x1 + G + half[0], y0 + (y1 - y0) * f] }, { at: [x0 - G - half[0], y0 + (y1 - y0) * f] });
      // farther off, with a leader to the face
      for (const far of [0.35, 0.6, 0.9, 1.3])
        for (const [x, side] of [
          [x1, 1],
          [x0, -1],
        ])
          // prettier-ignore
          for (const f of footing ? [0.5] : [0.5, 0.35, 0.65, 0.2, 0.8])
            // level, else a leg of 30 degrees or more
            for (const dy of [0, -0.6 * far, 0.6 * far, -far]) {
              const to: P2 = [x, y0 + (y1 - y0) * f];
              spots.push({ at: [x + side * (far + half[0]), to[1] + dy], to });
            }
      return { half, spots, draw: (at) => tag(w, at, text, shape) };
    });
}

/** the framing the section shows, a note for each mark: what it is, its size, where it is detailed */
function notesOf(v: SectionView, P: (p: P2) => P2, k: number, refs?: Map<string, string>): NoteAsk[] {
  const out: NoteAsk[] = [];
  const mid =
    (P([boundsOf(v.shown.flatMap(pointsOf))[0], 0])[0] + P([boundsOf(v.shown.flatMap(pointsOf))[2], 0])[0]) / 2;
  const faces = (b: Rect, only?: "y"): NoteAsk["tips"] => {
    const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    return [
      { at: [cx, b[1]], out: [0, -1] },
      { at: [cx, b[3]], out: [0, 1] },
      ...(only
        ? []
        : ([
            { at: [b[2], cy], out: [1, 0] },
            { at: [b[0], cy], out: [-1, 0] },
          ] as NoteAsk["tips"])),
    ];
  };
  for (const s of v.shown) {
    if (isTagged(s, k)) continue;
    const lines = [
      ...wrap(`${s.spec.mark}: ${describe(s.spec)}`, 30),
      ...wrap(sizeText(s.spec), 30),
      ...(refs?.get(s.spec.mark) ? wrap(`SEE ${refs.get(s.spec.mark)}`, 30) : []),
    ];
    // pieces cut square, whose box is their outline
    const polys = s.cut
      .map((q) => q.map(P))
      .filter((q) => {
        const b = boundsOf(q);
        return areaOf(q) > 0.7 * (b[2] - b[0]) * (b[3] - b[1]);
      })
      .map(boundsOf);
    let tips: NoteAsk["tips"] = [];
    if (AREAS.has(s.spec.kind) && polys.length > 2) {
      // one of a row: near an end of it first
      const row = [...polys].sort((a, b) => a[0] - b[0]);
      tips = [0.1, 0.9, 0.25, 0.75, 0.5].flatMap((f) => faces(row[Math.round(f * (row.length - 1))], "y"));
    } else if (polys.length && !AREAS.has(s.spec.kind))
      tips = [...polys]
        .sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]))
        .slice(0, 3)
        .flatMap((b) => faces(b));
    const long = [
      ...s.lines.map(([a, b]) => [P(a), P(b)] as const),
      ...s.cut.filter((q) => q.length === 4).map((q) => [P(q[0]), P(q[1])] as const),
    ]
      .sort(
        (a, b) => Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1]) - Math.hypot(a[1][0] - a[0][0], a[1][1] - a[0][1]),
      )
      .slice(0, polys.length > 2 ? 2 : 6);
    for (const f of [0.2, 0.8, 0.35, 0.65, 0.5, 0.08, 0.92])
      for (const [a, b] of long)
        tips.push({ at: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], last: polys.length > 2 });
    if (tips.length) out.push({ lines, tips: tips.slice(0, 24) });
  }
  if (v.slab)
    out.push({
      lines: wrap(v.slab.text, 34),
      tips: v.slab.spans
        .flatMap(([a, b]) => [0.3, 0.7, 0.5].map((f) => P([a + (b - a) * f, v.slab!.z])))
        .sort((a, b) => Math.abs(b[0] - mid) - Math.abs(a[0] - mid))
        .map((at) => ({ at, out: [0, 1] as P2 })),
    });
  return out;
}
