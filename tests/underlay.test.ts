import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { snapPoint } from "@/lib/modelEdit";
import { loadPdfJs } from "@/lib/pdfStore";
import {
  aboutCenter,
  movedSheet,
  pdfLines,
  pdfScale,
  readDxf,
  scaledSheet,
  sheetSnap,
  toPlan,
  toSheet,
  type Underlay,
} from "@/lib/underlay";
import { newProject } from "@/engine/project/example";

const dxf = (...pairs: (string | number)[]) => pairs.join("\n") + "\n";
const LINE = (x1: number, y1: number, x2: number, y2: number, layer = "0") =>
  [0, "LINE", 8, layer, 10, x1, 20, y1, 11, x2, 21, y2] as const;
const sheet = (patch: Partial<Underlay> = {}): Underlay => ({
  id: "u",
  levelId: "l",
  file: "f",
  name: "plan",
  page: 1,
  x: 0,
  y: 0,
  scale: 1 / 12,
  rot: 0,
  opacity: 0.8,
  show: true,
  snap: true,
  ...patch,
});
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));

describe("placing the plan", () => {
  it("goes from the sheet to the plan and back, turned and scaled", () => {
    const u = sheet({ x: 10, y: 5, rot: 90, scale: 2 });
    near(toPlan(u, [3, 1]), [8, 11]);
    near(toSheet(u, [8, 11]), [3, 1]);
  });
  it("two points a known distance apart set the scale, and the first stays", () => {
    const u = sheet({ x: 10, y: 5, scale: 1 });
    const v = scaledSheet(u, [14, 5], [24, 5], 40);
    expect(v.scale).toBeCloseTo(4, 9);
    near(toPlan(v, toSheet(u, [14, 5])), [14, 5]);
    near(toPlan(v, toSheet(u, [24, 5])), [54, 5]);
    expect(() => scaledSheet(u, [1, 1], [1, 1], 10)).toThrow();
  });
  it("moves a point of the plan onto the grid, and turns about its center", () => {
    near(toPlan(movedSheet(sheet(), [3, 4], [12, 16]), [36, 48]), [12, 16]);
    const t = aboutCenter(sheet({ x: 7, y: 9 }), { w: 480, h: 240 }, { rot: 90 });
    near(toPlan(t, [240, 120]), toPlan(sheet({ x: 7, y: 9 }), [240, 120]));
  });
  it('1/4" = 1\'-0" is 18 points for a foot', () => expect(1 / pdfScale(1 / 4)).toBeCloseTo(18, 9));
});

describe("snapping to the plan", () => {
  // inches: a wall 5.5 in. thick along X from 0 to 240, one 3.5 in. thick along Y meeting it, open at the top
  const wall = [0, 0, 240, 0, 0, 5.5, 240, 5.5];
  const cross = [100, 5.5, 100, 120, 103.5, 5.5, 103.5, 120, 100, 120, 103.5, 120];
  const lines = [...wall, ...cross];
  it("takes the center of a wall from its two faces", () => {
    const s = sheetSnap(sheet(), lines, [4, 0.4], 0.5);
    expect(s?.kind).toBe("wall center");
    near(s!.at, [4, 2.75 / 12]);
  });
  it("the corner where two wall centers meet, and the end of a wall", () => {
    const corner = sheetSnap(sheet(), lines, [8.4, 0.3], 0.5);
    expect(corner?.kind).toBe("wall corner");
    near(corner!.at, [101.75 / 12, 2.75 / 12]);
    const end = sheetSnap(sheet(), lines, [8.4, 9.9], 0.5);
    expect(end?.kind).toBe("wall end");
    near(end!.at, [101.75 / 12, 10]);
  });
  it("works on a turned plan", () => {
    const u = sheet({ rot: 30, x: 12, y: -4 });
    const s = sheetSnap(u, lines, toPlan(u, [101, 3.5]), 0.5);
    expect(s?.kind).toBe("wall corner");
    near(s!.at, toPlan(u, [101.75, 2.75]));
  });
  it("for placing: the line ends and crossings themselves", () => {
    const s = sheetSnap(sheet(), lines, [0.1, 0.1], 0.3, true);
    expect(s?.kind).toBe("plan point");
    near(s!.at, [0, 0]);
    near(sheetSnap(sheet(), [0, 60, 120, 60, 60, 0, 60, 120], [5.1, 4.9], 0.3, true)!.at, [5, 5]);
  });
  it("nothing near: nothing to snap to", () => expect(sheetSnap(sheet(), lines, [30, 30], 0.5)).toBeUndefined());
  it("a grid intersection comes before the plan, the plan before the increment, and ortho holds", () => {
    const p = {
      ...newProject(),
      grids: [
        { name: "1", x1: 0, y1: 0, x2: 0, y2: 20 },
        { name: "A", x1: 0, y1: 0, x2: 20, y2: 0 },
      ],
    };
    const plan = (q: [number, number]) => sheetSnap(sheet(), lines, q, 0.4);
    expect(snapPoint(p, [0.1, 0.1], 0.4, { plan }).kind).toBe("grid");
    expect(snapPoint(p, [8.4, 0.3], 0.4, { plan }).kind).toBe("wall corner");
    // zoomed out, with a grid point in reach as well: the nearer one, and the grid where they are about the same
    const wide = (q: [number, number]) => snapPoint(p, q, 10, { plan: (at) => sheetSnap(sheet(), lines, at, 10) }).kind;
    expect(wide([8.4, 0.3])).toBe("wall corner");
    expect(wide([0.2, 0.2])).toBe("grid");
    // square to the last point: only as far along as the corner
    near(snapPoint(p, [8.4, 0.3], 0.4, { plan, from: [2, 0.25], ortho: true }).at, [101.75 / 12, 0.25]);
  });
});

describe("DXF", () => {
  const file = (entities: readonly (string | number)[], units = 1, blocks: readonly (string | number)[] = []) =>
    dxf(
      ...[0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, units, 0, "ENDSEC"],
      ...[
        0,
        "SECTION",
        2,
        "TABLES",
        0,
        "TABLE",
        2,
        "LAYER",
        0,
        "LAYER",
        2,
        "OFF",
        70,
        0,
        62,
        -7,
        0,
        "ENDTAB",
        0,
        "ENDSEC",
      ],
      ...[0, "SECTION", 2, "BLOCKS", ...blocks, 0, "ENDSEC"],
      ...[0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF"],
    );
  it("reads lines in the units of the file, from the corner of the drawing, without hidden layers and layouts", () => {
    const d = readDxf(
      file([
        ...LINE(1000, 500, 1480, 500),
        ...LINE(1000, 500, 1000, 860),
        ...LINE(0, 0, 9, 9, "OFF"),
        ...LINE(0, 0, 9, 9),
        67,
        1,
      ]),
    );
    expect(d.ft).toBeCloseTo(1 / 12, 9);
    expect([d.w, d.h]).toEqual([480, 360]);
    expect(d.lines).toEqual([0, 0, 480, 0, 0, 0, 0, 360]);
    expect(readDxf(file([...LINE(0, 0, 1, 1)], 0)).ft).toBeUndefined();
  });
  it("leaves out an odd object far from the drawing", () => {
    const box = [0, 10, 20, 30].flatMap((x) => [...LINE(x, 0, x, 40), ...LINE(0, x, 30, x)]);
    const d = readDxf(file([...box, ...LINE(1e6, 1e6, 1e6 + 1, 1e6)]));
    expect([d.w, d.h]).toEqual([30, 40]);
    expect(d.lines).toHaveLength(8 * 4);
  });
  it("closed polylines and arcs from bulges", () => {
    const d = readDxf(
      file([0, "LWPOLYLINE", 8, 0, 90, 4, 70, 1, 10, 0, 20, 0, 10, 10, 20, 0, 42, 1, 10, 10, 20, 10, 10, 0, 20, 10]),
    );
    expect(d.lines).toHaveLength(12);
    // a half circle of radius 5 to the right of the side from (10, 0) to (10, 10)
    const xs = d.curves.filter((_, i) => i % 2 === 0);
    expect(Math.max(...xs)).toBeCloseTo(15, 6);
    expect(d.w).toBeCloseTo(15, 6);
  });
  it("blocks: base point, scale, turn, nested", () => {
    const blocks = [
      ...[0, "BLOCK", 2, "IN", 10, 1, 20, 0, ...LINE(1, 0, 3, 0), 0, "ENDBLK"],
      ...[0, "BLOCK", 2, "OUT", 10, 0, 20, 0, 0, "INSERT", 2, "in", 10, 5, 20, 0, 0, "ENDBLK"],
    ];
    const d = readDxf(
      file([...LINE(0, 0, 100, 100), 0, "INSERT", 2, "OUT", 10, 50, 20, 20, 41, 2, 42, 2, 50, 90], 2, blocks),
    );
    near(d.lines.slice(4), [50, 30, 50, 34]);
  });
  it("text without its codes", () => {
    const d = readDxf(
      file([
        ...LINE(0, 0, 100, 100),
        ...[0, "MTEXT", 10, 20, 20, 30, 40, 6, 71, 5, 1, "{\\fArial|b0;BEDROOM 1}\\P12'-0\""],
        ...[0, "TEXT", 10, 50, 20, 50, 40, 6, 1, "90%%d"],
      ]),
    );
    expect(d.texts.map((t) => t.rows)).toEqual([["BEDROOM 1", "12'-0\""], ["90°"]]);
    expect(d.texts[0]).toMatchObject({ at: [20, 30], back: 0.5, down: 0.5, h: 6 });
  });
  it("says what is wrong with a file it cannot read", () => {
    expect(() => readDxf("AutoCAD Binary DXF\r\n")).toThrow(/binary/);
    expect(() => readDxf("hello\nworld")).toThrow(/not a DXF/);
    expect(() => readDxf(file([]))).toThrow(/no lines/);
  });
});

describe("PDF", () => {
  it("finds the lines of the page, with its transforms, in points from the lower left corner", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    page.drawLine({ start: { x: 50, y: 60 }, end: { x: 250, y: 60 } });
    page.drawLine({ start: { x: 50, y: 60 }, end: { x: 51, y: 60 } }); // too short to be a wall
    page.drawRectangle({ x: 100, y: 100, width: 80, height: 40, borderWidth: 1 });
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: await doc.save() }).promise;
    const pg = await pdf.getPage(1);
    const v = pg.getViewport({ scale: 1 });
    const lines = pdfLines(await pg.getOperatorList(), pdfjs.OPS, v.transform, v.height);
    near(lines.slice(0, 4), [50, 60, 250, 60]);
    expect(lines).toHaveLength(4 + 16);
    const xs = lines.slice(4).filter((_, i) => i % 2 === 0);
    near([Math.min(...xs), Math.max(...xs)], [100, 180]);
    await pdf.loadingTask.destroy();
  });
});
