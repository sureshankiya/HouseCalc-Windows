/**
 * Check of the model, as ETABS' Check Model: members drawn twice or over each other, joints a few inches
 * apart that were meant to be one, bearings with nothing below, members without a design. Nothing is changed.
 */

import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { castFailures } from "./frameConcrete";
import { analyseFrame, type FrameResult } from "./frameModel";
import { stripWorst } from "./frameSoil";
import { BEAMS, FLOORS, POSTS } from "./kinds";
import { lateralGaps } from "./lateralModel";
import { findLoadPath, hostOf, instances, type Inst, type LoadPathResult } from "./loadPath";
import { areaBox, areaCorners } from "./model3d";
import {
  centreline,
  isFlush,
  locations,
  shapeOfMember,
  supportsUnder,
  toSeg,
  type Located,
  type LocRef,
  type P2,
} from "./modelEdit";
import { looseRoofs } from "./roof";

export interface Finding {
  kind:
    | "Drawn twice"
    | "Overlap"
    | "Joints apart"
    | "No design"
    | "Not supported"
    | "Span"
    | "Load path"
    | "Concrete frame"
    | "Lateral"
    | "Footing";
  refs: LocRef[];
  text: string;
}

const NEAR = 0.5; // ft: closer than this two joints are taken for one drawn inexactly
const SAME = 0.02;
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const family = (l: Located) =>
  BEAMS.has(l.m.kind) ? "beam" : POSTS.has(l.m.kind) ? "post" : l.m.kind === "cfsWall" ? "wall" : l.m.kind;
const at = (v: P2) => `${fmt(v[0], 2)}, ${fmt(v[1], 2)}`;

/** length two lines share: on one line, or 0 */
function shared(x: Located, y: Located): number {
  const L = dist(x.a, x.b);
  const u: P2 = [(x.b[0] - x.a[0]) / L, (x.b[1] - x.a[1]) / L];
  const off = (v: P2) => Math.abs((v[0] - x.a[0]) * u[1] - (v[1] - x.a[1]) * u[0]);
  if (off(y.a) > 0.1 || off(y.b) > 0.1) return 0;
  const s = [y.a, y.b].map((v) => (v[0] - x.a[0]) * u[0] + (v[1] - x.a[1]) * u[1]);
  return Math.min(L, Math.max(...s)) - Math.max(0, Math.min(...s));
}
/** plan area two framing areas share, sf: the first cut by the four sides of the second */
function sharedArea(x: Located, y: Located): number {
  const box = areaBox(y.m.plan, y.a, y.b);
  let poly = areaCorners(areaBox(x.m.plan, x.a, x.b)).map(box.of);
  for (const [k, lim, sgn] of [
    [0, box.s[0], 1],
    [0, box.s[1], -1],
    [1, box.c[0], 1],
    [1, box.c[1], -1],
  ] as const) {
    const inside = (v: P2) => (v[k] - lim) * sgn;
    poly = poly.flatMap((v, i) => {
      const w = poly[(i + 1) % poly.length];
      const [d, e] = [inside(v), inside(w)];
      const t = d / (d - e);
      return [
        ...(d >= 0 ? [v] : []),
        ...(d * e < 0 ? [[v[0] + t * (w[0] - v[0]), v[1] + t * (w[1] - v[1])] as P2] : []),
      ];
    });
  }
  return (
    Math.abs(
      poly.reduce((s, v, i) => s + v[0] * poly[(i + 1) % poly.length][1] - v[1] * poly[(i + 1) % poly.length][0], 0),
    ) / 2
  );
}

/** what the drawing alone shows */
export function drawingSlips(p: Project): Finding[] {
  const out: Finding[] = [];
  const all = locations(p).map((l) => ({ ...l, shape: shapeOfMember(p, l.id) }));
  const ref = ({ id, k }: LocRef): LocRef => ({ id, k });
  all.forEach((x, i) => {
    for (const y of all.slice(i + 1)) {
      if (family(x) !== family(y) || x.shape !== y.shape || Math.abs(x.z - y.z) > 0.1) continue;
      const names = x.id === y.id ? `${x.m.mark} (locations ${x.k + 1} and ${y.k + 1})` : `${x.m.mark} and ${y.m.mark}`;
      const say = (kind: Finding["kind"], text: string) => out.push({ kind, refs: [ref(x), ref(y)], text });
      const same =
        (dist(x.a, y.a) <= SAME && dist(x.b, y.b) <= SAME) || (dist(x.a, y.b) <= SAME && dist(x.b, y.a) <= SAME);
      if (same) say("Drawn twice", `${names} are at the same place (${at(x.a)})`);
      else if (x.shape === "line" && dist(x.a, x.b) > 0 && shared(x, y) > NEAR)
        say("Overlap", `${names} lie over each other for ${fmtFtIn(shared(x, y))}`);
      else if (x.shape === "area" && x.m.plan!.into !== y.id && y.m.plan!.into !== x.id && sharedArea(x, y) > 1) {
        const roofs = x.m.kind === "rafter" && x.m.plan!.rise && y.m.plan!.rise;
        say(
          "Overlap",
          `${names} cover the same ${fmt(sharedArea(x, y), 0)} sf${roofs ? ". Select both and use Join roofs where one runs into the other" : ""}`,
        );
      }
    }
  });
  for (const r of looseRoofs(p)) {
    const m = p.members.find((x) => x.id === r.id)!;
    const main = p.members.find((x) => x.id === m.plan!.into);
    out.push({
      kind: "Joints apart",
      refs: [r],
      text: main
        ? `${m.mark} is set to run into ${main.mark}, but its ridge does not reach that roof: check its location, height and pitch`
        : `${m.mark} is set to run into a roof that is no longer in the model`,
    });
  }
  // joints: one entry per plan point, posts and pads apart from the lines. Lines are compared with those of
  // their own kind, height and direction only: a beam run to the face of a post, or two walls at a corner,
  // are inches apart on purpose
  const joints: { at: P2; like: string; on: LocRef[]; marks: Set<string> }[] = [];
  for (const l of all.filter((x) => x.shape !== "area")) {
    const angle = Math.round((Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180) / Math.PI + 180) % 180;
    const like = l.shape === "point" ? "point" : [family(l), angle, l.z.toFixed(1)].join();
    for (const v of l.shape === "point" ? [l.a] : [l.a, l.b]) {
      let j = joints.find((x) => x.like === like && dist(x.at, v) <= SAME);
      if (!j) joints.push((j = { at: v, like, on: [], marks: new Set() }));
      j.on.push(ref(l));
      j.marks.add(l.m.mark);
    }
  }
  joints.forEach((x, i) => {
    for (const y of joints.slice(i + 1)) {
      const d = dist(x.at, y.at);
      if (x.like !== y.like || d <= SAME || d > NEAR) continue;
      out.push({
        kind: "Joints apart",
        refs: [...x.on, ...y.on],
        text: `${[...x.marks].join(", ")} at ${at(x.at)} and ${[...y.marks].join(", ")} at ${at(y.at)} are ${fmtFtIn(d)} apart`,
      });
    }
  });
  return out;
}

/** joists drawn straight through a beam at their own height: they are not cut there, so it gets none of their load */
function throughBeams(all: Inst[]): Finding[] {
  const beams = all.filter((i) => BEAMS.has(i.m.kind));
  return all
    .filter((j) => FLOORS.has(j.m.kind) || j.m.kind === "ceilingJoist")
    .flatMap((j) => {
      const c = centreline(j);
      const L = dist(c.a, c.b);
      const u: P2 = [(c.b[0] - c.a[0]) / L, (c.b[1] - c.a[1]) / L];
      const { c: width } = areaBox(j.m.plan, j.a, j.b);
      const half = (width[1] - width[0]) / 2;
      const on = (v: P2) => [
        (v[0] - c.a[0]) * u[0] + (v[1] - c.a[1]) * u[1],
        (v[0] - c.a[0]) * u[1] - (v[1] - c.a[1]) * u[0],
      ];
      return beams.flatMap((b): Finding[] => {
        const [[s1, o1], [s2, o2]] = [on(b.a), on(b.b)];
        const wide = Math.min(half, Math.max(o1, o2)) - Math.max(-half, Math.min(o1, o2));
        if (!isFlush(b, j) || wide < 1 || Math.min(s1, s2) < 0.5 || Math.max(s1, s2) > L - 0.5) return [];
        return [
          {
            kind: "Overlap",
            refs: [
              { id: j.m.id, k: j.k },
              { id: b.m.id, k: b.k },
            ],
            text: `${j.m.mark} runs through ${b.m.mark}, which is at the same height, and puts no load on it. Draw the joists as two areas that end at ${b.m.mark}, or lower ${b.m.mark} under them`,
          },
        ];
      });
    });
}

/** walls and purlins that touch the rafters from below but are not among the supports they are designed on */
const unusedSupports = (all: Inst[]): Finding[] =>
  all.flatMap((r) =>
    supportsUnder(r, all).odd.map(({ on, why }) => ({
      kind: "Load path" as const,
      refs: on.map((i) => ({ id: i.m.id, k: i.k })),
      text: `${[...new Set(on.map((i) => i.m.mark))].join(", ")} under ${r.m.mark} gets no load from the rafters: ${why}`,
    })),
  );

/** the drawing, the design of each placed member and the load path */
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

/** the 3D frame with wind and seismic, where a shear wall stands on beams or posts (else its own checks cover it) */
function overBeams(p: Project, design: ProjectDesign, path: LoadPathResult): boolean {
  if (!design.lateral) return false;
  const every = instances(p, design);
  const on = (w: Inst) => {
    const host = hostOf(w, every)?.wall ?? w;
    return path.hits.some(
      ({ src, recv }) =>
        src.m.id === host.m.id &&
        src.k === host.k &&
        (BEAMS.has(recv.m.kind) || POSTS.has(recv.m.kind)) &&
        [w.a, w.b].some((v) => toSeg(v, recv.a, recv.b) < NEAR),
    );
  };
  return every.some((w) => w.m.kind === "shearWall" && on(w));
}
/** the 3D frame, where a check needs it: shear walls on beams or posts, strip footings on soil springs, cast concrete */
function frameOf(
  p: Project,
  design: ProjectDesign,
  path: LoadPathResult,
): Partial<Pick<FrameResult, "lateral" | "soil" | "concrete">> {
  if (!p.footingSprings && !p.rigidConcrete && !overBeams(p, design, path)) return {};
  try {
    return analyseFrame(p, design);
  } catch {
    return {}; // the frame panel shows why it cannot run
  }
}

export function checkModel(p: Project, design: ProjectDesign): Finding[] {
  const all = locations(p);
  // an issue names a point: the nearest location of a mark drawn at several places
  const placeOf = (id: string, [x, y, z]: readonly number[]): LocRef => {
    const far = (l: Located) => toSeg([x, y], l.a, l.b) + Math.abs(l.z - z);
    const l = all.filter((v) => v.id === id).sort((a, b) => far(a) - far(b))[0];
    return { id, k: l?.k ?? 0 };
  };
  const path = findLoadPath(p, design);
  const every = instances(p, design);
  // a header drawn before headers took the loads over their openings: the wall still has them
  const bare = new Map(
    path.proposals
      .filter((q) => q.status === "elsewhere")
      .map((q) => p.members.find((m) => m.id === q.receiverId)!)
      .filter((m) => m.kind === "beam" && !m.links.length && !m.area.length && !m.walls.length && !m.extra.length)
      .map((m) => [m.id, m]),
  );
  // connected before both slopes of a gable roof were counted on its ridge beam
  const half = path.proposals.flatMap((q) => {
    const m = p.members.find((x) => x.id === q.receiverId)!;
    const has = m.links.filter((l) => l.sourceId === q.sourceId && l.support === q.support);
    return q.link.factor === 2 && has.length && sum(has.map((l) => l.factor)) === 1
      ? [
          {
            kind: "Load path" as const,
            refs: [{ id: m.id, k: 0 }],
            text: `${m.mark} has the ridge reaction of ${q.sourceMark} from one slope only, and rafters bear on it from both sides. Use Connect the load path in Grids & stories, then check ${m.mark} and what carries it`,
          },
        ]
      : [];
  });
  // connected before the slopes of a hip roof loaded the walls under each of them
  const taper = path.proposals.filter(
    (q) =>
      q.link.taper &&
      q.status === "exists" &&
      !p.members.find((x) => x.id === q.receiverId)!.links.some((l) => l.sourceId === q.sourceId && l.taper),
  );
  const flat = [...new Set(taper.map((q) => q.sourceId))].map((id) => ({
    kind: "Load path" as const,
    refs: [{ id, k: 0 }],
    text: `${p.members.find((x) => x.id === id)!.mark}: its hips and valleys are not in the load path. Use Connect the load path in Grids & stories, then check the members under this roof`,
  }));
  const { lateral: frame, soil, concrete } = frameOf(p, design, path);
  const weak = (frame?.members ?? []).filter((m) => !m.pass);
  // one line per mark: its worst location, selecting all that fail
  const worst = weak.filter((m) => {
    const same = weak.filter((q) => q.memberId === m.memberId);
    return m === same.reduce((a, q) => ((q.worst?.ratio ?? 0) > (a.worst?.ratio ?? 0) + 1e-9 ? q : a));
  });
  return [
    ...drawingSlips(p),
    ...flat,
    ...half,
    ...[...bare.values()].map((m) => ({
      kind: "Load path" as const,
      refs: [{ id: m.id, k: 0 }],
      text: `${m.mark} is designed for its own weight only: the loads over its opening are still on the wall. Use Connect the load path in Grids & stories`,
    })),
    ...throughBeams(every),
    ...unusedSupports(every),
    ...lateralGaps(p)
      // on beams and posts: the frame has checked them, below
      .filter(
        (g) =>
          !g.overBeam ||
          !frame?.walls.some((w) => w.carried && g.refs.some((q) => q.id === w.wall.memberId && q.k === w.wall.k)),
      )
      .map(({ refs, text }) => ({ kind: "Lateral" as const, refs, text })),
    ...worst.map((m) => ({
      kind: "Lateral" as const,
      refs: weak.filter((q) => q.memberId === m.memberId).map((q) => ({ id: q.memberId, k: q.k })),
      text: `${m.mark} fails with the overturning of the shear walls on it: ${m.error ?? `${m.worst?.name ?? "design"}${m.worst ? `, D/C ${fmt(m.worst.ratio, 2)}, ${m.way}` : ""}`}. See Wind and seismic under 3D frame analysis`,
    })),
    ...(frame?.walls ?? [])
      .filter((w) => !w.pass && w.carried)
      .map((w) => ({
        kind: "Lateral" as const,
        refs: [{ id: w.wall.memberId, k: w.wall.k }],
        text: `${w.wall.mark} on ${w.on}: hold-down force or drift over its limit with the movement of what it stands on. See Wind and seismic under 3D frame analysis`,
      })),
    ...(concrete ? castFailures(concrete) : []).map(({ memberId, k, text }) => ({
      kind: "Concrete frame" as const,
      refs: [{ id: memberId, k }],
      text: `${text}. See Concrete frame under 3D frame analysis`,
    })),
    ...(soil?.strips ?? [])
      .filter((s) => !s.pass)
      .map((s) => {
        const [name, q] = stripWorst(s);
        const mark = [s.mark, ...s.under].join(" with ");
        return {
          kind: "Footing" as const,
          refs: [{ id: s.memberId, k: s.k }],
          text: s.loose
            ? `${mark} on soil springs lifts off the soil in ${s.loose}: not enough weight on it. See Supports under 3D frame analysis`
            : `${mark} on soil springs fails: ${name}, D/C ${fmt(q.demand / q.capacity, 2)}, ${q.combo}, ${fmt(q.x, 1)} ft from its start. See Supports under 3D frame analysis`,
        };
      }),
    // a member without a design has no reactions, so the load path cannot tell whether it is supported
    ...all
      .filter((l) => l.k === 0 && design.outcomes.get(l.id)?.error)
      .map((l) => ({
        kind: "No design" as const,
        refs: [{ id: l.id, k: 0 }],
        text: `${l.m.mark}: ${design.outcomes.get(l.id)!.error}. Its supports are checked once it is designed.`,
      })),
    ...path.issues.map((i) => ({
      kind: i.gap ? ("Not supported" as const) : ("Span" as const),
      refs: [placeOf(i.memberId, i.at)],
      text: `${i.mark}, ${i.support}: ${i.text}${
        i.gap && i.support === "Ridge"
          ? ". Draw a ridge beam on posts or walls, or set the ridge to a board with ceiling-joist ties in Properties"
          : ""
      }`,
    })),
  ];
}
