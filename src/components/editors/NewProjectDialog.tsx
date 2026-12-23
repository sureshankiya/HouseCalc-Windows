/** New project: a name, then the grid and stories the user enters, or no model at all. */

import { useState } from "react";
import { applyOfficeDefaults, loadOffice, newProject, type Project } from "@/engine/project";
import { fmtFtIn } from "@/engine/core/fmt";
import { gridsFromSpacings, parseSpacings } from "@/lib/modelEdit";
import { storyLevels } from "@/lib/modelGroup";
import { inputCls } from "./fields";
import { btn, primary, Shell } from "./MarkdownDialog";

const FIELDS = [
  ["xs", "Bays along X (ft)", "3@14"],
  ["ys", "Bays along Y (ft)", "2@12"],
  ["heights", "Story heights, bottom up (ft)", "10 9"],
] as const;

/** bays in ft; undefined when the text is not a list of lengths over 1 ft */
const read = (t: string) => {
  try {
    const v = parseSpacings(t);
    return v.length && v.length <= 40 && v.every((x) => x > 1) ? v : undefined;
  } catch {
    return undefined;
  }
};

export function NewProjectDialog({
  onDone,
  onImport,
  onClose,
}: {
  /** grid: open the model, ready to draw */
  onDone: (p: Project, grid: boolean) => void;
  onImport: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [grid, setGrid] = useState(true);
  const [text, setText] = useState({ xs: "3@14", ys: "2@12", heights: "10 9" });
  const [xs, ys, heights] = [read(text.xs), read(text.ys), read(text.heights)];
  const ok = !grid || (xs && ys && heights);
  const lines = xs && ys ? gridsFromSpacings(xs, ys) : [];
  const [w, h] = [xs, ys].map((v) => (v ?? []).reduce((a, b) => a + b, 0));

  const create = () => {
    const p = applyOfficeDefaults(newProject(name.trim() || "New project"), loadOffice());
    const named = { ...p, info: { ...p.info, name: name.trim() || "New project" } };
    onDone(
      grid && heights
        ? {
            ...named,
            grids: lines,
            structures: [{ ...named.structures[0], levels: storyLevels(heights) }, ...named.structures.slice(1)],
          }
        : named,
      grid,
    );
  };

  return (
    <Shell title="New project" onClose={onClose}>
      <form
        className="space-y-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) create();
        }}
      >
        <label className="block space-y-1">
          <span className="font-medium">Project name</span>
          <input
            autoFocus
            className={inputCls}
            value={name}
            placeholder="e.g. Smith Residence addition"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-x-6 gap-y-2" role="radiogroup" aria-label="Start with">
          {(
            [
              [true, "Grid and stories, then draw the members"],
              [false, "Calculations only (no 3D model)"],
            ] as const
          ).map(([v, label]) => (
            <label key={label} className="flex items-center gap-1.5">
              <input type="radio" name="start" checked={grid === v} onChange={() => setGrid(v)} />
              {label}
            </label>
          ))}
        </div>
        {grid ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-3">
              {FIELDS.map(([k, label, eg]) => (
                <label key={k} className="block space-y-1">
                  <span className="font-medium">{label}</span>
                  <input
                    className={`${inputCls} ${read(text[k]) ? "" : "border-red-600"}`}
                    aria-invalid={!read(text[k])}
                    value={text[k]}
                    placeholder={eg}
                    onChange={(e) => setText({ ...text, [k]: e.target.value })}
                  />
                </label>
              ))}
              <p className="text-xs text-muted-foreground">
                Type the bays with spaces between them: 12 14 12, 3@14 for three equal bays, or 12&apos;-6&quot;.
              </p>
            </div>
            <figure className="flex flex-col items-center justify-center rounded-md border border-border bg-white p-2">
              {lines.length ? (
                <svg
                  viewBox={`${-0.16 * w - 5} ${-1.06 * h - 6} ${1.32 * w + 10} ${1.22 * h + 12}`}
                  className="h-44 w-full"
                  aria-label="Grid on plan"
                >
                  {lines.map((g) => (
                    <g key={g.name}>
                      <line
                        x1={g.x1}
                        x2={g.x2}
                        y1={-g.y1}
                        y2={-g.y2}
                        stroke="#64748b"
                        strokeWidth={1}
                        vectorEffect="non-scaling-stroke"
                        strokeDasharray="8 3 2 3"
                      />
                      <text
                        x={g.x1 === g.x2 ? g.x1 : g.x1 - 0.03 * w}
                        y={g.x1 === g.x2 ? -g.y2 - 0.02 * h : -g.y1}
                        fontSize={0.06 * Math.max(w, h)}
                        textAnchor={g.x1 === g.x2 ? "middle" : "end"}
                        dominantBaseline={g.x1 === g.x2 ? "auto" : "central"}
                      >
                        {g.name}
                      </text>
                    </g>
                  ))}
                </svg>
              ) : null}
              <figcaption className="text-xs text-muted-foreground">
                {xs && ys && heights
                  ? `${fmtFtIn(w)} × ${fmtFtIn(h)}, ${heights.length} ${heights.length === 1 ? "story" : "stories"}, ${fmtFtIn(heights.reduce((a, b) => a + b, 0))} high`
                  : "Enter the bays and story heights in feet."}
              </figcaption>
            </figure>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="mr-auto text-sm underline" onClick={onImport}>
            Import a STAAD.Pro or ETABS model instead…
          </button>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primary} disabled={!ok}>
            Create project
          </button>
        </div>
      </form>
    </Shell>
  );
}
