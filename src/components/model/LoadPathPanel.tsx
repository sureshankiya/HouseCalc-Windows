/**
 * Gravity load path found from the plan geometry: the links it proposes (new or already in the
 * project), the gaps where a support has nothing below it, the takedown reaching each post, column
 * and footing, and the connection at every joint. New links, the model builder's members and
 * connectors are added only on the engineer's click; existing links and members are kept.
 */

import { useMemo, useState } from "react";
import { linkHeaders } from "@/lib/linkHeaders";
import { fmt } from "@/engine/core/fmt";
import { LOAD_TYPES } from "@/engine/core/loads";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { connectionSchedule, createConnectors, placesOf } from "@/lib/connections";
import { autoLink, findLoadPath, takedown, type LinkProposal } from "@/lib/loadPath";
import { buildModel, type BuildResult } from "@/lib/modelBuilder";

type Tab = "links" | "gaps" | "takedown" | "connections";

const where = (q: LinkProposal) =>
  `${extent(q)}${q.link.taper ? `, × ${fmt(q.link.taper[0], 2)} to ${fmt(q.link.taper[1], 2)}` : ""}`;
const extent = (q: LinkProposal) =>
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
  onProject,
}: {
  project: Project;
  design: ProjectDesign;
  activeId?: string;
  onSelect: (id: string) => void;
  /** change the project (add links, the builder's members, connectors) */
  onProject?: (fn: (p: Project) => Project) => void;
}) {
  const [tab, setTab] = useState<Tab>("links");
  const [built, setBuilt] = useState<BuildResult>();
  const [jambs, setJambs] = useState<{ linked: string[]; open: string[] }>();
  const joints = useMemo(() => connectionSchedule(project, design), [project, design]);
  const suggested = joints.filter((j) => j.status === "suggested");
  const lp = useMemo(() => findLoadPath(project, design), [project, design]);
  const td = useMemo(() => takedown(project, design), [project, design]);
  const fresh = lp.proposals.filter((q) => q.status === "new");
  const seg = (on: boolean) =>
    `px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const cell = "border-b border-border/50 px-2 py-0.5";
  const types = LOAD_TYPES.filter((t) => td.some((r) => Math.abs(r.byType[t]) > 0.5));

  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50";
  const jt = LOAD_TYPES.filter((t) => joints.some((j) => Math.abs(j.R[t]) > 0.5));
  const head =
    tab === "links"
      ? ["Supported by", "Load from", "Support", "On the member", "Status"]
      : tab === "gaps"
        ? ["Member", "Support", "Plan X, Y, EL (ft)", "Finding"]
        : tab === "takedown"
          ? ["Member", ...types.map((t) => t), "Unit", "From"]
          : ["Mark", "Joint", "Places", "Connection", ...jt, "Max down (ASD)", "Net uplift", "Made with", "D/C"];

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
          <button type="button" className={seg(tab === "connections")} onClick={() => setTab("connections")}>
            Connections ({joints.length})
          </button>
        </div>
        {onProject ? (
          <>
            <button
              type="button"
              disabled={!fresh.length}
              className={btn}
              onClick={() => onProject((p) => autoLink(p).project)}
            >
              Add {fresh.length} new link{fresh.length === 1 ? "" : "s"}
            </button>
            <button
              type="button"
              className={btn}
              title="Adds the links, a post / bearing wall / footing under every unsupported bearing down to the soil, stud packs under point loads, and sizes what it adds"
              onClick={() => {
                const r = buildModel(project);
                setBuilt(r);
                onProject(() => r.project);
              }}
            >
              Build model (close every gap)
            </button>
            <button
              type="button"
              className={btn}
              title="Each header whose ends are not carried goes to the jambs of the wall opening of its width on its level, with a stud pack at each jamb, and the packs to the footing under the wall"
              onClick={() => {
                const r = linkHeaders(project);
                setJambs(r);
                onProject(() => r.project);
              }}
            >
              Link headers to jambs and footing
            </button>
            <button
              type="button"
              disabled={!suggested.length}
              className={btn}
              title="Hangers, caps, bases and ties from the hardware list; shear tabs, base plates and bearing plates at the lightest size that passes. Each gets its own calculation sheet."
              onClick={() => onProject((p) => createConnectors(p, joints))}
            >
              Create {suggested.length} connection{suggested.length === 1 ? "" : "s"}
            </button>
          </>
        ) : null}
        <span className="text-xs text-muted-foreground">
          {tab === "links"
            ? `${fresh.length} new, ${lp.proposals.filter((q) => q.status === "exists").length} already in the project, ${
                lp.proposals.filter((q) => q.status === "covered").length
              } covered by the member's own entered loads, ${
                lp.proposals.filter((q) => q.status === "elsewhere").length
              } already carried by a link to another member (neither added — no double counting)${
                lp.manualOnly.length
                  ? `; kept, not seen in the geometry: ${lp.manualOnly.map((m) => `${m.receiverMark} ← ${m.sourceMark}`).join(", ")}`
                  : ""
              }. Existing links are never removed.`
            : tab === "gaps"
              ? "Supports with nothing below them, and members whose design span differs from the plan."
              : tab === "takedown"
                ? "Unfactored load arriving through links, by load type (posts, columns, pads: lb; strip footings: plf)."
                : "Every joint of the load path, same connection same mark: demand (unfactored, governing ASD down and net uplift) and what makes it: a designed connection, hardware from the list (published allowables), a code fastening or typical detail, or to select where nothing listed fits."}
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
                      {q.status === "new"
                        ? "NEW"
                        : q.status === "covered"
                          ? "covered by entered load"
                          : q.status === "elsewhere"
                            ? "project links it to another member — check"
                            : "in project"}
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
                : tab === "connections"
                  ? joints.map((j, i) => (
                      <tr
                        key={i}
                        className={`cursor-pointer hover:bg-muted ${j.receiverId === activeId ? "bg-blue-50" : ""}`}
                        onClick={() => onSelect(j.designId ?? j.sourceId)}
                      >
                        <td className={`${cell} font-semibold`}>{j.mark}</td>
                        <td className={cell}>
                          {j.sourceMark} {j.supportName} → {j.receiverMark}
                        </td>
                        <td className={cell}>{placesOf(j) || "—"}</td>
                        <td className={cell}>{j.type}</td>
                        {jt.map((t) => (
                          <td key={t} className={cell}>
                            {fmt(j.R[t], 0)}
                          </td>
                        ))}
                        <td className={cell}>
                          {fmt(j.down.R, 0)} {j.unit} ({j.down.combo})
                        </td>
                        <td className={cell}>{j.uplift ? `${fmt(j.uplift.R, 0)} ${j.unit}` : "—"}</td>
                        <td className={`${cell} ${j.status === "select" ? "font-semibold" : ""}`}>{j.hardware}</td>
                        <td className={`${cell} ${(j.dc ?? 0) > 1 ? "font-semibold text-red-700" : ""}`}>
                          {j.dc === undefined ? "—" : fmt(j.dc, 2)}
                        </td>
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
      {jambs ? (
        <div className="rounded border border-border p-2 text-xs">
          <p className="font-semibold">Headers linked: {jambs.linked.length ? jambs.linked.join("; ") : "none"}</p>
          {jambs.open.length ? <p>Still open: {jambs.open.join("; ")}</p> : null}
        </div>
      ) : null}
      {built ? (
        <div className="rounded border border-border p-2 text-xs">
          <p className="font-semibold">
            Model builder: {built.links} link{built.links === 1 ? "" : "s"}, {built.added.length} member
            {built.added.length === 1 ? "" : "s"} and {built.packs.length} stud pack
            {built.packs.length === 1 ? "" : "s"} added; each added member is marked VERIFY (not on the drawings).
          </p>
          <ul className="max-h-40 list-disc overflow-auto pl-5">
            {[...built.added, ...built.packs].map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          {built.unsized.length ? <p>Still not passing at the largest size tried: {built.unsized.join(", ")}</p> : null}
          {built.left.length ? (
            <p>
              Left for the engineer (input slips, not missing members):{" "}
              {built.left.map((g) => `${g.mark} ${g.support}`).join(", ")} — see Gaps.
            </p>
          ) : null}
        </div>
      ) : null}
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
