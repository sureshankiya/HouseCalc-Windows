/** The drawing set sheet by sheet (viewer) and as a PDF. */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { drawingsPdf } from "@/lib/drawingsPdf";
import { planPermitSet, setSheets, setSheetSvg } from "@/lib/dxf";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const info = { project: "P", address: "A", client: "", jobRef: "J", date: "1/1/2027", revision: "0", preparedBy: "E" };
// enough rows for the schedules to take two sheets
const table = (title: string) => ({
  title,
  head: ["MARK", "SIZE"],
  rows: Array.from({ length: 90 }, (_, i) => [`${title}-${i + 1}`, "2X6"]),
});

describe("drawing set", () => {
  const p = twoStoryHouseProject();
  const set = planPermitSet(p, designProject(p), [table("AA"), table("BB"), table("CC")]);
  const sheets = setSheets(set);
  const svgs = sheets.map((_, k) => setSheetSvg(set, info, k));
  const text = (k: number) => [...svgs[k].matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]);

  it("each sheet shows its own number and nothing of the sheets beside it", () => {
    expect(sheets.length).toBeGreaterThan(8);
    expect(new Set(sheets.map((s) => s.number)).size).toBe(sheets.length);
    const marks = sheets.map((_, k) => text(k).filter((t) => /^(AA|BB|CC)-\d+$/.test(t)));
    sheets.forEach((s, k) => {
      expect(text(k), s.number).toContain(s.number);
      const xs = [...svgs[k].matchAll(/<text[^>]* x="([-\d.]+)"/g)].map((m) => Number(m[1]));
      expect(Math.min(...xs), s.number).toBeGreaterThanOrEqual(0);
      expect(Math.max(...xs), s.number).toBeLessThanOrEqual(36);
    });
    // every schedule row on exactly one sheet
    expect(marks.flat()).toHaveLength(270);
    expect(new Set(marks.flat()).size).toBe(270);
  });

  it("the PDF has one ARCH D page per sheet", async () => {
    const pdf = await PDFDocument.load(await drawingsPdf(set, info));
    expect(pdf.getPageCount()).toBe(sheets.length);
    for (const page of pdf.getPages()) expect(page.getSize()).toEqual({ width: 36 * 72, height: 24 * 72 });
  });
});
