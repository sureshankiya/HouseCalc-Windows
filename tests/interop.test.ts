import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { padenDriveProject } from "@/engine/project/padenDrive";
import { analyseFrame } from "@/lib/frameModel";
import { compareResults, parseResults, readStaad, toCsv, toSap2000, toStaad } from "@/lib/interop";

const frame = () => {
  const p = padenDriveProject();
  return analyseFrame(p, designProject(p));
};

describe("STAAD.Pro / SAP2000 exchange", () => {
  it("STAAD export read back and re-solved gives the same reactions and displacements", () => {
    const r = frame();
    const std = toStaad(r, "Paden Drive");
    expect(std).toMatch(/^STAAD SPACE/);
    expect(std).toContain("PERFORM ANALYSIS");
    const m = readStaad(std);
    expect(m.warnings).toEqual([]);
    expect(m.model.nodes.length).toBe(r.model.nodes.length);
    expect(m.model.els.length).toBe(r.model.els.length);
    expect(m.model.cases.map((c) => c.id)).toEqual(r.model.cases.map((c, i) => `${i + 1} ${c.id}`));
    expect(m.combos.length).toBe(r.combos.length);
    // the auto restraints went out as supports: nothing left to restrain
    expect(m.sol.auto).toEqual([]);
    const big = Math.max(...r.sol.cases.flatMap((c) => c.R.map((R) => Math.abs(R[2]))));
    const dbig = Math.max(...r.sol.cases.flatMap((c) => c.d.map((d) => Math.abs(d[2]))));
    r.sol.cases.forEach((c, ci) => {
      c.R.forEach((R, n) =>
        R.forEach((v, k) => expect(Math.abs(m.sol.cases[ci].R[n][k] - v)).toBeLessThan(1e-6 * big)),
      );
      c.d.forEach((d, n) => expect(Math.abs(m.sol.cases[ci].d[n][2] - d[2])).toBeLessThan(1e-6 * dbig));
    });
  });

  it("reads a hand STAAD file (KIP FEET, Y up, steel table, combination)", () => {
    const std = `STAAD SPACE BEAM
UNIT FEET KIP
JOINT COORDINATES
1 0 0 0; 2 10 0 0; 3 20 0 0
MEMBER INCIDENCES
1 1 2 2
MEMBER PROPERTY AMERICAN
1 2 TABLE ST W12X26
CONSTANTS
E STEEL ALL
POISSON STEEL ALL
SUPPORTS
1 3 PINNED
LOAD 1 LOADTYPE DEAD TITLE DEAD
MEMBER LOAD
1 2 UNI GY -1.0
LOAD 2 LOADTYPE LIVE TITLE LIVE
JOINT LOAD
2 FY -5
LOAD COMBINATION 101 D + L
1 1.0 2 1.0
PERFORM ANALYSIS
FINISH`;
    const m = readStaad(std);
    expect(m.title).toBe("BEAM");
    expect(m.model.els.length).toBe(2);
    expect(m.memberNo).toEqual([1, 2]);
    // simple span 20 ft, 1 kip/ft: 10 kip at each support; mid deflection 5wL⁴/(384EI)
    const R1 = m.sol.cases[0].R[0][2];
    expect(R1).toBeCloseTo(10000, 3);
    const d = (5 * (1000 / 12) * 240 ** 4) / (384 * 29e6 * 204);
    expect(m.sol.cases[0].d[1][2]).toBeCloseTo(-d, 3);
    // 5 kip at mid: 2.5 kip each support; combination label and factors
    expect(m.sol.cases[1].R[2][2]).toBeCloseTo(2500, 3);
    expect(m.combos[0]).toEqual({ label: "101 D + L", factors: { "1 DEAD": 1, "2 LIVE": 1 } });

    // STAAD output: reactions in kip, joint number on the first row only, combination 101
    const anl = `
   STAAD SPACE BEAM                                         -- PAGE NO.    3
  SUPPORT REACTIONS -UNIT KIP  FEET    STRUCTURE TYPE = SPACE
  -----------------

  JOINT  LOAD   FORCE-X   FORCE-Y   FORCE-Z     MOM-X     MOM-Y     MOM Z

      1    1       0.00     10.00      0.00      0.00      0.00      0.00
           2       0.00      2.50      0.00      0.00      0.00      0.00
         101       0.00     12.60      0.00      0.00      0.00      0.00
      3    1       0.00     10.00      0.00      0.00      0.00      0.00

  ************** END OF LATEST ANALYSIS RESULT **************

  JOINT DISPLACEMENT (INCH RADIANS)    STRUCTURE TYPE = SPACE
  ------------------
 JOINT  LOAD   X-TRANSL   Y-TRANSL   Z-TRANSL   X-ROTAN   Y-ROTAN   Z-ROTAN
      2    1     0.00000   -${d.toFixed(5)}    0.00000   0.00000   0.00000   0.00000
`;
    const imp = parseResults(anl, m);
    expect(imp.source).toBe("STAAD.Pro output");
    expect(imp.reactions).toHaveLength(4);
    expect(imp.reactions[2]).toEqual({ node: 0, case: "101 D + L", F: 12600 });
    const cmp = compareResults(m, imp);
    const combo = cmp.reactions.find((x) => x.case === "101 D + L")!;
    expect(combo.ours).toBeCloseTo(12500, 3);
    expect(combo.theirs).toBe(12600);
    expect(cmp.disp[0].ours).toBeCloseTo(cmp.disp[0].theirs, 4);
    expect(cmp.maxDiff.reactions).toBeCloseTo(0.8, 6);
  });

  it("SAP2000 export and a SAP2000 joint reactions table (CSV with a units row)", () => {
    const r = frame();
    const s2k = toSap2000(r, "Paden Drive");
    expect(s2k).toContain('TABLE:  "JOINT COORDINATES"');
    expect(s2k.match(/^ {3}Joint=\d+ {3}CoordSys/gm)).toHaveLength(r.model.nodes.length);
    expect(s2k).toContain("U12=0.3");
    expect(s2k.trim().endsWith("END TABLE DATA")).toBe(true);

    const ci = r.model.cases.findIndex((c) => c.id === "D");
    const sup = r.sol.cases[ci].R.flatMap((R, n) => (Math.abs(R[2]) > 1 ? [[n, R[2]] as const] : []));
    const csv = [
      "TABLE:  Joint Reactions",
      "Joint,OutputCase,CaseType,F1,F2,F3,M1,M2,M3",
      "Text,Text,Text,Kip,Kip,Kip,Kip-in,Kip-in,Kip-in",
      ...sup.map(([n, F]) => `${n + 1},D,LinStatic,0,0,${(F / 1000).toFixed(6)},0,0,0`),
      `${sup[0][0] + 1},ASD2,Combination,0,0,1,0,0,0`,
    ].join("\n");
    const imp = parseResults(csv, r);
    expect(imp.source).toBe("SAP2000 table");
    const cmp = compareResults(r, imp);
    expect(cmp.reactions.filter((x) => x.case === "D")).toHaveLength(sup.length);
    for (const x of cmp.reactions.filter((y) => y.case === "D")) expect(x.theirs).toBeCloseTo(x.ours, 2);
    expect(cmp.reactions.find((x) => x.case === r.combos[1].label)?.theirs).toBe(1000);

    const out = toCsv(r, "Paden Drive");
    expect(out).toContain("NODES");
    expect(out).toContain("REACTIONS (support nodes)");
  });
});
