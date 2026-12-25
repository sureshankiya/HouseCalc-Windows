/** The drawing set as a PDF: ARCH D sheets at full size, black, as vectors and text (what the DXF has, sheet by sheet). */
import fontkit from "@pdf-lib/fontkit";
import {
  appendBezierCurve,
  closePath,
  degrees,
  fill,
  lineTo,
  moveTo,
  PDFDocument,
  setCharacterSqueeze,
  setDashPattern,
  setLineWidth,
  stroke,
  type PDFFont,
  type PDFOperator,
  type PDFPage,
} from "pdf-lib";
import regularUrl from "@/assets/fonts/LiberationSans-Regular.ttf?inline";
import { dashOf, drawSetSheet, LIGHT, plotted, setSheets, SH, type Pen, type PermitSet, type SheetInfo } from "./dxf";
import { bytesOf } from "./pdfExport";

const IN = 72;
type P2 = [number, number];

/** draws in paper inches on a PDF page */
class PdfPen implements Pen {
  private width = 0;
  private dash = "";
  constructor(
    private page: PDFPage,
    private font: PDFFont,
  ) {
    // Arial at width factor 0.85, as in the DXF
    page.pushOperators(setCharacterSqueeze(85));
  }
  /** line weights: 0.25 mm; light layers 0.13 mm */
  private path(layer: string, ops: PDFOperator[], width = LIGHT.has(layer) ? 0.005 : 0.01) {
    const d = dashOf(layer)?.map((v) => v * IN) ?? [];
    if (width !== this.width) this.page.pushOperators(setLineWidth((this.width = width) * IN));
    if (d.join() !== this.dash) {
      this.dash = d.join();
      this.page.pushOperators(setDashPattern(d, 0));
    }
    this.page.pushOperators(...ops, stroke());
  }
  private poly = (pts: P2[]) => pts.map(([x, y], i) => (i ? lineTo : moveTo)(x * IN, y * IN));
  text(...[, x, y, h, s, o = {}]: Parameters<Pen["text"]>) {
    const t = plotted(s);
    if (!t) return;
    const size = (h / 0.716) * IN; // height of the capitals
    const wide = this.font.widthOfTextAtSize(t, size) * 0.85;
    const dx = o.center || o.ha === 1 || o.ha === 4 ? wide / 2 : o.right || o.ha === 2 ? wide : 0;
    const dy = o.center || o.ha === 4 ? (h * IN) / 2 : 0;
    const a = ((o.rot ?? 0) * Math.PI) / 180;
    this.page.drawText(t, {
      x: x * IN - dx * Math.cos(a) + dy * Math.sin(a),
      y: y * IN - dx * Math.sin(a) - dy * Math.cos(a),
      size,
      font: this.font,
      rotate: degrees(o.rot ?? 0),
    });
  }
  solid(_layer: string, p: P2[]) {
    this.page.pushOperators(...this.poly(p), closePath(), fill());
  }
  pline(layer: string, pts: P2[], width: number) {
    this.path(layer, this.poly(pts), Math.max(width, 0.01));
  }
  circle(layer: string, x: number, y: number, r: number) {
    const [cx, cy, R, k] = [x * IN, y * IN, r * IN, r * IN * 0.5523];
    this.path(layer, [
      moveTo(cx + R, cy),
      appendBezierCurve(cx + R, cy + k, cx + k, cy + R, cx, cy + R),
      appendBezierCurve(cx - k, cy + R, cx - R, cy + k, cx - R, cy),
      appendBezierCurve(cx - R, cy - k, cx - k, cy - R, cx, cy - R),
      appendBezierCurve(cx + k, cy - R, cx + R, cy - k, cx + R, cy),
    ]);
  }
  rect(layer: string, x0: number, y0: number, x1: number, y1: number) {
    this.path(layer, [
      ...this.poly([
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]),
      closePath(),
    ]);
  }
  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    this.path(
      layer,
      this.poly([
        [x1, y1],
        [x2, y2],
      ]),
    );
  }
}

export async function drawingsPdf(set: PermitSet, info: SheetInfo): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${info.project || "Project"} - Structural drawings`);
  const font = await pdf.embedFont(bytesOf(regularUrl), { subset: true });
  setSheets(set).forEach((_, k) => drawSetSheet(new PdfPen(pdf.addPage([SH.w * IN, SH.h * IN]), font), set, info, k));
  return pdf.save();
}
