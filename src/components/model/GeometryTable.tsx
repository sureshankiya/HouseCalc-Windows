/** The model as coordinates, typed: every placed location with its ends and elevation, and a row to add one. */

import { useState } from "react";
import type { Project } from "@/engine/project/schema";
import { DRAW_LABEL, DRAW_SHAPE, locations, parseLength, setLocation, type DrawKind, type P2 } from "@/lib/modelEdit";
import { deleteGroup } from "@/lib/modelGroup";
import { coordinates, DRAW_GROUPS, Len, type EditState } from "./ModelEditor";

const COLS = ["X1", "Y1", "X2", "Y2"] as const;

export function GeometryTable({
  project,
  activeId,
  ed,
  setEd,
  onEdit,
  onSelect,
  onDraw,
}: {
  project: Project;
  activeId?: string;
  ed: EditState;
  setEd: (patch: Partial<EditState>) => void;
  onEdit: (fn: (p: Project) => Project) => boolean;
  onSelect: (id: string) => void;
  /** draw the kind, section, level and offset set in the editor between two points */
  onDraw: (a: P2, b?: P2) => boolean;
}) {
  const [row, setRow] = useState<Record<(typeof COLS)[number], string>>({ X1: "", Y1: "", X2: "", Y2: "" });
  const kind = (ed.draw.startsWith("loc:") ? "beam" : ed.draw) as DrawKind;
  const cols = DRAW_SHAPE[kind] === "point" ? COLS.slice(0, 2) : COLS;
  const v = cols.map((c) => (row[c].trim() ? parseLength(row[c]) : NaN));
  const rows = locations(project);
  const cell = "border-b border-border/50 px-2 py-0.5";
  return (
    <form
      className="max-h-80 overflow-auto"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.some((x) => !Number.isFinite(x))) return;
        if (onDraw([v[0], v[1]], v.length > 2 ? [v[2], v[3]] : undefined)) setRow({ X1: "", Y1: "", X2: "", Y2: "" });
        (e.currentTarget.elements.namedItem("X1") as HTMLInputElement | null)?.focus();
      }}
    >
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-card">
          <tr>
            {["Member", "X1 (ft)", "Y1 (ft)", "X2 (ft)", "Y2 (ft)", "EL (ft)", ""].map((h) => (
              <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="bg-muted/50">
            <td className={cell}>
              <select
                className="rounded-md border border-border bg-card px-1.5 py-0.5"
                value={kind}
                aria-label="New member"
                onChange={(e) => setEd({ draw: e.target.value, section: "" })}
              >
                {DRAW_GROUPS.map(([g, kinds]) => (
                  <optgroup key={g} label={g}>
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {DRAW_LABEL[k]}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </td>
            {COLS.map((c, i) => (
              <td key={c} className={cell}>
                {i < cols.length ? (
                  <input
                    name={c}
                    aria-label={`New ${c}`}
                    className={`w-16 rounded-md border bg-card px-1.5 py-0.5 ${row[c].trim() && !Number.isFinite(v[i]) ? "border-red-600" : "border-border"}`}
                    value={row[c]}
                    onChange={(e) => setRow({ ...row, [c]: e.target.value })}
                  />
                ) : null}
              </td>
            ))}
            <td className={`${cell} text-muted-foreground`}>work level</td>
            <td className={cell}>
              <button
                type="submit"
                disabled={v.some((x) => !Number.isFinite(x))}
                className="rounded-md border border-border bg-card px-2 py-0.5 hover:bg-muted disabled:opacity-40"
              >
                Add (Enter)
              </button>
            </td>
          </tr>
          {rows.map((l) => {
            const at = new Map(coordinates(l).map(([name, value, to]) => [name, { value, to }]));
            return (
              <tr key={`${l.id}#${l.k}`} className={l.id === activeId ? "bg-blue-50" : ""}>
                <td className={cell}>
                  <button type="button" className="hover:underline" onClick={() => onSelect(l.id)}>
                    {l.m.mark}
                    {l.m.plan?.also?.length ? ` (${l.k + 1})` : ""}
                  </button>
                </td>
                {[...COLS, "EL"].map((c) => {
                  const x = at.get(c);
                  return (
                    <td key={c} className={cell}>
                      {x ? (
                        <Len
                          bare
                          label={`${l.m.mark} ${c}`}
                          value={x.value}
                          onChange={(n) => onEdit((p) => setLocation(p, l, ...x.to(n)))}
                        />
                      ) : null}
                    </td>
                  );
                })}
                <td className={cell}>
                  <button
                    type="button"
                    className="text-muted-foreground hover:underline"
                    title="Take this location off the model; the design and its sheet stay"
                    onClick={() => onEdit((p) => deleteGroup(p, [l]))}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </form>
  );
}
