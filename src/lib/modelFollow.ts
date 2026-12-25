/**
 * The design follows the model, as in an analysis program: after an edit in the 3D model, members whose
 * design lengths, spans and load path agreed with the drawn geometry before the edit are brought back
 * into agreement with it. What was entered on purpose — a design length that differs from the drawn
 * one, links the geometry does not show — is never touched.
 */

import { fmtFtIn } from "@/engine/core/fmt";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { lateralFromModel, ownShearWalls, takeLateral } from "./lateralModel";
import { autoLink, placedLinks, unlinked, type RawHit } from "./loadPath";
import { lengthChecks, setLengthFromModel, type LengthCheck } from "./modelEdit";
import { addPacks, overOpening } from "./modelBuilder";
import { ownMark } from "./modelDraw";
import { followRoofs } from "./modelRoof";
import { fitStairs } from "./stairs";

/** every location as a member of its own, id "<id>#<k>", so each is checked */
const byLocation = (p: Project): Project => ({
  ...p,
  members: p.members.flatMap((m): MemberSpec[] => {
    if (!m.plan?.also?.length) return [{ ...m, id: `${m.id}#0` }];
    const { also, ...plan } = m.plan;
    return [plan, ...also.map((c) => ({ ...plan, ...c }))].map((pl, k) => ({ ...m, id: `${m.id}#${k}`, plan: pl }));
  }),
});

/** a design length is the drawn one within 5/8 in. */
const TOL = 0.05;
const checksOf = (p: Project) => {
  const by = new Map<string, LengthCheck[]>();
  for (const c of lengthChecks(byLocation(p), TOL)) {
    const id = c.id.slice(0, c.id.lastIndexOf("#"));
    by.set(id, [...(by.get(id) ?? []), c]);
  }
  return by;
};
/** the one design covers this location: not longer than designed, and on the same supports */
const covered = (c: LengthCheck) => c.drawn <= c.design && c.field !== "spans";
const locK = (c: LengthCheck) => Number(c.id.slice(c.id.lastIndexOf("#") + 1));
const fieldOf = (c: LengthCheck) => (c.field === "spans" ? "span" : c.field);
const count = (m: MemberSpec) => 1 + (m.plan?.also?.length ?? 0);

const linkKeys = (p: Project) => {
  const placed = placedLinks(p);
  const r = (v?: number) => (v === undefined ? "" : v.toFixed(1));
  return p.members
    .flatMap((m) =>
      placed(m).map((l) =>
        [m.id, l.sourceId, l.support, l.kind, l.factor, r(l.x), r(l.x1), r(l.x2), l.taper?.map(r)].join("|"),
      ),
    )
    .sort()
    .join();
};

/** projects whose load path is the one their geometry gives (made here, or found so) */
const connected = new WeakMap<Project, boolean>();
/** the links between the placed members are exactly those the geometry gives (true with none placed) */
export function isConnected(p: Project): boolean {
  let v = connected.get(p);
  if (v === undefined) connected.set(p, (v = linkKeys(p) === linkKeys(autoLink(unlinked(p)).project)));
  return v;
}

/** a stud pack made here whose beam or post has moved away or is deleted, or that a door or window has taken the place of */
const stale = (m: MemberSpec, before: (MemberSpec | undefined)[]) => {
  if (m.kind !== "wall") return undefined;
  const loaded = (w: MemberSpec | undefined, x: number) =>
    !!w?.links.some((l) => l.kind === "point" && Math.abs((l.x ?? 0) - x) <= 1);
  const packs = m.packs.filter(
    (k) =>
      !/^\(\d+\) studs under /.test(k.label ?? "") ||
      (!overOpening(m, k.x) && (loaded(m, k.x) || !before.some((w) => loaded(w, k.x)))),
  );
  return packs.length < m.packs.length ? { ...m, packs } : undefined;
};

const STEEL = new Set<MemberSpec["kind"]>(["steelBeam", "steelColumn"]);
const CONCRETE = new Set<MemberSpec["kind"]>(["masonryWall", "concreteBeam", "concreteColumn", "footing"]);
/** the bearing check of a steel beam for what is under it on the model: steel, concrete, or the post drawn there */
function seated(p: Project, hits: RawHit[]): Project {
  const under = new Map(hits.map((h) => [`${h.src.m.id}|${h.support}`, h.recv.m]));
  const members = p.members.map((m) => {
    if (m.kind !== "steelBeam" || !m.plan) return m;
    const n = Math.max(m.bearing.length, m.spans.length + 1);
    const bearing = Array.from({ length: n }, (_, k) => {
      const now = m.bearing[k] ?? m.bearing[m.bearing.length - 1];
      const r = under.get(`${m.id}|${k}`);
      const support =
        r && (STEEL.has(r.kind) ? ("steel" as const) : CONCRETE.has(r.kind) ? ("concrete" as const) : undefined);
      if (support) return now.support === support ? now : { lb: now.lb, support };
      if (r?.kind !== "post" || r.material.kind !== "sawn") return now;
      const { species, grade, size } = r.material;
      return { lb: now.lb, support: "post" as const, species, grade, size };
    });
    return JSON.stringify(bearing) === JSON.stringify(m.bearing) ? m : { ...m, bearing };
  });
  return members.some((m, i) => m !== p.members[i]) ? { ...p, members } : p;
}

/**
 * The load path of the placed members taken again from the geometry; links to members off the model stay.
 * A point load on a stud wall gets its (2) studs: without them the wall has no design, and what it carries
 * does not reach the members below. before: the project ahead of the edit, with the links to members deleted in it.
 */
export function reconnect(p: Project, before = p): Project {
  let { project, hits } = autoLink(unlinked(p));
  const was = [p, before].map((q) => new Map(q.members.map((m) => [m.id, m])));
  const less = project.members.map(
    (m) =>
      stale(
        m,
        was.map((w) => w.get(m.id)),
      ) ?? m,
  );
  if (less.some((m, i) => m !== project.members[i]))
    ({ project, hits } = autoLink(unlinked({ ...project, members: less })));
  // a wall that gets its design passes point loads on to the wall below: once per story
  for (let i = 0; i < 12; i++) {
    const r = addPacks(
      project,
      project.members.filter((m) => m.plan).map((m) => m.id),
      true,
    );
    if (!r.packs.length) break;
    ({ project, hits } = autoLink(unlinked(r.project)));
  }
  project = seated(project, hits);
  connected.set(project, true);
  return project;
}

const spansText = (v: number[]) =>
  v
    .filter(Boolean)
    .map((x) => fmtFtIn(x))
    .join(" + ");
/** the drawn length of a check, a beam on several supports as its spans */
export const drawnText = (c: LengthCheck) =>
  c.layout ? spansText([c.layout.left, ...c.layout.spans, c.layout.right]) : fmtFtIn(c.drawn);
export const designText = (c: LengthCheck) => (c.now ? spansText(c.now) : fmtFtIn(c.design));

/**
 * Design lengths that agreed with the model before the edit, set from it again. A mark drawn at several
 * places is designed for its longest; a place that outgrows it gets a mark of its own. sizesOnly: heights
 * of the members the edit did not touch (a beam above became deeper).
 */
function settle(before: Project, after: Project, sizesOnly = false): { project: Project; notes: string[] } {
  const old = checksOf(before);
  const was = new Map(before.members.map((m) => [m.id, m]));
  const edited = new Map(after.members.map((m) => [m.id, m]));
  const notes: string[] = [];
  let p = after;
  // a length set here changes what is clear below it: a few rounds settle it
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const [id, all] of checksOf(p)) {
      for (const field of new Set(all.map(fieldOf))) {
        const list = all.filter((c) => fieldOf(c) === field);
        const o = was.get(id);
        if (sizesOnly && (field !== "height" || !o || o !== edited.get(id))) continue;
        if (o) {
          // entered on purpose: a member not on the model before, or a design with a length of its own
          const w = (old.get(id) ?? []).filter((c) => fieldOf(c) === field);
          if (!o.plan || w.length === count(o) || !w.every(covered)) continue;
        }
        const set = (q: Project, to: string, c: LengthCheck) => {
          notes.push(`${q.members.find((x) => x.id === to)!.mark} ${field} ${drawnText(c)}`);
          changed = true;
          return setLengthFromModel(q, { ...c, id: to });
        };
        const top = list.reduce((x, c) => (c.drawn > x.drawn ? c : x));
        const slight = field === "height" && top.drawn > top.design && top.drawn - top.design <= 1;
        if (slight || list.length === count(p.members.find((x) => x.id === id)!)) {
          if (top.settable) p = set(p, id, top);
          continue;
        }
        const out = list.filter((c) => !covered(c) && c.settable).sort((a, b) => locK(b) - locK(a));
        for (const c of out) {
          const r = ownMark(p, { id, k: locK(c) });
          p = set(r.project, r.id, c);
        }
        // the locations are renumbered: other lengths of this member in the next round
        if (out.length) break;
      }
    }
    if (!changed) break;
  }
  return { project: p, notes: [...new Set(notes)] };
}

const shearWalls = (p: Project) => p.members.filter((m) => m.kind === "shearWall" && m.plan).length;

/** projects brought along already */
const followed = new WeakSet<Project>();
/** the lateral model brought along; the links between the members are as they were */
function withLateral(r: { project: Project; notes: string[] }): { project: Project; notes: string[] } {
  const l = lateralFromModel(r.project);
  const v = connected.get(r.project);
  if (v !== undefined) connected.set(l.project, v);
  followed.add(l.project);
  return { project: l.project, notes: [...r.notes, ...l.notes] };
}

/**
 * An edit of the model, with the design lengths, the load path and the lateral model (when it is taken from
 * the model) brought along. The first shear wall drawn switches the lateral analysis on: it has no design without.
 */
export function follow(before: Project, edited: Project): { project: Project; notes: string[] } {
  if (edited === before) return { project: edited, notes: [] };
  const roofed = fitStairs(followRoofs(before, edited));
  const first = !edited.lateral?.enabled && shearWalls(edited) > 0 && !shearWalls(before);
  const after = first ? takeLateral(roofed) : roofed;
  const r = settle(before, after.lateral?.fromModel ? ownShearWalls(after) : after);
  if (first) r.notes.unshift("wind and seismic analysis on, from the drawn walls, floors and roof");
  if (!isConnected(before)) return withLateral(r);
  const project = reconnect(r.project, before);
  const had = new Map(r.project.members.map((m) => [m.id, m.kind === "wall" ? m.packs.length : 0]));
  for (const m of project.members)
    if (m.kind === "wall" && m.packs.length > had.get(m.id)!)
      r.notes.push(
        `${m.mark} ${m.packs
          .slice(had.get(m.id))
          .map((k) => `${k.label} at ${fmtFtIn(k.x)}`)
          .join(", ")}`,
      );
  return withLateral({ ...r, project });
}

/**
 * Any other edit: a size changed in the properties changes the clear height of the walls and posts below, and
 * the lateral model taken from the members.
 */
export function followSizes(before: Project, after: Project): Project {
  if (after === before || !after.members.some((m) => m.plan)) return after;
  if (followed.has(after)) return after;
  const was = new Map(before.members.map((m) => [m.id, m]));
  // what a roof carries and rests on changes with its slopes, and the length of a flight with its risers and treads
  const moved = after.members.some((m) => {
    const o = was.get(m.id);
    if (m.kind === "stair") return !!m.plan && m !== o;
    if (m.kind !== "rafter" || o?.kind !== "rafter") return false;
    return m.plan !== o.plan || (!!m.plan && (m.rise !== o.rise || m.size !== o.size));
  });
  if (moved || (after.lateral?.fromModel && ownShearWalls(after) !== after)) return follow(before, after).project;
  const project = after.members === before.members ? after : settle(before, after, true).project;
  return withLateral({ project, notes: [] }).project;
}
