/** Blocks shared by every member sheet: loads, reactions, summary, result, final summary, assumptions, notes. */

import { useContext } from "react";
import type React from "react";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import { LOAD_TYPES } from "@/engine/core/loads";
import { provenanceLabel, type AssumptionEntry } from "@/engine/core/provenance";
import type { Check } from "@/engine/design/wood";
import type { LoadLine, MemberReaction, MemberResultBase } from "@/engine/members";
import {
  B,
  DataTable,
  Flag,
  useFinal,
  NotesContext,
  RefsContext,
  NotesList,
  scrubText,
  ResultBlock,
  SectionHead,
  SummaryTable,
  TextRow,
  TR,
  eq,
  IssueContext,
  useCompact,
} from "../report/primitives";
import { LOAD_NAME } from "../report/diagramColors";
import { DESIGN_AID, f0, f2, f3, rich, unitOf } from "./common";

/** "325.2 plf from 0.00 ft to 3.00 ft", "214 lb at 3.00 ft" → where it acts */
const PLACED = /^-?[\d.,]+ (?:plf|lb) ((?:from|at) .+)$/;
/** more placed loads than this print as one table: a row per source and position, a column per load type */
const TABLE_FROM = 12;

function LoadTable({ lines }: { lines: LoadLine[] }) {
  const types = LOAD_TYPES.filter((t) => lines.some((l) => l.type === t));
  const rows = new Map<string, LoadLine[]>();
  for (const l of lines) {
    const k = [l.label, l.verify, l.unit, l.expr.match(PLACED)![1]].join("|");
    rows.set(k, [...(rows.get(k) ?? []), l]);
  }
  const seen = new Set<string>();
  return (
    <DataTable
      caption="Loads by source and position, unfactored"
      head={["Source", "Position", "Unit", ...types]}
      align={["left", "left", "left", ...types.map(() => "right" as const)]}
      small
      rows={[...rows.values()].map((g) => {
        const l = g[0];
        const first = !seen.has(l.label);
        seen.add(l.label);
        return [
          first ? rich(l.label) : "",
          <>
            {l.expr.match(PLACED)![1]}
            {l.verify ? <Flag> (override — VERIFY)</Flag> : null}
          </>,
          l.unit === "plf" ? "lb/ft" : l.unit,
          ...types.map((t) => {
            const v = g.filter((x) => x.type === t);
            return v.length
              ? fmt(
                  v.reduce((s, x) => s + x.value, 0),
                  l.unit === "plf" ? 1 : 0,
                )
              : "—";
          }),
        ];
      })}
    />
  );
}

/** compact: point loads of one source with the same values at several places, on one line */
function samePoints(all: LoadLine[]) {
  const at = /^(-?[\d,.]+) lb at ([\d,.]+) ft$/;
  const by = new Map<string, Map<string, Map<string, number>>>();
  for (const l of all) {
    const m = at.exec(l.expr);
    if (!m || l.unit !== "lb" || l.verify) continue;
    const xs = by.get(l.label) ?? new Map<string, Map<string, number>>();
    const v = xs.get(m[2]) ?? new Map<string, number>();
    v.set(l.type, (v.get(l.type) ?? 0) + l.value);
    xs.set(m[2], v);
    by.set(l.label, xs);
  }
  const merged: Array<{ label: string; text: string }> = [];
  const used = new Set<string>();
  for (const [label, xs] of by) {
    const sig = new Map<string, string[]>();
    for (const [x, v] of xs) {
      const k = [...v].map(([t, P]) => `${t} ${fmt(P, 0)}`).join(", ");
      sig.set(k, [...(sig.get(k) ?? []), x]);
    }
    for (const [k, list] of sig)
      if (list.length > 1) {
        merged.push({ label, text: `${k} lb at ${list.slice(0, -1).join(", ")} and ${list[list.length - 1]} ft` });
        for (const x of list) used.add(`${label}|${x}`);
      }
  }
  const rest = all.filter((l) => {
    const m = at.exec(l.expr);
    return !(m && l.unit === "lb" && !l.verify && used.has(`${l.label}|${m[2]}`));
  });
  return { merged, rest };
}

export function LoadLines({ lines: given, title = "Applied loading" }: { lines: LoadLine[]; title?: string }) {
  const { merged, rest } = useCompact() ? samePoints(given) : { merged: [], rest: given };
  const all = rest;
  const placed = all.filter((l) => PLACED.test(l.expr));
  const table = placed.length > TABLE_FROM;
  const lines = table ? all.filter((l) => !placed.includes(l)) : all;
  // the load types of one source follow each other: its name prints once, and they stay on one page
  const sameAsNext = (i: number) =>
    !!lines[i + 1] && lines[i]?.label === lines[i + 1].label && lines[i].verify === lines[i + 1].verify;
  return (
    <>
      <SectionHead title={title} />
      {all.length === 0 && !merged.length ? <TextRow italic>No applied loads.</TextRow> : null}
      {merged.map((g, i) => (
        <TR key={`m${i}`} desc={rich(g.label)} expr={<>{g.text}</>} />
      ))}
      {table ? <LoadTable lines={placed} /> : null}
      {lines.map((l, i) => (
        <TR
          key={i}
          keepNext={sameAsNext(i)}
          desc={
            sameAsNext(i - 1) ? null : (
              <>
                {rich(l.label)}
                {l.verify ? <Flag> (override — VERIFY)</Flag> : null}
              </>
            )
          }
          expr={
            <>
              {LOAD_NAME[l.type]}: {rich(l.expr)}
              {eq(
                `${fmt(l.value, l.unit === "lb" || l.unit === "lb-ft" ? 0 : 2)} ${l.unit === "plf" ? "lb/ft" : l.unit}`,
              )}
            </>
          }
        />
      ))}
    </>
  );
}

export function ReactionTable({
  reactions,
  title = "Reactions delivered (unfactored, by load type)",
  perFoot,
}: {
  reactions: MemberReaction[];
  title?: string;
  perFoot?: boolean;
}) {
  const used = LOAD_TYPES.filter((t) => reactions.some((r) => Math.abs(r.byType[t]) > 1e-6));
  const down = reactions.some((r) => r.Wdown);
  return (
    <DataTable
      caption={title}
      head={[
        "Support",
        ...used.map((t) => `R${t}${t === "W" && down ? " up" : ""} (lb)`),
        ...(down ? ["RW down (lb)"] : []),
        "Max down (lb)",
        "Min net (lb)",
        ...(perFoot ? ["Per ft of support (plf)"] : []),
      ]}
      align={[
        "left",
        ...used.map(() => "right" as const),
        ...(down ? ["right" as const] : []),
        "right",
        "right",
        "left",
      ]}
      rows={reactions.map((r) => [
        r.name,
        ...used.map((t) => f0(r.byType[t])),
        ...(down ? [f0(r.Wdown?.P ?? r.byType.W)] : []),
        `${f0(r.maxDown)} (${r.maxDownCombo})`,
        r.minNet < -1e-6 ? <Flag key="u">{`${f0(r.minNet)} uplift (${r.minNetCombo})`}</Flag> : `${f0(r.minNet)}`,
        ...(perFoot && r.perFoot
          ? [
              [
                ...used.map((t) => `${t} ${f0(r.perFoot![t])}`),
                ...(r.Wdown?.w !== undefined ? [`W down ${f0(r.Wdown.w)}`] : []),
              ].join(", "),
            ]
          : perFoot
            ? ["—"]
            : []),
      ])}
    />
  );
}

export const checkUnit = (c: Check) => unitOf(c.unit);

export function fmtDemand(c: Check) {
  const u = checkUnit(c);
  const d =
    c.unit === "in"
      ? f3(c.demand)
      : c.unit === ""
        ? f3(c.demand)
        : c.unit === "nails"
          ? f2(c.demand)
          : fmt(c.demand, c.unit === "lb" || c.unit === "lb-ft" ? 0 : c.unit.startsWith("in²") ? 3 : 1);
  return u ? `${d} ${u}` : d;
}

export function fmtCapacity(c: Check) {
  const u = checkUnit(c);
  const d =
    c.unit === "in"
      ? f3(c.capacity)
      : c.unit === ""
        ? fmt(c.capacity, c.capacity >= 10 ? 0 : 2)
        : c.unit === "nails"
          ? f0(c.capacity)
          : fmt(c.capacity, c.unit === "lb" || c.unit === "lb-ft" ? 0 : c.unit.startsWith("in²") ? 3 : 1);
  return u ? `${d} ${u}` : d;
}

export function ChecksSummary({ checks }: { checks: Check[] }) {
  if (useCompact()) return null;
  return (
    <SummaryTable
      title="Governing checks summary"
      rows={checks.map((c) => [
        `${c.name}${c.combo && c.combo !== "—" ? ` [${c.combo}]` : ""}`,
        fmtDemand(c),
        fmtCapacity(c),
        Number.isFinite(c.ratio) ? f3(c.ratio) : "—",
        c.pass,
      ])}
    />
  );
}

export function MemberResult({ r, extra }: { r: MemberResultBase; extra?: React.ReactNode[] }) {
  const g = r.governing;
  const lines: React.ReactNode[] = [
    <>
      Required member: <b>{r.callout}</b>
    </>,
    <>
      Governing: {g.name}
      {g.combo && g.combo !== "—" ? ` (${g.combo})` : ""} — D/C = <b>{f3(g.ratio)}</b>
    </>,
    ...(extra ?? []),
  ];
  if (!r.pass && r.alternatives) {
    const a = r.alternatives;
    if (a.lightest)
      lines.push(
        <>
          Lightest passing size (same grade, same spacing): <b>{a.lightest}</b>
        </>,
      );
    if (a.maxSpacing !== undefined)
      lines.push(
        <>
          Largest passing standard spacing at this span: <b>{fmt(a.maxSpacing, a.maxSpacing % 1 ? 1 : 0)} in. o.c.</b>
        </>,
      );
    if (a.maxSpan !== undefined)
      lines.push(
        <>
          Maximum span for this size and spacing: <b>{fmtFtIn(a.maxSpan)}</b>
        </>,
      );
    if (!a.lightest && a.maxSpacing === undefined && a.maxSpan === undefined)
      lines.push(<>No passing alternative in the standard list — revise framing.</>);
  }
  const notes = useContext(NotesContext);
  const ref = useContext(RefsContext);
  const note = notes.byId[r.id] && ref(notes.byId[r.id]);
  return (
    <>
      <ResultBlock pass={r.pass} lines={lines} />
      {note ? (
        <tr className="avoid-break">
          <td colSpan={2} className="px-1 pb-2">
            <div
              className="whitespace-pre-line px-2 py-1 text-[9.5pt] leading-snug"
              style={{ border: `1px solid ${notes.color}`, color: notes.color }}
            >
              <b>Note:</b> {note}
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function FinalSummary({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  const compact = useCompact();
  const final = useFinal();
  if (compact) return null;
  // issued as final: no verification row
  if (final) rows = rows.filter(([a]) => !/verification/i.test(a));
  return <DataTable caption="Final design summary" head={["Item", "Design"]} rows={rows.map(([a, b]) => [a, b])} />;
}

/** source of an input as issued: the reference itself, no "Default" / "UNCONFIRMED" wording */
export function issuedSource(p: AssumptionEntry["provenance"]): string {
  switch (p.kind) {
    case "default": {
      // the reference only: qualifiers after " — " are working notes
      const s = scrubText(p.source)
        .replace(/^assumed(?:\s*[—–]\s*)?/i, "")
        .replace(/^field verify\b/i, "Existing construction; field verify")
        .split(/\s+—\s+/)[0];
      const word: Record<string, string> = {
        engineer: "Engineer of Record",
        method: "Design method",
        statics: "Statics",
        manufacturer: "Manufacturer",
        "loads sheet": "Loads sheet",
        "not on the drawings": "Engineer of Record",
        "Tedds convention": "Design convention",
        "existing condition": "Existing construction",
      };
      const t = word[s] ?? s;
      return t ? t.charAt(0).toUpperCase() + t.slice(1) : "Engineer of Record";
    }
    case "user":
      return "Engineer of Record";
    case "drawing":
      return `Drawing ${p.sheet}`;
    case "override":
      return "Engineer of Record";
  }
}

/** pending-input rows ("Inputs not yet entered") do not print on an issued package */
export const issuedAssumptions = (items: AssumptionEntry[], final: boolean) =>
  final ? items.filter((a) => a.item !== "Inputs not yet entered") : items;

export const assumptionKey = (a: AssumptionEntry) => `${a.item}|${a.value}`;

/** assumptions that two or more members share, with the members' marks: printed once in a compact report */
export function sharedAssumptions(results: Array<{ mark: string; assumptions: AssumptionEntry[] }>) {
  const by = new Map<string, { a: AssumptionEntry; marks: string[] }>();
  for (const r of results)
    for (const a of r.assumptions) {
      const k = assumptionKey(a);
      const g = by.get(k) ?? { a, marks: [] };
      if (!g.marks.includes(r.mark)) g.marks.push(r.mark);
      by.set(k, g);
    }
  return [...by.values()].filter((g) => g.marks.length > 1);
}

export function AssumptionRows({ items }: { items: AssumptionEntry[] }) {
  const compact = useCompact();
  const final = useFinal();
  const { shared } = useContext(IssueContext);
  // compact: only this member's own; the shared ones are in the design criteria
  if (compact) items = items.filter((a) => !shared?.has(assumptionKey(a)));
  items = issuedAssumptions(items, final);
  if (!items.length) return null;
  return (
    <>
      <SectionHead title={final ? "Design inputs" : "Assumptions & overrides"} />
      <DataTable
        head={["Item", "Value", final ? "Basis" : "Source"]}
        rows={items.map((a) =>
          final
            ? [a.item, scrubText(a.value), issuedSource(a.provenance)]
            : [
                a.item,
                a.verify || a.provenance.kind === "override" ? <Flag key="v">{a.value}</Flag> : a.value,
                <>
                  {provenanceLabel(a.provenance)}
                  {a.verify ? <Flag> — VERIFY</Flag> : null}
                </>,
              ],
        )}
      />
    </>
  );
}

export function SpecificNotes({ flags }: { flags: string[] }) {
  const compact = useCompact();
  const final = useFinal();
  if (compact) return null;
  if (final) flags = flags.filter((f) => !f.startsWith("REQUIRED INPUT"));
  if (!flags.length) return null;
  return (
    <NotesList
      title="Specific notes"
      notes={flags.map((f, i) => (f.includes("VERIFY") ? <Flag key={i}>{f}</Flag> : f))}
    />
  );
}

export function LimitationNotes({ notes }: { notes: React.ReactNode[] }) {
  const compact = useCompact();
  const final = useFinal();
  if (compact) return null;
  return <NotesList notes={final ? notes : [...notes, <b key="aid">{DESIGN_AID}</b>]} />;
}

export function govDeflection(r: MemberResultBase): string {
  const c = r.checks.filter((k) => k.name.startsWith("Deflection")).sort((a, b) => b.ratio - a.ratio)[0];
  return c
    ? `${f3(c.demand)} in ≤ ${f3(c.capacity)} in (${c.name.replace("Deflection, ", "")}, D/C ${f3(c.ratio)})`
    : "—";
}

export { B };
