/**
 * 3D frame analysis of the placed members (src/lib/frameModel.ts): the model's size, the member-by-member
 * design against the frame (moments, shears, post loads, footing loads, same ASD combinations), the
 * footing reactions by load type, and the supports the frame had to add (gaps, loads entered on the receiver).
 */

import { useState } from "react";
import { fmt } from "@/engine/core/fmt";
import type { Project } from "@/engine/project";
import type { FrameLevel } from "@/lib/etabs";
import { CAST_NOTES, castTables } from "@/lib/frameConcrete";
import { CASE_IDS, lateralNotes, lateralTables, type LateralTable } from "@/lib/frameLateral";
import type { FrameResult } from "@/lib/frameModel";
import { designBars, type BarChoice } from "@/lib/autosize";
import { soilNotes, soilTables, subgrade } from "@/lib/frameSoil";
import { NumberInput } from "../editors/fields";
import { ExchangePanel } from "./ExchangePanel";

type Tab = "compare" | "concrete" | "lateral" | "supports" | "notes" | "exchange";

export function FramePanel({
  frame,
  error,
  busy,
  on,
  onToggle,
  activeId,
  onSelect,
  project,
  onProject,
  levels,
}: {
  project: Project;
  onProject?: (change: (p: Project) => Project) => void;
  levels: FrameLevel[];
  frame?: FrameResult;
  error?: string;
  /** a newer one is being solved */
  busy: boolean;
  on: boolean;
  onToggle: (on: boolean) => void;
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  const [chosen, setTab] = useState<Tab>("compare");
  // the concrete tab goes with its switch
  const tab = chosen === "concrete" && !frame?.concrete ? "compare" : chosen;
  const [only, setOnly] = useState(false);
  const seg = (v: boolean) =>
    `px-3 py-1 text-xs ${v ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted";
  const cell = "border-b border-border/50 px-2 py-0.5";
  const th = "border-b border-border px-2 py-1 text-left font-semibold";
  const report = onProject ? (
    <label className="inline-flex items-center gap-1">
      <input
        type="checkbox"
        checked={!!project.frameReport}
        onChange={(e) => onProject((p) => ({ ...p, frameReport: e.target.checked }))}
      />{" "}
      Include in calculation package
    </label>
  ) : null;
  const [bars, setBars] = useState<{ step?: string; choices?: BarChoice[] }>({});
  const design = async () => {
    setBars({ step: "Designing the reinforcement…" });
    const { members, choices } = await designBars(project, (i, n) =>
      setBars({ step: `Designing the reinforcement: member ${i + 1} of ${n}` }),
    );
    const by = new Map(members.map((m) => [m.id, m]));
    onProject?.((p) => ({ ...p, members: p.members.map((m) => by.get(m.id) ?? m) }));
    setBars({ choices });
  };
  const { ks, source } = subgrade(project);
  const springs = onProject ? (
    <span className="inline-flex items-center gap-1">
      <label className="inline-flex items-center gap-1">
        <input
          type="checkbox"
          checked={!!project.footingSprings}
          onChange={(e) => onProject((p) => ({ ...p, footingSprings: e.target.checked || undefined }))}
        />{" "}
        Footings on soil springs
      </label>
      {project.footingSprings ? (
        <label className="inline-flex items-center gap-1" title={`k_s = ${fmt(ks, 1)} lb/in³, ${source}`}>
          k_s
          <span className="w-16">
            <NumberInput
              value={project.criteria.soil.ks}
              allowEmpty
              late
              min={1}
              onChange={(v) =>
                onProject((p) => ({
                  ...p,
                  criteria: { ...p.criteria, soil: { ...p.criteria.soil, ks: v || undefined } },
                }))
              }
            />
          </span>
          lb/in³{project.criteria.soil.ks ? "" : ` (empty: ${fmt(ks, 1)} from the soil bearing value)`}
        </label>
      ) : null}
    </span>
  ) : null;
  const has = (kind: string) => project.members.some((m) => m.kind === kind);
  const joints =
    onProject && has("concreteBeam") && has("concreteColumn") ? (
      <label
        className="inline-flex items-center gap-1"
        title="No hinge where a concrete beam meets a concrete column; both checked with the moments of the frame"
      >
        <input
          type="checkbox"
          checked={!!project.rigidConcrete}
          onChange={(e) => onProject((p) => ({ ...p, rigidConcrete: e.target.checked || undefined }))}
        />{" "}
        Concrete beams and columns cast together
      </label>
    ) : null;
  const row = (id: string | undefined) => `cursor-pointer hover:bg-muted ${id && id === activeId ? "bg-blue-50" : ""}`;

  const table = (t: LateralTable) => (
    <table key={t.title} className="w-full border-collapse text-xs">
      <caption className="px-2 pb-0.5 text-left font-semibold">{t.title}</caption>
      <thead>
        <tr>
          {t.head.map((h, i) => (
            <th key={i} className={th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((q, i) => (
          <tr key={i} className={q.id ? row(q.id) : ""} onClick={() => q.id && onSelect(q.id)}>
            {q.cells.map((c, j) => (
              <td key={j} className={cell}>
                {c}
              </td>
            ))}
            {q.pass === undefined ? null : (
              <td className={`${cell} font-semibold ${q.pass ? "text-green-700" : "text-red-700"}`}>
                {q.pass ? "OK" : "FAIL"}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );

  if (!on)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card p-2 text-xs">
        <span className="font-semibold">3D frame analysis</span>
        <button type="button" className={btn} onClick={() => onToggle(true)}>
          Run 3D frame analysis
        </button>
        {report}
        {springs}
        {joints}
        <span className="text-muted-foreground">
          Solves the whole structure at once (direct stiffness, 6 DOF per node, as ETABS / STAAD.Pro frames): beams
          continuous over their supports, posts, walls as stud piers, footings as supports or on soil springs, connected
          by the plan geometry. Results replace the member diagrams in the Results view and are compared with each
          member's design.
        </span>
      </div>
    );

  const m = frame?.model;
  const pct = (d: number, f: number) => (Math.abs(d) < 1 ? "—" : `${fmt((100 * (f - d)) / Math.abs(d), 1)}%`);
  const rows = (frame?.compare ?? []).filter(
    (c) => !only || Math.abs(c.design) < 1 || Math.abs(c.frame - c.design) > 0.05 * Math.abs(c.design),
  );
  const types = CASE_IDS.filter((t) => frame?.footings.some((f) => Math.abs(f.byType[t]) > 0.5));
  const extra = m?.supports.filter((s) => s.why !== "footing") ?? [];
  const translational = frame?.sol.auto.filter((a) => a.dof < 3) ?? [];

  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold">3D frame analysis</span>
        <div className="inline-flex overflow-hidden rounded-md border border-border">
          <button type="button" className={seg(tab === "compare")} onClick={() => setTab("compare")}>
            Design vs frame ({frame?.compare.length ?? 0})
          </button>
          {frame?.concrete ? (
            <button type="button" className={seg(tab === "concrete")} onClick={() => setTab("concrete")}>
              Concrete frame
            </button>
          ) : null}
          <button type="button" className={seg(tab === "lateral")} onClick={() => setTab("lateral")}>
            Wind and seismic
          </button>
          <button type="button" className={seg(tab === "supports")} onClick={() => setTab("supports")}>
            Supports ({(frame?.footings.length ?? 0) + extra.length})
          </button>
          <button type="button" className={seg(tab === "notes")} onClick={() => setTab("notes")}>
            Model
          </button>
          <button type="button" className={seg(tab === "exchange")} onClick={() => setTab("exchange")}>
            STAAD / SAP2000
          </button>
        </div>
        <button type="button" className={btn} onClick={() => onToggle(false)}>
          Back to member designs
        </button>
        {report}
        {springs}
        {joints}
        {tab === "compare" ? (
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> only differences over
            5%
          </label>
        ) : null}
        {busy ? (
          <b role="status">Solving the 3D frame…</b>
        ) : frame ? (
          <span className="text-muted-foreground">
            {m!.nodes.length} nodes, {m!.els.length} members, {frame.sol.dofs} equations; load cases{" "}
            {m!.cases.map((c) => c.id).join(", ")}; {frame.combos.length} ASD combinations; solved in {fmt(frame.ms, 0)}{" "}
            ms. Results view diagrams are from the frame.
          </span>
        ) : null}
      </div>
      {error ? <p className="text-xs font-semibold">Frame analysis failed: {error}</p> : null}
      {translational.length ? (
        <p className="text-xs font-semibold">
          Unstable: {translational.length} translation(s) with no stiffness were restrained — check the members at nodes{" "}
          {translational.map((a) => a.node + 1).join(", ")}.
        </p>
      ) : null}
      {frame ? (
        <div className="max-h-80 overflow-auto">
          {tab === "exchange" ? (
            <ExchangePanel frame={frame} title={project.info.name || "HouseCalc frame"} levels={levels} />
          ) : tab === "compare" ? (
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-card">
                <tr>
                  {[
                    "Member",
                    "Quantity",
                    "Member design",
                    "3D frame",
                    "Difference",
                    "Frame governing ASD combination",
                  ].map((h) => (
                    <th key={h} className={th}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((c, i) => (
                  <tr key={i} className={row(c.memberId)} onClick={() => onSelect(c.memberId)}>
                    <td className={cell}>
                      {c.mark}
                      {c.k ? ` (location ${c.k + 1})` : ""}
                    </td>
                    <td className={cell}>{c.quantity}</td>
                    <td className={cell}>
                      {fmt(c.design, 0)} {c.unit}
                    </td>
                    <td className={cell}>
                      {fmt(c.frame, 0)} {c.unit}
                    </td>
                    <td
                      className={`${cell} ${Math.abs(c.frame - c.design) > 0.05 * Math.abs(c.design) ? "font-semibold" : ""}`}
                    >
                      {pct(c.design, c.frame)}
                    </td>
                    <td className={cell}>{c.combo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === "concrete" ? (
            <div className="space-y-2">
              {onProject ? (
                <div className="space-y-1 text-xs">
                  <button type="button" className={btn} disabled={!!bars.step} onClick={() => void design()}>
                    Design reinforcement
                  </button>{" "}
                  <span role="status" className="text-muted-foreground">
                    {bars.step ??
                      "Picks the fewest bars and the widest stirrups and ties that pass, with the sections and bar sizes as they are. Undo takes it back."}
                  </span>
                  {bars.choices?.length ? (
                    <table className="w-full border-collapse">
                      <thead>
                        <tr>
                          {["Member", "Before", "Designed", "D/C"].map((h) => (
                            <th key={h} className={th}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {bars.choices.map((c) => (
                          <tr key={c.id} className={row(c.id)} onClick={() => onSelect(c.id)}>
                            <td className={cell}>{c.mark}</td>
                            <td className={cell}>{c.before ?? "—"}</td>
                            <td className={cell}>
                              {c.after ?? (
                                <b>No bars of this size carry it: a larger section or larger bars are needed</b>
                              )}
                            </td>
                            <td className={cell}>{c.ratio === undefined ? "—" : fmt(c.ratio, 2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </div>
              ) : null}
              {castTables(frame.concrete!).map(table)}
              <ul className="list-disc pl-5 text-xs">
                {CAST_NOTES.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          ) : tab === "lateral" ? (
            frame.lateral ? (
              <div className="space-y-2">
                {lateralTables(frame.lateral, frame.footings).map(table)}
                <ul className="list-disc pl-5 text-xs">
                  {lateralNotes(frame.lateral).map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs">
                No wind or seismic in the frame yet: draw shear walls in the Model tab. Their forces come from the
                Lateral tab (switched on with the first shear wall) and act here as overturning on the beams, posts and
                footings under them.
              </p>
            )
          ) : tab === "supports" ? (
            <>
              {frame.soil ? (
                <div className="mb-2 space-y-2">
                  {soilTables(frame.soil).map(table)}
                  <ul className="list-disc pl-5 text-xs">
                    {soilNotes(m!.soil!, frame.soil).map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 bg-card">
                  <tr>
                    {[
                      "Footing",
                      ...types.map((t) => `${t} (lb)`),
                      "Max down, gravity ASD (lb)",
                      "Through links (lb)",
                      "All ASD combinations (lb)",
                    ].map((h) => (
                      <th key={h} className={th}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {frame.footings.map((f) => (
                    <tr key={`${f.memberId}#${f.k}`} className={row(f.memberId)} onClick={() => onSelect(f.memberId)}>
                      <td className={cell}>
                        {f.mark}
                        {f.k ? ` (loc. ${f.k + 1})` : ""}
                      </td>
                      {types.map((t) => (
                        <td key={t} className={cell}>
                          {fmt(f.byType[t], 0)}
                        </td>
                      ))}
                      <td className={cell}>
                        {fmt(f.asd, 0)} ({f.combo})
                      </td>
                      <td className={cell}>{fmt(f.design, 0)}</td>
                      <td className={cell}>
                        {fmt(f.all.min, 0)} to {fmt(f.all.max, 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {extra.length ? (
                <>
                  <p className="mt-2 text-xs font-semibold">Supports added by the frame (not on a footing)</p>
                  <ul className="list-disc pl-5 text-xs">
                    {extra.map((s, i) => (
                      <li
                        key={i}
                        className="cursor-pointer hover:underline"
                        onClick={() => s.memberId && onSelect(s.memberId)}
                      >
                        Node {s.node + 1}: {s.text}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </>
          ) : (
            <ul className="list-disc pl-5 text-xs">
              {m!.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              <li>
                Members: beams (continuous along their design span, pinned ends), posts and columns (pinned
                {frame.concrete ? "; concrete cast together: rigid joints" : ""}), walls as stud piers at ≤ 4 ft (≤ 2 ft
                on a footing on soil springs) and every bearing under a top-plate chain (the header over openings),
                footings as {frame.soil ? "beams on soil springs" : "pinned supports"}. Section properties from the
                member sizes (wood E from the design where available, else 1,600,000 psi; studs 1,400,000 psi; steel
                29,000 ksi).
              </li>
              <li>
                Comparison: member design and frame with the same gravity ASD combinations and no live-load patterning;
                the member design ignores support settlement, the frame includes it (absolute deflections). Strip
                footing loads through links take the peak plf over the whole length; the frame takes the actual
                distribution.
              </li>
              <li>
                {frame.sol.auto.filter((a) => a.dof >= 3).length} rotations with no stiffness (pinned member ends) were
                restrained automatically.
              </li>
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
