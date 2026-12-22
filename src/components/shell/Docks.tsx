/** Docks of the workbench: result header of the selected member, member results table, status bar. */

import { useMemo, useState } from "react";
import { fmt } from "@/engine/core/fmt";
import type { CodeCycle } from "@/engine/core/codes";
import { ENGINE_VERSION } from "@/engine/version";
import type { ProjectDesign } from "@/engine/project";
import { analysisOf } from "@/lib/model3d";
import { STATUS } from "@/components/report/primitives";
import { spansText } from "@/components/sheets/PackageSheets";

type Outcome = ProjectDesign["outcomes"] extends Map<string, infer O> ? O : never;

const stateOf = (o: Outcome) => (o.error || !o.result ? "ERR" : o.result.pass ? "PASS" : "FAIL");
const COLOR = { PASS: STATUS.pass, FAIL: STATUS.fail, ERR: STATUS.warn } as const;

export function StateTag({ state }: { state: keyof typeof COLOR }) {
  return (
    <b className="text-[11px]" style={{ color: COLOR[state] }}>
      {state}
    </b>
  );
}

/** D/C as a bar to 1.0 with its value */
function Ratio({ r }: { r: number }) {
  const c = r > 1 ? STATUS.fail : r > 0.9 ? STATUS.warn : STATUS.pass;
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums">
      <span className="h-1.5 w-14 bg-neutral-200">
        <span className="block h-full" style={{ width: `${(Math.min(1, r) * 100).toFixed(1)}%`, backgroundColor: c }} />
      </span>
      {fmt(r, 2)}
    </span>
  );
}

/** result of the selected member, above its input */
export function MemberHeader({ o, onSheet }: { o: Outcome; onSheet: () => void }) {
  const r = o.result;
  return (
    <div className="space-y-1 border-b border-border bg-card px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold">
          {o.spec.mark} <span className="font-normal text-muted-foreground">{r?.title}</span>
        </span>
        <StateTag state={stateOf(o)} />
      </div>
      {r ? (
        <>
          <div>{r.callout}</div>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-muted-foreground" title={r.governing.name}>
              {r.governing.name}
            </span>
            <Ratio r={r.governing.ratio} />
          </div>
        </>
      ) : (
        <div className="text-destructive">{o.error}</div>
      )}
      <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={onSheet}>
        Open calculation sheet
      </button>
    </div>
  );
}

const HEAD = [
  "Mark",
  "Result",
  "D/C",
  "Member",
  "Size",
  "Span",
  "M, gov. comb.",
  "V, gov. comb.",
  "Δ max",
  "Governing check",
] as const;

/** every designed member with the peaks of its diagrams (governing combination, not the envelope); click a heading to sort */
export function ResultsTable({
  design,
  activeId,
  onSelect,
}: {
  design: ProjectDesign;
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 }>({ col: 2, dir: -1 });
  const rows = useMemo(
    () =>
      [...design.outcomes].map(([id, o]) => {
        const r = o.result;
        const d = r && analysisOf(r)?.diagrams;
        const peak = (...a: number[][]) => Math.max(0, ...a.flat().map(Math.abs));
        return {
          id,
          o,
          v: [
            o.spec.mark,
            stateOf(o),
            r ? r.governing.ratio : Infinity,
            r?.title ?? o.spec.kind,
            r?.callout ?? o.error ?? "",
            r ? spansText(r) : "",
            d ? peak(d.Mmax, d.Mmin) : -1,
            d ? peak(d.Vmax, d.Vmin) : -1,
            d ? peak(d.defl) : -1,
            r?.governing.name ?? "",
          ] as (string | number)[],
        };
      }),
    [design],
  );
  const sorted = useMemo(
    () =>
      [...rows].sort((a, b) => {
        const [x, y] = [a.v[sort.col], b.v[sort.col]];
        return (
          sort.dir *
          (typeof x === "number" && typeof y === "number"
            ? x === y
              ? 0
              : x - y
            : String(x).localeCompare(String(y), undefined, { numeric: true }))
        );
      }),
    [rows, sort],
  );
  const num = (v: string | number, dp: number, unit: string) =>
    typeof v === "number" && v >= 0 ? `${fmt(v, dp)} ${unit}` : "—";
  return (
    <table className="w-full border-collapse text-xs">
      <thead className="sticky top-0 z-10 bg-muted">
        <tr>
          {HEAD.map((h, i) => (
            <th
              key={h}
              className="border-b border-border px-2 py-1 text-left font-semibold"
              aria-sort={sort.col === i ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
            >
              <button
                type="button"
                className="whitespace-nowrap"
                onClick={() =>
                  setSort((s) => ({ col: i, dir: s.col === i ? (-s.dir as 1 | -1) : i === 2 || i > 5 ? -1 : 1 }))
                }
              >
                {h}
                {sort.col === i ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map(({ id, o, v }) => (
          <tr
            key={id}
            className={`cursor-pointer border-b border-border/60 ${id === activeId ? "bg-primary/10" : "hover:bg-muted"}`}
            onClick={() => onSelect(id)}
          >
            <td className="px-2 py-1 font-semibold">
              <button type="button">{v[0]}</button>
            </td>
            <td className="px-2 py-1">
              <StateTag state={stateOf(o)} />
            </td>
            <td className="whitespace-nowrap px-2 py-1">{o.result ? <Ratio r={o.result.governing.ratio} /> : "—"}</td>
            <td className="whitespace-nowrap px-2 py-1">{v[3]}</td>
            <td className="max-w-[260px] truncate px-2 py-1" title={String(v[4])}>
              {v[4]}
            </td>
            <td className="whitespace-nowrap px-2 py-1">{v[5]}</td>
            <td className="whitespace-nowrap px-2 py-1 tabular-nums">{num(v[6], 0, "lb-ft")}</td>
            <td className="whitespace-nowrap px-2 py-1 tabular-nums">{num(v[7], 0, "lb")}</td>
            <td className="whitespace-nowrap px-2 py-1 tabular-nums">{num(v[8], 3, "in")}</td>
            <td className="max-w-[260px] truncate px-2 py-1" title={String(v[9])}>
              {v[9]}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function StatusBar({ design, cycle, busy }: { design: ProjectDesign; cycle: CodeCycle; busy: boolean }) {
  const all = [...design.outcomes.values()];
  const n = { PASS: 0, FAIL: 0, ERR: 0 };
  for (const o of all) n[stateOf(o)]++;
  const max = all.reduce<Outcome | undefined>(
    (a, o) => (o.result && o.result.governing.ratio > (a?.result?.governing.ratio ?? -1) ? o : a),
    undefined,
  );
  const cell = "border-r border-white/15 px-3 last:border-r-0";
  return (
    <footer className="no-print flex h-6 shrink-0 items-center overflow-hidden whitespace-nowrap bg-[#16243a] text-[11px] text-slate-200">
      <span className={cell} aria-live="polite">
        {busy ? "Analysing…" : "Ready"}
      </span>
      <span className={cell}>
        {all.length} members — {n.PASS} pass, {n.FAIL} fail, {n.ERR} error
      </span>
      {max?.result ? (
        <span className={cell}>
          Max D/C {fmt(max.result.governing.ratio, 2)} ({max.spec.mark})
        </span>
      ) : null}
      <span className={`${cell} ml-auto border-l`}>
        {cycle.label} · {cycle.asce7} · {cycle.nds}
      </span>
      <span className={cell}>lb · ft · in</span>
      <span className={cell}>Engine {ENGINE_VERSION}</span>
    </footer>
  );
}
