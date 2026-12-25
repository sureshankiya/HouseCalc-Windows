/** Assign to the selected members, as in STAAD.Pro and ETABS: a section, line / point / area loads. */

import { useMemo, useState } from "react";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { FLOORS } from "@/lib/kinds";
import { sectionOptions } from "@/lib/autosize";
import { assignLoad, assignSection, clearLoads, LOAD_KINDS, type LoadInput } from "@/lib/modelDraw";
import { parseLength } from "@/lib/modelEdit";
import { matchMembers } from "@/lib/modelGroup";

const field = "min-w-0 rounded-md border border-border bg-card px-2 py-1 text-xs";
const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-40";

/** standard sections for a kind of member, by material; `like`: also the section and loads of a mark */
export function SectionSelect({
  project,
  of,
  value,
  onChange,
  like,
}: {
  project: Project;
  of: MemberSpec;
  value: string;
  onChange: (label: string) => void;
  like?: boolean;
}) {
  const groups = useMemo(() => {
    const g = new Map<string, string[]>();
    for (const o of sectionOptions(of)) g.set(o.group, [...(g.get(o.group) ?? []), o.label]);
    return [...g];
    // the sections depend on the kind of member only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of.kind, of.kind === "footing" && of.type]);
  const alike = like
    ? project.members.filter(
        (m) => m.kind === of.kind && (m.kind !== "footing" || of.kind !== "footing" || m.type === of.type),
      )
    : [];
  return (
    <select
      className={`${field} ${like ? "w-40 shrink-0" : ""}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Section"
    >
      <option value="">{like ? "Section: template" : "Section…"}</option>
      {alike.length ? (
        <optgroup label="Section and loads of">
          {alike.map((m) => (
            <option key={m.id} value={`like:${m.id}`}>
              As {m.mark}
            </option>
          ))}
        </optgroup>
      ) : null}
      {groups.map(([g, labels]) => (
        <optgroup key={g} label={g}>
          {labels.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function AssignPanel({
  project,
  main,
  ids,
  onEdit,
}: {
  project: Project;
  /** the member selected first */
  main: MemberSpec;
  ids: string[];
  onEdit: (fn: (p: Project) => Project) => boolean;
}) {
  const kinds = (["line", "point", "area"] as const).filter((k) =>
    project.members.some((m) => ids.includes(m.id) && LOAD_KINDS[k].has(m.kind)),
  );
  const [section, setSection] = useState("");
  const [kind, setKind] = useState<LoadInput["kind"]>(kinds[0] ?? "line");
  const [type, setType] = useState<LoadType>("D");
  const [v, setV] = useState({ w: "", x1: "", x2: "", dead: "", live: "", trib: "" });
  const [note, setNote] = useState("");
  const own = FLOORS.has(main.kind);

  const run = (what: string, fn: (p: Project) => { project: Project; n: number }) => {
    let n = 0;
    onEdit((p) => {
      const r = fn(p);
      n = r.n;
      return r.project;
    });
    setNote(n ? `${what}: ${n} mark${n === 1 ? "" : "s"}.` : `${what}: no selected member can take it.`);
  };
  const add = () => {
    const num = (t: string) => (t.trim() ? parseLength(t) : undefined);
    const [w, x1, x2, trib] = [num(v.w), num(v.x1), num(v.x2), num(v.trib)];
    const [dead, live] = [num(v.dead) ?? 0, num(v.live) ?? 0];
    if ([w, x1, x2, trib, dead, live].some(Number.isNaN)) return setNote("Enter numbers: 12.5, 12'-6\" or 25 / 2.");
    if (kind === "area") {
      if (!own && !(trib && trib > 0)) return setNote("Enter the tributary width.");
      return run("Area load assigned", (p) => assignLoad(p, ids, { kind, dead, live, trib }));
    }
    if (!w) return setNote("Enter the load.");
    run(`${kind === "line" ? "Line" : "Point"} load assigned`, (p) =>
      assignLoad(p, ids, kind === "line" ? { kind, type, w, x1, x2 } : { kind, type, P: w, x: x1 }),
    );
  };
  const input = (k: keyof typeof v, label: string, placeholder = "") => (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5">
      {label}
      <input
        className={field}
        value={v[k]}
        placeholder={placeholder}
        onChange={(e) => setV({ ...v, [k]: e.target.value })}
      />
    </label>
  );
  const typical = project.members.filter((m) => ids.includes(m.id) && m.plan?.also?.length).map((m) => m.mark);

  return (
    <div className="flex flex-col gap-2 whitespace-normal">
      <div className="flex gap-1.5">
        <span className="flex min-w-0 flex-1 [&>select]:w-full">
          <SectionSelect project={project} of={main} value={section} onChange={setSection} />
        </span>
        <button
          type="button"
          className={btn}
          disabled={!section}
          onClick={() => run(`${section} assigned`, (p) => assignSection(p, ids, section))}
        >
          Assign section
        </button>
      </div>
      {ids.length > 1 ? (
        <div className="flex gap-1.5">
          {(["section", "loads"] as const).map((w) => (
            <button
              key={w}
              type="button"
              className={btn}
              onClick={() =>
                run(`${w === "section" ? "Section" : "Loads"} of ${main.mark} given`, (p) =>
                  matchMembers(p, main.id, ids, w),
                )
              }
            >
              Match {w} to {main.mark}
            </button>
          ))}
        </div>
      ) : null}
      {kinds.length ? (
        <form
          className="flex flex-col gap-2 border-t border-border pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <div className="flex gap-1.5">
            <select
              className={`${field} flex-1`}
              value={kind}
              aria-label="Load"
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {{ line: "Line load (plf)", point: "Point load (lb)", area: "Area load (psf)" }[k]}
                </option>
              ))}
            </select>
            {kind !== "area" ? (
              <select
                className={field}
                value={type}
                aria-label="Load type"
                onChange={(e) => setType(e.target.value as LoadType)}
              >
                {LOAD_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="flex gap-1.5">
            {kind === "area" ? (
              <>
                {input("dead", "Dead (psf)", "0")}
                {input("live", "Live (psf)", "0")}
                {own ? null : input("trib", "Trib. (ft)")}
              </>
            ) : kind === "line" ? (
              <>
                {input("w", "w (plf)")}
                {input("x1", "from x (ft)", "start")}
                {input("x2", "to x (ft)", "end")}
              </>
            ) : (
              <>
                {input("w", "P (lb)")}
                {input("x1", "at x (ft)", "midspan")}
              </>
            )}
          </div>
          <div className="flex gap-1.5">
            <button type="submit" className={btn}>
              Assign load
            </button>
            <button
              type="button"
              className={btn}
              title="Line, point and tributary loads entered on the members; loads carried from other members stay"
              onClick={() => run("Loads cleared", (p) => clearLoads(p, ids))}
            >
              Clear loads
            </button>
          </div>
        </form>
      ) : null}
      {typical.length ? (
        <span className="text-muted-foreground">Every location of {typical.join(", ")} takes it (one design).</span>
      ) : null}
      <span role="status">{note}</span>
    </div>
  );
}
