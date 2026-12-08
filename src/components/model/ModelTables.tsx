/**
 * STAAD-style tables beside the 3D model: members (size, span, peak M / V / Δ, D/C), nodes
 * (coordinates, support, connected members) and support reactions. Click a member row to select
 * it in the model; each table exports to CSV.
 */

import { useMemo, useState } from "react";
import { fmt } from "@/engine/core/fmt";
import { NODE_TOL, type Model3D } from "@/lib/model3d";
import { csv, modelTables, type Tab } from "@/lib/modelTables";

export function ModelTables({
  model,
  activeId,
  onSelect,
}: {
  model: Model3D;
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("members");
  const tables = useMemo(() => modelTables(model), [model]);
  const t = tables[tab];
  const download = () => {
    const url = URL.createObjectURL(new Blob([csv(t.head, t.rows)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `model-${tab}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const seg = (on: boolean) =>
    `px-3 py-1 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`;
  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-2">
      <div className="flex items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-border">
          {(["members", "nodes", "reactions"] as Tab[]).map((k) => (
            <button key={k} type="button" className={seg(tab === k)} onClick={() => setTab(k)}>
              {{ members: "Members", nodes: "Nodes", reactions: "Reactions" }[k]} ({tables[k].rows.length})
            </button>
          ))}
        </div>
        <button
          type="button"
          className="rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted"
          onClick={download}
        >
          Export CSV
        </button>
        <span className="text-xs text-muted-foreground">
          {tab === "members"
            ? "Peaks from each member's governing diagrams; framing areas list the typical member."
            : tab === "reactions"
              ? "Maximum downward reaction and its combination, as on the member sheets."
              : `Element ends and supports merged within ${fmt(NODE_TOL * 12, 1)} in.`}
        </span>
      </div>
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
              const id = t.ids[i];
              return (
                <tr
                  key={i}
                  className={`${id ? "cursor-pointer hover:bg-muted" : ""} ${id && id === activeId ? "bg-blue-50" : ""}`}
                  onClick={id ? () => onSelect(id) : undefined}
                >
                  {r.map((c, j) => (
                    <td
                      key={j}
                      className={`border-b border-border/50 px-2 py-0.5 ${c === "NG" ? "font-semibold text-red-600" : ""}`}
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
    </div>
  );
}
