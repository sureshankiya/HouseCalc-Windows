/**
 * Gravity load path found from the plan geometry: the links it proposes (new or already in the
 * project), the gaps where a support has nothing below it, and the takedown reaching each post,
 * column and footing. New links are added only on the engineer's click; existing links are kept.
 */

import { useMemo, useState } from "react";
import { fmt } from "@/engine/core/fmt";
import { LOAD_TYPES } from "@/engine/core/loads";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { findLoadPath, takedown, type LinkProposal } from "@/lib/loadPath";

type Tab = "links" | "gaps" | "takedown";

const where = (q: LinkProposal) =>
  q.link.kind === "point"
    ? `point at ${fmt(q.link.x ?? 0, 2)} ft`
    : q.link.x1 !== undefined
      ? `line ${fmt(q.link.x1, 2)}–${fmt(q.link.x2 ?? 0, 2)} ft`
      : "line, full length";

export function LoadPathPanel({
  project,
  design,
  activeId,
  onSelect,
  onApply,
}: {
  project: Project;
  design: ProjectDesign;
  activeId?: string;
  onSelect: (id: string) => void;
  onApply?: (proposals: LinkProposal[]) => void;
}) {
  const [tab, setTab] = useState<Tab>("links");
  const lp = useMemo(() => findLoadPath(project, design), [project, design]);
  const td = useMemo(() => takedown(project, design), [project, design]);
  const fresh = lp.proposals.filter((q) => q.status === "new");
  const seg = (on: boolean) =>
    `px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const cell = "border-b border-border/50 px-2 py-0.5";
  const types = LOAD_TYPES.filter((t) => td.some((r) => Math.abs(r.byType[t]) > 0.5));

  const head =
    tab === "links"
      ? ["Supported by", "Load from", "Support", "On the member", "Status"]
      : tab === "gaps"
        ? ["Member", "Support", "Plan X, Y, EL (ft)", "Finding"]
        : ["Member", ...types.map((t) => t), "Unit", "From"];

  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold">Load path (from plan geometry)</span>
        <div className="inline-flex overflow-hidden rounded-md border border-border">
          <button type="button" className={seg(tab === "links")} onClick={() => setTab("links")}>
            Links ({lp.proposals.length})
          </button>
          <button type="button" className={seg(tab === "gaps")} onClick={() => setTab("gaps")}>
            Gaps ({lp.issues.length})
          </button>
          <button type="button" className={seg(tab === "takedown")} onClick={() => setTab("takedown")}>
            Takedown ({td.length})
          </button>
        </div>
        {onApply ? (
          <button
            type="button"
            disabled={!fresh.length}
            className="rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
            onClick={() => onApply(lp.proposals)}
          >
            Add {fresh.length} new link{fresh.length === 1 ? "" : "s"}
          </button>
        ) : null}
        <span className="text-xs text-muted-foreground">
          {tab === "links"
            ? `${fresh.length} new, ${lp.proposals.filter((q) => q.status === "exists").length} already in the project, ${
                lp.proposals.filter((q) => q.status === "covered").length
              } covered by the member's own entered loads (not added — no double counting)${
                lp.manualOnly.length
                  ? `; kept, not seen in the geometry: ${lp.manualOnly.map((m) => `${m.receiverMark} ← ${m.sourceMark}`).join(", ")}`
                  : ""
              }. Existing links are never removed.`
            : tab === "gaps"
              ? "Supports with nothing below them, and members whose design span differs from the plan."
              : "Unfactored load arriving through links, by load type (posts, columns, pads: lb; strip footings: plf)."}
        </span>
      </div>
      <div className="max-h-80 overflow-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-card">
            <tr>
              {head.map((h) => (
                <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tab === "links"
              ? lp.proposals.map((q, i) => (
                  <tr
                    key={i}
                    className={`cursor-pointer hover:bg-muted ${q.receiverId === activeId ? "bg-blue-50" : ""}`}
                    onClick={() => onSelect(q.receiverId)}
                  >
                    <td className={cell}>{q.receiverMark}</td>
                    <td className={cell}>{q.sourceMark}</td>
                    <td className={cell}>{q.supportName}</td>
                    <td className={cell}>{where(q)}</td>
                    <td className={`${cell} ${q.status === "new" ? "font-semibold" : "text-muted-foreground"}`}>
                      {q.status === "new" ? "NEW" : q.status === "covered" ? "covered by entered load" : "in project"}
                    </td>
                  </tr>
                ))
              : tab === "gaps"
                ? lp.issues.map((g, i) => (
                    <tr
                      key={i}
                      className={`cursor-pointer hover:bg-muted ${g.memberId === activeId ? "bg-blue-50" : ""}`}
                      onClick={() => onSelect(g.memberId)}
                    >
                      <td className={cell}>{g.mark}</td>
                      <td className={cell}>{g.support}</td>
                      <td className={cell}>{g.at.map((v) => fmt(v, 2)).join(", ")}</td>
                      <td className={cell}>{g.text}</td>
                    </tr>
                  ))
                : td.map((r) => (
                    <tr
                      key={r.id}
                      className={`cursor-pointer hover:bg-muted ${r.id === activeId ? "bg-blue-50" : ""}`}
                      onClick={() => onSelect(r.id)}
                    >
                      <td className={cell}>{r.mark}</td>
                      {types.map((t) => (
                        <td key={t} className={cell}>
                          {fmt(r.byType[t], 0)}
                        </td>
                      ))}
                      <td className={cell}>{r.unit}</td>
                      <td className={cell}>{r.sources.join(", ")}</td>
                    </tr>
                  ))}
          </tbody>
        </table>
      </div>
      {lp.notes.length ? (
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          {lp.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
