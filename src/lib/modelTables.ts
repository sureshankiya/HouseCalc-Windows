/** STAAD-style tables of the 3D model: members, nodes and support reactions, and their CSV. */

import { fmt, fmtFtIn } from "@/engine/core/fmt";
import { NODE_TOL, type Model3D, type Vec } from "@/lib/model3d";

export type Tab = "members" | "nodes" | "reactions";
export type Cell = string | number;

const absMax = (xs: number[]) => xs.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
const near = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < NODE_TOL;

/** the table rows of a model: header, rows, and the member id of each row (for selection) */
export function modelTables(
  model: Model3D,
): Record<Tab, { head: string[]; rows: Cell[][]; ids: (string | undefined)[] }> {
  const levelName = new Map(model.memberLevels.map((l) => [l.id, l.name]));
  const nodeAt = (p: Vec) => model.nodes.find((n) => near(n.at, p))?.n;
  // one row per member: copies at further plan locations share the id
  const typical = model.members.filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i);
  const count = (id: string) => model.members.filter((x) => x.id === id).length;
  const members = typical.map((m) => {
    const e = m.analytical.element;
    const span = e ? e.total : undefined;
    return [
      count(m.id) > 1 ? `${m.label} (×${count(m.id)})` : m.label,
      m.kind,
      levelName.get(m.levelId) ?? m.levelId,
      m.tag,
      span !== undefined ? fmt(span, 2) : "",
      e ? fmt(absMax([...e.Mmax, ...e.Mmin]) / 1000, 2) : "",
      e ? fmt(absMax([...e.Vmax, ...e.Vmin]) / 1000, 2) : "",
      e && absMax(e.defl) > 0 ? fmt(absMax(e.defl), 3) : "",
      m.ratio !== undefined ? fmt(m.ratio, 2) : "",
      m.state === "PASS" ? "OK" : m.state === "FAIL" ? "NG" : (m.state ?? ""),
    ];
  });
  const nodes = model.nodes.map((n) => {
    const sup = model.members.flatMap((m) => m.analytical.supports.filter((s) => near(s.at, n.at)).map((s) => s.kind));
    const on = model.members.filter((m) => m.analytical.lines.some(([a, b]) => near(a, n.at) || near(b, n.at)));
    return [
      `N${n.n}`,
      fmtFtIn(n.at[0]),
      fmtFtIn(n.at[1]),
      fmtFtIn(n.at[2]),
      [...new Set(sup)].join(", "),
      [...new Set(on.map((m) => m.label))].join(", "),
    ];
  });
  const reactions = model.members.flatMap((m) =>
    m.analytical.reactions.map((r) => {
      const n = nodeAt(r.at);
      return {
        id: m.id,
        row: [
          m.label,
          n ? `N${n}` : "",
          `${fmtFtIn(r.at[0])}, ${fmtFtIn(r.at[1])}, ${fmtFtIn(r.at[2])}`,
          fmt(r.value, 0),
          r.unit,
          r.combo,
        ],
      };
    }),
  );
  return {
    members: {
      head: ["Mark", "Type", "Level", "Size", "L (ft)", "M max (kip-ft)", "V max (kip)", "Δ max (in)", "D/C", "Status"],
      rows: members,
      ids: typical.map((m) => m.id),
    },
    nodes: {
      head: ["Node", "X", "Y", "Z", "Support", "Members"],
      rows: nodes,
      ids: nodes.map(() => undefined),
    },
    reactions: {
      head: ["Member", "Node", "Location (X, Y, Z)", "R down", "Unit", "Combination"],
      rows: reactions.map((r) => r.row),
      ids: reactions.map((r) => r.id),
    },
  };
}

export const csv = (head: string[], rows: Cell[][]) =>
  [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
