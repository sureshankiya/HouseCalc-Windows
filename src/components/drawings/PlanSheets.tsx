/**
 * Framing plans drawn from the 3D model: a preview of each sheet as it exports (the DXF drawn as SVG),
 * the switch that puts them in the permit set, and the DXF export.
 */
import { useEffect, useMemo, useState } from "react";
import type { Project, ProjectDesign } from "@/engine/project";
import type { SheetInfo } from "@/lib/dxf";

export function PlanSheets({
  project,
  design,
  info,
  onProject,
  onExport,
}: {
  project: Project;
  design: ProjectDesign;
  info: SheetInfo;
  onProject: (fn: (p: Project) => Project) => void;
  onExport: () => void;
}) {
  const [sheets, setSheets] = useState<
    { key: string; number: string; title: string; svg: string; failing: string[] }[]
  >([]);
  const [key, setKey] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    Promise.all([import("@/lib/dxf"), import("@/lib/framingPlans")])
      .then(([dxf, fp]) => {
        const plans = fp.planSheets(project, design);
        const titles = plans.map((s) => s.title);
        const numbers = dxf
          .sheetSet(project, [], 0, titles)
          .filter((s) => s.kind === "framing")
          .map((s) => s.number);
        if (live) {
          setSheets(
            plans.map((s, i) => ({
              key: s.key,
              number: numbers[i] ?? "",
              title: s.title,
              svg: dxf.planSheetSvg(s, info, numbers[i] ?? ""),
              failing: s.failing,
            })),
          );
          setError(undefined);
        }
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [project, design, info]);
  const shown = useMemo(() => sheets.find((s) => s.key === key) ?? sheets[0], [sheets, key]);
  const btn = "rounded-md border border-border bg-card px-2 py-1 text-xs";

  return (
    <div className="space-y-2 p-2">
      <div className="flex flex-wrap items-center gap-2">
        {sheets.map((s) => (
          <button
            key={s.key}
            type="button"
            className={`${btn} ${s.key === shown?.key ? "bg-primary text-primary-foreground" : ""}`}
            onClick={() => setKey(s.key)}
          >
            {s.number} {s.title}
          </button>
        ))}
        <label className="ml-auto inline-flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={!!project.framingPlans}
            disabled={!sheets.length}
            onChange={(e) => onProject((p) => ({ ...p, framingPlans: e.target.checked }))}
          />
          Framing plans in permit set
        </label>
        <button type="button" className={btn} disabled={!sheets.length} onClick={onExport}>
          Export framing plans (DXF)
        </button>
      </div>
      {error ? <div className="text-sm text-red-700">Could not draw the plans: {error}</div> : null}
      {shown?.failing.length ? (
        <div className="text-xs text-amber-800">
          {shown.failing.join(", ")} do not pass the calculations: the sheet is marked NOT FOR CONSTRUCTION until they
          are revised.
        </div>
      ) : null}
      {shown ? (
        <div
          className="w-full border border-border bg-white"
          aria-label={`${shown.number} ${shown.title}`}
          dangerouslySetInnerHTML={{ __html: shown.svg }}
        />
      ) : !error ? (
        <div className="text-sm text-muted-foreground">
          No members are placed on plan. Draw the structure in the 3D model (✎ Edit model): the foundation, wall layout
          and framing plans are drawn from it.
        </div>
      ) : null}
    </div>
  );
}
