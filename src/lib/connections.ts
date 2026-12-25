/**
 * Connections of the model: every joint of the load path (one member bearing on another), with the connection it
 * needs, the demand on it from the supported member's reaction (unfactored by load type, governing ASD downward and
 * net uplift), what makes it, and every place on the model it occurs at:
 *  - a connection designed in the project for that support (connector, shear tab, base plate, bearing plate), or
 *  - the lightest hardware in the project list whose catalogue allowables cover the demand, or
 *  - "select": no hardware with entered allowables fits (capacities are never assumed), or
 *  - code fastening / a typical detail, where nothing has to be sized.
 * Joints of the same type, size and hardware share one mark (C1, C2 …).
 */

import { asdCombinations, combine, loadDurationFactor, relevantCombinations } from "@/engine/core/combos";
import { fmt } from "@/engine/core/fmt";
import { LOAD_TYPES, type LoadType, type LoadVector } from "@/engine/core/loads";
import { downCapacity, hardwareLabel, type HardwareItem, type HardwareKind } from "@/engine/data/hardware";
import { steelGrade, steelShape } from "@/engine/data/steel";
import { asce7Of } from "@/engine/members/common";
import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { newMemberSpec } from "@/engine/project/templates";
import { passingSizes } from "./autosize";
import { AREAS, BEAMS, isBeam, POSTS, TRUSSES, WALLS } from "./kinds";
import { designSeg, findLoadPath, instances, JACKS, topAt, type Inst, type P2, type RawHit } from "./loadPath";
import { areaBox, dressed, type Stick, type Vec, woodSection } from "./model3d";
import { stringersOf } from "./stairs";

/** how a joint is made: sets its shape in the model, its detail and its place in the schedule */
export type JointCode =
  | "hanger"
  | "cap"
  | "base"
  | "tie"
  | "seat"
  | "jack"
  | "saddle"
  | "studs"
  | "jamb"
  | "gable"
  | "onBeam"
  | "sole"
  | "sill"
  | "holddown"
  | "ledger"
  | "track"
  | "shearTab"
  | "capPlate"
  | "bearingPlate"
  | "basePlate"
  | "clip"
  | "trussSeat"
  | "pocket"
  | "cast"
  | "dowels"
  | "hipSeat"
  | "bearing";

/** one place of a joint on the model */
export interface JointPlace {
  /** the bearing, at the underside of the supported member; a line of them runs to `to` */
  at: Vec;
  to?: Vec;
  /** distances along the line of each member seated on it, ft */
  along?: number[];
  /** from the support into the supported member, on plan */
  dir: P2;
  /** supported member's width and depth, half the support's width, ft */
  w: number;
  d: number;
  t: number;
  /** location numbers of the supported member and of the support */
  k: number;
  recvK: number;
}

export interface Joint {
  /** typical connection: C1, C2 … */
  mark: string;
  code: JointCode;
  receiverId: string;
  receiverMark: string;
  sourceId: string;
  sourceMark: string;
  support: number;
  supportName: string;
  /** connection type, e.g. "Face-mount hanger, each member" */
  type: string;
  /** hardware kind to look up, when the joint takes a catalogue connector */
  kind?: HardwareKind;
  /** demand per connection: lb (per member), or plf for a wall base */
  unit: "lb" | "plf";
  R: LoadVector;
  down: { R: number; combo: string; CD: number };
  uplift?: { R: number; combo: string };
  /** connection designed in the project, suggested hardware, or what makes the joint */
  hardware: string;
  /** fasteners of the hardware, or of the code fastening */
  fasteners?: string;
  status: "designed" | "suggested" | "select" | "by design" | "schedule";
  /** suggested hardware id (status "suggested") */
  hardwareId?: string;
  /** the connection member the "Create connections" command makes for it */
  creates?: "connector" | "steelConnection" | "basePlate" | "beamBearing";
  /** member that designs the connection */
  designId?: string;
  dc?: number;
  /** allowable of the hardware for the governing direction, lb */
  capacity?: number;
  places: JointPlace[];
}

export const JOINT_NAME: Record<JointCode, string> = {
  hanger: "Hanger",
  cap: "Post cap",
  base: "Post base",
  tie: "Rafter / truss tie",
  seat: "Joist bearing",
  jack: "Jack rafter",
  hipSeat: "Hip / valley beam",
  saddle: "Column saddle",
  studs: "Stud pack",
  jamb: "Header at jamb",
  gable: "Ridge post",
  onBeam: "Post on framing",
  sole: "Sole plate",
  sill: "Sill anchorage",
  holddown: "Hold-down",
  ledger: "Ledger",
  track: "Track anchorage",
  shearTab: "Shear tab",
  capPlate: "Column cap plate",
  bearingPlate: "Bearing plate",
  basePlate: "Base plate",
  clip: "Purlin clip",
  trussSeat: "Truss seat",
  pocket: "Beam pocket",
  cast: "Cast-in-place joint",
  dowels: "Dowels",
  bearing: "Bearing",
};

/** width and depth of a wood member's section, in */
export function sectionIn(m: MemberSpec): { b: number; d: number } | undefined {
  if (m.kind === "beam" || m.kind === "post" || m.kind === "stair") return woodSection(m.material);
  if ("size" in m && typeof m.size === "string") return dressed(m.size);
  return undefined;
}

const sizeOf = (m: MemberSpec): string =>
  (m.kind === "post" || m.kind === "beam") && m.material.kind === "sawn"
    ? m.material.size
    : "size" in m && typeof m.size === "string"
      ? m.size
      : "";

/** hardware made for the member: by its own dimensions, else (a list entered by hand) by a size named in its text */
function fits(h: HardwareItem, src: MemberSpec, recv: MemberSpec, place?: JointPlace): boolean {
  // the slope and the notches of a stringer take a hanger made for them
  if (src.kind === "stair" && !/stair|stringer/i.test(h.description)) return false;
  const s = sectionIn(src) ?? (place && { b: place.w * 12, d: place.d * 12 });
  if (h.size && s) {
    const near = (made: number, is: number) => made > is - 0.03 && made < is + 0.25;
    if (h.size.seat !== undefined && !near(h.size.seat, s.b)) return false;
    if (h.kind === "hanger") {
      // at least 60 % of the joist's depth, for its lateral restraint; never over it
      if (h.size.H !== undefined && (h.size.H > s.d + 0.1 || h.size.H < 0.6 * s.d - 0.1)) return false;
      const iJoist = h.model.startsWith("IUS");
      if (iJoist !== (src.kind === "ijoist")) return false;
      if (iJoist && Math.abs((h.size.H ?? 0) - s.d) > 0.2) return false;
      return !!h.slope === (src.kind === "rafter" && !!src.plan?.rise);
    }
    const post = h.kind === "post-cap" ? sectionIn(recv) : s;
    return (
      h.size.post === undefined ||
      (!!post &&
        [post.b, post.d].some((x) => Math.abs(x - h.size!.post!) < 0.15) &&
        (h.kind !== "post-base" || post.b === post.d || h.size.post < Math.max(post.b, post.d) + 0.1))
    );
  }
  const named = h.description.match(/\d+x\d*/g);
  if (!named) return true;
  const size = sizeOf(src);
  if (!size) return false;
  const [b, d] = size.split("x");
  return named.some((n) => n === size || n === `${b}x` || (n.startsWith(`${b}x`) && n.endsWith(d ?? "")));
}

interface Made {
  code: JointCode;
  type: string;
  kind?: HardwareKind;
  /** what designs or checks it */
  by?: string;
  /** what makes it: code fastening or typical detail */
  detail?: string;
  creates?: Joint["creates"];
}

const CONCRETE = new Set<MemberSpec["kind"]>([
  "slabOnGrade",
  "footing",
  "holdownFooting",
  "retainingWall",
  "concreteBeam",
  "concreteColumn",
]);
const NAILS = {
  joist: "(3) 8d common toenails each member (IBC Table 2304.10.2)",
  jack: "(3) 10d common toenails or (2) 16d end nails each jack (IBC Table 2304.10.2)",
  sole: "16d common at 16 in. o.c. face nail (IBC Table 2304.10.2)",
};

/** how one member is joined to the one under it. flush: hung at its side, not seated on its top */
function madeOf(
  src: MemberSpec,
  recv: MemberSpec,
  o: { flush: boolean; line: boolean; via?: RawHit["via"]; jack?: boolean; hip?: boolean; head?: boolean },
): Made {
  const s = src.kind;
  const r = recv.kind;
  const concrete = CONCRETE.has(r) || r === "masonryWall";
  if (s === "concreteSlab" || s === "concreteBeam")
    return { code: "cast", type: "Cast with the support", by: "bars of the member anchored in the support per detail" };
  if (s === "purlin")
    return {
      code: "clip",
      type: "Purlin clip, each purlin",
      detail: "L4x4x1/4 clip welded to the support, (2) 1/2 in. A307 bolts through the web",
    };
  if (s === "steelTruss")
    return {
      code: "trussSeat",
      type: "Truss seat, each truss",
      detail: concrete
        ? "3/8 in. bearing plate, (2) 5/8 in. anchor bolts"
        : "3/8 in. seat plate, (2) 3/4 in. A325 bolts",
    };
  if (AREAS.has(s)) {
    if (o.jack && BEAMS.has(r)) return { code: "jack", type: "Jack rafters at the hip or valley", detail: NAILS.jack };
    if (r === "ledger" || (BEAMS.has(r) && o.flush))
      return {
        code: "hanger",
        type:
          r === "steelBeam"
            ? "Face-mount hanger on a bolted web nailer, each member"
            : "Face-mount hanger, each member",
        kind: "hanger",
      };
    if (TRUSSES.has(s) || s === "rafter")
      return { code: "tie", type: "Rafter / truss tie at bearing, each member", kind: "tie" };
    return {
      code: "seat",
      type: concrete
        ? "Bearing on a P.T. sill plate"
        : r === "steelBeam"
          ? "Bearing on a bolted wood nailer"
          : "Bearing on top; toe-nailed",
      detail: concrete
        ? `P.T. 2x sill, 5/8 in. anchor bolts at 48 in. o.c.; ${NAILS.joist}`
        : r === "steelBeam"
          ? `2x nailer, 1/2 in. bolts at 24 in. o.c. staggered; ${NAILS.joist}`
          : NAILS.joist,
    };
  }
  if (s === "stair") {
    if (o.head && (BEAMS.has(r) || r === "ledger"))
      return { code: "hanger", type: "Stringer hanger, each stringer", kind: "hanger" };
    return {
      code: "bearing",
      type: "Stringers on a 2x4 plate",
      detail: concrete
        ? "P.T. 2x4 plate, 1/2 in. dia. A307 bolts at 24 in. o.c., 3-1/2 in. embedment; (3) A23 clips each stringer"
        : `2x4 plate, ${NAILS.sole}; (3) A23 clips each stringer`,
    };
  }
  if (s === "steelBeam") {
    if (r === "steelBeam" || (r === "steelColumn" && o.flush))
      return o.flush
        ? { code: "shearTab", type: "Shear tab", creates: "steelConnection" }
        : { code: "capPlate", type: "Bolted flange bearing", detail: "(4) 3/4 in. A325-N bolts through the flanges" };
    if (r === "steelColumn")
      return {
        code: "capPlate",
        type: "Column cap plate",
        detail: "1/2 in. cap plate, 1/4 in. fillet weld all around the column, (4) 3/4 in. A325-N bolts",
      };
    if (concrete) return { code: "bearingPlate", type: "Bearing plate and anchor rods", creates: "beamBearing" };
    if (r === "post")
      return {
        code: "capPlate",
        type: "Cap plate on the wood post",
        detail: "3/8 in. cap plate with side straps, (2) 5/8 in. bolts through the post",
      };
    return {
      code: "studs",
      type: "Bearing plate on the stud pack",
      by: "studs of the pack per the wall schedule, full bearing",
    };
  }
  if (BEAMS.has(s)) {
    if (o.hip && POSTS.has(r))
      return {
        code: "hipSeat",
        type: "Hip / valley beam on the post",
        detail: "beveled bearing block, full bearing on the post; (2) strap ties for the uplift listed",
      };
    if (r === "post") return { code: "cap", type: "Post cap", kind: "post-cap" };
    if (POSTS.has(r))
      return {
        code: "saddle",
        type: "Column saddle",
        detail: "1/4 in. U-saddle on the column, (2) 5/8 in. through-bolts, beam bearing on the seat",
      };
    if (r === "concreteBeam" || r === "masonryWall")
      return {
        code: "pocket",
        type: "Beam pocket",
        detail: "3-1/2 in. min. bearing on a steel plate, 1/2 in. air space at the sides and end",
      };
    if (BEAMS.has(r))
      return o.flush
        ? {
            code: "hanger",
            type: r === "steelBeam" ? "Beam hanger on a bolted web nailer" : "Beam hanger",
            kind: "hanger",
          }
        : { code: "bearing", type: "Bearing on top; toe-nailed", detail: NAILS.joist };
    if (o.via === "jamb")
      return { code: "jamb", type: "Header on jack studs", by: "jack and king studs per the wall schedule" };
    if (o.via === "gable")
      return {
        code: "gable",
        type: "Ridge post in the gable wall",
        by: "studs of the pack per the wall schedule, full bearing",
      };
    if (WALLS.has(r))
      return {
        code: "studs",
        type: "Bearing on stud pack",
        by: "studs of the pack per the wall schedule, full bearing",
      };
    return { code: "bearing", type: "Bearing; toe-nailed", detail: NAILS.joist };
  }
  if (s === "post") {
    if (concrete) return { code: "base", type: "Post base", kind: "post-base" };
    return {
      code: "onBeam",
      type: "Post on framing",
      detail: "post over solid blocking, (4) 16d toenails and a strap tie each side where uplift is listed",
    };
  }
  if (s === "steelColumn")
    return concrete
      ? { code: "basePlate", type: "Base plate and anchor rods", creates: "basePlate" }
      : {
          code: "capPlate",
          type: "Column base bolted to the beam",
          detail: "1/2 in. base plate, (4) 3/4 in. A325-N bolts",
        };
  if (s === "concreteColumn")
    return { code: "dowels", type: "Column dowels", by: "dowels to match the column bars, compression lap" };
  if (s === "shearWall")
    return concrete
      ? { code: "holddown", type: "Sill anchors and hold-downs", by: "shear wall design" }
      : { code: "holddown", type: "Sole plate nailing / hold-down strap", by: "shear wall design" };
  if (s === "masonryWall")
    return { code: "dowels", type: "Wall dowels", by: "dowels to match the wall bars, tension lap" };
  if (s === "ledger")
    return { code: "ledger", type: "Ledger fasteners", by: "ledger and fasteners per the ledger schedule" };
  if (s === "cfsWall")
    return {
      code: "track",
      type: "Bottom track",
      detail: concrete
        ? "0.157 in. powder-actuated fasteners at 16 in. o.c., 1-1/4 in. embedment"
        : "(2) #10 screws at 16 in. o.c.",
    };
  if (WALLS.has(s) && !o.line)
    return {
      code: "studs",
      type: "Stud pack bearing (point load through the wall)",
      by: "studs of the pack per the wall schedule, full bearing",
    };
  if (WALLS.has(s))
    return concrete
      ? { code: "sill", type: "Sill plate anchor bolts", by: "sill anchor member (IBC 2308.3.1 / IRC R403.1.6)" }
      : { code: "sole", type: "Sole plate nailing", detail: NAILS.sole };
  return { code: "bearing", type: "Bearing" };
}

/** where a hit is on the model, and how the pieces lie there */
function placeOf(h: RawHit, design: ProjectDesign): JointPlace {
  const { src, recv } = h;
  const s = sectionIn(src.m);
  const w = s ? s.b / 12 : src.w;
  const mid = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const unit = (a: P2, b: P2): P2 => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return L > 1e-6 ? [(b[0] - a[0]) / L, (b[1] - a[1]) / L] : [1, 0];
  };
  const t = recv.w / 2;
  const base = { w, t, k: src.k, recvK: recv.k };
  if (src.m.kind === "stair" && h.b) {
    const k = stringersOf(src.m);
    const u = unit(h.a, h.b);
    const n: P2 = [-u[1], u[0]];
    const c = mid(src.a, src.b);
    const side = (c[0] - h.a[0]) * n[0] + (c[1] - h.a[1]) * n[1] >= 0 ? 1 : -1;
    const [lo, hi] = h.range ?? [0, src.m.width];
    return {
      ...base,
      at: [h.a[0], h.a[1], h.z],
      to: [h.b[0], h.b[1], h.z],
      along: k.across.filter((x) => x > lo - 0.01 && x < hi + 0.01),
      dir: [n[0] * side, n[1] * side],
      d: k.depth / Math.sqrt(1 + k.slope ** 2),
    };
  }
  if (!AREAS.has(src.m.kind) || !h.b) {
    const from: P2 = h.b ? mid(h.a, h.b) : h.a;
    const seg = BEAMS.has(src.m.kind) ? designSeg(src, design) : src;
    const top = BEAMS.has(src.m.kind) ? topAt(src, h.a) : src.top;
    const wall = WALLS.has(src.m.kind) || src.m.kind === "ledger";
    const u = unit(seg.a, seg.b);
    const c = mid(seg.a, seg.b);
    // into the longer part of the beam
    const dir: P2 = wall || (c[0] - from[0]) * u[0] + (c[1] - from[1]) * u[1] >= 0 ? u : [-u[0], -u[1]];
    const [a, b] = wall && h.b && h.range ? cut(h.a, h.b, h.range) : [h.a, undefined];
    return { ...base, at: [a[0], a[1], h.z], to: b && [b[0], b[1], h.z], dir, d: Math.max(0.1, top - h.z) };
  }
  // framing area: one member at each spacing along the line
  const box = areaBox(src.m.plan!, src.a, src.b);
  const line = unit(h.a, h.b);
  const L = Math.hypot(h.b[0] - h.a[0], h.b[1] - h.a[1]);
  const [lo, hi] = h.range ?? [0, L];
  const [a, b] = cut(h.a, h.b, [lo, hi]);
  const rise = (x: number) => h.z + ((h.climb ?? 0) * x) / (L || 1);
  const c = box.at((box.s[0] + box.s[1]) / 2, (box.c[0] + box.c[1]) / 2);
  const m = mid(a, b);
  const nrm: P2 = [-line[1], line[0]];
  const side = (c[0] - m[0]) * nrm[0] + (c[1] - m[1]) * nrm[1];
  const dir: P2 = side >= 0 ? nrm : [-nrm[0], -nrm[1]];
  const sp =
    ("spacing" in src.m ? src.m.spacing : 24) * (src.m.kind === "purlin" || src.m.kind === "steelTruss" ? 1 : 1 / 12);
  const along: number[] = [];
  if (src.m.kind !== "concreteSlab")
    for (let x = Math.ceil(lo / sp - 1e-6) * sp; x <= hi + 1e-6 && along.length < 400; x += sp) along.push(x - lo);
  return {
    ...base,
    at: [a[0], a[1], rise(lo)],
    to: [b[0], b[1], rise(hi)],
    along,
    dir,
    d: s ? s.d / 12 : Math.max(0.1, Math.min(2, src.top - src.bottom)),
  };
}

const cut = (a: P2, b: P2, [lo, hi]: [number, number]): [P2, P2] => {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const at = (x: number): P2 => [a[0] + ((b[0] - a[0]) * x) / L, a[1] + ((b[1] - a[1]) * x) / L];
  return [at(lo), at(hi)];
};

/** hardware kinds that can make a joint which does not call for one of its own */
const EXTRA = new Set<HardwareKind>(["tie", "angle", "strap", "holdown"]);

/** the member of the project that designs the connection at a support, if there is one */
function designedBy(p: Project, src: MemberSpec, support: number, made: Made): MemberSpec | undefined {
  return p.members.find((m) => {
    switch (m.kind) {
      case "connector": {
        if (m.sourceId !== src.id || m.support !== support) return false;
        const kind = p.hardware.find((h) => h.id === m.hardwareId)?.kind;
        return !kind || kind === made.kind || EXTRA.has(kind);
      }
      case "steelConnection":
      case "woodConnection":
      case "beamBearing":
        return m.sourceId === src.id && m.support === support && !made.kind;
      case "basePlate":
        return m.sourceId === src.id && made.code === "basePlate";
      case "sillAnchor":
        return made.code === "sill";
      default:
        return false;
    }
  });
}

/** every joint of the model with its demand, connection and places; same connection, same mark */
export function connectionSchedule(p: Project, design: ProjectDesign): Joint[] {
  const placed: Inst[] = instances(p, design);
  const first = new Map(placed.filter((i) => i.k === 0).map((i) => [i.m.id, i]));
  const byId = new Map(p.members.map((m) => [m.id, m]));
  const asce7 = asce7Of(design.ctx);
  const key = (s: string, k: number, r: string) => `${s}|${k}|${r}`;
  const at = new Map<string, RawHit[]>();
  for (const h of findLoadPath(p, design).hits) {
    const id = key(h.src.m.id, h.support, h.recv.m.id);
    at.set(id, [...(at.get(id) ?? []), h]);
  }
  // the links, and the places of typical members the links do not list
  const pairs = new Map<string, { src: string; support: number; recv: string; label?: string }>();
  for (const recv of p.members)
    for (const l of recv.links)
      if (!pairs.has(key(l.sourceId, l.support, recv.id)))
        pairs.set(key(l.sourceId, l.support, recv.id), {
          src: l.sourceId,
          support: l.support,
          recv: recv.id,
          label: l.label,
        });
  for (const [id, [h]] of at)
    if (!pairs.has(id)) pairs.set(id, { src: h.src.m.id, support: h.support, recv: h.recv.m.id, label: h.link.label });

  const onWall = new Set(
    [...at.values()].flatMap(([h]) => (WALLS.has(h.recv.m.kind) ? [`${h.src.m.id}|${h.support}`] : [])),
  );
  const out: Joint[] = [];
  for (const [id, pair] of pairs) {
    const src = byId.get(pair.src);
    const recv = byId.get(pair.recv);
    const r = design.outcomes.get(pair.src)?.result?.reactions[pair.support];
    if (!src || !recv || !r) continue;
    // a point load carried down a masonry wall is no joint of its own: the wall's dowels run all along
    if (src.kind === "masonryWall" && !r.perFoot) continue;
    const hits = at.get(id) ?? [];
    // what lands on a wall over a drawn header is the header's load, fastened to the wall's top plate all along
    if (
      !hits.length &&
      isBeam(recv) &&
      recv.kind !== "concreteBeam" &&
      recv.role === "header" &&
      onWall.has(`${pair.src}|${pair.support}`)
    )
      continue;
    const a = first.get(src.id);
    const b = first.get(recv.id);
    const h = hits[0];
    // flush: the support's top is above the underside of the supported member (hung, not seated)
    const flush = h
      ? topAt(h.recv, h.b ? [(h.a[0] + h.b[0]) / 2, (h.a[1] + h.b[1]) / 2] : h.a) > h.z + 0.1
      : !!a && !!b && b.top > a.bottom + 0.1;
    const line = !!r.perFoot && WALLS.has(src.kind);
    const made = madeOf(src, recv, {
      flush,
      line,
      via: h?.via,
      jack: pair.label === JACKS || h?.link.label === JACKS,
      hip: src.kind === "beam" && !!src.pitch,
      head: pair.support === 1,
    });
    const R = line ? r.perFoot! : r.byType;
    // the roof wind pushing down
    const push = r.Wdown && { ...R, W: line ? (r.Wdown.w ?? R.W) : r.Wdown.P };
    const present: Partial<Record<LoadType, boolean>> = { D: true };
    for (const x of LOAD_TYPES) if (Math.abs(R[x]) > 1e-9 || Math.abs(push?.[x] ?? 0) > 1e-9) present[x] = true;
    const combos = relevantCombinations(
      asdCombinations({ asce7, SDS: design.ctx.SDS, includeWind: !!present.W, includeSeismic: !!present.E }),
      present,
    );
    let down = { R: 0, combo: "", CD: 1 };
    let up: Joint["uplift"];
    for (const c of combos) {
      const v = combine(R, c);
      if (v > down.R) down = { R: v, combo: c.label, CD: loadDurationFactor(c, present) };
      const vd = push ? combine(push, c) : v;
      if (vd > down.R) down = { R: vd, combo: `${c.label} (W down)`, CD: loadDurationFactor(c, present) };
      if (v < -1e-6 && (!up || -v > up.R)) up = { R: -v, combo: c.label };
    }
    const base = {
      mark: "",
      code: made.code,
      receiverId: recv.id,
      receiverMark: recv.mark,
      sourceId: src.id,
      sourceMark: src.mark,
      support: pair.support,
      supportName: r.name,
      type: made.type,
      kind: made.kind,
      unit: line ? ("plf" as const) : ("lb" as const),
      R,
      down,
      uplift: up,
      places: hits.map((x) => placeOf(x, design)),
    };
    const dm = designedBy(p, src, pair.support, made);
    if (dm) {
      const o = design.outcomes.get(dm.id);
      const hw = dm.kind === "connector" ? p.hardware.find((x) => x.id === dm.hardwareId) : undefined;
      const dc = o?.result?.governing.ratio;
      out.push({
        ...base,
        hardware: `${dm.mark}${o?.result ? ` — ${o.result.callout}` : ` — ${o?.error ?? ""}`}`,
        fasteners: hw?.fasteners,
        status: "designed",
        designId: dm.id,
        dc,
        hardwareId: hw?.id,
      });
      continue;
    }
    if (made.creates) {
      out.push({
        ...base,
        hardware: "not designed yet: Create connections sizes it",
        status: "suggested",
        creates: made.creates,
      });
      continue;
    }
    if (!made.kind) {
      out.push({
        ...base,
        hardware: made.by ?? made.detail ?? "per schedule / detail",
        fasteners: made.detail,
        status: made.by ? "by design" : "schedule",
      });
      continue;
    }
    // the lightest listed item of the kind, sized for the member, whose entered allowables cover the demand
    const seg = a && BEAMS.has(src.kind) ? designSeg(a, design).T : 0;
    const atEnd = r.x < 0.1 || Math.abs(r.x - seg) < 0.1;
    const ok = p.hardware
      .filter((x) => x.kind === made.kind && fits(x, src, recv, base.places[0]))
      .map((x) => ({ h: x, cap: downCapacity(x, down.CD), upl: x.uplift ?? x.tension }))
      .filter(
        (x) =>
          // ties carry uplift only; the gravity goes by direct bearing (as the connector design checks it)
          (down.R <= 1e-6 || made.kind === "tie" || (x.cap !== undefined && x.cap >= down.R)) &&
          (!up || (x.upl !== undefined && x.upl >= up.R)) &&
          (x.cap !== undefined || x.upl !== undefined),
      )
      // a cap made for the end of a beam only there; the end cap first where it fits
      .filter((x) => !x.h.end || atEnd)
      .sort((x, y) => (x.cap ?? x.upl ?? 0) - (y.cap ?? y.upl ?? 0))[0];
    const byUplift = !!up && !!ok && up.R / (ok.upl ?? 1) > down.R / (ok.cap ?? Infinity);
    out.push(
      ok
        ? {
            ...base,
            hardware: hardwareLabel(ok.h),
            fasteners: ok.h.fasteners,
            status: "suggested",
            hardwareId: ok.h.id,
            creates: "connector",
            capacity: byUplift ? ok.upl : made.kind === "tie" ? ok.upl : ok.cap,
            dc: byUplift ? up!.R / ok.upl! : made.kind === "tie" ? (up?.R ?? 0) / ok.upl! : down.R / ok.cap!,
          }
        : {
            ...base,
            hardware: `select — no ${made.kind} in the hardware list has catalogue allowables entered that cover this`,
            status: "select",
          },
    );
  }
  return markJoints(out, p);
}

const ORDER = Object.keys(JOINT_NAME) as JointCode[];

/** C1, C2 … by type, then hardware: joints made the same way share their mark */
function markJoints(joints: Joint[], p: Project): Joint[] {
  const same = (j: Joint) => {
    const d = j.designId && p.members.find((m) => m.id === j.designId);
    const made = !d
      ? (j.hardwareId ?? j.hardware)
      : d.kind === "connector"
        ? `${d.hardwareId}x${d.quantity}`
        : j.hardware.replace(d.mark, "");
    return `${j.code}|${j.type}|${made}`;
  };
  const keys = [...new Set(joints.map(same))].sort((a, b) => {
    const [x, y] = [a, b].map((k) => ORDER.indexOf(k.split("|")[0] as JointCode));
    return x - y;
  });
  return joints.map((j) => ({ ...j, mark: `C${keys.indexOf(same(j)) + 1}` }));
}

export interface TypicalJoint {
  mark: string;
  name: string;
  /** marks of the supported members, of the supports, and of the members that design the connection */
  supported: string[];
  receivers: string[];
  designs: string[];
  /** what makes it, without the mark and place of its design */
  hardware: string;
  /** when the hardware does not already say it */
  fasteners?: string;
  unit: Joint["unit"];
  /** governing over all places; 0 when the joint carries no gravity or uplift load */
  down: number;
  uplift: number;
  capacity?: number;
  dc?: number;
  status: Joint["status"];
}

/** one row for each connection mark, for the connection schedule */
export function typicalJoints(joints: Joint[]): TypicalJoint[] {
  const by = new Map<string, Joint[]>();
  for (const j of joints) by.set(j.mark, [...(by.get(j.mark) ?? []), j]);
  const max = (v: (number | undefined)[]) => {
    const n = v.filter((x): x is number => x !== undefined);
    return n.length ? Math.max(...n) : undefined;
  };
  return [...by]
    .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
    .map(([mark, js]) => {
      const [j] = js;
      const made = /^([A-Z]+-\d+) — (.*)$/.exec(j.hardware);
      const hardware = (made && j.status === "designed" ? made[2] : j.hardware)
        .replace(` at ${j.sourceMark} ${j.supportName}`, "")
        .replace(" (h_ef)", "");
      const worst = js.filter((x) => x.dc !== undefined).sort((a, b) => b.dc! - a.dc!)[0];
      return {
        mark,
        name: JOINT_NAME[j.code],
        supported: [...new Set(js.map((x) => x.sourceMark))],
        receivers: [...new Set(js.map((x) => x.receiverMark))],
        designs: [
          ...new Set(
            js.flatMap((x) => (x.status === "designed" ? (/^([A-Z]+-\d+) — /.exec(x.hardware)?.[1] ?? []) : [])),
          ),
        ],
        hardware,
        fasteners: j.fasteners === j.hardware ? undefined : j.fasteners,
        unit: j.unit,
        down: max(js.map((x) => x.down.R)) ?? 0,
        uplift: max(js.map((x) => x.uplift?.R)) ?? 0,
        capacity: worst?.capacity,
        dc: worst?.dc,
        status: j.status,
      };
    });
}

type SpecOf<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;

/** the steel plate or concrete a connection is made to, from the supporting member */
function supporting(recv: MemberSpec): SpecOf<"steelConnection">["supporting"] | undefined {
  if (recv.kind !== "steelBeam" && recv.kind !== "steelColumn") return undefined;
  const sh = steelShape(recv.shape);
  const w = sh.family === "W" || sh.family === "C";
  const [part, t] = !w ? ["wall", sh.tw] : recv.kind === "steelBeam" ? ["web", sh.tw] : ["flange", sh.tf];
  return { label: `${recv.mark} ${sh.name} ${part}`, t: t as number, Fu: steelGrade(recv.grade).Fu };
}

/**
 * The connections "Create connections" makes: a connector (CN-#) for every joint with suggested hardware, a shear tab,
 * base plate or bearing plate for every steel joint, each the lightest that passes. Designed and reported like any member.
 */
export function createConnectors(p: Project, joints: Joint[]): Project {
  let q = p;
  const done = new Set<string>();
  for (const j of joints.filter((x) => x.status === "suggested" && x.creates)) {
    const id = `${j.sourceId}|${j.support}|${j.hardwareId ?? j.creates}`;
    if (done.has(id)) continue;
    done.add(id);
    const src = q.members.find((m) => m.id === j.sourceId)!;
    const recv = q.members.find((m) => m.id === j.receiverId)!;
    const spec = {
      ...newMemberSpec(q, j.creates!, src.structureId, src.levelId),
      description: `${j.type}: ${j.sourceMark} ${j.supportName} on ${j.receiverMark}`,
      sourceId: j.sourceId,
      support: j.support,
    } as MemberSpec;
    if (spec.kind === "connector") {
      q = { ...q, members: [...q.members, { ...spec, hardwareId: j.hardwareId!, quantity: 1 }] };
      continue;
    }
    const made = fitted(spec, src, recv);
    q = { ...q, members: [...q.members, made] };
    const best = passingSizes(q, made, 1)[0]?.member;
    if (best) q = { ...q, members: q.members.map((m) => (m.id === made.id ? best : m)) };
  }
  return q;
}

/** a new steel connection with the sizes of what it joins */
function fitted(spec: MemberSpec, src: MemberSpec, recv: MemberSpec): MemberSpec {
  if (spec.kind === "steelConnection" && src.kind === "steelBeam")
    return {
      ...spec,
      method: src.method,
      beam: { shape: src.shape, grade: src.grade },
      supporting: supporting(recv) ?? spec.supporting,
    };
  if (spec.kind === "beamBearing" && src.kind === "steelBeam") {
    const wall =
      recv.kind === "masonryWall"
        ? { material: recv.material, t: recv.t, fm: recv.cmu?.fm ?? 2000 }
        : { material: "concrete" as const, t: recv.kind === "concreteColumn" ? recv.h : 8, fm: 2000 };
    return { ...spec, method: src.method, beam: src.shape, beamGrade: src.grade, wall } as MemberSpec;
  }
  if (spec.kind === "basePlate" && src.kind === "steelColumn") {
    const foot = recv.kind === "footing" ? recv : undefined;
    const half = (x: number) => (x * 12) / 2;
    // on a wall: N along it, B across its thickness
    const wall = recv.kind === "masonryWall" ? recv : undefined;
    const edges: [number, number, number, number] = foot
      ? foot.pier
        ? [foot.c1 / 2, foot.c1 / 2, (foot.c2 ?? foot.c1) / 2, (foot.c2 ?? foot.c1) / 2]
        : [half(foot.B), half(foot.B), half(foot.L ?? foot.B), half(foot.L ?? foot.B)]
      : wall
        ? [24, 24, wall.t / 2, wall.t / 2]
        : spec.foundation.edges;
    return {
      ...spec,
      method: src.method,
      column: src.shape,
      foundation: { ...spec.foundation, edges, ha: foot ? foot.h : spec.foundation.ha },
      rod: { ...spec.rod, hef: foot ? Math.min(12, foot.h - 4) : spec.rod.hef },
    };
  }
  return spec;
}

const IN = 1 / 12;
const PLATE = 0.03;

/** the pieces of a joint as they are drawn in the model, ft (thin plates drawn a little thicker than they are) */
export function jointSticks(j: Joint, place: JointPlace, p: Project): Stick[] {
  const { at, to, dir: u, w, d, t } = place;
  const v: P2 = [-u[1], u[0]];
  const out: Stick[] = [];
  const steel = (a: Vec, b: Vec, sw: number, sd: number, yaw?: number, mat: Stick["mat"] = "steel") =>
    out.push({ a, b, w: sw, d: sd, yaw, mat });
  const yaw = Math.atan2(u[1], u[0]);
  const design = j.designId ? p.members.find((m) => m.id === j.designId) : undefined;
  /** pieces round one seat at o: x into the member, y across it, z up */
  const seat = (o: Vec) => {
    const P = (x: number, y: number, z: number): Vec => [
      o[0] + u[0] * x + v[0] * y,
      o[1] + u[1] * x + v[1] * y,
      o[2] + z,
    ];
    /** a flat plate on edge along the member */
    const plate = (x0: number, x1: number, y: number, z: number, h: number, th = PLATE) =>
      steel(P(x0, y, z), P(x1, y, z), th, h);
    /** an upright rod */
    const rod = (x: number, y: number, z0: number, z1: number, dia: number, mat: Stick["mat"] = "steel") =>
      steel(P(x, y, z0), P(x, y, z1), dia, dia, undefined, mat);
    switch (j.code) {
      case "hanger": {
        const h = Math.min(d * 0.85, 1.2);
        for (const s of [-1, 1]) plate(t, t + 0.2, s * (w / 2 + PLATE / 2), h / 2, h);
        steel(P(t, 0, -PLATE / 2), P(t + 0.2, 0, -PLATE / 2), w + 2 * PLATE, PLATE);
        steel(P(t + PLATE / 2, -(w / 2 + 0.12), h / 2), P(t + PLATE / 2, w / 2 + 0.12, h / 2), PLATE, h);
        break;
      }
      case "cap":
      case "saddle": {
        const L = Math.max(0.6, t * 2 + 0.3);
        for (const s of [-1, 1]) {
          plate(-L / 2, L / 2, s * (w / 2 + PLATE / 2), Math.min(d, 0.5) / 2, Math.min(d, 0.5));
          plate(-t, t, s * (w / 2 + PLATE / 2), -0.2, 0.4);
        }
        steel(P(-L / 2, 0, -PLATE / 2), P(L / 2, 0, -PLATE / 2), w + 2 * PLATE, PLATE);
        break;
      }
      case "base": {
        for (const s of [-1, 1]) plate(-w / 2, w / 2, s * (w / 2 + PLATE / 2), 0.22, 0.44);
        steel(P(-w / 2, 0, 0.04), P(w / 2, 0, 0.04), w + 2 * PLATE, 0.08);
        rod(0, 0, -0.6, 0.12, 0.625 * IN);
        break;
      }
      case "tie":
        for (const s of [-1, 1])
          if (s > 0 || (design?.kind === "connector" && design.quantity > 1))
            steel(P(0, s * (w / 2 + PLATE / 2), -0.3), P(0, s * (w / 2 + PLATE / 2), 0.3), 0.12, PLATE, yaw);
        break;
      case "shearTab": {
        const s = design?.kind === "steelConnection" ? design : undefined;
        const [n, pitch, dia] = s ? [s.bolt.n, s.bolt.s * IN, s.bolt.d * IN] : [3, 0.25, 0.75 * IN];
        const h = (n - 1) * pitch + 0.25;
        const zc = d / 2;
        plate(0, 0.42, 0.03, zc, h, Math.max(PLATE, (s?.plate.t ?? 0.375) * IN));
        for (let i = 0; i < n; i++) {
          const z = zc + (i - (n - 1) / 2) * pitch;
          steel(P(0.28, -0.09, z), P(0.28, 0.12, z), dia, dia);
        }
        break;
      }
      case "capPlate": {
        const B = Math.max(w, 2 * t) + 0.1;
        steel(P(-B / 2, 0, -0.02), P(B / 2, 0, -0.02), B, 0.04);
        for (const x of [-1, 1]) for (const y of [-1, 1]) rod(x * B * 0.36, y * B * 0.36, -0.12, 0.1, 0.75 * IN);
        break;
      }
      case "bearingPlate": {
        const s = design?.kind === "beamBearing" ? design : undefined;
        const [N, B, tp] = s ? [s.plate.N * IN, s.plate.B * IN, s.plate.tp * IN] : [0.5, 0.7, 0.04];
        steel(P(-N / 2, 0, -tp / 2), P(N / 2, 0, -tp / 2), B, tp);
        for (const y of [-1, 1])
          rod(0, y * ((s?.anchors?.sy ?? 5) / 2) * IN, -((s?.anchors?.hef ?? 6) * IN), 0.1, 0.625 * IN);
        break;
      }
      case "basePlate": {
        const s = design?.kind === "basePlate" ? design : undefined;
        const [N, B, tp] = s ? [s.plate.N * IN, s.plate.B * IN, s.plate.tp * IN] : [0.85, 0.85, 0.05];
        steel(P(-N / 2, 0, tp / 2), P(N / 2, 0, tp / 2), B, tp);
        const [sx, sy] = [(s?.rod.sx ?? 6) * IN, (s?.rod.sy ?? 6) * IN];
        for (const x of [-1, 1])
          for (const y of [-1, 1])
            rod((x * sx) / 2, (y * sy) / 2, -(s?.rod.hef ?? 9) * IN, 0.15, (s?.rod.d ?? 0.75) * IN);
        break;
      }
      case "clip":
        steel(P(-0.12, w / 2 + 0.02, 0.15), P(0.12, w / 2 + 0.02, 0.15), 0.02, 0.3);
        break;
      case "trussSeat":
        steel(P(-0.25, 0, -0.02), P(0.25, 0, -0.02), 0.5, 0.04);
        for (const y of [-1, 1]) rod(0, y * 0.17, -0.3, 0.1, 0.625 * IN);
        break;
      case "pocket":
        steel(P(-t, 0, -0.02), P(t, 0, -0.02), w + 0.1, 0.04);
        break;
      case "dowels":
        if (to) rod(0, 0, -0.6, 2, 0.625 * IN, "rebar");
        else
          for (const x of [-1, 1])
            for (const y of [-1, 1])
              rod(x * Math.max(0.1, w / 2 - 0.2), y * Math.max(0.1, w / 2 - 0.2), -0.8, 2, 0.75 * IN, "rebar");
        break;
      case "sill":
        rod(0, 0, -0.6, 0.2, 0.625 * IN);
        break;
      case "track":
        rod(0, 0, -0.1, 0.05, 0.03);
        break;
      case "studs":
      case "gable":
        steel(P(-0.2, 0, -PLATE / 2), P(0.2, 0, -PLATE / 2), Math.max(w, 0.2), PLATE);
        break;
    }
  };
  if (!to) seat(at);
  else {
    const L = Math.hypot(to[0] - at[0], to[1] - at[1]);
    const point = (x: number): Vec => at.map((c, i) => c + ((to[i] - c) * x) / (L || 1)) as Vec;
    const src = p.members.find((m) => m.id === j.sourceId);
    const sill =
      design?.kind === "sillAnchor"
        ? design.bolt.spacing / 12
        : j.code === "track"
          ? 16 / 12
          : src?.kind === "masonryWall"
            ? src.vertical.spacing / 12
            : 6;
    const every =
      j.code === "sill" || j.code === "track" || j.code === "dowels"
        ? // within 12 in. of the ends, then at their spacing
          Array.from(
            { length: Math.max(2, Math.ceil((L - 2) / sill) + 1) },
            (_, i, a = Math.max(2, Math.ceil((L - 2) / sill) + 1)) =>
              Math.min(1, L / 4) + ((L - 2 * Math.min(1, L / 4)) * i) / (a - 1),
          )
        : (place.along ?? []);
    for (const x of every) seat(point(x));
  }
  return out;
}

/** how many of a joint there are on the model: every member seated along its bearing lines */
export const placesOf = (j: Joint): number => j.places.reduce((n, q) => n + (q.along?.length ?? 1), 0);

/** text of a joint for a tooltip or a row: what it is, what comes down, what makes it */
export const jointText = (j: Joint): string =>
  `${j.mark} ${j.type}: ${j.sourceMark} ${j.supportName} on ${j.receiverMark}; ${fmt(j.down.R, 0)} ${j.unit}${j.uplift ? `, uplift ${fmt(j.uplift.R, 0)} ${j.unit}` : ""}; ${j.hardware}`;
