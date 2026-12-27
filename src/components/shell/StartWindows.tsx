/** What the program shows first: work that was not saved last time (Recovery Manager), then how to start. */

import { Building2, FilePlus2, FolderOpen, History, Import, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { saveFile, saveMessage } from "@/lib/download";
import { dropUnsaved, unsavedProjects, unsavedText, type Unsaved } from "@/lib/recovery";
import { btn, primary, Shell } from "../editors/MarkdownDialog";

const when = (at?: string) =>
  at ? new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "—";

export function RecoveryManager({
  current,
  onRecover,
  onMessage,
  onClose,
}: {
  /** the open project's own entry: not offered */
  current: string;
  /** false: it cannot be opened */
  onRecover: (u: Unsaved, text: string) => string | undefined;
  onMessage: (m: ReturnType<typeof saveMessage>) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState(() => unsavedProjects().filter((u) => u.key !== current));
  const [key, setKey] = useState(list[0]?.key);
  const [error, setError] = useState<string>();
  const u = list.find((x) => x.key === key);
  const recover = (x: Unsaved | undefined) => {
    const text = x && unsavedText(x.key);
    if (x && text) setError(onRecover(x, text));
  };
  const td = "border-b border-border px-2 py-1.5";
  return (
    <Shell title="Recovery Manager" onClose={onClose}>
      <p className="text-sm">
        {list.length
          ? "These projects were changed and not saved to a file. Recover the one you want to go on with, or delete it."
          : "There is no unsaved work."}
      </p>
      {list.length ? (
        <div className="max-h-64 overflow-auto border border-border bg-white">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th className={td}>Project</th>
                <th className={td}>Members</th>
                <th className={td}>Last change</th>
              </tr>
            </thead>
            <tbody>
              {list.map((x) => (
                <tr
                  key={x.key}
                  aria-selected={x.key === key}
                  className={`cursor-pointer ${x.key === key ? "bg-[#cfe3fa]" : "hover:bg-muted"}`}
                  onClick={() => {
                    setKey(x.key);
                    setError(undefined);
                  }}
                  onDoubleClick={() => recover(x)}
                >
                  <td className={td}>
                    <button type="button" className="text-left font-semibold">
                      {x.name}
                    </button>
                  </td>
                  <td className={td}>{x.members}</td>
                  <td className={td}>{when(x.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-semibold text-red-700">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {u ? (
          <>
            <button
              type="button"
              className={btn}
              onClick={() => {
                if (!window.confirm(`Delete the unsaved work of "${u.name}"? It cannot be brought back.`)) return;
                dropUnsaved(u.key);
                const rest = list.filter((x) => x !== u);
                setList(rest);
                setKey(rest[0]?.key);
              }}
            >
              Delete
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => {
                const name = `${u.name.replace(/[^\w.-]+/g, "_")}-recovered.housecalc.json`;
                void saveFile(name, unsavedText(u.key) ?? "", "application/json").then((o) =>
                  onMessage(saveMessage(name, o)),
                );
              }}
            >
              Save to a file…
            </button>
            <button type="button" className={primary} onClick={() => recover(u)}>
              Recover
            </button>
          </>
        ) : null}
        <button type="button" className={btn} onClick={onClose}>
          {list.length ? "Not now" : "Close"}
        </button>
      </div>
    </Shell>
  );
}

export function StartWindow({
  samples,
  unsaved,
  onNew,
  onOpen,
  onImport,
  onRecovery,
  onClose,
}: {
  samples: { label: string; title: string; open: () => void }[];
  /** projects in the Recovery Manager */
  unsaved: number;
  onNew: () => void;
  onOpen: () => void;
  onImport: () => void;
  onRecovery: () => void;
  onClose: () => void;
}) {
  const row = (Icon: LucideIcon, label: string, text: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 border border-transparent px-2 py-2 text-left hover:border-[#9cc3ee] hover:bg-[#e3edf9]"
    >
      <Icon className="h-7 w-7 shrink-0 text-primary" strokeWidth={1.4} aria-hidden />
      <span>
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
    </button>
  );
  return (
    <Shell title="Start" onClose={onClose}>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-1 border-b border-border pb-1 text-xs font-semibold">Project</h3>
          {row(FilePlus2, "New project…", "Name, grid and stories", onNew)}
          {row(FolderOpen, "Open…", "A HouseCalc project file", onOpen)}
          {row(Import, "Import a STAAD.Pro or ETABS model…", "STAAD .std, ETABS .e2k or .$et", onImport)}
          {unsaved
            ? row(
                History,
                "Recovery Manager…",
                `${unsaved} project${unsaved === 1 ? "" : "s"} not saved to a file`,
                onRecovery,
              )
            : null}
        </div>
        <div>
          <h3 className="mb-1 border-b border-border pb-1 text-xs font-semibold">Sample projects</h3>
          {samples.map((s) => (
            <button
              key={s.label}
              type="button"
              title={s.title}
              aria-label={s.label}
              onClick={s.open}
              className="flex w-full items-center gap-2 border border-transparent px-2 py-1 text-left text-xs hover:border-[#9cc3ee] hover:bg-[#e3edf9]"
            >
              <Building2 className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.5} aria-hidden />
              <span className="w-24 shrink-0">{s.label}</span>
              <span className="truncate text-muted-foreground">{s.title}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex justify-end">
        <button type="button" className={btn} onClick={onClose}>
          Empty project
        </button>
      </div>
    </Shell>
  );
}
