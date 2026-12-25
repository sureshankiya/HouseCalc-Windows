/**
 * The drawing set on screen, sheet by sheet as it exports: general notes, the plans and building sections drawn
 * from the 3D model, details and schedules.
 */
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SheetEntry } from "@/components/report/package";
import type { Project, ProjectDesign } from "@/engine/project";
import type { PermitSet, SheetInfo } from "@/lib/dxf";

type Dxf = typeof import("@/lib/dxf");
const ZOOMS = [1, 1.5, 2, 3, 4, 6];

export function PlanSheets({
  project,
  design,
  entries,
  info,
  onProject,
  onExport,
}: {
  project: Project;
  design: ProjectDesign;
  entries: SheetEntry[];
  info: SheetInfo;
  onProject: (fn: (p: Project) => Project) => void;
  onExport: (kind: "pdf" | "dxf") => void;
}) {
  const [drawn, setDrawn] = useState<{ dxf: Dxf; set: PermitSet; sheets: ReturnType<Dxf["setSheets"]> }>();
  const [number, setNumber] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<string>();
  const view = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const dxf = await import("@/lib/dxf");
        const tables = await dxf.scheduleTables(project, design, entries);
        if (!live) return;
        const set = dxf.planPermitSet(project, design, tables);
        setDrawn({ dxf, set, sheets: dxf.setSheets(set) });
        setError(undefined);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [project, design, entries]);
  const sheets = drawn?.sheets ?? [];
  // the first plan where there is one: the notes come before it
  const at = Math.max(
    0,
    number
      ? sheets.findIndex((s) => s.number === number)
      : sheets.findIndex((s) => s.number === drawn?.set.planNumbers[0]),
  );
  const shown = sheets[at];
  const svg = useMemo(() => (drawn ? drawn.dxf.setSheetSvg(drawn.set, info, at) : ""), [drawn, info, at]);
  const plans = !!drawn?.dxf.plansInSet(project);
  const go = (k: number) => sheets[k] && setNumber(sheets[k].number);
  const step = (by: number) => setZoom((z) => ZOOMS[ZOOMS.indexOf(z) + by] ?? z);
  const btn = "inline-flex items-center rounded-md border border-border bg-card px-2 py-1 text-xs disabled:opacity-40";

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-1.5 text-xs">
        <button type="button" className={btn} aria-label="Previous sheet" disabled={!at} onClick={() => go(at - 1)}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <select
          aria-label="Drawing sheet"
          className="max-w-[340px] rounded-md border border-border bg-card px-2 py-1"
          value={shown?.number ?? ""}
          onChange={(e) => setNumber(e.target.value)}
        >
          {sheets.map((s) => (
            <option key={s.number} value={s.number}>
              {s.number} {s.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={btn}
          aria-label="Next sheet"
          disabled={at >= sheets.length - 1}
          onClick={() => go(at + 1)}
        >
          <ChevronRight className="h-4 w-4" />
        </button>
        <span className="text-muted-foreground">
          {sheets.length ? `Sheet ${at + 1} of ${sheets.length}` : error ? "" : "Drawing the sheets…"}
        </span>
        <span className="ml-2 inline-flex items-center gap-1">
          <button
            type="button"
            className={btn}
            aria-label="Zoom out"
            disabled={zoom === ZOOMS[0]}
            onClick={() => step(-1)}
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="w-10 text-center tabular-nums">{zoom * 100}%</span>
          <button
            type="button"
            className={btn}
            aria-label="Zoom in"
            disabled={zoom === ZOOMS[ZOOMS.length - 1]}
            onClick={() => step(1)}
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </span>
        <label className="ml-auto inline-flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={plans}
            disabled={!drawn}
            onChange={(e) => onProject((p) => ({ ...p, framingPlans: e.target.checked }))}
          />
          Framing plans and sections from the 3D model
        </label>
        <button type="button" className={btn} disabled={!drawn} onClick={() => onExport("pdf")}>
          Export PDF
        </button>
        <button type="button" className={btn} disabled={!drawn} onClick={() => onExport("dxf")}>
          Export DXF
        </button>
      </div>
      {error ? <div className="p-2 text-sm text-red-700">Could not draw the sheets: {error}</div> : null}
      {plans && !drawn?.set.plans.length ? (
        <div className="px-3 py-1 text-xs text-muted-foreground">
          No members are placed on plan yet. Draw the structure in the 3D model (Edit model): the foundation, wall
          layout and framing plans are drawn from it, and a building section where you draw a section line.
        </div>
      ) : null}
      {shown?.failing.length ? (
        <div className="px-3 py-1 text-xs text-amber-800">
          {shown.failing.join(", ")} do not pass the calculations: the sheet is marked NOT FOR CONSTRUCTION until they
          are revised.
        </div>
      ) : null}
      <div
        ref={view}
        className={`min-h-0 flex-1 overflow-auto bg-[#dfe3e9] p-3 ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
        onPointerDown={(e) => {
          const v = view.current!;
          if (e.button || e.nativeEvent.offsetX > v.clientWidth) return;
          drag.current = { x: e.clientX, y: e.clientY, left: v.scrollLeft, top: v.scrollTop };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.buttons) return;
          view.current!.scrollTo(d.left + d.x - e.clientX, d.top + d.y - e.clientY);
        }}
        onPointerUp={() => (drag.current = undefined)}
        onDoubleClick={() => setZoom((z) => (z === 1 ? 3 : 1))}
      >
        {shown ? (
          <div
            className="select-none border border-border bg-white"
            style={{ width: `${zoom * 100}%` }}
            role="img"
            aria-label={`${shown.number} ${shown.title}`}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : null}
      </div>
    </div>
  );
}
