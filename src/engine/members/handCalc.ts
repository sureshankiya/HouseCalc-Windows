/**
 * HC-# — hand-calculation sheet: free rows (headings, label / value lines with an optional D/C or
 * PASS / FAIL, tables) printed with the package's sheet header and footer. A check row counts in the
 * package summary like any other member check.
 */

import { governingCheck, type Check } from "../design/wood";
import type { MemberResultBase } from "./types";

export type HandCalcRow =
  | { type: "heading"; text: string }
  | { type: "row"; label: string; value: string; ratio?: number; pass?: boolean }
  | { type: "table"; caption?: string; head: string[]; rows: string[][] };

export interface HandCalcInput {
  id: string;
  mark: string;
  description: string;
  title: string;
  /** printed sheet number, e.g. "11A" (blank = the package sequence) */
  sheetLabel?: string;
  /** member id this sheet follows in the package */
  follows?: string;
  rows: HandCalcRow[];
  /** required member / result line */
  result: string;
}

export interface HandCalcResult extends MemberResultBase {
  kind: "handCalc";
  input: HandCalcInput;
}

export function designHandCalc(input: HandCalcInput): HandCalcResult {
  const checks: Check[] = input.rows.flatMap((r) => {
    if (r.type !== "row" || (r.ratio === undefined && r.pass === undefined)) return [];
    const ratio = r.ratio ?? (r.pass ? 0 : Infinity);
    const pass = r.pass ?? ratio <= 1 + 1e-9;
    return [{ name: r.label, demand: ratio, capacity: 1, ratio, combo: "—", unit: "", CD: 1, pass }];
  });
  const none: Check = {
    name: "Hand calculation",
    demand: 0,
    capacity: 1,
    ratio: 0,
    combo: "—",
    unit: "",
    CD: 1,
    pass: true,
  };
  return {
    id: input.id,
    mark: input.mark,
    kind: "handCalc",
    title: input.title || "Hand calculation",
    callout: input.result || input.title || "Hand calculation",
    pass: checks.every((c) => c.pass),
    governing: checks.length ? governingCheck(checks) : none,
    checks,
    reactions: [],
    loadLines: [],
    assumptions: [],
    flags: [],
    input,
  };
}
