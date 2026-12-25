/**
 * Copy and paste of placed members (Ctrl+C, Ctrl+V): to another level or place of the project, or to another
 * project of this browser. Sizes, loads and the load path among the copied members go along.
 */

import { memberSpecSchema, type MemberSpec, type Project } from "@/engine/project/schema";
import { duplicateMember } from "@/engine/project/templates";
import { z } from "zod";
import { occupied } from "./modelDraw";
import { addLocation, locations, type LevelRow, type LocRef, type P2 } from "./modelEdit";
import { relink } from "./modelGroup";

const clipSchema = z.object({
  /** the copied members, each with the selected locations only, elevations written out */
  members: z.array(memberSpecSchema).min(1),
  /** their levels: height of the datum above the lowest of them, ft */
  levels: z.record(z.string(), z.number()),
  /** elevation of the lowest of the levels, ft */
  z: z.number(),
  /** lower left corner and upper right corner on plan */
  min: z.tuple([z.number(), z.number()]),
  max: z.tuple([z.number(), z.number()]),
  /** name of the project they come from */
  from: z.string(),
});
export type Clip = z.infer<typeof clipSchema>;

const KEY = "housecalc.clip";
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function clipOf(p: Project, refs: LocRef[], rows: LevelRow[]): Clip | undefined {
  const all = locations(p);
  const sel = [...new Set(refs.map((r) => r.id))].flatMap((id) => {
    const at = all.filter((l) => l.id === id && refs.some((r) => r.id === id && r.k === l.k));
    return at.length ? [{ m: at[0].m, at }] : [];
  });
  if (!sel.length) return undefined;
  const pts = sel.flatMap(({ at }) => at.flatMap((l) => [l.a, l.b]));
  const used = rows.filter((r) => sel.some(({ m }) => m.levelId === r.id));
  const base = Math.min(...used.map((r) => r.z));
  const end = (fn: (...v: number[]) => number): P2 => [fn(...pts.map((q) => q[0])), fn(...pts.map((q) => q[1]))];
  return {
    members: sel.map(({ m, at }) => {
      const [first, ...also] = at.map((l) => ({
        x1: l.a[0],
        y1: l.a[1],
        ...(m.plan!.x2 === undefined ? {} : { x2: l.b[0], y2: l.b[1] }),
        z: l.z,
      }));
      return { ...m, plan: { ...m.plan!, ...first, also: also.length ? also : undefined } } as MemberSpec;
    }),
    levels: Object.fromEntries(used.map((r) => [r.id, r3(r.z - base)])),
    z: base,
    min: end(Math.min),
    max: end(Math.max),
    from: p.info.name,
  };
}

/**
 * Put copied members on a level (what stood on a higher level goes as far above it), at the same place on plan
 * or with the lower left corner at `at`. typical: more places of the same marks, where the project has them.
 */
export function pasteClip(
  p: Project,
  clip: Clip,
  levelId: string,
  rows: LevelRow[],
  mode: "typical" | "new",
  at?: P2,
): { project: Project; refs: LocRef[] } {
  const row = rows.find((r) => r.id === levelId);
  if (!row) return { project: p, refs: [] };
  const [dx, dy, dz] = [at ? at[0] - clip.min[0] : 0, at ? at[1] - clip.min[1] : 0, row.z - clip.z];
  const levelFor = (id: string) =>
    rows.find((r) => r.structureId === row.structureId && Math.abs(r.z - row.z - (clip.levels[id] ?? 0)) < 0.6)?.id ??
    levelId;
  // ids of another project can be the same by chance
  const own = clip.from === p.info.name;
  let q = p;
  const refs: LocRef[] = [];
  const map = new Map<string, string>();
  for (const m of clip.members) {
    const { also = [], ...base } = m.plan!;
    const places = [base, ...also].map((c) => ({
      a: [r3(c.x1 + dx), r3(c.y1 + dy)] as P2,
      b: c.x2 === undefined ? undefined : ([r3(c.x2 + dx), r3((c.y2 ?? c.y1) + dy)] as P2),
      z: r3((c.z ?? base.z) + dz),
    }));
    if (places.some((c) => occupied(p, m.kind, { ...c, b: c.b ?? c.a })))
      throw new Error(`${m.mark} is there already: choose another work level, or click another place`);
    const same = own && q.members.some((x) => x.id === m.id && x.kind === m.kind && x.plan);
    // a shear wall has the force of its own line and place: a mark of its own
    if (mode === "typical" && same && m.kind !== "shearWall") {
      for (const c of places) {
        refs.push({ id: m.id, k: (q.members.find((x) => x.id === m.id)!.plan!.also?.length ?? 0) + 1 });
        q = addLocation(q, m.id, c.a, c.b, c.z);
      }
      continue;
    }
    const [first, ...rest] = places.map((c) => ({
      x1: c.a[0],
      y1: c.a[1],
      ...(c.b ? { x2: c.b[0], y2: c.b[1] } : {}),
      z: c.z,
    }));
    const copy = duplicateMember(q, { ...m, levelId: levelFor(m.levelId), structureId: row.structureId });
    map.set(m.id, copy.id);
    places.forEach((_, k) => refs.push({ id: copy.id, k }));
    const plan = { ...base, ...first, ...(rest.length ? { also: rest } : {}) };
    q = { ...q, members: [...q.members, { ...copy, links: [], plan } as MemberSpec] };
  }
  q = relink(q, { ...p, members: clip.members }, map);
  return { project: tidy(q, map, own), refs };
}

/** what the copies refer to by id: the copy where it came along, else the same member of their own project */
function tidy(p: Project, map: Map<string, string>, own: boolean): Project {
  const made = new Set(map.values());
  const has = new Set([...made, ...(own ? p.members.map((m) => m.id) : [])]);
  const to = (id?: string) => (id === undefined ? undefined : (map.get(id) ?? (has.has(id) ? id : undefined)));
  return {
    ...p,
    members: p.members.map((m) => {
      if (!made.has(m.id)) return m;
      const plan = m.plan!.into && !has.has(m.plan!.into) ? { ...m.plan!, into: undefined } : m.plan;
      const top = m.kind === "shearWall" && m.topFrom ? to(m.topFrom.id) : undefined;
      return {
        ...m,
        plan,
        ...(m.kind === "ceilingJoist" ? { tensionFrom: to(m.tensionFrom) } : {}),
        ...(m.kind === "shearWall"
          ? { upliftFrom: to(m.upliftFrom), topFrom: top ? { ...m.topFrom!, id: top } : undefined }
          : {}),
      } as MemberSpec;
    }),
  };
}

export function saveClip(clip: Clip): void {
  localStorage.setItem(KEY, JSON.stringify(clip));
}

/** the members copied last, in this project or another; undefined when there are none, or not of this version */
export function savedClip(): Clip | undefined {
  try {
    return clipSchema.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null")).data;
  } catch {
    return undefined;
  }
}
