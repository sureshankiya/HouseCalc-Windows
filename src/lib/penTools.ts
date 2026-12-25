/** What the sheet drawings share: text widths and wrapping, concrete and earth hatching as lines (R12 has no hatches). */
import { fmtFtIn } from "@/engine/core/fmt";
import type { Pen } from "./dxf";

type P2 = [number, number];

/** advance widths of Arial, 1/1000 em, from the space to "~" */
const ARIAL = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
/** plotted width of a text: Arial, width factor 0.85, capitals h high: 0.716 em, 0.69 in the fonts some viewers use */
export const arialWidth = (s: string, h: number) =>
  ([...s.replace(/′/g, "'").replace(/″/g, '"')].reduce((n, c) => n + (ARIAL[c.charCodeAt(0) - 32] ?? 600), 0) / 690) *
  h *
  0.85;

export function wrap(s: string, n: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of s.replace(/\s+/g, " ").trim().split(" ")) {
    if (line && (line + " " + w).length > n) {
      out.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

/** lines of a text h high that plot no wider than width */
export function wrapTo(s: string, width: number, h: number): string[] {
  const out: string[] = [];
  for (const w of s.replace(/\s+/g, " ").trim().split(" ")) {
    const line = out.length ? `${out[out.length - 1]} ${w}` : w;
    if (out.length && arialWidth(line, h) <= width) out[out.length - 1] = line;
    else out.push(w);
  }
  return out;
}

/** the same scatter on every export */
export const random = (seed = 7) => {
  let v = seed;
  return () => (v = (v * 16807) % 2147483647) / 2147483647;
};

/** stippled concrete between the corners a and b, as on the engineer's details; `inside`: the part to fill */
export function stipple(w: Pen, layer: string, a: P2, b: P2, rnd: () => number, inside?: (p: P2) => boolean) {
  const sp = 0.07;
  for (let x = a[0] + sp / 2; x < b[0] - 0.02; x += sp)
    for (let y = a[1] + sp / 2; y < b[1] - 0.02; y += sp) {
      const px = Math.min(b[0] - 0.03, x + (rnd() - 0.5) * sp * 0.7);
      const py = Math.min(b[1] - 0.03, y + (rnd() - 0.5) * sp * 0.7);
      const stone = rnd() < 0.3;
      if (inside && !inside([px, py])) continue;
      if (stone) {
        const z = 0.02;
        w.line(layer, px, py, px + z, py);
        w.line(layer, px + z, py, px + z / 2, py + z * 0.87);
        w.line(layer, px + z / 2, py + z * 0.87, px, py);
      } else w.line(layer, px, py, px + 0.004, py);
    }
}

/** a cross-hatched band of earth under the grade line from x0 to x1 */
export function earthBand(w: Pen, layer: string, x0: number, x1: number, y: number) {
  const dep = 0.1;
  for (let x = x0 - dep; x < x1; x += 0.035) {
    // 45° down-right from (x, grade) and down-left from (x + dep, grade), clipped to [x0, x1]
    const s0 = Math.max(0, x0 - x);
    const s1 = Math.min(dep, x1 - x);
    if (s1 > s0) w.line(layer, x + s0, y - s0, x + s1, y - s1);
    const u0 = Math.max(0, x + dep - x1);
    const u1 = Math.min(dep, x + dep - x0);
    if (u1 > u0) w.line(layer, x + dep - u0, y - u0, x + dep - u1, y - u1);
  }
}

/** feet and inches in a text as lettered on a sheet: 9'-0 3/4", 0'-11 1/4" */
export const lettered = (s: string) => s.replace(/′-(\d+)-(\d+\/\d+)/g, "′-$1 $2").replace(/′-(\d+\/\d+)/g, "′-0 $1");
export const ftIn = (ft: number) => lettered(fmtFtIn(ft));

/** where a text of half width `half` goes on a dimension line from a to b: the middle, else beside the lines across it */
export function clearMid(a: number, b: number, across: number[], half: number): number {
  const mid = (a + b) / 2;
  const free = (c: number) => across.every((x) => Math.abs(x - c) > half + 0.04);
  const spots = [mid, ...across.flatMap((x) => [x - half - 0.08, x + half + 0.08])]
    .filter((c) => c - half > Math.min(a, b) && c + half < Math.max(a, b) && free(c))
    .sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid));
  return spots[0] ?? mid;
}

/** the section marker: a 0.40 in. circle, the section over its sheet, and a solid pointer the way it looks */
export function sectionMarker(w: Pen, at: P2, look: P2, name: string, sheet: string) {
  const layer = "S-ANNO-SYMB";
  const r = 0.2;
  // the pointer runs off the circle at 45°: a fan from its tip to the arc
  const arc = (i: number): P2 => {
    const t = ((i / 6 - 0.5) * Math.PI) / 2;
    const [c, s] = [Math.cos(t) * r, Math.sin(t) * r];
    return [at[0] + look[0] * c - look[1] * s, at[1] + look[1] * c + look[0] * s];
  };
  const tip: P2 = [at[0] + look[0] * r * Math.SQRT2, at[1] + look[1] * r * Math.SQRT2];
  for (let i = 0; i < 6; i++) w.solid(layer, [tip, arc(i), arc(i + 1)]);
  w.circle(layer, at[0], at[1], r);
  w.line(layer, at[0] - r, at[1], at[0] + r, at[1]);
  w.text(layer, at[0], at[1] + 0.09, 0.1, name, { center: true, style: "HC-TITLE" });
  w.text(layer, at[0], at[1] - 0.075, 3 / 32, sheet, { center: true, style: "HC-TITLE" });
}
