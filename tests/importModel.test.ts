import { describe, expect, it } from "vitest";
import { BARS } from "@/engine/design/concrete";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { runAnalysis } from "@/lib/analysisRun";
import { isEtabs, parseEtabs, toEtabs } from "@/lib/etabs";
import { analyseFrame } from "@/lib/frameModel";
import { importFrame, staadFrame, woodOf, type FrameFile } from "@/lib/importModel";
import { parseStaad, readStaad, steelName, toStaad } from "@/lib/interop";
import { levelRows } from "@/lib/modelEdit";

const auto = (f: FrameFile, marks: "typical" | "own" = "typical") => ({
  types: f.cases.map((c) => c.type),
  as: f.sections.map((s) => (s.material === "wood" ? ("wood" as const) : ("steel" as const))),
  marks,
});
const of = <K extends MemberSpec["kind"]>(p: Project, kind: K) =>
  p.members.filter((m): m is Extract<MemberSpec, { kind: K }> => m.kind === kind);
/** live load reaching the bases of the lowest columns, over every location */
const base = (p: Project, type: "L" | "D") => {
  const r = analyseFrame(p, designProject(p));
  const c = r.model.cases.findIndex((x) => x.id === type);
  return r.sol.cases[c].R.reduce((s, R) => s + R[2], 0);
};

/** 30 × 20 ft bay, two stories, girders along Y with a beam between them; floor 50 psf live, 20 dead */
const E2K = `$ File C:\\model.e2k saved 1/2/2026
$ PROGRAM INFORMATION
  PROGRAM  "ETABS"  VERSION "21.2.0"
$ CONTROLS
  UNITS  "KIP"  "FT"  "F"
  TITLE1  "ACME"
$ STORIES - IN SEQUENCE FROM TOP
  STORY "Roof"  HEIGHT 12
  STORY "2nd"  HEIGHT 14 SIMILARTO "Roof"
  STORY "Base"  ELEV 100
$ GRIDS
  GRIDSYSTEM "G1"  TYPE "CARTESIAN"  BUBBLESIZE 5
  GRID "G1"  LABEL "A"  DIR "X"  COORD 0  VISIBLE "YES"
  GRID "G1"  LABEL "B"  DIR "X"  COORD 30  VISIBLE "YES"
  GRID "G1"  LABEL "1"  DIR "Y"  COORD 0  VISIBLE "YES"
  GRID "G1"  LABEL "2"  DIR "Y"  COORD 20  VISIBLE "YES"
$ MATERIAL PROPERTIES
  MATERIAL  "A992Fy50"    TYPE "Steel"    GRADE "Grade 50"    WEIGHTPERVOLUME 0.49
  MATERIAL  "A992Fy50"    SYMTYPE "Isotropic"  E 4176000  U 0.3  A 0.0000065
$ FRAME SECTIONS
  FRAMESECTION  "W14X30"  MATERIAL "A992Fy50"  SHAPE "W14X30"
  FRAMESECTION  "W10X33"  MATERIAL "A992Fy50"  SHAPE "W10X33"
  FRAMESECTION  "HSS6X6X1/4"  MATERIAL "A992Fy50"  SHAPE "HSS6X6X1/4"
$ POINT COORDINATES
  POINT "1"  0 0
  POINT "2"  30 0
  POINT "3"  30 20
  POINT "4"  0 20
  POINT "5"  0 10
  POINT "6"  30 10
$ LINE CONNECTIVITIES
  LINE  "C1"  COLUMN  "1"  "1"  1
  LINE  "C2"  COLUMN  "2"  "2"  1
  LINE  "C3"  COLUMN  "3"  "3"  1
  LINE  "C4"  COLUMN  "4"  "4"  1
  LINE  "B1"  BEAM  "1"  "2"  0
  LINE  "B2"  BEAM  "4"  "3"  0
  LINE  "B3"  BEAM  "1"  "4"  0
  LINE  "B4"  BEAM  "2"  "3"  0
  LINE  "B5"  BEAM  "5"  "6"  0
  LINE  "D1"  BRACE  "1"  "2"  1
$ AREA CONNECTIVITIES
  AREA "F1"  FLOOR  4  "1"  "2"  "3"  "4"  0  0  0  0
$ POINT ASSIGNS
  POINTASSIGN  "1"  "Base"  RESTRAINT "UX UY UZ"
  POINTASSIGN  "2"  "Base"  RESTRAINT "UX UY UZ"
  POINTASSIGN  "3"  "Base"  RESTRAINT "UX UY UZ"
  POINTASSIGN  "4"  "Base"  RESTRAINT "UX UY UZ"
$ LINE ASSIGNS
${["Roof", "2nd"]
  .flatMap((s) => [
    ...[1, 2, 3, 4].map((k) => `  LINEASSIGN  "C${k}"  "${s}"  SECTION "W10X33"  MINNUMSTA 3`),
    ...[1, 2, 3, 4, 5].map(
      (k) => `  LINEASSIGN  "B${k}"  "${s}"  SECTION "W14X30"  RELEASE "M2I M2J M3I M3J"CARDINALPT 8  MAXSTASPC 2`,
    ),
  ])
  .join("\n")}
  LINEASSIGN  "D1"  "2nd"  SECTION "HSS6X6X1/4"
$ AREA ASSIGNS
  AREAASSIGN  "F1"  "2nd"  SECTION "Slab1"  OBJMESHTYPE "DEFAULT"
$ LOAD PATTERNS
  LOADPATTERN "Dead"  TYPE  "Dead"  SELFWEIGHT  1
  LOADPATTERN "Live"  TYPE  "Live"  SELFWEIGHT  0
  LOADPATTERN "Wx"  TYPE  "Wind"  SELFWEIGHT  0
$ POINT OBJECT LOADS
  POINTLOAD  "1"  "Roof"  TYPE "FORCE"  LC "Live"  FX 0  FY 0  FZ -3  MX 0  MY 0  MZ 0
  POINTLOAD  "2"  "Roof"  TYPE "FORCE"  LC "Wx"  FX 5  FY 0  FZ 0  MX 0  MY 0  MZ 0
$ FRAME OBJECT LOADS
  LINELOAD  "B1"  "Roof"  TYPE "UNIFF"  DIR "GRAV"  LC "Dead"  FVAL 0.2
  LINELOAD  "B5"  "Roof"  TYPE "POINTF"  DIR "GRAV"  LC "Live"  FVAL 6  RDIST 0.25
  LINELOAD  "B5"  "2nd"  TYPE "TRAPF"  DIR "GRAV"  LC "Dead"  FSTART 0.1  FEND 0.1  RDSTART 0.5  RDEND 1
$ SHELL OBJECT LOADS
  AREALOAD  "F1"  "2nd"  TYPE "UNIFF"  DIR "GRAV"  LC "Live"  FVAL 0.05
$ LOAD COMBINATIONS
  COMBO "D+L"  TYPE "Linear Add"
`;

describe("model files into HouseCalc members", () => {
  it("ETABS: stories, grids, sections, loads and the floor load on the beams", () => {
    expect(isEtabs(E2K)).toBe(true);
    const f = parseEtabs(E2K);
    expect(f.levels).toEqual([
      { name: "Base", z: 100 },
      { name: "2nd", z: 114 },
      { name: "Roof", z: 126 },
    ]);
    const { project: p, count, notes } = importFrame(newProject(f.title), f, auto(f));
    expect(count).toMatchObject({ beams: 10, columns: 8, walls: 0 });
    expect(notes.join("\n")).toContain("1 sloped or diagonal members (rafters, braces) left out: D1 2nd");
    expect(notes.join("\n")).toContain("1 horizontal loads");
    expect(levelRows(p).map((l) => [l.name, l.z])).toEqual([
      ["Base", 100],
      ["2nd", 114],
      ["Roof", 126],
    ]);
    expect(p.grids!.map((g) => g.name)).toEqual(["A", "B", "1", "2"]);
    expect(new Set(of(p, "steelColumn").map((m) => m.shape))).toEqual(new Set(["W10x33"]));
    // the beam between the girders takes 10 ft of the floor, the edge beams 5 ft
    const live = of(p, "steelBeam").flatMap((m) =>
      m.extra.filter((e) => e.type === "L" && e.kind === "line").map((e) => e.w),
    );
    expect(live.sort()).toEqual([250, 500]);
    const infill = of(p, "steelBeam").find((m) => m.extra.some((e) => e.x1 === 15))!;
    expect(infill.spans).toEqual([30]);
    expect(infill.extra.find((e) => e.type === "D")).toMatchObject({ kind: "line", w: 100, x1: 15 });
    // every pound comes down: floor 50 × 30 × 20, the 6 k and the 3 k
    expect(base(p, "L")).toBeCloseTo(30000 + 6000 + 3000, -1);
    // the design runs, and the girders carry the beam that lands on them
    const d = designProject(p);
    expect([...d.outcomes.values()].filter((o) => o.error)).toEqual([]);
    expect(of(p, "steelBeam").some((m) => m.links.length > 0)).toBe(true);
    // a column with a joint load of the file still gets the beams on it
    const loaded = of(p, "steelColumn").find((m) => m.extra.some((e) => e.kind === "point"))!;
    expect(loaded.links.length).toBeGreaterThan(0);
  });

  it("STAAD.Pro: bars in line become one beam, continuous over a post", () => {
    const std = `STAAD SPACE POST AND BEAM
UNIT FEET POUND
JOINT COORDINATES
1 0 0 0; 2 12 0 0; 3 24 0 0; 4 0 9 0; 5 6 9 0; 6 12 9 0; 7 24 9 0; 8 0 0 14; 9 24 0 14
10 0 9 14; 11 24 9 14; 12 12 0 14; 13 12 9 14
MEMBER INCIDENCES
1 1 4; 2 2 6; 3 3 7; 4 4 5; 5 5 6; 6 7 6; 7 8 10; 8 9 11; 9 12 13; 10 10 13; 11 13 11
DEFINE MATERIAL START
ISOTROPIC WOOD
E 2.304E+08
POISSON 0.3
END DEFINE MATERIAL
UNIT INCHES POUND
MEMBER PROPERTY AMERICAN
1 TO 3 7 TO 9 PRIS YD 5.5 ZD 5.5
4 TO 6 10 11 PRIS YD 11.25 ZD 3.5
CONSTANTS
MATERIAL WOOD ALL
UNIT FEET POUND
SUPPORTS
1 2 3 8 9 12 PINNED
LOAD 1 LOADTYPE Dead TITLE DEAD
SELFWEIGHT Y -1
MEMBER LOAD
4 TO 6 UNI GY -100
LOAD 2 LOADTYPE Live TITLE LIVE
JOINT LOAD
5 FY -900
FLOOR LOAD
YRANGE 9 9 FLOAD -40 GY
PERFORM ANALYSIS
FINISH`;
    const f = staadFrame(parseStaad(std));
    expect(f.sections.map((s) => s.material)).toEqual(["wood", "wood"]);
    const { project: p, count, notes } = importFrame(newProject(), f, auto(f));
    expect(count).toMatchObject({ beams: 2, columns: 6 });
    expect(notes.join("\n")).toContain("SELFWEIGHT left out");
    const b = of(p, "beam").find((m) => m.extra.some((e) => e.type === "D"))!;
    expect(b.spans).toEqual([12, 12]);
    expect(b.material).toMatchObject({ kind: "sawn", size: "4x12", plies: 1 });
    // three bars, one uniform dead load
    expect(b.extra.filter((e) => e.type === "D")).toEqual([
      { kind: "line", type: "D", label: "STAAD.Pro 1 DEAD", w: 100 },
    ]);
    expect(b.extra.find((e) => e.kind === "point")).toMatchObject({ x: 6, P: 900 });
    expect(of(p, "post")[0].material).toMatchObject({ size: "6x6" });
    // the post stops under the beam
    expect(of(p, "post")[0].height).toBeCloseTo(9 - 11.25 / 12, 2);
    // floor 40 psf × 24 × 14 and the joint load
    expect(base(p, "L")).toBeCloseTo(40 * 24 * 14 + 900, -1);
  });

  it("STAAD.Pro: a concrete frame as concrete beams and columns, turned as in the file", () => {
    const std = `STAAD SPACE CONCRETE FRAME
UNIT METER KN
JOINT COORDINATES
1 0 0 0; 2 5 0 0; 3 0 3 0; 4 5 3 0; 5 0 0 4; 6 5 0 4; 7 0 3 4; 8 5 3 4
MEMBER INCIDENCES
1 1 3; 2 2 4; 3 5 7; 4 6 8; 5 3 4; 6 7 8; 7 3 7; 8 4 8
DEFINE MATERIAL START
ISOTROPIC CONCRETE
E 2.17185e+07
POISSON 0.17
DENSITY 23.5616
END DEFINE MATERIAL
MEMBER PROPERTY AMERICAN
1 TO 4 PRIS YD 0.45 ZD 0.3
5 TO 8 PRIS YD 0.45 ZD 0.23
CONSTANTS
BETA 90 MEMB 3 4
MATERIAL CONCRETE ALL
SUPPORTS
1 2 5 6 FIXED
DEFINE 1893 LOAD
ZONE 0.24 RF 5 I 1 SS 2
SELFWEIGHT 1
LOAD 1 LOADTYPE Dead TITLE DL
MEMBER LOAD
5 TO 8 UNI GY -10
PERFORM ANALYSIS
START CONCRETE DESIGN
CODE INDIAN
FC 25000 ALL
DESIGN BEAM 5 TO 8
END CONCRETE DESIGN
FINISH`;
    const f = staadFrame(parseStaad(std));
    expect(f.sections.map((s) => [s.name, s.material])).toEqual([
      ["11.811 x 17.717 in", "concrete"],
      ["9.055 x 17.717 in", "concrete"],
    ]);
    const o = { ...auto(f), as: f.sections.map(() => "concrete" as const) };
    const said: string[] = [];
    const { project: p, count, notes } = importFrame(newProject(), f, o, (t) => said.push(t));
    expect(count).toMatchObject({ beams: 4, columns: 4 });
    expect(said).toContain("Making the beams: 4");
    // one line for each block that is not imported
    expect(notes.filter((n) => n.startsWith("Not imported"))).toEqual([
      "Not imported: DEFINE 1893 LOAD",
      "Not imported: START CONCRETE DESIGN",
    ]);
    const b = of(p, "concreteBeam")[0];
    expect([b.b, b.h]).toEqual([9.06, 17.72]);
    expect(b.extra[0]).toMatchObject({ type: "D", w: expect.closeTo(685.2, 0) });
    // the depth along X at BETA 0, across it at BETA 90
    const sizes = of(p, "concreteColumn").map((c) => [c.b, c.h].join("x"));
    expect([...new Set(sizes)].sort()).toEqual(["11.81x17.72", "17.72x11.81"]);
    const c = of(p, "concreteColumn")[0];
    const As = 2 * (c.bars.nb + c.bars.nh - 2) * BARS[c.bars.size].A;
    expect(As / (c.b * c.h)).toBeGreaterThanOrEqual(0.01);
    // what the import chooses itself is within the detailing limits
    expect(runAnalysis(p, () => {}).messages.filter((m) => /spacing/i.test(m.text))).toEqual([]);
  });

  it("the exports read back: same geometry, sections and loads", () => {
    const f0 = parseEtabs(E2K);
    const { project } = importFrame(newProject(), f0, auto(f0, "own"));
    expect(project.members.length).toBe(18);
    const r = analyseFrame(project, designProject(project));
    const down = (f: FrameFile) => {
      const s = f.cases.map(() => 0);
      for (const l of f.loads) s[l.case] += "P" in l ? l.P : ((l.w1 + l.w2) / 2) * (l.x2 - l.x1);
      for (const l of f.jointLoads) s[l.case] += l.P;
      return s;
    };
    const sum = r.sol.cases.map((c) => c.R.reduce((s, R) => s + R[2], 0));
    const e2k = parseEtabs(toEtabs(r, "Test", levelRows(project)));
    const std = staadFrame(parseStaad(toStaad(r, "Test")));
    for (const f of [e2k, std]) {
      expect(f.bars.length).toBe(r.model.els.length);
      expect(f.joints.length).toBe(r.model.nodes.length);
      expect(new Set(f.sections.map((s) => s.steel))).toEqual(new Set(["W14x30", "W10x33"]));
      expect(f.cases.map((c) => c.type)).toEqual(r.model.cases.map((c) => c.id));
      down(f).forEach((v, i) => expect(v).toBeCloseTo(sum[i], -1));
      const z = (v: { z: number }[]) => [Math.min(...v.map((n) => n.z)), Math.max(...v.map((n) => n.z))];
      z(f.joints).forEach((v, i) => expect(v).toBeCloseTo(z(r.model.nodes)[i], 3));
    }
    // steel by name, and the solution is the same
    const m = readStaad(toStaad(r, "Test"));
    m.sol.cases.forEach((c, k) =>
      c.R.forEach((R, n) => expect(Math.abs(R[2] - r.sol.cases[k].R[n][2])).toBeLessThan(1)),
    );
  });

  it("section names and wood sizes", () => {
    expect(
      ["W12X26", "HSST6X6X0.25", "HSS6X6X1/4", "HSS5X3X.1875", "C12X20.7", "PIPE4STD", "ISMB300"].map(steelName),
    ).toEqual(["W12x26", "HSS6x6x1/4", "HSS6x6x1/4", "HSS5x3x3/16", "C12x20.7", "Pipe4STD", undefined]);
    const of = { kind: "sawn", species: "DF-L", grade: "No.2", size: "4x10", plies: 1 } as const;
    expect(woodOf(3, 9.25, of).material).toMatchObject({ size: "2x10", plies: 2 });
    expect(woodOf(5.25, 11.875, of).material).toMatchObject({ kind: "scl", product: "PSL 2.2E" });
    expect(woodOf(5.125, 13.5, of)).toEqual({
      material: { kind: "glulam", combo: "24F-V4", b: 5.125, d: 13.5 },
      exact: true,
    });
    expect(woodOf(6, 13, of).exact).toBe(false);
  });
});
