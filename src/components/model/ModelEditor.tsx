/**
 * Model editor panel (3D model → Edit model): the tools of an analysis modeller — structural grids
 * from bay spacings, level datums, draw a member on a level (snapped to grids and member ends), move /
 * copy / delete one location, the drawn geometry against the design lengths, and the load path the
 * geometry gives. Drawing in the 3D view happens in ModelView; this panel holds the settings.
 */

import { useMemo, useState } from "react";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { applyLinks, findLoadPath } from "@/lib/loadPath";
import {
  addLevel,
  deleteLocation,
  DRAW_LABEL,
  gridsFromSpacings,
  lengthChecks,
  levelRows,
  locations,
  parseLength,
  parseSpacings,
  removeMember,
  setLengthFromModel,
  setLevelElevation,
  spacingsOf,
  type DrawKind,
  type LocRef,
  type P2,
} from "@/lib/modelEdit";

export type Tool = "select" | "draw" | "move" | "copy" | "array" | "mirror";
export interface EditState {
  tool: Tool;
  /** a DrawKind, or "loc:<member id>" for one more location of an existing member */
  draw: string;
  levelId: string;
  /** beams, framing areas, footings: top above the datum, ft */
  offset: number;
  dir: "auto" | "X" | "Y";
  ortho: boolean;
  copy: "typical" | "new";
  /** move / copy: rise or drop, ft */
  dz: number;
  /** array: number of copies */
  count: number;
  sel?: LocRef;
}

const TOOL_NAME: Record<Tool, string> = {
  select: "Select",
  draw: "Draw",
  move: "Move",
  copy: "Copy",
  array: "Array",
  mirror: "Mirror",
};

const DRAW_GROUPS: [string, DrawKind[]][] = [
  ["Beams", ["beam", "header", "ridge", "steelBeam"]],
  ["Columns", ["post", "steelColumn"]],
  ["Walls", ["wall", "shearWall", "cmuWall", "concreteWall"]],
  ["Framing areas", ["joist", "ijoist", "ceilingJoist", "rafter", "woodTruss", "truss"]],
  ["Foundations", ["pad", "footing"]],
];

export function ModelEditor({
  project,
  design,
  datums,
  ed,
  setEd,
  prompt,
  onProject,
  onSelect,
  onPoint,
  part = "tools",
}: {
  /** tools: the tool row and the selection (above the 3D view); settings: grids, levels, model ↔ design */
  part?: "tools" | "settings";
  project: Project;
  design: ProjectDesign;
  /** level datums found from the placed members (levels without an entered elevation) */
  datums: { id: string; z: number }[];
  ed: EditState;
  setEd: (patch: Partial<EditState>) => void;
  prompt: string;
  onProject: (fn: (p: Project) => Project) => void;
  onSelect: (id: string) => void;
  /** a typed point: false when the text is not one */
  onPoint: (text: string) => boolean;
}) {
  const rows = levelRows(project, datums);
  const sp = spacingsOf(project.grids);
  const [gx, setGx] = useState(sp ? sp.xs.join(" ") : "12 12");
  const [gy, setGy] = useState(sp ? sp.ys.join(" ") : "16");
  const [origin, setOrigin] = useState(sp ? `${sp.origin[0]}, ${sp.origin[1]}` : "0, 0");
  const [point, setPoint] = useState("");
  const [gridErr, setGridErr] = useState("");
  const [newLevel, setNewLevel] = useState({ name: "", height: "9" });
  // open on first use only: a section that opens or closes by itself would shift the 3D view under the pointer
  const [gridsOpen] = useState(!project.grids?.length);
  const checks = useMemo(() => lengthChecks(project), [project]);
  const lp = useMemo(() => findLoadPath(project, design), [project, design]);
  const fresh = lp.proposals.filter((q) => q.status === "new");
  const sel = ed.sel && locations(project).find((l) => l.id === ed.sel!.id && l.k === ed.sel!.k);
  const nLoc = sel ? 1 + (sel.m.plan?.also?.length ?? 0) : 0;

  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";
  const chk = "flex items-center gap-1 text-xs";
  const inp = "w-16 rounded-md border border-border bg-card px-1.5 py-0.5 text-xs";
  const sel_ = "rounded-md border border-border bg-card px-2 py-1 text-xs";
  const seg = (on: boolean) =>
    `px-2.5 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const xy = (a: P2) => `${fmt(a[0], 2)}, ${fmt(a[1], 2)}`;

  const applyGrids = () => {
    try {
      const o = origin
        .split(/[,\s]+/)
        .filter(Boolean)
        .map(parseLength);
      if (o.length !== 2 || o.some((v) => !Number.isFinite(v))) throw new Error("Origin: two lengths, X, Y");
      const g = gridsFromSpacings(parseSpacings(gx), parseSpacings(gy), [o[0], o[1]]);
      setGridErr("");
      onProject((p) => ({ ...p, grids: g }));
    } catch (e) {
      setGridErr(e instanceof Error ? e.message : String(e));
    }
  };

  const tools = (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      {/* fixed lines whatever the tool: a row that wraps would move the 3D view under the pointer */}
      <div className="flex items-center gap-2 whitespace-nowrap">
        <span className="text-xs font-semibold">Edit model</span>
        <div className="inline-flex overflow-hidden rounded-md border border-border">
          {(["select", "draw", "move", "copy", "array", "mirror"] as Tool[]).map((t) => (
            <button
              key={t}
              type="button"
              className={seg(ed.tool === t)}
              disabled={t !== "select" && t !== "draw" && !ed.sel}
              title={t !== "select" && t !== "draw" && !ed.sel ? "Select a member location first" : undefined}
              onClick={() => setEd({ tool: t })}
            >
              {TOOL_NAME[t]}
            </button>
          ))}
        </div>
        <div className="min-w-0 truncate text-xs text-amber-800" title={prompt} role="status">
          {prompt}
        </div>
      </div>
      <div className="flex h-8 items-center gap-2 overflow-x-auto whitespace-nowrap">
        {ed.tool === "draw" ? (
          <select className={sel_} value={ed.draw} onChange={(e) => setEd({ draw: e.target.value })} aria-label="Draw">
            {DRAW_GROUPS.map(([g, kinds]) => (
              <optgroup key={g} label={`New — ${g}`}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {DRAW_LABEL[k]}
                  </option>
                ))}
              </optgroup>
            ))}
            {project.members.length ? (
              <optgroup label="Another location of (typical, same design)">
                {project.members
                  .filter((m) => !["connector", "diaphragm", "transfer", "uplift", "holdownFooting"].includes(m.kind))
                  .map((m) => (
                    <option key={m.id} value={`loc:${m.id}`}>
                      {m.mark}
                    </option>
                  ))}
              </optgroup>
            ) : null}
          </select>
        ) : null}
        <label className={chk}>
          Level
          <select
            className={sel_}
            value={ed.levelId}
            onChange={(e) => setEd({ levelId: e.target.value })}
            aria-label="Work level"
          >
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} — EL {fmtFtIn(r.z)}
              </option>
            ))}
          </select>
        </label>
        {ed.tool === "draw" ? (
          <>
            <label
              className={chk}
              title="Beams, framing areas and footings: top (trusses: bearing) above the level datum; negative below. Walls and posts stand on the datum."
            >
              Top offset (ft)
              <input
                className={inp}
                type="number"
                step={0.0625}
                value={ed.offset}
                onChange={(e) => setEd({ offset: Number(e.target.value) || 0 })}
              />
            </label>
            <label className={chk}>
              Span
              <select
                className={sel_}
                value={ed.dir}
                onChange={(e) => setEd({ dir: e.target.value as EditState["dir"] })}
              >
                <option value="auto">Short side</option>
                <option value="X">X</option>
                <option value="Y">Y</option>
              </select>
            </label>
          </>
        ) : null}
        {ed.tool === "array" ? (
          <label className={chk}>
            Copies
            <input
              className={inp}
              type="number"
              min={1}
              max={100}
              value={ed.count}
              onChange={(e) => setEd({ count: Math.round(Number(e.target.value)) || 1 })}
            />
          </label>
        ) : null}
        {ed.tool === "move" || ed.tool === "copy" || ed.tool === "array" ? (
          <label className={chk} title="Moves / copies up or down as well">
            ΔZ (ft)
            <input
              className={inp}
              type="number"
              step={0.25}
              value={ed.dz}
              onChange={(e) => setEd({ dz: Number(e.target.value) || 0 })}
            />
          </label>
        ) : null}
        {ed.tool === "copy" || ed.tool === "array" || ed.tool === "mirror" ? (
          <select
            className={sel_}
            value={ed.copy}
            onChange={(e) => setEd({ copy: e.target.value as EditState["copy"] })}
          >
            <option value="typical">Copies: same mark (typical)</option>
            <option value="new">Copies: new mark (own design)</option>
          </select>
        ) : null}
        <label className={chk}>
          <input type="checkbox" checked={ed.ortho} onChange={(e) => setEd({ ortho: e.target.checked })} /> Ortho
        </label>
        {ed.tool !== "select" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (onPoint(point)) setPoint("");
            }}
          >
            <label
              className={chk}
              title={`Type a point and press Enter: 12, 16'-6" from the origin; @4, 0 from the last point`}
            >
              Point X, Y
              <input
                className={`${inp} w-28`}
                value={point}
                placeholder="12, 16 or @4, 0"
                onChange={(e) => setPoint(e.target.value)}
              />
            </label>
          </form>
        ) : null}
      </div>

      {sel ? (
        <div className="flex h-7 items-center gap-2 overflow-x-auto whitespace-nowrap text-xs">
          <b>{sel.m.mark}</b>
          <span className="text-muted-foreground">
            {nLoc > 1 ? `location ${sel.k + 1} of ${nLoc} · ` : ""}
            {dist0(sel.a, sel.b) > 0 ? `(${xy(sel.a)}) → (${xy(sel.b)})` : `(${xy(sel.a)})`} · EL {fmtFtIn(sel.z)}
          </span>
          <button type="button" className={btn} onClick={() => onSelect(sel.id)}>
            Open in editor
          </button>
          <button
            type="button"
            className={btn}
            title={
              nLoc > 1
                ? "Delete this location (the member keeps the others)"
                : "Take the member off the model (its design and sheet stay)"
            }
            onClick={() => {
              onProject((p) => deleteLocation(p, ed.sel!, "unplace"));
              setEd({ sel: undefined });
            }}
          >
            {nLoc > 1 ? "Delete location" : "Remove from model"}
          </button>
          <button
            type="button"
            className={`${btn} text-red-700`}
            onClick={() => {
              if (!window.confirm(`Delete member ${sel.m.mark} (every location, its design and its links)?`)) return;
              onProject((p) => removeMember(p, sel.id));
              setEd({ sel: undefined });
            }}
          >
            Delete member
          </button>
        </div>
      ) : (
        <div className="flex h-7 items-center text-xs text-muted-foreground">
          No member selected — Select, then click a member in the 3D view.
        </div>
      )}
    </div>
  );
  if (part === "settings")
    return (
      <div className="space-y-2 rounded-md border border-border bg-card p-2">
        <details className="text-xs" open={gridsOpen}>
          <summary className="cursor-pointer font-semibold">
            Grids and levels
            {project.grids?.length
              ? ` (${project.grids.length} grid lines, ${rows.length} levels)`
              : " — set up the grid first"}
          </summary>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-0.5">
              X bays 1, 2, 3 … (ft)
              <input
                className={`${inp} w-48`}
                value={gx}
                onChange={(e) => setGx(e.target.value)}
                placeholder={`12 3@10 12'-6"`}
              />
            </label>
            <label className="flex flex-col gap-0.5">
              Y bays A, B, C … (ft)
              <input className={`${inp} w-48`} value={gy} onChange={(e) => setGy(e.target.value)} placeholder="16 14" />
            </label>
            <label className="flex flex-col gap-0.5">
              Origin X, Y (ft)
              <input className={`${inp} w-24`} value={origin} onChange={(e) => setOrigin(e.target.value)} />
            </label>
            <button type="button" className={btn} onClick={applyGrids}>
              {project.grids?.length ? "Replace grids" : "Create grids"}
            </button>
            {project.grids?.length ? (
              <button type="button" className={btn} onClick={() => onProject((p) => ({ ...p, grids: undefined }))}>
                Clear grids (grids follow the members)
              </button>
            ) : null}
            {gridErr ? <span className="text-red-700">{gridErr}</span> : null}
          </div>
          <table className="mt-2 border-collapse">
            <thead>
              <tr className="text-left">
                <th className="px-2 py-0.5">Level</th>
                <th className="px-2 py-0.5">Datum EL (ft) — walls and posts stand on it</th>
                <th className="px-2 py-0.5">Story height</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-2 py-0.5">{r.name}</td>
                  <td className="px-2 py-0.5">
                    <input
                      className={inp}
                      type="number"
                      step={0.0625}
                      value={r.set ? r.z : ""}
                      placeholder={fmt(r.z, 3)}
                      onChange={(e) =>
                        onProject((p) =>
                          setLevelElevation(p, r.id, e.target.value === "" ? undefined : Number(e.target.value)),
                        )
                      }
                    />{" "}
                    {r.set ? "" : <span className="text-muted-foreground">(from the model)</span>}
                  </td>
                  <td className="px-2 py-0.5">{fmtFtIn(r.height)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <input
              className={`${inp} w-36`}
              placeholder="New level name"
              value={newLevel.name}
              onChange={(e) => setNewLevel((x) => ({ ...x, name: e.target.value }))}
            />
            <label className={chk}>
              Height above the top level (ft)
              <input
                className={inp}
                value={newLevel.height}
                onChange={(e) => setNewLevel((x) => ({ ...x, height: e.target.value }))}
              />
            </label>
            <button
              type="button"
              className={btn}
              disabled={!newLevel.name.trim() || !(parseLength(newLevel.height) > 0)}
              onClick={() => {
                const st = rows.find((r) => r.id === ed.levelId)?.structureId ?? project.structures[0].id;
                onProject((p) => addLevel(p, st, newLevel.name.trim(), parseLength(newLevel.height), datums));
                setNewLevel({ name: "", height: newLevel.height });
              }}
            >
              Add level
            </button>
          </div>
        </details>

        <details className="text-xs">
          <summary className="cursor-pointer font-semibold">
            Model ↔ design:{" "}
            {checks.length
              ? `${checks.length} length${checks.length === 1 ? "" : "s"} differ`
              : "drawn lengths match the designs"}{" "}
            · load path: {fresh.length} new link{fresh.length === 1 ? "" : "s"} found
          </summary>
          {checks.length ? (
            <table className="mt-1 border-collapse">
              <thead>
                <tr className="text-left">
                  <th className="px-2 py-0.5">Member</th>
                  <th className="px-2 py-0.5">Design input</th>
                  <th className="px-2 py-0.5">Drawn</th>
                  <th className="px-2 py-0.5">Design</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => (
                  <tr key={`${c.id}-${c.field}`}>
                    <td className="px-2 py-0.5">
                      <button type="button" className="underline" onClick={() => onSelect(c.id)}>
                        {c.mark}
                      </button>
                    </td>
                    <td className="px-2 py-0.5">
                      {{
                        span: "Span",
                        run: "Run (half width)",
                        length: "Length",
                        b: "Length",
                        height: "Height (clear to above)",
                      }[c.field] ?? c.field}
                    </td>
                    <td className="px-2 py-0.5">{fmtFtIn(c.drawn)}</td>
                    <td className="px-2 py-0.5">{fmtFtIn(c.design)}</td>
                    <td className="px-2 py-0.5">
                      {c.settable ? (
                        <button
                          type="button"
                          className={btn}
                          onClick={() => onProject((p) => setLengthFromModel(p, c))}
                        >
                          Set from model
                        </button>
                      ) : (
                        <span className="text-muted-foreground">multi-span: edit the spans</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btn}
              disabled={!fresh.length}
              onClick={() => onProject((p) => applyLinks(p, findLoadPath(p, design).proposals))}
            >
              Add {fresh.length} load-path link{fresh.length === 1 ? "" : "s"}
            </button>
            <span className="text-muted-foreground">
              Lengths are set only on your click. Links, gaps, takedown and connections: Analytical view.
            </span>
          </div>
        </details>
      </div>
    );
  return tools;
}

const dist0 = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
