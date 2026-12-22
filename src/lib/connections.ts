/**
 * Connection schedule: one row for every load-path link (every joint where one member bears on
 * another), with the connection it needs, the demand per connection from the supported member's
 * reaction (unfactored by load type, governing ASD downward and net uplift), and the hardware:
 *  - a connector member already designed for that support (CN-#), or
 *  - the lightest hardware in the project list whose catalogue allowables cover the demand, or
 *  - "select": no hardware with entered allowables fits (capacities are never assumed).
 * Bearing joints the member designs already check (stud packs, sill anchors, hold-downs, base plates)
 * are named, not repeated.
 */

import { asdCombinations, combine, loadDurationFactor, relevantCombinations } from "@/engine/core/combos";
import { LOAD_TYPES, type LoadType, type LoadVector } from "@/engine/core/loads";
import { downCapacity, type HardwareItem, type HardwareKind } from "@/engine/data/hardware";
import { asce7Of } from "@/engine/members/common";
import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { newMemberSpec } from "@/engine/project/templates";
import { instances } from "./loadPath";

export interface Joint {
  receiverId: string;
  receiverMark: string;
  sourceId: string;
  sourceMark: string;
  support: number;
  supportName: string;
  /** connection type, e.g. "Face-mount hanger (each joist)" */
  type: string;
  /** hardware kind to look up, when the joint takes a catalogue connector */
  kind?: HardwareKind;
  /** demand per connection: lb (per member), or plf for a wall base */
  unit: "lb" | "plf";
  R: LoadVector;
  down: { R: number; combo: string; CD: number };
  uplift?: { R: number; combo: string };
  /** connector designed in the project, suggested hardware, or what checks the joint */
  hardware: string;
  status: "designed" | "suggested" | "select" | "by design" | "schedule";
  /** suggested hardware id (status "suggested") */
  hardwareId?: string;
}

const AREA = new Set<MemberSpec["kind"]>(["joist", "ijoist", "ceilingJoist", "rafter"]);
const TRUSS = new Set<MemberSpec["kind"]>(["truss", "woodTruss"]);
const BEAM = new Set<MemberSpec["kind"]>(["beam", "steelBeam"]);
const WALL = new Set<MemberSpec["kind"]>(["wall", "shearWall", "masonryWall", "cfsWall"]);

const sizeOf = (m: MemberSpec): string =>
  m.kind === "post"
    ? m.material.kind === "sawn"
      ? m.material.size
      : ""
    : "size" in m && typeof m.size === "string"
      ? m.size
      : m.kind === "beam" && m.material.kind === "sawn"
        ? m.material.size
        : "";

/** hardware sized for the member (an item naming a size must name this one) */
const fits = (h: HardwareItem, size: string) => {
  const named = h.description.match(/\d+x\d*/g);
  if (!named) return true;
  if (!size) return false;
  const [b, d] = size.split("x");
  return named.some((n) => n === size || n === `${b}x` || (n.startsWith(`${b}x`) && n.endsWith(d ?? "")));
};

function typeOf(
  src: MemberSpec,
  recv: MemberSpec,
  flush: boolean,
  line: boolean,
): { type: string; kind?: HardwareKind; by?: string } {
  const s = src.kind;
  const r = recv.kind;
  if (AREA.has(s) || TRUSS.has(s)) {
    if (BEAM.has(r) && flush) return { type: "Face-mount hanger, each member", kind: "hanger" };
    return {
      type:
        TRUSS.has(s) || s === "rafter"
          ? "Rafter / truss tie at bearing, each member"
          : "Bearing on top; toe-nail per IBC Table 2304.10.2",
      kind: TRUSS.has(s) || s === "rafter" ? "tie" : undefined,
    };
  }
  if (BEAM.has(s)) {
    if (r === "post") return { type: "Post cap", kind: "post-cap" };
    if (r === "steelColumn") return { type: "Column cap plate (AISC 360) — detail by engineer" };
    if (BEAM.has(r) && flush) return { type: "Beam hanger", kind: "hanger" };
    if (WALL.has(r)) return { type: "Bearing on stud pack", by: "wall stud-pack check" };
    return { type: "Bearing; nailing per IBC Table 2304.10.2" };
  }
  if (s === "post") {
    if (r === "footing") return { type: "Post base", kind: "post-base" };
    return { type: "Post on framing; strap / plate nailing per IBC Table 2304.10.2" };
  }
  if (s === "steelColumn") return { type: "Base plate and anchor rods", by: "base plate member (BP-#)" };
  if (s === "shearWall")
    return r === "footing"
      ? { type: "Sill anchors and hold-downs", by: "shear wall design" }
      : { type: "Sole plate nailing / hold-down strap", by: "shear wall design" };
  if (WALL.has(s) && !line)
    return { type: "Stud pack bearing (point load through the wall)", by: "wall stud-pack check" };
  if (WALL.has(s))
    return r === "footing"
      ? { type: "Sill plate anchor bolts", by: "sill anchor member (IBC 2308.3.1 / IRC R403.1.6)" }
      : { type: "Sole plate nailing per IBC Table 2304.10.2" };
  return { type: "Bearing" };
}

export function connectionSchedule(p: Project, design: ProjectDesign): Joint[] {
  const bounds = new Map(
    instances(p, design)
      .filter((i) => i.k === 0)
      .map((i) => [i.m.id, i]),
  );
  const byId = new Map(p.members.map((m) => [m.id, m]));
  const asce7 = asce7Of(design.ctx);
  const out: Joint[] = [];
  for (const recv of p.members)
    for (const l of recv.links) {
      const src = byId.get(l.sourceId);
      const r = design.outcomes.get(l.sourceId)?.result?.reactions[l.support];
      if (!src || !r) continue;
      const a = bounds.get(src.id);
      const b = bounds.get(recv.id);
      // flush: the support's top is above the underside of the supported member (hung, not seated)
      const flush = !!a && !!b && b.top > a.bottom + 0.1;
      const line = !!r.perFoot && WALL.has(src.kind);
      const t = typeOf(src, recv, flush, line);
      const R = line ? r.perFoot! : r.byType;
      const present: Partial<Record<LoadType, boolean>> = { D: true };
      for (const x of LOAD_TYPES) if (Math.abs(R[x]) > 1e-9) present[x] = true;
      const combos = relevantCombinations(
        asdCombinations({ asce7, SDS: design.ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E }),
        present,
      );
      let down = { R: 0, combo: "", CD: 1 };
      let up: Joint["uplift"];
      for (const c of combos) {
        const v = combine(R, c);
        if (v > down.R) down = { R: v, combo: c.label, CD: loadDurationFactor(c, present) };
        if (v < -1e-6 && (!up || -v > up.R)) up = { R: -v, combo: c.label };
      }
      const cn = p.members.find((m) => m.kind === "connector" && m.sourceId === src.id && m.support === l.support);
      const base = {
        receiverId: recv.id,
        receiverMark: recv.mark,
        sourceId: src.id,
        sourceMark: src.mark,
        support: l.support,
        supportName: r.name,
        type: t.type,
        kind: t.kind,
        unit: line ? ("plf" as const) : ("lb" as const),
        R,
        down,
        uplift: up,
      };
      if (cn) {
        const o = design.outcomes.get(cn.id);
        const dc = o?.result
          ? ` — D/C ${o.result.governing.ratio.toFixed(2)} ${o.result.pass ? "OK" : "NG"}`
          : ` — ${o?.error ?? ""}`;
        out.push({ ...base, hardware: `${cn.mark}${dc}`, status: "designed" });
        continue;
      }
      if (!t.kind) {
        out.push({ ...base, hardware: t.by ?? "per schedule / detail", status: t.by ? "by design" : "schedule" });
        continue;
      }
      // the lightest listed item of the kind, sized for the member, whose entered allowables cover the demand
      const size = sizeOf(src);
      const ok = p.hardware
        .filter((h) => h.kind === t.kind && fits(h, size))
        .map((h) => ({ h, cap: downCapacity(h, down.CD), upl: h.uplift ?? h.tension }))
        .filter(
          (x) =>
            // ties carry uplift only; the gravity goes by direct bearing (as the connector design checks it)
            (down.R <= 1e-6 || t.kind === "tie" || (x.cap !== undefined && x.cap >= down.R)) &&
            (!up || (x.upl !== undefined && x.upl >= up.R)) &&
            (x.cap !== undefined || x.upl !== undefined),
        )
        .sort((x, y) => (x.cap ?? x.upl ?? 0) - (y.cap ?? y.upl ?? 0))[0];
      out.push(
        ok
          ? { ...base, hardware: `${ok.h.manufacturer} ${ok.h.model}`, status: "suggested", hardwareId: ok.h.id }
          : {
              ...base,
              hardware: `select — no ${t.kind} in the hardware list has catalogue allowables entered that cover this`,
              status: "select",
            },
      );
    }
  return out;
}

/** a connector member (CN-#) for every joint with suggested hardware: designed and reported like any member */
export function createConnectors(p: Project, joints: Joint[]): Project {
  const made: MemberSpec[] = [];
  for (const j of joints.filter((x) => x.status === "suggested" && x.hardwareId)) {
    const src = p.members.find((m) => m.id === j.sourceId)!;
    const cn = newMemberSpec({ ...p, members: [...p.members, ...made] }, "connector", src.structureId, src.levelId);
    made.push({
      ...cn,
      description: `${j.type}: ${j.sourceMark} ${j.supportName} on ${j.receiverMark}`,
      hardwareId: j.hardwareId!,
      quantity: 1,
      sourceId: j.sourceId,
      support: j.support,
    } as MemberSpec);
  }
  return made.length ? { ...p, members: [...p.members, ...made] } : p;
}
