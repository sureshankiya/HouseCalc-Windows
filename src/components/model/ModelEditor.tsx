/**
 * Model editor panel (3D model → Edit model): the tools of an analysis modeller — structural grids
 * from bay spacings, level datums, draw a member on a level (snapped to grids and member ends), move /
 * copy / delete one location, the drawn geometry against the design lengths, and the load path the
 * geometry gives. Drawing in the 3D view happens in ModelView; this panel holds the settings.
 */

import { useMemo, useState } from "react";
import { CircleHelp } from "lucide-react";
import { fmtFtIn } from "@/engine/core/fmt";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { findLoadPath } from "@/lib/loadPath";
import { alignToGrid, canDivide, joinMembers, ownMark, sampleMember, type OpeningInput } from "@/lib/modelDraw";
import { addPacks } from "@/lib/modelBuilder";
import { designText, drawnText, isConnected, reconnect } from "@/lib/modelFollow";
import {
  DRAW_LABEL,
  DRAW_SHAPE,
  gridsFromSpacings,
  lengthChecks,
  levelRows,
  locations,
  parseLength,
  parseSpacings,
  setLengthFromModel,
  setLocation,
  shapeOfMember,
  skewOf,
  spacingsOf,
  type DrawKind,
  type Located,
  type LocRef,
  type P2,
} from "@/lib/modelEdit";
import type { ClickLoad } from "@/lib/modelLoads";
import type { DormerOptions, UnderOptions } from "@/lib/modelRoof";
import { levelBelow } from "@/lib/modelSetup";
import type { StairOptions } from "@/lib/modelStair";
import type { Clip } from "@/lib/modelClip";
import {
  generateFrame,
  groupRefs,
  replicateStory,
  sameLoc,
  selectBy,
  setGroup,
  type FrameGrid,
  type SelectRule,
} from "@/lib/modelGroup";
import { LOAD_NAME } from "@/components/report/diagramColors";
import { AssignPanel, SectionSelect } from "./AssignPanel";
import { GridTable, SectionTable, StoryTable } from "./SetupTables";
import { Popover } from "./ViewTools";

export type Tool =
  | "select"
  | "draw"
  | "quick"
  | "move"
  | "joint"
  | "copy"
  | "rotate"
  | "mirror"
  | "divide"
  | "trim"
  | "offset"
  | "paste"
  | "opening"
  | "load"
  | "cut"
  | "dormer"
  | "stair"
  | "under"
  | "measure"
  | "section"
  | "sheetMove"
  | "sheetScale";
export interface EditState {
  tool: Tool;
  /** a DrawKind, or "loc:<member id>" for one more location of an existing member */
  draw: string;
  /** section of new members, as DrawSettings.section */
  section: string;
  /** quick draw: equal lengths under one mark, or a mark each */
  marks: "typical" | "new";
  /** draw: the next beam or wall starts at the end of the last */
  chain: boolean;
  /** move joint: the whole stack at the plan point, or the work level only */
  stack: boolean;
  /** divide: equal parts; 0 at the point clicked */
  parts: number;
  /** the work level alone, seen from above */
  planOnly: boolean;
  levelId: string;
  /** beams, framing areas, footings: top above the datum, ft */
  offset: number;
  dir: "auto" | "X" | "Y";
  /** framing areas by points: their sides turned from X and Y, degrees */
  areaAngle: number;
  roof: "gable" | "hip" | "shed";
  ortho: boolean;
  copy: "typical" | "new";
  /** move / copy: rise or drop, ft */
  dz: number;
  /** copy, offset: number of copies at equal steps */
  count: number;
  /** offset: distance to the copy, ft */
  gap: number;
  /** rotate: degrees, counter-clockwise on plan, and copies (0: the members themselves turn) */
  angle: number;
  turns: number;
  /** the next door or window, ft */
  opening: OpeningInput;
  /** the next load; part: a line load between two points, else over the whole length */
  load: ClickLoad & { part: boolean };
  dormer: DormerOptions;
  /** the next flight of stairs, down from the work level or up from it */
  stair: StairOptions;
  /** the next purlin or knee wall under a roof */
  under: UnderOptions;
  /** the known distance between the two points that set the scale of the plan underlay, ft */
  known: number;
  sel?: LocRef;
  /** the rest of a multiple selection */
  more: LocRef[];
}

/** every selected location, the main one first */
export const selection = (ed: Pick<EditState, "sel" | "more">): LocRef[] => (ed.sel ? [ed.sel, ...ed.more] : []);

/** a length typed as 12.5, 12'-6" or 25 / 2: taken on Enter or on leaving the field */
export function Len({
  label,
  value,
  onChange,
  bare,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  /** in a table: the column names it */
  bare?: boolean;
}) {
  const [text, setText] = useState<string>();
  const v = text === undefined ? value : parseLength(text);
  const commit = () => {
    if (text !== undefined && Number.isFinite(v) && v !== value) onChange(v);
    setText(undefined);
  };
  return (
    <label className="flex items-center gap-1 text-xs" title={`${label}: 12.5, 12'-6" or 25 / 2`}>
      {bare ? null : label}
      <input
        aria-label={label}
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

/** the coordinates of a location, each with the location a new value gives */
export const coordinates = (l: Located): [string, number, (v: number) => [P2, P2, number]][] => [
  ["X1", l.a[0], (v) => [[v, l.a[1]], l.b, l.z]],
  ["Y1", l.a[1], (v) => [[l.a[0], v], l.b, l.z]],
  ...(l.m.plan?.x2 !== undefined
    ? ([
        ["X2", l.b[0], (v) => [l.a, [v, l.b[1]], l.z]],
        ["Y2", l.b[1], (v) => [l.a, [l.b[0], v], l.z]],
      ] as [string, number, (v: number) => [P2, P2, number]][])
    : []),
  ["EL", l.z, (v) => [l.a, l.b, v]],
];

/** give the selection a name, to find it again under Select by; or take the name away */
function GroupName({
  names,
  onName,
  onRemove,
}: {
  /** the groups that are exactly the selection */
  names?: { name: string }[];
  onName: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const [text, setText] = useState("");
  const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";
  if (names?.length)
    return (
      <button type="button" className={btn} onClick={() => names.forEach((g) => onRemove(g.name))}>
        Remove the group {names.map((g) => g.name).join(", ")}
      </button>
    );
  return (
    <form
      className="flex gap-1.5"
      title="The selection as a named group: find it again under Select by, then show, hide, move or copy it as one"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onName(text.trim());
      }}
    >
      <input
        className="min-w-0 flex-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-xs"
        placeholder="Group name"
        aria-label="Group name"
        maxLength={40}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className={btn} disabled={!text.trim()}>
        Save group
      </button>
    </form>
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

export const TOOL_NAME: Record<Tool, string> = {
  measure: "Measure",
  section: "Section line",
  select: "Select",
  draw: "Draw",
  quick: "Draw",
  move: "Move",
  joint: "Move joint",
  copy: "Copy",
  rotate: "Rotate",
  mirror: "Mirror",
  divide: "Divide",
  trim: "Extend / trim",
  offset: "Offset",
  paste: "Paste",
  opening: "Door / window",
  load: "Load",
  cut: "Floor / roof opening",
  dormer: "Dormer",
  stair: "Stairs",
  under: "Under rafters",
  sheetMove: "Move the plan",
  sheetScale: "Scale the plan",
};
export const TOOL_TIP: Partial<Record<Tool, string>> = {
  move: "Move the selected members from a base point to a new one",
  copy: "One copy, or an array of copies at equal steps",
  mirror: "Mirrored copies of the selected members about a line",
  joint: "Move a joint with every member end, post, footing and area corner that meets there",
  divide: "Cut a beam, bearing wall or strip footing in two, or into equal parts",
  rotate: "Turn the selection about a point, or copy it around the point at equal angles",
  trim: "Bring beams, walls, footings and the sides of framing areas to a grid line or another member, or cut them off there",
  offset: "Copies of the selected beams, walls or strip footings beside them, a distance apart",
  paste:
    "Put the members copied with Ctrl+C on the work level: at the same place, or at a point; from another project too",
  section: "Draw the line of a building section on plan: the section is drawn from the model on a sheet of its own",
  opening: "Put a door or window in a bearing wall: jack and king studs come from the general notes",
  load: "Point and line loads by clicking on beams, walls, posts, pad footings and joists; the loads entered are shown on the model",
  cut: "Cut a stair, skylight, chimney or attic opening in joists or rafters: tail members, headers and doubled trimmers are framed and designed",
  dormer:
    "Draw the front of a dormer on a roof slope: its rafters, front wall, headers, trimmers, ridge and valley beams are framed and designed",
  stair:
    "A flight of stairs by two clicks, down from the header of the floor opening or up from the floor below: risers, treads and stringers are set and designed, and the header carries it",
};
/** drawn under the rafters by one click on a roof, in the lists of these Draw commands */
const UNDER: [kind: UnderOptions["kind"], label: string, group: string][] = [
  ["beam", "Purlin under rafters", "Beam"],
  ["wall", "Knee wall under rafters", "Wall"],
];
/** tools that act on the selected members */
export const ON_SELECTION = new Set<Tool>(["move", "copy", "rotate", "mirror", "offset"]);

/** the kinds of member behind each Draw command, the usual one first */
export const DRAW_GROUPS: [name: string, kinds: DrawKind[], tip: string][] = [
  [
    "Beam",
    ["beam", "header", "ridge", "steelBeam", "concreteBeam", "ledger"],
    "Wood beam, header, ridge beam, steel beam, concrete beam or ledger",
  ],
  [
    "Column",
    ["post", "steelColumn", "concreteColumn"],
    "Wood post, steel or concrete column, from the work level up to what is above",
  ],
  [
    "Wall",
    ["wall", "partition", "shearWall", "cmuWall", "concreteWall", "cfsWall"],
    "Bearing or non-bearing stud wall, shear wall, CMU or concrete wall, steel stud wall",
  ],
  [
    "Joists / roof",
    ["joist", "ijoist", "ceilingJoist", "rafter", "woodTruss", "truss", "steelTruss", "purlin"],
    "Floor joists, I-joists, ceiling joists, rafters, trusses or purlins over an area",
  ],
  ["Slab", ["concreteSlab", "slabOnGrade"], "Concrete floor slab over an area, or slab on grade"],
  [
    "Foundation",
    ["pad", "footing", "retainingWall", "crawlSpace"],
    "Pad or strip footing, retaining wall, crawl space",
  ],
  [
    "More",
    ["lintel", "cfsOpening", "guardPost", "angleBrace"],
    "Opening with a lintel in a concrete wall, opening in a steel stud wall, guard post, angle bracing",
  ],
];

export function ModelEditor({
  project,
  design,
  datums,
  ed,
  setEd,
  onProject,
  onEdit,
  onDraw,
  onSelect,
  onPoint,
  onDelete,
  clip,
  onPaste,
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
  onProject: (fn: (p: Project) => Project) => void;
  /** an edit of the model: design lengths and load path follow; false when it was refused */
  onEdit: (fn: (p: Project) => Project, said?: string) => boolean;
  /** back to drawing this kind, on the grid or by points as last chosen */
  onDraw: (kind: DrawKind) => void;
  onSelect: (id: string) => void;
  /** a typed point: false when the text is not one */
  onPoint: (text: string) => boolean;
  /** delete the selection */
  onDelete: () => void;
  /** the members copied last, while the paste tool is on */
  clip?: Clip;
  /** put them at the same place on the work level */
  onPaste: () => void;
}) {
  const rows = levelRows(project, datums);
  const sp = spacingsOf(project.grids);
  const [gx, setGx] = useState(sp ? sp.xs.join(" ") : "12 12");
  const [gy, setGy] = useState(sp ? sp.ys.join(" ") : "16");
  const [origin, setOrigin] = useState(sp ? `${sp.origin[0]}, ${sp.origin[1]}` : "0, 0");
  const [point, setPoint] = useState("");
  const [gridErr, setGridErr] = useState("");
  // open on first use only
  const [gridsOpen] = useState(!project.grids?.length);
  const checks = useMemo(() => lengthChecks(project), [project]);
  const lp = useMemo(() => findLoadPath(project, design), [project, design]);
  const fresh = lp.proposals.filter((q) => q.status === "new");
  const linked = useMemo(() => part === "settings" && isConnected(project), [part, project]);
  const sel = ed.sel && locations(project).find((l) => l.id === ed.sel!.id && l.k === ed.sel!.k);
  const refs = selection(ed);
  const ids = [...new Set(refs.map((r) => r.id))];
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
        const rule = e.target.value;
        const found = rule.startsWith("group:")
          ? groupRefs(project, rule.slice(6))
          : selectBy(project, design, rule as SelectRule, ed.sel);
        const first = found.find((r) => r.id === ed.sel?.id && r.k === ed.sel.k) ?? found[0];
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
      {project.groups?.length ? (
        <optgroup label="Group">
          {project.groups.map((g) => (
            <option key={g.name} value={`group:${g.name}`}>
              {g.name}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );

  const loc = ed.draw.startsWith("loc:") ? ed.draw.slice(4) : undefined;
  const shape = loc ? shapeOfMember(project, loc) : DRAW_SHAPE[ed.draw as DrawKind];
  const drawing = ed.tool === "draw" || ed.tool === "quick";
  const mark = (id: string) => project.members.find((m) => m.id === id)?.mark;
  /** the angle that puts a framing area square to the selected wall or beam */
  const at = drawing && shape === "area" && ed.sel ? locations(project).find((l) => sameLoc(l, ed.sel!)) : undefined;
  const square =
    at && shapeOfMember(project, at.id) === "line" ? { mark: at.m.mark, angle: skewOf(at.a, at.b) } : undefined;
  /** take the result of a divide / join / own mark into the selection */
  const take = (fn: (p: Project) => { project: Project; refs: LocRef[] }) => {
    let made: LocRef[] = [];
    const ok = onEdit((p) => {
      const r = fn(p);
      made = r.refs;
      return r.project;
    });
    if (!ok || !made.length) return;
    setEd({ sel: made[0], more: made.slice(1) });
    onSelect(made[0].id);
  };

  const work = rows.find((r) => r.id === ed.levelId);
  const below = levelBelow(rows, work);
  const under = ed.tool === "under";
  const group = DRAW_GROUPS.find(([, kinds]) =>
    kinds.includes(under ? (ed.under.kind === "beam" ? "beam" : "wall") : loc ? "beam" : (ed.draw as DrawKind)),
  );
  const pts = !["select", "quick", "divide", "opening", "load", "trim", "offset", "under"].includes(ed.tool);
  const tools = (
    // one line whatever the tool: a row that wraps would move the 3D view under the pointer
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-amber-50/60 px-2 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto whitespace-nowrap py-1">
        <b className="shrink-0">{TOOL_NAME[ed.tool]}</b>
        {drawing || under ? (
          <>
            <select
              className={`${sel_} ${under ? "w-44" : "w-36"} shrink-0`}
              value={under ? `under:${ed.under.kind}` : ed.draw}
              onChange={(e) => {
                const kind = UNDER.find(([k]) => e.target.value === `under:${k}`)?.[0];
                if (kind) setEd({ tool: "under", under: { ...ed.under, kind } });
                else if (under) onDraw(e.target.value as DrawKind);
                else setEd({ draw: e.target.value, section: "" });
              }}
              aria-label="Draw"
            >
              {(group ? [group] : DRAW_GROUPS).map(([g, kinds]) => (
                <optgroup key={g} label="New member">
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {DRAW_LABEL[k]}
                    </option>
                  ))}
                  {UNDER.filter(([, , of]) => of === g).map(([k, label]) => (
                    <option key={k} value={`under:${k}`}>
                      {label}
                    </option>
                  ))}
                </optgroup>
              ))}
              {project.members.length ? (
                <optgroup label="One more place of (same design)">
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
            {loc || under ? null : (
              <SectionSelect
                project={project}
                of={sampleMember(project, ed.draw as DrawKind, ed.levelId)}
                like
                value={ed.section}
                onChange={(section) => setEd({ section })}
              />
            )}
            <span
              className={`${under ? "hidden" : "inline-flex"} shrink-0 overflow-hidden rounded-md border border-border`}
            >
              {(
                [
                  ["quick", "On grid", { point: "grid intersections", line: "grid line segments", area: "grid bays" }],
                  ["draw", "By points", { point: "a point", line: "start and end point", area: "two corners" }],
                ] as const
              ).map(([t, label, what]) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={ed.tool === t}
                  title={`Click ${what[shape]}`}
                  className={`px-2 py-1 ${ed.tool === t ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}
                  onClick={() => setEd({ tool: t })}
                >
                  {label}
                </button>
              ))}
            </span>
          </>
        ) : ed.tool === "select" || ON_SELECTION.has(ed.tool) ? (
          sel ? (
            <span title={ids.map(mark).join(", ")}>
              {refs.length > 1
                ? `${refs.length} members (${ids.length} mark${ids.length === 1 ? "" : "s"})`
                : `${sel.m.mark}${nLoc > 1 ? `, place ${sel.k + 1} of ${nLoc}` : ""}`}
            </span>
          ) : (
            <span className="text-muted-foreground">Nothing selected</span>
          )
        ) : null}
        {under ? (
          <>
            <span title="Horizontal distance from the plate; 0: where the slope is clicked">
              <Len
                label="From plate"
                value={ed.under.from}
                onChange={(from) => setEd({ under: { ...ed.under, from: Math.max(0, from) } })}
              />
            </span>
            {ed.under.kind === "beam" ? (
              <span title="Posts under the purlin, at most this far apart; 0: none, it spans between the gable walls">
                <Len
                  label="Posts every"
                  value={ed.under.posts}
                  onChange={(posts) => setEd({ under: { ...ed.under, posts: Math.max(0, posts) } })}
                />
              </span>
            ) : null}
            {ed.under.kind === "wall" || ed.under.posts ? (
              <label className={chk}>
                Stands on
                <select
                  className={`${sel_} w-40`}
                  value={rows.some((r) => r.id === ed.under.base) ? ed.under.base : ""}
                  onChange={(e) => setEd({ under: { ...ed.under, base: e.target.value || undefined } })}
                >
                  <option value="">Level of the roof</option>
                  {rows.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} EL {fmtFtIn(r.z)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        ) : null}
        {ed.tool === "load" || under ? null : (
          <>
            <select
              className={`${sel_} w-44 shrink-0`}
              title="Work level"
              value={ed.levelId}
              onChange={(e) => setEd({ levelId: e.target.value })}
              aria-label="Work level"
            >
              {rows.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} EL {fmtFtIn(r.z)}
                </option>
              ))}
            </select>
            <label className={chk} title="Show the work level alone from above, with the walls and posts that carry it">
              <input type="checkbox" checked={ed.planOnly} onChange={(e) => setEd({ planOnly: e.target.checked })} />{" "}
              Plan
            </label>
          </>
        )}
        {drawing && shape === "area" ? (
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
        ) : null}
        {drawing && ed.draw === "rafter" ? (
          <label className={chk} title="One slope rises from the side of the first corner to the opposite side">
            Roof
            <select
              className={sel_}
              value={ed.roof}
              onChange={(e) => setEd({ roof: e.target.value as EditState["roof"] })}
            >
              <option value="gable">Gable</option>
              <option value="hip">Hip</option>
              <option value="shed">One slope</option>
            </select>
          </label>
        ) : null}
        {ed.tool === "draw" && shape === "area" && !loc ? (
          <>
            <label className={chk} title="Turns the sides of the area from X and Y, counter-clockwise">
              Angle (°)
              <input
                className={inp}
                type="number"
                step="any"
                value={ed.areaAngle}
                onChange={(e) => setEd({ areaAngle: Number(e.target.value) || 0 })}
              />
            </label>
            {square && square.angle !== ed.areaAngle ? (
              <button
                type="button"
                className={`${sel_} shrink-0 hover:bg-muted`}
                onClick={() => setEd({ areaAngle: square.angle })}
              >
                Square to {square.mark} ({square.angle}°)
              </button>
            ) : null}
          </>
        ) : null}
        {ed.tool === "joint" ? (
          <select
            className={sel_}
            value={ed.stack ? "stack" : "level"}
            aria-label="Members moved"
            onChange={(e) => setEd({ stack: e.target.value === "stack" })}
          >
            <option value="stack">Every level at the joint</option>
            <option value="level">The work level only</option>
          </select>
        ) : null}
        {ed.tool === "divide" ? (
          <select
            className={sel_}
            value={ed.parts}
            aria-label="Divide"
            onChange={(e) => setEd({ parts: Number(e.target.value) })}
          >
            <option value={0}>At the point clicked</option>
            {[2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                Into {n} equal parts
              </option>
            ))}
          </select>
        ) : null}
        {ed.tool === "offset" ? <Len label="Distance (ft)" value={ed.gap} onChange={(v) => setEd({ gap: v })} /> : null}
        {ed.tool === "paste" ? (
          clip ? (
            <>
              <span>
                {clip.members
                  .map((m) => m.mark)
                  .join(", ")
                  .slice(0, 60)}
                {clip.from !== project.info.name ? ` from ${clip.from || "another project"}` : ""}
              </span>
              <button type="button" className={`${sel_} shrink-0 hover:bg-muted`} onClick={onPaste}>
                Same place on plan (Enter)
              </button>
            </>
          ) : (
            <span className="text-muted-foreground">Nothing copied yet: select members and press Ctrl+C</span>
          )
        ) : null}
        {ed.tool === "copy" || ed.tool === "offset" ? (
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
        {ed.tool === "move" || ed.tool === "copy" ? (
          <Len label="ΔZ (ft)" value={ed.dz} onChange={(v) => setEd({ dz: v })} />
        ) : null}
        {ed.tool === "rotate" ? (
          <>
            {(["angle", "turns"] as const).map((k) => (
              <label key={k} className={chk}>
                {{ angle: "Angle (°, + counter-clockwise)", turns: "Copies (0: turn the members)" }[k]}
                <input
                  className={inp}
                  type="number"
                  step={k === "angle" ? "any" : 1}
                  min={k === "angle" ? undefined : 0}
                  max={k === "angle" ? undefined : 100}
                  value={ed[k]}
                  onChange={(e) => setEd({ [k]: Number(e.target.value) || 0 })}
                />
              </label>
            ))}
          </>
        ) : null}
        {ed.tool === "opening" ? (
          <>
            <select
              className={sel_}
              value={ed.opening.type}
              aria-label="Opening type"
              onChange={(e) => {
                const door = e.target.value === "door";
                setEd({ opening: { ...ed.opening, type: door ? "door" : "window", width: door ? 3 : 4 } });
              }}
            >
              <option value="window">Window</option>
              <option value="door">Door</option>
            </select>
            {(["width", "head", "sill"] as const)
              .filter((k) => k !== "sill" || ed.opening.type === "window")
              .map((k) => (
                <Len
                  key={k}
                  label={{ width: "Width", head: "Head height", sill: "Sill height" }[k]}
                  value={ed.opening[k]}
                  onChange={(v) => setEd({ opening: { ...ed.opening, [k]: v } })}
                />
              ))}
          </>
        ) : null}
        {ed.tool === "load" ? (
          <>
            <select
              className={sel_}
              value={`${ed.load.kind}${ed.load.part ? " part" : ""}`}
              aria-label="Load"
              onChange={(e) =>
                setEd({
                  load: {
                    ...ed.load,
                    kind: e.target.value === "point" ? "point" : "line",
                    part: e.target.value === "line part",
                  },
                })
              }
            >
              <option value="point">Point load (lb)</option>
              <option value="line">Line load (plf), whole length</option>
              <option value="line part">Line load (plf), from – to</option>
            </select>
            <input
              className={`${inp} w-20`}
              type="number"
              step="any"
              aria-label={ed.load.kind === "point" ? "Load (lb)" : "Load (plf)"}
              placeholder={ed.load.kind === "point" ? "lb" : "plf"}
              value={ed.load.v || ""}
              onChange={(e) => setEd({ load: { ...ed.load, v: Number(e.target.value) || 0 } })}
            />
            <select
              className={sel_}
              value={ed.load.type}
              aria-label="Load type"
              onChange={(e) => setEd({ load: { ...ed.load, type: e.target.value as LoadType } })}
            >
              {LOAD_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t} {LOAD_NAME[t]}
                </option>
              ))}
            </select>
            <input
              className={`${inp} w-32`}
              aria-label="Name of the load"
              placeholder="Name: hot tub"
              value={ed.load.label ?? ""}
              onChange={(e) => setEd({ load: { ...ed.load, label: e.target.value } })}
            />
          </>
        ) : null}
        {ed.tool === "dormer" ? (
          <>
            <select
              className={sel_}
              value={ed.dormer.roof}
              aria-label="Dormer roof"
              onChange={(e) =>
                setEd({
                  dormer: {
                    ...ed.dormer,
                    ...(e.target.value === "shed" ? { roof: "shed", rise: 2 } : { roof: "gable", rise: 4 }),
                  },
                })
              }
            >
              <option value="gable">Gable</option>
              <option value="shed">One slope</option>
            </select>
            <Len
              label="Wall height"
              value={ed.dormer.height}
              onChange={(v) => setEd({ dormer: { ...ed.dormer, height: v } })}
            />
            <label className={chk}>
              Pitch /12
              <input
                className={inp}
                type="number"
                min={0.5}
                max={24}
                step="any"
                value={ed.dormer.rise}
                onChange={(e) => setEd({ dormer: { ...ed.dormer, rise: Number(e.target.value) || 0 } })}
              />
            </label>
          </>
        ) : null}
        {ed.tool === "stair" ? (
          <>
            <select
              className={sel_}
              value={below ? ed.stair.from : "bottom"}
              aria-label="Direction of the stairs"
              onChange={(e) => setEd({ stair: { ...ed.stair, from: e.target.value as StairOptions["from"] } })}
            >
              <option value="top" disabled={!below}>
                Down from this level
              </option>
              <option value="bottom">Up from this level</option>
            </select>
            <Len label="Width" value={ed.stair.width} onChange={(width) => setEd({ stair: { ...ed.stair, width } })} />
            <span title="From floor to floor; 0: the height of the story">
              <Len
                label="Rise"
                value={ed.stair.rise || ((below && ed.stair.from === "top" ? below : work)?.height ?? 9)}
                onChange={(rise) => setEd({ stair: { ...ed.stair, rise } })}
              />
            </span>
            {(
              [
                ["tread", "Tread, in.", 6, 0.25],
                ["stringers", "Stringers", 2, 1],
              ] as const
            ).map(([k, label, min, step]) => (
              <label key={k} className={chk}>
                {label}
                <input
                  className={inp}
                  type="number"
                  min={min}
                  step={step}
                  value={ed.stair[k] || ""}
                  onChange={(e) => setEd({ stair: { ...ed.stair, [k]: Number(e.target.value) || 0 } })}
                />
              </label>
            ))}
          </>
        ) : null}
        {["copy", "mirror", "offset", "paste"].includes(ed.tool) || (ed.tool === "rotate" && ed.turns) ? (
          <select
            className={sel_}
            value={ed.copy}
            aria-label="Marks of the copies"
            onChange={(e) => setEd({ copy: e.target.value as EditState["copy"] })}
          >
            <option value="typical">Same mark (typical)</option>
            <option value="new">New mark (own design)</option>
          </select>
        ) : null}
        {pts ? (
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
              X, Y
              <input
                className={`${inp} w-24`}
                value={point}
                placeholder="12, 16 or @4, 0"
                aria-label="Point X, Y"
                onChange={(e) => setPoint(e.target.value)}
              />
            </label>
          </form>
        ) : null}
        {ed.tool === "select" ? pickBy : null}
      </div>
      {drawing || pts ? (
        <Popover label="More ▾" right>
          {drawing ? (
            <span title="Offset, ft. Beams, framing areas and footings: top (trusses: bearing) above the level datum; negative below. Walls and posts stand on the datum.">
              <Len label="Offset" value={ed.offset} onChange={(v) => setEd({ offset: v })} />
            </span>
          ) : null}
          {ed.tool === "quick" && !loc ? (
            <select
              className={`${sel_} w-40 shrink-0`}
              value={ed.marks}
              aria-label="Marks"
              onChange={(e) => setEd({ marks: e.target.value as EditState["marks"] })}
            >
              <option value="typical">One mark per length</option>
              <option value="new">A mark each</option>
            </select>
          ) : null}
          {ed.tool === "draw" && shape === "line" ? (
            <label className={chk} title="The next one starts at the end of the last; Esc ends the run">
              <input type="checkbox" checked={ed.chain} onChange={(e) => setEd({ chain: e.target.checked })} />{" "}
              Continuous
            </label>
          ) : null}
          {pts && ed.tool !== "measure" && ed.tool !== "rotate" ? (
            <label className={chk}>
              <input type="checkbox" checked={ed.ortho} onChange={(e) => setEd({ ortho: e.target.checked })} /> Ortho:
              along X or Y only
            </label>
          ) : null}
        </Popover>
      ) : null}
      {sel && ed.tool === "select" ? (
        <>
          <Popover label="Section & loads ▾" right>
            <AssignPanel key={sel.id} project={project} main={sel.m} ids={ids} onEdit={onEdit} />
          </Popover>
          <Popover label="Edit ▾" right>
            {refs.length === 1 ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                {coordinates(sel).map(([name, v, to]) => (
                  <Len
                    key={`${sel.id}#${sel.k}${name}`}
                    label={name}
                    value={v}
                    onChange={(x) => onEdit((p) => setLocation(p, refs[0], ...to(x)))}
                  />
                ))}
              </div>
            ) : null}
            <button type="button" className={btn} onClick={() => onSelect(sel.id)}>
              Open in Properties
            </button>
            {refs.length > 1 && canDivide(sel.m) ? (
              <button
                type="button"
                className={btn}
                title="Beams or bearing walls drawn end to end on one line, of one section, become one member"
                onClick={() => take((p) => joinMembers(p, refs))}
              >
                Join into {sel.m.mark}
              </button>
            ) : refs.length === 1 && nLoc > 1 ? (
              <button
                type="button"
                className={btn}
                title="This location becomes a member of its own, with the same section and loads"
                onClick={() =>
                  take((p) => {
                    const r = ownMark(p, refs[0]);
                    return { project: r.project, refs: [{ id: r.id, k: 0 }] };
                  })
                }
              >
                Give this location its own mark
              </button>
            ) : null}
            {project.grids?.length ? (
              <button
                type="button"
                className={btn}
                title="Ends and corners within 6 in. of a grid line are put on it"
                onClick={() => {
                  const { n } = alignToGrid(project, refs);
                  onEdit(
                    (p) => alignToGrid(p, refs).project,
                    n ? `${n} put on the grid.` : "Already on the grid, or more than 6 in. off.",
                  );
                }}
              >
                Put the ends on the grid
              </button>
            ) : null}
            {project.members.some((m) => m.kind === "wall" && ids.includes(m.id)) ? (
              <button
                type="button"
                className={btn}
                title="(2) studs under every point load on the selected bearing walls that has no stud pack within 1 ft"
                onClick={() => {
                  const { packs } = addPacks(project, ids);
                  onEdit(
                    (p) => addPacks(p, ids).project,
                    packs.length
                      ? `Added ${packs.join("; ")}.`
                      : "No stud pack added: every point load has one, or a member is carried by the wall's header jambs (add it in Properties).",
                  );
                }}
              >
                Stud packs under point loads
              </button>
            ) : null}
            <GroupName
              key={ids.join()}
              names={project.groups?.filter(
                (g) => g.ids.length === ids.length && ids.every((id) => g.ids.includes(id)),
              )}
              onName={(name) => onProject((p) => setGroup(p, name, ids))}
              onRemove={(name) => onProject((p) => setGroup(p, name, []))}
            />
            <button type="button" className={`${btn} text-red-700`} onClick={onDelete}>
              Delete{refs.length > 1 ? ` ${refs.length} members` : ` ${sel.m.mark}${nLoc > 1 ? " here" : ""}`}
            </button>
          </Popover>
        </>
      ) : null}
      <span
        className="shrink-0 p-1"
        title="Right-click a member for its commands. Esc cancels the picked points, then clears the selection. Ctrl+A selects all, Ctrl+C and Ctrl+V copy and paste, Delete removes the selection. Ctrl+Z and Ctrl+Y undo and redo. Lengths can be typed as 12.5, 12'-6&quot; or 25 / 2."
      >
        <CircleHelp className="h-3.5 w-3.5" aria-label="Editing keys" />
      </span>
    </div>
  );
  if (part === "settings")
    return (
      <div className="space-y-2 rounded-md border border-border bg-card p-2">
        <details className="text-xs" open>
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
          {project.grids?.length ? <GridTable project={project} onEdit={onEdit} /> : null}
          <StoryTable project={project} datums={datums} levelId={ed.levelId} onEdit={onEdit} />
          <SectionTable project={project} datums={datums} onEdit={onEdit} />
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
                  onEdit((p) => replicateStory(p, story.from, story.to, story.mode, datums).project);
                  setStory({
                    ...story,
                    to: [],
                    msg: `${r.added} copied.${r.skipped.length ? ` Shear walls not copied (assign them to a wall line): ${r.skipped.join(", ")}.` : ""} Check the load path below.`,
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
                        spans: "Spans on the supports under it",
                        run: "Run (half width)",
                        length: "Length",
                        b: "Length",
                        height: "Height (clear to above)",
                      }[c.field] ?? c.field}
                    </td>
                    <td className="px-2 py-0.5">{drawnText(c)}</td>
                    <td className="px-2 py-0.5">{designText(c)}</td>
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
                        <span className="text-muted-foreground">
                          {c.layout ? "more than 3 spans: divide it at a support" : "multi-span: edit the spans"}
                        </span>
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
              disabled={linked}
              title="Replace the links between the members on the model by those their geometry gives; links to members off the model stay"
              onClick={() => onProject(reconnect)}
            >
              {linked ? "Load path connected" : `Connect the load path (${fresh.length} new)`}
            </button>
            <span className="text-muted-foreground">
              {linked
                ? "The load path follows every edit of the model."
                : "Links entered or changed by hand: the load path does not follow the model until it is connected."}{" "}
              A design length follows the model while it equals the drawn one; one entered on purpose is left alone.
            </span>
          </div>
        </details>
      </div>
    );
  return tools;
}
