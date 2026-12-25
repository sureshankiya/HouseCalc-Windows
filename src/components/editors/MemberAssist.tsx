/**
 * Help beside the member input: input that looks wrong, drawn length against design length, and the
 * lightest sizes that pass. Everything is applied only on a click.
 */

import { useState } from "react";
import { fmt } from "@/engine/core/fmt";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { canSize, passingSizes, sizeFailing, type Resize, type SizeOption } from "@/lib/autosize";
import { inputChecks } from "@/lib/inputChecks";
import { lengthChecks, setLengthFromModel } from "@/lib/modelEdit";
import { designText, drawnText } from "@/lib/modelFollow";
import { AddButton, Hint, Section } from "./fields";

type SetProject = (fn: (p: Project) => Project) => void;
const link = "shrink-0 text-primary underline-offset-2 hover:underline";

const FIT = "Strength and serviceability checks only: confirm bearing width, connections and availability.";

export function MemberAssist({ p, m, set }: { p: Project; m: MemberSpec; set: SetProject }) {
  const warnings = inputChecks(p, m);
  const lengths = lengthChecks(p).filter((c) => c.id === m.id);
  /** sizes found, and the project they were found for (any change makes them stale) */
  const [found, setFound] = useState<{ p: Project; id: string; options: SizeOption[] }>();
  const fresh = found && found.p === p && found.id === m.id ? found.options : undefined;
  return (
    <div className="space-y-1.5 border-b border-border px-3 py-2 text-xs">
      {warnings.map((w) => (
        <p key={w} role="alert" className="border-l-2 border-amber-600 pl-2">
          <b>Check input:</b> {w}
        </p>
      ))}
      {lengths.map((c) => (
        <p key={c.field} className="flex justify-between gap-2 border-l-2 border-amber-600 pl-2">
          <span>
            {c.field === "spans" ? "Spans drawn:" : "Drawn"} {drawnText(c)} in the 3D model, designed for{" "}
            {designText(c)}
          </span>
          {c.settable ? (
            <button type="button" className={link} onClick={() => set((q) => setLengthFromModel(q, c))}>
              Use drawn
            </button>
          ) : null}
        </p>
      ))}
      {fresh ? (
        <>
          {fresh.length ? (
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="font-medium">Passing sizes, lightest first</th>
                  <th className="font-medium">D/C</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {fresh.map((o) => (
                  <tr key={o.label} title={o.governing}>
                    <td className="py-0.5">{o.label}</td>
                    <td>{fmt(o.ratio, 2)}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className={link}
                        onClick={() =>
                          set((q) => ({ ...q, members: q.members.map((x) => (x.id === m.id ? o.member : x)) }))
                        }
                      >
                        Use
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No standard size passes. Shorten the span, add a support or change the material.</p>
          )}
          {fresh.length ? <Hint>{FIT}</Hint> : null}
        </>
      ) : canSize(m) ? (
        <button type="button" className={link} onClick={() => setFound({ p, id: m.id, options: passingSizes(p, m) })}>
          Find a size that passes
        </button>
      ) : null}
    </div>
  );
}

export function SizingPanel({ p, set, onSelect }: { p: Project; set: SetProject; onSelect: (id: string) => void }) {
  const [state, setState] = useState<{ p: Project; rows?: Resize[]; step?: string; all?: boolean }>();
  const cur = state?.p === p ? state : undefined;
  const run = (all: boolean) => {
    setState({ p, all, step: "Checking…" });
    void sizeFailing(p, (i, n) => setState({ p, all, step: `Sizing member ${i + 1} of ${n}…` }), all).then((rows) =>
      setState((s) => (s?.p === p ? { p, all, rows } : s)),
    );
  };
  const apply = (rows: Resize[]) =>
    set((q) => ({ ...q, members: q.members.map((m) => rows.find((r) => r.id === m.id)?.option?.member ?? m) }));
  const usable = cur?.rows?.filter((r) => r.option) ?? [];
  return (
    <Section title="Size members">
      <Hint>
        Finds the lightest standard size that passes, from the roof down: for each new member that fails, or for all of
        them. Lighter sizes keep the depth of the floors, roofs and flush beams and the thickness of the walls. Existing
        members are left alone. Nothing changes until you apply it, and Undo takes it back.
      </Hint>
      <div className="flex flex-wrap gap-2">
        <AddButton onClick={() => run(false)}>{(!cur?.all && cur?.step) || "Size failing members"}</AddButton>
        <AddButton onClick={() => run(true)}>{(cur?.all && cur.step) || "Optimize all members"}</AddButton>
      </div>
      {cur?.rows ? (
        cur.rows.length ? (
          <>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  {["Mark", "Size now", "D/C", "Proposed size", "D/C"].map((h, i) => (
                    <th key={i} className="py-1 pr-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cur.rows.map((r) => (
                  <tr key={r.id} className="border-t border-border/60">
                    <td className="py-1">
                      <button type="button" className={link} onClick={() => onSelect(r.id)}>
                        {r.mark}
                      </button>
                    </td>
                    <td className="pr-2">{r.now}</td>
                    <td className="pr-2">{r.before === undefined ? "error" : fmt(r.before, 2)}</td>
                    <td>{r.option?.label ?? "none passes"}</td>
                    <td>{r.option ? fmt(r.option.ratio, 2) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {usable.length ? (
              <AddButton onClick={() => apply(usable)}>
                Apply {usable.length} size{usable.length === 1 ? "" : "s"}
              </AddButton>
            ) : null}
            <Hint>{FIT}</Hint>
          </>
        ) : (
          <Hint>
            {cur.all
              ? "No new member has a lighter standard size that passes."
              : "No new member that can be sized is failing."}
          </Hint>
        )
      ) : null}
    </Section>
  );
}
