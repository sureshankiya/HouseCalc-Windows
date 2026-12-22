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
import { autoLink, findLoadPath } from "@/lib/loadPath";
import {
  addLevel,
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
  setLocation,
  spacingsOf,
  type DrawKind,
  type LocRef,
  type P2,
} from "@/lib/modelEdit";
import {
  deleteGroup,
  generateFrame,
  matchMembers,
  replicateStory,
  selectBy,
  type FrameGrid,
  type SelectRule,
} from "@/lib/modelGroup";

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
  /** the rest of a multiple selection */
  more: LocRef[];
}

/** every selected location, the main one first */
export const selection = (ed: Pick<EditState, "sel" | "more">): LocRef[] => (ed.sel ? [ed.sel, ...ed.more] : []);

/** a length typed as 12.5, 12'-6" or 25 / 2: taken on Enter or on leaving the field */
function Len({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState<string>();
  const v = text === undefined ? value : parseLength(text);
  const commit = () => {
    if (text !== undefined && Number.isFinite(v) && v !== value) onChange(v);
    setText(undefined);
  };
  return (
    <label className="flex items-center gap-1 text-xs" title={`${label}: 12.5, 12'-6" or 25 / 2`}>
      {label}
      <input
        className={`w-16 rounded-md border bg-card px-1.5 py-0.5 text-xs ${Number.isFinite(v) ? "border-border" : "border-red-600"}`}
        value={text ?? String(Math.round(value * 1000) / 1000)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // leaving the field commits, and Ctrl+Z then undoes the edit
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setText(undefined);
        }}
      />
    </label>
  );
}

const RULES: [SelectRule, string, boolean][] = [
  ["all", "Everything on plan", false],
  ["failing", "Failing members", false],
  ["mark", "Same mark", true],
  ["section", "Same kind and size", true],
  ["kind", "Same kind", true],
  ["level", "Same level", true],
];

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
  const refs = selection(ed);
  const ids = [...new Set(refs.map((r) => r.id))];
  const [note, setNote] = useState("");
  const match = (what: "section" | "loads") => {
    const { n } = matchMembers(project, ed.sel!.id, ids, what);
    onProject((p) => matchMembers(p, ed.sel!.id, ids, what).project);
    setNote(`${what === "section" ? "Section" : "Loads"} of ${sel?.m.mark} given to ${n} member${n === 1 ? "" : "s"}.`);
  };
  const [story, setStory] = useState<{ from: string; to: string[]; mode: "typical" | "new"; msg: string }>({
    from: "",
    to: [],
    mode: "new",
    msg: "",
  });
  const [gen, setGen] = useState({
    xs: "3@14",
    ys: "2@12",
    heights: "2@10",
    column: "post" as FrameGrid["column"],
    beam: "beam" as FrameGrid["beam"],
    joists: true,
    pads: true,
    err: "",
  });
  const nLoc = sel ? 1 + (sel.m.plan?.also?.length ?? 0) : 0;

  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";
  const chk = "flex items-center gap-1 text-xs";
  const inp = "w-16 rounded-md border border-border bg-card px-1.5 py-0.5 text-xs";
  const sel_ = "rounded-md border border-border bg-card px-2 py-1 text-xs";
  const seg = (on: boolean) =>
    `px-2.5 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;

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

  const pickBy = (
    <select
      className={sel_}
      value=""
      aria-label="Select members by"
      onChange={(e) => {
        const found = selectBy(project, design, e.target.value as SelectRule, ed.sel);
        const first = found.find((r) => r.id === ed.sel?.id && r.k === ed.sel.k) ?? found[0];
        setNote("");
        setEd({ tool: "select", sel: first, more: found.filter((r) => r !== first) });
        if (first) onSelect(first.id);
      }}
    >
      <option value="">Select by…</option>
      {RULES.filter(([, , needs]) => !needs || sel).map(([k, name]) => (
        <option key={k} value={k}>
          {name}
        </option>
      ))}
    </select>
  );

  const tools = (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      {/* fixed lines whatever the tool: a row that wraps would move the 3D view under the pointer */}
      <div className="flex items-center gap-2 whitespace-nowrap">
        <span className="text-xs font-semibold">Edit model</span>
        <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-border">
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
            <span title="Beams, framing areas and footings: top (trusses: bearing) above the level datum; negative below. Walls and posts stand on the datum.">
              <Len label="Top offset (ft)" value={ed.offset} onChange={(v) => setEd({ offset: v })} />
            </span>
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
          <Len label="ΔZ (ft)" value={ed.dz} onChange={(v) => setEd({ dz: v })} />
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

      {sel && refs.length > 1 ? (
        <div className="flex h-7 items-center gap-2 overflow-x-auto whitespace-nowrap text-xs">
          <b>{refs.length} selected</b>
          <span className="text-muted-foreground">
            ({ids.length} mark{ids.length === 1 ? "" : "s"}, {sel.m.mark} first)
          </span>
          {pickBy}
          {(["section", "loads"] as const).map((w) => (
            <button
              key={w}
              type="button"
              className={btn}
              disabled={
                !ids.some((id) => id !== sel.id && project.members.find((m) => m.id === id)?.kind === sel.m.kind)
              }
              title={`Give the ${w} of ${sel.m.mark} to the selected members of the same kind`}
              onClick={() => match(w)}
            >
              Match {w} to {sel.m.mark}
            </button>
          ))}
          <button
            type="button"
            className={btn}
            title="Take the selected locations off the model (Delete key). Designs and sheets stay."
            onClick={() => {
              onProject((p) => deleteGroup(p, refs));
              setEd({ sel: undefined, more: [] });
            }}
          >
            Remove from model
          </button>
          <span role="status">{note}</span>
        </div>
      ) : sel ? (
        <div className="flex h-7 items-center gap-2 overflow-x-auto whitespace-nowrap text-xs">
          <b>{sel.m.mark}</b>
          {nLoc > 1 ? (
            <span className="text-muted-foreground">
              location {sel.k + 1} of {nLoc}
            </span>
          ) : null}
          {(
            [
              ["X1", sel.a[0], (v) => [[v, sel.a[1]], sel.b, sel.z]],
              ["Y1", sel.a[1], (v) => [[sel.a[0], v], sel.b, sel.z]],
              ...(sel.m.plan?.x2 !== undefined
                ? ([
                    ["X2", sel.b[0], (v) => [sel.a, [v, sel.b[1]], sel.z]],
                    ["Y2", sel.b[1], (v) => [sel.a, [sel.b[0], v], sel.z]],
                  ] as [string, number, (v: number) => [P2, P2, number]][])
                : []),
              ["EL", sel.z, (v) => [sel.a, sel.b, v]],
            ] as [string, number, (v: number) => [P2, P2, number]][]
          ).map(([name, v, to]) => (
            <Len
              key={`${sel.id}#${sel.k}${name}`}
              label={name}
              value={v}
              onChange={(x) => onProject((p) => setLocation(p, ed.sel!, ...to(x)))}
            />
          ))}
          {pickBy}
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
              onProject((p) => deleteGroup(p, refs));
              setEd({ sel: undefined, more: [] });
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
              setEd({ sel: undefined, more: [] });
            }}
          >
            Delete member
          </button>
        </div>
      ) : (
        <div className="flex h-7 items-center gap-2 text-xs text-muted-foreground">
          No member selected. Click one in the 3D view, or {pickBy}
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

        <details className="text-xs" open={gridsOpen && !project.members.length}>
          <summary className="cursor-pointer font-semibold">Frame generator — columns, beams, joists, footings</summary>
          <form
            className="mt-2 flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                const g: FrameGrid = {
                  ...gen,
                  xs: parseSpacings(gen.xs),
                  ys: parseSpacings(gen.ys),
                  heights: parseSpacings(gen.heights),
                };
                const made = generateFrame(project, g);
                onProject(() => made);
                setGen({ ...gen, err: "" });
              } catch (x) {
                setGen({ ...gen, err: x instanceof Error ? x.message : String(x) });
              }
            }}
          >
            {(
              [
                ["xs", "X bays (ft)"],
                ["ys", "Y bays (ft)"],
                ["heights", "Story heights, bottom up (ft)"],
              ] as const
            ).map(([k, name]) => (
              <label key={k} className="flex flex-col gap-0.5">
                {name}
                <input
                  className={`${inp} w-36`}
                  value={gen[k]}
                  onChange={(e) => setGen({ ...gen, [k]: e.target.value })}
                />
              </label>
            ))}
            <select
              className={sel_}
              aria-label="Column type"
              value={gen.column}
              onChange={(e) => setGen({ ...gen, column: e.target.value as FrameGrid["column"] })}
            >
              <option value="post">Wood posts</option>
              <option value="steelColumn">Steel columns</option>
            </select>
            <select
              className={sel_}
              aria-label="Beam type"
              value={gen.beam}
              onChange={(e) => setGen({ ...gen, beam: e.target.value as FrameGrid["beam"] })}
            >
              <option value="beam">Wood beams</option>
              <option value="steelBeam">Steel beams</option>
            </select>
            {(["joists", "pads"] as const).map((k) => (
              <label key={k} className={chk}>
                <input type="checkbox" checked={gen[k]} onChange={(e) => setGen({ ...gen, [k]: e.target.checked })} />
                {{ joists: "Joists in every bay", pads: "Pad footings" }[k]}
              </label>
            ))}
            <button type="submit" className={btn}>
              Generate frame
            </button>
            <span className="basis-full text-muted-foreground">
              Sizes and loads start from the templates, with floor loads on every level and the roof: set the roof
              loads, then use Analysis → Size failing.
            </span>
            {gen.err ? <span className="text-red-700">{gen.err}</span> : null}
          </form>
        </details>

        {rows.length > 1 ? (
          <details className="text-xs">
            <summary className="cursor-pointer font-semibold">Copy a story to other levels</summary>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <select
                className={sel_}
                aria-label="Story to copy"
                value={story.from}
                onChange={(e) => setStory({ ...story, from: e.target.value, to: [], msg: "" })}
              >
                <option value="">Copy from…</option>
                {rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {story.from
                ? rows
                    .filter((r) => r.id !== story.from)
                    .map((r) => (
                      <label key={r.id} className={chk}>
                        <input
                          type="checkbox"
                          checked={story.to.includes(r.id)}
                          onChange={(e) =>
                            setStory({
                              ...story,
                              to: e.target.checked ? [...story.to, r.id] : story.to.filter((x) => x !== r.id),
                            })
                          }
                        />
                        {r.name}
                      </label>
                    ))
                : null}
              <select
                className={sel_}
                aria-label="Marks of the copies"
                value={story.mode}
                onChange={(e) => setStory({ ...story, mode: e.target.value as "typical" | "new" })}
              >
                <option value="new">New marks (own design)</option>
                <option value="typical">Same marks (typical)</option>
              </select>
              <button
                type="button"
                className={btn}
                disabled={!story.to.length}
                onClick={() => {
                  const r = replicateStory(project, story.from, story.to, story.mode, datums);
                  onProject((p) => replicateStory(p, story.from, story.to, story.mode, datums).project);
                  setStory({
                    ...story,
                    to: [],
                    msg: `${r.added} copied.${r.skipped.length ? ` Shear walls not copied (assign them to a wall line): ${r.skipped.join(", ")}.` : ""} Add the load-path links below.`,
                  });
                }}
              >
                Copy story
              </button>
              <span role="status">{story.msg}</span>
            </div>
          </details>
        ) : null}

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
              onClick={() => onProject((p) => autoLink(p).project)}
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
