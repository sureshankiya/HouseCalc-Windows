/** What the drawings are made of: marks, sizes and laps as lettered, schedule rows, packed schedule sheets. */
import { beforeAll, describe, expect, it } from "vitest";
import { markRanges } from "@/engine/core/fmt";
import { ANCHOR_STEELS, anchorTension } from "@/engine/design/anchors";
import { designProject, type ProjectDesign } from "@/engine/project/design";
import { exampleProject } from "@/engine/project/example";
import type { Project } from "@/engine/project/schema";
import { connectionSchedule, typicalJoints } from "@/lib/connections";
import { up } from "@/lib/detailKit";
import { mergeValues } from "@/lib/details";
import { drawSetSheet, permitSetDxf, planPermitSet, setSheets, type DxfTable, type Pen } from "@/lib/dxf";
import { headerStuds, WALL_HEAD, wallRow, wallsByLevel } from "@/lib/framingSchedules";
import { planSheets } from "@/lib/framingPlans";
import { hillsideHouseProject } from "@/lib/hillsideHouse";
import { lapOf, masonryLap } from "@/lib/memberDetails";
import { segBox, type Rect } from "@/lib/noteLayout";
import { arialWidth, wrapTo } from "@/lib/penTools";
import { sectionSheets } from "@/lib/sections";

type P2 = [number, number];
const INFO = { project: "P", address: "", client: "", jobRef: "", date: "2026-01-31", revision: "0", preparedBy: "" };

describe("lettering of the drawings", () => {
  it("marks in order, runs of three or more shortened", () => {
    expect(markRanges(["W-10", "W-2", "W-1", "W-3", "W-5", "W-6"])).toEqual(["W-1 TO W-3", "W-5", "W-6", "W-10"]);
    expect(markRanges(["2SW-1", "3SW-1", "2SW-1"])).toEqual(["2SW-1", "3SW-1"]);
  });

  it("sizes in fractions, feet and inches as dimensioned, all capitals", () => {
    expect(up("5.5 in. seat, 1.23 in.")).toBe('5-1/2" SEAT, 1.23"');
    expect(up("9'-3/4\" high, 7'-10-5/8\"")).toBe("9'-0 3/4\" HIGH, 7'-10 5/8\"");
    expect(up("purlins @ 4 ft o.c.")).toBe("PURLINS @ 4′-0″ O.C.");
  });

  it("several values: by mark while they are few, else what they share", () => {
    const v = (mark: string, x: string) => ({ marks: [mark], v: x });
    expect(mergeValues([v("R-1", "2x10"), v("R-2", "2x10")])).toBe("2x10");
    expect(mergeValues([v("R-1", "2x10 rafters"), v("R-2", "2x8 rafters")])).toMatch(/R-1.*2x10.*R-2.*2x8/);
    const rafters = (n: string) => `${n} RAFTERS @ 16" O.C., BLOCKED AT THE BEARINGS`;
    expect(mergeValues([v("R-1", rafters("2X10")), v("R-2", rafters("2X8"))], true)).toBe(
      `2X10 / 2X8 RAFTERS @ 16" O.C., BLOCKED AT THE BEARINGS, PER SCHEDULE`,
    );
  });

  it("wraps to a width by the letters, not by their count", () => {
    const lines = wrapTo("WWWWWWWW IIIIIIII WWWWWWWW IIIIIIII", 1.5, 0.1);
    expect(lines.length).toBeGreaterThan(1);
    expect(Math.max(...lines.map((l) => arialWidth(l, 0.1)))).toBeLessThanOrEqual(1.5);
    expect(lines.join(" ")).toBe("WWWWWWWW IIIIIIII WWWWWWWW IIIIIIII");
  });

  it("lap splices: 1.3 l_d in concrete, 48 bar diameters at least in grouted masonry", () => {
    // l_d = 60,000 / (25 √3,000) d_b = 43.8 d_b
    expect(lapOf("#5", 60000, 3000)).toBe(36);
    expect(lapOf("#5", 60000, 3000, true)).toBe(47);
    expect(masonryLap("#5", 60000, 2000, 3.8125)).toBe(30);
  });
});

describe("hold-down anchor with hooked vertical bars (ACI 318-19 17.5.2.1)", () => {
  const anchor = (hef: number) =>
    anchorTension({
      d: 0.625,
      steel: ANCHOR_STEELS.find((s) => /105/.test(s.label))!,
      hef,
      ha: 60,
      edges: [4, 4, 60, 60],
      Abrg: 2,
      fc: 3000,
      cracked: true,
      seismic: true,
      reinf: { bar: "#5", n: 2, s: 3, clrTop: 2, fy: 60000 },
    } as Parameters<typeof anchorTension>[0]);

  it("bars developed on both sides of the breakout surface take its place: φ A_s f_y", () => {
    const r = anchor(24);
    expect(r.reinf!.avail).toBeGreaterThan(r.reinf!.ldh);
    expect(r.reinf!.phiN).toBeCloseTo(0.75 * 2 * 0.31 * 60000, 0);
    expect(r.governs).not.toMatch(/breakout/);
  });

  it("bars too short to develop are not counted: concrete breakout governs as without them", () => {
    const r = anchor(8);
    expect(r.reinf!.phiN).toBe(0);
    expect(r.phiNn).toBeLessThanOrEqual(r.phiNcb);
  });
});

describe("schedule sheets", () => {
  /** the TEXT entities of a DXF (pairs of a group code and its value) */
  const texts = (dxf: string) => {
    const v = dxf.split("\n");
    const out: { layer: string; x: number; y: number; s: string }[] = [];
    let e: Record<string, string> = {};
    for (let i = 0; i + 1 < v.length; i += 2) {
      if (v[i] === "0") {
        if (e["0"] === "TEXT") out.push({ layer: e["8"], x: Number(e["10"]), y: Number(e["20"]), s: e["1"] });
        e = {};
      }
      e[v[i]] ??= v[i + 1];
    }
    return out;
  };

  it("tables are packed without touching, as many to a sheet as fit, none lost", () => {
    const p = exampleProject();
    const d = designProject(p);
    const tables: DxfTable[] = Array.from({ length: 24 }, (_, k) => ({
      title: `T${k}`,
      head: ["Mark", "Size", "Gov. D/C", "Result"],
      rows: Array.from({ length: 2 + ((k * 7) % 15) }, (_, i) => [
        `T${k}M${i}`,
        "x".repeat(4 + ((k * 5) % 30)),
        "0.9",
        "OK",
      ]),
    }));
    const set = planPermitSet(p, d, tables);
    expect(set.scheduleNumbers.length).toBeLessThanOrEqual(2);
    const all = texts(permitSetDxf(p, d, tables, INFO));
    const cells = all.filter((t) => t.layer === "S-ANNO-SCHD" && /^T\d+M\d+$/.test(t.s));
    expect(cells).toHaveLength(tables.reduce((n, t) => n + t.rows.length, 0));
    // the ratios and results are for the calculations
    expect(all.some((t) => t.s === "GOV. D/C" || t.s === "OK")).toBe(false);
    const titles = all.filter((t) => /^T\d+$/.test(t.s));
    expect(titles).toHaveLength(24);
    for (const t of titles)
      for (const c of cells)
        if (Math.abs(c.x - t.x) < 0.3) expect(Math.abs(c.y - t.y), `${t.s} on ${c.s}`).toBeGreaterThan(0.12);
    // one date format on the drawings
    expect(all.some((t) => t.s === "01/31/2026")).toBe(true);
  });
});

describe("drawings of the hillside house", () => {
  let p: Project;
  let d: ProjectDesign;
  beforeAll(() => {
    p = hillsideHouseProject();
    d = designProject(p);
  }, 60_000);

  it("a plan for every level and roof of every building, titled by it", () => {
    expect(planSheets(p, d).map((s) => s.title)).toEqual([
      "FOUNDATION PLAN",
      "BASEMENT WALL LAYOUT PLAN",
      "MAIN FLOOR FRAMING PLAN",
      "MAIN FLOOR WALL LAYOUT PLAN",
      "UPPER FLOOR AND LOW ROOF FRAMING PLAN",
      "UPPER FLOOR WALL LAYOUT PLAN",
      "HOUSE ROOF FRAMING PLAN",
      "GARAGE FLOOR WALL LAYOUT PLAN",
      "TERRACE FRAMING PLAN",
      "WORKSHOP FLOOR WALL LAYOUT PLAN",
      "WORKSHOP ROOF FRAMING PLAN",
    ]);
  });

  it("a plan shows the grid lines of its own building only", () => {
    const names = (t: string) =>
      planSheets(p, d)
        .find((s) => s.title === t)!
        .grids.map((g) => g.name);
    expect(names("WORKSHOP ROOF FRAMING PLAN").sort()).toEqual(["4", "5", "A", "B"]);
  });

  it("one building section to a sheet where two would be too small to read", () => {
    const sheets = sectionSheets(p, d);
    expect(sheets.map((s) => s.views.map((v) => v.name))).toEqual([["A"], ["B"], ["C"]]);
    expect(sheets.map((s) => s.title)).toEqual(["BUILDING SECTION A", "BUILDING SECTION B", "BUILDING SECTION C"]);
  });

  it("wall schedule: the engineer's columns, one table to a level, the shear walls on each wall", () => {
    const walls = [...d.outcomes.values()].flatMap((o) => (o.result?.kind === "wall" ? [o.result] : []));
    const levels = wallsByLevel(p, walls);
    expect(levels.map((l) => l.level).sort()).toEqual(["Main floor", "Upper floor"]);
    const row = Object.fromEntries(
      wallRow(
        p,
        d,
        walls.find((w) => w.mark === "2W-1")!,
      ).map((c, i) => [WALL_HEAD[i], c]),
    );
    expect(row.Studs).toBe('2x6 @ 16" o.c.');
    expect(row.Sheathing).toMatch(/15\/32 in\..*\(2SW-1, 2SW-2\)/);
    expect(row.Nailing).toMatch(/8d common @ \d" edge, 12" field/);
    expect(row["Lateral load"]).toMatch(/Wind [\d.]+ psf; v = \d+ plf/);
    expect(row.Type).toBe("Exterior bearing, shear wall");
    const partition = walls.find((w) => w.input.nonBearing)!;
    expect(wallRow(p, d, partition)[WALL_HEAD.indexOf("Type")]).toBe("Interior non-bearing");
    expect(headerStuds(p, "H-1")).toBe("(2) jack, (3) king");
  });

  it("interior bearing walls carry 5 psf out of plane with their gravity load (IBC 1607.16)", () => {
    const r = [...d.outcomes.values()].map((o) => o.result).find((x) => x?.mark === "2W-5");
    if (r?.kind !== "wall") throw new Error("2W-5");
    expect(r.wind).toBeUndefined();
    expect(r.interior).toBe(5);
    // 5 psf at 16 in. on the typical stud
    expect(r.typical.windPlf).toBeCloseTo((5 * 16) / 12, 6);
  });

  it("no line runs through a note of a detail", () => {
    const set = planPermitSet(p, d);
    const bad: string[] = [];
    setSheets(set).forEach((sheet, k) => {
      const lines: [P2, P2][] = [];
      const notes: { s: string; box: Rect }[] = [];
      const pen: Pen = {
        text: (layer, x, y, h, s, o = {}) => {
          if (layer !== "S-ANNO-TEXT" || o.rot || o.center || o.ha === 4) return;
          const wide = arialWidth(s, h);
          const from = x - (o.ha === 1 ? wide / 2 : o.right || o.ha === 2 ? wide : 0);
          const m = 0.15 * h;
          notes.push({ s, box: [from + m, y + m, from + wide - m, y + h - m] });
        },
        line: (layer, x1, y1, x2, y2) =>
          void (
            layer === "S-DETL" &&
            lines.push([
              [x1, y1],
              [x2, y2],
            ])
          ),
        solid: () => {},
        pline: () => {},
        circle: () => {},
        rect: () => {},
      };
      drawSetSheet(pen, set, INFO, k);
      for (const n of notes) if (lines.some(([a, b]) => segBox(a, b, n.box))) bad.push(`${sheet.number} ${n.s}`);
    });
    expect(bad).toEqual([]);
  });

  it("connection schedule: one row to a mark, with what makes it and its calculation", () => {
    const rows = typicalJoints(connectionSchedule(p, d));
    expect(rows.map((r) => r.mark)).toEqual(rows.map((_, i) => `C${i + 1}`));
    const hanger = rows.find((r) => r.name === "Hanger")!;
    expect(hanger.hardware).toMatch(/^Simpson Strong-Tie LUS/);
    expect(hanger.designs[0]).toMatch(/^CN-\d+$/);
    for (const r of rows) expect(r.hardware, r.mark).not.toMatch(/ at \S+ [AB]$|check$/);
  });
});
