/**
 * Import a STAAD.Pro or ETABS model as HouseCalc members (src/lib/importModel.ts): choose the file, check
 * its load cases and sections, import it with its progress shown, then open the project it makes. The work is done in
 * the background, so that the window keeps answering and a big model can be stopped.
 */

import { useEffect, useMemo, useState } from "react";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { applyOfficeDefaults, loadOffice, newProject, type Project } from "@/engine/project";
import { Background } from "@/lib/background";
import type { FrameFile, importFrame, ImportOptions } from "@/lib/importModel";
import { ProgressLog, useProgress } from "../shell/AnalysisWindow";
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
  as: f.sections.map((s) => (s.material === "other" ? "steel" : s.material)),
  marks: "typical",
});

type Made = ReturnType<typeof importFrame>;

export function ImportDialog({ onDone, onClose }: { onDone: (p: Project, text: string) => void; onClose: () => void }) {
  const [file, setFile] = useState<{ name: string; f?: FrameFile; error?: string }>();
  const [opt, setOpt] = useState<ImportOptions>();
  /** what is being done; undefined: waiting for the user */
  const [busy, setBusy] = useState<"read" | "import">();
  const [made, setMade] = useState<{ r?: Made; error?: string }>();
  const { lines, say, reset } = useProgress();
  const [bg] = useState(() => new Background());
  useEffect(() => () => bg.stop(), [bg]);
  const f = file?.f;
  const r = made?.r;
  const change = (o: ImportOptions) => {
    setOpt(o);
    setMade(undefined);
  };

  const read = async (x: File) => {
    reset();
    setMade(undefined);
    setFile({ name: x.name });
    setBusy("read");
    try {
      say(`Reading ${x.name}`);
      const m = await bg.run("read", { text: await x.text() }, say);
      say(`${m.program} model: ${m.joints.length} joints, ${m.bars.length} members, ${m.cases.length} load cases`);
      setFile({ name: x.name, f: m });
      setOpt(start(m));
    } catch (e) {
      setFile({ name: x.name, error: (e as Error).message });
    }
    setBusy(undefined);
  };

  const make = async () => {
    if (!f || !opt) return;
    reset();
    setMade(undefined);
    setBusy("import");
    try {
      const p = applyOfficeDefaults(newProject(f.title), loadOffice());
      const r = await bg.run("import", { p: { ...p, info: { ...p.info, name: f.title } }, f, o: opt }, say);
      say(`Import finished: ${r.count.beams + r.count.columns + r.count.walls} members in ${r.count.marks} marks`);
      setMade({ r });
    } catch (e) {
      setMade({ error: (e as Error).message });
    }
    setBusy(undefined);
  };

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
      {!file ? (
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
          {file.error === "Stopped" ? "Stopped." : `Could not read ${file.name}: ${file.error}`}
        </p>
      ) : null}
      {file ? <ProgressLog lines={lines} running={!!busy} /> : null}
      {f && opt ? (
        <>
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
                            change({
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
                            change({
                              ...opt,
                              as: opt.as.map((t, k) => (k === i ? (e.target.value as (typeof opt.as)[number]) : t)),
                            })
                          }
                        >
                          <option value="wood">Wood</option>
                          <option value="steel">Steel</option>
                          <option value="concrete">Concrete</option>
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
                  onChange={() => change({ ...opt, marks: k })}
                />
                {label}
              </label>
            ))}
          </fieldset>
          {made?.error ? (
            <p role="alert" className="text-sm font-semibold text-red-700">
              {made.error === "Stopped" ? "Import stopped." : made.error}
            </p>
          ) : null}
          {r ? (
            <div className="max-h-60 space-y-1 overflow-auto border border-border bg-white p-3 text-xs">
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
        </>
      ) : null}
      <div className="flex justify-end gap-2">
        {busy ? (
          <button type="button" className={btn} onClick={() => bg.stop()}>
            Abort
          </button>
        ) : (
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
        )}
        {r ? (
          <button
            type="button"
            className={primary}
            onClick={() =>
              onDone(
                r.project,
                `${file!.name} imported: ${r.count.beams} beams and ${r.count.columns} columns. Save the project to keep it.`,
              )
            }
          >
            Open model
          </button>
        ) : f ? (
          <button type="button" className={primary} disabled={!!busy} onClick={() => void make()}>
            Import
          </button>
        ) : null}
      </div>
    </Shell>
  );
}
