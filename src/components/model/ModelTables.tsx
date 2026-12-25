/**
 * STAAD-style tables beside the 3D model: members (size, span, peak M / V / Δ, D/C), nodes
 * (coordinates, support, connected members), support reactions, and the forces along the selected
 * member. Click a member row to select it in the model; each table exports to CSV.
 */

import { useMemo, useState, type ReactNode } from "react";
import { fmt } from "@/engine/core/fmt";
import { NODE_TOL, type Model3D } from "@/lib/model3d";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { materialList, materialTable } from "@/lib/takeoff";
import { csv, forcesTable, modelTables, type Cell, type Tab } from "@/lib/modelTables";

export function ModelTables({
  model,
  activeId,
  activeK = 0,
  onSelect,
  geometry,
  project,
  design,
}: {
  model: Model3D;
  project: Project;
  design?: ProjectDesign;
  activeId?: string;
  /** the location selected, of a member drawn at several places */
  activeK?: number;
  onSelect: (id: string) => void;
  /** the coordinate table, where the model can be edited */
  geometry?: ReactNode;
}) {
  const [shown, setTab] = useState<Tab | "geometry" | "forces" | "materials">(geometry ? "geometry" : "members");
  const tables = useMemo(() => modelTables(model), [model]);
  const materials = useMemo(
    () => (shown === "materials" ? materialList(project, model, design) : undefined),
    [shown, project, model, design],
  );
  const own = model.members.filter((m) => m.id === activeId && m.analytical.element);
  const along = own.find((m) => m.k === activeK) ?? own[0];
  const t: { head: string[]; rows: Cell[][]; ids?: (string | undefined)[] } =
    shown === "forces"
      ? along
        ? forcesTable(along.analytical.element!)
        : { head: [], rows: [] }
      : materials
        ? materialTable(materials.rows)
        : tables[shown === "geometry" || shown === "materials" ? "members" : shown];
  const download = () => {
    // the mark at the start tells Excel the file is UTF-8 (foot and inch marks)
    const url = URL.createObjectURL(new Blob(["\ufeff", csv(t.head, t.rows)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `model-${shown}${shown === "forces" ? `-${along?.label}` : ""}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const seg = (on: boolean) =>
    `whitespace-nowrap px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-border">
          {geometry ? (
            <button type="button" className={seg(shown === "geometry")} onClick={() => setTab("geometry")}>
              Geometry
            </button>
          ) : null}
          {(["members", "nodes", "reactions"] as Tab[]).map((k) => (
            <button key={k} type="button" className={seg(shown === k)} onClick={() => setTab(k)}>
              {{ members: "Members", nodes: "Nodes", reactions: "Reactions" }[k]} ({tables[k].rows.length})
            </button>
          ))}
          <button type="button" className={seg(shown === "forces")} onClick={() => setTab("forces")}>
            Forces along {along?.label ?? "a member"}
          </button>
          <button type="button" className={seg(shown === "materials")} onClick={() => setTab("materials")}>
            Materials
          </button>
        </div>
        <button
          type="button"
          className="rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40"
          disabled={shown === "geometry" || !t.rows.length}
          onClick={download}
        >
          Export CSV
        </button>
        <span className="text-xs text-muted-foreground">
          {shown === "geometry"
            ? "Type 12.5, 12'-6\" or 25 / 2. The design lengths and the load path follow."
            : materials
              ? `Net quantities of the new members placed on plan: no waste, laps, hooks, hangers, plates or nails. Lumber by stock length, panels in 4x8 sheets.${
                  materials.short.length ? ` Not all pieces of ${materials.short.join(", ")} are counted.` : ""
                }`
              : shown === "forces"
                ? along
                  ? `${along.analytical.element!.basis}, at tenth points and supports. x from the start of the member.`
                  : "Select a beam, joist area or rafter area to list its moment, shear and deflection."
                : shown === "members"
                  ? "Peaks from each member's governing diagrams; framing areas list the typical member."
                  : shown === "reactions"
                    ? "Maximum downward reaction and its combination, as on the member sheets."
                    : `Element ends and supports merged within ${fmt(NODE_TOL * 12, 1)} in.`}
        </span>
      </div>
      {shown === "geometry" ? (
        geometry
      ) : (
        <div className="max-h-80 overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-card">
              <tr>
                {t.head.map((h) => (
                  <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r, i) => {
                const id = t.ids?.[i];
                return (
                  <tr
                    key={i}
                    className={`${id ? "cursor-pointer hover:bg-muted" : ""} ${id && id === activeId ? "bg-blue-50" : ""}`}
                    onClick={id ? () => onSelect(id) : undefined}
                  >
                    {r.map((c, j) => (
                      <td
                        key={j}
                        className={`border-b border-border/50 px-2 py-0.5 ${materials && j < r.length - 1 ? "whitespace-nowrap" : ""} ${c === "NG" ? "font-semibold text-red-600" : ""}`}
                      >
                        {c}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
