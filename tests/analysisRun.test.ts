import { describe, expect, it } from "vitest";
import { hillsideHouseProject } from "@/lib/hillsideHouse";
import { runAnalysis } from "@/lib/analysisRun";
import { statics } from "@/lib/frameModel";
import { outputText } from "@/lib/outputFile";

describe("the analysis run", () => {
  const p = hillsideHouseProject();
  const said: string[] = [];
  const run = runAnalysis(p, (t) => said.push(t), new Date(2026, 0, 5, 9, 30));

  it("says what it does and counts what it found", () => {
    expect(said.some((t) => t.startsWith("Assembling and solving the stiffness matrix"))).toBe(true);
    expect(run.count).toEqual({ members: p.members.length, pass: p.members.length, fail: 0, error: 0 });
    expect(run.messages.filter((m) => m.kind === "error")).toEqual([]);
  });

  it("applied loads equal the reactions for every load case", () => {
    const s = statics(run.frame!);
    expect(s.length).toBeGreaterThan(4);
    expect(s.filter((c) => !c.ok)).toEqual([]);
  });

  it("the output file has every member and is plain text of one width", () => {
    const text = outputText(run.output);
    for (const m of p.members) expect(text).toContain(m.mark);
    expect(Math.max(...text.split("\n").map((l) => l.length))).toBeLessThanOrEqual(200);
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("tells about a failing member and one that cannot be designed", () => {
    const bad = structuredClone(p);
    const beam = bad.members.find((m) => m.kind === "beam")!;
    if (beam.kind === "beam") beam.spans = beam.spans.map(() => 60);
    const r = runAnalysis(bad, () => {});
    expect(r.count.fail + r.count.error).toBeGreaterThan(0);
    expect(r.messages.some((m) => m.kind !== "note" && m.text.includes(beam.mark))).toBe(true);
  });
});
