/**
 * Exchange with other analysis programs (src/lib/interop.ts):
 *  - export the 3D frame to STAAD.Pro, ETABS, SAP2000 or CSV;
 *  - import their results and compare them with the frame here;
 *  - open a STAAD.Pro model, solve it with the HouseCalc frame solver and compare it with its own output.
 */

import { useState } from "react";
import { fmt } from "@/engine/core/fmt";
import { saveFile, saveMessage } from "@/lib/download";
import { exchangeFile, type ExchangeFormat, type FrameLevel } from "@/lib/etabs";
import {
  compareResults,
  jointNoOf,
  memberNoOf,
  parseResults,
  readStaad,
  type Exchange,
  type ImportedResults,
  type StaadModel,
} from "@/lib/interop";

const btn = "rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted";
const cell = "border-b border-border/50 px-2 py-0.5 text-right";
const th = "border-b border-border px-2 py-1 text-right font-semibold";

function Exports({
  x,
  title,
  levels,
  onNote,
}: {
  x: Exchange;
  title: string;
  levels: FrameLevel[];
  onNote: (s: string) => void;
}) {
  const save = (k: ExchangeFormat) => {
    const { name, text } = exchangeFile(k, x, title, levels);
    saveFile(name, text, "text/plain").then((o) => onNote(saveMessage(name, o).text));
  };
  return (
    [
      ["std", "STAAD.Pro (.std)"],
      ["e2k", "ETABS (.e2k)"],
      ["s2k", "SAP2000 (.s2k)"],
      ["csv", "CSV (model + results)"],
    ] as const
  ).map(([k, label]) => (
    <button key={k} type="button" className={btn} onClick={() => save(k)}>
      {label}
    </button>
  ));
}

function FilePick({
  label,
  accept,
  onText,
}: {
  label: string;
  accept: string;
  onText: (t: string, name: string) => void;
}) {
  return (
    <label className={`${btn} cursor-pointer`}>
      {label}
      <input
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) f.text().then((t) => onText(t, f.name));
        }}
      />
    </label>
  );
}

const pctDiff = (ours: number, theirs: number, ref: number) =>
  ref > 0 ? `${fmt((100 * (theirs - ours)) / ref, 2)}%` : "—";

const FORCES = ["Axial (kip)", "Shear (kip)", "Moment (kip-ft)"];

function Comparison({ x, imp, name }: { x: Exchange; imp: ImportedResults; name: string }) {
  const c = compareResults(x, imp);
  const refR = Math.max(0, ...c.reactions.map((r) => Math.abs(r.ours)));
  const refD = Math.max(0, ...c.disp.map((r) => Math.abs(r.ours)));
  const big = (v: number) => (v > 1 ? "font-semibold" : "");
  const rows = c.reactions.filter((r) => Math.abs(r.ours) > 1 || Math.abs(r.theirs) > 1);
  return (
    <div className="space-y-2 text-xs">
      <p>
        <b>{name}</b> ({imp.source}): {imp.reactions.length} reactions, {imp.disp.length} displacements,{" "}
        {imp.ends.length} member ends matched to the model. Largest difference: reactions {fmt(c.maxDiff.reactions, 2)}
        %, vertical displacements {fmt(c.maxDiff.disp, 2)}%, member forces {fmt(c.maxDiff.ends, 2)}% (of the largest
        HouseCalc value; over 1% in bold).
      </p>
      {imp.warnings.map((w) => (
        <p key={w} className="font-semibold">
          {w}
        </p>
      ))}
      {c.sums.length ? (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {["Case", "Σ vertical reactions, HouseCalc (lb)", "Imported (lb)", "Difference"].map((h) => (
                <th key={h} className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.sums.map((s) => (
              <tr key={s.case}>
                <td className={`${cell} text-left`}>{s.case}</td>
                <td className={cell}>{fmt(s.ours, 0)}</td>
                <td className={cell}>{fmt(s.theirs, 0)}</td>
                <td className={cell}>{pctDiff(s.ours, s.theirs, Math.abs(s.ours))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {rows.length ? (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {["Joint", "Case", "Vertical reaction, HouseCalc (lb)", "Imported (lb)", "Difference"].map((h) => (
                <th key={h} className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const d = refR > 0 ? (100 * Math.abs(r.theirs - r.ours)) / refR : 0;
              return (
                <tr key={i} className={big(d)}>
                  <td className={cell}>{jointNoOf(x, r.node)}</td>
                  <td className={`${cell} text-left`}>{r.case}</td>
                  <td className={cell}>{fmt(r.ours, 1)}</td>
                  <td className={cell}>{fmt(r.theirs, 1)}</td>
                  <td className={cell}>{pctDiff(r.ours, r.theirs, refR)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {c.disp.length ? (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {["Joint", "Case", "Vertical displacement, HouseCalc (in)", "Imported (in)", "Difference"].map((h) => (
                <th key={h} className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.disp
              .filter((r) => Math.abs(r.ours) > 1e-4 || Math.abs(r.theirs) > 1e-4)
              .map((r, i) => {
                const d = refD > 0 ? (100 * Math.abs(r.theirs - r.ours)) / refD : 0;
                return (
                  <tr key={i} className={big(d)}>
                    <td className={cell}>{jointNoOf(x, r.node)}</td>
                    <td className={`${cell} text-left`}>{r.case}</td>
                    <td className={cell}>{fmt(r.ours, 4)}</td>
                    <td className={cell}>{fmt(r.theirs, 4)}</td>
                    <td className={cell}>{pctDiff(r.ours, r.theirs, refD)}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      ) : null}
      {c.ends.length ? (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {["Member", "Joint", "Case", ...FORCES.flatMap((h) => [`${h}, HouseCalc`, "Imported"])].map((h, i) => (
                <th key={i} className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.ends.map((r, i) => {
              const e = x.model.els[r.el];
              return (
                <tr key={i}>
                  <td className={cell}>{memberNoOf(x, r.el)}</td>
                  <td className={cell}>{jointNoOf(x, r.end ? e.j : e.i)}</td>
                  <td className={`${cell} text-left`}>{r.case}</td>
                  {r.ours.flatMap((v, k) => [
                    <td key={`o${k}`} className={cell}>
                      {fmt(v / 1000, 2)}
                    </td>,
                    <td
                      key={`t${k}`}
                      className={`${cell} ${big((100 * Math.abs(r.theirs[k] - v)) / (c.endRef[k] || 1))}`}
                    >
                      {fmt(r.theirs[k] / 1000, 2)}
                    </td>,
                  ])}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

/** a model and the results imported for it */
function Compared({
  x,
  title,
  levels,
  onNote,
}: {
  x: Exchange;
  title: string;
  levels: FrameLevel[];
  onNote: (s: string) => void;
}) {
  const [imp, setImp] = useState<{ r: ImportedResults; name: string }>();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold">Export</span>
        <Exports x={x} title={title} levels={levels} onNote={onNote} />
        <span className="font-semibold">Compare</span>
        <FilePick
          label="Import results (.anl, .csv, .txt)…"
          accept=".anl,.out,.csv,.txt,.tsv"
          onText={(t, name) => setImp({ r: parseResults(t, x), name })}
        />
        {imp ? (
          <button type="button" className={btn} onClick={() => setImp(undefined)}>
            Clear
          </button>
        ) : null}
      </div>
      {imp ? <Comparison x={x} imp={imp.r} name={imp.name} /> : null}
    </div>
  );
}

export function ExchangePanel({ frame, title, levels }: { frame: Exchange; title: string; levels: FrameLevel[] }) {
  const [note, setNote] = useState("");
  const [staad, setStaad] = useState<{ m?: StaadModel; error?: string; name: string }>();
  return (
    <div className="space-y-3 text-xs">
      <Compared x={frame} title={title} levels={levels} onNote={setNote} />
      <p className="text-muted-foreground">
        STAAD.Pro: run the .std file (global Y up; load cases 1..n, combinations 101.., strength combinations 201..) and
        import its output file (.anl): reactions, displacements and member end forces are compared. SAP2000: import the
        .s2k file (lb-in), run it and export the Joint Reactions / Joint Displacements tables to CSV, then import them
        here. Joints and cases are matched by the numbers and names of the export; STAAD.Pro or SAP2000 tables copied to
        a CSV / TXT file also work. ETABS: File › Import › ETABS .e2k Text File. To turn a STAAD.Pro or ETABS model into
        HouseCalc members, use Import model on the Home tab.
      </p>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
        <span className="font-semibold">Check a STAAD.Pro model</span>
        <FilePick
          label="Solve a STAAD.Pro file (.std)…"
          accept=".std,.txt"
          onText={(t, name) => {
            try {
              setStaad({ m: readStaad(t), name });
            } catch (e) {
              setStaad({ error: e instanceof Error ? e.message : String(e), name });
            }
          }}
        />
        <span className="text-muted-foreground">
          Solved with the HouseCalc frame solver; export it to SAP2000 or compare it with its STAAD.Pro output.
        </span>
      </div>
      {staad?.error ? (
        <p className="font-semibold">
          {staad.name}: {staad.error}
        </p>
      ) : null}
      {staad?.m ? (
        <div className="space-y-2 rounded-md border border-border p-2">
          <p>
            <b>{staad.name}</b> — {staad.m.title}: {staad.m.model.nodes.length} joints, {staad.m.model.els.length}{" "}
            members, {staad.m.model.cases.length} load cases, {staad.m.combos.length} combinations.
          </p>
          {staad.m.warnings.map((w) => (
            <p key={w} className="font-semibold">
              {w}
            </p>
          ))}
          <table className="w-full border-collapse">
            <thead>
              <tr>
                {["Case", "Σ vertical reactions (lb)", "Max vertical displacement (in)", "at joint"].map((h) => (
                  <th key={h} className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {staad.m.model.cases.map((c, i) => {
                const s = staad.m!.sol.cases[i];
                const k = s.d.reduce((b, d, n) => (Math.abs(d[2]) > Math.abs(s.d[b][2]) ? n : b), 0);
                return (
                  <tr key={c.id}>
                    <td className={`${cell} text-left`}>{c.id}</td>
                    <td className={cell}>
                      {fmt(
                        s.R.reduce((a, R) => a + R[2], 0),
                        0,
                      )}
                    </td>
                    <td className={cell}>{fmt(s.d[k]?.[2] ?? 0, 4)}</td>
                    <td className={cell}>{jointNoOf(staad.m!, k)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Compared x={staad.m} title={staad.m.title} levels={[]} onNote={setNote} />
        </div>
      ) : null}
      {note ? <p>{note}</p> : null}
    </div>
  );
}
