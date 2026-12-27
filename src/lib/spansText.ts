/** the span or size of a designed member in one short text */

import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { AnyResult } from "@/engine/project";

export function spansText(r: AnyResult): string {
  switch (r.kind) {
    case "wall":
      return `${fmtFtIn(r.input.length)} long, ${fmtFtIn(r.input.plateHeight)} plate ht.`;
    case "post":
      return `${fmtFtIn(r.input.height)} high`;
    case "truss":
      return fmtFtIn(r.input.span);
    case "shearWall":
      return `${fmtFtIn(r.input.b)} × ${fmtFtIn(r.input.h)}`;
    case "shearPanel":
      return `${r.input.count} × ${fmtFtIn((r.item.panel?.width ?? 0) / 12)} × ${fmtFtIn(r.input.h)}`;
    case "footing":
      return r.input.type === "strip" ? "continuous" : `${fmtFtIn(r.input.B)} × ${fmtFtIn(r.input.L ?? r.input.B)}`;
    case "connector":
    case "basePlate":
    case "transfer":
    case "uplift":
    case "ledger":
      return "—";
    case "steelColumn":
    case "concreteColumn":
      return `${fmtFtIn(r.input.height)} high`;
    case "slabOnGrade":
      return `joints @ ${fmt(r.input.joints, 0)} ft`;
    case "diaphragm":
      return `${r.input.dir}-direction load`;
    case "masonryWall":
      return `${fmtFtIn(r.input.L)} long × ${fmtFtIn(r.input.h)} high`;
    case "holdownFooting":
      return `${fmtFtIn(r.input.Lf)} long`;
    case "tieIn":
      return "—";
    case "woodConnection":
      return `${r.nf} fasteners`;
    case "steelConnection":
      return `${r.input.bolt.n} bolts`;
    case "woodTruss":
    case "steelTruss":
      return fmtFtIn(r.input.span);
    case "retainingWall":
      return `${fmtFtIn(r.input.Hr)} retained`;
    case "guardPost":
      return `${fmt(r.input.guardHeight, 0)} in. guard`;
    case "cfsWall":
      return `${fmtFtIn(r.input.height)} high`;
    case "purlin":
      return `${r.input.spans.map((s) => fmtFtIn(s)).join(" + ")} @ ${fmtFtIn(r.input.spacing)} o.c.`;
    case "cfsOpening":
      return `${fmtFtIn(r.input.width)} opening`;
    case "handCalc":
      return "—";
    case "sillAnchor":
      return `bolts @ ${fmt(r.input.bolt.spacing, 0)} in.`;
    case "lintel":
      return `${fmtFtIn(r.input.opening)} opening`;
    case "beamBearing":
      return `${r.input.wall.material === "cmu" ? "CMU" : "concrete"} wall`;
    case "crawlSpace":
      return `${fmt(r.input.area, 0)} ft²`;
    case "angleBrace":
      return `${fmtFtIn(r.input.length)} long`;
    case "connection":
      return r.title;
    case "stair":
      return `${fmtFtIn(r.flight.run)} run, ${fmtFtIn(r.input.rise)} rise`;
  }
  const s = r.kind === "rafter" ? [r.input.run] : r.input.spans;
  const base = s.map((x) => fmtFtIn(x)).join(" + ");
  if (r.kind === "rafter")
    return `${base} run${r.input.supports?.length ? `, supported at ${r.input.supports.map((x) => fmtFtIn(x)).join(", ")}` : ""}${r.input.overhang ? ` + ${fmtFtIn(r.input.overhang)} OH` : ""}`;
  const lc = "leftCantilever" in r.input ? (r.input.leftCantilever ?? 0) : 0;
  const rc = "rightCantilever" in r.input ? (r.input.rightCantilever ?? 0) : 0;
  return `${lc ? `${fmtFtIn(lc)} OH + ` : ""}${base}${rc ? ` + ${fmtFtIn(rc)} OH` : ""}`;
}
