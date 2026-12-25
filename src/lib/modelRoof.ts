/**
 * Tools for roofs of more than one part: join a wing or a dormer to the roof it runs into, draw the ridge, hip and
 * valley beams, and set a dormer on a slope with the framing of its opening. The beams are members like any other;
 * they follow the roofs they were drawn for (followRoofs, called from modelFollow).
 */

import { fmt, fmtFtIn } from "@/engine/core/fmt";
import { sawnDressed } from "@/engine/data/sections";
import { assemblyDesignValue } from "@/engine/loads/dead";
import { roofWindOf } from "@/engine/loads/wind";
import { designProject } from "@/engine/project/design";
import { nextMark } from "@/engine/project/marks";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { duplicateMember, newMemberSpec } from "@/engine/project/templates";
import { passingSizes } from "./autosize";
import { BEAMS } from "./kinds";
import { autoLink, ONE_SHARE, unlinked } from "./loadPath";
import { ownMark } from "./modelDraw";
import { locations, setLocation, type Located, type LocRef, type P2 } from "./modelEdit";
import { sameLoc } from "./modelGroup";
import { looseRoofs, roofLines, roofShapes, slopeAt, type RoofLine } from "./roof";

type Of<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;
type Beam = Of<"beam">;
type Line = ReturnType<typeof roofLines>[number];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const NEAR = 0.5;
const SIDE_WALL = "Side wall of the dormer";
const set = (p: Project, id: string, fn: (m: MemberSpec) => MemberSpec): Project => ({
  ...p,
  members: p.members.map((m) => (m.id === id ? fn(m) : m)),
});
const roofsIn = (p: Project, ids: string[]) =>
  p.members.filter((m): m is Of<"rafter"> => m.kind === "rafter" && ids.includes(m.id) && (m.plan?.rise ?? 0) > 0);

/** the design run and rise of one-slope roofs that end at another roof, and their drawn rectangle, from where they end */
function trimSheds(p: Project): Project {
  const shapes = roofShapes(p);
  let q = p;
  for (const l of locations(p)) {
    const pl = l.m.plan!;
    const to = shapes.get(`${l.id}#${l.k}`)?.reach;
    if (l.m.kind !== "rafter" || pl.roof !== "shed" || !to || (dist(to[0], l.a) < 0.01 && dist(to[1], l.b) < 0.01))
      continue;
    q = setLocation(q, l, to[0].map(r3) as P2, to[1].map(r3) as P2, l.z);
    if (l.k) continue;
    const run = r3(shapes.get(`${l.id}#0`)!.run);
    q = set(q, l.id, (m) => {
      const r = m as Of<"rafter">;
      return { ...r, run, plan: { ...r.plan!, rise: r3((r.rise / 12) * run) } };
    });
  }
  return q;
}

/** let the smaller of the selected roofs run into the larger ones; what was joined, one line each */
export function joinRoofs(p: Project, ids: string[]): { project: Project; joined: string[] } {
  const top = (m: Of<"rafter">) => m.plan!.z + m.plan!.rise!;
  const area = (m: Of<"rafter">) => {
    const l = locations(p).find((x) => x.id === m.id)!;
    return Math.abs((l.b[0] - l.a[0]) * (l.b[1] - l.a[1]));
  };
  const roofs = roofsIn(p, ids).sort((x, y) =>
    Math.abs(top(x) - top(y)) > 0.1 ? top(y) - top(x) : area(y) - area(x) || 0,
  );
  if (roofs.length < 2) throw new Error("Select the rafters of two or more roofs that run into each other");
  let q = set(p, roofs[0].id, (m) => ({ ...m, plan: { ...m.plan!, into: undefined } }) as MemberSpec);
  const joined: string[] = [];
  roofs.slice(1).forEach((w, i) => {
    const main = roofs.slice(0, i + 1).find((a) => {
      const t = set(q, w.id, (m) => ({ ...m, plan: { ...m.plan!, into: a.id } }) as MemberSpec);
      if (looseRoofs(t).some((l) => l.id === w.id)) return false;
      q = t;
      return true;
    });
    if (!main)
      throw new Error(
        `The ridge of ${w.mark} does not run into ${roofs[0].mark}: draw ${w.mark} up to the other roof, with its ridge no higher`,
      );
    joined.push(`${w.mark} into ${main.mark}`);
  });
  return { project: trimSheds(q), joined };
}

/** the beam locations that lie on a roof line, both ends within half a foot */
const onLine = (l: Pick<Located, "a" | "b">, r: Pick<RoofLine, "a" | "b">) =>
  (dist(l.a, r.a) < NEAR && dist(l.b, r.b) < NEAR) || (dist(l.a, r.b) < NEAR && dist(l.b, r.a) < NEAR);
/** beams drawn there already, in one length or several */
const isDrawn = (all: Located[], r: RoofLine) =>
  [0.1, 0.5, 0.9].every((t) => {
    const q = [0, 1].map((k) => r.a[k] + t * (r.b[k] - r.a[k]));
    return all.some((l) => {
      const L = dist(l.a, l.b);
      if (!BEAMS.has(l.m.kind) || L < NEAR) return false;
      const s = ((q[0] - l.a[0]) * (l.b[0] - l.a[0]) + (q[1] - l.a[1]) * (l.b[1] - l.a[1])) / L;
      const off = ((q[0] - l.a[0]) * (l.b[1] - l.a[1]) - (q[1] - l.a[1]) * (l.b[0] - l.a[0])) / L;
      return Math.abs(off) < NEAR && s > 0 && s < L && Math.abs(l.z - r.a[2]) < 3 + Math.abs(r.b[2] - r.a[2]);
    });
  });

const pitchOf = (r: RoofLine) => r3(((r.b[2] - r.a[2]) / (dist(r.a, r.b) || 1)) * 12);
const NAME: Record<RoofLine["role"], string> = {
  ridge: "Ridge beam",
  hip: "Hip beam",
  valley: "Valley beam",
  header: "Header at the dormer",
  trimmer: "Trimmer at the dormer",
};
const sideWall = (wall: NonNullable<RoofLine["wall"]>, psf: number) => ({
  kind: "line" as const,
  type: "D" as const,
  label: SIDE_WALL,
  w: r3(psf * wall.h[0]),
  w2: r3(psf * wall.h[1]),
  x1: r3(wall.x[0]),
  x2: r3(wall.x[1]),
});

/** the beams of these roofs that are not drawn yet; equal ones are locations of one mark */
function drawLines(p: Project, lines: Line[], psf = 0): { project: Project; ids: string[] } {
  let q = p;
  const like = new Map<string, string>();
  const all = locations(p);
  for (const r of lines) {
    if (isDrawn(all, r)) continue;
    const raf = p.members.find((m) => m.id === r.id) as Of<"rafter">;
    const L = dist(r.a, r.b);
    const [a, b] = [r.a, r.b].map((v) => v.map(r3));
    const pitch = pitchOf(r);
    // the header under a dormer's front wall and the one at its back carry different loads
    const back = r.role === "header" && r.key.endsWith("back");
    const key = [r.role, r.of, back, L.toFixed(1), pitch.toFixed(2), r.wall?.h.map((v) => v.toFixed(1))].join("|");
    const same = like.get(key);
    if (same) {
      const loc = { x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
      q = set(q, same, (m) => {
        const pl = m.plan!;
        return {
          ...m,
          plan: { ...pl, also: [...(pl.also ?? []), { ...loc, ...(a[2] === pl.z ? {} : { z: a[2] }) }] },
        } as MemberSpec;
      });
      continue;
    }
    const level = q.structures.flatMap((s) => s.levels).find((v) => v.id === raf.levelId)?.number ?? 1;
    const flush = r.role === "header" || r.role === "trimmer";
    const role = flush ? "flush" : (r.role as "ridge" | "hip" | "valley");
    const main = p.members.find((m) => m.id === raf.plan!.into) as Of<"rafter"> | undefined;
    const cut = flush && main ? main : raf;
    const beam: Beam = {
      ...(newMemberSpec(q, "beam", raf.structureId, raf.levelId) as Beam),
      mark: nextMark(q, role, level),
      description: `${NAME[r.role]}, ${r.of}`,
      role,
      material: { kind: "sawn", species: raf.species, grade: raf.grade, size: cut.size, plies: 2 },
      spans: [r3(L)],
      deflection: raf.deflection,
      ...(pitch ? { pitch } : {}),
      // a trimmer stands in for the rafter at its place
      ...(r.role === "trimmer" && main
        ? {
            area: [
              {
                label: `${main.mark}, ${ONE_SHARE}`,
                trib: r3(main.spacing / 12),
                dead: { basis: "sloped", ...main.dead },
                roofLive: main.roofLive,
                snow: main.snow,
                rise: main.rise,
              },
            ],
          }
        : {}),
      ...(r.wall && psf ? { extra: [sideWall(r.wall, psf)] } : {}),
      plan: { x1: a[0], y1: a[1], x2: b[0], y2: b[1], z: a[2] },
    };
    q = { ...q, members: [...q.members, beam] };
    like.set(key, beam.id);
  }
  return { project: q, ids: [...like.values()] };
}

/**
 * The lightest sizes that pass for new roof beams, each with the ones it carries in place. A beam of the roof is at
 * least as deep as the plumb cut of the rafters on it.
 */
function sizeBeams(p: Project, ids: string[]): { project: Project; failing: string[] } {
  let linked = autoLink(unlinked(p)).project;
  const failing: string[] = [];
  for (const id of designProject(linked).order.filter((x) => ids.includes(x))) {
    const m = linked.members.find((x) => x.id === id) as Beam;
    const raf = linked.members.flatMap((x) =>
      x.kind === "rafter" && m.links.some((l) => l.sourceId === x.id)
        ? [(sawnDressed(x.size).d * Math.hypot(12, m.role === "flush" ? 0 : x.rise)) / 12]
        : [],
    );
    const deep = Math.max(0, ...raf) - 0.01;
    const depth = (x: MemberSpec) => {
      const mat = (x as Beam).material;
      return mat.kind === "sawn" ? sawnDressed(mat.size).d : mat.d;
    };
    const best = passingSizes(linked, m, 1, (x) => depth(x) >= deep)[0];
    if (!best) failing.push(m.mark);
    else linked = set(linked, id, () => best.member);
  }
  const size = new Map(linked.members.map((m) => [m.id, m]));
  return {
    project: {
      ...p,
      members: p.members.map((m) =>
        ids.includes(m.id) ? ({ ...m, material: (size.get(m.id) as Beam).material } as MemberSpec) : m,
      ),
    },
    failing,
  };
}

/** draw and size the ridge, hip and valley beams (and dormer framing) of the roofs; none selected: of every roof */
export function addRoofBeams(
  p: Project,
  ids: string[],
): { project: Project; marks: string[]; failing: string[]; refs: LocRef[] } {
  const roofs = roofsIn(p, ids.length ? ids : p.members.map((m) => m.id)).filter((m) => m.status === "new");
  if (!roofs.length) throw new Error("Draw the rafters of the roof first");
  // with a wing, the roof it runs into and the other way round
  const on = new Set(roofs.map((m) => m.id));
  const lines = roofLines(p).filter((l) => on.has(l.id) || on.has(p.members.find((m) => m.id === l.id)!.plan!.into!));
  if (!lines.length) throw new Error(`${roofs.map((m) => m.mark).join(", ")}: one slope has no ridge, hip or valley`);
  let q = p;
  // on a ridge board the rafters lean on each other: with a ridge beam they hang from it
  for (const id of new Set(lines.map((l) => l.id)))
    if (roofsIn(p, [id])[0]?.ridge === "board")
      q = set(q, id, (m) => ({ ...(m as Of<"rafter">), ridge: "beam" }) as MemberSpec);
  const made = drawLines(q, lines);
  if (!made.ids.length) throw new Error("The ridge, hip and valley beams of these roofs are drawn already");
  const sized = sizeBeams(made.project, made.ids);
  const members = made.ids.map((id) => sized.project.members.find((m) => m.id === id)!);
  return {
    project: sized.project,
    marks: members.map((m) => m.mark),
    failing: sized.failing,
    refs: members.flatMap((m) => [m, ...(m.plan!.also ?? [])].map((_, k) => ({ id: m.id, k }))),
  };
}

/** the beams that hip and joined roofs still need, drawn and with the rafters on them (for the model builder) */
export function closeRoofs(p: Project): { project: Project; ids: string[] } {
  const on = p.members.filter((m) => m.kind === "rafter" && (m.plan?.roof === "hip" || m.plan?.into));
  if (!on.some((m) => m.status === "new")) return { project: p, ids: [] };
  const before = new Set(p.members.map((m) => m.id));
  let project: Project;
  try {
    ({ project } = addRoofBeams(
      p,
      on.map((m) => m.id),
    ));
  } catch {
    return { project: p, ids: [] }; // all drawn already
  }
  const ids = project.members.filter((m) => !before.has(m.id)).map((m) => m.id);
  const rafters = new Set(project.members.filter((m) => m.kind === "rafter" && m.plan).map((m) => m.id));
  const members = project.members.map(
    (m) => ({ ...m, links: m.links.filter((l) => !rafters.has(l.sourceId)) }) as MemberSpec,
  );
  return { project: autoLink({ ...project, members }).project, ids };
}

export interface DormerOptions {
  roof: "gable" | "shed";
  /** height of the front wall over the roof, ft, and pitch in 12 */
  height: number;
  rise: number;
}
/**
 * A dormer on a slope: a and b are the two ends of its front wall. Its rafters run back into the slope as far as
 * their height takes them; the front wall stands on a header and the sides on trimmers from the eave to the ridge.
 */
export function addDormer(
  p: Project,
  ref: LocRef,
  a: P2,
  b: P2,
  o: DormerOptions,
): { project: Project; mark: string; marks: string[]; refs: LocRef[]; failing: string[] } {
  const l = locations(p).find((x) => sameLoc(x, ref));
  if (l?.m.kind !== "rafter" || !(l.m.plan!.rise ?? 0)) throw new Error("Draw the dormer over the rafters of a roof");
  const main = l.m;
  if (main.ridge === "board")
    throw new Error(
      `${main.mark} leans on a ridge board, which cannot carry the trimmers of a dormer: set the ridge to a beam first`,
    );
  const s = slopeAt(p, ref, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  if (!s) throw new Error(`Draw the front of the dormer on a slope of ${main.mark}`);
  const [p1, p2] = [s.of(a), s.of(b)];
  const c = [Math.min(p1[0], p2[0]), Math.max(p1[0], p2[0])];
  if (c[1] - c[0] < 2) throw new Error("A dormer is at least 2 ft wide: draw its front along the eave");
  if (o.roof === "shed" && o.rise >= s.pitch)
    throw new Error(`A shed dormer is flatter than the roof it runs into (${fmt(s.pitch, 1)}:12)`);
  // at the outer wall the front of the dormer is that wall carried up
  const d = (p1[1] + p2[1]) / 2 < NEAR ? 0 : (p1[1] + p2[1]) / 2;
  const depth = sawnDressed(main.size).d / 12;
  const base = r3(s.z(d) - (d ? 0 : depth));
  const plate = r3(base + o.height);
  const width = c[1] - c[0];
  const shed = o.roof === "shed";
  const dirUp = Math.abs(s.up[0] * s.u[0] + s.up[1] * s.u[1]) > 0.5 ? s.dir : s.dir === "X" ? "Y" : "X";
  const [e, f] = [s.at([c[0], d]), s.at([c[1], d + 1])].map((v) => v.map(r3) as P2);
  const run = shed ? 1 : r3(width / 2);
  const { also: _also, s0: _s0, into: _into, ...plan } = main.plan!;
  void [_also, _s0, _into];
  const rafter: Of<"rafter"> = {
    ...(duplicateMember(p, main) as Of<"rafter">),
    links: [],
    description: `Rafters of the dormer in ${main.mark}`,
    rise: o.rise,
    run,
    ridge: "beam",
    gable: !shed,
    windRoof: main.windRoof && roofWindOf(o.rise, o.roof),
    plan: {
      ...plan,
      x1: e[0],
      y1: e[1],
      x2: f[0],
      y2: f[1],
      z: r3(plate + depth),
      dir: shed ? dirUp : dirUp === "X" ? "Y" : "X",
      roof: o.roof,
      rise: r3((o.rise / 12) * run),
      into: main.id,
    },
  };
  let q: Project = { ...p, members: [...p.members, rafter] };
  // its ridge, or the high side of a shed, has to end on the slope
  const most = Math.floor((s.z(s.top) - depth - base - (o.rise / 12) * (shed ? s.top - d : width / 2)) * 10) / 10;
  if (o.height > most)
    throw new Error(
      `The dormer would pass over the ridge of ${main.mark}: ${most >= 1 ? `its front wall can be ${fmtFtIn(most)} high here` : "there is no room for it here"}. A flatter dormer, or one further down the slope, can be higher`,
    );
  q = trimSheds(q);
  const [w1, w2] = [s.at([c[0], d]), s.at([c[1], d])].map((v) => v.map(r3) as P2);
  const wall = newMemberSpec(q, "wall", main.structureId, main.levelId) as Of<"wall">;
  const front: Of<"wall"> = {
    ...wall,
    description: `Front wall of the dormer in ${main.mark}`,
    size: "2x4",
    plateHeight: o.height,
    length: r3(width),
    plan: { x1: w1[0], y1: w1[1], x2: w2[0], y2: w2[1], z: base },
  };
  q = { ...q, members: [...q.members, front] };
  const as = p.assemblies.find((x) => x.id === front.self.assemblyId);
  const lines = roofLines(q).filter((x) => x.id === rafter.id);
  const made = drawLines(q, lines, as ? assemblyDesignValue(as) : (front.self.psf ?? 0));
  const sized = sizeBeams(made.project, made.ids);
  const ids = [rafter.id, front.id, ...made.ids];
  return {
    project: sized.project,
    mark: rafter.mark,
    marks: [front.mark, ...made.ids.map((id) => made.project.members.find((m) => m.id === id)!.mark)],
    failing: sized.failing,
    refs: locations(sized.project)
      .filter((x) => ids.includes(x.id))
      .map(({ id, k }) => ({ id, k })),
  };
}

/**
 * After an edit of a roof: a changed pitch taken to the drawn rise, rafters of another depth kept on their plate,
 * and the beams that lay on its ridges, hips, valleys and dormer openings (with the front wall of the dormer)
 * brought to where those are now. A beam moved in the same edit stays as it is.
 */
export function followRoofs(before: Project, edited: Project): Project {
  const was = new Map(before.members.map((m) => [m.id, m]));
  if (!edited.members.some((m) => m.kind === "rafter" && m.plan && was.get(m.id) !== m)) return edited;
  let p = edited;
  for (const m of edited.members) {
    const o = was.get(m.id);
    if (m.kind !== "rafter" || o?.kind !== "rafter" || !m.plan || !o.plan) continue;
    const up = (sawnDressed(m.size).d - sawnDressed(o.size).d) / 12;
    if (up && m.plan.z === o.plan.z)
      p = set(p, m.id, (x) => {
        const also = x.plan!.also?.map((c) => (c.z === undefined ? c : { ...c, z: r3(c.z + up) }));
        return { ...x, plan: { ...x.plan!, z: r3(x.plan!.z + up), ...(also ? { also } : {}) } } as MemberSpec;
      });
    if (!m.plan.rise || o.plan.rise !== m.plan.rise) continue;
    const at = (x: typeof m) => (x.rise / 12) * x.run;
    if (Math.abs(at(o) - o.plan.rise) > 0.02 || m.rise === o.rise) continue;
    p = set(p, m.id, (x) => ({ ...x, plan: { ...x.plan!, rise: r3(at(m)) } }) as MemberSpec);
  }
  p = trimSheds(p);
  const old = new Map(roofLines(before).map((l) => [l.key, l]));
  const moved = roofLines(p).flatMap((l) => {
    const o = old.get(l.key);
    const same = o && [0, 1, 2].every((k) => Math.abs(o.a[k] - l.a[k]) < 0.002 && Math.abs(o.b[k] - l.b[k]) < 0.002);
    return o && !same ? [{ o, l }] : [];
  });
  if (!moved.length) return p;
  const drawn = locations(before);
  const pitches = new Map<string, Map<number, number>>();
  for (const x of locations(p)) {
    const w = drawn.find((d) => sameLoc(d, x));
    if (
      (x.m.kind !== "beam" && x.m.kind !== "wall") ||
      !w ||
      dist(w.a, x.a) > 0.002 ||
      dist(w.b, x.b) > 0.002 ||
      w.z !== x.z
    )
      continue;
    const hit = moved.find(({ o }) => onLine(w, o) && Math.abs(Math.min(o.a[2], o.b[2]) - w.z) < NEAR);
    if (!hit || (x.m.kind === "wall" && hit.l.role !== "header")) continue;
    const { o, l } = hit;
    const [i, j] = dist(w.a, o.a) <= dist(w.a, o.b) ? (["a", "b"] as const) : (["b", "a"] as const);
    const to = (v: P2, k: "a" | "b") => [0, 1].map((n) => r3(l[k][n] + v[n] - o[k][n])) as P2;
    p = setLocation(p, x, to(x.a, i), to(x.b, j), r3(l[i][2] + w.z - o[i][2]));
    if (i === "a" && x.m.kind === "beam") pitches.set(x.id, (pitches.get(x.id) ?? new Map()).set(x.k, pitchOf(l)));
    if (l.wall)
      p = set(p, x.id, (m) => ({
        ...(m as Beam),
        extra: (m as Beam).extra.map((v) =>
          v.label === SIDE_WALL && o.wall ? sideWall(l.wall!, (v.w ?? 0) / o.wall.h[0]) : v,
        ),
      }));
  }
  for (const [id, at] of pitches) {
    const m = p.members.find((x) => x.id === id) as Beam;
    const own = at.get(0) ?? m.pitch ?? 0;
    // a location at another slope than the first is a beam of its own
    for (let k = m.plan!.also?.length ?? 0; k > 0; k--) {
      const v = at.get(k) ?? m.pitch ?? 0;
      if (Math.abs(v - own) < 0.02) continue;
      const r = ownMark(p, { id, k });
      p = set(r.project, r.id, (x) => ({ ...(x as Beam), pitch: v }));
    }
    p = set(p, id, (x) => ({ ...(x as Beam), pitch: own || undefined }));
  }
  return p;
}
