/**
 * Import a STAAD.Pro or ETABS model as HouseCalc members (src/lib/importModel.ts): choose the file, check
 * its load cases and sections, see what will be made and what is left out, then create the project.
 */

import { useDeferredValue, useMemo, useState } from "react";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { applyOfficeDefaults, loadOffice, newProject, type Project } from "@/engine/project";
import { isEtabs, parseEtabs } from "@/lib/etabs";
import { importFrame, staadFrame, type FrameFile, type ImportOptions } from "@/lib/importModel";
import { parseStaad } from "@/lib/interop";
import { btn, primary, Shell } from "./MarkdownDialog";

const TYPE: Record<LoadType, string> = {
  D: "Dead",
  L: "Floor live",
  Lr: "Roof live",
  S: "Snow",
  W: "Wind",
  E: "Seismic",
};
const th = "border-b border-border px-2 py-1 text-left text-xs font-semibold";
const td = "border-b border-border/50 px-2 py-1";
const pick = "rounded border border-border bg-card px-2 py-1 text-xs";

const start = (f: FrameFile): ImportOptions => ({
  types: f.cases.map((c) => c.type),
  as: f.sections.map((s) => (s.material === "wood" ? "wood" : s.material === "concrete" ? "skip" : "steel")),
  marks: "typical",
});

export function ImportDialog({ onDone, onClose }: { onDone: (p: Project, text: string) => void; onClose: () => void }) {
  const [file, setFile] = useState<{ name: string; f?: FrameFile; error?: string }>();
  const [opt, setOpt] = useState<ImportOptions>();
  const f = file?.f;

  const read = async (x: File) => {
    try {
      const text = await x.text();
      const m = isEtabs(text) ? parseEtabs(text) : staadFrame(parseStaad(text));
      setFile({ name: x.name, f: m });
      setOpt(start(m));
    } catch (e) {
      setFile({ name: x.name, error: e instanceof Error ? e.message : String(e) });
    }
  };

  // big models take a second or two: keep the choices responsive while the preview follows
  const given = useDeferredValue(opt);
  const made = useMemo(() => {
    if (!f || !given || given.as.length !== f.sections.length || given.types.length !== f.cases.length)
      return undefined;
    try {
      const p = applyOfficeDefaults(newProject(f.title), loadOffice());
      return { r: importFrame({ ...p, info: { ...p.info, name: f.title } }, f, given) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [f, given]);
  const r = made?.r;
  const uses = useMemo(() => {
    const n = new Map<number, number>();
    for (const b of f?.bars ?? []) n.set(b.sec, (n.get(b.sec) ?? 0) + 1);
    return n;
  }, [f]);

  return (
    <Shell title="Import a STAAD.Pro or ETABS model" onClose={onClose}>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className={`${f ? btn : primary} cursor-pointer`}>
          {f ? "Choose another file…" : "Choose model file…"}
          <input
            type="file"
            accept=".std,.e2k,.$et,.txt"
            className="sr-only"
            onChange={(e) => {
              const x = e.target.files?.[0];
              e.target.value = "";
              if (x) void read(x);
            }}
          />
        </label>
        {file ? <b>{file.name}</b> : null}
      </div>
      {!f ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            <b>STAAD.Pro</b>: the model file itself (.std).
          </li>
          <li>
            <b>ETABS</b>: File › Export › ETABS .e2k Text File. The .$et file next to the model (.edb) also works.
          </li>
          <li>The beams, columns, sections, levels, grids and vertical loads become a new HouseCalc project.</li>
        </ul>
      ) : null}
      {file?.error ? (
        <p role="alert" className="text-sm font-semibold text-red-700">
          Could not read {file.name}: {file.error}
        </p>
      ) : null}
      {f && opt ? (
        <>
          <p className="text-sm">
            {f.program} model “{f.title}”: {f.joints.length} joints, {f.bars.length} members
            {f.walls.length ? `, ${f.walls.length} wall panels` : ""}, {f.cases.length} load cases.
          </p>
          <div className="grid gap-4 md:grid-cols-[2fr_3fr]">
            <div>
              <h3 className="mb-1 text-sm font-semibold">Load cases</h3>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th className={th}>In the file</th>
                    <th className={th}>Load type</th>
                  </tr>
                </thead>
                <tbody>
                  {f.cases.map((c, i) => (
                    <tr key={i}>
                      <td className={td}>{c.name}</td>
                      <td className={td}>
                        <select
                          aria-label={`Load type of ${c.name}`}
                          className={pick}
                          value={opt.types[i] ?? ""}
                          onChange={(e) =>
                            setOpt({
                              ...opt,
                              types: opt.types.map((t, k) => (k === i ? (e.target.value as LoadType) || undefined : t)),
                            })
                          }
                        >
                          {LOAD_TYPES.map((t) => (
                            <option key={t} value={t}>
                              {TYPE[t]}
                            </option>
                          ))}
                          <option value="">Leave out</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h3 className="mb-1 text-sm font-semibold">Sections</h3>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th className={th}>In the file</th>
                    <th className={th}>Members</th>
                    <th className={th}>Design as</th>
                  </tr>
                </thead>
                <tbody>
                  {f.sections.map((s, i) => (
                    <tr key={i}>
                      <td className={td}>
                        {s.name}
                        {s.steel && s.steel.toUpperCase() !== s.name.toUpperCase() ? ` (${s.steel})` : ""}
                      </td>
                      <td className={td}>{uses.get(i) ?? 0}</td>
                      <td className={td}>
                        <select
                          aria-label={`Design ${s.name} as`}
                          className={pick}
                          value={opt.as[i]}
                          onChange={(e) =>
                            setOpt({
                              ...opt,
                              as: opt.as.map((t, k) => (k === i ? (e.target.value as (typeof opt.as)[number]) : t)),
                            })
                          }
                        >
                          <option value="wood">Wood</option>
                          <option value="steel">Steel</option>
                          <option value="skip">Leave out</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <fieldset className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <legend className="mb-1 font-semibold">Member marks</legend>
            {(
              [
                ["typical", "Same mark for members alike in size, spans and loads"],
                ["own", "A mark for every member"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="marks"
                  checked={opt.marks === k}
                  onChange={() => setOpt({ ...opt, marks: k })}
                />
                {label}
              </label>
            ))}
          </fieldset>
          {made?.error ? (
            <p role="alert" className="text-sm font-semibold text-red-700">
              {made.error}
            </p>
          ) : null}
          {r ? (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p className="font-semibold">
                New project: {r.count.beams} beams, {r.count.columns} columns
                {r.count.walls ? `, ${r.count.walls} walls` : ""} in {r.count.marks} marks
              </p>
              <ul className="list-disc space-y-0.5 pl-5">
                {r.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className={primary}
              disabled={!r || given !== opt}
              onClick={() =>
                r &&
                onDone(
                  r.project,
                  `${file!.name} imported: ${r.count.beams} beams and ${r.count.columns} columns. Save the project to keep it.`,
                )
              }
            >
              Create project
            </button>
          </div>
        </>
      ) : null}
    </Shell>
  );
}
