/**
 * Run analysis, as in STAAD.Pro and ETABS: the whole project designed and checked and its 3D frame solved in one
 * go, telling step by step what it does, with its errors, warnings and notes and an output file.
 */

import { fmt, markRanges } from "@/engine/core/fmt";
import { designProject } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { frameAvailable, validationItems } from "@/components/report/package";
import { analyseFrame, statics, type FrameResult } from "./frameModel";
import { checkModel } from "./modelCheck";
import { outputFile, type OutputSection } from "./outputFile";

/** one line of the progress; done: how much of this step, 0 to 1 (the line is written over until 1) */
export type Say = (text: string, done?: number) => void;

export interface Message {
  kind: "error" | "warning" | "note";
  text: string;
  /** the member to select */
  memberId?: string;
}

export interface AnalysisRun {
  messages: Message[];
  count: { members: number; pass: number; fail: number; error: number };
  output: OutputSection[];
  /** to show without solving it again */
  frame?: FrameResult;
}

/** a list of many marks: the first of them */
const some = (text: string) => {
  const all = text.split(", ");
  return all.length > 14 ? `${all.slice(0, 12).join(", ")} and ${all.length - 12} more` : text;
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function runAnalysis(p: Project, say: Say, at = new Date()): AnalysisRun {
  const messages: Message[] = [];
  const add = (kind: Message["kind"], text: string, memberId?: string) => messages.push({ kind, text, memberId });

  say(`Reading the project: ${p.members.length} members, ${p.structures.length} structure(s)`);
  if (!p.members.length) add("error", "The project has no members: draw or add a member first");
  say(p.lateral?.enabled ? "Load takedown, wind and seismic forces" : "Load takedown");
  let told = 0;
  const design = designProject(p, (n, of) => {
    const now = performance.now();
    if (n < of && now - told < 60) return;
    told = now;
    say(`Designing the members: ${n} of ${of}`, n / of);
  });
  if (design.lateralError) add("error", `Lateral analysis: ${design.lateralError}`);

  let frame: FrameResult | undefined;
  if (frameAvailable(p)) {
    try {
      frame = analyseFrame(p, design, say);
      say("Checking equilibrium: loads against reactions");
      for (const s of statics(frame))
        if (!s.ok)
          add("error", `3D frame, case ${s.id}: loads ${fmt(s.applied, 0)} lb, reactions ${fmt(s.R, 0)} lb: not equal`);
      const loose = frame.sol.auto.filter((a) => a.dof < 3);
      if (loose.length)
        add(
          "warning",
          `3D frame unstable: ${loose.length} translation(s) with no stiffness were held at joints ${[...new Set(loose.map((a) => a.node + 1))].join(", ")}`,
        );
    } catch (e) {
      add("error", `3D frame analysis: ${reason(e)}`);
    }
  } else add("note", "No 3D frame analysis: it needs two or more beams or posts placed in the 3D model");

  say("Checking the model and the load path");
  const count = { members: design.outcomes.size, pass: 0, fail: 0, error: 0 };
  for (const o of design.outcomes.values()) {
    const { id, mark } = o.spec;
    const g = o.result?.governing;
    if (!g) {
      count.error++;
      add("error", `${mark} has no design: ${o.error ?? "no result"}`, id);
    } else if (o.result!.pass) count.pass++;
    else {
      count.fail++;
      add("warning", `${mark} fails: ${g.name}, D/C ${fmt(g.ratio, 2)}${g.combo === "—" ? "" : ` (${g.combo})`}`, id);
    }
  }
  for (const w of design.lateral?.warnings ?? []) add("warning", `Lateral analysis: ${w}`);
  for (const f of checkModel(p, design)) if (f.kind !== "No design") add("warning", f.text, f.refs[0]?.id);
  for (const v of validationItems(p, design)) {
    if (/^(FAIL|Error|Members failing|\d+ item\(s\) marked)/.test(v.text)) continue;
    const input = v.text.startsWith("CHECK INPUT");
    const text = v.text.replace(/^(CHECK INPUT|VERIFY) — /, "");
    add(
      input || v.where === "Package" ? "warning" : "note",
      v.memberId ? `${v.where}: ${text}` : some(text),
      v.memberId,
    );
  }

  // one line for the same message of many members or places
  const marks = new Map(p.members.map((m) => [m.id, m.mark]));
  const same = new Map<string, { m: Message; text: string; marks: string[]; n: number }>();
  for (const m of messages) {
    const mark = m.memberId && marks.get(m.memberId);
    const text = mark && m.text.startsWith(mark) ? m.text.slice(mark.length) : m.text;
    const key = `${m.kind}|${text}`;
    const g = same.get(key) ?? { m, text, marks: [], n: 0 };
    same.set(key, g);
    g.n++;
    if (text !== m.text) g.marks.push(mark!);
  }
  const rank = { error: 0, warning: 1, note: 2 };
  const listed = [...same.values()]
    .map((g): Message => {
      const who = markRanges(g.marks).join(", ").replaceAll(" TO ", " to ");
      const places = new Set(g.marks).size < 2 && g.n > 1 ? ` (${g.n} places)` : "";
      return { ...g.m, text: who + g.text + places };
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind]);

  say("Writing the output file");
  const output = outputFile({ p, design, frame, messages: listed, count, at });
  return { messages: listed, count, output, frame };
}
