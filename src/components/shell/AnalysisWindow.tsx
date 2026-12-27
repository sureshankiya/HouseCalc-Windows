/**
 * The windows of a long calculation, as in STAAD.Pro and ETABS: its progress line by line, what it found (errors,
 * warnings, notes), a way to stop it, and its output file.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fmt } from "@/engine/core/fmt";
import type { Project } from "@/engine/project";
import type { AnalysisRun, Message, Say } from "@/lib/analysisRun";
import { Background } from "@/lib/background";
import { saveFile, saveMessage } from "@/lib/download";
import { headingOf, outputText, type OutputSection } from "@/lib/outputFile";
import { btn, primary, Shell } from "../editors/MarkdownDialog";

interface Line {
  text: string;
  /** seconds since the start */
  at: number;
  /** still being written over */
  open: boolean;
}

/** progress lines: a step that tells how far it is keeps its line until it is done */
export function useProgress() {
  const [lines, setLines] = useState<Line[]>([]);
  const start = useRef(0);
  const reset = useCallback(() => {
    start.current = performance.now();
    setLines([]);
  }, []);
  const say: Say = useCallback((text, done = 1) => {
    const line = { text, at: (performance.now() - start.current) / 1000, open: done < 1 };
    setLines((x) => {
      const last = x[x.length - 1];
      return [...(last?.open || last?.text === text ? x.slice(0, -1) : x), line];
    });
  }, []);
  return { lines, say, reset };
}

export function ProgressLog({ lines, running, tall }: { lines: Line[]; running: boolean; tall?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  return (
    <div
      ref={box}
      role="log"
      aria-label="Progress"
      className={`${tall ? "h-56" : "h-36"} overflow-auto border border-border bg-white p-2 font-mono text-xs leading-5`}
    >
      {lines.map((l, i) => (
        <div key={i} className="flex justify-between gap-4">
          <span>++ {l.text}</span>
          <span className="shrink-0 text-muted-foreground">{fmt(l.at, 1)} s</span>
        </div>
      ))}
      {running ? <div aria-hidden>++ …</div> : null}
    </div>
  );
}

const KIND = {
  error: ["Error", "text-red-700"],
  warning: ["Warning", "text-amber-700"],
  note: ["Note", "text-slate-600"],
} as const;
export const countOf = (run: AnalysisRun, kind: Message["kind"]) => run.messages.filter((m) => m.kind === kind).length;

/** errors first; a line with a member selects it */
export function MessageList({ messages, onSelect }: { messages: Message[]; onSelect: (id: string) => void }) {
  if (!messages.length) return <p className="p-2 text-xs text-muted-foreground">No errors, warnings or notes.</p>;
  return (
    <table className="w-full border-collapse text-xs">
      <tbody>
        {messages.map((m, i) => (
          <tr
            key={i}
            className={`border-b border-border/60 align-top ${m.memberId ? "cursor-pointer hover:bg-muted" : ""}`}
            onClick={() => m.memberId && onSelect(m.memberId)}
          >
            <td className={`w-20 px-2 py-0.5 font-semibold ${KIND[m.kind][1]}`}>{KIND[m.kind][0]}</td>
            <td className="px-2 py-0.5">
              {m.memberId ? (
                <button type="button" className="text-left" title="Select the member">
                  {m.text}
                </button>
              ) : (
                m.text
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AnalysisWindow({
  project,
  onDone,
  onClose,
  onSelect,
  onOutput,
  onResults,
}: {
  project: Project;
  onDone: (run: AnalysisRun) => void;
  onClose: () => void;
  onSelect: (id: string) => void;
  onOutput: () => void;
  onResults: () => void;
}) {
  const { lines, say, reset } = useProgress();
  const [run, setRun] = useState<AnalysisRun>();
  const [error, setError] = useState<string>();
  const process = useRef<Background>(undefined);
  const done = useRef(onDone);
  done.current = onDone;
  // the project as it was when the window opened
  const [p] = useState(project);
  useEffect(() => {
    const bg = new Background();
    process.current = bg;
    reset();
    setError(undefined);
    bg.run("run", { p }, (text, part) => process.current === bg && say(text, part)).then(
      (r) => {
        if (process.current !== bg) return;
        say(`Analysis finished: ${r.count.pass} members pass, ${r.count.fail} fail, ${r.count.error} without a design`);
        setRun(r);
        done.current(r);
        bg.stop();
      },
      (e: Error) => process.current === bg && setError(e.message),
    );
    return () => {
      process.current = undefined;
      bg.stop();
    };
  }, [p, reset, say]);
  const running = !run && !error;
  return (
    <Shell title="Analysis and design" onClose={onClose}>
      <ProgressLog lines={lines} running={running} tall />
      {error ? (
        <p role="alert" className="text-sm font-semibold text-red-700">
          {error === "Stopped" ? "Analysis stopped. No results were kept." : `Analysis not finished: ${error}`}
        </p>
      ) : null}
      <p className="text-sm font-semibold" role="status">
        {run
          ? `${countOf(run, "error")} Error(s), ${countOf(run, "warning")} Warning(s), ${countOf(run, "note")} Note(s)`
          : running
            ? "Running…"
            : ""}
      </p>
      {run ? (
        <div className="max-h-52 overflow-auto border border-border bg-white">
          <MessageList messages={run.messages} onSelect={onSelect} />
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        {running ? (
          <button type="button" className={btn} onClick={() => process.current?.stop()}>
            Abort
          </button>
        ) : (
          <>
            {run ? (
              <>
                <button type="button" className={btn} onClick={onOutput}>
                  View output file
                </button>
                <button type="button" className={btn} onClick={onResults}>
                  Member results
                </button>
              </>
            ) : null}
            <button type="button" className={primary} onClick={onClose}>
              Done
            </button>
          </>
        )}
      </div>
    </Shell>
  );
}

const LINE = 16; // px
const BLOCK = 200; // lines drawn together

/** the output file, to read, search and save */
export function OutputWindow({
  output,
  name,
  old,
  onMessage,
  onClose,
}: {
  output: OutputSection[];
  name: string;
  /** the project has changed since */
  old: boolean;
  onMessage: (m: ReturnType<typeof saveMessage>) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  const [hit, setHit] = useState(0);
  const { text, starts, blocks } = useMemo(() => {
    const text: string[] = [];
    const starts = output.map((s, i) => {
      for (const l of [...headingOf(i, s.title), ...s.lines, ""]) text.push(l);
      return text.length - s.lines.length - 4;
    });
    return {
      text,
      starts,
      blocks: Array.from({ length: Math.ceil(text.length / BLOCK) }, (_, i) =>
        text.slice(i * BLOCK, (i + 1) * BLOCK).join("\n"),
      ),
    };
  }, [output]);
  const hits = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? text.flatMap((l, i) => (l.toLowerCase().includes(q) ? [i] : [])) : [];
  }, [find, text]);
  const go = (line: number, above = 0) => {
    if (box.current) box.current.scrollTop = Math.max(0, line * LINE - above);
  };
  const show = (k: number) => {
    if (!hits.length) return;
    const n = (k + hits.length) % hits.length;
    setHit(n);
    go(hits[n], 160);
  };
  // the first match as soon as the search text changes
  useEffect(() => {
    setHit(0);
    if (hits.length) go(hits[0], 160);
  }, [hits]);
  return (
    <Shell
      title={`Output file: ${name}${old ? " (the project has changed since this run)" : ""}`}
      onClose={onClose}
      wide
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select
          aria-label="Section"
          className="border border-border bg-card px-2 py-1.5 text-xs"
          value=""
          onChange={(e) => go(starts[Number(e.target.value)])}
        >
          <option value="" disabled>
            Go to section…
          </option>
          {output.map((s, i) => (
            <option key={i} value={i}>
              {i + 1}. {s.title}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Find"
          placeholder="Find"
          className="w-52 border border-border bg-white px-2 py-1.5 text-xs"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && show(hit + (e.shiftKey ? -1 : 1))}
        />
        {find.trim() ? (
          <>
            <button type="button" className={btn} onClick={() => show(hit - 1)}>
              Previous
            </button>
            <button type="button" className={btn} onClick={() => show(hit + 1)}>
              Next
            </button>
            <span className="text-xs text-muted-foreground">
              {hits.length ? `${hit + 1} of ${hits.length}` : "Not found"}
            </span>
          </>
        ) : null}
        <button
          type="button"
          className={`${primary} ml-auto`}
          onClick={() =>
            void saveFile(name, outputText(output), "text/plain").then((o) => onMessage(saveMessage(name, o)))
          }
        >
          Save as text file
        </button>
      </div>
      <div
        ref={box}
        tabIndex={0}
        className="relative h-[calc(100dvh-170px)] overflow-auto border border-border bg-white px-3 text-xs"
      >
        <div className="relative w-max">
          {hits.length ? (
            <div
              aria-hidden
              className="absolute inset-x-0 bg-yellow-200"
              style={{ top: hits[Math.min(hit, hits.length - 1)] * LINE, height: LINE }}
            />
          ) : null}
          {blocks.map((b, i) => (
            <pre
              key={i}
              className="relative font-mono"
              style={{
                lineHeight: `${LINE}px`,
                height: LINE * Math.min(BLOCK, text.length - i * BLOCK),
                contentVisibility: "auto",
              }}
            >
              {b}
            </pre>
          ))}
        </div>
      </div>
    </Shell>
  );
}
