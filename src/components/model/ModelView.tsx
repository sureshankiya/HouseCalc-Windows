/**
 * 3D model view, three modes in the manner of analysis / BIM software:
 *  - Physical (Revit-like): members as built — plates, studs, sheathing, joists, rim boards,
 *    subfloor, trusses with webs, roof sheathing, posts, girders, pads and reinforcement;
 *  - Analytical (STAAD-like): centrelines, numbered nodes, supports, moment releases and the
 *    applied loads by load type;
 *  - Results: utilisation colour map, bending moment, shear, deflected shape and reactions
 *    from the HouseCalc member analyses.
 * Orbit / pan / zoom, view cube, parallel or perspective projection, hide / isolate, section cuts,
 * contoured diagrams, animated deflected shape; click a member to open it in the properties.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Focus, Maximize, Pause, Pencil, Play, Scan } from "lucide-react";
import type * as T from "three";
import type { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { BeamLoad } from "@/engine/analysis/beam";
import type { ExtraLoad } from "@/engine/members/common";
import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { LOAD_COLOR, DC } from "@/components/report/diagramColors";
import { IconButton, KeyLegend, Legend, Popover, Triad, ViewCube, type View } from "./ViewTools";
import { ModelTables } from "./ModelTables";
import { CASE_NAME, type CaseId } from "@/lib/frameLateral";
import { analyseFrame, frameChoices, frameView, type FrameResult } from "@/lib/frameModel";
import {
  copyGroup,
  deleteGroup,
  mirrorGroup,
  moveGroup,
  offsetGroup,
  rotateGroup,
  sameLoc,
  selectBy,
  type SelectRule,
} from "@/lib/modelGroup";
import { clipOf, pasteClip, savedClip, saveClip } from "@/lib/modelClip";
import { ContextMenu, type MenuGroup } from "./ContextMenu";
import { FramePanel } from "./FramePanel";
import { LoadPathPanel } from "./LoadPathPanel";
import { ModelEditor, selection, TOOL_NAME, type EditState, type Tool } from "./ModelEditor";
import type { ModelTools } from "./modelTools";
import { CheckPanel } from "./CheckPanel";
import { GeometryTable } from "./GeometryTable";
import { UnderlayPanel, useSheet } from "./UnderlayPanel";
import { movedSheet, scaledSheet, sheetSnap, toPlan } from "@/lib/underlay";
import {
  DRAW_SHAPE,
  inArea,
  levelRows,
  locations,
  parsePoint,
  removeMember,
  shapeOfMember,
  snapPoint,
  toSeg,
  type DrawKind,
  type LevelRow,
  type LocRef,
  type P2,
} from "@/lib/modelEdit";
import {
  addOpening,
  canDivide,
  divideMember,
  drawOn,
  extendTo,
  gridTargets,
  moveJoint,
  openingAt,
  targetAt,
  targetsIn,
  type Target,
} from "@/lib/modelDraw";
import { follow } from "@/lib/modelFollow";
import { loadAxis, placeLoad, takesLoad, xOn } from "@/lib/modelLoads";
import { cutOpening, openingHost } from "@/lib/modelOpening";
import { addDormer, addRoofBeams, joinRoofs, supportRafters, underRafters } from "@/lib/modelRoof";
import { addSection, levelBelow, levelOf } from "@/lib/modelSetup";
import { addStair, newStair, stairLines, stairText } from "@/lib/modelStair";
import { connectionSchedule, type Joint, jointSticks, jointText } from "@/lib/connections";
import { BEAMS, FLOORS, POSTS, ROOF, STANDING, TRUSSES, WALLS } from "@/lib/kinds";
import {
  alongElement,
  areaBox,
  areaCorners,
  beamRise,
  buildModel3D,
  sizeTag,
  type CheckState,
  type Mat,
  type Model3D,
  type ModelMember,
  type ModelWall,
  type Stick,
  type Vec,
} from "@/lib/model3d";

type Mode = "physical" | "analytical" | "results";
type ResultKind = "util" | "M" | "V" | "N" | "defl" | "react" | "soil";
type Layer = "walls" | "framing" | "foundation" | "joints";
const LAYER_NAME: Record<Layer, string> = {
  walls: "Walls",
  framing: "Framing",
  foundation: "Foundation",
  joints: "Connections",
};
/** a connection made or detailed, still to be created, without hardware or failing */
const jointColor = (j: Joint) =>
  j.status === "select" || (j.dc ?? 0) > 1 ? STATE_COLOR.FAIL : j.status === "suggested" ? 0xf59e0b : 0x1e3a5f;

/** distance along a placed member to the point of it nearest q */
const cutAt = (l: { a: P2; b: P2 }, q: P2) => {
  const d = [l.b[0] - l.a[0], l.b[1] - l.a[1]];
  const L = Math.hypot(d[0], d[1]) || 1;
  return Math.max(0, Math.min(L, ((q[0] - l.a[0]) * d[0] + (q[1] - l.a[1]) * d[1]) / L));
};

const STATE_COLOR: Record<CheckState | "none", number> = {
  PASS: 0x15803d,
  FAIL: 0xdc2626,
  ERR: 0xd97706,
  none: 0x6b7280,
};
const MAT: Record<Mat, { color: number; opacity: number; edges: boolean }> = {
  wood: { color: 0xd2ad72, opacity: 1, edges: true },
  engineered: { color: 0xb7864a, opacity: 1, edges: true },
  sheathing: { color: 0xc9a26a, opacity: 0.35, edges: true },
  gypsum: { color: 0xf1f1f1, opacity: 0.25, edges: false },
  concrete: { color: 0xa8a8a8, opacity: 0.45, edges: true },
  rebar: { color: 0x7f1d1d, opacity: 1, edges: false },
  steel: { color: 0x7c8a99, opacity: 1, edges: true },
  masonry: { color: 0xb8a58c, opacity: 1, edges: true },
};
const MAT_NAME: Record<Mat, string> = {
  wood: "Sawn lumber",
  engineered: "Engineered wood",
  sheathing: "Wood structural panel",
  gypsum: "Gypsum board",
  concrete: "Concrete",
  rebar: "Reinforcement",
  steel: "Structural steel",
  masonry: "Masonry",
};
/** two clicks give the corners of a rectangle */
const areaTool = (s: { ed: Pick<EditState, "tool">; shape: string }) =>
  s.ed.tool === "cut" || s.ed.tool === "stair" || (s.ed.tool === "draw" && s.shape === "area");

type Group = "walls" | "floor" | "roof" | "beam" | "post" | "steel" | "foundation";
const TYPE_COLOR: Record<Group, number> = {
  walls: 0xe6cfa3,
  floor: 0xc99b5f,
  roof: 0xa66a35,
  beam: 0x7a4a1f,
  post: 0x5f3a17,
  steel: 0x4f6b85,
  foundation: 0xa3a3a3,
};
const GROUP_NAME: Record<Group, string> = {
  walls: "Walls",
  floor: "Floor / ceiling framing",
  roof: "Roof framing",
  beam: "Beams / headers",
  post: "Posts",
  steel: "Steel",
  foundation: "Foundation",
};
const groupOf = (m: ModelMember): Group =>
  WALLS.has(m.kind) || m.kind === "lintel" || m.kind === "cfsOpening"
    ? "walls"
    : FLOORS.has(m.kind) || m.kind === "ceilingJoist" || m.kind === "stair"
      ? "floor"
      : ROOF.has(m.kind)
        ? "roof"
        : m.kind === "steelBeam" || m.kind === "steelColumn" || m.kind === "angleBrace"
          ? "steel"
          : BEAMS.has(m.kind) || m.kind === "ledger"
            ? "beam"
            : POSTS.has(m.kind) || m.kind === "guardPost"
              ? "post"
              : "foundation";
/** colors of the most used sizes, in this order; blue is the selection */
const SIZE_COLOR = [0xf47230, 0x00b894, 0xf2a600, 0xee7fac, 0x008a17, 0x6a4ce2, 0xec4647];
const OTHER_SIZE = 0xb8bcc4;
const ACTIVE = 0x2563eb;
const ANALYTICAL = 0x1d4ed8;
const SUPPORT = 0x374151;
const SHEAR_T = 0.5; // ft, drawn thickness of a shear-wall segment on its wall line

const layerOf = (m: ModelMember): Layer =>
  groupOf(m) === "walls" ? "walls" : groupOf(m) === "foundation" ? "foundation" : "framing";

/** utilisation colour: green to 0.5, through yellow at 0.9, red at 1.0 and over (STAAD-like ramp) */
function utilColor(r: number | undefined): number {
  if (r === undefined) return STATE_COLOR.none;
  const stops: [number, [number, number, number]][] = [
    [0, [37, 99, 235]],
    [0.5, [22, 163, 74]],
    [0.9, [234, 179, 8]],
    [1.0, [220, 38, 38]],
  ];
  if (r >= 1) return 0xdc2626;
  let i = 0;
  while (i < stops.length - 2 && r > stops[i + 1][0]) i++;
  const [r0, c0] = stops[i];
  const [r1, c1] = stops[i + 1];
  const t = Math.max(0, Math.min(1, (r - r0) / (r1 - r0)));
  const c = c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
  return (c[0] << 16) | (c[1] << 8) | c[2];
}
/** contour colour of a result magnitude 0…1: one hue, light to dark */
function rampColor(base: string, t: number): number {
  const c = [1, 3, 5].map((i) => parseInt(base.slice(i, i + 2), 16));
  const k = Math.max(0, Math.min(1, t));
  const mix = c.map((v) =>
    Math.round(k < 0.6 ? 255 + (v - 255) * (0.3 + (0.7 * k) / 0.6) : v * (1 - (0.45 * (k - 0.6)) / 0.4)),
  );
  return (mix[0] << 16) | (mix[1] << 8) | mix[2];
}
const DIRS: Record<View, [number, number, number]> = {
  iso: [1, 0.8, 1],
  plan: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
  front: [0, 0, 1],
  back: [0, 0, -1],
  side: [1, 0, 0],
  left: [-1, 0, 0],
};
const FOV = 35; // degrees, perspective view
const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;
const kips = (lb: number) => (Math.abs(lb) >= 1000 ? `${fmt(lb / 1000, 2)} k` : `${fmt(lb, 0)} lb`);

export function ModelView({
  project,
  design,
  activeId,
  onSelect,
  onProject,
  tools,
  onEditing,
  onProperties,
}: {
  project: Project;
  design: ProjectDesign;
  /** editing state, shared with the Model ribbon */
  tools: ModelTools;
  /** editing switched in the view */
  onEditing: (on: boolean) => void;
  activeId?: string;
  onSelect: (id: string) => void;
  /** show the properties of the selected member */
  onProperties: () => void;
  /** change the project from the load-path panel (links, model builder, connectors) */
  onProject?: (fn: (p: Project) => Project) => void;
}) {
  const [frameOn, setFrameOn] = useState(false);
  const frameRun = useMemo((): { frame?: FrameResult; error?: string } => {
    if (!frameOn) return {};
    try {
      return { frame: analyseFrame(project, design) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [frameOn, project, design]);
  /** frame results shown: "env", a load case or a combination */
  const [frameFrom, setFrameFrom] = useState("env");
  const choices = useMemo(() => frameRun.frame && frameChoices(frameRun.frame), [frameRun]);
  // a case or combination that an edit took away falls back to the envelope
  const from = choices && [...choices.cases, ...choices.combos].includes(frameFrom) ? frameFrom : "env";
  const frame = useMemo(
    () => (frameRun.frame ? frameView(frameRun.frame, design, from, project) : undefined),
    [frameRun, design, from, project],
  );
  const { editing, ed, setEdState, drawer, setDrawer, place, remove: removeRef, roofs: roofsRef } = tools;
  // drawing starts on the grid alone, without the house shell of the lateral template
  const bare = editing && !project.members.some((x) => x.plan);
  const model = useMemo(() => {
    const m = buildModel3D(bare ? { ...project, lateral: undefined } : project, design);
    const els = frame?.elements;
    // the 3D frame's diagrams in place of each member's own design
    if (m && els)
      m.members = m.members.map((x) => {
        const e = els.get(`${x.id}#${x.k}`);
        return e
          ? { ...x, analytical: { ...x.analytical, element: { ...e, loads: x.analytical.element?.loads ?? {} } } }
          : x;
      });
    return m;
  }, [project, design, frame, bare]);
  const host = useRef<HTMLDivElement>(null);
  const setViewRef = useRef<(v?: View, selection?: boolean, on?: Model3D["grids"][number]) => void>(undefined);
  /** camera between scene builds: direction from the target, height of the view at the target (ft), model bounds */
  const camState = useRef<{ dir: T.Vector3; target: T.Vector3; vh: number; box: string }>(undefined);
  const frameEl = useRef<HTMLDivElement>(null);
  const cube = useRef<HTMLDivElement>(null);
  const triad = useRef<SVGSVGElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const deflRef = useRef<(f: number) => void>(undefined);
  const snapRef = useRef<() => HTMLCanvasElement>(undefined);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const [mode, setMode] = useState<Mode>("physical");
  const [result, setResult] = useState<ResultKind>("util");
  const [loadCase, setLoadCase] = useState<LoadType | "all" | "none">("all");
  const [roof, setRoof] = useState(true);
  const [labels, setLabels] = useState(true);
  const [nodeNos, setNodeNos] = useState(false);
  const [floors, setFloors] = useState(true);
  const [colorBy, setColorBy] = useState<"material" | "type" | "size" | "check">("material");
  /** the sizes with a color of their own: those of the most places */
  const sizes = useMemo(() => {
    const n = new Map<string, number>();
    for (const m of model?.members ?? []) if (m.tag) n.set(m.tag, (n.get(m.tag) ?? 0) + 1);
    const all = [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
    return new Map(all.slice(0, SIZE_COLOR.length).map((t, i) => [t, SIZE_COLOR[i]]));
  }, [model]);
  const [bw, setBw] = useState(false);
  const [sheathing, setSheathing] = useState(true);
  const [grids, setGrids] = useState(true);
  const [tags, setTags] = useState<"mark" | "size" | "joints">("mark");
  const [persp, setPersp] = useState(false);
  const [shadows, setShadows] = useState(true);
  /** the right-click menu: where, px in the view, and the member under it */
  const [menu, setMenu] = useState<{ x: number; y: number; id?: string }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  /** members taken out of the view */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  /** diagram scale and the animated deflected shape */
  const [amp, setAmp] = useState(1);
  const [play, setPlay] = useState(false);
  /** section cuts: keep below the plan cut elevation / behind the vertical section at plan Y (ft) */
  const [cutZ, setCutZ] = useState<number | undefined>();
  const [cutY, setCutY] = useState<number | undefined>();
  const cutRef = useRef<{ z?: number; y?: number }>({});
  const applyCutRef = useRef<() => void>(undefined);
  useEffect(() => {
    cutRef.current = { z: cutZ, y: cutY };
    applyCutRef.current?.();
  }, [cutZ, cutY]);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({
    walls: true,
    framing: true,
    foundation: true,
    joints: true,
  });
  const showJoints = layers.joints && mode === "physical";
  const joints = useMemo(() => (showJoints ? connectionSchedule(project, design) : []), [showJoints, project, design]);
  /** "all", "only:<level id>", "upto:<level id>" or "grid:<name>" (elevation on a grid line) */
  const [level, setLevel] = useState("all");

  // ----- model editing (physical view): tools, work level, picked points
  const setEd = (patch: Partial<EditState>) => {
    pending.current = [];
    setNPend(0);
    setEditMsg("");
    if (patch.planOnly !== undefined) {
      setLevel("all");
      setViewRef.current?.(patch.planOnly ? "plan" : "iso");
    }
    if ((patch.tool === "draw" || patch.tool === "quick") && project.grids?.length) place.current = patch.tool;
    setEdState((x) => ({ ...x, ...patch }));
  };
  const pending = useRef<P2[]>([]);
  const [nPend, setNPend] = useState(0);
  const [editMsg, setEditMsg] = useState("");
  // a tool picked on the ribbon starts afresh; editing is in the physical view
  useEffect(() => {
    pending.current = [];
    setNPend(0);
    setEditMsg("");
    if (editing) setMode("physical");
  }, [editing, ed.tool, ed.draw]);

  const presentTypes = useMemo(
    () => LOAD_TYPES.filter((t) => model?.members.some((m) => (m.analytical.element?.loads[t]?.length ?? 0) > 0)),
    [model],
  );

  const lvRows = useMemo(() => levelRows(project, model?.datums), [project, model]);
  const workRow = lvRows.find((r) => r.id === ed.levelId) ?? lvRows[0];
  const workZ = workRow?.z ?? 0;
  /** the plan of the work level, else of the level below: framing is drawn over the walls that carry it */
  const under = useMemo(() => {
    if (!editing) return undefined;
    const u = lvRows
      .filter((r) => r.structureId === workRow?.structureId && r.z <= workZ)
      .sort((a, b) => b.z - a.z)
      .flatMap((r) => project.underlays?.filter((x) => x.levelId === r.id) ?? [])[0];
    return u?.show ? u : undefined;
  }, [editing, lvRows, workRow, workZ, project]);
  const { sheet } = useSheet(under);
  /** the loads entered on every member are shown */
  const loading = editing && ed.tool === "load";
  /** the next build of the scene shows the whole plan from above */
  const showSheet = useRef(false);
  /** plan of the work level: its members, and the walls and posts of the level below that carry them */
  const planOnly = editing && ed.planOnly && !!workRow;
  const elev = planOnly ? undefined : model?.grids.find((g) => level === `grid:${g.name}`);
  const shownLevel = planOnly ? `work:${workRow.id}` : level.startsWith("grid:") && !elev ? "all" : level;
  const below = levelBelow(lvRows, workRow);
  const belowId = below?.id;
  /** what the next click needs */
  const need = (): "point" | "line" | "area" =>
    ed.draw.startsWith("loc:") ? shapeOfMember(project, ed.draw.slice(4)) : DRAW_SHAPE[ed.draw as DrawKind];
  const shape = need();
  const targets = useMemo(() => {
    const all = editing && ed.tool === "quick" ? gridTargets(project.grids, shape) : [];
    // in an elevation, what is on its grid line
    return elev ? all.filter((t) => [t.a, t.b ?? t.a].every((q) => toSeg(q, elev.a, elev.b) < 0.01)) : all;
  }, [editing, ed.tool, project.grids, shape, elev]);
  /**
   * the level a place in an elevation is meant for: the floor of the story for what stands on it, else
   * the nearest; the work level in every other view
   */
  const rowAt = (z?: number) => {
    if (z === undefined || (ed.tool !== "draw" && ed.tool !== "quick")) return workRow;
    const own = lvRows.filter((r) => r.structureId === workRow?.structureId);
    const kind = ed.draw.startsWith("loc:") ? project.members.find((m) => m.id === ed.draw.slice(4))?.kind : ed.draw;
    if (
      STANDING.has(kind as MemberSpec["kind"]) ||
      kind === "cmuWall" ||
      kind === "concreteWall" ||
      kind === "partition"
    )
      return own.filter((r) => r.z <= z + 1).at(-1) ?? own[0];
    return own.reduce((a, b) => (Math.abs(b.z - z) < Math.abs(a.z - z) ? b : a), own[0]);
  };
  const step = (first: string, second: string) => (nPend ? second : first);
  const editPrompt = !editing
    ? ""
    : elev && shape === "area" && (ed.tool === "draw" || ed.tool === "quick")
      ? "Framing areas are drawn on the plan or in 3D, not in an elevation."
      : {
          select:
            "Click selects, Ctrl-click adds. Shift-drag: right for a window, left for a crossing. Delete removes, Esc clears.",
          draw:
            shape === "point"
              ? "Click the point."
              : shape === "area"
                ? step(
                    ed.draw === "rafter" && ed.roof === "shed"
                      ? "Click a corner at the low side of the roof."
                      : "Click the first corner.",
                    "Click the opposite corner (Esc: cancel).",
                  )
                : step("Click the start point.", "Click the end point (Esc: cancel)."),
          quick: !targets.length
            ? "There is no grid yet: set up the grid lines first (Grids & stories), or draw by points."
            : `Click ${{ point: "a grid intersection", line: "a grid line segment", area: "a bay" }[shape]}${workRow && !elev ? ` for ${workRow.name}` : ""}, or Shift-drag a window over several.`,
          joint: step("Click the joint to move.", "Click its new position (Esc: cancel)."),
          divide: ed.parts ? "Click the member to divide." : "Click the member where it is to be cut.",
          move: step("Click the base point.", "Click the new position of the base point."),
          copy: step("Click the base point.", "Click the first copy position of the base point."),
          trim: elev
            ? "Members are extended and trimmed on the plan or in 3D, not in an elevation."
            : step(
                "Click the grid line, beam, wall or side of a framing area to bring members to.",
                "Click each member to extend to it; one that crosses it, on the part to cut off (Esc: another line).",
              ),
          offset: "Click the side the copies go to.",
          paste:
            "Click where the lower left corner of the copied members goes, or press Enter for the same place on plan.",
          rotate: `Click the point to turn about${ed.turns ? "" : `: the selection turns ${ed.angle}°`}.`,
          opening: "Click a bearing wall where the center of the opening is to be.",
          load:
            ed.load.kind === "point"
              ? "Click the member where the load acts."
              : ed.load.part
                ? step(
                    "Click where the load starts on the beam, wall or joists.",
                    "Click where it ends. Square to the joists, as a partition, it is a point load on each (Esc: cancel).",
                  )
                : "Click the beam, wall or joists to load over the whole length.",
          cut: elev
            ? "Openings in floors and roofs are drawn on the plan or in 3D, not in an elevation."
            : step(
                "Click one corner of the opening over the joists or rafters of the work level.",
                "Click the opposite corner, or type its size as @4, 3 (Esc: cancel).",
              ),
          dormer: elev
            ? "Dormers are drawn on the plan or in 3D, not in an elevation."
            : step(
                "Click one end of the front wall of the dormer, over the rafters of the work level.",
                "Click its other end (Esc: cancel).",
              ),
          stair: elev
            ? "Stairs are drawn on the plan or in 3D, not in an elevation."
            : ed.stair.from === "top" && below
              ? step(
                  "Click the corner of the stairs at the header of the floor opening.",
                  "Click down the run, on the side the stairs take (Esc: cancel).",
                )
              : step(
                  "Click the corner of the stairs at the first riser.",
                  "Click up the run, on the side the stairs take (Esc: cancel).",
                ),
          under: `Click the roof ${ed.under.from ? "" : "slope where"} the ${ed.under.kind === "beam" ? "purlin" : "knee wall"} goes${ed.under.from ? " under" : ""}: it is drawn along the eave, under both slopes of a gable.`,
          measure: step("Click the first point.", "Click the second point (Esc: cancel)."),
          section: elev
            ? "Section lines are drawn on the plan or in 3D, not in an elevation."
            : step(
                "Click outside the building where the section starts: this end is on the left of the drawing.",
                "Click where it ends, on the far side of the building (Esc: cancel).",
              ),
          sheetMove: !sheet
            ? "Reading the plan …"
            : step(
                "Click a point on the plan, such as the corner of two walls. Zoom in for one face of a wall.",
                "Click where it belongs, or type its X, Y (Esc: cancel).",
              ),
          sheetScale: !sheet
            ? "Reading the plan …"
            : step(
                `Click one end of a distance of ${fmtFtIn(ed.known)} on the plan.`,
                "Click its other end (Esc: cancel).",
              ),
          mirror: step("Click the first point of the mirror line.", "Click the second point of the mirror line."),
        }[ed.tool];
  const clip = useMemo(() => (editing && ed.tool === "paste" ? savedClip() : undefined), [editing, ed.tool]);
  /** an edit of the model: the design lengths and the load path follow; what was set is reported */
  const edit = (fn: (p: Project) => Project, said = ""): boolean => {
    let notes: string[] = [];
    try {
      onProject?.((p) => {
        const r = follow(p, fn(p));
        notes = r.notes;
        return r.project;
      });
    } catch (e) {
      setEditMsg((e instanceof Error ? e.message : String(e)).replace(/[^.]$/, "$&."));
      return false;
    }
    const list = notes.length > 4 ? `${notes.slice(0, 4).join("; ")} and ${notes.length - 4} more` : notes.join("; ");
    setEditMsg([said, list && `Design set from the model: ${list}.`].filter(Boolean).join(" "));
    return true;
  };
  /** draw the kind and section set in the editor at each place, on the level given with it */
  const drawAt = (sets: { row?: LevelRow; at: Target[] }[]): boolean => {
    if (!sets.some((s) => s.at.length)) return false;
    let refs: LocRef[] = [];
    let skipped = 0;
    let marks = "";
    const ok = edit((p) => {
      refs = [];
      skipped = 0;
      let q = p;
      for (const { row, at } of sets) {
        const r = drawOn(q, ed.draw, at, {
          levelId: row?.id ?? ed.levelId,
          z: row?.z ?? 0,
          height: row?.height ?? 9,
          offset: ed.offset,
          dir: ed.dir === "auto" ? undefined : ed.dir,
          angle: ed.tool === "draw" ? ed.areaAngle : undefined,
          roof: ed.roof === "gable" ? undefined : ed.roof,
          section: ed.section,
          marks: ed.marks,
        });
        q = r.project;
        refs.push(...r.refs);
        skipped += r.skipped;
      }
      marks = [...new Set(refs.map((x) => q.members.find((m) => m.id === x.id)!.mark))].join(", ");
      return q;
    });
    if (!ok) return false;
    const n = refs.length;
    const said = [
      n ? `${marks} drawn${n > 1 ? ` at ${n} places` : ""}.` : "",
      skipped ? `${n ? skipped : "There"} already ${n ? "drawn before." : "is one drawn there."}` : "",
    ];
    setEditMsg((x) => [...said, x].filter(Boolean).join(" "));
    if (n) {
      const [sel, ...more] = refs;
      const levelId = sets[0].row?.id ?? ed.levelId;
      setEdState((x) => ({ ...x, sel, more, levelId }));
      onSelect(sel.id);
    }
    return n > 0;
  };
  /** the angle of the framing area of the work level an opening is started in */
  const angleAt = (q: P2) =>
    locations(project).find(
      (l) => shapeOfMember(project, l.id) === "area" && levelOf(l, lvRows) === ed.levelId && inArea(l, q),
    )?.m.plan?.angle;
  /** the next flight: the level it stands on, and the end clicked first */
  const nextStair = () => {
    const from = below ? ed.stair.from : "bottom";
    const row = from === "top" ? below : workRow;
    return row && { row, o: { ...ed.stair, from } };
  };
  /** a click in the 3D view while editing: a snapped plan point on the work plane and the member hit */
  const pick = (at: P2 | undefined, hit: LocRef | undefined, add = false, z?: number) => {
    setEditMsg("");
    if (!onProject) return;
    if (ed.tool === "select") {
      if (add) {
        if (!hit) return;
        const old = selection(ed);
        const next = old.some((r) => sameLoc(r, hit)) ? old.filter((r) => !sameLoc(r, hit)) : [...old, hit];
        setEdState((x) => ({ ...x, sel: next[0], more: next.slice(1) }));
        if (next[0]) onSelect(next[0].id);
        return;
      }
      setEdState((x) => ({ ...x, sel: hit, more: [] }));
      if (hit) onSelect(hit.id);
      return;
    }
    if (!at) return;
    if (ed.tool === "quick") {
      // the point as clicked: 5 % of the grid's extent is near enough to a line or an intersection
      const span = model
        ? Math.max(model.bounds.max[0] - model.bounds.min[0], model.bounds.max[1] - model.bounds.min[1])
        : 0;
      const t = targetAt(targets, at, shape, Math.max(span * 0.05, 1));
      if (t) drawAt([{ row: rowAt(z), at: [t] }]);
      return;
    }
    if (ed.tool === "divide") {
      const l = hit && locations(project).find((x) => sameLoc(x, hit));
      if (!l) return setEditMsg("Click a beam, a bearing wall or a strip footing.");
      const L = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
      const cuts = ed.parts ? Array.from({ length: ed.parts - 1 }, (_, i) => (L * (i + 1)) / ed.parts) : [cutAt(l, at)];
      let made: LocRef[] = [];
      const said = l.m.kind === "footing" ? "" : "Each piece is designed as a member of its own, on its own supports.";
      const ok = edit((p) => {
        const r = divideMember(p, l, cuts);
        made = r.refs;
        return r.project;
      }, said);
      if (!ok) return;
      setEdState((x) => ({ ...x, sel: made[0], more: made.slice(1) }));
      onSelect(made[0].id);
      return;
    }
    if (ed.tool === "trim") {
      const [a, b] = pending.current;
      if (elev || !hit || !b) return;
      if (edit((p) => extendTo(p, hit, a, b, at))) {
        setEdState((x) => ({ ...x, sel: hit, more: [] }));
        onSelect(hit.id);
      }
      return;
    }
    if (ed.tool === "offset") {
      const refs = selection(ed);
      if (!refs.length) return setEditMsg("Select the members first.");
      made((p) => offsetGroup(p, refs, at, ed.gap, ed.count, ed.copy));
      return;
    }
    if (ed.tool === "paste") return paste(at);
    if (ed.tool === "opening") {
      const l = hit && locations(project).find((x) => sameLoc(x, hit));
      if (!l) return setEditMsg("Click a bearing wall.");
      let label = "";
      let from = 0;
      const n = 1 + (l.m.plan?.also?.length ?? 0);
      const ok = edit((p) => {
        const r = addOpening(p, l, cutAt(l, at), ed.opening);
        label = r.label;
        from = openingAt(l, cutAt(l, at), ed.opening.width)[0];
        return r.project;
      });
      if (!ok) return;
      setEditMsg((x) =>
        `${label} in ${l.m.mark}, ${fmtFtIn(from)} from its start${n > 1 ? `, at all ${n} places of the mark` : ""}. Place, header and studs: Properties. ${x}`.trim(),
      );
      setEdState((x) => ({ ...x, sel: hit, more: [] }));
      onSelect(l.id);
      return;
    }
    if (ed.tool === "load") {
      if (!hit)
        return setEditMsg(
          ed.load.kind === "point"
            ? "Click a beam, wall, post, pad footing or joists."
            : "Click a beam, wall or joists.",
        );
      const [from] = pending.current;
      const more = ed.load.kind === "line" && ed.load.part && !from;
      pending.current = more ? [at] : [];
      setNPend(more ? 1 : 0);
      setEdState((x) => ({ ...x, sel: hit, more: [] }));
      onSelect(hit.id);
      if (more) return;
      let said: string[] = [];
      const ok = edit((p) => {
        const r = placeLoad(p, hit, ed.load, from ?? at, from && at);
        said = [`${r.said}.`, r.note, "Change or delete it in Properties."];
        return r.project;
      });
      if (ok) setEditMsg((x) => [...said, x].filter(Boolean).join(" "));
      return;
    }
    if (ed.tool === "under") {
      if (!hit) return setEditMsg("Click the rafters of a sloped roof.");
      let made: ReturnType<typeof supportRafters> | undefined;
      const ok = edit((p) => (made = supportRafters(p, hit, at, ed.under)).project);
      if (ok && made)
        roofMade(
          made.refs,
          `${made.marks.join(", ")} drawn ${made.name}: the rafters are designed on it.`,
          made.failing,
          "put the posts closer together",
        );
      return;
    }
    const pts = [...pending.current, at];
    if (ed.tool === "draw") {
      if (elev && shape === "area") return;
      if (shape !== "point" && pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      const ok = drawAt([{ row: rowAt(z), at: [{ a: pts[0], b: pts[1] }] }]);
      const on = ok && ed.chain && shape === "line";
      pending.current = on ? [pts[1]] : [];
      setNPend(on ? 1 : 0);
      return;
    }
    if (ed.tool === "cut") {
      if (elev) return;
      if (pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      pending.current = [];
      setNPend(0);
      let made: ReturnType<typeof cutOpening> | undefined;
      const ok = edit((p) => {
        made = cutOpening(p, openingHost(p, ed.levelId, pts[0], pts[1], ed.sel), pts[0], pts[1]);
        return made.project;
      });
      if (!ok || !made) return;
      const { refs, headers, trimmers, tails } = made;
      const said = [
        headers.length && `headers ${headers.join(", ")}`,
        trimmers.length && `trimmers ${trimmers.join(", ")}`,
        tails.length && `tail members ${tails.join(", ")}`,
      ];
      setEditMsg((x) => `Opening framed: ${said.filter(Boolean).join("; ")}. ${x}`.trim());
      setEdState((x) => ({ ...x, sel: refs[0], more: refs.slice(1) }));
      onSelect(refs[0].id);
      return;
    }
    if (ed.tool === "dormer") {
      if (elev) return;
      if (pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      pending.current = [];
      setNPend(0);
      let made: ReturnType<typeof addDormer> | undefined;
      const ok = edit((p) => {
        const on = openingHost(p, ed.levelId, pts[0], pts[1], ed.sel, "rafter");
        made = addDormer(p, on, pts[0], pts[1], ed.dormer);
        return made.project;
      });
      if (ok && made) roofMade(made.refs, `Dormer ${made.mark} framed: ${made.marks.join(", ")}.`, made.failing);
      return;
    }
    if (ed.tool === "stair") {
      const s = nextStair();
      if (elev || !s) return;
      if (pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      pending.current = [];
      setNPend(0);
      let made: ReturnType<typeof addStair> | undefined;
      const ok = edit((p) => (made = addStair(p, s.row, pts[0], pts[1], s.o, angleAt(pts[0]))).project);
      if (!ok || !made) return;
      const { stair, failing } = made;
      roofMade(
        [{ id: stair.id, k: 0 }],
        `${stair.mark} drawn: ${stairText(stair)}, ${sizeTag(stair)}.`,
        failing ? [stair.mark] : [],
        "add stringers or a landing",
      );
      return;
    }
    if (ed.tool === "sheetMove" || ed.tool === "sheetScale") {
      if (!under || !sheet) return;
      if (pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      try {
        const next =
          ed.tool === "sheetMove" ? movedSheet(under, pts[0], pts[1]) : scaledSheet(under, pts[0], pts[1], ed.known);
        onProject((p) => ({ ...p, underlays: p.underlays?.map((x) => (x.id === under.id ? next : x)) }));
        setEd({ tool: ed.tool === "sheetScale" ? "sheetMove" : "select" });
      } catch (e) {
        pending.current = [];
        setNPend(0);
        setEditMsg(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (ed.tool === "section") {
      if (elev) return;
      if (pts.length < 2) {
        pending.current = pts;
        setNPend(1);
        return;
      }
      pending.current = [];
      setNPend(0);
      let name = "";
      const ok = edit((p) => {
        const r = addSection(p, pts[0], pts[1]);
        name = r.name;
        return r.project;
      });
      if (ok)
        setEditMsg(
          `Section ${name} looks the way its arrows point. It is drawn under Drawings; turn, move or rename it in Grids & stories.`,
        );
      return;
    }
    // move, copy, joint, measure: base point, then the new position; rotate: the base point alone
    if (ed.tool !== "joint" && ed.tool !== "measure" && !ed.sel) return;
    if (pts.length < 2 && ed.tool !== "rotate") {
      pending.current = pts;
      setNPend(1);
      return;
    }
    pending.current = [];
    setNPend(0);
    if (ed.tool === "measure") {
      const [dx, dy] = [Math.abs(pts[1][0] - pts[0][0]), Math.abs(pts[1][1] - pts[0][1])];
      setEditMsg(`${fmtFtIn(Math.hypot(dx, dy))} on plan (ΔX ${fmtFtIn(dx)}, ΔY ${fmtFtIn(dy)}).`);
      return;
    }
    if (ed.tool === "joint") {
      // one level: half way to the levels above and below it
      const zs = lvRows.filter((r) => r.structureId === workRow?.structureId).map((r) => r.z);
      const below = Math.max(...zs.filter((z) => z < workZ - 0.01));
      const above = Math.min(...zs.filter((z) => z > workZ + 0.01));
      let n = 0;
      const ok = edit((p) => {
        const r = moveJoint(p, pts[0], pts[1], ed.stack ? undefined : [(workZ + below) / 2, (workZ + above) / 2]);
        n = r.refs.length;
        return r.project;
      });
      if (ok)
        setEditMsg((x) =>
          `${n ? `Joint moved with ${n} member${n === 1 ? "" : "s"}.` : "Nothing meets at that point."} ${x}`.trim(),
        );
      return;
    }
    const to = pts[1] ?? pts[0];
    const d: [number, number, number] = [to[0] - pts[0][0], to[1] - pts[0][1], ed.dz];
    const refs = selection(ed).filter((r) => locations(project).some((l) => sameLoc(l, r)));
    if (ed.tool === "move") edit((p) => moveGroup(p, refs, d));
    else
      made((p) =>
        ed.tool === "mirror"
          ? mirrorGroup(p, refs, pts[0], to, ed.copy)
          : ed.tool === "rotate"
            ? rotateGroup(p, refs, pts[0], ed.angle, ed.turns, ed.copy)
            : copyGroup(p, refs, d, ed.count, ed.copy),
      );
  };
  /** an edit that makes members, which are selected then */
  const made = (fn: (p: Project) => { project: Project; refs: LocRef[] }): LocRef[] => {
    let refs: LocRef[] = [];
    const ok = edit((p) => {
      const r = fn(p);
      refs = r.refs;
      return r.project;
    });
    if (!ok || !refs.length) return [];
    setEdState((x) => ({ ...x, sel: refs[0], more: refs.slice(1) }));
    onSelect(refs[0].id);
    return refs;
  };
  /** Ctrl+C: the selection to the clipboard of this browser, for any level and any project */
  const copy = () => {
    const c = clipOf(project, selection(ed), lvRows);
    if (!c) return;
    try {
      saveClip(c);
      const n = selection(ed).length;
      setEditMsg(`${n} member${n === 1 ? "" : "s"} copied. Choose the work level, then paste with Ctrl+V.`);
    } catch {
      setEditMsg("Too many members to copy at once: copy fewer, or copy the story under Grids & stories.");
    }
  };
  const paste = (at?: P2) => {
    if (!clip) return setEditMsg("Nothing copied yet: select members and press Ctrl+C.");
    const refs = made((p) => pasteClip(p, clip, ed.levelId, lvRows, ed.copy, at));
    if (!refs.length) return;
    setEditMsg((x) => `${refs.length} member${refs.length === 1 ? "" : "s"} pasted on ${workRow?.name}. ${x}`.trim());
  };
  /** every member a rule finds from the selected one */
  const selectAll = (rule: SelectRule, ref = ed.sel) => {
    const found = selectBy(project, design, rule, ref);
    const first = found.find((r) => ref && sameLoc(r, ref)) ?? found[0];
    if (!first) return;
    setEd({ tool: "select", sel: first, more: found.filter((r) => r !== first) });
    onSelect(first.id);
  };
  /** right click: the member under the pointer joins what the commands act on */
  const openMenu = (x: number, y: number, hit?: LocRef) => {
    if (hit && !(editing && selection(ed).some((r) => sameLoc(r, hit)))) {
      if (editing) setEdState((s) => ({ ...s, sel: hit, more: [] }));
      onSelect(hit.id);
    }
    setMenu({ x, y, id: hit?.id });
  };
  /** the new roof members selected, and what they are; those that no standard size carries are named */
  const roofMade = (
    refs: LocRef[],
    said: string,
    failing: string[],
    tip = "give the ridge a support in between, or another material",
  ) => {
    const no = failing.length ? `No standard size passes for ${failing.join(", ")}: ${tip}. ` : "";
    setEditMsg((x) => `${said} ${no}${x}`.trim());
    setEdState((x) => ({ ...x, sel: refs[0], more: refs.slice(1) }));
    onSelect(refs[0].id);
  };
  roofsRef.current = (what) => {
    tools.setEditing(true);
    setEditMsg("");
    const ids = [...new Set(selection(ed).map((r) => r.id))];
    if (what === "join") {
      let joined: string[] = [];
      const ok = edit((p) => {
        const r = joinRoofs(p, ids);
        joined = r.joined;
        return r.project;
      });
      if (ok)
        setEditMsg((x) =>
          `Joined: ${joined.join(", ")}. Roof beams draws and sizes the ridge and valley beams. ${x}`.trim(),
        );
      return;
    }
    let made: ReturnType<typeof addRoofBeams> | undefined;
    const rafters = ids.filter((id) => project.members.some((m) => m.id === id && m.kind === "rafter"));
    const ok = edit((p) => (made = addRoofBeams(p, rafters)).project);
    if (ok && made) roofMade(made.refs, `${made.marks.join(", ")} drawn and sized.`, made.failing);
  };
  /** a window drawn in the 3D view: replaces the selection, or adds to it */
  const pickBox = (found: LocRef[], add: boolean) => {
    const old = add ? selection(ed) : [];
    const next = [...old, ...found.filter((r) => !old.some((o) => sameLoc(o, r)))];
    setEdState((x) => ({ ...x, sel: next[0], more: next.slice(1) }));
    if (next[0]) onSelect(next[0].id);
  };
  const live = {
    ...{ pick, pickBox, editing, ed, shape, project, targets, drawAt, edit, elev, rowAt, lvRows, angleAt },
    ...{ copy, paste, selectAll, openMenu, clip, nextStair },
  };
  const editRef = useRef(live);
  editRef.current = live;
  // a member picked in the navigator or a table is the one the edit tools act on
  useEffect(() => {
    const { ed: s, project: p } = editRef.current;
    if (editing && activeId && s.sel?.id !== activeId && locations(p).some((l) => l.id === activeId))
      setEdState((x) => ({ ...x, sel: { id: activeId, k: 0 }, more: [] }));
  }, [editing, activeId, setEdState]);
  /** take the selection off the model; a design left without a place goes too, unless it is kept */
  removeRef.current = () => {
    const refs = selection(ed);
    if (!refs.length) return;
    const after = deleteGroup(project, refs);
    const off = project.members.filter(
      (m) => refs.some((r) => r.id === m.id) && !after.members.find((x) => x.id === m.id)?.plan,
    );
    const marks = off.map((m) => m.mark);
    const all =
      off.length > 0 &&
      window.confirm(
        `Delete the design and calculation sheet of ${marks.slice(0, 12).join(", ")}${marks.length > 12 ? ` and ${marks.length - 12} more` : ""} too?\n\nOK: delete everything. Cancel: take ${off.length > 1 ? "them" : "it"} off the model and keep the design.`,
      );
    edit((p) => (all ? off : []).reduce((q, m) => removeMember(q, m.id), deleteGroup(p, refs)));
    setEdState((x) => ({ ...x, sel: undefined, more: [] }));
  };
  /** a point typed in the editor: "12, 16" or "@4, 0" from the last picked point */
  const typePoint = (text: string): boolean => {
    const last = pending.current[pending.current.length - 1];
    let at = parsePoint(text, last);
    // the size of an area is along its own sides
    const turn = !last || !areaTool({ ed, shape }) ? 0 : ed.tool === "draw" ? ed.areaAngle : angleAt(last);
    if (at && last && turn && text.trim().startsWith("@")) {
      const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      const [x, y] = [at[0] - last[0], at[1] - last[1]];
      at = [last[0] + c * x - s * y, last[1] + s * x + c * y];
    }
    if (!at) {
      setEditMsg(`Point: X, Y in feet, e.g. 12, 16.5 or 12, 16'-6"; @4, 0 from the last picked point.`);
      return false;
    }
    pick(at, undefined);
    return true;
  };
  // Esc: cancel the picked points (else clear the selection); Delete: remove the selected location
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select")) return;
      const { ed: s, ...act } = editRef.current;
      const ctrl = e.ctrlKey || e.metaKey ? e.key.toLowerCase() : "";
      // text selected on the page is copied as text
      if (ctrl === "c" && s.sel && !window.getSelection()?.toString()) act.copy();
      else if (ctrl === "v") setEdState((x) => ({ ...x, tool: "paste" }));
      else if (ctrl === "a") act.selectAll("all");
      else if (ctrl) return;
      else if (e.key === "Enter" && s.tool === "paste") act.paste();
      else if (e.key === "Escape") {
        if (pending.current.length) {
          pending.current = [];
          setNPend(0);
        } else setEdState((x) => ({ ...x, sel: undefined, more: [], tool: "select" }));
      } else if ((e.key === "Delete" || e.key === "Backspace") && s.sel) removeRef.current?.();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, removeRef, setEdState]);

  // deflected shape swinging between the two extremes; still at full scale when stopped
  useEffect(() => {
    if (!play || mode !== "results" || result !== "defl") return;
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      deflRef.current?.(Math.sin((t - t0) / 350));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      deflRef.current?.(1);
    };
  }, [play, mode, result]);

  useEffect(() => {
    const el = host.current;
    if (!model || !el) return;
    let cleanup = () => {};
    let disposed = false;
    void (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      const { CSS2DRenderer, CSS2DObject } = await import("three/examples/jsm/renderers/CSS2DRenderer.js");
      const { Line2 } = await import("three/examples/jsm/lines/Line2.js");
      const { LineGeometry } = await import("three/examples/jsm/lines/LineGeometry.js");
      const { LineMaterial } = await import("three/examples/jsm/lines/LineMaterial.js");
      const { LineSegments2 } = await import("three/examples/jsm/lines/LineSegments2.js");
      const { LineSegmentsGeometry } = await import("three/examples/jsm/lines/LineSegmentsGeometry.js");
      if (disposed) return;

      // plan (X, Y, Z up) → three (x, y up, z toward the viewer of the front elevation)
      const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
      const V = (p: Vec) => v3(p[0], p[1], p[2]);
      const UP = new THREE.Vector3(0, 1, 0);
      const scene = new THREE.Scene();
      const solid = mode === "physical" && !bw;
      if (solid) {
        // sky-to-paper gradient, part of the scene so a saved image has it
        const c = document.createElement("canvas");
        c.width = 2;
        c.height = 256;
        const g = c.getContext("2d")!;
        const lin = g.createLinearGradient(0, 0, 0, 256);
        lin.addColorStop(0, "#c3d0de");
        lin.addColorStop(1, "#f7f9fb");
        g.fillStyle = lin;
        g.fillRect(0, 0, 2, 256);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        scene.background = tex;
      } else scene.background = new THREE.Color(0xffffff);
      scene.add(new THREE.HemisphereLight(0xffffff, 0xb0a898, solid ? 1.5 : 1.1));
      const fill = new THREE.DirectionalLight(0xffffff, 0.5);
      fill.position.set(-40, 20, -30);
      scene.add(fill);

      const { min, max } = model.bounds;
      /** highest member or level datum */
      const top = Math.max(max[2], ...model.datums.map((d) => d.z));
      const R = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 5);
      const sym = R * 0.02; // symbol size, ft
      const center = v3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
      const sun = new THREE.DirectionalLight(0xffffff, solid ? 2 : 1.2);
      sun.position.copy(center).add(new THREE.Vector3(0.55, 1, 0.8).multiplyScalar(R * 2));
      sun.target.position.copy(center);
      scene.add(sun, sun.target);
      const shaded = solid && shadows && !shownLevel.startsWith("work:");
      if (shaded) {
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.normalBias = 0.05;
        Object.assign(sun.shadow.camera, {
          left: -R * 1.3,
          right: R * 1.3,
          top: R * 1.3,
          bottom: -R * 1.3,
          near: 0.1,
          far: R * 6,
        });
      }

      const ink = new THREE.LineBasicMaterial({ color: 0x111111 });
      const edges = (g: T.BufferGeometry, parent: T.Object3D, mat: T.LineBasicMaterial = ink) =>
        parent.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), mat));
      /** labels, decluttered on every frame: the selected member's first, then values, then member marks */
      const labelObjs: { o: T.Object3D; el: HTMLElement; pri: number }[] = [];
      const label = (text: string, at: T.Vector3, cls = "", force = false) => {
        if (!labels && !force) return;
        const d = document.createElement("div");
        d.textContent = text;
        d.className = `whitespace-nowrap rounded-sm border border-neutral-400 bg-white/90 px-1 text-[10px] leading-tight text-black ${cls}`;
        const o = new CSS2DObject(d);
        o.position.copy(at);
        scene.add(o);
        labelObjs.push({ o, el: d, pri: cls.includes("border-blue-600") ? 0 : force ? 1 : 2 });
      };
      /** grid bubbles and level datums: always drawn, never decluttered */
      const tagAt = (text: string, at: T.Vector3, cls: string, anchor = 0.5) => {
        const d = document.createElement("div");
        d.textContent = text;
        d.className = cls;
        const o = new CSS2DObject(d);
        o.center.set(anchor, 0.5);
        o.position.copy(at);
        scene.add(o);
        labelObjs.push({ o, el: d, pri: -1 });
      };
      const pickable: T.Object3D[] = [];
      const levelNo = new Map(model.memberLevels.map((l, i) => [l.id, i]));
      const [lvMode, lvId] = shownLevel.split(":");
      // elevation: the posts, beams, walls and footings drawn on the grid line
      const near = (q: P2) => !!elev && toSeg(q, elev.a, elev.b) <= 0.75;
      const onGrid = new Set(
        lvMode === "grid"
          ? locations(project)
              .filter((l) => shapeOfMember(project, l.id) !== "area" && near(l.a) && near(l.b))
              .map((l) => `${l.id}#${l.k}`)
          : [],
      );
      const visible = (m: ModelMember) =>
        layers[layerOf(m)] &&
        !hidden.has(m.id) &&
        (lvMode === "all" ||
          (lvMode === "grid" && onGrid.has(`${m.id}#${m.k}`)) ||
          (lvMode === "work" && m.levelId === belowId && (STANDING.has(m.kind) || m.kind === "stair")) ||
          (lvMode === "work" || lvMode === "only"
            ? m.levelId === lvId
            : lvMode === "upto" && (levelNo.get(m.levelId) ?? 0) <= (levelNo.get(lvId) ?? 0)));

      /** placement of a unit box as the piece: vertical pieces turned by yaw, others along their axis */
      const dummy = new THREE.Object3D();
      const matrixOf = (st: Stick) => {
        const a = V(st.a);
        const b = V(st.b);
        const len = Math.max(a.distanceTo(b), 0.01);
        // plumb pieces only: steep truss webs and braces keep their slope
        const vertical = Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]) < 0.01 * len;
        dummy.position.copy(a).add(b).multiplyScalar(0.5);
        dummy.rotation.set(0, vertical ? (st.yaw ?? 0) : 0, 0);
        if (vertical) dummy.scale.set(st.w, len, st.d);
        else {
          dummy.lookAt(b);
          dummy.scale.set(st.w, st.d, len);
        }
        dummy.updateMatrix();
        return dummy.matrix;
      };
      const stick = (st: Stick, mat: T.Material) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
        mesh.applyMatrix4(matrixOf(st));
        return mesh;
      };

      // pieces merged into one mesh (and one edge set) per material: a few draw calls however large the model
      const unit = new THREE.BoxGeometry(1, 1, 1);
      const unitPos = unit.getAttribute("position").array;
      const unitNrm = unit.getAttribute("normal").array;
      const unitIdx = unit.getIndex()!.array;
      const unitEdges = new THREE.EdgesGeometry(unit).getAttribute("position").array;
      const batches = new Map<T.Material, { sticks: Stick[]; ids: string[]; edge?: T.LineBasicMaterial }>();
      const addStick = (st: Stick, mat: T.Material, id: string, edge?: T.LineBasicMaterial) => {
        const b = batches.get(mat) ?? { sticks: [], ids: [], edge };
        b.sticks.push(st);
        b.ids.push(id);
        batches.set(mat, b);
      };
      const flush = () => {
        const v = new THREE.Vector3();
        const nm = new THREE.Matrix3();
        for (const [mat, { sticks, ids, edge }] of batches) {
          const nv = unitPos.length / 3;
          const pos = new Float32Array(sticks.length * unitPos.length);
          const nrm = new Float32Array(sticks.length * unitNrm.length);
          const idx = new Uint32Array(sticks.length * unitIdx.length);
          const ed = edge ? new Float32Array(sticks.length * unitEdges.length) : undefined;
          sticks.forEach((st, k) => {
            const mx = matrixOf(st);
            nm.getNormalMatrix(mx);
            for (let i = 0; i < nv; i++) {
              v.fromArray(unitPos, i * 3)
                .applyMatrix4(mx)
                .toArray(pos, (k * nv + i) * 3);
              v.fromArray(unitNrm, i * 3)
                .applyMatrix3(nm)
                .normalize()
                .toArray(nrm, (k * nv + i) * 3);
            }
            for (let i = 0; i < unitIdx.length; i++) idx[k * unitIdx.length + i] = unitIdx[i] + k * nv;
            if (ed)
              for (let i = 0; i < unitEdges.length / 3; i++)
                v.fromArray(unitEdges, i * 3)
                  .applyMatrix4(mx)
                  .toArray(ed, k * unitEdges.length + i * 3);
          });
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
          g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
          g.setIndex(new THREE.BufferAttribute(idx, 1));
          const mesh = new THREE.Mesh(g, mat);
          mesh.castShadow = shaded && !mat.transparent;
          mesh.receiveShadow = shaded;
          mesh.userData.ids = ids; // box k = triangles 12k … 12k + 11
          pickable.push(mesh);
          scene.add(mesh);
          if (ed) {
            const lg = new THREE.BufferGeometry();
            lg.setAttribute("position", new THREE.BufferAttribute(ed, 3));
            scene.add(new THREE.LineSegments(lg, edge));
          }
        }
        unit.dispose();
      };

      // ----- lateral-model geometry (projects without placed members) -----
      const wallShape = (w: ModelWall) => {
        const s = new THREE.Shape();
        s.moveTo(0, 0).lineTo(w.length, 0).lineTo(w.length, w.height).lineTo(0, w.height).closePath();
        for (const o of w.openings) {
          const a = Math.max(0, o.x);
          const b = Math.min(w.length, o.x + o.w);
          const top = Math.min(w.height - 0.05, o.sill + o.h);
          if (b - a < 0.05 || top <= o.sill) continue;
          const bot = Math.max(o.sill, 0.001);
          const hole = new THREE.Path();
          hole.moveTo(a, bot).lineTo(b, bot).lineTo(b, top).lineTo(a, top).closePath();
          s.holes.push(hole);
        }
        return s;
      };
      const place = (o: T.Object3D, w: ModelWall) => {
        o.position.copy(v3(w.x0, w.y0, w.z0));
        if (w.dir === "Y") o.rotation.y = Math.PI / 2;
      };
      // the lateral model's simplified shell, when no member carries real geometry
      const shell = !model.members.length;
      // physical view: the lateral model framed (shear walls, the rest of the lines, roof framing, footing)
      const framed =
        mode === "physical"
          ? model.framing.filter(
              (f) =>
                layers[layerOf(f)] &&
                !hidden.has(f.id) &&
                (lvMode !== "grid" || f.physical.every((st) => near([st.a[0], st.a[1]]) && near([st.b[0], st.b[1]]))),
            )
          : [];
      const roofFramed = framed.some((f) => ROOF.has(f.kind));
      if (floors && shell)
        for (const lv of model.levels) {
          const g = new THREE.PlaneGeometry(model.Lx, model.Ly);
          g.rotateX(-Math.PI / 2);
          g.translate(model.Lx / 2, lv.z, -model.Ly / 2);
          scene.add(
            new THREE.Mesh(
              g,
              new THREE.MeshBasicMaterial({
                color: 0xd4d4d8,
                transparent: true,
                opacity: 0.25,
                side: THREE.DoubleSide,
                depthWrite: false,
              }),
            ),
          );
          edges(g, scene, new THREE.LineBasicMaterial({ color: 0x737373 }));
          label(`${lv.name}  EL ${fmtFtIn(lv.z)}`, v3(model.Lx + 1, model.Ly, lv.z), "text-neutral-600");
        }
      const lineMat = new THREE.MeshLambertMaterial({
        color: 0xe5e7eb,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      for (const w of shell && !framed.length ? model.lines : []) {
        const g = new THREE.ShapeGeometry(wallShape(w));
        const grp = new THREE.Group();
        grp.add(new THREE.Mesh(g, lineMat));
        edges(g, grp, new THREE.LineBasicMaterial({ color: 0x525252 }));
        place(grp, w);
        scene.add(grp);
        label(w.id, w.dir === "X" ? v3(-2, w.y0, w.z0) : v3(w.x0, w.y0 + w.length + 2, w.z0), "font-semibold");
      }
      for (const w of model.shearWalls.filter(
        (q) => !hidden.has(q.memberId ?? "") && !framed.some((f) => f.id === q.memberId),
      )) {
        const g = new THREE.ExtrudeGeometry(wallShape(w), { depth: SHEAR_T, bevelEnabled: false });
        g.translate(0, 0, -SHEAR_T / 2);
        const active = w.memberId === activeId;
        const color = active ? ACTIVE : mode === "results" ? utilColor(w.ratio) : STATE_COLOR[w.state ?? "none"];
        const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color }));
        mesh.userData.memberId = w.memberId;
        pickable.push(mesh);
        const grp = new THREE.Group();
        grp.add(mesh);
        edges(g, grp);
        place(grp, w);
        scene.add(grp);
        const mid =
          w.dir === "X"
            ? v3(w.x0 + w.length / 2, w.y0, w.z0 + w.height)
            : v3(w.x0, w.y0 + w.length / 2, w.z0 + w.height);
        label(`${w.label}${w.ratio !== undefined ? `  ${fmt(w.ratio, 2)}` : ""}`, mid, active ? "border-blue-600" : "");
      }
      if (roof && shell && model.roof && mode === "physical" && !roofFramed) {
        const { ridge, eave, rise } = model.roof;
        const X = model.Lx;
        const Y = model.Ly;
        const top = eave + rise;
        const p =
          ridge === "X"
            ? [v3(0, 0, eave), v3(X, 0, eave), v3(X, Y / 2, top), v3(0, Y / 2, top), v3(0, Y, eave), v3(X, Y, eave)]
            : [v3(0, 0, eave), v3(0, Y, eave), v3(X / 2, Y, top), v3(X / 2, 0, top), v3(X, 0, eave), v3(X, Y, eave)];
        const tri = [0, 1, 2, 0, 2, 3, 4, 3, 2, 4, 2, 5, 0, 3, 4, 1, 5, 2];
        const g = new THREE.BufferGeometry().setFromPoints(tri.map((i) => p[i]));
        g.computeVertexNormals();
        scene.add(
          new THREE.Mesh(
            g,
            new THREE.MeshLambertMaterial({
              color: 0xa8a29e,
              transparent: true,
              opacity: 0.4,
              side: THREE.DoubleSide,
              depthWrite: false,
            }),
          ),
        );
        edges(g, scene, new THREE.LineBasicMaterial({ color: 0x404040 }));
        label(`Ridge  EL ${fmtFtIn(top)}`, p[ridge === "X" ? 2 : 3]);
      }

      // ----- placed members -----
      const members = [
        ...model.members.filter(visible),
        ...framed.filter((f) => roof || !(ROOF.has(f.kind) || f.kind === "ceilingJoist")),
      ];
      const labelOf = (m: ModelMember, extra = "") =>
        `${m.label}${tags === "size" && m.tag ? ` ${m.tag}` : ""}${
          m.analytical.element?.typical || TRUSSES.has(m.kind) ? " (typ.)" : ""
        }${extra}`;

      // structural grids and level datums (drawing aids)
      if (grids || editing) {
        const gz = editing ? workZ : (model.datums[0]?.z ?? 0);
        const gmat = new THREE.LineDashedMaterial({ color: 0x6b7280, dashSize: R * 0.05, gapSize: R * 0.02 });
        const alongX = elev && elev.a[1] === elev.b[1];
        /** in an elevation the grid lines across it stand upright, with the bubble on top */
        const gridLine = (g: { a: P2; b: P2 }): [Vec, Vec, Vec[]] | undefined => {
          if (!elev)
            return [
              [...g.a, gz],
              [...g.b, gz],
              [
                [...g.a, gz],
                [...g.b, gz],
              ],
            ];
          if (alongX ? g.a[0] !== g.b[0] : g.a[1] !== g.b[1]) return undefined;
          const q: P2 = alongX ? [g.a[0], elev.a[1]] : [elev.a[0], g.a[1]];
          const head: Vec = [...q, top + 3];
          return [[...q, min[2] - 1], head, [head]];
        };
        for (const g of model.grids) {
          const drawn = gridLine(g);
          if (!drawn) continue;
          const [from, to, bubbles] = drawn;
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(from), V(to)]), gmat);
          line.computeLineDistances();
          scene.add(line);
          for (const p of bubbles)
            tagAt(
              g.name,
              V(p),
              "flex h-5 w-5 items-center justify-center rounded-full border border-black bg-white text-[10px] font-semibold text-black",
            );
        }
        // building sections: the line, and at both ends the arrow that shows which way it looks
        for (const s of elev ? [] : (project.sections ?? [])) {
          const L = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
          const [ux, uy] = [(s.x2 - s.x1) / L, (s.y2 - s.y1) / L];
          const at = (along: number, look: number) =>
            v3(s.x1 + ux * along - uy * look, s.y1 + uy * along + ux * look, gz);
          const [h, w] = [R * 0.05, R * 0.02];
          const lines = [at(0, 0), at(L, 0)];
          for (const e of [0, L])
            lines.push(at(e, 0), at(e, h), at(e, h), at(e - w, h - 1.5 * w), at(e, h), at(e + w, h - 1.5 * w));
          scene.add(
            new THREE.LineSegments(
              new THREE.BufferGeometry().setFromPoints(lines),
              new THREE.LineBasicMaterial({ color: 0x000000 }),
            ),
          );
          for (const e of [-w, L + w])
            tagAt(
              s.name,
              at(e, 0),
              "flex h-5 min-w-5 items-center justify-center rounded-full bg-black px-1 text-[10px] font-semibold text-white",
            );
        }
        const dmat = new THREE.LineDashedMaterial({ color: 0x9ca3af, dashSize: R * 0.03, gapSize: R * 0.015 });
        // levels of several buildings: one label to a height, close heights labelled at different corners
        const heights = new Map<number, string[]>();
        for (const d of [...model.datums].sort((p, q) => p.z - q.z))
          heights.set(d.z, [...(heights.get(d.z) ?? []), d.name]);
        const corners = [
          { at: [max[0] + 4, min[1] - 4], to: [min[0] - 4, min[1] - 4], anchor: 0.5, z: -Infinity },
          { at: [max[0] + 4, max[1] + 4], to: [max[0] + 4, min[1] - 4], anchor: 1, z: -Infinity },
          { at: [min[0] - 4, min[1] - 4], to: [max[0] + 4, min[1] - 4], anchor: 0, z: -Infinity },
        ];
        // from above they lie on one another
        for (const d of planOnly ? [] : [...heights].map(([z, names]) => ({ z, name: names.join(", ") }))) {
          const c =
            corners.find((x) => d.z - x.z >= R * 0.08) ?? corners.reduce((x, y) => (d.z - y.z > d.z - x.z ? y : x));
          c.z = d.z;
          const [a, b] = elev
            ? [v3(...elev.a, d.z), v3(...elev.b, d.z)]
            : [v3(c.to[0], c.to[1], d.z), v3(c.at[0], c.at[1], d.z)];
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), dmat);
          line.computeLineDistances();
          scene.add(line);
          tagAt(
            `▽ ${d.name}  EL ${fmtFtIn(d.z)}`,
            elev && c !== corners[0] ? a : b,
            "whitespace-nowrap border-b border-black bg-white/80 px-1 text-[10px] leading-tight text-black",
            elev ? 0.5 : c.anchor,
          );
        }
      }

      /** arrows by color: shafts in one set of lines, heads in one mesh, however many loads there are */
      const arrows = new Map<number, { shafts: number[]; heads: { at: T.Vector3; up: boolean; k: number }[] }>();
      const H = R * 0.14;
      /** a load as arrows on its member, to the scale of the largest line load; an upward one points up from it */
      const drawLoad = (
        l: Omit<BeamLoad, "type">,
        total: number,
        tipAt: (x: number) => T.Vector3,
        wMax: number,
        col: number,
        text?: (v: string) => string,
      ) => {
        const to = arrows.get(col) ?? { shafts: [], heads: [] };
        arrows.set(col, to);
        const arrow = (tip: T.Vector3, h: number, v: number, k: number) => {
          const tail = tip.clone().addScaledVector(UP, h);
          to.shafts.push(...tip.toArray(), ...tail.toArray());
          to.heads.push({ at: v < 0 ? tail : tip, up: v < 0, k });
          return tail;
        };
        if (l.kind === "point") {
          // longer than a line load, so that the value stands clear of one at the same place
          const top = arrow(tipAt(l.x ?? 0), H * 1.35, l.P ?? 0, 1.2);
          if (text) label(text(kips(l.P ?? 0)), top.clone().addScaledVector(UP, sym * 0.8), "", true);
          return;
        }
        const x1 = l.x1 ?? 0;
        const x2 = l.x2 ?? total;
        const w1 = l.w1 ?? 0;
        const w2 = l.kind === "linear" ? (l.w2 ?? w1) : w1;
        const n = Math.max(2, Math.round(((x2 - x1) / total) * 12));
        const tops = Array.from({ length: n + 1 }, (_, i) => {
          const w = w1 + ((w2 - w1) * i) / n;
          return arrow(tipAt(x1 + ((x2 - x1) * i) / n), Math.max(sym, (Math.abs(w) / wMax) * H), w, 0.7);
        });
        tops.slice(1).forEach((q, i) => to.shafts.push(...tops[i].toArray(), ...q.toArray()));
        if (text)
          label(
            text(`${fmt((w1 + w2) / 2, 0)} plf`),
            tops[Math.floor(tops.length / 2)].clone().addScaledVector(UP, sym * 0.8),
            "",
            true,
          );
      };
      const flushLoads = () => {
        for (const [color, { shafts, heads }] of arrows) {
          const g = new LineSegmentsGeometry();
          g.setPositions(shafts);
          scene.add(new LineSegments2(g, new LineMaterial({ linewidth: 1.6, color })));
          const mesh = new THREE.InstancedMesh(
            new THREE.ConeGeometry(sym * 0.4, sym, 10),
            new THREE.MeshBasicMaterial({ color }),
            heads.length,
          );
          heads.forEach(({ at, up, k }, i) => {
            dummy.position.copy(at).addScaledVector(UP, (up ? -0.5 : 0.5) * sym * k);
            dummy.rotation.set(up ? 0 : Math.PI, 0, 0);
            dummy.scale.set(k, k, k);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
          });
          scene.add(mesh);
        }
      };

      if (mode === "physical") {
        const mats = new Map<string, T.Material>();
        /** both: seen from its two sides */
        const matFor = (color: number, opacity: number, both = opacity < 1) => {
          const key = `${color}-${opacity}-${both}-${bw}`;
          if (!mats.has(key)) {
            const common = {
              color,
              transparent: opacity < 1,
              opacity,
              depthWrite: opacity >= 1,
              side: both ? THREE.DoubleSide : THREE.FrontSide,
              // faces pushed back so the edges draw crisply over them
              polygonOffset: true,
              polygonOffsetFactor: 1,
              polygonOffsetUnits: 1,
            };
            mats.set(
              key,
              bw
                ? new THREE.MeshBasicMaterial(common)
                : new THREE.MeshStandardMaterial({ ...common, roughness: 0.8, metalness: 0 }),
            );
          }
          return mats.get(key)!;
        };
        const edgeMat = bw
          ? new THREE.LineBasicMaterial({ color: 0x111111 })
          : new THREE.LineBasicMaterial({ color: 0x3f3f46, transparent: true, opacity: 0.35 });
        const seen = new Set(members.map((m) => `${m.id}#${m.k}`));
        joints.forEach((j, i) => {
          const mat = matFor(bw ? 0x111111 : jointColor(j), 1);
          for (const q of j.places) {
            if (!seen.has(`${j.sourceId}#${q.k}`) || !seen.has(`${j.receiverId}#${q.recvK}`)) continue;
            for (const st of jointSticks(j, q, project)) addStick(st, mat, `joint:${i}#${q.k}`);
            if (labels && tags === "joints")
              label(j.mark, V(q.to ? (q.at.map((c, n) => (c + q.to![n]) / 2) as Vec) : q.at), "font-semibold");
          }
        });
        const chosen = new Set(selection({ sel: ed.sel, more: ed.more }).map((r) => `${r.id}#${r.k}`));
        for (const m of members) {
          const active = editing && ed.sel ? chosen.has(`${m.id}#${m.k}`) : m.id === activeId;
          /** color and opacity of its pieces of a material; none for a covering that is not shown */
          const paint = (name: Mat) => {
            const covering = name === "sheathing" || name === "gypsum";
            if (covering && (!sheathing || bw)) return undefined;
            let { color, opacity } = MAT[name];
            const structural = !covering && name !== "rebar";
            if (bw) {
              color = name === "rebar" ? 0x111111 : 0xffffff;
              opacity = 1;
            } else if (structural && colorBy === "type") color = TYPE_COLOR[groupOf(m)];
            else if (structural && colorBy === "size") color = sizes.get(m.tag) ?? OTHER_SIZE;
            else if (structural && colorBy === "check") color = STATE_COLOR[m.state ?? "none"];
            if (active && structural) color = ACTIVE;
            return { color, opacity };
          };
          for (const st of m.physical) {
            const name = st.mat ?? "wood";
            const c = paint(name);
            if (c)
              addStick(st, matFor(c.color, c.opacity), `${m.id}#${m.k}`, MAT[name].edges || bw ? edgeMat : undefined);
          }
          for (const q of m.panels) {
            const c = paint(q.mat);
            if (!c) continue;
            const tri = q.pts.slice(1, -1).flatMap((_, i) => [q.pts[0], q.pts[i + 1], q.pts[i + 2]]);
            const g = new THREE.BufferGeometry().setFromPoints(tri.map(V));
            g.computeVertexNormals();
            // one face, where a sheathing box shows two: more opaque to read the same
            const mesh = new THREE.Mesh(g, matFor(c.color, Math.min(1, c.opacity * 1.6), true));
            mesh.userData.memberId = m.id;
            mesh.userData.k = m.k;
            pickable.push(mesh);
            scene.add(mesh);
            scene.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(q.pts.map(V)), edgeMat));
          }
          if (m.label) label(labelOf(m), V(m.at).add(new THREE.Vector3(0, 0.4, 0)), active ? "border-blue-600" : "");
        }
        flush();
        // the loads entered on the members, while they are put on
        if (editing) {
          const spots = new Map(locations(project).map((l) => [`${l.id}#${l.k}`, l]));
          const on = members.flatMap((m) => {
            const l = (loading || m.id === activeId) && spots.get(`${m.id}#${m.k}`);
            const extra = l && "extra" in l.m ? (l.m.extra as ExtraLoad[]).filter((e) => e.kind !== "drift") : [];
            return l && extra.length ? [{ l, m, extra }] : [];
          });
          const wMax = Math.max(
            1,
            ...on.flatMap(({ extra }) => extra.flatMap((e) => [Math.abs(e.w ?? 0), Math.abs(e.w2 ?? 0)])),
          );
          for (const { l, m, extra } of on) {
            const axis = loadAxis(l);
            const top = Math.max(
              ...m.physical
                .filter((s) => s.mat !== "sheathing" && s.mat !== "gypsum" && s.mat !== "rebar")
                .map((s) => (s.a[0] === s.b[0] && s.a[1] === s.b[1] ? Math.max(s.a[2], s.b[2]) : s.b[2] + s.d / 2)),
            );
            const rise = axis ? beamRise(l.m, axis.T) : 0;
            const tipAt = (x: number) =>
              axis
                ? v3(axis.a[0] + axis.u[0] * x, axis.a[1] + axis.u[1] * x, top - rise * (1 - x / axis.T))
                : v3(l.a[0], l.a[1], top);
            for (const e of extra)
              drawLoad(
                { ...e, kind: e.kind === "point" ? "point" : "linear", w1: e.w },
                axis?.T ?? 0,
                tipAt,
                wMax,
                new THREE.Color(LOAD_COLOR[e.type]).getHex(),
                (v) => `${/^(Point|Line) load$/.test(e.label) ? "" : `${e.label}: `}${v} ${e.type}`,
              );
          }
        }
        flushLoads();
      } else {
        const colorMats = new Map<number, T.Material>();
        // analytical model: centrelines, surfaces, nodes, supports, releases
        for (const m of members) {
          const active = m.id === activeId;
          const color = active
            ? ACTIVE
            : mode === "results"
              ? result === "util"
                ? utilColor(m.ratio)
                : 0x9aa5b1
              : bw
                ? 0x111111
                : ANALYTICAL;
          for (const s of m.analytical.surfaces) {
            const g = new THREE.BufferGeometry().setFromPoints([0, 1, 2, 0, 2, 3].map((i) => V(s[i])));
            g.computeVertexNormals();
            const mesh = new THREE.Mesh(
              g,
              new THREE.MeshBasicMaterial({
                color: mode === "results" ? color : bw ? 0xd4d4d4 : 0x93c5fd,
                transparent: true,
                opacity: 0.22,
                side: THREE.DoubleSide,
                depthWrite: false,
              }),
            );
            mesh.userData.memberId = m.id;
            pickable.push(mesh);
            scene.add(mesh);
            const outline = new THREE.LineLoop(
              new THREE.BufferGeometry().setFromPoints(s.map(V)),
              new THREE.LineBasicMaterial({ color }),
            );
            scene.add(outline);
          }
          if (mode === "results") {
            // thick centrelines in the utilisation colour
            if (!colorMats.has(color)) colorMats.set(color, new THREE.MeshLambertMaterial({ color }));
            for (const [a, b] of m.analytical.lines)
              addStick({ a, b, w: sym * 0.35, d: sym * 0.35 }, colorMats.get(color)!, m.id);
          } else if (m.analytical.lines.length) {
            const g = new THREE.BufferGeometry().setFromPoints(m.analytical.lines.flat().map(V));
            const seg = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color }));
            seg.userData.memberId = m.id;
            pickable.push(seg);
            scene.add(seg);
          }
          // supports
          const supMat = new THREE.MeshLambertMaterial({ color: SUPPORT });
          for (const s of m.analytical.supports) {
            const at = V(s.at);
            if (s.kind === "pin" || s.kind === "roller") {
              const cone = new THREE.Mesh(new THREE.ConeGeometry(sym, sym * 1.4, 4), supMat);
              cone.position.copy(at).add(new THREE.Vector3(0, -sym * 0.7, 0));
              scene.add(cone);
              if (s.kind === "roller") {
                const cyl = new THREE.Mesh(new THREE.SphereGeometry(sym * 0.35, 10, 8), supMat);
                cyl.position.copy(at).add(new THREE.Vector3(0, -sym * 1.75, 0));
                scene.add(cyl);
              }
            } else if (s.kind === "fixed") {
              const plate = new THREE.Mesh(new THREE.BoxGeometry(sym * 3, sym * 0.4, sym * 3), supMat);
              plate.position.copy(at).add(new THREE.Vector3(0, -sym * 0.2, 0));
              scene.add(plate);
              edges(plate.geometry, plate);
            } else {
              const len = m.analytical.surfaces[0]
                ? V(m.analytical.surfaces[0][0]).distanceTo(V(m.analytical.surfaces[0][1]))
                : sym * 4;
              const d = s.dir ?? [1, 0, 0];
              const bar = stick(
                {
                  a: [s.at[0] - (d[0] * len) / 2, s.at[1] - (d[1] * len) / 2, s.at[2] - sym * 0.3],
                  b: [s.at[0] + (d[0] * len) / 2, s.at[1] + (d[1] * len) / 2, s.at[2] - sym * 0.3],
                  w: sym * 1.2,
                  d: sym * 0.6,
                },
                supMat,
              );
              scene.add(bar);
            }
          }
          if (mode === "analytical")
            for (const r of m.analytical.releases) {
              const d = document.createElement("div");
              d.className = "h-2 w-2 rounded-full border border-black bg-white";
              const o = new CSS2DObject(d);
              o.position.copy(V(r));
              scene.add(o);
            }
          const util = m.ratio !== undefined ? `  ${fmt(m.ratio, 2)}` : "";
          if (mode === "analytical" || result === "util")
            label(
              labelOf(m, mode === "results" ? util : ""),
              V(m.at).add(new THREE.Vector3(0, 0.4, 0)),
              active ? "border-blue-600" : "",
            );
        }
        flush();
        // nodes, one instanced mesh
        const nodes = new THREE.InstancedMesh(
          new THREE.SphereGeometry(sym * 0.32, 10, 8),
          new THREE.MeshBasicMaterial({ color: 0x111827 }),
          model.nodes.length,
        );
        model.nodes.forEach((nd, i) => {
          dummy.position.copy(V(nd.at));
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          nodes.setMatrixAt(i, dummy.matrix);
        });
        scene.add(nodes);
        for (const nd of model.nodes) {
          if (nodeNos)
            label(
              `N${nd.n}`,
              V(nd.at).add(new THREE.Vector3(sym, sym, 0)),
              "border-transparent bg-transparent text-blue-800",
              true,
            );
        }

        // applied loads (analytical mode)
        if (mode === "analytical" && loadCase !== "none") {
          const types = loadCase === "all" ? presentTypes : [loadCase];
          const ws = members.flatMap((m) =>
            types.flatMap((t) =>
              (m.analytical.element?.loads[t] ?? []).map((l) => Math.max(Math.abs(l.w1 ?? 0), Math.abs(l.w2 ?? 0))),
            ),
          );
          const wMax = Math.max(1, ...ws);
          for (const m of members) {
            const e = m.analytical.element;
            if (!e) continue;
            // values on the selected member, or on all members for one load type (all types at once overlap)
            const active = m.id === activeId;
            const tag = active || (labels && loadCase !== "all");
            types.forEach((t, k) => {
              const col = new THREE.Color(LOAD_COLOR[t]).getHex();
              const lift = new THREE.Vector3(0, sym * 0.6 * k, 0);
              for (const l of e.loads[t] ?? [])
                drawLoad(
                  l,
                  e.total,
                  (x) => V(alongElement(e, x)).add(lift),
                  wMax,
                  col,
                  tag
                    ? (v) => `${l.kind === "point" ? "P = " : active && l.label ? `${l.label}: ` : ""}${v} ${t}`
                    : undefined,
                );
            });
          }
          flushLoads();
        }

        // results diagrams
        if (mode === "results" && result !== "util") {
          const els = members.filter((m) => m.analytical.element).map((m) => ({ m, e: m.analytical.element! }));
          const absMax = (xs: number[]) => xs.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
          const H = R * 0.16 * amp;
          /** a line of screen width w (px) coloured point by point */
          const fatLine = (pts: T.Vector3[], w: number, colors: number[]): Line2 => {
            const g = new LineGeometry();
            g.setPositions(pts.flatMap((p) => p.toArray()));
            g.setColors(colors.flatMap((c) => new THREE.Color(c).toArray()));
            return new Line2(g, new LineMaterial({ linewidth: w, vertexColors: true }));
          };
          if (result === "M" || result === "V") {
            const sMax = Math.max(
              1e-9,
              ...els.map(({ e }) => (result === "M" ? absMax([...e.Mmax, ...e.Mmin]) : absMax([...e.Vmax, ...e.Vmin]))),
            );
            const base0 = result === "M" ? DC.moment : DC.shear;
            const col = new THREE.Color(base0).getHex();
            for (const { m, e } of els) {
              const xs = result === "M" ? e.x : e.shearX;
              for (const ys of result === "M" ? [e.Mmax, e.Mmin] : [e.Vmax, e.Vmin]) {
                // sagging moment drawn below the member (tension face); positive shear above
                const sign = result === "M" ? -1 : 1;
                const base = xs.map((x) => V(alongElement(e, x)));
                const curve = xs.map((_, i) =>
                  base[i].clone().add(UP.clone().multiplyScalar((sign * ys[i] * H) / sMax)),
                );
                const tone = new THREE.Color();
                const at = (y: number) => tone.set(rampColor(base0, Math.abs(y) / sMax)).toArray();
                const pos: number[] = [];
                const rgb: number[] = [];
                for (let i = 0; i < xs.length - 1; i++) {
                  for (const p of [base[i], curve[i], curve[i + 1], base[i], curve[i + 1], base[i + 1]])
                    pos.push(p.x, p.y, p.z);
                  const [c0, c1] = [at(ys[i]), at(ys[i + 1])];
                  rgb.push(...c0, ...c0, ...c1, ...c0, ...c1, ...c1);
                }
                const g = new THREE.BufferGeometry();
                g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
                g.setAttribute("color", new THREE.Float32BufferAttribute(rgb, 3));
                scene.add(
                  new THREE.Mesh(
                    g,
                    new THREE.MeshBasicMaterial({
                      vertexColors: true,
                      transparent: true,
                      opacity: 0.6,
                      side: THREE.DoubleSide,
                      depthWrite: false,
                    }),
                  ),
                );
                scene.add(fatLine(curve, 2, new Array<number>(curve.length).fill(col)));
              }
              const ys = result === "M" ? [...e.Mmax, ...e.Mmin] : [...e.Vmax, ...e.Vmin];
              const xsAll = result === "M" ? [...e.x, ...e.x] : [...e.shearX, ...e.shearX];
              const hi = ys.reduce((b, v, i) => (v > ys[b] ? i : b), 0);
              const lo = ys.reduce((b, v, i) => (v < ys[b] ? i : b), 0);
              const tag = (i: number) => {
                const v = ys[i];
                if (Math.abs(v) < 1e-6) return;
                const sign = result === "M" ? -1 : 1;
                const at = V(alongElement(e, xsAll[i])).add(
                  UP.clone().multiplyScalar((sign * v * H) / sMax + sign * Math.sign(v) * sym),
                );
                label(
                  `${m.label} ${result === "M" ? `M = ${fmt(v / 1000, 2)} kip-ft` : `V = ${kips(v)}`}`,
                  at,
                  "",
                  true,
                );
              };
              tag(hi);
              if (lo !== hi && Math.abs(ys[lo]) > 0.05 * Math.abs(ys[hi])) tag(lo);
            }
          }
          if (result === "defl") {
            const dMax = Math.max(1e-9, ...els.map(({ e }) => absMax(e.defl)));
            const moving: { line: Line2; base: T.Vector3[]; off: number[] }[] = [];
            for (const { m, e } of els) {
              if (absMax(e.defl) < 1e-9) continue;
              const base = e.x.map((x) => V(alongElement(e, x)));
              const off = e.defl.map((v) => (-v * H) / dMax);
              const pts = base.map((p, i) => p.clone().add(new THREE.Vector3(0, off[i], 0)));
              const line = fatLine(
                pts,
                4,
                e.defl.map((v) => rampColor(DC.defl, Math.abs(v) / dMax)),
              );
              scene.add(line);
              moving.push({ line, base, off });
              const i = e.defl.reduce((b, v, k) => (Math.abs(v) > Math.abs(e.defl[b]) ? k : b), 0);
              const span = e.supports.length > 1 ? e.supports[1] - e.supports[0] : e.total;
              const ratio = e.defl[i] > 0 ? ` (L/${fmt((span * 12) / e.defl[i], 0)})` : "";
              label(
                `${m.label} Δ = ${fmt(e.defl[i], 3)} in${ratio}`,
                pts[i].clone().add(new THREE.Vector3(0, -sym * 1.5, 0)),
                "",
                true,
              );
            }
            deflRef.current = (f) => {
              for (const { line, base, off } of moving)
                line.geometry.setPositions(base.flatMap((p, i) => [p.x, p.y + off[i] * f, p.z]));
              // the labels keep their place: only the model is drawn again
              renderer.render(scene, camera);
            };
          }
          if (result === "N" && frame) {
            const shown = frame.axial.filter((q) => members.some((m) => m.id === q.memberId));
            const nMax = Math.max(1e-9, ...shown.flatMap((q) => q.N.map(Math.abs)));
            for (const q of shown) {
              const [a, b] = [V(q.a), V(q.b)];
              const out = (p: T.Vector3, n: number) =>
                p.clone().add(new THREE.Vector3((Math.abs(n) * H * 0.6) / nMax, 0, 0));
              const g = new THREE.BufferGeometry().setFromPoints([
                a,
                out(a, q.N[0]),
                out(b, q.N[1]),
                a,
                out(b, q.N[1]),
                b,
              ]);
              const n = Math.abs(q.N[0]) >= Math.abs(q.N[1]) ? q.N[0] : q.N[1];
              scene.add(
                new THREE.Mesh(
                  g,
                  new THREE.MeshBasicMaterial({
                    color: rampColor(DC.axial, Math.abs(n) / nMax),
                    transparent: true,
                    opacity: 0.7,
                    side: THREE.DoubleSide,
                    depthWrite: false,
                  }),
                ),
              );
              if (Math.abs(n) > 0.5)
                label(
                  `${q.mark} N = ${kips(Math.abs(n))} ${n > 0 ? "C" : "T"}`,
                  a
                    .clone()
                    .lerp(b, 0.5)
                    .add(new THREE.Vector3(sym, 0, 0)),
                  "",
                  true,
                );
            }
          }
          if (result === "soil" && frame) {
            // drawn below each strip, the largest pressure labelled
            const shown = frame.soil.flatMap((s) => {
              const e = els.find(({ m }) => m.id === s.memberId && m.k === s.k)?.e;
              return e ? [{ s, e }] : [];
            });
            const qMax = Math.max(1, ...shown.flatMap(({ s }) => s.q));
            for (const { s, e } of shown) {
              const base = s.x.map((x) => V(alongElement(e, x)));
              const curve = base.map((b, i) => b.clone().add(new THREE.Vector3(0, (-s.q[i] * H) / qMax, 0)));
              const pos: number[] = [];
              const rgb: number[] = [];
              const at = (q: number) => new THREE.Color(rampColor(DC.pressure, q / qMax)).toArray();
              for (let i = 0; i + 1 < base.length; i++) {
                for (const p of [base[i], curve[i], curve[i + 1], base[i], curve[i + 1], base[i + 1]])
                  pos.push(p.x, p.y, p.z);
                const [c0, c1] = [at(s.q[i]), at(s.q[i + 1])];
                rgb.push(...c0, ...c0, ...c1, ...c0, ...c1, ...c1);
              }
              const g = new THREE.BufferGeometry();
              g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
              g.setAttribute("color", new THREE.Float32BufferAttribute(rgb, 3));
              scene.add(
                new THREE.Mesh(
                  g,
                  new THREE.MeshBasicMaterial({
                    ...{ vertexColors: true, transparent: true, opacity: 0.6 },
                    ...{ side: THREE.DoubleSide, depthWrite: false },
                  }),
                ),
              );
              scene.add(fatLine(curve, 2, new Array<number>(curve.length).fill(new THREE.Color(DC.pressure).getHex())));
              const i = s.q.reduce((b, q, k) => (q > s.q[b] ? k : b), 0);
              label(
                `${s.mark} q = ${fmt(s.q[i], 0)} psf`,
                curve[i].clone().add(new THREE.Vector3(0, -sym, 0)),
                "",
                true,
              );
            }
          }
          if (result === "react" && frame) {
            const pMax = Math.max(1, ...frame.reactions.map((r) => Math.abs(r.value)));
            const col = new THREE.Color(DC.axial).getHex();
            for (const r of frame.reactions) {
              if (Math.abs(r.value) < Math.max(0.5, 0.005 * pMax)) continue;
              const h = Math.max(sym * 2, (Math.abs(r.value) / pMax) * H);
              const tail = V(r.at).add(new THREE.Vector3(0, -sym - h, 0));
              const up = r.value > 0;
              const start = up ? tail : tail.clone().add(new THREE.Vector3(0, h, 0));
              scene.add(
                new THREE.ArrowHelper(new THREE.Vector3(0, up ? 1 : -1, 0), start, h, col, sym * 1.2, sym * 0.7),
              );
              label(
                `${r.mark} R = ${kips(Math.abs(r.value))} ${up ? "↑" : "↓ uplift"}`,
                tail.clone().add(new THREE.Vector3(0, -sym, 0)),
                "",
                true,
              );
            }
          } else if (result === "react") {
            const all = members.flatMap((m) => m.analytical.reactions);
            const pMax = Math.max(1, ...all.filter((r) => r.unit === "lb").map((r) => Math.abs(r.value)));
            const wMax = Math.max(1, ...all.filter((r) => r.unit === "plf").map((r) => Math.abs(r.value)));
            const col = new THREE.Color(DC.axial).getHex();
            for (const m of members)
              for (const r of m.analytical.reactions) {
                const h = Math.max(sym * 2, (Math.abs(r.value) / (r.unit === "lb" ? pMax : wMax)) * H);
                const base = V(r.at).add(new THREE.Vector3(0, -sym * 2 - h, 0));
                scene.add(new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), base, h, col, sym * 1.2, sym * 0.7));
                label(
                  `${m.label} R = ${r.unit === "lb" ? kips(r.value) : `${fmt(r.value, 0)} plf`}`,
                  base.clone().add(new THREE.Vector3(0, -sym, 0)),
                  "",
                  true,
                );
              }
          }
        }
      }

      // the plan to draw over: seen square from above, it lies below everything and hides nothing
      let sheetTex: T.Texture | undefined;
      if (under && sheet && !elev) {
        sheetTex = new THREE.CanvasTexture(sheet.picture);
        sheetTex.colorSpace = THREE.SRGBColorSpace;
        sheetTex.anisotropy = 8;
        const look = { transparent: true, opacity: under.opacity, depthWrite: false };
        const g = new THREE.PlaneGeometry(sheet.w, sheet.h);
        g.rotateX(-Math.PI / 2);
        const paper = new THREE.Group();
        paper.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ ...look, map: sheetTex, side: THREE.DoubleSide })));
        if (sheet.kind === "dxf") {
          const v = sheet.lines.concat(sheet.curves);
          const xyz = new Float32Array((v.length / 2) * 3);
          for (let i = 0; i < v.length; i += 2) xyz.set([v[i] - sheet.w / 2, 0, sheet.h / 2 - v[i + 1]], (i / 2) * 3);
          const lines = new THREE.BufferGeometry();
          lines.setAttribute("position", new THREE.BufferAttribute(xyz, 3));
          paper.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ ...look, color: "#111" })));
        }
        paper.children.forEach((o, i) => (o.renderOrder = i - 2));
        paper.position.copy(
          v3(...toPlan(under, [sheet.w / 2, sheet.h / 2]), planOnly && !persp ? min[2] - 1 : workZ - 0.05),
        );
        paper.rotation.y = (under.rot * Math.PI) / 180;
        paper.scale.setScalar(under.scale);
        scene.add(paper);
      }

      // ground grid
      const grid = new THREE.GridHelper(
        Math.ceil(R * 3),
        Math.ceil(R * 3),
        ...(solid ? ([0xc2cad3, 0xd9dfe6] as const) : ([0xe5e5e5, 0xf0f0f0] as const)),
      );
      grid.position.copy(v3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, -0.02));
      if (!sheetTex) scene.add(grid);

      if (shaded) {
        const g = new THREE.PlaneGeometry(R * 6, R * 6);
        g.rotateX(-Math.PI / 2);
        const ground = new THREE.Mesh(g, new THREE.ShadowMaterial({ opacity: 0.2, depthWrite: false }));
        ground.position.copy(grid.position);
        ground.receiveShadow = true;
        scene.add(ground);
      }

      // renderer, camera, controls
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(window.devicePixelRatio);
      renderer.shadowMap.enabled = shaded;
      el.appendChild(renderer.domElement);
      const css = new CSS2DRenderer();
      css.domElement.style.position = "absolute";
      css.domElement.style.inset = "0";
      css.domElement.style.pointerEvents = "none";
      el.appendChild(css.domElement);

      const ortho = persp ? undefined : new THREE.OrthographicCamera(-1, 1, 1, -1, -R * 20, R * 20);
      const lens = persp ? new THREE.PerspectiveCamera(FOV, 1, R * 0.01, R * 60) : undefined;
      const camera = (ortho ?? lens)!;
      const controls = new OrbitControls(camera, renderer.domElement);
      labelObjs.sort((a, b) => a.pri - b.pri);
      const declutter = () => {
        const kept: DOMRect[] = [];
        for (const { o, el, pri } of labelObjs) {
          if (!o.visible) continue;
          el.style.visibility = "";
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          // grid bubbles, level datums and the selected member always show; other labels give way
          if (pri <= 0) {
            kept.push(r);
            continue;
          }
          if (kept.some((k) => r.left < k.right && r.right > k.left && r.top < k.bottom && r.bottom > k.top))
            el.style.visibility = "hidden";
          else kept.push(r);
        }
      };
      const render = () => {
        renderer.render(scene, camera);
        css.render(scene, camera);
        declutter();
        const q = camera.matrixWorldInverse.elements;
        // CSS has y down: rows and columns of y change sign
        if (cube.current)
          cube.current.style.transform = `matrix3d(${q[0]},${-q[1]},${q[2]},0,${-q[4]},${q[5]},${-q[6]},0,${q[8]},${-q[9]},${q[10]},0,0,0,0,1)`;
        // plan X, plan Y (three −z), Z up
        [
          [q[0], q[1]],
          [-q[8], -q[9]],
          [q[4], q[5]],
        ].forEach(([x, y], i) => {
          const g = triad.current?.children[i];
          g?.children[0].setAttribute("x2", String(x * 22));
          g?.children[0].setAttribute("y2", String(-y * 22));
          g?.children[1].setAttribute("x", String(x * 29));
          g?.children[1].setAttribute("y", String(-y * 29));
        });
      };
      // section cuts (renderer clipping planes), changed without rebuilding the scene
      const planeZ = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
      const planeY = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
      const applyCut = () => {
        const { z, y } = cutRef.current;
        if (z !== undefined) planeZ.constant = z;
        if (y !== undefined) planeY.constant = -y;
        renderer.clippingPlanes = [...(z !== undefined ? [planeZ] : []), ...(y !== undefined ? [planeY] : [])];
        for (const { o } of labelObjs)
          o.visible = (z === undefined || o.position.y <= z + 0.01) && (y === undefined || -o.position.z >= y - 0.01);
        render();
      };
      applyCutRef.current = applyCut;
      /** height of the view at the target, ft */
      const viewHeight = () =>
        ortho
          ? (ortho.top - ortho.bottom) / ortho.zoom
          : 2 * camera.position.distanceTo(controls.target) * Math.tan((FOV * Math.PI) / 360);
      const resize = () => {
        const w = Math.max(el.clientWidth, 1);
        const h = Math.max(el.clientHeight, 1);
        const a = w / h;
        if (ortho) Object.assign(ortho, { left: -R * a, right: R * a, top: R, bottom: -R });
        else lens!.aspect = a;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        css.setSize(w, h);
        render();
      };
      const look = (dir: T.Vector3, target: T.Vector3, vh: number) => {
        controls.target.copy(target);
        const d = ortho ? R * 4 : vh / 2 / Math.tan((FOV * Math.PI) / 360);
        camera.position.copy(target).addScaledVector(dir, d);
        if (ortho) ortho.zoom = (2 * R) / vh;
        camera.updateProjectionMatrix();
        controls.update();
      };
      /** the box of the model, or of the selected member, fitted to the window in the given direction */
      const fit = (dir: T.Vector3, selection = false, on?: Model3D["grids"][number]) => {
        const box = new THREE.Box3();
        if (selection)
          for (const m of [...model.members, ...model.framing].filter((x) => x.id === activeId))
            for (const p of [...m.physical.flatMap((q) => [q.a, q.b]), ...m.analytical.lines.flat()])
              box.expandByPoint(V(p));
        if (box.isEmpty() && on) box.setFromPoints([v3(...on.a, min[2]), v3(...on.b, top + 3)]);
        else if (box.isEmpty()) {
          box.setFromPoints([V(min), V(max)]);
          if (editing) for (const g of model.grids) for (const q of [g.a, g.b]) box.expandByPoint(v3(...q, min[2]));
          if (under && sheet && !model.members.length)
            for (const q of [0, sheet.w].flatMap((u): P2[] => [0, sheet.h].map((v) => [u, v])))
              box.expandByPoint(v3(...toPlan(under, q), workZ));
        } else box.expandByScalar(1.5);
        const right = new THREE.Vector3().crossVectors(UP, dir).normalize();
        const up = new THREE.Vector3().crossVectors(dir, right);
        const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
        const reach = (u: T.Vector3) => Math.abs(u.x) * half.x + Math.abs(u.y) * half.y + Math.abs(u.z) * half.z;
        const a = el.clientWidth / Math.max(el.clientHeight, 1);
        const vh =
          2.3 * Math.max(reach(up), reach(right) / a) + (lens ? 2 * reach(dir) * Math.tan((FOV * Math.PI) / 360) : 0);
        look(dir, box.getCenter(new THREE.Vector3()), Math.max(vh, 2));
      };
      const boxKey = [...min, ...max].map((v) => v.toFixed(2)).join();
      const direction = () => camera.position.clone().sub(controls.target).normalize();
      const store = () => {
        camState.current = { dir: direction(), target: controls.target.clone(), vh: viewHeight(), box: boxKey };
      };
      setViewRef.current = (v, selection, on) =>
        fit(v ? new THREE.Vector3(...DIRS[v]).normalize() : direction(), selection, v ? on : elev);
      resize();
      const saved = camState.current;
      // while editing the view keeps its scale as members are added (no jump on every click)
      if (saved && (editing || saved.box === boxKey)) look(saved.dir, saved.target, saved.vh);
      else fit(saved?.dir ?? new THREE.Vector3(...DIRS.iso).normalize());
      if (showSheet.current && under && sheet) {
        showSheet.current = false;
        const c = toPlan(under, [sheet.w / 2, sheet.h / 2]);
        const a = el.clientWidth / Math.max(el.clientHeight, 1);
        const size = Math.max(sheet.h, sheet.w / a) * under.scale;
        look(new THREE.Vector3(...DIRS.plan).normalize(), v3(...c, workZ), size * 1.05);
      }
      store();
      controls.addEventListener("change", () => {
        store();
        render();
      });
      snapRef.current = () => {
        render();
        const src = renderer.domElement;
        const c = document.createElement("canvas");
        c.width = src.width;
        c.height = src.height;
        const g = c.getContext("2d")!;
        g.drawImage(src, 0, 0);
        // the labels are HTML over the canvas: drawn again as text boxes
        const k = src.width / Math.max(src.clientWidth, 1);
        const o = src.getBoundingClientRect();
        g.scale(k, k);
        g.font = "10px Inter, Arial, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        for (const { el: d } of labelObjs) {
          const b = d.getBoundingClientRect();
          if (!b.width || !d.textContent || d.style.visibility === "hidden") continue;
          g.fillStyle = "rgba(255,255,255,0.9)";
          g.strokeStyle = "#9ca3af";
          g.beginPath();
          // grid bubbles are square boxes: drawn round
          g.roundRect(b.left - o.left, b.top - o.top, b.width, b.height, b.width === b.height ? b.width / 2 : 2);
          g.fill();
          g.stroke();
          g.fillStyle = "#000";
          g.fillText(d.textContent, b.left - o.left + b.width / 2, b.top - o.top + b.height / 2);
        }
        return c;
      };
      const ro = new ResizeObserver(resize);
      ro.observe(el);
      applyCut();

      // click (not drag) on a member → edit it; while editing: the tools
      const ray = new THREE.Raycaster();
      ray.params.Line = { threshold: sym * 0.8 };
      const ndc = (e: PointerEvent) => {
        const r = renderer.domElement.getBoundingClientRect();
        return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      };
      /** member and location under the pointer ("id#k" on batched pieces), and where on plan */
      const rayHit = (e: PointerEvent, takes?: (id: string) => boolean): { key: string; at: P2 } | undefined => {
        ray.setFromCamera(ndc(e), camera);
        const raw = (h: T.Intersection) =>
          (h.object.userData.memberId as string | undefined)
            ? `${h.object.userData.memberId}#${h.object.userData.k ?? 0}`
            : (h.object.userData.ids as string[] | undefined)?.[Math.floor((h.faceIndex ?? 0) / 12)];
        return ray
          .intersectObjects(pickable, false)
          .map((h) => ({ key: raw(h) ?? "", at: [h.point.x, -h.point.z] as P2 }))
          .find((x) => x.key && (!takes || takes(x.key.split("#")[0])));
      };
      /** the member under the pointer; at a connection, the member it supports and the joint */
      const hitOf = (e: PointerEvent, takes?: (id: string) => boolean): (LocRef & { joint?: Joint }) | undefined => {
        const hit = rayHit(e, takes)?.key;
        if (!hit) return undefined;
        const [id, k] = hit.split("#");
        const joint = id.startsWith("joint:") ? joints[Number(id.slice(6))] : undefined;
        return joint ? { id: joint.sourceId, k: Number(k) || 0, joint } : { id, k: Number(k) || 0 };
      };
      // work plane at the level datum, snap marker and rubber band (editing only)
      const planAt = (e: PointerEvent, z = workZ): P2 | undefined => {
        const { elev: g } = editRef.current;
        if (g) return onLine(e, g.a, g.b)?.at;
        ray.setFromCamera(ndc(e), camera);
        const v = new THREE.Vector3();
        return ray.ray.intersectPlane(new THREE.Plane(UP, -z), v) ? [v.x, -v.z] : undefined;
      };
      /** where the pointer meets the upright plane through a line on plan; undefined when seen on edge */
      const onLine = (e: PointerEvent, a: P2, b: P2): { at: P2; z: number } | undefined => {
        ray.setFromCamera(ndc(e), camera);
        const n = v3(-(b[1] - a[1]), b[0] - a[0], 0).normalize();
        if (Math.abs(ray.ray.direction.dot(n)) < 0.05) return undefined;
        const v = new THREE.Vector3();
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, v3(a[0], a[1], 0));
        return ray.ray.intersectPlane(plane, v) ? { at: [v.x, -v.z], z: v.y } : undefined;
      };
      /** the elevation under the pointer, in an elevation view */
      const zAt = (e: PointerEvent) => {
        const { elev: g } = editRef.current;
        return g && onLine(e, g.a, g.b)?.z;
      };
      const markEl = document.createElement("div");
      markEl.className =
        "pointer-events-none whitespace-nowrap rounded-sm border border-amber-600 bg-white/90 px-1 text-[10px] leading-tight text-black";
      const markObj = new CSS2DObject(markEl);
      markObj.visible = false;
      markObj.center.set(-0.05, 1.2);
      scene.add(markObj);
      const dot = new THREE.Mesh(
        new THREE.BoxGeometry(sym * 0.9, sym * 0.9, sym * 0.9),
        // transparent pass (drawn after the see-through shell and sheathing), always on top
        new THREE.MeshBasicMaterial({ color: 0xd97706, depthTest: false, transparent: true }),
      );
      dot.visible = false;
      dot.renderOrder = 10;
      scene.add(dot);
      // rubber band: thin bars (a 1 px line is lost against the model)
      const band = new THREE.Group();
      const bandMat = new THREE.MeshBasicMaterial({ color: 0xd97706, depthTest: false, transparent: true });
      band.visible = false;
      band.renderOrder = 10;
      scene.add(band);
      /** free: a place on a member, not in line with the point before */
      const snapAt = (e: PointerEvent, z = workZ, q = planAt(e, z), free = false) => {
        if (!q) return undefined;
        // 12 px in plan feet at the current zoom
        const tol = (viewHeight() / Math.max(renderer.domElement.clientHeight, 1)) * 12;
        const pend = pending.current;
        const s = editRef.current;
        const lines = under && sheet && !elev ? sheet.lines : [];
        const placing = s.ed.tool === "sheetMove" || s.ed.tool === "sheetScale";
        // a point of the plan itself: its line ends and crossings, or where the pointer is
        // walls are modeled on their centers, so that is what goes on a grid; a distance is between lines
        if (placing && !(s.ed.tool === "sheetMove" && pend.length))
          return (
            (under && sheetSnap(under, lines, q, tol, s.ed.tool === "sheetScale")) ?? { at: q, kind: "plan point" }
          );
        return snapPoint(s.project, q, tol, {
          from: free ? undefined : pend[pend.length - 1],
          // ortho keeps lines and moves square to the grid; an area's second corner is diagonal by nature
          ortho: s.ed.ortho && s.ed.tool !== "measure" && !placing && !areaTool(s),
          plan: under?.snap && !placing ? (at) => sheetSnap(under, lines, at, tol) : undefined,
        });
      };
      const GLYPH: Record<string, string> = {
        grid: "⊕ grid",
        end: "□ end",
        mid: "△ mid",
        "on grid": "× on grid",
        increment: "+",
        "wall corner": "▣ wall corner",
        "wall end": "▣ wall end",
        "wall center": "▤ wall center",
        "plan point": "◇ plan",
      };
      // member under the pointer: outlined, with its size and result
      const byKey = new Map([...members].map((m) => [`${m.id}#${m.k}`, m]));
      const glow = new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color: ACTIVE, depthTest: false, transparent: true }),
      );
      glow.renderOrder = 9;
      glow.frustumCulled = false;
      scene.add(glow);
      let over = "";
      let hoverFrame = 0;
      const hover = (e: PointerEvent | undefined, h: (LocRef & { joint?: Joint }) | undefined = e && hitOf(e)) => {
        const m = h && (byKey.get(`${h.id}#${h.k}`) ?? members.find((x) => x.id === h.id));
        const key = m ? `${m.id}#${m.k}` : "";
        const box = tip.current;
        if (box) {
          box.style.display = m ? "" : "none";
          if (m && e) {
            const o = el.getBoundingClientRect();
            box.style.left = `${Math.min(e.clientX - o.left + 14, o.width - 240)}px`;
            box.style.top = `${e.clientY - o.top + 14}px`;
            box.textContent = h?.joint
              ? `${jointText(h.joint)}${h.joint.dc !== undefined ? `  D/C ${fmt(h.joint.dc, 2)}` : ""}`
              : `${m.label} — ${m.callout ?? m.tag}${m.ratio !== undefined ? `  D/C ${fmt(m.ratio, 2)}` : ""}${m.state ? `  ${m.state}` : ""}`;
          }
        }
        renderer.domElement.style.cursor = m ? "pointer" : "";
        if (key === over) return;
        over = key;
        const pts: number[] = [];
        if (m && mode === "physical") {
          const v = new THREE.Vector3();
          for (const st of m.physical) {
            if (st.mat === "sheathing" || st.mat === "gypsum" || st.mat === "rebar") continue;
            const mx = matrixOf(st);
            for (let i = 0; i < unitEdges.length; i += 3)
              pts.push(...v.fromArray(unitEdges, i).applyMatrix4(mx).toArray());
          }
        } else if (m) for (const p of m.analytical.lines.flat()) pts.push(...V(p).toArray());
        glow.geometry.dispose();
        glow.geometry = new THREE.BufferGeometry();
        glow.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        glow.visible = pts.length > 0;
        render();
      };
      const onLeave = () => {
        cancelAnimationFrame(hoverFrame);
        hover(undefined);
      };
      /** the rubber band along lines of points; points without an elevation are at z */
      const setBands = (lines: (P2 | Vec)[][], z = 0) => {
        for (const c of band.children) (c as T.Mesh).geometry.dispose();
        band.clear();
        const t = sym * 0.3;
        const at3 = (q: P2 | Vec): Vec => [q[0], q[1], q[2] ?? z];
        for (const pts of lines)
          for (let i = 1; i < pts.length; i++) {
            const bar = stick({ a: at3(pts[i - 1]), b: at3(pts[i]), w: t, d: t }, bandMat);
            bar.renderOrder = 10;
            band.add(bar);
          }
        band.visible = band.children.length > 0;
      };
      const setBand = (pts: (P2 | Vec)[], z = 0) => setBands([pts], z);
      const mark = (q: P2, z: number, text: string) => {
        const at = v3(q[0], q[1], z);
        markObj.position.copy(at);
        dot.position.copy(at);
        markEl.textContent = text;
        markObj.visible = dot.visible = true;
      };
      const rect = (a: P2, b: P2, angle = 0): P2[] => {
        const q = areaCorners(areaBox({ dir: "X", angle }, a, b));
        return [...q, q[0]];
      };
      const size = (a: P2, b: P2, angle = 0) => {
        const { s, c } = areaBox({ dir: "X", angle }, a, b);
        return `${fmtFtIn(s[1] - s[0])} × ${fmtFtIn(c[1] - c[0])}`;
      };
      const unmark = () => {
        if (!markObj.visible && !band.visible) return;
        markObj.visible = dot.visible = band.visible = false;
        render();
      };
      /** divide: the member under the pointer and the cut on it, snapped at its own elevation */
      const cutUnder = (e: PointerEvent) => {
        const { project: p } = editRef.current;
        // a beam under the joists it carries is still the one to cut
        const hit = hitOf(e, (id) => canDivide(p.members.find((m) => m.id === id)));
        const l = hit && locations(p).find((x) => sameLoc(x, hit));
        const at = l && snapAt(e, l.z)?.at;
        return l && at ? { hit, l, at } : undefined;
      };
      /** opening: the bearing wall under the pointer and the place along it */
      const wallUnder = (e: PointerEvent) => {
        const { project: p } = editRef.current;
        const hit = hitOf(e, (id) => p.members.some((m) => m.id === id && m.kind === "wall"));
        const l = hit && locations(p).find((x) => sameLoc(x, hit));
        const at = l && (onLine(e, l.a, l.b)?.at ?? planAt(e, l.z));
        return l && at ? { hit, l, at } : undefined;
      };
      /** load: the member it goes on and the place on it; the second point is on the member of the first */
      const loadUnder = (e: PointerEvent) => {
        const { project: p, ed: d } = editRef.current;
        const takes = (id: string) => p.members.some((m) => m.id === id && takesLoad(m, d.load.kind));
        const hit = pending.current.length
          ? d.sel
          : // the selected member first, then a beam under the joists it carries
            (hitOf(e, (id) => id === d.sel?.id && takes(id)) ??
            hitOf(e, (id) => takes(id) && shapeOfMember(p, id) !== "area") ??
            hitOf(e, takes));
        const l = hit && locations(p).find((x) => sameLoc(x, hit));
        if (!l) return undefined;
        const area = shapeOfMember(p, l.id) === "area";
        const q = STANDING.has(l.m.kind) ? (onLine(e, l.a, l.b)?.at ?? planAt(e, l.z)) : planAt(e, l.z);
        const at = snapAt(e, l.z, q, !area || !!l.m.plan?.angle)?.at;
        return at ? { hit: { id: l.id, k: l.k }, l, at } : undefined;
      };
      /** purlin, knee wall: the roof under the pointer and the place on its slope */
      const roofUnder = (e: PointerEvent) => {
        const { project: p } = editRef.current;
        const on = rayHit(e, (id) => p.members.some((m) => m.id === id && m.kind === "rafter"));
        const [id, k] = on?.key.split("#") ?? [];
        const l = locations(p).find((x) => x.id === id && x.k === Number(k));
        const at = on && l && snapAt(e, l.z, on.at, true)?.at;
        return at ? { hit: { id: l.id, k: l.k }, l, at } : undefined;
      };
      /** extend / trim: the grid line, member or side of a framing area under the pointer */
      const lineUnder = (e: PointerEvent): { a: P2; b: P2; z: number; name: string } | undefined => {
        const { project: p } = editRef.current;
        const q = planAt(e);
        const tol = (viewHeight() / Math.max(renderer.domElement.clientHeight, 1)) * 10;
        const g = q && model.grids.filter((x) => toSeg(q, x.a, x.b) <= tol)[0];
        if (g) return { a: g.a, b: g.b, z: workZ, name: `grid ${g.name}` };
        const of = (shape: "line" | "area") => hitOf(e, (id) => shapeOfMember(p, id) === shape);
        // a beam under the joists it carries is still the one to go to
        const hit = of("line") ?? of("area");
        const l = hit && locations(p).find((x) => sameLoc(x, hit));
        if (!l) return undefined;
        if (shapeOfMember(p, l.id) === "line") return { a: l.a, b: l.b, z: l.z, name: l.m.mark };
        const at = planAt(e, l.z);
        if (!at) return undefined;
        const c = rect(...([l.a, l.b] as const), l.m.plan?.angle);
        const side = [0, 1, 2, 3].sort((i, j) => toSeg(at, c[i], c[i + 1]) - toSeg(at, c[j], c[j + 1]))[0];
        return { a: c[side], b: c[side + 1], z: l.z, name: `a side of ${l.m.mark}` };
      };
      /** extend / trim: the member under the pointer, and the place on it */
      const memberUnder = (e: PointerEvent) => {
        const { project: p } = editRef.current;
        const hit = hitOf(e, (id) => shapeOfMember(p, id) !== "point");
        const l = hit && locations(p).find((x) => sameLoc(x, hit));
        const at = l && planAt(e, l.z);
        return l && at ? { hit, l, at } : undefined;
      };
      /** outline of a location on plan, at its elevation */
      const outline = (p: Project, l: ReturnType<typeof locations>[number]): Vec[] =>
        (shapeOfMember(p, l.id) === "area" ? rect(l.a, l.b, l.m.plan?.angle) : [l.a, l.b]).map((q) => [...q, l.z]);
      /** what a tool would make, before the click; the reason when it cannot */
      const preview = (q: P2, z: number, more: Vec[][], fn: () => { project: Project; refs: LocRef[] }) => {
        try {
          const r = fn();
          const at = locations(r.project).filter((l) => r.refs.some((x) => sameLoc(x, l)));
          setBands([...more, ...at.map((l) => outline(r.project, l))]);
          const one = at.length === 1 && shapeOfMember(r.project, at[0].id);
          const [a, b] = at[0] ? [at[0].a, at[0].b] : [q, q];
          mark(
            q,
            z,
            one === "area"
              ? size(a, b, at[0].m.plan?.angle)
              : `${at.length > 1 ? `${at.length} × ` : ""}L ${fmtFtIn(Math.hypot(b[0] - a[0], b[1] - a[1]))}`,
          );
        } catch (err) {
          setBands(more);
          mark(q, z, err instanceof Error ? err.message : String(err));
        }
        render();
      };
      const onMove = (e: PointerEvent) => {
        const s = editRef.current;
        if (!s.editing || s.ed.tool === "select") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => hover(e.buttons ? undefined : e));
          unmark();
          return;
        }
        if (s.ed.tool === "quick") {
          const q = planAt(e);
          const t = q && targetAt(s.targets, q, s.shape, R * 0.1);
          if (!t) return unmark();
          const z = s.rowAt(zAt(e))?.z ?? workZ;
          setBand(!t.b ? [] : s.shape === "area" ? rect(t.a, t.b) : [t.a, t.b], z);
          const L = t.b && [Math.abs(t.b[0] - t.a[0]), Math.abs(t.b[1] - t.a[1])];
          mark(
            t.a,
            z,
            L
              ? s.shape === "area"
                ? `${fmtFtIn(L[0])} × ${fmtFtIn(L[1])}`
                : fmtFtIn(Math.hypot(L[0], L[1]))
              : `X ${fmt(t.a[0], 2)}  Y ${fmt(t.a[1], 2)}`,
          );
          render();
          return;
        }
        if (s.ed.tool === "divide") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => {
            const c = e.buttons ? undefined : cutUnder(e);
            hover(c && e, c?.hit);
            if (!c || s.ed.parts) return unmark();
            const L = Math.hypot(c.l.b[0] - c.l.a[0], c.l.b[1] - c.l.a[1]);
            const x = cutAt(c.l, c.at);
            const on = (i: 0 | 1) => c.l.a[i] + ((c.l.b[i] - c.l.a[i]) * x) / (L || 1);
            mark([on(0), on(1)], c.l.z, `${fmtFtIn(x)} + ${fmtFtIn(L - x)}`);
            band.visible = false;
            render();
          });
          return;
        }
        if (s.ed.tool === "opening") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => {
            const c = e.buttons ? undefined : wallUnder(e);
            hover(c && e, c?.hit);
            if (!c) return unmark();
            const { width, head, sill: s0, type } = s.ed.opening;
            const L = Math.hypot(c.l.b[0] - c.l.a[0], c.l.b[1] - c.l.a[1]) || 1;
            const x1 = Math.max(0, Math.min(L - width, cutAt(c.l, c.at) - width / 2));
            const z = c.l.z;
            const sill = type === "door" ? 0 : s0;
            const at = (x: number, h: number): Vec => [
              c.l.a[0] + ((c.l.b[0] - c.l.a[0]) * x) / L,
              c.l.a[1] + ((c.l.b[1] - c.l.a[1]) * x) / L,
              z + h,
            ];
            setBand([at(x1, sill), at(x1 + width, sill), at(x1 + width, head), at(x1, head), at(x1, sill)]);
            const [x, y] = at(x1, head);
            mark([x, y], z + head, `${fmtFtIn(width)} wide, ${fmtFtIn(x1)} from the start`);
            render();
          });
          return;
        }
        if (s.ed.tool === "load") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => {
            const c = e.buttons ? undefined : loadUnder(e);
            hover(c && e, c?.hit);
            if (!c) return unmark();
            const [from] = pending.current;
            const axis = loadAxis(c.l);
            const { kind, part } = s.ed.load;
            const on = (q: P2): P2 => {
              const x = axis ? xOn(axis, q) : 0;
              return axis ? [axis.a[0] + axis.u[0] * x, axis.a[1] + axis.u[1] * x] : c.l.a;
            };
            const area = shapeOfMember(s.project, c.l.id) === "area";
            setBand(from ? (area ? [from, c.at] : [on(from), on(c.at)]) : [], c.l.z);
            let text = `Start at ${fmtFtIn(axis ? xOn(axis, c.at) : 0)}`;
            if (kind === "point" || !part || from)
              try {
                text = placeLoad(s.project, c.hit, s.ed.load, from ?? c.at, from && c.at).said;
              } catch (err) {
                text = err instanceof Error ? err.message : String(err);
              }
            if (tip.current) tip.current.style.display = "none";
            mark(area ? c.at : on(c.at), c.l.z, text);
            render();
          });
          return;
        }
        if (s.ed.tool === "under") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => {
            const c = e.buttons ? undefined : roofUnder(e);
            hover(c && e, c?.hit);
            if (!c) return unmark();
            if (tip.current) tip.current.style.display = "none";
            try {
              const u = underRafters(s.project, c.hit, c.at, s.ed.under);
              const up = (q: P2): Vec[] => [
                [...q, u.base.z],
                [...q, u.top],
              ];
              const posts = Array.from({ length: s.ed.under.kind === "wall" ? 2 : u.n + 1 }, (_, i) => i).filter(
                (i) => s.ed.under.kind === "wall" || (i > 0 && i < u.n),
              );
              const d = u.W / (s.ed.under.kind === "wall" ? 1 : u.n);
              setBands([
                ...u.lines.map((on): Vec[] => [0, u.W].map((x) => [...on(x), u.top])),
                ...u.lines.flatMap((on) => posts.map((i) => up(on(i * d)))),
              ]);
              const what =
                s.ed.under.kind === "wall" ? `${fmtFtIn(u.h)} high` : `${u.n > 1 ? `${u.n} × ` : "span "}${fmtFtIn(d)}`;
              mark(c.at, u.top, `${u.name}, ${what}`);
            } catch (err) {
              setBand([]);
              mark(c.at, c.l.z, err instanceof Error ? err.message : String(err));
            }
            render();
          });
          return;
        }
        if (s.ed.tool === "trim") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => {
            const [a, b] = pending.current;
            if (e.buttons || s.elev) return unmark();
            if (!b) {
              const g = lineUnder(e);
              hover(undefined);
              if (!g) return unmark();
              setBand([g.a, g.b], g.z);
              mark(planAt(e, g.z) ?? g.a, g.z, `To ${g.name}`);
              render();
              return;
            }
            const c = memberUnder(e);
            hover(c && e, c?.hit);
            if (tip.current) tip.current.style.display = "none";
            const line: Vec[] = [a, b].map((q) => [...q, c?.l.z ?? workZ]);
            if (c)
              return preview(c.at, c.l.z, [line], () => ({
                project: extendTo(s.project, c.hit, a, b, c.at),
                refs: [c.hit],
              }));
            unmark();
            setBand(line);
            render();
          });
          return;
        }
        if (s.ed.tool === "offset") {
          const q = planAt(e);
          const refs = selection(s.ed);
          if (!q || !refs.length) return unmark();
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() =>
            preview(q, workZ, [], () => offsetGroup(s.project, refs, q, s.ed.gap, s.ed.count, "typical")),
          );
          return;
        }
        const sn = snapAt(e);
        if (!sn) return;
        if (s.ed.tool === "paste") {
          const { min: a, max: b } = s.clip ?? { min: sn.at, max: sn.at };
          setBand(rect(sn.at, [sn.at[0] + b[0] - a[0], sn.at[1] + b[1] - a[1]]), workZ);
          mark(sn.at, workZ, `X ${fmt(sn.at[0], 2)}  Y ${fmt(sn.at[1], 2)}  EL ${fmtFtIn(workZ)}`);
          render();
          return;
        }
        const row = s.rowAt(zAt(e))?.z ?? workZ;
        const p0 = pending.current[pending.current.length - 1];
        const next = s.ed.tool === "stair" && s.nextStair();
        if (next) {
          const stair = newStair(s.project, next.row, p0 ?? sn.at, sn.at, next.o, p0 && s.angleAt(p0));
          mark(sn.at, workZ, `${GLYPH[sn.kind]}${sn.name ? ` ${sn.name}` : ""}  ${stairText(stair)}`);
          setBands(p0 ? stairLines(stair) : []);
          render();
          return;
        }
        const area = areaTool(s);
        const turn = !area || !p0 ? 0 : s.ed.tool === "cut" ? s.angleAt(p0) : s.ed.areaAngle;
        const len = !p0
          ? ""
          : area
            ? `  ${size(p0, sn.at, turn)}`
            : `  L ${fmtFtIn(Math.hypot(sn.at[0] - p0[0], sn.at[1] - p0[1]))}`;
        mark(
          sn.at,
          row,
          `${GLYPH[sn.kind]}${sn.name ? ` ${sn.name}` : ""}  X ${fmt(sn.at[0], 2)}  Y ${fmt(sn.at[1], 2)}  EL ${fmtFtIn(row)}${len}`,
        );
        setBand(!p0 ? [] : area ? rect(p0, sn.at, turn) : [p0, sn.at], row);
        render();
      };
      // Shift-drag, select and quick draw: a window (left to right: members wholly inside; right to left: any touched)
      let box: { x: number; y: number; el: HTMLDivElement } | undefined;
      const boxEnd = (e: PointerEvent, take: boolean) => {
        if (!box) return;
        const { x, y, el: div } = box;
        box = undefined;
        div.remove();
        controls.enabled = true;
        if (!take || Math.hypot(e.clientX - x, e.clientY - y) <= 4) return;
        const r = renderer.domElement.getBoundingClientRect();
        const [x0, x1] = [Math.min(x, e.clientX) - r.left, Math.max(x, e.clientX) - r.left];
        const [y0, y1] = [Math.min(y, e.clientY) - r.top, Math.max(y, e.clientY) - r.top];
        const crossing = e.clientX < x;
        const inside = (p: T.Vector3) => {
          p.project(camera);
          const [px, py] = [((p.x + 1) / 2) * r.width, ((1 - p.y) / 2) * r.height];
          return px >= x0 && px <= x1 && py >= y0 && py <= y1;
        };
        const s = editRef.current;
        if (s.ed.tool === "quick") {
          // an elevation shows every level: those in the window are drawn on
          const work = s.rowAt();
          const rows = s.elev ? s.lvRows.filter((l) => l.structureId === work?.structureId) : work ? [work] : [];
          s.drawAt(
            rows.map((row) => ({
              row,
              at: targetsIn(s.targets, (q) => inside(v3(q[0], q[1], row.z)), s.shape === "area"),
            })),
          );
          return;
        }
        const found = members
          .filter((m) => {
            const pts = m.physical.flatMap((st) =>
              [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map((t) => V(st.a).lerp(V(st.b), t)),
            );
            return pts.length > 0 && (crossing ? pts.some(inside) : pts.every(inside));
          })
          .map((m) => ({ id: m.id, k: m.k }));
        editRef.current.pickBox(found, e.ctrlKey || e.metaKey);
      };
      const boxStart = (e: PointerEvent) => {
        const s = editRef.current;
        if (e.button !== 0 || !e.shiftKey || !s.editing || (s.ed.tool !== "select" && s.ed.tool !== "quick")) return;
        // before the orbit control sees the press (capture on the host)
        controls.enabled = false;
        const div = document.createElement("div");
        div.className = "pointer-events-none absolute border border-primary bg-primary/10";
        el.appendChild(div);
        box = { x: e.clientX, y: e.clientY, el: div };
      };
      const boxMove = (e: PointerEvent) => {
        if (!box) return;
        const o = el.getBoundingClientRect();
        Object.assign(box.el.style, {
          left: `${Math.min(box.x, e.clientX) - o.left}px`,
          top: `${Math.min(box.y, e.clientY) - o.top}px`,
          width: `${Math.abs(e.clientX - box.x)}px`,
          height: `${Math.abs(e.clientY - box.y)}px`,
          borderStyle: e.clientX < box.x ? "dashed" : "solid",
        });
      };
      const boxUp = (e: PointerEvent) => boxEnd(e, true);
      const boxCancel = (e: PointerEvent) => boxEnd(e, false);
      el.addEventListener("pointerdown", boxStart, true);
      window.addEventListener("pointermove", boxMove);
      window.addEventListener("pointerup", boxUp);
      window.addEventListener("pointercancel", boxCancel);
      let down: { x: number; y: number } | undefined;
      const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
      const onUp = (e: PointerEvent) => {
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
        const s = editRef.current;
        if (e.button === 2) {
          const o = el.getBoundingClientRect();
          s.openMenu(e.clientX - o.left, e.clientY - o.top, hitOf(e));
          return;
        }
        if (e.button !== 0) return;
        if (s.editing) {
          const add = e.ctrlKey || e.metaKey || e.shiftKey;
          const at = s.ed.tool === "select" ? hitOf(e) : undefined;
          if (s.ed.tool === "select") s.pick(undefined, at && { id: at.id, k: at.k }, add);
          else if (s.ed.tool === "quick") s.pick(planAt(e), undefined, false, zAt(e));
          else if (s.ed.tool === "trim" && !pending.current.length) {
            const g = s.elev ? undefined : lineUnder(e);
            if (!g) return;
            pending.current = [g.a, g.b];
            setNPend(1);
            onMove(e);
          } else if (["divide", "opening", "trim", "load", "under"].includes(s.ed.tool)) {
            const under = {
              divide: cutUnder,
              opening: wallUnder,
              trim: memberUnder,
              load: loadUnder,
              under: roofUnder,
            };
            const c = under[s.ed.tool as keyof typeof under](e);
            s.pick(c?.at ?? [0, 0], c?.hit);
          } else if (s.ed.tool === "offset") s.pick(planAt(e), undefined);
          else s.pick(snapAt(e)?.at, undefined, false, zAt(e));
          return;
        }
        const hit = hitOf(e);
        if (hit) selectRef.current(hit.joint?.designId ?? hit.id);
      };
      renderer.domElement.addEventListener("pointerdown", onDown);
      renderer.domElement.addEventListener("pointerup", onUp);
      renderer.domElement.addEventListener("pointermove", onMove);
      renderer.domElement.addEventListener("pointerleave", onLeave);

      cleanup = () => {
        ro.disconnect();
        el.removeEventListener("pointerdown", boxStart, true);
        window.removeEventListener("pointermove", boxMove);
        window.removeEventListener("pointerup", boxUp);
        window.removeEventListener("pointercancel", boxCancel);
        controls.dispose();
        renderer.domElement.removeEventListener("pointerdown", onDown);
        renderer.domElement.removeEventListener("pointerup", onUp);
        renderer.domElement.removeEventListener("pointermove", onMove);
        renderer.domElement.removeEventListener("pointerleave", onLeave);
        cancelAnimationFrame(hoverFrame);
        if (tip.current) tip.current.style.display = "none";
        deflRef.current = undefined;
        snapRef.current = undefined;
        if (scene.background instanceof THREE.Texture) scene.background.dispose();
        sheetTex?.dispose();
        sun.shadow.dispose();
        scene.traverse((o) => {
          const m = o as T.Mesh;
          m.geometry?.dispose();
          const mat = m.material as T.Material | T.Material[] | undefined;
          (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
        });
        renderer.dispose();
        el.replaceChildren();
        setViewRef.current = undefined;
        applyCutRef.current = undefined;
      };
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, [
    model,
    activeId,
    roof,
    labels,
    floors,
    layers,
    joints,
    mode,
    result,
    loadCase,
    nodeNos,
    colorBy,
    sizes,
    bw,
    sheathing,
    grids,
    tags,
    presentTypes,
    shownLevel,
    elev,
    project,
    belowId,
    editing,
    persp,
    shadows,
    hidden,
    amp,
    workZ,
    planOnly,
    under,
    sheet,
    ed.sel,
    ed.more,
    loading,
    frame,
  ]);

  const editor = (part: "tools" | "settings") =>
    onProject ? (
      <ModelEditor
        part={part}
        project={project}
        design={design}
        datums={model?.datums ?? []}
        ed={ed}
        setEd={setEd}
        onProject={onProject}
        onEdit={edit}
        onDraw={tools.draw}
        onSelect={onSelect}
        onPoint={typePoint}
        onDelete={() => removeRef.current?.()}
        clip={clip}
        onPaste={() => paste()}
      />
    ) : null;
  const underlayPanel = onProject ? (
    <UnderlayPanel
      project={project}
      rows={lvRows}
      ed={ed}
      setEd={(patch) => {
        tools.setEditing(true);
        setEd(patch);
      }}
      onProject={onProject}
      onPlaced={() => (showSheet.current = true)}
    />
  ) : null;
  if (!model)
    return (
      <div className="h-full space-y-2 overflow-auto p-4">
        <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          No building geometry yet. Set up the structural grid below and draw the members in the 3D view, give members a
          plan location (Plan location in the member editor), set up the lateral model (plan dimensions, stories, wall
          lines, shear walls), or generate a house with the House wizard.
        </div>
        {underlayPanel}
        {editor("settings")}
      </div>
    );

  const chk = "flex items-center gap-1.5 text-xs";
  const sel = "min-w-0 rounded border border-border bg-card px-1.5 py-1 text-xs";
  const seg = (on: boolean) =>
    `px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  const flag = (label: string, checked: boolean, on: (v: boolean) => void) => (
    <label key={label} className={chk}>
      <input type="checkbox" checked={checked} onChange={(e) => on(e.target.checked)} /> {label}
    </label>
  );
  const picked = editing && ed.sel ? [...new Set(selection(ed).map((r) => r.id))] : activeId ? [activeId] : [];
  const allIds = [...new Set([...model.members, ...model.framing].map((m) => m.id))];
  const shownActive = !!activeId && allIds.includes(activeId);
  const isolate = () => setHidden(new Set(allIds.filter((id) => !picked.includes(id))));
  const hide = () => setHidden(new Set([...hidden, ...picked]));
  const showAll = () => setHidden(new Set());
  const menuGroups = (): MenuGroup[] => {
    const tool = (t: Tool) => ({
      label: TOOL_NAME[t],
      go: () => {
        onEditing(true);
        setEd({ tool: t });
      },
    });
    const show = { label: "Show all", off: !hidden.size, go: showAll };
    const pasteIt = { ...tool("paste"), keys: "Ctrl+V" };
    const end = {
      items:
        editing && ed.tool !== "select"
          ? [{ label: `End ${TOOL_NAME[ed.tool]}`, keys: "Esc", go: () => setEd({ tool: "select" }) }]
          : [],
    };
    if (!menu?.id)
      return [
        end,
        {
          items: editing
            ? [pasteIt, { label: "Select all", keys: "Ctrl+A", go: () => selectAll("all") }]
            : onProject
              ? [{ label: "Edit model", go: () => onEditing(true) }]
              : [],
        },
        { items: [{ label: "Zoom to fit", go: () => setViewRef.current?.() }, show] },
      ];
    const raf = project.members.find((m) => m.id === menu.id);
    const same = (["mark", "section", "kind", "level"] as const).map((r) => ({
      label: r === "section" ? "size" : r,
      go: () => selectAll(r),
    }));
    return [
      end,
      { items: [{ label: "Properties", go: onProperties }] },
      ...(editing
        ? [
            { row: "Select same", items: same },
            { items: [{ label: "Copy to another level or project", keys: "Ctrl+C", go: copy }, pasteIt] },
            { row: "", items: (["move", "copy", "offset", "mirror", "rotate"] as const).map(tool) },
            { row: "", items: (["trim", "divide", "joint", "load"] as const).map(tool) },
            {
              row: "Under these rafters",
              items:
                raf?.kind === "rafter" && (raf.plan?.rise ?? 0) > 0
                  ? (
                      [
                        ["beam", "purlin"],
                        ["wall", "knee wall"],
                      ] as const
                    ).map(([kind, label]) => ({
                      label,
                      go: () => setEd({ tool: "under", under: { ...ed.under, kind } }),
                    }))
                  : [],
            },
          ]
        : onProject
          ? [{ items: [{ label: "Edit model", go: () => onEditing(true) }] }]
          : []),
      {
        items: [
          { label: "Zoom to it", go: () => setViewRef.current?.(undefined, true) },
          { label: "Show it alone", off: !shownActive, go: isolate },
          { label: "Hide", off: !shownActive, go: hide },
          show,
        ],
      },
      { items: editing ? [{ label: "Delete", keys: "Del", go: () => removeRef.current?.() }] : [] },
    ].filter((g) => g.items.length);
  };
  const savePng = () =>
    snapRef.current?.().toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `${(project.info.name || "model").replace(/[^\w-]+/g, "-").toLowerCase()}-3d.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  /** a section cut: on / off, then its position */
  const cutTool = (name: string, axis: 1 | 2, v: number | undefined, on: (v?: number) => void, prefix: string) => {
    const [lo, hi] = [model.bounds.min[axis], model.bounds.max[axis]];
    return (
      <div className="space-y-1">
        {flag(name, v !== undefined, (c) => on(c ? Math.round((lo + hi) * 2) / 4 : undefined))}
        {v !== undefined ? (
          <label className={chk}>
            <input
              type="range"
              className="flex-1"
              min={Math.floor(lo * 4) / 4}
              max={Math.ceil(hi * 4) / 4}
              step={0.25}
              value={v}
              onChange={(e) => on(Number(e.target.value))}
              aria-label={`${name} position`}
            />
            {prefix} {fmtFtIn(v)}
          </label>
        ) : null}
      </div>
    );
  };
  const active = model.members.find((m) => m.id === activeId);
  const activeOutcome = activeId ? design.outcomes.get(activeId) : undefined;
  const elements = model.members.filter((m) => m.analytical.element);
  /** largest value of the diagram shown (its contour scale) */
  const peak = Math.max(
    0,
    ...(result === "N" ? (frame?.axial ?? []).flatMap((q) => q.N.map(Math.abs)) : []),
    ...(result === "soil" ? (frame?.soil ?? []).flatMap((q) => q.q) : []),
    ...elements.flatMap((m) => {
      if (result === "N" || result === "soil") return [];
      const e = m.analytical.element!;
      return (result === "M" ? [...e.Mmax, ...e.Mmin] : result === "V" ? [...e.Vmax, ...e.Vmin] : e.defl).map(Math.abs);
    }),
  );
  const basis = elements[0]?.analytical.element?.basis;
  const notDrawn = project.members.filter(
    (m) =>
      !model.members.some((x) => x.id === m.id) &&
      !model.shearWalls.some((x) => x.id === m.id) &&
      !(mode === "physical" && model.framing.some((x) => x.id === m.id)),
  );

  return (
    <div ref={frameEl} className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1">
        <div className="inline-flex overflow-hidden rounded border border-border">
          {(["physical", "analytical", "results"] as Mode[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={mode === k}
              className={seg(mode === k)}
              onClick={() => {
                setMode(k);
                if (k !== "physical") onEditing(false);
              }}
            >
              {{ physical: "Physical", analytical: "Analytical", results: "Results" }[k]}
            </button>
          ))}
        </div>
        {onProject ? (
          <button
            type="button"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-xs ${editing ? "border-amber-600 bg-amber-50 font-semibold" : "border-border hover:bg-muted"}`}
            aria-pressed={editing}
            title={editing ? "Stop editing" : "Draw and change members: the tools are on the Model tab"}
            onClick={() => onEditing(!editing)}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
            {editing ? "Editing" : "Edit model"}
          </button>
        ) : null}
        {mode === "physical" ? null : mode === "analytical" ? (
          <select
            className={sel}
            value={loadCase}
            onChange={(e) => setLoadCase(e.target.value as typeof loadCase)}
            aria-label="Loads shown"
          >
            <option value="all">All load types</option>
            {presentTypes.map((t) => (
              <option key={t} value={t}>
                Loads: {t}
              </option>
            ))}
            <option value="none">No loads</option>
          </select>
        ) : (
          <>
            <select
              className={sel}
              value={result}
              onChange={(e) => {
                setResult(e.target.value as ResultKind);
                // axial forces and soil pressures come from the frame only
                if (e.target.value === "N" || e.target.value === "soil") setFrameOn(true);
              }}
              aria-label="Result shown"
            >
              <option value="util">Utilization (D/C)</option>
              <option value="M">Bending moment</option>
              <option value="V">Shear</option>
              <option value="N">Axial force (3D frame)</option>
              <option value="defl">Deflected shape</option>
              <option value="react">Support reactions</option>
              {project.footingSprings ? <option value="soil">Soil pressure under strip footings</option> : null}
            </select>
            {result !== "util" ? (
              <select
                className={sel}
                value={frameOn ? from : "design"}
                aria-label="Results from"
                onChange={(e) => {
                  const v = e.target.value;
                  setFrameOn(v !== "design");
                  if (v !== "design") setFrameFrom(v);
                  else if (result === "N" || result === "soil") setResult("M");
                }}
              >
                <option value="design">From: member designs</option>
                <option value="env">From: 3D frame, ASD envelope</option>
                {choices ? (
                  <>
                    <optgroup label="3D frame, load case">
                      {choices.cases.map((c) => (
                        <option key={c} value={c}>
                          {c}: {CASE_NAME[c as CaseId]}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="3D frame, combination">
                      {choices.combos
                        .filter((c) => !choices.cases.includes(c))
                        .map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                    </optgroup>
                  </>
                ) : null}
              </select>
            ) : null}
            {result !== "util" ? (
              <label className={chk} title="Diagram scale">
                <input
                  type="range"
                  className="w-20"
                  min={0.25}
                  max={3}
                  step={0.25}
                  value={amp}
                  onChange={(e) => setAmp(Number(e.target.value))}
                  aria-label="Diagram scale"
                />
              </label>
            ) : null}
            {result === "defl" ? (
              <IconButton
                icon={play ? Pause : Play}
                title={play ? "Stop the animation" : "Animate the deflected shape"}
                on={play}
                onClick={() => setPlay(!play)}
              />
            ) : null}
          </>
        )}
        <span className="mx-1 h-5 w-px bg-border" />
        {(["iso", "plan"] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            className="rounded px-1.5 py-1 text-xs hover:bg-muted"
            onClick={() => {
              if (elev) setLevel("all");
              setViewRef.current?.(v);
            }}
          >
            {{ iso: "3D", plan: "Plan" }[v as "iso"]}
          </button>
        ))}
        {model.grids.length ? (
          <select
            className={sel}
            value={elev?.name ?? ""}
            aria-label="Elevation on a grid line"
            title="Elevation on a grid line: only what is drawn on it, seen from the front or the right"
            onChange={(e) => {
              const g = model.grids.find((x) => x.name === e.target.value);
              if (editing && ed.planOnly) setEd({ planOnly: false });
              setLevel(g ? `grid:${g.name}` : "all");
              setViewRef.current?.(!g ? "iso" : g.a[0] === g.b[0] ? "side" : "front", false, g);
            }}
          >
            <option value="">Elevation…</option>
            {model.grids
              .filter((g) => g.a[0] === g.b[0] || g.a[1] === g.b[1])
              .map((g) => (
                <option key={g.name} value={g.name}>
                  Grid {g.name}
                </option>
              ))}
          </select>
        ) : null}
        <IconButton icon={Scan} title="Zoom to fit" onClick={() => setViewRef.current?.()} />
        <IconButton
          icon={Focus}
          title="Zoom to the selected member"
          disabled={!activeId}
          onClick={() => setViewRef.current?.(undefined, true)}
        />
        <Popover label="Display ▾">
          {mode === "physical" ? (
            <select
              className={sel}
              value={colorBy}
              onChange={(e) => setColorBy(e.target.value as typeof colorBy)}
              aria-label="Color by"
            >
              <option value="material">Color: material</option>
              <option value="type">Color: member type</option>
              <option value="size">Color: size</option>
              <option value="check">Color: check result</option>
            </select>
          ) : null}
          {model.memberLevels.length > 1 ? (
            <select
              className={sel}
              value={elev ? "all" : level}
              onChange={(e) => setLevel(e.target.value)}
              aria-label="Level"
            >
              <option value="all">All levels</option>
              {model.memberLevels.map((l) => (
                <option key={`o${l.id}`} value={`only:${l.id}`}>
                  {l.name} only
                </option>
              ))}
              {model.memberLevels.slice(0, -1).map((l) => (
                <option key={`u${l.id}`} value={`upto:${l.id}`}>
                  Up to {l.name}
                </option>
              ))}
            </select>
          ) : null}
          <select
            className={sel}
            value={tags}
            onChange={(e) => setTags(e.target.value as typeof tags)}
            aria-label="Member tags"
          >
            <option value="mark">Tags: mark</option>
            <option value="size">Tags: mark + size</option>
            <option value="joints">Tags: marks + connections</option>
          </select>
          <div className="grid grid-cols-2 gap-1.5">
            {flag("Labels", labels, setLabels)}
            {flag("Grids & levels", grids, setGrids)}
            {(Object.keys(LAYER_NAME) as Layer[])
              .filter((k) => k !== "joints" || mode === "physical")
              .map((k) => flag(LAYER_NAME[k], layers[k], (v) => setLayers((x) => ({ ...x, [k]: v }))))}
            {mode === "physical" ? (
              <>
                {flag("Sheathing", sheathing, setSheathing)}
                {flag("Shadows", shadows, setShadows)}
              </>
            ) : (
              flag("Node numbers", nodeNos, setNodeNos)
            )}
            {flag("Black & white", bw, setBw)}
            {flag("Perspective", persp, setPersp)}
            {model.roof && (!model.members.length || editing) ? (
              <>
                {flag("Roof", roof, setRoof)}
                {flag("Diaphragms", floors, setFloors)}
              </>
            ) : null}
          </div>
          <div className="flex gap-1.5 border-t border-border pt-2">
            {(
              [
                ["Isolate selection", !shownActive, isolate],
                ["Hide selection", !shownActive, hide],
                ["Show all", !hidden.size, showAll],
              ] as const
            ).map(([name, off, go]) => (
              <button
                key={name}
                type="button"
                disabled={off}
                className="flex-1 rounded border border-border px-1 py-1 text-xs hover:bg-muted disabled:opacity-40"
                onClick={go}
              >
                {name}
              </button>
            ))}
          </div>
        </Popover>
        <Popover label={cutZ !== undefined || cutY !== undefined ? "Section ●" : "Section ▾"}>
          {cutTool("Plan cut", 2, cutZ, setCutZ, "EL")}
          {cutTool("Section cut", 1, cutY, setCutY, "Y =")}
        </Popover>
        <span className="ml-auto flex">
          <IconButton icon={Camera} title="Save the view as an image (PNG)" onClick={savePng} />
          <IconButton
            icon={Maximize}
            title="Full screen"
            onClick={() =>
              void (document.fullscreenElement ? document.exitFullscreen() : frameEl.current?.requestFullscreen())
            }
          />
        </span>
      </div>

      {editing ? editor("tools") : null}
      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0 isolate overflow-hidden bg-white" />
        <ViewCube cube={cube} onView={(v) => setViewRef.current?.(v)} />
        <Triad svg={triad} />
        {editing ? (
          <div
            role="status"
            className="pointer-events-none absolute bottom-2 left-1/2 max-w-[70%] -translate-x-1/2 rounded border border-amber-600 bg-amber-50/95 px-2 py-1 text-xs text-black"
          >
            {editMsg ? <b className="font-semibold">{editMsg} </b> : null}
            {editMsg && ed.tool === "select" ? null : editPrompt}
          </div>
        ) : null}
        <div
          ref={tip}
          style={{ display: "none" }}
          className="pointer-events-none absolute z-10 max-w-[230px] rounded border border-slate-400 bg-white/95 px-1.5 py-0.5 text-[11px] text-black shadow"
        />
        {menu ? (
          <ContextMenu
            at={menu}
            title={
              !menu.id
                ? undefined
                : picked.length > 1
                  ? `${picked.length} marks selected`
                  : [active?.label, active?.callout ?? active?.tag].filter(Boolean).join(" — ")
            }
            groups={menuGroups()}
            onClose={closeMenu}
          />
        ) : null}
        {editing && !under && !project.members.some((m) => m.plan) ? (
          <ol className="pointer-events-none absolute left-2 top-2 list-decimal space-y-0.5 rounded border border-border bg-white/95 py-2 pl-7 pr-3 text-xs shadow-sm">
            <li>Pick Column or Wall on the ribbon and click the grid.</li>
            <li>Choose the level in the bar above, then draw beams, joists and roof on it.</li>
            <li>Add the footings on the lowest level.</li>
            <li>Select members to give them a section and loads.</li>
            <li>Check model: anything without support is listed.</li>
          </ol>
        ) : null}
        {active && !editing ? (
          <div className="pointer-events-none absolute left-2 top-2 max-w-[300px] rounded border border-border bg-white/95 p-2 text-xs shadow-sm">
            <div className="font-semibold">
              {active.label} — {active.callout ?? active.kind}
            </div>
            {activeOutcome?.result ? (
              <>
                <div>
                  Governing: {activeOutcome.result.governing.name}, D/C = {fmt(activeOutcome.result.governing.ratio, 2)}{" "}
                  <b className={activeOutcome.result.pass ? "text-green-700" : "text-red-600"}>
                    {activeOutcome.result.pass ? "OK" : "NG"}
                  </b>
                </div>
                {active.analytical.reactions.length ? (
                  <div>
                    Reactions:{" "}
                    {active.analytical.reactions
                      .map((r) => (r.unit === "lb" ? kips(r.value) : `${fmt(r.value, 0)} plf`))
                      .join(", ")}
                  </div>
                ) : null}
              </>
            ) : activeOutcome?.error ? (
              <div className="text-red-600">{activeOutcome.error}</div>
            ) : null}
          </div>
        ) : null}
        {mode === "physical" && !bw ? (
          <KeyLegend
            items={
              colorBy === "size"
                ? [
                    ...[...sizes].map(([k, c]): [string, string] => [k, hex(c)]),
                    ...(model.members.some((m) => m.tag && !sizes.has(m.tag))
                      ? [["Other sizes", hex(OTHER_SIZE)] as [string, string]]
                      : []),
                  ]
                : colorBy === "type"
                  ? (Object.keys(TYPE_COLOR) as Group[]).map((k) => [GROUP_NAME[k], hex(TYPE_COLOR[k])])
                  : colorBy === "check"
                    ? (["PASS", "FAIL", "ERR"] as const).map((k) => [k, hex(STATE_COLOR[k])])
                    : (Object.keys(MAT) as Mat[])
                        .filter((k) => model.members.some((m) => m.physical.some((p) => (p.mat ?? "wood") === k)))
                        .map((k) => [MAT_NAME[k], hex(MAT[k].color)])
            }
          />
        ) : null}
        {mode === "results" && result === "util" ? (
          <Legend
            title="Utilization (D/C)"
            colors={[...[0, 0.25, 0.5, 0.7, 0.9, 0.99].map((x) => hex(utilColor(x))), hex(utilColor(1))]}
            ticks={["0", "0.5", "0.9", "≥1.0"]}
          />
        ) : mode === "results" &&
          (result === "M" || result === "V" || result === "N" || result === "defl" || result === "soil") &&
          peak > 0 ? (
          <Legend
            title={
              {
                ...{ M: "Bending moment (kip-ft)", V: "Shear (kip)", N: "Axial force (kip)" },
                ...{ defl: "Deflection (in)", soil: "Soil pressure (psf)" },
              }[result]
            }
            colors={[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) =>
              hex(rampColor({ M: DC.moment, V: DC.shear, N: DC.axial, defl: DC.defl, soil: DC.pressure }[result], t)),
            )}
            ticks={[0, 0.5, 1].map((t) =>
              fmt(
                result === "defl" || result === "soil" ? t * peak : (t * peak) / 1000,
                { defl: 3, soil: 0 }[result as "defl"] ?? 2,
              ),
            )}
          />
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-4 border-t border-border bg-card px-2 py-1 text-[11px] text-muted-foreground">
        <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto whitespace-nowrap">
          {mode === "physical" ? null : mode === "analytical" ? (
            <>
              <span>
                {model.nodes.length} nodes · {model.members.reduce((s, m) => s + m.analytical.lines.length, 0)}{" "}
                analytical elements · {model.members.reduce((s, m) => s + m.analytical.supports.length, 0)} supports
              </span>
              <span>▲ pin · ▲● roller · ■ fixed (footing on soil) · ▬ line support · ○ moment release</span>
              {presentTypes.map((t) => (
                <span key={t} className="flex items-center gap-1">
                  <span className="inline-block h-3 w-3" style={{ background: LOAD_COLOR[t] }} />
                  {t}
                </span>
              ))}
            </>
          ) : (
            <span>
              {frameRun.frame
                ? `3D frame analysis, ${from === "env" ? "ASD envelope" : from}: beams, posts, wall piers and supports (absolute deflection). Framing areas show their own typical-member design.`
                : frameRun.error
                  ? `3D frame analysis: ${frameRun.error}`
                  : basis
                    ? `Diagrams: ${basis} (from each member's analysis); framing areas show the typical member.`
                    : ""}
            </span>
          )}
          {hidden.size ? <b>{hidden.size} hidden</b> : null}
          <span>
            {model.members.length} placed
            {notDrawn.length ? `, ${notDrawn.length} not drawn (no plan location)` : ""}
            {model.unplaced.length ? `, wall line missing: ${model.unplaced.join(", ")}` : ""}
          </span>
          <span>
            Drag: rotate · Right-drag: pan · Wheel: zoom
            {editing
              ? ` · Snaps: ⊕ grid, □ end, △ mid, × on grid${under?.snap ? ", ▣ ▤ wall centers, ◇ line ends of the plan" : ""}`
              : ""}
          </span>
        </div>
        <div className="flex shrink-0 gap-0.5">
          {(
            [
              ...(onProject ? [["grids", "Grids & stories"] as const, ["underlay", "Plan underlay"] as const] : []),
              ["frame", "Frame analysis"],
              ["path", "Load path"],
              ["check", "Check model"],
              ["tables", "Tables"],
            ] as const
          ).map(([k, name]) => (
            <button
              key={k}
              type="button"
              aria-pressed={drawer === k}
              className={`rounded px-2 py-0.5 ${drawer === k ? "bg-primary/12 font-semibold text-primary" : "text-foreground hover:bg-muted"}`}
              onClick={() => setDrawer(drawer === k ? undefined : k)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {drawer ? (
        <div
          className={`${drawer === "underlay" ? "max-h-[40%]" : "h-[40%]"} shrink-0 overflow-auto border-t border-border bg-card p-2`}
        >
          {drawer === "grids" ? (
            editor("settings")
          ) : drawer === "underlay" ? (
            underlayPanel
          ) : drawer === "frame" ? (
            <FramePanel
              project={project}
              onProject={onProject}
              levels={lvRows}
              frame={frameRun.frame}
              error={frameRun.error}
              on={frameOn}
              onToggle={setFrameOn}
              activeId={activeId}
              onSelect={onSelect}
            />
          ) : drawer === "path" ? (
            <LoadPathPanel
              project={project}
              design={design}
              activeId={activeId}
              onSelect={onSelect}
              onProject={onProject}
            />
          ) : drawer === "check" ? (
            <CheckPanel
              project={project}
              design={design}
              onPick={([sel, ...more]) => {
                if (editing) setEdState((x) => ({ ...x, tool: "select", sel, more }));
                onSelect(sel.id);
              }}
            />
          ) : (
            <ModelTables
              model={model}
              project={project}
              design={design}
              activeId={activeId}
              activeK={ed.sel?.id === activeId ? ed.sel?.k : 0}
              onSelect={onSelect}
              geometry={
                editing ? (
                  <GeometryTable
                    project={project}
                    activeId={activeId}
                    ed={ed}
                    setEd={setEd}
                    onEdit={edit}
                    onSelect={onSelect}
                    onDraw={(a, b) => drawAt([{ row: workRow, at: [{ a, b }] }])}
                  />
                ) : undefined
              }
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
