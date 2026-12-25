/** Model tab of the ribbon: set up the grid, draw, modify, check, in the order a model is built. */

import {
  ClipboardPaste,
  Copy,
  createLucideIcon,
  DoorOpen,
  FileImage,
  FlipHorizontal2,
  Grid3x3,
  ListTree,
  MousePointer2,
  Move,
  RotateCw,
  Ruler,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Waypoints,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Command, RibbonGroup, SmallCommand, Stack } from "@/components/shell/Ribbon";
import type { DrawKind } from "@/lib/modelEdit";
import { DRAW_GROUPS, TOOL_NAME, TOOL_TIP, type Tool } from "./ModelEditor";
import type { ModelTools } from "./modelTools";

const icon = (name: string, ...paths: string[]) =>
  createLucideIcon(
    name,
    paths.map((d, i) => ["path", { d, key: String(i) }]),
  );
const MEMBER_ICON: LucideIcon[] = [
  icon("beam", "M3 6h18v4H3z", "M6 10l-2.5 5h5z", "M18 10l-2.5 5h5z"),
  icon("column", "M9 4h6v14H9z", "M5 21h14", "M7 18h10"),
  icon("wall", "M3 4h18v16H3z", "M8 4v16", "M12 4v16", "M16 4v16"),
  icon("joists", "M7 5h14l-4 14H3z", "M10.5 5l-4 14", "M14 5l-4 14", "M17.5 5l-4 14"),
  icon("slab", "M2 9l10-5 10 5-10 5z", "M2 9v4l10 5 10-5V9"),
  icon("footing", "M9 3h6v9H9z", "M4 12h16v7H4z"),
  icon("more", "M4 5v15", "M20 5v15", "M4 5h16", "M4 20L20 5"),
];
const SECTION_ICON = icon(
  "section",
  "M7 12h10",
  "M2 12a2.5 2.5 0 0 0 5 0a2.5 2.5 0 0 0 -5 0",
  "M17 12a2.5 2.5 0 0 0 5 0a2.5 2.5 0 0 0 -5 0",
  "M4.5 9.5V5l-2 2.5M4.5 5l2 2.5",
  "M19.5 9.5V5l-2 2.5M19.5 5l2 2.5",
);
const CUT_ICON = icon("cut", "M3 3h18v18H3z", "M8 8h8v8H8z", "M8 8l8 8", "M16 8l-8 8");
const STAIR_ICON = icon("stair", "M3 21h4.5v-4.5H12V12h4.5V7.5H21");
const DORMER_ICON = icon("dormer", "M2 20L12 6l10 14z", "M8 20v-6l4-3 4 3v6");
const LOAD_ICON = icon(
  "load",
  "M3 20h18",
  "M5 4h14",
  "M5 4v12l-2-3M5 16l2-3",
  "M12 4v12l-2-3M12 16l2-3",
  "M19 4v12l-2-3M19 16l2-3",
);
const HIP_ICON = icon("hip", "M2 5h20v14H2z", "M2 5l6 7-6 7", "M22 5l-6 7 6 7", "M8 12h8");
const JOIN_ICON = icon("join", "M2 4h20v8h-6l-4 8-4-8H2z", "M2 8h20", "M12 8v12");
const MODIFY: [Tool, LucideIcon][] = [
  ["move", Move],
  ["copy", Copy],
  ["mirror", FlipHorizontal2],
  ["rotate", RotateCw],
  ["joint", Waypoints],
  ["divide", Scissors],
  ["trim", icon("trim", "M20 3v18", "M3 8h13", "M13 5l3 3-3 3", "M3 16h9")],
  ["offset", icon("offset", "M6 3v18", "M12 3v18", "M18 3v18")],
  ["paste", ClipboardPaste],
];

export function ModelRibbon({
  tools,
  extra,
  sizing,
  hasMembers,
  properties,
  members,
}: {
  tools: ModelTools;
  /** more set-up commands of the workbench */
  extra?: ReactNode;
  /** and after the checks */
  sizing?: ReactNode;
  /** something is on the model to act on */
  hasMembers: boolean;
  properties: { on: boolean; toggle: () => void };
  members: { on: boolean; toggle: () => void };
}) {
  const { ed, editing, drawer, setDrawer } = tools;
  const on = (t: Tool) => editing && ed.tool === t;
  const drawing = on("draw") || on("quick");
  const panel = (
    k: "grids" | "underlay" | "path" | "check",
    Icon: LucideIcon,
    label: string,
    title: string,
    Button = Command,
  ) => (
    <Button
      icon={Icon}
      label={label}
      title={title}
      on={drawer === k}
      onClick={() => setDrawer(drawer === k ? undefined : k)}
    />
  );
  return (
    <>
      <RibbonGroup name="1 · Set up">
        {panel("grids", Grid3x3, "Grids & stories", "Grid lines, story heights, frame generator, copy a story")}
        {panel(
          "underlay",
          FileImage,
          "Plan underlay",
          "An architect's plan (PDF, DXF or picture) under a level, to scale, to draw over",
        )}
        {extra}
      </RibbonGroup>
      <RibbonGroup name="2 · Draw">
        {DRAW_GROUPS.map(([name, kinds, tip], i) => (
          <Command
            key={name}
            icon={MEMBER_ICON[i]}
            label={name}
            title={tip}
            on={
              (drawing && kinds.includes(ed.draw as DrawKind)) ||
              (on("under") && kinds.includes(ed.under.kind === "beam" ? "beam" : "wall"))
            }
            onClick={() => tools.draw(kinds.includes(ed.draw as DrawKind) ? (ed.draw as DrawKind) : kinds[0])}
          />
        ))}
        <Stack>
          <SmallCommand
            icon={DoorOpen}
            label="Door / window"
            title={TOOL_TIP.opening}
            on={on("opening")}
            disabled={!hasMembers}
            onClick={() => tools.use("opening")}
          />
          <SmallCommand
            icon={CUT_ICON}
            label="Floor opening"
            title={TOOL_TIP.cut}
            on={on("cut")}
            disabled={!hasMembers}
            onClick={() => tools.use("cut")}
          />
          <SmallCommand
            icon={STAIR_ICON}
            label={TOOL_NAME.stair}
            title={TOOL_TIP.stair}
            on={on("stair")}
            onClick={() => tools.use("stair")}
          />
        </Stack>
        <Stack>
          <SmallCommand
            icon={JOIN_ICON}
            label="Join roofs"
            title="Select the rafters of a roof and of the wings that run into it: each is framed up to the valleys"
            disabled={!hasMembers}
            onClick={() => tools.roofs.current?.("join")}
          />
          <SmallCommand
            icon={HIP_ICON}
            label="Roof beams"
            title="Draw and size the ridge, hip and valley beams of the selected roofs (of every roof when none is selected)"
            disabled={!hasMembers}
            onClick={() => tools.roofs.current?.("beams")}
          />
          <SmallCommand
            icon={DORMER_ICON}
            label={TOOL_NAME.dormer}
            title={TOOL_TIP.dormer}
            on={on("dormer")}
            disabled={!hasMembers}
            onClick={() => tools.use("dormer")}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup name="3 · Modify">
        <Command
          icon={MousePointer2}
          label="Select"
          title="Select members: click, Ctrl-click to add, Shift-drag a window. Then assign sections and loads, move or copy"
          on={on("select")}
          onClick={() => {
            tools.setEditing(true);
            tools.setEdState((x) => ({ ...x, tool: "select" }));
          }}
        />
        {[MODIFY.slice(0, 3), MODIFY.slice(3, 6), MODIFY.slice(6)].map((col, i) => (
          <Stack key={i}>
            {col.map(([t, Icon]) => (
              <SmallCommand
                key={t}
                icon={Icon}
                label={TOOL_NAME[t]}
                title={TOOL_TIP[t]}
                on={on(t)}
                disabled={!hasMembers && t !== "paste"}
                onClick={() => tools.use(t)}
              />
            ))}
          </Stack>
        ))}
        <Stack>
          <SmallCommand
            icon={Trash2}
            label="Delete"
            title="Delete the selected members (Delete key)"
            disabled={!editing || !ed.sel}
            onClick={() => tools.remove.current?.()}
          />
          <SmallCommand
            icon={Ruler}
            label="Measure"
            title="Measure the plan distance between two points"
            on={on("measure")}
            onClick={() => tools.use("measure")}
          />
          <SmallCommand
            icon={SECTION_ICON}
            label={TOOL_NAME.section}
            title={TOOL_TIP.section}
            on={on("section")}
            disabled={!hasMembers}
            onClick={() => tools.use("section")}
          />
        </Stack>
      </RibbonGroup>
      <RibbonGroup name="4 · Load">
        <Command
          icon={LOAD_ICON}
          label="Loads"
          title={TOOL_TIP.load}
          on={on("load")}
          disabled={!hasMembers}
          onClick={() => tools.use("load")}
        />
      </RibbonGroup>
      <RibbonGroup name="5 · Check">
        <Stack>
          {panel(
            "check",
            ShieldCheck,
            "Check model",
            "Members without support, overlaps, gaps and lengths that differ",
            SmallCommand,
          )}
          {panel("path", Workflow, "Load path", "What carries what, down to the footings", SmallCommand)}
          {sizing}
        </Stack>
      </RibbonGroup>
      <RibbonGroup name="Show" extra>
        <Stack>
          <SmallCommand
            icon={ListTree}
            label="Member list"
            title="All members by level; add one without drawing it"
            on={members.on}
            onClick={members.toggle}
          />
          <SmallCommand
            icon={SlidersHorizontal}
            label="Properties"
            title="Properties of the selected member"
            on={properties.on}
            onClick={properties.toggle}
          />
        </Stack>
      </RibbonGroup>
    </>
  );
}
