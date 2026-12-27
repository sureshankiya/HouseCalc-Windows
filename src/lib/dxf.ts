import { maxOf, minOf } from "./extent";
import type { SheetEntry } from "@/components/report/package";
import { markRanges } from "@/engine/core/fmt";
import {
  generalNotesSheet,
  generateNotes,
  type GeneralNotesSheet,
  type Project,
  type ProjectDesign,
} from "@/engine/project";
import { DETAIL_SHEETS, projectDetails, type Detail, type DetailCat, type Prim } from "./details";
import { up } from "./detailKit";
import TEMPLATES from "./detailTemplates.json";
import { layoutPackage } from "./exportLayout";
import { drawLegend, drawPlan, planSheets, type PlanCut, type PlanSheet } from "./framingPlans";
import { PITCH, placeNotes, Recorder, segBox } from "./noteLayout";
import { arialWidth, earthBand, random, stipple, wrapTo } from "./penTools";
import { drawSections, sectionSheets, type SectionSheet } from "./sections";

/**
 * Schedules and general notes as an AutoCAD R12 ASCII DXF (no dependency): TEXT and LINE
 * entities in model space, inches, 1:1 for paper space (3/32 in. text). Tables are drawn as
 * a grid with wrapped cell text; notes as numbered paragraphs. Layers follow the US National
 * CAD Standard: S-ANNO-SCHD (schedule grid and text), S-ANNO-NOTE (notes), S-ANNO-TTLB (titles).
 */

export interface DxfTable {
  title: string;
  head: string[];
  rows: string[][];
}

export interface DxfNotes {
  title: string;
  lines: string[];
}

const H = 3 / 32;
const CHAR_W = 0.9 * H;
const PAD = 0.05;
const ROW = 1.9 * H;
const MAX_CHARS = 38;

/** Symbols mapped to plain text / AutoCAD control codes that every CAD font can show. */
const CAD_SYMBOLS: Record<string, string> = {
  "′": "'",
  "″": '"',
  "×": "x",
  "≤": "<=",
  "≥": ">=",
  "—": "-",
  "–": "-",
  "−": "-",
  "·": "-",
  "°": "%%d",
  "±": "%%p",
  "⌀": "%%c",
  Ø: "%%c",
  "’": "'",
  "‘": "'",
  "“": '"',
  "”": '"',
  Ω: "OMEGA",
  ρ: "rho",
  Ρ: "RHO",
  Φ: "PHI",
  Θ: "THETA",
  Γ: "GAMMA",
  Λ: "LAMBDA",
  "⊥": "(PERP)",
  "®": "",
  φ: "phi",
  Δ: "Delta",
  δ: "delta",
  θ: "theta",
  γ: "gamma",
  β: "beta",
  λ: "lambda",
  Σ: "Sum ",
  "§": "Sec. ",
  "²": "^2",
  "³": "^3",
};

/** Text for a DXF TEXT entity: CAD symbols mapped, any other non-ASCII as AutoCAD \U+XXXX. */
export const dxfText = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /[^\x20-\x7e]/g,
      (c) => CAD_SYMBOLS[c] ?? `\\U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
    );

/** the same text where it is not CAD that reads it (preview, PDF) */
export const plotted = (s: string) =>
  dxfText(s)
    .replace(/%%c/gi, "Ø")
    .replace(/%%d/gi, "°")
    .replace(/%%p/gi, "±")
    .replace(/\\U\+([0-9A-F]{4})/g, (_, x) => String.fromCharCode(parseInt(x, 16)));

/** what the sheet drawings draw with: the DXF writer, the SVG preview (SvgPen) or the PDF (PdfPen) */
export interface Pen {
  text(
    layer: string,
    x: number,
    y: number,
    h: number,
    s: string,
    o?: { rot?: number; center?: boolean; right?: boolean; ha?: number; style?: string },
  ): void;
  solid(layer: string, p: Array<[number, number]>): void;
  pline(layer: string, pts: Array<[number, number]>, width: number): void;
  circle(layer: string, x: number, y: number, r: number): void;
  rect(layer: string, x0: number, y0: number, x1: number, y1: number): void;
  line(layer: string, x1: number, y1: number, x2: number, y2: number): void;
}

class Writer implements Pen {
  out: string[] = [];
  /** rot: degrees; center: x, y is the middle-centre (TEXT 72 = 1, 73 = 2); right: x, y is the right end of the baseline; style: text style name */
  text(
    layer: string,
    x: number,
    y: number,
    h: number,
    s: string,
    o: { rot?: number; center?: boolean; right?: boolean; ha?: number; style?: string } = {},
  ) {
    const at = [x.toFixed(4), y.toFixed(4)];
    // width factor 0.85, as arialWidth measures
    this.out.push(
      "0",
      "TEXT",
      "8",
      layer,
      "10",
      at[0],
      "20",
      at[1],
      "30",
      "0",
      "40",
      h.toFixed(4),
      "1",
      dxfText(s),
      "41",
      "0.85",
    );
    if (o.rot) this.out.push("50", o.rot.toFixed(1));
    if (o.style) this.out.push("7", o.style);
    if (o.center) this.out.push("72", "1", "73", "2", "11", at[0], "21", at[1], "31", "0");
    else if (o.right || o.ha) this.out.push("72", o.right ? "2" : String(o.ha), "11", at[0], "21", at[1], "31", "0");
  }
  /** filled quadrilateral (rebar dots, arrowheads) */
  solid(layer: string, p: Array<[number, number]>) {
    const q = p.length === 3 ? [p[0], p[1], p[2], p[2]] : [p[0], p[1], p[3], p[2]];
    this.out.push("0", "SOLID", "8", layer);
    q.forEach(([x, y], i) => this.out.push(`1${i}`, x.toFixed(4), `2${i}`, y.toFixed(4), `3${i}`, "0"));
  }
  /** polyline with a constant width (heavy lines) */
  pline(layer: string, pts: Array<[number, number]>, width: number) {
    this.out.push(
      "0",
      "POLYLINE",
      "8",
      layer,
      "66",
      "1",
      "10",
      "0",
      "20",
      "0",
      "30",
      "0",
      "40",
      width.toFixed(4),
      "41",
      width.toFixed(4),
    );
    for (const [x, y] of pts)
      this.out.push("0", "VERTEX", "8", layer, "10", x.toFixed(4), "20", y.toFixed(4), "30", "0");
    this.out.push("0", "SEQEND", "8", layer);
  }
  circle(layer: string, x: number, y: number, r: number) {
    this.out.push("0", "CIRCLE", "8", layer, "10", x.toFixed(4), "20", y.toFixed(4), "30", "0", "40", r.toFixed(4));
  }
  rect(layer: string, x0: number, y0: number, x1: number, y1: number) {
    this.line(layer, x0, y0, x1, y0);
    this.line(layer, x1, y0, x1, y1);
    this.line(layer, x1, y1, x0, y1);
    this.line(layer, x0, y1, x0, y0);
  }
  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    this.out.push(
      "0",
      "LINE",
      "8",
      layer,
      "10",
      x1.toFixed(4),
      "20",
      y1.toFixed(4),
      "30",
      "0",
      "11",
      x2.toFixed(4),
      "21",
      y2.toFixed(4),
      "31",
      "0",
    );
  }
}

/** Draws one table with its top-left corner at (x, y); returns its bottom y and width. */
/** column widths and row heights of a table (heights[0] is the header row) with cells wrapped at maxChars */
function measureTable(t: DxfTable, maxChars = MAX_CHARS, h = H) {
  const n = t.head.length;
  const k = h / H;
  const cells = [t.head, ...t.rows.map((r) => Array.from({ length: n }, (_, i) => r[i] ?? ""))];
  const chars = t.head.map((_, i) => Math.min(maxChars, Math.max(...cells.map((r) => r[i].length), 3)));
  const wrapped = cells.map((r) => r.map((c, i) => wrapTo(c, chars[i] * CHAR_W * k, h)));
  const heights = wrapped.map((r) => (Math.max(...r.map((c) => c.length)) * ROW + ROW * 0.4) * k);
  const widths = t.head.map(
    (_, i) => Math.max(...wrapped.flatMap((r) => r[i].map((l) => arialWidth(l, h)))) + 3 * PAD * k,
  );
  return {
    widths,
    wrapped,
    heights,
    width: widths.reduce((a, b) => a + b, 0),
    height: heights.reduce((a, b) => a + b, 0),
  };
}

/** a schedule with its title above (x, y); `h`: text height, in */
function drawTable(
  w: Pen,
  t: DxfTable,
  x: number,
  y: number,
  maxChars = MAX_CHARS,
  h = H,
): { bottom: number; width: number } {
  const L = "S-ANNO-SCHD";
  const n = t.head.length;
  const k = h / H;
  const m = measureTable(t, maxChars, h);
  const xs = [x];
  for (const wd of m.widths) xs.push(xs[xs.length - 1] + wd);
  w.text("S-ANNO-TTLB", x, y + 0.08, h > H ? 3 / 16 : 1.33 * h, t.title);
  let top = y;
  w.line(L, x, top, xs[n], top);
  m.wrapped.forEach((wrapped, r) => {
    wrapped.forEach((c, i) => c.forEach((s, j) => w.text(L, xs[i] + PAD * k, top - ROW * k * (j + 1), h, s)));
    top -= m.heights[r];
    w.line(L, x, top, xs[n], top);
  });
  for (const xx of xs) w.line(L, xx, y, xx, top);
  return { bottom: top, width: xs[n] - x };
}

function drawNotes(w: Pen, n: DxfNotes, x: number, y: number, width: number): number {
  w.text("S-ANNO-TTLB", x, y, 1.33 * H, n.title.toUpperCase());
  let at = y - 2 * ROW;
  n.lines.forEach((l, i) => {
    const tag = `${i + 1}. `;
    const indent = 0.3;
    wrapTo(l, width - indent, H).forEach((s, k) => {
      if (!k) w.text("S-ANNO-NOTE", x, at, H, tag.trim());
      w.text("S-ANNO-NOTE", x + indent, at, H, s);
      at -= ROW;
    });
    at -= ROW * 0.5;
  });
  return at;
}

/** DXF text: schedules in a column on the left, notes in a 7 in. column to their right. */
export function dxfDocument(tables: DxfTable[], notes: DxfNotes[]): string {
  const w = new Writer();
  let y = 0;
  let right = 0;
  for (const t of tables) {
    const d = drawTable(w, t, 0, y);
    right = Math.max(right, d.width);
    y = d.bottom - 0.5;
  }
  let ny = 0;
  for (const n of notes) ny = drawNotes(w, n, right + 1, ny, 7) - 0.3;
  return [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$ACADVER",
    "1",
    "AC1009",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    ...w.out,
    "0",
    "ENDSEC",
    "0",
    "EOF",
    "",
  ].join("\n");
}

/** Schedule tables (with a header row) from a rendered sheet. */
export function sheetTables(sheet: HTMLElement): DxfTable[] {
  const txt = (e: Element) => (e.textContent ?? "").replace(/\s+/g, " ").trim();
  const out: DxfTable[] = [];
  let section = "";
  const outer = sheet.querySelector(":scope > table");
  for (const tr of outer?.querySelectorAll(":scope > tbody > tr") ?? []) {
    const inner = tr.querySelector("table");
    if (!inner) {
      const td = tr.querySelector("td.font-bold");
      if (td) section = txt(td);
      continue;
    }
    const hr = Array.from(inner.tHead?.rows ?? []);
    if (!hr.length) continue;
    const head = Array.from(hr[hr.length - 1].cells).map(txt);
    const caption = hr.length > 1 ? txt(hr[0]) : section;
    const rows = Array.from(inner.tBodies[0]?.rows ?? []).map((r) => Array.from(r.cells).map(txt));
    out.push({ title: caption || "Schedule", head, rows });
  }
  return out;
}

/** The schedule tables of the package, read from the laid-out schedule sheets (browser only). */
export async function scheduleTables(
  project: Project,
  design: ProjectDesign,
  entries: SheetEntry[],
): Promise<DxfTable[]> {
  const lay = await layoutPackage(
    project,
    design,
    entries.filter((e) => e.kind === "schedules"),
  );
  try {
    return lay.sheets.flatMap(sheetTables);
  } finally {
    lay.done();
  }
}

/** The schedules and general notes of the package as DXF text. */
export async function scheduleDxf(project: Project, design: ProjectDesign, entries: SheetEntry[]): Promise<string> {
  const lay = await layoutPackage(
    project,
    design,
    entries.filter((e) => e.kind === "schedules" || e.kind === "general-notes"),
  );
  try {
    const tables = lay.sheets.flatMap(sheetTables);
    const n = generateNotes(project, design);
    const notes: DxfNotes[] = n.sections.map((s) => ({ title: s.title, lines: s.notes }));
    const own = project.notes
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (own.length) notes.push({ title: "Project notes", lines: own });
    return dxfDocument(tables, notes);
  } finally {
    lay.done();
  }
}

/* ---------------------------------------------------------------- general notes sheet */

/** Title-block fields for the drawing sheet. */
export interface SheetInfo {
  project: string;
  address: string;
  client: string;
  jobRef: string;
  date: string;
  revision: string;
  preparedBy: string;
}

/**
 * ARCH D sheet, inches, in the engineer's S0 format: four columns of boxed panels with a title
 * bar, the drawing index at the top of the last column, title block in a strip on the right.
 */
export const SH = { w: 36, h: 24, m: 0.5, tb: 2, cols: 4, gutter: 0.15, gap: 0.12 };
const TOP = SH.h - SH.m - 0.25;
const BOTTOM = SH.m + 0.25;
const X0 = SH.m + 0.25;
const CW = (SH.w - SH.m - SH.tb - 0.25 - X0 - (SH.cols - 1) * SH.gutter) / SH.cols;
/** text heights tried, largest first: the largest that fits the sheet is used */
const T_MAX = 0.14;
const T_MIN = 3 / 32;

interface Row {
  h: number;
  draw(w: Pen, x: number, top: number): void;
}
interface Block {
  title: string;
  rows: Row[];
  /** table header, repeated where the panel continues in the next column */
  repeat: Row[];
}
interface Segment {
  sheet: number;
  col: number;
  top: number;
  bottom: number;
  title: string;
  rows: Row[];
}

function blocks(g: GeneralNotesSheet, t: number): Block[] {
  const ls = 1.5 * t;
  const pad = 0.6 * t;
  const fold = (s: string, wd: number) => wrapTo(s, wd - 2 * pad, t);
  const N = "S-ANNO-NOTE";
  const S = "S-ANNO-SCHD";
  const textRows = (s: string, after = 0.4 * t, layer = N): Row[] =>
    fold(s, CW).map((l, i, a) => ({
      h: ls + (i === a.length - 1 ? after : 0),
      draw: (w, x, top) => w.text(layer, x + pad, top - 1.15 * t, t, l),
    }));
  /** table row: cells wrapped in their columns, grid lines on the row */
  const tableRow = (cells: string[], fr: number[], header = false): Row => {
    const wd = fr.map((f) => f * CW);
    const wrapped = cells.map((c, i) => fold(c, wd[i]));
    const h = Math.max(...wrapped.map((c) => c.length)) * ls + 0.5 * t;
    return {
      h,
      draw: (w, x, top) => {
        let cx = x;
        wrapped.forEach((c, i) => {
          c.forEach((l, k) => w.text(S, cx + 0.6 * pad, top - 0.25 * t - 1.15 * t - k * ls, t, l));
          if (i) w.line(S, cx, top, cx, top - h);
          cx += wd[i];
        });
        w.line(S, x, top - h, x + CW, top - h);
        if (header) w.line(S, x, top - h + 0.03, x + CW, top - h + 0.03);
      },
    };
  };
  const spacer = (h: number): Row => ({ h, draw: () => {} });
  return g.panels.map((p): Block => {
    if (p.kind === "notes")
      return { title: p.title, rows: [spacer(pad), ...p.lines.flatMap((l) => textRows(l))], repeat: [] };
    if (p.kind === "criteria")
      return {
        title: p.title,
        repeat: [],
        rows: [
          spacer(pad),
          ...p.groups.flatMap((gr) => [
            ...fold(gr.head, CW).map((l): Row => ({
              h: ls,
              draw: (w, x, top) => {
                w.text(N, x + pad, top - 1.15 * t, t, l);
                w.line(N, x + pad, top - 1.35 * t, x + pad + arialWidth(l, t), top - 1.35 * t);
              },
            })),
            ...gr.rows.map(([a, b], i, all): Row => {
              const la = fold(a, 0.56 * CW);
              const lb = fold(b, 0.44 * CW);
              const n = Math.max(la.length, lb.length);
              return {
                h: n * ls + (i === all.length - 1 ? 0.6 * t : 0),
                draw: (w, x, top) => {
                  la.forEach((l, k) => w.text(N, x + pad + 0.15, top - 1.15 * t - k * ls, t, l));
                  lb.forEach((l, k) => w.text(N, x + 0.56 * CW, top - 1.15 * t - k * ls, t, l));
                },
              };
            }),
          ]),
          ...p.foot.flatMap((l) => textRows(l)),
        ],
      };
    const head = tableRow(p.head, p.widths, true);
    const caption = p.caption
      ? [
          {
            h: ls + 0.5 * t,
            draw: (w: Pen, x: number, top: number) => {
              w.text(S, x + CW / 2, top - (ls + 0.5 * t) / 2, t, p.caption!, { center: true });
              w.line(S, x, top - ls - 0.5 * t, x + CW, top - ls - 0.5 * t);
            },
          },
        ]
      : [];
    return {
      title: p.title,
      repeat: [...caption, head],
      rows: [
        ...caption,
        head,
        ...p.rows.map((r) => tableRow(r, p.widths)),
        ...(p.foot?.length ? [spacer(pad), ...p.foot.flatMap((l) => textRows(l))] : []),
      ],
    };
  });
}

/** Flows the panels down the columns; the drawing index sits at the top of the last column of the first sheet. */
function layout(bs: Block[], t: number): Segment[] {
  const hb = 2.4 * t;
  const pad = 0.6 * t;
  const segs: Segment[] = [];
  const sum = (rs: Row[]) => rs.reduce((a, r) => a + r.h, 0);
  const index = bs.find((b) => b.title === "DRAWING INDEX");
  let indexBottom = TOP;
  if (index) {
    const h = hb + sum(index.rows) + pad;
    segs.push({ sheet: 0, col: SH.cols - 1, top: TOP, bottom: TOP - h, title: index.title, rows: index.rows });
    indexBottom = TOP - h - SH.gap;
  }
  let col = 0;
  const colTop = (c: number) => (c === SH.cols - 1 && index ? indexBottom : TOP);
  let y = colTop(0);
  for (const b of bs) {
    if (b === index) continue;
    let seg: Segment | undefined;
    const close = () => {
      if (!seg) return;
      y -= pad;
      seg.bottom = y;
      segs.push(seg);
      seg = undefined;
    };
    let cont = false;
    // a panel starts in a column only with its first few rows (no title stranded at the foot)
    const lead = sum(b.rows.slice(0, 6));
    for (const r of b.rows) {
      const head = seg ? 0 : hb + (cont ? sum(b.repeat) : lead - r.h);
      if (y - head - r.h - pad < BOTTOM) {
        close();
        col++;
        y = colTop(col);
      }
      if (!seg) {
        // the text of a continued panel clear of its title band, as the first rows are
        const gap = cont && !b.repeat.length ? pad : 0;
        seg = {
          sheet: Math.floor(col / SH.cols),
          col: col % SH.cols,
          top: y,
          bottom: y,
          title: cont ? `${b.title} (CONT.)` : b.title,
          rows: cont ? (gap ? [{ h: gap, draw: () => {} }] : [...b.repeat]) : [],
        };
        y -= hb + gap + (cont ? sum(b.repeat) : 0);
        cont = true;
      }
      if (b.repeat.includes(r) && seg.rows.includes(r)) continue;
      seg.rows.push(r);
      y -= r.h;
    }
    close();
    y -= SH.gap;
  }
  // the last panel of each column runs to the bottom of the column: no blank space under it
  const last = new Map<string, Segment>();
  for (const s of segs) last.set(`${s.sheet}:${s.col}`, s);
  const end = Math.max(...segs.map((s) => s.sheet));
  for (const s of last.values()) if (s !== segs[segs.length - 1] || !end) s.bottom = BOTTOM;
  return segs;
}

function titleBlock(w: Pen, ox: number, info: SheetInfo, sheetNo: string, title = "GENERAL NOTES") {
  const B = "S-ANNO-TTLB";
  const issued = info.date.replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$2/$3/$1");
  const x1 = ox + SH.w - SH.m;
  const x0 = x1 - SH.tb;
  const xl = x0 + 0.1;
  const wd = SH.tb - 0.2;
  w.rect(B, ox + SH.m, SH.m, x1, SH.h - SH.m);
  w.line(B, x0, SH.m, x0, SH.h - SH.m);
  let y = SH.h - SH.m;
  const box = (h: number, label: string, fill: (top: number, bottom: number) => void) => {
    const bottom = y - h;
    if (label) w.text(B, xl, y - 0.16, H, label);
    fill(y, bottom);
    w.line(B, x0, bottom, x1, bottom);
    y = bottom;
  };
  const lines = (s: string, h: number, top: number) =>
    wrapTo(s, wd, h).forEach((l, k) => l && w.text(B, xl, top - k * 1.5 * h, h, l));
  box(0.55, "DATE ISSUED", (top) => w.text(B, x0 + SH.tb / 2, top - 0.38, 0.12, issued, { center: true }));
  box(1.55, "", (top, bottom) => {
    const cols = [0, 0.3, 0.9, 1.65, SH.tb];
    const heads = ["NO.", "DATE", "REVISION", "BY"];
    heads.forEach((s, i) => w.text(B, x0 + (cols[i] + cols[i + 1]) / 2, top - 0.12, H, s, { center: true }));
    for (let r = top - 0.24; r > bottom + 0.01; r -= 0.26) w.line(B, x0, r, x1, r);
    for (const c of cols.slice(1, -1)) w.line(B, x0 + c, top, x0 + c, bottom);
    if (info.revision && info.revision !== "0") {
      w.text(B, x0 + 0.15, top - 0.37, H, info.revision, { center: true });
      w.text(B, x0 + 0.6, top - 0.37, H, issued, { center: true });
    }
  });
  box(1.3, "PREPARED BY", (top) => lines(info.preparedBy, 0.1, top - 0.38));
  box(1.9, "PLAN CHECK / PERMIT", () => {});
  box(2.5, "ENGINEER'S STAMP", () => {});
  const rest = y - (SH.m + 2.9);
  box(rest, "", (_top, bottom) => {
    // job address and client, read from the bottom as on the issued sheets
    const xs = [xl + 0.12, xl + 0.6, xl + 1.15, xl + 1.55];
    w.text(B, xs[0], bottom + 0.2, H, "PREPARED FOR", { rot: 90 });
    w.text(B, xs[1], bottom + 0.2, 0.3, info.project || "-", { rot: 90 });
    w.text(B, xs[2], bottom + 0.2, 0.22, info.address, { rot: 90 });
    w.text(B, xs[3], bottom + 0.2, 0.12, info.client ? `CLIENT: ${info.client}` : "", { rot: 90 });
  });
  box(0.75, "SHEET TITLE", (top) => {
    const th = arialWidth(title, 0.16) <= wd ? 0.16 : 0.12;
    const ls = wrapTo(title, wd, th).slice(0, 3);
    ls.forEach((l, i) =>
      w.text(B, x0 + SH.tb / 2, top - 0.45 - (i - (ls.length - 1) / 2) * 1.35 * th, th, l, { center: true }),
    );
  });
  box(1.15, "", (top) => {
    [
      ["DATE", issued],
      ["SCALE", "AS NOTED"],
      ["DRAWN BY", info.preparedBy],
      ["JOB NO.", info.jobRef],
    ].forEach(([k, v], i) => {
      w.text(B, xl, top - 0.22 - i * 0.26, H, k);
      w.text(B, xl + 0.78, top - 0.22 - i * 0.26, H, wrapTo(v, wd - 0.78, H)[0] ?? "");
      w.line(B, xl + 0.73, top - 0.26 - i * 0.26, x1 - 0.1, top - 0.26 - i * 0.26);
    });
  });
  w.text(B, xl, y - 0.16, H, "SHEET NUMBER");
  w.text(B, x0 + SH.tb / 2, SH.m + 0.5, 0.5, sheetNo, { center: true });
}

/** S0 general notes sheet; content that does not fit one sheet at the smallest text height continues on further sheets. */
export function generalNotesDxf(g: GeneralNotesSheet, info: SheetInfo): string {
  const w = new Writer();
  drawNotesSheets(w, g, info);
  return dxfFile(w);
}

/** the panels of the notes in columns, and the sheets they take */
function notesLayout(g: GeneralNotesSheet): { t: number; segs: Segment[]; sheets: number } {
  const count = (segs: Segment[]) => Math.max(...segs.map((s) => s.sheet)) + 1;
  // the largest lettering that takes no more sheets than the smallest does
  const sheets = count(layout(blocks(g, T_MIN), T_MIN));
  let t = T_MAX;
  let segs = layout(blocks(g, t), t);
  while (t > T_MIN + 1e-9 && count(segs) > sheets) {
    t = Math.max(T_MIN, t - 0.0025);
    segs = layout(blocks(g, t), t);
  }
  return { t, segs, sheets };
}

/** draws the general notes sheet(s) from x offset 0; returns the number of sheets used */
function drawNotesSheets(w: Pen, g: GeneralNotesSheet, info: SheetInfo): number {
  const { t, segs, sheets } = notesLayout(g);
  const hb = 2.4 * t;
  for (let k = 0; k < sheets; k++) titleBlock(w, k * (SH.w + 2), info, k ? `${g.sheetNo}.${k}` : g.sheetNo);
  for (const s of segs) {
    const x = s.sheet * (SH.w + 2) + X0 + s.col * (CW + SH.gutter);
    const L = "S-ANNO-TTLB";
    w.rect(L, x, s.bottom, x + CW, s.top);
    w.line(L, x, s.top - hb, x + CW, s.top - hb);
    w.text(L, x + CW / 2, s.top - hb / 2, 1.25 * t, s.title, { center: true });
    let y = s.top - hb;
    for (const r of s.rows) {
      r.draw(w, x, y);
      y -= r.h;
    }
  }
  return sheets;
}

/** layers (colour for the plot style, linetype); every text in Arial */
const LAYERS: Array<[string, number, string]> = [
  ["S-DETL", 7, "CONTINUOUS"],
  ["S-DETL-HATC", 8, "CONTINUOUS"],
  ["S-DETL-HIDN", 8, "HIDDEN"],
  ["S-ANNO-DIMS", 2, "CONTINUOUS"],
  ["S-ANNO-TEXT", 2, "CONTINUOUS"],
  ["S-ANNO-SYMB", 7, "CONTINUOUS"],
  ["S-ANNO-TTLB", 7, "CONTINUOUS"],
  ["S-ANNO-NOTE", 2, "CONTINUOUS"],
  ["S-ANNO-SCHD", 2, "CONTINUOUS"],
  // framing plans
  ["S-GRID", 8, "CENTER"],
  ["S-FNDN", 7, "CONTINUOUS"],
  ["S-COLS", 7, "CONTINUOUS"],
  ["S-BEAM", 7, "CONTINUOUS"],
  ["S-JOIS", 8, "CONTINUOUS"],
  ["S-WALL", 7, "CONTINUOUS"],
  ["S-WALL-PATT", 8, "CONTINUOUS"],
  ["S-HIDN", 8, "HIDDEN"],
  // building sections: what is cut, what is seen behind it, the section line on plan
  ["S-SECT", 7, "CONTINUOUS"],
  ["S-SECT-BYND", 8, "CONTINUOUS"],
  ["S-SECT-LINE", 7, "CENTER"],
];
const STYLES: Array<[string, string, number]> = [
  ["STANDARD", "arial.ttf", 0],
  ["HC-NOTE", "arial.ttf", 0],
  ["HC-TITLE", "arial.ttf", 0],
];
const table = (name: string, rows: string[][]) => [
  "0",
  "TABLE",
  "2",
  name,
  "70",
  String(rows.length),
  ...rows.flat(),
  "0",
  "ENDTAB",
];
const dxfTables = () => [
  "0",
  "SECTION",
  "2",
  "TABLES",
  ...table("LTYPE", [
    ["0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0"],
    [
      "0",
      "LTYPE",
      "2",
      "HIDDEN",
      "70",
      "0",
      "3",
      "Hidden __ __ __",
      "72",
      "65",
      "73",
      "2",
      "40",
      "0.375",
      "49",
      "0.25",
      "49",
      "-0.125",
    ],
    [
      "0",
      "LTYPE",
      "2",
      "CENTER",
      "70",
      "0",
      "3",
      "Center ____ _ ____ _",
      "72",
      "65",
      "73",
      "4",
      "40",
      "1.0",
      "49",
      "0.5",
      "49",
      "-0.125",
      "49",
      "0.25",
      "49",
      "-0.125",
    ],
  ]),
  ...table(
    "LAYER",
    [["0", 7, "CONTINUOUS"] as [string, number, string], ...LAYERS].map(([n, c, lt]) => [
      "0",
      "LAYER",
      "2",
      n,
      "70",
      "0",
      "62",
      String(c),
      "6",
      lt,
    ]),
  ),
  ...table(
    "STYLE",
    STYLES.map(([n, f, ob]) => [
      "0",
      "STYLE",
      "2",
      n,
      "70",
      "0",
      "40",
      "0.0",
      "41",
      "1.0",
      "50",
      String(ob),
      "71",
      "0",
      "42",
      "0.1",
      "3",
      f,
      "4",
      "",
    ]),
  ),
  "0",
  "ENDSEC",
];

const dxfFile = (w: Writer) =>
  [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$ACADVER",
    "1",
    "AC1009",
    "0",
    "ENDSEC",
    ...dxfTables(),
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    ...w.out,
    "0",
    "ENDSEC",
    "0",
    "EOF",
    "",
  ].join("\n");

/* ---------------------------------------------------------------- details sheets */

/** standard architectural scales, paper inches per foot */
const SCALES: Array<[number, string]> = [
  [3, '3" = 1\'-0"'],
  [1.5, '1-1/2" = 1\'-0"'],
  [1, '1" = 1\'-0"'],
  [0.75, '3/4" = 1\'-0"'],
  [0.5, '1/2" = 1\'-0"'],
  [0.375, '3/8" = 1\'-0"'],
  [0.25, '1/4" = 1\'-0"'],
  [0.1875, '3/16" = 1\'-0"'],
  [0.125, '1/8" = 1\'-0"'],
];
const GRID = { cols: 3, rows: 3, band: 0.6 };

function extent(ps: Prim[]): [number, number, number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  const pts = (...q: Array<[number, number]>) => q.forEach(([x, y]) => (xs.push(x), ys.push(y)));
  for (const p of ps) {
    if (p.t === "line") pts(p.a, p.b);
    else if (p.t === "dim") {
      const L = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) || 1;
      const n = [(p.a[1] - p.b[1]) / L, (p.b[0] - p.a[0]) / L];
      for (const q of [p.a, p.b]) pts(q, [q[0] + n[0] * p.off, q[1] + n[1] * p.off]);
    } else if (p.t === "circle") pts([p.c[0] - p.r, p.c[1] - p.r], [p.c[0] + p.r, p.c[1] + p.r]);
    else if (p.t === "earth") pts([p.x1, p.y - 2], [p.x2, p.y]);
    else pts([p.x, p.y], [p.x + p.w, p.y + p.h]);
  }
  return [minOf(xs), minOf(ys), maxOf(xs), maxOf(ys)];
}

/**
 * the engineer's title format: title over a line running to the numbered circle, scale under the
 * line. Up to three marks are named in the title (as in "HOLDOWN (HD1) AT F1 FOOTING"); a longer
 * list goes under the line, after the scale.
 */
function titleStrip(w: Pen, d: Detail, num: number, scale: string, cx: number, cy: number, bw: number) {
  const S = "S-ANNO-SYMB";
  const r = 0.15;
  const bx = cx + bw - 0.4;
  const ly = cy + 0.3;
  const avail = bx - r - cx - 0.45;
  let th = 0.16;
  const marks = markRanges(d.marks);
  const inTitle = marks.length > 0 && marks.length <= 3;
  const title = inTitle ? `${d.title} (${marks.join(", ")})` : d.title;
  let ls = wrapTo(title, avail, th);
  while (ls.length > 2 && th > 0.12) ls = wrapTo(title, avail, (th -= 0.01));
  ls.forEach((l, i) => w.text(S, cx + 0.25, ly + 0.05 + (ls.length - 1 - i) * 1.4 * th, th, l, { style: "HC-TITLE" }));
  w.line(S, cx + 0.25, ly, bx - r, ly);
  w.circle(S, bx, ly, r);
  w.text(S, bx, ly, 0.13, String(num), { center: true, style: "HC-TITLE" });
  const at = `SCALE: ${scale}`;
  w.text(S, cx + 0.25, ly - 0.15, H, at);
  if (marks.length && !inTitle) {
    const x = cx + 0.25 + arialWidth(at, H) + 0.25;
    const all = wrapTo(`AT: ${marks.join(", ")}`, bx - r - x, H);
    w.text(S, x, ly - 0.15, H, all.length > 1 ? `${all[0]} AND OTHERS PER SCHEDULE` : all[0]);
  }
}

/** cells for the large library details (columns, rows); others are sized from their note height */
const SPANS: Record<string, [number, number]> = {
  "shear-wall-section": [2, 2],
  "opening-framing": [2, 2],
};

interface Template {
  w: number;
  h: number;
  lines: number[][];
  hatch: number[][];
  tris: number[][];
  circles: number[][];
  blocks: Array<{ x: number; y: number; h: number; rot: number; ha: number; ls: number; lines: string[] }>;
}

/** moves of a note off a line, in text heights, the shortest first */
const STEPS = Array.from({ length: 17 * 17 }, (_, i) => [(i % 17) / 2 - 4, Math.floor(i / 17) / 2 - 4]).sort(
  (a, b) => Math.hypot(...a) - Math.hypot(...b),
);

/** one of the engineer's library details, fitted to the area, with the calculated notes swapped in */
function drawTemplate(w: Pen, tpl: NonNullable<Detail["tpl"]>, x: number, y: number, aw: number, ah: number) {
  const t = (TEMPLATES as unknown as Record<string, Template>)[tpl.id];
  if (!t) throw new Error(`Detail template ${tpl.id} is missing`);
  const k = Math.min(aw / t.w, ah / t.h);
  const ox = x + (aw - t.w * k) / 2;
  const oy = y + (ah - t.h * k) / 2;
  const P = (px: number, py: number): [number, number] => [ox + px * k, oy + py * k];
  for (const [a, b, c, d] of t.lines) w.line("S-DETL", ...P(a, b), ...P(c, d));
  for (const [a, b, c, d] of t.hatch) w.line("S-DETL-HATC", ...P(a, b), ...P(c, d));
  for (const q of t.tris) w.solid("S-DETL", [P(q[0], q[1]), P(q[2], q[3]), P(q[4], q[5])]);
  for (const [cx, cy, r] of t.circles) w.circle("S-DETL", ...P(cx, cy), r * k);
  const rules = tpl.text.map(
    ([key, v]) => [key.startsWith("#") ? Number(key.slice(1)) : new RegExp(key, "i"), v] as const,
  );
  interface Row {
    t: string;
    x: number;
    /** baseline in the library */
    y: number;
  }
  interface Para {
    rows: Row[];
    /** calculated: wrapped as one text; else the rows as drawn */
    text?: string;
    width: number;
    ha: number;
    /** library height, right end */
    base: number;
    right: number;
    pitch: number;
  }
  const lettering = (base: number) => Math.min(1 / 8, Math.max(H, base));
  const put = (t: string, px: number, py: number, h: number, ha: number, rot = 0) =>
    w.text("S-ANNO-TEXT", px, py, h, t, { ha, rot, style: "HC-NOTE" });
  const paras: Para[] = [];
  const numbers: Row[] = [];
  for (const [bi, b] of t.blocks.entries()) {
    const hit = rules.find(([key]) => (typeof key === "number" ? key === bi : key.test(b.lines.join(" "))));
    if ((hit && !hit[1]) || !b.lines.length) continue;
    const base = b.h * k;
    const h = lettering(base);
    const own = Math.max(...b.lines.map((l) => arialWidth(l, base)));
    const [px, py] = P(b.x, b.y);
    if (b.rot) {
      const rad = (b.rot * Math.PI) / 180;
      (hit ? wrapTo(hit[1], Math.max(1, own), h) : b.lines).forEach((l, i) =>
        put(l, px + Math.sin(rad) * i * 1.6 * h, py - Math.cos(rad) * i * 1.6 * h, h, b.ha, b.rot),
      );
      continue;
    }
    // the number of a note in a list goes with the row it stands before
    if (/^\d+(\.\d+)*[.)][-.]*$/.test(b.lines[0]) && b.lines.length === 1) {
      numbers.push({ t: b.lines[0], x: px, y: py });
      continue;
    }
    const left = px - (b.ha === 1 ? own / 2 : b.ha === 2 ? own : 0);
    const rows = b.lines.map((l, i) => ({ t: l, x: px, y: py - i * b.ls * k }));
    // rows of one note drawn as texts of their own come together again
    const under = paras.filter((q) => {
      const gap = q.rows[q.rows.length - 1].y - py;
      const over = left < q.right && left + own > Math.min(...q.rows.map((r) => r.x));
      const words = b.lines.length === 1 && /[A-Z]/i.test(b.lines[0]);
      return words && over && q.ha === b.ha && gap > 0.8 * base && gap < 1.8 * base && Math.abs(q.base - base) < 0.01;
    });
    const last = under.sort((p, q) => Math.abs(p.rows[0].x - px) - Math.abs(q.rows[0].x - px))[0];
    if (last) {
      if (hit || last.text !== undefined)
        last.text = [last.text ?? last.rows.map((r) => r.t).join(" "), hit ? hit[1] : b.lines.join(" ")].join(" ");
      last.rows.push(...rows);
      last.width = Math.max(last.width, own);
      last.right = Math.max(last.right, left + own);
    } else
      paras.push({
        rows,
        text: hit?.[1],
        width: Math.max(hit ? 0.75 : 0, own),
        ha: b.ha,
        base,
        right: left + own,
        pitch: Math.max(1.6 * h, b.lines.length > 1 ? b.ls * k : 0),
      });
  }
  /** a note where the library has it */
  const drawn = (q: Para) => [
    Math.min(...q.rows.map((r) => r.x)) - (q.ha === 1 ? q.width / 2 : q.ha === 2 ? q.width : 0),
    q.rows[q.rows.length - 1].y,
    q.right,
    q.rows[0].y + q.base,
  ];
  // from the top down; a note that grew pushes the ones under it
  const set: [number, number, number, number][] = [];
  const ink = t.lines.map(([a, b, c, d]) => [P(a, b), P(c, d)] as const);
  for (const q of paras.sort((a, b) => b.rows[0].y - a.rows[0].y)) {
    const h = lettering(q.base);
    const x0 = Math.min(...q.rows.map((r) => r.x));
    const rows: Omit<Row, "y">[] =
      q.text === undefined
        ? q.rows
        : q.text.split("\n").flatMap((l) => wrapTo(l, (q.width * h) / q.base, h).map((s) => ({ t: s, x: x0 })));
    const ends = rows.map((r) => {
      const wide = arialWidth(r.t, h);
      const from = r.x - (q.ha === 1 ? wide / 2 : q.ha === 2 ? wide : 0);
      return [from, from + wide];
    });
    const [left, right] = [Math.min(...ends.map((e) => e[0])), Math.max(...ends.map((e) => e[1]))];
    const tall = (rows.length - 1) * q.pitch + h;
    let top = q.rows[0].y + h;
    for (const [a, lo, b, hi] of [...set].sort((m, n) => n[3] - m[3]))
      if (left < b && right > a && top > lo - 0.05 && top - tall < hi) top = lo - 0.05;
    // a row on a line of the drawing: the note goes to the nearest clear place, if there is one close by
    const [dx, dy] = STEPS.map((s) => [s[0] * h, s[1] * h]).find(([dx, dy]) => {
      const free = (o: number[]) =>
        left + dx >= o[2] || right + dx <= o[0] || top + dy <= o[1] || top - tall + dy >= o[3];
      return (
        ((!dx && !dy) || [...set, ...paras.filter((o) => o !== q).map(drawn)].every(free)) &&
        ends.every(([x0, x1], i) => {
          const y = top - h - i * q.pitch + dy;
          // clear by a third of the text height where it moves to
          const m = (dx || dy ? -0.33 : 0.12) * h;
          return !ink.some(([a, b]) => segBox(a, b, [x0 + dx + m, y + m, x1 + dx - m, y + h - m]));
        })
      );
    }) ?? [0, 0];
    top += dy;
    set.push([left + dx, top - tall, right + dx, top]);
    rows.forEach((r, i) => put(r.t, r.x + dx, top - h - i * q.pitch, h, q.ha));
    q.rows.forEach((r, i) => {
      const at = numbers.findIndex((m) => Math.abs(m.y - r.y) < 0.6 * q.base && m.x < r.x && r.x - m.x < 9 * q.base);
      if (at < 0) return;
      const [m] = numbers.splice(at, 1);
      put(m.t, m.x + dx, top - h - Math.min(i, rows.length - 1) * q.pitch, h, 0);
    });
  }
  for (const m of numbers) put(m.t, m.x, m.y, H, 0);
}

/**
 * One detail in the cell with lower-left (cx, cy), drawn like the engineer's issued detail sheets:
 * plain concrete outline with solid bar dots, soil-block patches at grade, slanted capital
 * callouts on both sides with arrow leaders, "*" footnotes, circled number and large title.
 */
function drawDetail(w: Pen, d: Detail, num: number, cx: number, cy: number, bw: number, bh: number) {
  const T = "S-ANNO-TEXT";
  const NOTE = { style: "HC-NOTE" };
  const band = GRID.band;
  if (d.tpl) {
    titleStrip(w, d, num, "N.T.S.", cx, cy, bw);
    drawTemplate(w, d.tpl, cx + 0.1, cy + band, bw - 0.2, bh - band - 0.1);
    return;
  }
  // drawing area in the middle, room for the callouts left and right
  const colW = Math.min(2.4, bw * 0.24);
  const aw = bw - 2 * colW;
  const foot = (d.foot ?? []).flatMap((f) => wrapTo(`* ${f}`, bw - 0.4, H));
  const ay = cy + band + 0.15 + foot.length * PITCH;
  const ah = cy + bh - 0.45 - ay;
  foot.forEach((l, i) => w.text(T, cx + 0.2, cy + band + 0.12 + (foot.length - 1 - i) * PITCH, H, l, NOTE));
  const [x0, y0, x1, y1] = extent(d.prims);
  const pad = 1.5;
  const first = SCALES.findIndex(([s]) => ((x1 - x0 + 2 * pad) * s) / 12 <= aw && ((y1 - y0 + 2 * pad) * s) / 12 <= ah);
  /** the drawing and its notes at a scale; the notes that found no clear place */
  const draw = (pen: Pen, spf: number) => {
    const rec = new Recorder(pen);
    const k = spf / 12;
    const ox = cx + bw / 2 - ((x0 + x1) / 2) * k;
    const oy = ay + ah / 2 - ((y0 + y1) / 2) * k;
    drawPrims(rec, pen, d.prims, k, (x, y) => [ox + x * k, oy + y * k]);
    const asks = d.notes.map((n) => ({
      lines: wrapTo(n.text, 2.1, H),
      tips: [{ at: [ox + n.at[0] * k, oy + n.at[1] * k] as [number, number] }],
    }));
    return placeNotes(rec, [cx + 0.1, ay, cx + bw - 0.1, cy + bh - 0.1], asks, T);
  };
  // a scale smaller where the notes would crowd the drawing
  const tries = SCALES.slice(first < 0 ? SCALES.length - 1 : first).slice(0, 4);
  let best = tries[0];
  let missed = Infinity;
  for (const t of tries) {
    const n = draw(new Writer(), t[0]).length;
    if (n < missed) [best, missed] = [t, n];
    if (!n) break;
  }
  const [spf, label] = best;
  titleStrip(w, d, num, d.nts ? "N.T.S." : label, cx, cy, bw);
  // shortcut: a note without a clear place goes in the top left corner, with its mark on the drawing
  draw(w, spf).forEach((n, i) =>
    n.lines.forEach((l, j) => w.text(T, cx + 0.2, cy + bh - 0.25 - (i * 4 + j) * PITCH, H, l, NOTE)),
  );
}

/** the drawing of a generated detail: lines to rec (its notes keep clear of them), hatching straight to the pen */
function drawPrims(rec: Recorder, pen: Pen, prims: Prim[], k: number, P: (x: number, y: number) => [number, number]) {
  const O = "S-DETL";
  const HT = "S-DETL-HATC";
  const seg = (layer: string, a: [number, number], b: [number, number]) => rec.line(layer, a[0], a[1], b[0], b[1]);
  const box = (x: number, y: number, ww: number, hh: number) => {
    const [a, b] = [P(x, y), P(x + ww, y + hh)];
    rec.rect(O, a[0], a[1], b[0], b[1]);
    return [a, b] as const;
  };
  const rnd = random();
  for (const p of prims) {
    if (p.t === "line") seg(p.hidden ? "S-DETL-HIDN" : O, P(...p.a), P(...p.b));
    else if (p.t === "rect") box(p.x, p.y, p.w, p.h);
    else if (p.t === "conc") {
      const [a, b] = box(p.x, p.y, p.w, p.h);
      rec.filled.push([a[0], a[1], b[0], b[1]]);
      stipple(pen, HT, a, b, rnd);
    } else if (p.t === "wood") {
      const [a, b] = box(p.x, p.y, p.w, p.h);
      seg(O, a, b);
      seg(O, [a[0], b[1]], [b[0], a[1]]);
    } else if (p.t === "earth") {
      // grade line with a cross-hatched band of earth below it
      const [a, b] = [P(p.x1, p.y), P(p.x2, p.y)];
      seg(O, a, b);
      rec.filled.push([a[0], a[1] - 0.12, b[0], a[1]]);
      earthBand(pen, HT, a[0], b[0], a[1]);
    } else if (p.t === "circle") {
      const c = P(...p.c);
      const r = p.r * k;
      if (p.r <= 0.5) {
        // reinforcing bar / nail: solid dot
        const q = Math.max(0.018, r);
        rec.solid(O, [
          [c[0] - q, c[1] - q],
          [c[0] + q, c[1] - q],
          [c[0] + q, c[1] + q],
          [c[0] - q, c[1] + q],
        ]);
      } else rec.circle(O, c[0], c[1], r);
    }
  }
  for (const p of prims) if (p.t === "dim") drawDim(rec, P(...p.a), P(...p.b), p.off * k, p.text);
}

/** a dimension from a to b, `off` to its left; the text in the middle over the line, or past an end where it is too long */
function drawDim(rec: Recorder, a: [number, number], b: [number, number], off: number, text: string) {
  const D = "S-ANNO-DIMS";
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 0.05) return;
  const u: [number, number] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const n: [number, number] = [-u[1], u[0]];
  const sg = Math.sign(off || 1);
  const at = (q: [number, number], s: number, t = 0): [number, number] => [
    q[0] + n[0] * s * sg + u[0] * t,
    q[1] + n[1] * s * sg + u[1] * t,
  ];
  const line = (p: [number, number], q: [number, number]) => rec.line(D, p[0], p[1], q[0], q[1]);
  const half = arialWidth(text, H) / 2;
  let ang = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  if (ang > 90.1 || ang <= -89.9) ang += 180;
  const rot = ((ang % 360) + 360) % 360;
  const turned = Math.abs(u[1]) > Math.abs(u[0]);
  const spot = (o: number) => {
    const over = o + 0.1;
    const past = len / 2 + half + 0.1;
    // along the line: the middle, past the far end, past the near end
    const all = [len / 2, len / 2 + past, len / 2 - past].slice(2 * half > len - 0.08 ? 1 : 0);
    const free = all.find((t) => {
      const c = at(a, over, t);
      const [hw, hh] = turned ? [H / 2, half] : [half, H / 2];
      return rec.free([c[0] - hw - 0.03, c[1] - hh - 0.03, c[0] + hw + 0.03, c[1] + hh + 0.03]);
    });
    return free === undefined ? undefined : { o, c: at(a, over, free), t: free };
  };
  const o0 = Math.max(0.2, Math.abs(off));
  // a short vertical one, alone or in a chain: its text level beside the line
  const beside = turned && 2 * half > len - 0.08 && len > H + 0.03 ? at(a, o0 + 0.06 + half, len / 2) : undefined;
  if (beside && rec.free([beside[0] - half - 0.02, beside[1] - H / 2, beside[0] + half + 0.02, beside[1] + H / 2])) {
    for (const q of [a, b]) line(at(q, 0.04), at(q, o0 + 0.04));
    line(at(a, o0), at(b, o0));
    for (const q of [at(a, o0), at(b, o0)]) line([q[0] - 0.04, q[1] - 0.04], [q[0] + 0.04, q[1] + 0.04]);
    rec.text(D, beside[0], beside[1], H, text, { center: true, style: "HC-NOTE" });
    return;
  }
  const got = [0, 0.15, 0.3, 0.45, 0.6].map((x) => spot(o0 + x)).find(Boolean) ?? {
    o: o0,
    c: at(a, o0 + 0.1, len / 2),
    t: len / 2,
  };
  for (const q of [a, b]) line(at(q, 0.04), at(q, got.o + 0.06));
  line(at(a, got.o), at(b, got.o));
  if (got.t > len) line(at(b, got.o), at(a, got.o, got.t + half));
  if (got.t < 0) line(at(a, got.o), at(a, got.o, got.t - half));
  for (const q of [at(a, got.o), at(b, got.o)])
    line(
      [q[0] - 0.04 * (u[0] + n[0]), q[1] - 0.04 * (u[1] + n[1])],
      [q[0] + 0.04 * (u[0] + n[0]), q[1] + 0.04 * (u[1] + n[1])],
    );
  rec.text(D, got.c[0], got.c[1], H, text, { rot, center: true, style: "HC-NOTE" });
}

/** cells (columns, rows) a detail needs: a library detail with notes too small in one cell takes two */
function spanOf(d: Detail, bw: number, bh: number): [number, number] {
  if (!d.tpl) return [1, 1];
  if (SPANS[d.tpl.id]) return SPANS[d.tpl.id];
  const t = (TEMPLATES as unknown as Record<string, Template>)[d.tpl.id];
  const hs = t.blocks.map((b) => b.h).sort((a, b) => a - b);
  const kNeed = 0.09 / (hs[Math.floor(hs.length / 4)] ?? 3);
  const cols = Math.min(2, Math.ceil((t.w * kNeed + 0.2) / bw));
  const rows = Math.min(2, Math.ceil((t.h * kNeed + GRID.band + 0.1) / bh));
  return [Math.max(1, cols), Math.max(1, rows)];
}

type DItem = { d: Detail; row: number; col: number; c: number; r: number };
export interface DetailSheet {
  title: string;
  cols: number;
  rows: number;
  used: boolean[][];
  /** in reading order: the detail number on the sheet is the position + 1 */
  items: DItem[];
}
const DX1 = SH.w - SH.m - SH.tb - 0.25;

/**
 * Details sheets: one group of sheets per kind of detail, in the engineer's order. A group takes as few sheets as
 * the largest grid needs, on the smallest grid that still does it (larger boxes), the last sheet again on the
 * smallest that holds what is left; the boxes of a row that is not full share its width.
 */
export function planDetailSheets(details: Detail[]): DetailSheet[] {
  const blank = (title: string, cols: number, rows: number): DetailSheet => ({
    title,
    cols,
    rows,
    used: Array.from({ length: rows }, () => Array<boolean>(cols).fill(false)),
    items: [],
  });
  /** packs the group row by row; spanning details take 2 cells; false when it needs more than maxSheets */
  const pack = (list: DetailSheet[], group: Detail[], title: string, cols: number, rows: number, maxSheets: number) => {
    const cw = (DX1 - X0) / cols;
    const ch = (TOP - BOTTOM) / rows;
    for (const d of group) {
      const [c0, r0] = spanOf(d, cw, ch);
      const c = Math.min(c0, cols);
      const r = Math.min(r0, rows);
      let done = false;
      for (let k = 0; !done; k++) {
        if (k >= maxSheets) return false;
        const sh = (list[k] ??= blank(title, cols, rows));
        for (let row = 0; row + r <= rows && !done; row++)
          for (let col = 0; col + c <= cols && !done; col++) {
            let free = true;
            for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) free &&= !sh.used[row + i][col + j];
            if (!free) continue;
            for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) sh.used[row + i][col + j] = true;
            sh.items.push({ d, row, col, c, r });
            done = true;
          }
      }
    }
    return true;
  };
  const sheets: DetailSheet[] = [];
  const GRIDS: [number, number][] = [
    [2, 2],
    [3, 2],
    [GRID.cols, GRID.rows],
    [4, 3],
  ];
  for (const cat of Object.keys(DETAIL_SHEETS) as DetailCat[]) {
    const group = details.filter((d) => (d.cat ?? "wall") === cat);
    if (!group.length) continue;
    const on = ([cols, rows]: [number, number], list: Detail[], max: number) => {
      const got: DetailSheet[] = [];
      return pack(got, list, DETAIL_SHEETS[cat], cols, rows, max) ? got : undefined;
    };
    const first = (list: Detail[], max: number) => GRIDS.map((g) => on(g, list, max)).find(Boolean)!;
    const placed = first(group, on(GRIDS[GRIDS.length - 1], group, Infinity)!.length);
    if (placed.length > 1)
      placed.push(
        ...first(
          placed.pop()!.items.map((x) => x.d),
          1,
        ),
      );
    sheets.push(...placed);
  }
  for (const sh of sheets) {
    // boxes of one size: as many in each row, one more in the first rows
    const n = sh.items.length;
    if (sh.items.every((x) => x.c * x.r === 1)) {
      let k = 0;
      sh.used.forEach((cells, row) => {
        const m = Math.ceil((n - k) / (sh.rows - row));
        cells.forEach((_, col) => (cells[col] = col < m));
        for (let col = 0; col < m; col++) Object.assign(sh.items[k++], { row, col });
      });
    }
    sh.used.forEach((cells, row) => {
      const here = sh.items.filter((x) => x.row <= row && row < x.row + x.r);
      const n = cells.filter(Boolean).length;
      if (n === sh.cols || !n || here.some((x) => x.r > 1)) return;
      const wider = Math.min(2, sh.cols / n);
      let col = 0;
      for (const x of here.sort((p, q) => p.col - q.col)) {
        x.col = col;
        x.c *= wider;
        col += x.c;
      }
      if (col > sh.cols - 0.01) cells.fill(true);
    });
    // boxes beside a tall one grow over what is left, to the right, then down
    const free = (row: number, col: number, r: number, c: number) =>
      sh.used.slice(row, row + r).every((cells) => cells.slice(col, col + c).every((x) => !x));
    for (const x of sh.items) {
      if (x.c % 1 || x.col % 1) continue;
      const take = (row: number, col: number, r: number, c: number) => {
        for (let i = 0; i < r; i++) sh.used[row + i].fill(true, col, col + c);
      };
      while (x.col + x.c < sh.cols && free(x.row, x.col + x.c, x.r, 1)) take(x.row, x.col + x.c++, x.r, 1);
      while (x.row + x.r < sh.rows && free(x.row + x.r, x.col, 1, x.c)) take(x.row + x.r++, x.col, 1, x.c);
    }
  }
  // details are numbered in reading order
  for (const sh of sheets) sh.items.sort((a, b) => a.row - b.row || a.col - b.col);
  return sheets;
}

/** draws the planned details sheets, sheet k at x offset (first + k) sheets, numbered numbers[k] */
function drawDetailSheets(w: Pen, sheets: DetailSheet[], info: SheetInfo, numbers: string[], first = 0) {
  sheets.forEach((sh, k) => {
    const ox = (first + k) * (SH.w + 2);
    const bw = (DX1 - X0) / sh.cols;
    const bh = (TOP - BOTTOM) / sh.rows;
    titleBlock(w, ox, info, numbers[k], sh.title);
    const cellBox = (col: number, row: number, c: number, r: number) => {
      const xa = ox + X0 + col * bw;
      const ya = TOP - (row + r) * bh;
      const pts: Array<[number, number]> = [
        [xa, ya],
        [xa + c * bw, ya],
        [xa + c * bw, ya + r * bh],
        [xa, ya + r * bh],
        [xa, ya],
      ];
      w.pline("S-ANNO-TTLB", pts, 0.025);
    };
    for (const p of sh.items) cellBox(p.col, p.row, p.c, p.r);
    for (let row = 0; row < sh.rows; row++)
      for (let col = 0; col < sh.cols; col++) if (!sh.used[row]?.[col]) cellBox(col, row, 1, 1);
    sh.items.forEach((p, i) =>
      drawDetail(w, p.d, i + 1, ox + X0 + p.col * bw, TOP - (p.row + p.r) * bh, p.c * bw, p.r * bh),
    );
  });
}

/** Details sheets alone, numbered on from sheetNo (SD-1, SD-2 …). */
export function detailsDxf(details: Detail[], info: SheetInfo, sheetNo: string): string {
  const w = new Writer();
  const sheets = planDetailSheets(details);
  if (!sheets.length) sheets.push({ title: "DETAILS", cols: GRID.cols, rows: GRID.rows, used: [], items: [] });
  drawDetailSheets(
    w,
    sheets,
    info,
    sheets.map((_, k) => nextSheetNo(sheetNo, k)),
  );
  return dxfFile(w);
}

/* ---------------------------------------------------------------- permit set */

/** sheet number k sheets after no, in its own format: S-3 → S-4, S3.0 → S4.0, S3 → S4 */
export function nextSheetNo(no: string, k = 1): string {
  const m = /^(.*?)(\d+)(\.0)?$/.exec(no);
  return m ? `${m[1]}${Number(m[2]) + k}${m[3] ?? ""}` : k ? `${no}.${k}` : no;
}

export interface SetSheet {
  number: string;
  title: string;
  /** plan: drawn by the engineer; framing: plan or building sections drawn from the 3D model; the others are generated */
  kind: "notes" | "plan" | "framing" | "details" | "schedules";
}

/**
 * The drawing set in order: general notes, the plan sheets the engineer lists in the drawing index,
 * the framing plans drawn from the 3D model, the details sheets, the schedule sheets. Generated sheets
 * are numbered on from the last plan sheet in its own format; index rows for details / schedules
 * sheets typed by hand are replaced, and a plan sheet in the index with the title of a framing plan
 * becomes that framing plan (it keeps its number).
 */
export function sheetSet(
  p: Project,
  detailTitles: string[],
  scheduleSheets: number,
  planTitles: string[] = [],
): SetSheet[] {
  const list = (p.drawingIndex ?? []).filter((s) => s.number.trim());
  const isNotes = (t: string) => /general notes/i.test(t);
  const generated = (t: string) => /detail|schedule/i.test(t) && !/plan/i.test(t);
  const plans = list.filter((s) => !isNotes(s.title) && !generated(s.title));
  const first = list.find((s) => isNotes(s.title));
  const m = plans[0] && /^(.*?)(\d+)(\.0)?$/.exec(plans[0].number);
  const notes: SetSheet = {
    number: first?.number ?? (m ? `${m[1]}0${m[3] ?? ""}` : "S-0"),
    title: first?.title || "GENERAL NOTES AND SPECIFICATIONS",
    kind: "notes",
  };
  const norm = (t: string) => t.trim().toUpperCase();
  const left = planTitles.map(norm);
  const out: SetSheet[] = [
    notes,
    ...plans.map((s) => {
      const i = left.indexOf(norm(s.title));
      if (i < 0) return { ...s, kind: "plan" as const };
      left.splice(i, 1);
      return { ...s, title: norm(s.title), kind: "framing" as const };
    }),
  ];
  const add = (title: string, kind: SetSheet["kind"]) =>
    out.push({ number: nextSheetNo(out[out.length - 1].number), title, kind });
  for (const t of left) add(t, "framing");
  for (const t of detailTitles) add(t, "details");
  for (let k = 0; k < scheduleSheets; k++) add("STRUCTURAL SCHEDULES", "schedules");
  return out.map((s) => ({ ...s, number: s.number.toUpperCase(), title: s.title.toUpperCase() }));
}

/** mark → "2/S-6" (several details: "1, 3/S-5; 2/S-6") for the detail columns of the schedules */
export function detailRefs(sheets: DetailSheet[], numbers: string[]): Map<string, string> {
  const by = new Map<string, Map<string, number[]>>();
  sheets.forEach((sh, k) =>
    sh.items.forEach((it, i) => {
      for (const mark of it.d.marks) {
        const m = by.get(mark) ?? new Map<string, number[]>();
        m.set(numbers[k], [...(m.get(numbers[k]) ?? []), i + 1]);
        by.set(mark, m);
      }
    }),
  );
  return new Map([...by].map(([mark, m]) => [mark, [...m].map(([no, ns]) => `${ns.join(", ")}/${no}`).join("; ")]));
}

/** design ratios and results stay in the calculations: a drawing's schedule is what gets built */
const CALC_COLUMNS = /^(Gov\. D\/C|Max D\/C|Combined|Result)$/i;

/**
 * The package's schedules for the drawings: without the calculation columns, with a DETAIL column where the marks
 * of the first column are detailed, or the calculations or supported members of a connection
 */
export function withDetailColumn(tables: DxfTable[], refs: Map<string, string>): DxfTable[] {
  const of = (cell: string) => [
    ...new Set(
      cell
        .split(/[,;]\s*/)
        .map((m) => refs.get(m.trim().split(" TO ")[0]))
        .filter((x): x is string => !!x),
    ),
  ];
  return tables.map((t0) => {
    const keep = t0.head.flatMap((h, i) => (CALC_COLUMNS.test(h) ? [] : [i]));
    const t = { ...t0, head: keep.map((i) => t0.head[i]), rows: t0.rows.map((r) => keep.map((i) => r[i] ?? "")) };
    if (t.head.includes("DETAIL")) return t;
    const by = [0, t.head.indexOf("Calculation"), t.head.indexOf("Supported")].filter((i) => i >= 0);
    const col = t.rows.map((r) => by.map((i) => of(r[i] ?? "").join("; ")).find(Boolean) ?? "");
    return col.some(Boolean)
      ? { ...t, head: [...t.head, "DETAIL"], rows: t.rows.map((r, i) => [...r, col[i] || "-"]) }
      : t;
  });
}

/** schedule text on the schedule sheets, in */
const SCHD = 1 / 8;

/**
 * The schedule tables packed on ARCH D sheets, each at the first place it fits, column by column; a table taller than
 * the space left goes on in the next column
 */
function drawScheduleSheets(w: Pen, tables: DxfTable[], info: SheetInfo, numbers: string[] | undefined, first = 0) {
  const width = DX1 - X0;
  const height = TOP - BOTTOM - 0.3;
  const GAP = 0.45;
  type Box = { x: number; y: number; w: number; h: number };
  const sheets: Box[][] = [];
  const place: Array<{ t: DxfTable; max: number; sheet: number; x: number; y: number }> = [];
  /** the first free place of a sheet for a table this wide and high: leftmost, then highest */
  const free = (on: Box[], tw: number, th: number) => {
    const xs = [0, ...on.map((b) => b.x + b.w + GAP)].sort((a, b) => a - b);
    const ys = [0, ...on.map((b) => b.y + b.h + GAP)].sort((a, b) => a - b);
    for (const x of xs)
      for (const y of ys)
        if (
          x + tw <= width + 1e-6 &&
          y + th <= height + 1e-6 &&
          on.every(
            (b) =>
              x + tw + GAP <= b.x + 1e-6 ||
              b.x + b.w + GAP <= x + 1e-6 ||
              b.y + b.h + GAP <= y + 1e-6 ||
              y + th + GAP <= b.y + 1e-6,
          )
        )
          return { x, y };
    return undefined;
  };
  for (const raw of tables) {
    const t0: DxfTable = { title: up(raw.title), head: raw.head.map(up), rows: raw.rows.map((r) => r.map(up)) };
    // wrap harder until the table is no wider than the sheet
    let max = MAX_CHARS;
    while (max > 8 && measureTable(t0, max, SCHD).width > width) max -= 2;
    let rest: DxfTable | undefined = t0;
    while (rest) {
      const m = measureTable(rest, max, SCHD);
      const put = (t: DxfTable, th: number, sheet: number, at: { x: number; y: number }) => {
        (sheets[sheet] ??= []).push({ ...at, w: m.width, h: th });
        place.push({ t, max, sheet, ...at });
      };
      const whole = sheets.findIndex((on) => free(on, m.width, m.height));
      if (whole >= 0 || m.height <= height) {
        const k = whole >= 0 ? whole : sheets.length;
        put(rest, m.height, k, free(sheets[k] ?? [], m.width, m.height)!);
        break;
      }
      // taller than a sheet: as many rows as a new column takes, at least one so a tall row cannot stall the flow
      let used = m.heights[0];
      let n = 0;
      while (n < rest.rows.length && used + m.heights[n + 1] <= height) used += m.heights[++n];
      n = Math.max(1, n);
      const k = sheets.findIndex((on) => free(on, m.width, used));
      const sheet = k >= 0 ? k : sheets.length;
      put(
        { ...rest, rows: rest.rows.slice(0, n) },
        used,
        sheet,
        free(sheets[sheet] ?? [], m.width, used) ?? { x: 0, y: 0 },
      );
      rest =
        n < rest.rows.length
          ? { ...rest, title: `${t0.title.replace(/ \(CONT\.\)$/, "")} (CONT.)`, rows: rest.rows.slice(n) }
          : undefined;
    }
  }
  if (numbers) {
    sheets.forEach((_, k) => titleBlock(w, (first + k) * (SH.w + 2), info, numbers[k], "STRUCTURAL SCHEDULES"));
    for (const q of place) drawTable(w, q.t, (first + q.sheet) * (SH.w + 2) + X0 + q.x, TOP - 0.3 - q.y, q.max, SCHD);
  }
  return sheets.length;
}

/**
 * The permit set in one DXF: S0 general notes (drawing index filled from the set), the details
 * sheets and the schedule sheets, numbered on from the engineer's plan sheets; shear wall and
 * member schedules carry the detail each mark is drawn in.
 */
export function permitSetDxf(p: Project, d: ProjectDesign, tables: DxfTable[], info: SheetInfo): string {
  const set = planPermitSet(p, d, tables);
  const w = new Writer();
  const n0 = drawNotesSheets(w, set.notes, info);
  drawModelSheets(w, set.plans, info, set.planNumbers, { first: n0, refs: set.refs, cuts: set.cuts });
  const n1 = n0 + set.plans.length;
  drawDetailSheets(w, set.details, info, set.detailNumbers, n1);
  drawScheduleSheets(w, set.tables, info, set.scheduleNumbers, n1 + set.details.length);
  return dxfFile(w);
}

export type PermitSet = ReturnType<typeof planPermitSet>;

/** the plans and sections of the 3D model are in the set unless the engineer lists plan sheets of their own */
export const plansInSet = (p: Project) => p.framingPlans ?? !p.drawingIndex?.length;

/** the sheets of the set in the order they are drawn, without the engineer's own plan sheets */
export function setSheets(set: PermitSet): { number: string; title: string; failing: string[] }[] {
  const { sheetNo } = set.notes;
  const title = set.sheets.find((s) => s.kind === "notes")!.title;
  const row = (number: string, title: string, failing: string[] = []) => ({ number, title, failing });
  return [
    ...Array.from({ length: notesLayout(set.notes).sheets }, (_, k) =>
      k ? row(`${sheetNo}.${k}`, `${title} (CONT.)`) : row(sheetNo, title),
    ),
    ...set.plans.map((s, i) => row(set.planNumbers[i], s.title, s.failing)),
    ...set.details.map((s, i) => row(set.detailNumbers[i], s.title)),
    ...set.scheduleNumbers.map((n) => row(n, "STRUCTURAL SCHEDULES")),
  ];
}

/** draws sheet k of setSheets at the origin */
export function drawSetSheet(w: Pen, set: PermitSet, info: SheetInfo, k: number) {
  const notes = notesLayout(set.notes).sheets;
  if (k < notes) return void drawNotesSheets(new OneSheet(w, k), set.notes, info);
  k -= notes;
  if (k < set.plans.length)
    return drawModelSheets(w, [set.plans[k]], info, [set.planNumbers[k]], { refs: set.refs, cuts: set.cuts });
  k -= set.plans.length;
  if (k < set.details.length) return drawDetailSheets(w, [set.details[k]], info, [set.detailNumbers[k]]);
  drawScheduleSheets(new OneSheet(w, k - set.details.length), set.tables, info, set.scheduleNumbers);
}

/** passes on what falls on sheet k of sheets drawn side by side, moved to the origin */
class OneSheet implements Pen {
  private ox: number;
  constructor(
    private pen: Pen,
    k: number,
  ) {
    this.ox = k * (SH.w + 2);
  }
  private on = (x: number) => x > this.ox - 1 && x < this.ox + SH.w + 1;
  private at = (p: Array<[number, number]>) => p.map(([x, y]): [number, number] => [x - this.ox, y]);
  text(...[layer, x, y, h, s, o]: Parameters<Pen["text"]>) {
    if (this.on(x)) this.pen.text(layer, x - this.ox, y, h, s, o);
  }
  solid(layer: string, p: Array<[number, number]>) {
    if (this.on(p[0][0])) this.pen.solid(layer, this.at(p));
  }
  pline(layer: string, pts: Array<[number, number]>, width: number) {
    if (this.on(pts[0][0])) this.pen.pline(layer, this.at(pts), width);
  }
  circle(layer: string, x: number, y: number, r: number) {
    if (this.on(x)) this.pen.circle(layer, x - this.ox, y, r);
  }
  rect(layer: string, x0: number, y0: number, x1: number, y1: number) {
    if (this.on(x0)) this.pen.rect(layer, x0 - this.ox, y0, x1 - this.ox, y1);
  }
  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    if (this.on(x1)) this.pen.line(layer, x1 - this.ox, y1, x2 - this.ox, y2);
  }
}

/** sheet numbers, drawing index and detail references of the set (shared by the single-sheet exports) */
export function planPermitSet(p: Project, d: ProjectDesign, tables: DxfTable[] = []) {
  const details = planDetailSheets(projectDetails(p, d));
  const titles = details.map((s) => s.title);
  const plans0 = plansInSet(p) ? modelSheets(p, d) : [];
  const planTitles = plans0.map((s) => s.title);
  // detail numbers do not depend on the schedules (they come last), so the references are known first
  const numbersOf = (sheets: SetSheet[], kind: SetSheet["kind"]) =>
    sheets.filter((s) => s.kind === kind).map((s) => s.number);
  const refs = detailRefs(details, numbersOf(sheetSet(p, titles, 0, planTitles), "details"));
  const withRefs = withDetailColumn(tables, refs);
  const plans = plans0.map((s) =>
    s.kind === "sections" ? s : { ...s, schedule: withDetailColumn([s.schedule], refs)[0] },
  );
  const sheets = sheetSet(
    p,
    titles,
    drawScheduleSheets(new Writer(), withRefs, {} as SheetInfo, undefined),
    planTitles,
  );
  /** the notes with the drawing index; notes that run on have their further sheets (S-0.1 …) in it */
  const notesWith = (more: number) =>
    generalNotesSheet(p, d, {
      index: sheets.flatMap((s, i): [string, string][] => [
        [s.number, s.title],
        ...(i
          ? []
          : Array.from({ length: more }, (_, k): [string, string] => [`${s.number}.${k + 1}`, `${s.title} (CONT.)`])),
      ]),
      detailRef: (mark) => refs.get(mark) ?? "",
    });
  const one = notesWith(0);
  const more = notesLayout(one).sheets - 1;
  const notes = more ? notesWith(more) : one;
  const planNumbers = planNumbersOf(sheets, planTitles);
  return {
    sheets,
    notes,
    details,
    plans,
    planNumbers,
    cuts: planCuts(p, plans0, planNumbers),
    tables: withRefs,
    refs,
    detailNumbers: numbersOf(sheets, "details"),
    scheduleNumbers: numbersOf(sheets, "schedules"),
  };
}

/** the number of each sheet drawn from the model, in order (a kept index row may sit before generated ones) */
function planNumbersOf(sheets: SetSheet[], titles: string[]): string[] {
  const framing = sheets.filter((s) => s.kind === "framing");
  const used = new Set<SetSheet>();
  return titles.map((t) => {
    const s = framing.find((x) => !used.has(x) && x.title === t.trim().toUpperCase());
    if (s) used.add(s);
    return s?.number ?? "";
  });
}

/* ---------------------------------------------------------------- framing plans and building sections */

export type ModelSheet = PlanSheet | SectionSheet;
/** every sheet drawn from the 3D model: the plans, then the building sections */
const modelSheets = (p: Project, d: ProjectDesign): ModelSheet[] => [...planSheets(p, d), ...sectionSheets(p, d)];

/** the section lines on plan, each with the sheet its section is on */
const planCuts = (p: Project, sheets: ModelSheet[], numbers: string[]): PlanCut[] =>
  (p.sections ?? []).flatMap((l) => {
    const i = sheets.findIndex((s) => s.kind === "sections" && s.views.some((v) => v.name === l.name));
    return i < 0 ? [] : [{ name: l.name, a: [l.x1, l.y1], b: [l.x2, l.y2], sheet: numbers[i] }];
  });

interface OnSheets {
  first?: number;
  /** mark → the details it is drawn in, for the notes of the sections */
  refs?: Map<string, string>;
  cuts?: PlanCut[];
}

/** plans: the plan on the left, its schedule and boxed notes in a column on the right; sections over the sheet */
function drawModelSheets(w: Pen, sheets: ModelSheet[], info: SheetInfo, numbers: string[], o: OnSheets = {}) {
  const COL = 7.6;
  sheets.forEach((sh, k) => {
    const ox = ((o.first ?? 0) + k) * (SH.w + 2);
    titleBlock(w, ox, info, numbers[k], sh.title);
    if (sh.kind === "sections") return drawSections(w, sh, [ox + X0, BOTTOM, ox + DX1, TOP], numbers[k], o.refs);
    const cx = ox + DX1 - COL;
    drawPlan(w, sh, { x0: ox + X0, y0: BOTTOM, x1: cx - 0.3, y1: TOP }, o.cuts);
    let max = MAX_CHARS;
    while (max > 8 && measureTable(sh.schedule, max).width > COL) max -= 2;
    let y = TOP - 0.4;
    if (sh.schedule.rows.length) y = drawTable(w, sh.schedule, cx, y, max).bottom - 0.5;
    // notes in a box, as on the engineer's plan sheets
    const top = y;
    const bottom = drawNotes(w, sh.notes, cx + 0.1, top - 0.2, COL - 0.2);
    w.rect("S-ANNO-NOTE", cx, bottom, cx + COL, top);
    drawLegend(w, sh, cx, bottom - 0.4, COL);
  });
}

/** the plans and sections alone (ARCH D), as in the permit set */
export function framingPlansDxf(p: Project, d: ProjectDesign, info: SheetInfo): string {
  const { plans, planNumbers, refs, cuts } = planPermitSet({ ...p, framingPlans: true }, d);
  const w = new Writer();
  drawModelSheets(w, plans, info, planNumbers, { refs, cuts });
  return dxfFile(w);
}

/* ---------------------------------------------------------------- SVG preview */

const DASHES: Record<string, number[]> = { HIDDEN: [0.12, 0.06], CENTER: [0.5, 0.125, 0.25, 0.125] };
/** dash pattern of a layer's linetype, paper inches; undefined: continuous */
export const dashOf = (layer: string): number[] | undefined =>
  DASHES[LAYERS.find((l) => l[0] === layer)?.[2] ?? "CONTINUOUS"];
/** layers drawn light: hatching, joists, grids, hidden and far lines */
export const LIGHT = new Set([
  "S-GRID",
  "S-JOIS",
  "S-HIDN",
  "S-WALL-PATT",
  "S-DETL-HATC",
  "S-DETL-HIDN",
  "S-SECT-BYND",
]);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const f3 = (v: number) => v.toFixed(3);

/** draws what the DXF writer draws, as SVG in paper inches (y up on paper, flipped for the screen) */
export class SvgPen implements Pen {
  out: string[] = [];
  constructor(private H = SH.h) {}
  private Y = (y: number) => f3(this.H - y);
  private stroke(layer: string, width = 0.01) {
    const d = dashOf(layer);
    const dash = d ? ` stroke-dasharray="${d.join(" ")}"` : "";
    return `stroke="${LIGHT.has(layer) ? "#777" : "#000"}" stroke-width="${f3(width)}" fill="none"${dash}`;
  }
  text(
    _layer: string,
    x: number,
    y: number,
    h: number,
    s: string,
    o: { rot?: number; center?: boolean; right?: boolean; ha?: number; style?: string } = {},
  ) {
    const anchor = o.center || o.ha === 1 || o.ha === 4 ? "middle" : o.right || o.ha === 2 ? "end" : "start";
    const base = o.center || o.ha === 4 ? ' dominant-baseline="central"' : "";
    const rot = o.rot ? ` transform="rotate(${f3(-o.rot)} ${f3(x)} ${this.Y(y)})"` : "";
    const t = plotted(s);
    // Arial as wide as it plots
    const wide = ` textLength="${f3(arialWidth(t, h))}" lengthAdjust="spacingAndGlyphs"`;
    this.out.push(
      `<text x="${f3(x)}" y="${this.Y(y)}" font-size="${f3(h * 1.38)}" text-anchor="${anchor}"${base}${rot}${wide}>${esc(t)}</text>`,
    );
  }
  solid(_layer: string, p: Array<[number, number]>) {
    this.out.push(`<polygon points="${p.map(([x, y]) => `${f3(x)},${this.Y(y)}`).join(" ")}" fill="#000"/>`);
  }
  pline(layer: string, pts: Array<[number, number]>, width: number) {
    this.out.push(
      `<polyline points="${pts.map(([x, y]) => `${f3(x)},${this.Y(y)}`).join(" ")}" ${this.stroke(layer, Math.max(width, 0.01))}/>`,
    );
  }
  circle(layer: string, x: number, y: number, r: number) {
    this.out.push(`<circle cx="${f3(x)}" cy="${this.Y(y)}" r="${f3(r)}" ${this.stroke(layer)}/>`);
  }
  rect(layer: string, x0: number, y0: number, x1: number, y1: number) {
    const [a, b] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [c, d] = [Math.min(y0, y1), Math.max(y0, y1)];
    this.out.push(
      `<rect x="${f3(a)}" y="${this.Y(d)}" width="${f3(b - a)}" height="${f3(d - c)}" ${this.stroke(layer)}/>`,
    );
  }
  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    this.out.push(`<line x1="${f3(x1)}" y1="${this.Y(y1)}" x2="${f3(x2)}" y2="${this.Y(y2)}" ${this.stroke(layer)}/>`);
  }
  svg() {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ${SH.w} ${this.H}" font-family="Arial, Liberation Sans, Helvetica, sans-serif"><rect width="${SH.w}" height="${this.H}" fill="#fff"/>${this.out.join("")}</svg>`;
  }
}

/** one sheet drawn from the model as SVG (the preview of the DXF sheet) */
export function planSheetSvg(sheet: ModelSheet, info: SheetInfo, number: string, on?: OnSheets): string {
  const pen = new SvgPen();
  drawModelSheets(pen, [sheet], info, [number], on);
  return pen.svg();
}

/** sheet k of the set (setSheets) as SVG */
export function setSheetSvg(set: PermitSet, info: SheetInfo, k: number): string {
  const pen = new SvgPen();
  drawSetSheet(pen, set, info, k);
  return pen.svg();
}
