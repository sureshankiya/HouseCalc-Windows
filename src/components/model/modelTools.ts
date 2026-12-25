/** The state of model editing, shared by the Model ribbon and the 3D view: tool, what is drawn, open drawer. */

import { useRef, useState } from "react";
import type { Project } from "@/engine/project/schema";
import { DRAW_SHAPE, type DrawKind } from "@/lib/modelEdit";
import type { EditState, Tool } from "./ModelEditor";

export type Drawer = "grids" | "underlay" | "frame" | "path" | "check" | "tables";

/** the level to draw on: framing is not on the lowest level, nothing stands on the highest, footings are at the bottom */
export function levelFor(p: Project, kind: DrawKind, levelId: string): string {
  const st = p.structures.find((s) => s.levels.some((l) => l.id === levelId)) ?? p.structures[0];
  const up = [...(st?.levels ?? [])].sort((a, b) => a.number - b.number);
  if (up.length < 2) return levelId;
  const i = Math.max(
    up.findIndex((l) => l.id === levelId),
    0,
  );
  if (["pad", "footing", "retainingWall", "slabOnGrade", "crawlSpace"].includes(kind)) return up[0].id;
  if (
    DRAW_SHAPE[kind] === "area" ||
    ["beam", "header", "ridge", "steelBeam", "concreteBeam", "ledger", "guardPost"].includes(kind)
  )
    return up[Math.max(i, 1)].id;
  return up[Math.min(i, up.length - 2)].id;
}

export function useModelTools(project: Project) {
  const [editing, setEditing] = useState(false);
  const [drawer, setDrawer] = useState<Drawer>();
  const [state, setEdState] = useState<EditState>(() => ({
    tool: "select",
    draw: "beam",
    section: "",
    marks: "typical",
    chain: false,
    stack: true,
    parts: 0,
    planOnly: false,
    levelId: project.structures[0]?.levels[0]?.id ?? "",
    offset: 0,
    dir: "auto",
    areaAngle: 0,
    roof: "gable",
    ortho: true,
    copy: "typical",
    dz: 0,
    count: 1,
    gap: 4,
    angle: 90,
    turns: 0,
    opening: { type: "window", width: 4, head: 6.875, sill: 3 },
    load: { kind: "point", type: "L", v: 0, part: false },
    dormer: { roof: "gable", height: 4, rise: 4 },
    stair: { from: "top", rise: 0, tread: 10, width: 3, stringers: 3 },
    under: { kind: "beam", from: 0, posts: 8 },
    known: 20,
    more: [],
  }));
  // the work level of another project is not one of this project
  const levels = project.structures.flatMap((s) => s.levels.map((l) => l.id));
  const ed = levels.includes(state.levelId) ? state : { ...state, levelId: levels[0] ?? "" };
  /** delete the selected members; set by the 3D view */
  const remove = useRef<() => void>(undefined);
  /** join the selected roofs, or draw their beams; set by the 3D view */
  const roofs = useRef<(what: "join" | "beams") => void>(undefined);
  /** on the grid lines (quick) or point by point, as last chosen */
  const place = useRef<"quick" | "draw">(undefined);
  return {
    editing,
    setEditing,
    drawer,
    setDrawer,
    ed,
    setEdState,
    remove,
    roofs,
    place,
    /** pick a tool of the ribbon; it ends when the same one is picked again */
    use(tool: Tool) {
      setEditing(true);
      setEdState((x) => ({ ...x, tool: x.tool === tool ? "select" : tool }));
    },
    /** draw a kind of member: along the grid lines when there are any */
    draw(kind: DrawKind) {
      setEditing(true);
      // over a plan the members are drawn where it shows them
      const traced = project.underlays?.some((u) => u.show);
      const tool = place.current ?? (project.grids?.length && !traced ? "quick" : "draw");
      setEdState((x) => ({
        ...x,
        tool,
        draw: kind,
        section: x.draw === kind ? x.section : "",
        levelId:
          x.draw === kind && (x.tool === "draw" || x.tool === "quick") ? x.levelId : levelFor(project, kind, x.levelId),
      }));
    },
  };
}
export type ModelTools = ReturnType<typeof useModelTools>;
