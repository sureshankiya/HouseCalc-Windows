/**
 * Model builder: closes the gravity load path of a placed model.
 *
 *  - hip roofs and roofs that run into another get their ridge, hip and valley beams;
 *  - every support with nothing below it gets the member that carries it down: a footing right under
 *    a wall, post or column base; a post (point) or bearing wall (line) from the level below under a
 *    beam end or a joist bearing line, then a footing under that in the next pass;
 *  - every point load landing on a stud wall gets a stud pack (the wall design needs one within 1 ft);
 *  - the load-path links are added after each pass, until nothing is left to close;
 *  - each member the builder added is sized until it passes (posts, stud walls, pads, strip footings).
 *
 * Members it adds are marked: description "Model builder: …" and a VERIFY item (not on the drawings
 * until the engineer confirms them). Supports reported as an elevation slip (something is below in plan
 * at the wrong height) are left for the engineer: adding a member there would hide the input error.
 */

import { designProject } from "@/engine/project/design";
import type { FootingSpec, MemberSpec, PostSpec, Project, WallSpec } from "@/engine/project/schema";
import { newMemberSpec } from "@/engine/project/templates";
import { BEAMS, FLOORS, WALLS as WALL_KINDS } from "./kinds";
import {
  autoLink,
  findLoadPath,
  instances,
  MAX_GAP,
  PLAN_TOL,
  topAt,
  type Inst,
  type LoadPathIssue,
  type P2,
} from "./loadPath";
import { buildModel3D } from "./model3d";
import { inArea, toSeg } from "./modelEdit";
import { closeRoofs } from "./modelRoof";

export const BUILDER_TAG = "Model builder:";
const VERIFY = "existence, location and size — added by the model builder, not on the drawings";
/** a member under a framing bearing stands on the nearest level at least this far below it, ft */
const MIN_STORY = 2;

const POSTS = ["4x4", "4x6", "6x6", "6x8", "8x8"];
const WALLS: [string, number][] = [
  ["2x4", 16],
  ["2x6", 16],
  ["2x6", 12],
  ["2x8", 12],
];

export interface BuildResult {
  project: Project;
  /** what was added, one line each */
  added: string[];
  /** links added */
  links: number;
  /** stud packs added under point loads */
  packs: string[];
  /** builder members that still do not pass at the largest size tried */
  unsized: string[];
  /** gaps left for the engineer (elevation slips, span mismatches) */
  left: LoadPathIssue[];
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const LINES = new Set<MemberSpec["kind"]>([...BEAMS, ...WALL_KINDS]);
const isBuilt = (m: MemberSpec) => m.description.startsWith(BUILDER_TAG);
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

type Datum = { id: string; z: number };

function levelFor(datums: Datum[], z: number, fallback: MemberSpec, stands: (d: Datum) => boolean = () => true) {
  const low = [...datums].sort((a, b) => a.z - b.z)[0];
  const below = datums.filter((d) => d.z <= z - MIN_STORY && (d === low || stands(d))).sort((a, b) => b.z - a.z)[0];
  const d = below ?? low;
  return { z: d && d.z < z ? d.z : 0, levelId: d?.id ?? fallback.levelId };
}

function stamp<T extends MemberSpec>(m: T, why: string): T {
  return { ...m, description: `${BUILDER_TAG} ${why}`, pendingInputs: [VERIFY] };
}

/** the members that close one gap (none when something added earlier in this pass already covers it) */
function close(
  p: Project,
  all: Inst[],
  datums: Datum[],
  g: LoadPathIssue,
  src: MemberSpec,
  added: MemberSpec[],
): MemberSpec[] {
  const gap = g.gap!;
  const S = src.structureId;
  const covered = (pt: P2, top: number) =>
    added.some((m) => {
      const pl = m.plan!;
      const t = m.kind === "post" ? pl.z + m.height : m.kind === "wall" ? pl.z + m.plateHeight : pl.z;
      // beams of different depth that meet at one place: one post, under the deepest
      if (pl.x2 === undefined && m.kind === "post" && t > top - MAX_GAP && t <= top + 0.1)
        return dist([pl.x1, pl.y1], pt) <= PLAN_TOL;
      if (Math.abs(t - top) > 0.1) return false;
      if (pl.x2 === undefined) return dist([pl.x1, pl.y1], pt) <= PLAN_TOL;
      const a: P2 = [pl.x1, pl.y1];
      const b: P2 = [pl.x2, pl.y2 ?? pl.y1];
      const L = dist(a, b) || 1;
      const s = ((pt[0] - a[0]) * (b[0] - a[0]) + (pt[1] - a[1]) * (b[1] - a[1])) / L;
      const off = Math.abs((pt[0] - a[0]) * (b[1] - a[1]) - (pt[1] - a[1]) * (b[0] - a[0])) / L;
      return off <= PLAN_TOL && s >= -PLAN_TOL && s <= L + PLAN_TOL;
    });
  const why = `under ${g.mark} ${g.support}`;
  // light-frame stories above the footing (IBC Table 1809.7 minimum width)
  const stories = Math.min(3, Math.max(1, new Set(datums.filter((d) => d.z >= gap.z - 0.5).map((d) => d.z)).size));
  if (gap.standing && !datums.some((d) => d.z <= gap.z - MIN_STORY)) {
    // on the lowest level a wall, post or column with nothing below: the footing goes right under it
    if (gap.b) {
      if (covered(gap.a, gap.z) && covered(gap.b, gap.z)) return [];
      const f = newMemberSpec(p, "footing", S, src.levelId) as FootingSpec;
      return [
        stamp(
          { ...f, plan: { x1: gap.a[0], y1: gap.a[1], x2: gap.b[0], y2: gap.b[1], z: r3(gap.z) }, B: 1.25, stories },
          `continuous footing ${why}`,
        ),
      ];
    }
    if (covered(gap.a, gap.z)) return [];
    const f = newMemberSpec(p, "pad", S, src.levelId) as FootingSpec;
    return [
      stamp(
        { ...f, plan: { x1: gap.a[0], y1: gap.a[1], z: r3(gap.z) }, B: 1.5, L: 1.5, stories },
        `pad footing ${why}`,
      ),
    ];
  }
  // a beam end or a joist bearing line, or a base on an upper floor: a post or bearing wall from the level below that
  // has a floor, beam or wall there to stand on (a ceiling is not one), else from the lowest level
  const mid: P2 = gap.b ? [(gap.a[0] + gap.b[0]) / 2, (gap.a[1] + gap.b[1]) / 2] : gap.a;
  const lv = levelFor(datums, gap.z, src, (d) =>
    all.some(
      (i) =>
        (FLOORS.has(i.m.kind) ? inArea(i, mid, PLAN_TOL) : LINES.has(i.m.kind) && toSeg(mid, i.a, i.b) <= PLAN_TOL) &&
        Math.abs(topAt(i, mid) - d.z) < MIN_STORY,
    ),
  );
  const H = r3(gap.z - lv.z);
  if (H < 0.5) return [];
  if (gap.b) {
    if (covered(gap.a, gap.z) && covered(gap.b, gap.z)) return [];
    const w = newMemberSpec(p, "wall", S, lv.levelId) as WallSpec;
    return [
      stamp(
        {
          ...w,
          size: WALLS[0][0],
          spacing: WALLS[0][1],
          plateHeight: H,
          length: r3(dist(gap.a, gap.b)),
          plan: { x1: gap.a[0], y1: gap.a[1], x2: gap.b[0], y2: gap.b[1], z: lv.z },
        },
        `bearing wall ${why}`,
      ),
    ];
  }
  if (covered(gap.a, gap.z)) return [];
  const post = newMemberSpec(p, "post", S, lv.levelId) as PostSpec;
  return [
    stamp(
      {
        ...post,
        material: { ...post.material, size: POSTS[0] } as PostSpec["material"],
        height: H,
        plan: { x1: gap.a[0], y1: gap.a[1], z: lv.z },
      },
      `post ${why}`,
    ),
  ];
}

/** over a door or window: its header takes a point load to the jack studs */
export const overOpening = (w: WallSpec, x: number) =>
  w.openings.some((o) => o.jacks && x > o.x1 + 1e-6 && x < o.x2 - 1e-6);

/**
 * Stud packs under point loads on stud walls (the wall design needs one within 1 ft of each). relinked: the
 * links between the members on the model are taken again from the geometry afterwards.
 */
export function addPacks(p: Project, ids?: string[], relinked = false): { project: Project; packs: string[] } {
  const packs: string[] = [];
  const members = p.members.map((m) => {
    if (m.kind !== "wall" || (ids && !ids.includes(m.id))) return m;
    const fixedSupports = 1 + m.packs.length;
    // links to the wall's header-jamb reactions number after the packs: adding a pack would renumber them
    const jambLinked = p.members.some(
      (x) => !(relinked && m.plan && x.plan) && x.links.some((l) => l.sourceId === m.id && l.support >= fixedSupports),
    );
    if (jambLinked) return m;
    const add: { x: number; studs: number; label: string }[] = [];
    for (const l of [...m.links, ...m.extra])
      if (l.kind === "point") {
        const x = l.x ?? 0;
        if (overOpening(m, x) || [...m.packs, ...add].some((k) => Math.abs(k.x - x) <= 1)) continue;
        const src = "sourceId" in l ? (p.members.find((s) => s.id === l.sourceId)?.mark ?? "") : l.label;
        add.push({ x: r3(x), studs: 2, label: `(2) studs under ${src}` });
        packs.push(`${m.mark}: (2) stud pack at ${r3(x)} ft under ${src}`);
      }
    return add.length ? ({ ...m, packs: [...m.packs, ...add] } as WallSpec) : m;
  });
  return { project: { ...p, members }, packs };
}

/** size the builder's members until they pass (or the largest size tried) */
function size(p: Project): { project: Project; unsized: string[] } {
  let q = p;
  for (let pass = 0; pass < 12; pass++) {
    const d = designProject(q);
    let changed = false;
    const members = q.members.map((m) => {
      const o = d.outcomes.get(m.id);
      const ok = o?.result?.pass;
      if (ok || !isBuilt(m)) return m;
      if (m.kind === "post") {
        const i = POSTS.indexOf(m.material.kind === "sawn" ? m.material.size : "");
        if (i >= 0 && i < POSTS.length - 1) {
          changed = true;
          return { ...m, material: { ...m.material, size: POSTS[i + 1] } } as PostSpec;
        }
      }
      if (m.kind === "wall") {
        const i = WALLS.findIndex(([s, sp]) => s === m.size && sp === m.spacing);
        if (i >= 0 && i < WALLS.length - 1) {
          changed = true;
          return { ...m, size: WALLS[i + 1][0], spacing: WALLS[i + 1][1] } as WallSpec;
        }
      }
      if (m.kind === "footing") {
        // the governing check says what to change: bars for steel, depth for flexure / shear, width for soil
        const gov = o?.result?.governing.name ?? "";
        if (/reinforcement|A_s/i.test(gov) && m.rebar?.count && m.rebar.count < 12) {
          changed = true;
          return { ...m, rebar: { ...m.rebar, count: m.rebar.count + 1 } } as FootingSpec;
        }
        if (/flexure|shear|punching/i.test(gov) && m.h < 24) {
          changed = true;
          return { ...m, h: m.h + 2 } as FootingSpec;
        }
        const step = m.type === "pad" ? 0.5 : 0.25;
        const max = m.type === "pad" ? 8 : 4;
        if (m.B + step <= max + 1e-9) {
          changed = true;
          return { ...m, B: r3(m.B + step), L: m.type === "pad" ? r3((m.L ?? m.B) + step) : m.L } as FootingSpec;
        }
      }
      return m;
    });
    // stud packs the builder added: one more stud while the pack fails
    const withPacks = members.map((m) => {
      if (m.kind !== "wall") return m;
      const o = d.outcomes.get(m.id);
      if (!o?.result || o.result.pass) return m;
      const failing = o.result.checks.filter((c) => !c.pass).map((c) => c.name);
      let bumped = false;
      const packs = m.packs.map((k) => {
        if (!k.label?.startsWith("(") || !k.label.includes("studs under")) return k;
        if (!failing.some((n) => n.includes(k.label!)) || k.studs >= 6) return k;
        bumped = true;
        const studs = k.studs + 1;
        return { ...k, studs, label: k.label.replace(/^\(\d\)/, `(${studs})`) };
      });
      if (bumped) changed = true;
      return bumped ? ({ ...m, packs } as WallSpec) : m;
    });
    q = { ...q, members: withPacks };
    if (!changed) break;
  }
  const d = designProject(q);
  const unsized = q.members
    .filter((m) => isBuilt(m) && !d.outcomes.get(m.id)?.result?.pass)
    .map(
      (m) =>
        `${m.mark} (${d.outcomes.get(m.id)?.error ?? d.outcomes.get(m.id)?.result?.governing.name ?? "no result"})`,
    );
  return { project: q, unsized };
}

/** close the load path of the whole model (see the module note) */
export function buildModel(p0: Project, maxPasses = 6): BuildResult {
  const roof = closeRoofs(p0);
  let p = roof.project;
  const added = roof.ids.map((id) => {
    const m = p.members.find((x) => x.id === id)!;
    return `${m.mark} — ${m.description.charAt(0).toLowerCase()}${m.description.slice(1)}`;
  });
  const packs: string[] = [];
  let links = 0;
  let left: LoadPathIssue[] = [];
  for (let pass = 0; pass < maxPasses; pass++) {
    const design = designProject(p);
    const lp = findLoadPath(p, design);
    const fresh = lp.proposals.filter((q) => q.status === "new");
    if (fresh.length) {
      links += fresh.length;
      p = autoLink(p).project;
    }
    const pk = addPacks(p);
    p = pk.project;
    packs.push(...pk.packs);
    left = lp.issues.filter((g) => !g.gap || g.gap.misfit);
    const datums = buildModel3D(p, design)?.datums ?? [];
    const made: MemberSpec[] = [];
    const all = instances(p, design);
    for (const g of lp.issues.filter((x) => x.gap && !x.gap.misfit).sort((x, y) => x.gap!.z - y.gap!.z)) {
      const src = p.members.find((m) => m.id === g.memberId)!;
      for (const m of close({ ...p, members: [...p.members, ...made] }, all, datums, g, src, made)) {
        made.push(m);
        added.push(`${m.mark} — ${m.description.slice(BUILDER_TAG.length + 1)}`);
      }
    }
    if (!made.length && !fresh.length && !pk.packs.length) break;
    p = { ...p, members: [...p.members, ...made] };
  }
  const sized = size(p);
  // sizes can change the reactions' positions very little; links are kept as found
  return { project: sized.project, added, links, packs, unsized: sized.unsized, left };
}
