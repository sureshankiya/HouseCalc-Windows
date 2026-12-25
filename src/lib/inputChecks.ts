/**
 * Input that designs without an error but is probably not what was meant: loads past the end of the
 * member (the analysis has nothing to put them on, so they are left out), members with no load,
 * reactions carried only in part or twice. Shown in the member editor and in the Validation panel.
 */

import { fmt } from "@/engine/core/fmt";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { BEAMS, POSTS } from "./kinds";
import { JACKS } from "./loadPath";
import { flight } from "@/engine/members/stair";

const TOL = 0.05; // ft

/** length that x positions of loads run over, ft (undefined: the member has none) */
export function loadLength(m: MemberSpec): number | undefined {
  if (m.kind === "wall") return m.length;
  if (
    m.kind === "beam" ||
    m.kind === "steelBeam" ||
    m.kind === "joist" ||
    m.kind === "ijoist" ||
    m.kind === "concreteBeam" ||
    m.kind === "concreteSlab"
  )
    return m.spans.reduce((s, v) => s + v, 0) + (m.leftCantilever ?? 0) + (m.rightCantilever ?? 0);
  if (m.kind === "stair") return flight(m).run;
  if (m.kind === "ceilingJoist") return m.spans.reduce((s, v) => s + v, 0);
  return undefined;
}

export function inputChecks(p: Project, m: MemberSpec): string[] {
  const out: string[] = [];
  const L = loadLength(m);
  const x = m as {
    area?: {
      label: string;
      x1?: number;
      x2?: number;
      live?: { use?: string; psf?: number };
      roofLive?: boolean;
      snow?: boolean;
    }[];
    walls?: { label: string; x1?: number; x2?: number }[];
    extra?: { label: string; kind: string; x?: number; x1?: number; x2?: number }[];
  };
  const mark = (id: string) => p.members.find((s) => s.id === id)?.mark ?? "?";
  if (L !== undefined) {
    const line = (name: string, x1 = 0, x2 = L) => {
      if (x1 >= L - TOL) out.push(`${name} starts at ${fmt(x1, 2)} ft, past the ${fmt(L, 2)} ft member: not applied`);
      else if (x2 > L + TOL)
        out.push(
          `${name} runs from ${fmt(x1, 2)} to ${fmt(x2, 2)} ft on a ${fmt(L, 2)} ft member: only ${fmt(L - x1, 2)} ft of its ${fmt(x2 - x1, 2)} ft is applied`,
        );
      else if (x2 <= x1) out.push(`${name} ends (${fmt(x2, 2)} ft) before it starts (${fmt(x1, 2)} ft): not applied`);
    };
    const point = (name: string, at = 0) => {
      if (at > L + TOL) out.push(`${name} is at ${fmt(at, 2)} ft, past the end of the ${fmt(L, 2)} ft member`);
    };
    for (const a of [...(x.area ?? []), ...(x.walls ?? [])]) line(`Load “${a.label}”`, a.x1, a.x2);
    for (const e of x.extra ?? [])
      if (e.kind === "point") point(`Point load “${e.label}”`, e.x);
      else if (e.kind === "line") line(`Load “${e.label}”`, e.x1, e.x2);
    for (const l of m.links)
      if (l.kind === "point") point(`Reaction from ${mark(l.sourceId)}`, l.x);
      else line(`Reaction from ${mark(l.sourceId)}`, l.x1, l.x2);
  }
  for (const l of m.links)
    if (l.factor < 1 - 1e-6 && l.label !== JACKS)
      out.push(
        `Only ${fmt(l.factor * 100, 0)}% of the ${mark(l.sourceId)} reaction is carried (factor ${fmt(l.factor, 2)}): confirm`,
      );

  // the same load entered twice: a tributary strip taken from the joists and their reaction as well
  // (two places of one mark may well meet at a point: the two valleys of a dormer)
  const seen = new Map<string, number>();
  for (const l of m.links) {
    const src = mark(l.sourceId);
    if (x.area?.some((a) => a.label.startsWith(`${src}, half of`)))
      out.push(`${src} is entered as an area load and carried as a reaction too: its load may count twice`);
    const key = [l.sourceId, l.support, l.kind, l.x, l.x1, l.x2].join("|");
    const n = (seen.get(key) ?? 0) + 1;
    const places = 1 + (p.members.find((s) => s.id === l.sourceId)?.plan?.also?.length ?? 0);
    if (n > places) out.push(`The same ${src} reaction is carried twice`);
    seen.set(key, n);
  }

  const none = !x.area?.length && !x.walls?.length && !x.extra?.length && !m.links.length;
  const loaded = BEAMS.has(m.kind) || POSTS.has(m.kind) || (m.kind === "wall" && !m.nonBearing);
  if (none && (loaded || (m.kind === "footing" && !m.locations?.length)))
    out.push("No load entered or carried from another member: checked for its own weight only");
  else if (
    (m.kind === "beam" || m.kind === "steelBeam") &&
    x.area?.length &&
    !x.extra?.length &&
    !m.links.length &&
    !x.area.some((a) => a.roofLive || a.snow || a.live?.psf || (a.live?.use && a.live.use !== "none"))
  )
    out.push("Area loads have no live, roof live or snow load: confirm");
  return out;
}
