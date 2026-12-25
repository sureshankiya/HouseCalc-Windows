/** Loads put on the placed members where they are clicked in the 3D model. */

import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { LoadType } from "@/engine/core/loads";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { AREAS } from "./kinds";
import { addPacks } from "./modelBuilder";
import { assignLoad, LOAD_KINDS, type LoadInput } from "./modelDraw";
import { locations, type Located, type LocRef, type P2 } from "./modelEdit";
import { sameLoc } from "./modelGroup";
import { areaBox } from "./roof";

export interface ClickLoad {
  kind: "point" | "line";
  type: LoadType;
  /** lb, or plf */
  v: number;
  label?: string;
}

/** the line on plan along which the loads of a placed member are measured (its design length, ft); a post has none */
export function loadAxis({ m, a, b }: Pick<Located, "m" | "a" | "b">): { a: P2; u: P2; T: number } | undefined {
  const spans =
    "spans" in m
      ? m.spans.reduce((s, v) => s + v, "leftCantilever" in m ? (m.leftCantilever ?? 0) + (m.rightCantilever ?? 0) : 0)
      : undefined;
  if (AREAS.has(m.kind)) {
    if (spans === undefined) return undefined;
    const { s, c, at, u } = areaBox(m.plan, a, b);
    return { a: at((s[0] + s[1] - spans) / 2, (c[0] + c[1]) / 2), u, T: spans };
  }
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 0.01) return undefined;
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  // a design length that differs from the drawn one is centred on it, unless the model says where it starts
  const s0 = spans === undefined ? 0 : (m.plan?.s0 ?? (L - spans) / 2);
  return { a: [a[0] + u[0] * s0, a[1] + u[1] * s0], u, T: spans ?? (m.kind === "wall" ? m.length : L) };
}

/** design x (ft from the first end) of a plan point on the axis */
export const xOn = ({ a, u, T }: { a: P2; u: P2; T: number }, q: P2) =>
  Math.max(0, Math.min(T, Math.round(((q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1]) * 1000) / 1000));

/** a line within 10° of the members runs along them, within 10° of square to them across them */
const ALONG = Math.tan((10 * Math.PI) / 180);

/** the member has a place for a load of this kind */
export const takesLoad = (m: MemberSpec, kind: ClickLoad["kind"]) =>
  LOAD_KINDS[kind].has(m.kind) && !(m.kind === "footing" && m.type !== "pad");

/**
 * Put a load on a member: a point load where it was clicked, a line load over the length or between two points.
 * A line drawn across framing (a partition over the joists) is a point load on each of its members.
 */
export function placeLoad(
  p: Project,
  ref: LocRef,
  load: ClickLoad,
  from: P2,
  to?: P2,
): { project: Project; said: string; note: string } {
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (!l || !takesLoad(l.m, load.kind))
    throw new Error(`${l?.m.mark ?? "This member"} takes no ${load.kind} load of its own`);
  if (!load.v) throw new Error(`Enter the load first (${load.kind === "point" ? "lb" : "plf"})`);
  const { m } = l;
  const area = AREAS.has(m.kind);
  const axis = loadAxis(l);
  const x = axis && xOn(axis, from);
  const { type, label } = load;
  let what = `${fmt(load.v, 0)} ${load.kind === "point" ? "lb" : "plf"} ${type} on ${m.mark}`;
  let item: LoadInput = { kind: "point", type, label, P: load.v, x };
  let note = area ? "One design: every one of its members is checked for it." : "";
  let where = axis ? `, ${fmtFtIn(x!)} from its start` : "";
  if (load.kind === "line") {
    item = { kind: "line", type, label, w: load.v };
    where = " over its length";
    if (to && axis) {
      const d = [to[0] - from[0], to[1] - from[1]];
      const along = Math.abs(d[0] * axis.u[0] + d[1] * axis.u[1]);
      const across = Math.abs(d[0] * axis.u[1] - d[1] * axis.u[0]);
      if (area && along <= across * ALONG) {
        // a slab is designed as a strip 1 ft wide
        const s = "spacing" in m && typeof m.spacing === "number" ? m.spacing : 12;
        const P = Math.round((load.v * s) / 12);
        item = { kind: "point", type, label, P, x: xOn(axis, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]) };
        where = `, ${fmtFtIn(item.x!)} from its start`;
        what = `${fmt(P, 0)} lb ${type} on each member of ${m.mark} (${fmt(load.v, 0)} plf × ${+s.toFixed(1)}″)`;
        note = "";
      } else {
        if (area && across > along * ALONG)
          throw new Error(`Draw the line along the members of ${m.mark}, or square to them`);
        const [x1, x2] = [x!, xOn(axis, to)].sort((i, j) => i - j);
        if (x2 - x1 < 0.1) throw new Error("The line has no length on the member");
        item = { ...item, x1: x1 < 0.05 ? undefined : x1, x2: x2 > axis.T - 0.05 ? undefined : x2 };
        where = ` from ${fmtFtIn(x1)} to ${fmtFtIn(x2)}`;
      }
    }
  }
  const r = assignLoad(p, [m.id], item);
  if (!r.n) throw new Error(`The load is not on ${m.mark}`);
  const n = 1 + (m.plan?.also?.length ?? 0);
  return {
    // a point load on a stud wall comes down on studs of its own
    project: m.kind === "wall" ? addPacks(r.project, [m.id]).project : r.project,
    said: `${what}${where}${n > 1 ? `, at all ${n} places of the mark` : ""}`,
    note,
  };
}
