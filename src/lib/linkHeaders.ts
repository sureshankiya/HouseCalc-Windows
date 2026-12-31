import type { MemberSpec, Project } from "@/engine/project/schema";
import { newId } from "@/engine/project/templates";

type Wall = Extract<MemberSpec, { kind: "wall" }>;
type Link = MemberSpec["links"][number];
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Links each header whose ends are not carried to the jambs of the wall opening of its width on its level, with a
 * stud pack at each jamb, and those packs to the footing under the wall. With no geometry a header is matched by
 * width: span − opening width from 0 to 6 in. (the bearing), the closest; a typical header goes to every opening
 * of its width.
 */
export function linkHeaders(p: Project): { project: Project; linked: string[]; open: string[] } {
  const isLinked = (id: string, support: number) =>
    p.members.some((m) => m.links.some((l) => l.sourceId === id && l.support === support));
  const headers = p.members.filter(
    (m): m is Extract<MemberSpec, { kind: "beam" }> =>
      m.kind === "beam" && m.role === "header" && m.spans.length === 1 && !(isLinked(m.id, 0) && isLinked(m.id, 1)),
  );
  const walls = p.members.filter((m): m is Wall => m.kind === "wall" && !m.nonBearing);
  // each opening takes the header closest to its width
  const take = new Map<string, Array<{ w: Wall; o: Wall["openings"][number] }>>();
  for (const w of walls)
    for (const o of w.openings) {
      const width = o.x2 - o.x1;
      const best = headers
        .filter((h) => h.levelId === w.levelId && h.spans[0] - width >= -0.01 && h.spans[0] - width <= 0.51)
        .sort((a, b) => a.spans[0] - b.spans[0])[0];
      if (best) take.set(best.id, [...(take.get(best.id) ?? []), { w, o }]);
    }
  const open = headers
    .filter((h) => !take.has(h.id))
    .map((h) => `${h.mark}: no wall opening of its width on its level`);
  if (!take.size) return { project: p, linked: [], open };

  // jamb packs added to each wall, at the end of its packs: its header-jamb reactions move up by that many
  const added = new Map<string, number>();
  const linked: string[] = [];
  let members = p.members.map((m) => {
    if (m.kind !== "wall") return m;
    const mine = [...take].flatMap(([hid, at]) => at.filter((a) => a.w.id === m.id).map((a) => ({ hid, o: a.o })));
    if (!mine.length) return m;
    const packs = [...m.packs];
    const links: Link[] = [...m.links];
    for (const { hid, o } of mine) {
      const h = headers.find((x) => x.id === hid)!;
      ([0, 1] as const).forEach((support) => {
        const x = support ? o.x2 : o.x1;
        if (!packs.some((k) => Math.abs(k.x - x) <= 1))
          packs.push({ x, studs: o.jacks ?? 1, label: `Jamb, ${o.label} (${h.mark})` });
        links.push({ id: newId("lk"), kind: "point", sourceId: hid, support, label: `Header ${h.mark}`, x, factor: 1 });
      });
      linked.push(`${h.mark} to ${m.mark} ${o.label}`);
    }
    added.set(m.id, packs.length - m.packs.length);
    return { ...m, packs, links };
  });
  // the new packs down to the footing that carries the wall's base
  const shift = (l: Link) => {
    const w = p.members.find((m) => m.id === l.sourceId);
    const n = added.get(l.sourceId) ?? 0;
    return n && w?.kind === "wall" && l.support > w.packs.length ? { ...l, support: l.support + n } : l;
  };
  members = members.map((m) => {
    const links = m.links.map(shift);
    for (const [wid, n] of added) {
      const base = links.find((l) => l.sourceId === wid && l.support === 0 && l.kind === "line");
      if (!base) continue;
      const w = members.find((x) => x.id === wid) as Wall;
      const old = (p.members.find((x) => x.id === wid) as Wall).packs.length;
      for (let i = old; i < old + n; i++)
        links.push({
          id: newId("lk"),
          kind: "point",
          sourceId: wid,
          support: 1 + i,
          label: w.packs[i].label ?? "Jamb",
          x: r3((base.x1 ?? 0) + w.packs[i].x),
          factor: 1,
        });
    }
    return { ...m, links } as MemberSpec;
  });
  for (const [wid] of added)
    if (!members.some((m) => m.links.some((l) => l.sourceId === wid && l.support === 0)))
      open.push(`${p.members.find((m) => m.id === wid)!.mark}: base not on a footing, jamb packs not carried down`);
  return { project: { ...p, members }, linked, open };
}
