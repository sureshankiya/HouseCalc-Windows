/** Grid lines and stories as tables, one row each: renamed, moved, added and removed on their own. */

import { useState } from "react";
import type { Project, SectionLine } from "@/engine/project/schema";
import { levelRows, parseLength, setLevelElevation } from "@/lib/modelEdit";
import {
  addGrid,
  gridAt,
  gradeOf,
  gridAxis,
  insertStory,
  moveGrid,
  moveLevel,
  removeGrid,
  renameGrid,
  setStoryHeight,
  withSections,
} from "@/lib/modelSetup";
import { Len } from "./ModelEditor";

type Edit = (fn: (p: Project) => Project) => boolean;
const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";
const inp = "rounded-md border border-border bg-card px-1.5 py-0.5 text-xs";
const cell = "px-2 py-0.5";

/** a name, taken on Enter or on leaving the field */
function Name({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState<string>();
  return (
    <input
      aria-label={label}
      className={`${inp} w-28`}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const v = text?.trim();
        if (v && v !== value) onChange(v);
        setText(undefined);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(undefined);
      }}
    />
  );
}

const Remove = ({ title, disabled, onClick }: { title: string; disabled?: boolean; onClick: () => void }) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    disabled={disabled}
    onClick={onClick}
    className="text-muted-foreground hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
  >
    ✕
  </button>
);

const Carry = ({ on, set, what }: { on: boolean; set: (v: boolean) => void; what: string }) => (
  <label className="flex items-center gap-1">
    <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> {what}
  </label>
);

export function GridTable({ project, onEdit }: { project: Project; onEdit: Edit }) {
  const [carry, setCarry] = useState(true);
  const [add, setAdd] = useState({ axis: "X" as "X" | "Y", name: "", at: "" });
  const all = (project.grids ?? []).map((g, i) => ({ g, i, axis: gridAxis(g) }));
  const table = (axis: "X" | "Y") => (
    <table className="border-collapse self-start">
      <thead>
        <tr className="text-left">
          <th className={cell}>Grid</th>
          <th className={cell}>{axis} (ft)</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {all
          .filter((r) => r.axis === axis)
          .sort((a, b) => gridAt(a.g) - gridAt(b.g))
          .map(({ g, i }) => (
            <tr key={i}>
              <td className={cell}>
                <Name
                  label={`Grid ${g.name} name`}
                  value={g.name}
                  onChange={(v) => onEdit((p) => renameGrid(p, i, v))}
                />
              </td>
              <td className={cell}>
                <Len
                  bare
                  label={`Grid ${g.name} ${axis}`}
                  value={gridAt(g)}
                  onChange={(v) => onEdit((p) => moveGrid(p, i, v, carry))}
                />
              </td>
              <td className={cell}>
                <Remove
                  title={`Remove grid ${g.name} (members stay)`}
                  onClick={() => onEdit((p) => removeGrid(p, i))}
                />
              </td>
            </tr>
          ))}
      </tbody>
    </table>
  );
  return (
    <div className="mt-2 space-y-1">
      <div className="flex flex-wrap gap-6">
        {table("X")}
        {table("Y")}
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (onEdit((p) => addGrid(p, add.axis, parseLength(add.at), add.name))) setAdd({ ...add, name: "", at: "" });
        }}
      >
        <select
          className={inp}
          aria-label="Direction of the new grid line"
          value={add.axis}
          onChange={(e) => setAdd({ ...add, axis: e.target.value as "X" | "Y" })}
        >
          <option value="X">At X =</option>
          <option value="Y">At Y =</option>
        </select>
        <input
          className={`${inp} w-20`}
          placeholder={`20 or 20'-6"`}
          aria-label="Place of the new grid line"
          value={add.at}
          onChange={(e) => setAdd({ ...add, at: e.target.value })}
        />
        <input
          className={`${inp} w-20`}
          placeholder="Name"
          aria-label="Name of the new grid line"
          value={add.name}
          onChange={(e) => setAdd({ ...add, name: e.target.value })}
        />
        <button
          type="submit"
          className={btn}
          disabled={!add.name.trim() || !add.at.trim() || !Number.isFinite(parseLength(add.at))}
        >
          Add grid line
        </button>
        <Carry on={carry} set={setCarry} what="What is drawn on a line moves with it" />
      </form>
    </div>
  );
}

/** the building sections: where each is cut, which way it looks, and the finish grade drawn on it */
export function SectionTable({
  project,
  datums,
  onEdit,
}: {
  project: Project;
  datums: { id: string; z: number }[];
  onEdit: Edit;
}) {
  const all = project.sections ?? [];
  const floor = Math.min(...levelRows(project, datums).map((r) => r.z));
  const known = gradeOf(project, floor);
  const set = (i: number, to: Partial<SectionLine>) =>
    onEdit((p) =>
      withSections(
        p,
        (p.sections ?? []).map((s, k) => (k === i ? { ...s, ...to } : s)),
      ),
    );
  if (!all.length)
    return <p className="mt-2 text-muted-foreground">Building sections: none yet. Draw one with Section line.</p>;
  return (
    <table className="mt-2 border-collapse">
      <thead>
        <tr className="text-left">
          <th className={cell}>Building section</th>
          {["X1 (ft)", "Y1 (ft)", "X2 (ft)", "Y2 (ft)"].map((h) => (
            <th key={h} className={cell}>
              {h}
            </th>
          ))}
          <th className={cell}>Finish grade EL (ft)</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {all.map((s, i) => (
          <tr key={i}>
            <td className={cell}>
              <Name label={`Section ${s.name} name`} value={s.name} onChange={(name) => set(i, { name })} />
            </td>
            {(["x1", "y1", "x2", "y2"] as const).map((k) => (
              <td key={k} className={cell}>
                <Len
                  bare
                  label={`Section ${s.name} ${k.toUpperCase()}`}
                  value={s[k]}
                  onChange={(v) => set(i, { [k]: v })}
                />
              </td>
            ))}
            <td className={cell}>
              {s.grade === undefined ? (
                <span className="text-muted-foreground">
                  {known === undefined ? "not drawn" : `${Math.round(known * 1000) / 1000} (from the footing depth)`}{" "}
                  <button type="button" className="underline" onClick={() => set(i, { grade: known ?? floor })}>
                    set
                  </button>
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <Len
                    bare
                    label={`Section ${s.name} finish grade`}
                    value={s.grade}
                    onChange={(grade) => set(i, { grade })}
                  />
                  <button
                    type="button"
                    className="text-muted-foreground underline"
                    onClick={() => set(i, { grade: undefined })}
                  >
                    take from the model
                  </button>
                </span>
              )}
            </td>
            <td className={cell}>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  className={btn}
                  title="Look the other way"
                  onClick={() => set(i, { x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 })}
                >
                  Turn
                </button>
                <Remove
                  title={`Remove section ${s.name}`}
                  onClick={() =>
                    onEdit((p) =>
                      withSections(
                        p,
                        (p.sections ?? []).filter((_, k) => k !== i),
                      ),
                    )
                  }
                />
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function StoryTable({
  project,
  datums,
  levelId,
  onEdit,
}: {
  project: Project;
  datums: { id: string; z: number }[];
  /** the work level: a new story goes on top of it, unless another is chosen */
  levelId: string;
  onEdit: Edit;
}) {
  const [carry, setCarry] = useState(true);
  const [add, setAdd] = useState<{ on?: string; name: string; height: string }>({ name: "", height: "9" });
  const rows = levelRows(project, datums);
  const on = rows.find((r) => r.id === (add.on ?? levelId))?.id ?? rows[0]?.id;
  const count = (id: string) => project.members.filter((m) => m.levelId === id).length;
  const levels = (fn: (l: Project["structures"][number]["levels"]) => Project["structures"][number]["levels"]) =>
    onEdit((p) => ({ ...p, structures: p.structures.map((s) => ({ ...s, levels: fn(s.levels) })) }));
  return (
    <div className="mt-2 space-y-1">
      <table className="border-collapse">
        <thead>
          <tr className="text-left">
            <th className={cell}>Level</th>
            <th className={cell}>Datum EL (ft): walls and posts stand on it</th>
            <th className={cell}>Story height (ft)</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {[...rows].reverse().map((r) => {
            const top = !rows.some((o) => o.structureId === r.structureId && o.z > r.z);
            const only = rows.filter((o) => o.structureId === r.structureId).length === 1;
            const n = count(r.id);
            return (
              <tr key={r.id}>
                <td className={cell}>
                  <Name
                    label={`${r.name} name`}
                    value={r.name}
                    onChange={(name) => levels((ls) => ls.map((l) => (l.id === r.id ? { ...l, name } : l)))}
                  />
                </td>
                <td className={cell}>
                  <span className="flex items-center gap-2">
                    <Len
                      bare
                      label={`${r.name} datum`}
                      value={r.z}
                      onChange={(v) =>
                        onEdit((p) => (carry ? moveLevel(p, r.id, v, datums) : setLevelElevation(p, r.id, v)))
                      }
                    />
                    {r.set ? (
                      <button
                        type="button"
                        className="text-muted-foreground underline"
                        onClick={() => onEdit((p) => setLevelElevation(p, r.id, undefined))}
                      >
                        take from the model
                      </button>
                    ) : (
                      <span className="text-muted-foreground">(from the model)</span>
                    )}
                  </span>
                </td>
                <td className={cell}>
                  {top ? (
                    <span className="text-muted-foreground">top</span>
                  ) : (
                    <Len
                      bare
                      label={`${r.name} story height`}
                      value={r.height}
                      onChange={(v) => onEdit((p) => setStoryHeight(p, r.id, v, datums, carry))}
                    />
                  )}
                </td>
                <td className={cell}>
                  <Remove
                    title={
                      only
                        ? "A structure keeps at least one level"
                        : n
                          ? `${n} member${n > 1 ? "s are" : " is"} on ${r.name}: move or delete ${n > 1 ? "them" : "it"} first`
                          : `Remove level ${r.name}`
                    }
                    disabled={only || n > 0}
                    onClick={() => levels((ls) => ls.filter((l) => l.id !== r.id))}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (onEdit((p) => insertStory(p, on, add.name, parseLength(add.height), datums)))
            setAdd({ ...add, name: "" });
        }}
      >
        <input
          className={`${inp} w-36`}
          placeholder="New level name"
          aria-label="New level name"
          value={add.name}
          onChange={(e) => setAdd({ ...add, name: e.target.value })}
        />
        <label className="flex items-center gap-1">
          on a story over
          <select
            className={inp}
            aria-label="Level under the new story"
            value={on}
            onChange={(e) => setAdd({ ...add, on: e.target.value })}
          >
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          Height (ft)
          <input
            className={`${inp} w-16`}
            value={add.height}
            onChange={(e) => setAdd({ ...add, height: e.target.value })}
          />
        </label>
        <button type="submit" className={btn} disabled={!add.name.trim() || !(parseLength(add.height) > 0)}>
          Insert story
        </button>
        <Carry on={carry} set={setCarry} what="What is on a level moves with it" />
      </form>
    </div>
  );
}
