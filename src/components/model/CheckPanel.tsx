/** Check model: the findings in one list; a row selects the members it is about. */

import { useMemo } from "react";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { checkModel } from "@/lib/modelCheck";
import type { LocRef } from "@/lib/modelEdit";

export function CheckPanel({
  project,
  design,
  onPick,
}: {
  project: Project;
  design: ProjectDesign;
  onPick: (refs: LocRef[]) => void;
}) {
  const rows = useMemo(() => checkModel(project, design), [project, design]);
  const cell = "border-b border-border/50 px-2 py-0.5";
  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-2 text-xs">
      <b>
        {rows.length
          ? `${rows.length} finding${rows.length === 1 ? "" : "s"}: click one to select the members`
          : "Nothing found: no member drawn twice, no overlap, no joints that miss each other, every bearing has a support."}
      </b>
      {rows.length ? (
        <table className="w-full border-collapse">
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="cursor-pointer hover:bg-muted" onClick={() => onPick(r.refs)}>
                <td className={`${cell} w-28 whitespace-nowrap font-semibold`}>{r.kind}</td>
                <td className={cell}>
                  <button type="button" className="text-left">
                    {r.text}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
