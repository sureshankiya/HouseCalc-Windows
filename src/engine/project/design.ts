/**
 * Project-level design: builds the design context from the criteria, runs the
 * lateral analysis, orders members so that every load-path source is designed
 * before the members it loads (topological order), turns links into loads on
 * the receiving member, and designs each member. A member that cannot be
 * designed reports its error without stopping the rest of the package.
 *
 * Load path (plan §9): roof → walls / beams / posts → floors → walls / posts →
 * footings. Links carry reactions by load type: repetitive members and walls as
 * line loads (per foot), beams, posts and stud packs as point loads.
 */

import { getCycle } from "../core/codes";
import { LOAD_TYPES, zeroLoads, type LoadVector } from "../core/loads";
import { fromDefault } from "../core/provenance";
import { soilClass } from "../data/soil";
import {
  analyseLateral,
  bayForces,
  storyPlan,
  type Dir,
  type LateralResult,
  type LineForce,
  type PlanRect,
} from "../lateral/analysis";
import { rigidDistribution, type RigidLine, type RigidLineForce, type RigidStoryResult } from "../lateral/rigid";
import { along, bothWays, onLine } from "./skew";
import { semiRigidDistribution } from "../lateral/semiRigid";
import { resolveWood } from "../design/wood";
import { driftLimitFactor } from "../loads/seismic";
import { endZoneA, GCPI, velocityPressure } from "../loads/wind";
import {
  designBeam,
  designCeilingJoist,
  designIJoist,
  designJoist,
  designRafter,
  type BeamResult,
  type CeilingJoistResult,
  type DesignContext,
  type ExtraLoad,
  type IJoistResult,
  type JoistResult,
  type RafterResult,
} from "../members";
import { designConnector, type ConnectorResult } from "../members/connector";
import { designFooting, designFootingSet, type FootingResult } from "../members/footing";
import { designPost, type PostResult } from "../members/post";
import { sheathingRow } from "../data/sdpws";
import { designShearWall, shearWallWeight, type ShearWallDemand, type ShearWallResult } from "../members/shearWall";
import { designShearPanel, shearPanelWeight, type ShearPanelResult } from "../members/shearPanel";
import { designTruss, type TrussResult } from "../members/truss";
import { designWall, type WallResult } from "../members/wall";
import { designDiaphragm, type DiaphragmDemand, type DiaphragmResult } from "../members/diaphragm";
import { designLedger, type LedgerResult } from "../members/ledger";
import { designMasonryWall, type MasonryWallResult } from "../members/masonryWall";
import { designHoldownFooting, type HoldownFootingResult } from "../members/holdownFooting";
import { designTieIn, type TieInResult } from "../members/tieIn";
import { designWoodConnection, type WoodConnectionResult } from "../members/woodConnection";
import { designSteelConnection, type SteelConnectionResult } from "../members/steelConnection";
import { designWoodTruss, type WoodTrussResult } from "../members/woodTruss";
import { designSteelTruss, type SteelTrussResult } from "../members/steelTruss";
import { designRetainingWall, type RetainingWallResult } from "../members/retainingWall";
import { designGuardPost, type GuardPostResult } from "../members/guardPost";
import { designStair, type StairResult } from "../members/stair";
import { designSillAnchor, type SillAnchorResult } from "../members/sillAnchor";
import { designLintel, type LintelResult } from "../members/lintel";
import { designBeamBearing, type BeamBearingResult } from "../members/beamBearing";
import { designAngleBrace, type AngleBraceResult } from "../members/angleBrace";
import { designConnection, type ConnectionResult } from "../members/connection";
import {
  designConcreteBeam,
  designConcreteColumn,
  designConcreteSlab,
  designSlabOnGrade,
  type ConcreteBeamResult,
  type ConcreteColumnResult,
  type ConcreteSlabResult,
  type SlabOnGradeResult,
} from "../members/concreteFrame";
import { designCrawlSpace, type CrawlSpaceResult } from "../members/crawlSpace";
import { designCfsWall, type CfsWallResult } from "../members/cfsWall";
import { designPurlin, type PurlinResult } from "../members/purlin";
import { designCfsOpening, type CfsOpeningResult } from "../members/cfsOpening";
import { designHandCalc, type HandCalcResult } from "../members/handCalc";
import {
  designBasePlateMember,
  designSteelBeam,
  designSteelColumn,
  type BasePlateMemberResult,
  type SteelBeamCombined,
  type SteelBeamResult,
  type SteelColumnResult,
} from "../members/steel";
import { designTransfer, type TransferDemand, type TransferResult } from "../members/transfer";
import { designUplift, type UpliftResult } from "../members/uplift";
import { castWith, jointCouples, restraintOf } from "./castJoints";
import type { DiaphragmSpec, MemberSpec, Project, ShearPanelSpec, ShearWallSpec, TransferSpec } from "./schema";

export type AnyResult =
  | JoistResult
  | RafterResult
  | CeilingJoistResult
  | IJoistResult
  | BeamResult
  | WallResult
  | PostResult
  | TrussResult
  | ConnectorResult
  | FootingResult
  | ShearWallResult
  | SteelBeamResult
  | SteelColumnResult
  | BasePlateMemberResult
  | DiaphragmResult
  | TransferResult
  | UpliftResult
  | LedgerResult
  | MasonryWallResult
  | HoldownFootingResult
  | TieInResult
  | WoodConnectionResult
  | SteelConnectionResult
  | WoodTrussResult
  | SteelTrussResult
  | RetainingWallResult
  | GuardPostResult
  | CfsWallResult
  | PurlinResult
  | CfsOpeningResult
  | HandCalcResult
  | ShearPanelResult
  | SillAnchorResult
  | LintelResult
  | BeamBearingResult
  | CrawlSpaceResult
  | AngleBraceResult
  | ConnectionResult
  | ConcreteBeamResult
  | ConcreteColumnResult
  | ConcreteSlabResult
  | SlabOnGradeResult
  | StairResult;

export interface DesignOutcome {
  spec: MemberSpec;
  result?: AnyResult;
  error?: string;
  /** members this one takes load from */
  dependsOn: string[];
  /** loads created from links, as applied */
  linked: ExtraLoad[];
  /** the same with the roof wind pushing down, where it reaches this member */
  linkedDown?: ExtraLoad[];
}

export interface ProjectDesign {
  ctx: DesignContext;
  outcomes: Map<string, DesignOutcome>;
  order: string[];
  /** members caught in a circular load path */
  circular: string[];
  lateral?: LateralResult;
  lateralError?: string;
}

/** Mean roof height and roof angle from the lateral model (used for C&C wind as well). */
export function buildingHeight(p: Project): { h: number; thetaDeg: number } {
  const lat = p.lateral;
  const w = p.criteria.wind;
  if (w.h !== undefined) {
    const pitch = w.pitch ?? lat?.pitch ?? 4;
    return { h: w.h, thetaDeg: (Math.atan(pitch / 12) * 180) / Math.PI };
  }
  if (!lat || !lat.stories.length) return { h: 15, thetaDeg: (Math.atan((w.pitch ?? 4) / 12) * 180) / Math.PI };
  const plate = lat.stories.reduce((s, x) => s + x.height, 0);
  const thetaDeg = (Math.atan(lat.pitch / 12) * 180) / Math.PI;
  return { h: thetaDeg <= 10 ? plate : plate + lat.roofRise / 2, thetaDeg };
}

export function contextOf(p: Project): DesignContext {
  const cycle = getCycle(p.cycleId);
  const { h, thetaDeg } = buildingHeight(p);
  const vp = velocityPressure(
    cycle.asce7,
    p.criteria.wind.V,
    h,
    p.criteria.wind.exposure,
    p.criteria.wind.Kzt,
    p.criteria.wind.Ke ?? p.lateral?.Ke ?? 1,
    false,
  );
  return {
    cycleId: p.cycleId,
    liveBasis: p.criteria.liveBasis,
    assemblies: p.assemblies,
    roofLive: p.criteria.roofLive,
    snow: { ...p.criteria.snow, RC: p.criteria.riskCategory },
    Kcr: p.criteria.Kcr,
    SDS: p.criteria.seismic.SDS,
    windCC: {
      qEff: vp.qEff,
      q: vp.q,
      Kz: vp.Kz,
      thetaDeg,
      h,
      expr: vp.expr,
      GCpi: GCPI[p.criteria.wind.enclosure ?? "enclosed"],
      a: p.lateral ? endZoneA(Math.min(p.lateral.Lx, p.lateral.Ly), h) : undefined,
    },
    hardware: p.hardware,
    concrete: { fc: p.criteria.concrete.fc, fy: p.criteria.concrete.fy },
  };
}

/** p: with the beams cast with a concrete column, which give it their couples */
export function dependencies(m: MemberSpec, p?: Project): string[] {
  const ids = new Set(m.links.map((l) => l.sourceId));
  if (p?.rigidConcrete && m.kind === "concreteColumn") for (const id of castWith(p, m)) ids.add(id);
  if (m.kind === "ceilingJoist" && m.tensionFrom) ids.add(m.tensionFrom);
  if (m.kind === "connector") ids.add(m.sourceId);
  if (m.kind === "shearWall" && m.upliftFrom) ids.add(m.upliftFrom);
  if (m.kind === "shearWall" && m.topFrom) ids.add(m.topFrom.id);
  if (m.kind === "basePlate" && m.sourceId) ids.add(m.sourceId);
  if (m.kind === "steelBeam" && m.collector) ids.add(m.collector.diaphragmId);
  if (m.kind === "beamBearing" && m.sourceId) ids.add(m.sourceId);
  if (m.kind === "uplift") ids.add(m.sourceId);
  if (m.kind === "holdownFooting") for (const id of [m.sourceId, ...(m.alsoIds ?? [])]) ids.add(id);
  if ((m.kind === "woodConnection" || m.kind === "steelConnection") && m.sourceId) ids.add(m.sourceId);
  if (m.kind === "transfer" && m.source.kind === "wall") ids.add(m.source.id);
  if (m.kind === "footing") for (const loc of m.locations ?? []) for (const l of loc.links) ids.add(l.sourceId);
  return [...ids];
}

/** Kahn ordering; members in cycles are returned separately. */
export function designOrder(members: MemberSpec[], p?: Project): { order: string[]; circular: string[] } {
  const byId = new Map(members.map((m) => [m.id, m]));
  const indeg = new Map<string, number>();
  const users = new Map<string, string[]>();
  for (const m of members) {
    const deps = dependencies(m, p).filter((d) => byId.has(d));
    indeg.set(m.id, deps.length);
    for (const d of deps) users.set(d, [...(users.get(d) ?? []), m.id]);
  }
  const queue = members.filter((m) => indeg.get(m.id) === 0).map((m) => m.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const u of users.get(id) ?? []) {
      indeg.set(u, indeg.get(u)! - 1);
      if (indeg.get(u) === 0) queue.push(u);
    }
  }
  const circular = members.filter((m) => !order.includes(m.id)).map((m) => m.id);
  return { order, circular };
}

/** Seismic importance factor I_e (ASCE 7 Table 1.5-2). */
const importanceFactor = (rc: string) => ({ I: 1, II: 1, III: 1.25, IV: 1.5 })[rc] ?? 1;

const markOf = (p: Project, id: string) => p.members.find((m) => m.id === id)?.mark ?? id;

/** load on a connection: a member's support reaction by type, or the entered vector */
function connectionLoad(
  p: Project,
  m: { sourceId?: string; support: number; R?: LoadVector },
  outcomes: Map<string, DesignOutcome>,
) {
  if (!m.sourceId) return { R: m.R ?? zeroLoads(), source: "entered loads", src: undefined };
  const src = outcomes.get(m.sourceId);
  if (!src?.result) throw new Error(`Connection source ${markOf(p, m.sourceId)} has an error or is missing`);
  const r = src.result.reactions[m.support];
  if (!r) throw new Error(`${src.result.mark}: support ${m.support + 1} does not exist`);
  return { R: r.byType, source: `${src.result.mark} reaction ${r.name}`, src: src.result };
}

const TAPERED = new Set<string>(["beam", "steelBeam", "joist", "ijoist", "wall"]);

function linkLoads(p: Project, m: MemberSpec, outcomes: Map<string, DesignOutcome>): ExtraLoad[] {
  const out: ExtraLoad[] = [];
  for (const l of m.links) {
    const src = outcomes.get(l.sourceId);
    if (!src) throw new Error(`Link ${l.label || l.id}: source member not found`);
    if (!src.result) throw new Error(`Link from ${markOf(p, l.sourceId)} cannot be applied — that member has an error`);
    const r = src.result.reactions[l.support];
    if (!r) throw new Error(`Link from ${src.result.mark}: support ${l.support + 1} does not exist`);
    const label = `${l.label ? `${l.label} — ` : ""}${src.result.mark} reaction ${r.name}${l.factor !== 1 ? ` × ${l.factor}` : ""}`;
    if (l.kind === "point") {
      for (const t of LOAD_TYPES) {
        const P = r.byType[t] * l.factor;
        if (Math.abs(P) > 1e-9)
          out.push({
            kind: "point",
            type: t,
            label,
            P,
            x: l.x ?? 0,
            ...(r.over ? { over: r.over } : {}),
            source: { memberId: l.sourceId, support: l.support },
          });
      }
    } else {
      if (!r.perFoot)
        throw new Error(`Line link from ${src.result.mark} ${r.name}: not a line reaction — use a point link`);
      const [f1, f2] = l.taper ?? [1, 1];
      for (const t of LOAD_TYPES) {
        const w0 = r.perFoot[t] * l.factor;
        if (Math.abs(w0) * Math.max(f1, f2) > 1e-9)
          out.push({
            kind: "line",
            type: t,
            label,
            // only beams, joists and stud walls take a load that varies along them; the others its larger end
            ...(f1 === f2
              ? { w: w0 * f1 }
              : TAPERED.has(m.kind)
                ? { w: w0 * f1, w2: w0 * f2 }
                : { w: w0 * Math.max(f1, f2) }),
            x1: l.x1,
            x2: l.x2,
            source: { memberId: l.sourceId, support: l.support },
            ...("spacing" in src.spec && typeof src.spec.spacing === "number" ? { spacing: src.spec.spacing } : {}),
          });
      }
    }
  }
  return out;
}

function tensionOf(
  p: Project,
  rafterId: string,
  outcomes: Map<string, DesignOutcome>,
): { T: LoadVector; source: string } {
  const src = outcomes.get(rafterId);
  if (!src?.result) throw new Error(`Rafter ${markOf(p, rafterId)} has an error — tie force unavailable`);
  if (src.result.kind !== "rafter") throw new Error(`${src.result.mark} is not a rafter`);
  if (!src.result.thrust) throw new Error(`${src.result.mark} has a ridge beam — no rafter thrust to tie`);
  return { T: src.result.thrust.T, source: src.result.mark };
}

/** Wall-line demand on a shear wall: its share of the line force. */
function shearWallDemand(
  p: Project,
  s: ShearWallSpec | ShearPanelSpec,
  lateral: LateralResult | undefined,
  outcomes: Map<string, DesignOutcome>,
): ShearWallDemand {
  if (!p.lateral?.enabled || !lateral)
    throw new Error(
      "Shear walls need the lateral analysis — enable it under Lateral and assign the wall to a wall line",
    );
  const lf = lateral.lines.find((x) => x.line.id === s.lineId);
  if (!lf) throw new Error("Wall line not found — assign the shear wall to a wall line");
  /** force along the wall from one of its lines: its share by capacity along the line, over the cosine between them */
  const from = (l: LineForce, w: ShearWallSpec | ShearPanelSpec = s) => {
    const dir = l.line.dir;
    // a rigid diaphragm gives the walls at an angle forces of their own (springs), so they leave the line
    const sprung = l.skewed && !(w.kind === "shearWall" && w.skew);
    const sharing = p.members.filter(isLineMember).filter((m) => onLine(m, l.line.id));
    const weigh = (ms: typeof sharing) => ms.reduce((a, m) => a + lineWeight(p, m) * along(m, dir), 0);
    const total = weigh(sharing);
    const cos = along(w, dir);
    const share = total > 0 ? (lineWeight(p, w) * cos) / total : 0;
    const flex = l.skewed ? l.flex : l;
    let [Eh, W] = [(flex.Eh * share) / cos, (flex.W * share) / cos];
    if (sprung && l.rigid) {
      const part = lineWeight(p, w) / weigh(sharing.filter((m) => !(m.kind === "shearWall" && m.skew)));
      const r = { Eh: (l.rigid.Eh - l.skewed!.Eh) * part, W: (l.rigid.W - l.skewed!.W) * part };
      [Eh, W] = l.method === "envelope" ? [Math.max(Eh, r.Eh), Math.max(W, r.W)] : [r.Eh, r.W];
    }
    return { share, Eh, W };
  };
  const main = from(lf);
  let { Eh, W } = main;
  const { share } = main;
  // flexible share: a wall at an angle taking V = F / cos θ along itself pushes F tan θ onto the lines of the other
  // direction, shared between the two lines either side of it by distance (rigid shares do this with springs)
  let push: ShearWallDemand["push"];
  if (!(s.kind === "shearWall" && s.skew) && (lf.method === "flexible" || lf.method === "envelope")) {
    const dir = lf.line.dir;
    const mine = lateral.lines.filter((x) => x.line.storyId === lf.line.storyId && x.line.dir === dir);
    let pe = 0;
    let pw = 0;
    const marks: string[] = [];
    for (const k of p.members) {
      if (k.kind !== "shearWall" || !k.skew) continue;
      const kl = lateral.lines.find((x) => x.line.id === k.lineId);
      if (!kl || kl.line.storyId !== lf.line.storyId || kl.line.dir === dir) continue;
      const f = from(kl, k);
      const cos = along(k, kl.line.dir);
      const tan = Math.sqrt(1 - cos * cos) / cos;
      const at = dir === "X" ? k.skew.at.y : k.skew.at.x;
      const placed = mine.filter((x) => x.line.pos !== undefined).sort((a, b) => a.line.pos! - b.line.pos!);
      if (placed.length < mine.length || !placed.length) {
        marks.push(`${k.mark} (wall lines need positions)`);
        continue;
      }
      // lever rule between the lines either side; outside them, all to the nearest
      const pos = placed.map((x) => x.line.pos!);
      const i = pos.findIndex((y, j) => j < pos.length - 1 && at >= y && at < pos[j + 1]);
      const shares: Array<[LineForce, number]> =
        i < 0
          ? [[at < pos[0] ? placed[0] : placed[placed.length - 1], 1]]
          : [
              [placed[i], (pos[i + 1] - at) / (pos[i + 1] - pos[i])],
              [placed[i + 1], (at - pos[i]) / (pos[i + 1] - pos[i])],
            ];
      const part = shares.reduce((t, [x, f]) => t + (x.line.id === lf.line.id ? f : 0), 0);
      if (part <= 0) continue;
      pe += f.Eh * cos * tan * part;
      pw += f.W * cos * tan * part;
      marks.push(k.mark);
    }
    if (marks.length) {
      push = { from: marks, Eh: (pe * share) / along(s, dir), W: (pw * share) / along(s, dir) };
      const own = from({ ...lf, Eh: lf.flex.Eh, W: lf.flex.W, skewed: undefined });
      const e = bothWays("seismic", own.Eh, push.Eh, true);
      const wd = bothWays("wind", own.W, push.W, true);
      [Eh, W] = lf.method === "envelope" ? [Math.max(Eh, e), Math.max(W, wd)] : [e, wd];
    }
  }
  let skew: ShearWallDemand["skew"];
  if (s.kind === "shearWall" && s.skew) {
    const other = lateral.lines.find((x) => x.line.id === s.skew!.lineId);
    const second = other && from(other);
    const spring = lateral.skewed?.[s.id];
    if (second) {
      Eh = bothWays("seismic", main.Eh, second.Eh, true);
      W = bothWays("wind", main.W, second.W, true);
    }
    if (spring)
      [Eh, W] = lf.method === "envelope" ? [Math.max(Eh, spring.Eh), Math.max(W, spring.W)] : [spring.Eh, spring.W];
    skew = {
      angle: s.skew.angle,
      lines: [
        { name: lf.line.name, dir: lf.line.dir, cos: along(s, lf.line.dir), ...main },
        ...(other && second
          ? [{ name: other.line.name, dir: other.line.dir, cos: along(s, other.line.dir), ...second }]
          : []),
      ],
      spring,
    };
  }
  const story = p.lateral.stories.find((x) => x.id === lf.line.storyId)!;
  let stacked: ShearWallDemand["stacked"];
  if (s.kind === "shearWall" && s.upliftFrom) {
    const up = outcomes.get(s.upliftFrom)?.result;
    if (!up || up.kind !== "shearWall") throw new Error("Stacked wall above has an error or is not a shear wall");
    // its shear over its height and the floor depth between the two walls, as a couple of its chords
    const { demand: d, input: u } = up;
    const h = (u.h + Math.max(0, story.height - s.h)) / up.arm;
    stacked = {
      mark: up.mark,
      arm: up.arm,
      E: d.Eh * h + (d.stacked?.E ?? 0),
      QE: d.QE * h + (d.stacked?.QE ?? 0),
      W: d.W * h + (d.stacked?.W ?? 0),
      Ts: up.Tmax.seismic,
      Tw: up.Tmax.wind,
    };
  }
  const mates = p.members.filter(isLineMember).filter((m) => m.id !== s.id && onLine(m, lf.line.id));
  const like = (m: ShearWallSpec | ShearPanelSpec) =>
    m.kind === "shearWall" && s.kind === "shearWall"
      ? sideFamily(m) !== sideFamily(s)
        ? "mixed"
        : m.b === s.b && m.h === s.h && JSON.stringify(m.sides) === JSON.stringify(s.sides)
          ? "equal"
          : "similar"
      : "mixed";
  const kinds = mates.map(like);
  return {
    mates: kinds.includes("mixed")
      ? "mixed"
      : kinds.includes("similar")
        ? "similar"
        : kinds.length
          ? "equal"
          : undefined,
    lineName: skew ? skew.lines.map((l) => l.name).join(" and ") : lf.line.name,
    share,
    Eh,
    QE: Eh / lateral.rho,
    W,
    skew,
    push,
    rho: lateral.rho,
    SDS: p.criteria.seismic.SDS,
    Cd: lateral.system.Cd,
    Ie: lateral.Ie,
    Omega0: lateral.system.Omega0,
    hsx: story.height,
    driftFactor: driftLimitFactor(p.criteria.riskCategory, p.lateral.driftLowRise),
    seismicSDC: p.criteria.seismic.SDC,
    stacked,
  };
}

/** the kind of sheathing that gives a shear wall its strength: wood panels where it has them */
const sideFamily = (m: ShearWallSpec) => {
  const f = m.sides.map((x) => sheathingRow(x.key).family);
  return f.includes("wsp") ? "wsp" : f[0];
};

const isLineMember = (m: MemberSpec): m is ShearWallSpec | ShearPanelSpec =>
  m.kind === "shearWall" || m.kind === "shearPanel";

/** Capacity weight of a shear wall or panel for sharing its wall line. */
const lineWeight = (p: Project, m: ShearWallSpec | ShearPanelSpec) =>
  m.kind === "shearWall"
    ? shearWallWeight(m)
    : shearPanelWeight(
        m,
        p.hardware.find((h) => h.id === m.panelId),
      );

/**
 * Gravity on top of a shear wall: entered plus linked loads (line w; point P spread over the wall), plus the line
 * loads of the bearing wall it is a part of, averaged over its length, unless a load is entered (point loads stay on
 * their stud packs).
 */
function shearWallTop(p: Project, s: ShearWallSpec, linked: ExtraLoad[], outcomes: Map<string, DesignOutcome>) {
  const top = { ...s.top };
  if (s.topFrom && !Object.values(s.top).some((v) => v > 0)) {
    const { id, x } = s.topFrom;
    const wall = outcomes.get(id)?.result;
    if (wall?.kind !== "wall") throw new Error(`Bearing wall ${markOf(p, id)} it is a part of has an error`);
    for (const g of wall.segments) {
      const on = Math.min(g.x2, x + s.b) - Math.max(g.x1, x);
      if (on > 0) for (const t of ["D", "L", "Lr", "S"] as const) top[t] += (Math.max(0, g.w[t]) * on) / s.b;
    }
  }
  for (const e of linked) {
    const w = e.kind === "line" ? (e.w ?? 0) : (e.P ?? 0) / s.b;
    if (e.type === "D" || e.type === "L" || e.type === "Lr" || e.type === "S") top[e.type] += w;
  }
  return top;
}

const DRIFT_KINDS = new Set<string>(["joist", "ijoist", "beam", "steelBeam", "wall"]);

/** members designed from their own entries, the criteria and the linked loads alone */
const SELF_CONTAINED = new Set<MemberSpec["kind"]>([
  "joist",
  "rafter",
  "ijoist",
  "beam",
  "wall",
  "post",
  "footing",
  "concreteBeam",
  "concreteSlab",
  "concreteColumn",
  "slabOnGrade",
  "steelColumn",
  "masonryWall",
  "retainingWall",
  "ledger",
  "lintel",
  "truss",
  "woodTruss",
  "steelTruss",
  "purlin",
  "cfsWall",
  "cfsOpening",
  "crawlSpace",
  "guardPost",
  "stair",
  "connection",
  "tieIn",
  "handCalc",
]);
const isAlone = (m: MemberSpec) =>
  m.kind === "steelBeam" ? !m.collector : SELF_CONTAINED.has(m.kind) && !(m.kind === "footing" && m.locations?.length);
/**
 * Results of unchanged members, so an edit designs again only what it reaches. The key is everything the
 * design reads; other criteria empty it.
 */
const designed = new Map<string, AnyResult>();
let designedFor = "";
/** results kept: some passes of a large model, so that an edit of it does not design it all again */
let keep = 1000;

/** concrete cast together: what a beam gets from its columns, and a column from its beams */
const castOf = (p: Project, m: MemberSpec, outcomes: Map<string, DesignOutcome>) =>
  !p.rigidConcrete
    ? undefined
    : m.kind === "concreteBeam"
      ? { restraint: restraintOf(p, m), joints: undefined }
      : m.kind === "concreteColumn"
        ? {
            restraint: undefined,
            joints: jointCouples(p, m, (id, k) => outcomes.get(id)?.result?.reactions[k]?.couple),
          }
        : undefined;

function designMember(
  p: Project,
  ctx: DesignContext,
  m: MemberSpec,
  linked: ExtraLoad[],
  outcomes: Map<string, DesignOutcome>,
  lateral: LateralResult | undefined,
): AnyResult {
  const alone = isAlone(m);
  const cast = castOf(p, m, outcomes);
  const key = alone ? JSON.stringify([{ ...m, links: undefined }, linked, cast]) : "";
  const known = alone ? designed.get(key) : undefined;
  if (known) return known;
  const r = designOne(p, ctx, m, linked, outcomes, lateral, cast);
  markExisting(m, r);
  markPending(m, r);
  if (alone) {
    if (designed.size >= keep) designed.delete(designed.keys().next().value!);
    designed.set(key, r);
  }
  return r;
}

function designOne(
  p: Project,
  ctx: DesignContext,
  m: MemberSpec,
  linked: ExtraLoad[],
  outcomes: Map<string, DesignOutcome>,
  lateral: LateralResult | undefined,
  cast: ReturnType<typeof castOf>,
): AnyResult {
  if ("extra" in m && m.extra.some((e) => e.kind === "drift") && !DRIFT_KINDS.has(m.kind))
    throw new Error(`${m.mark}: snow drift loads apply to joists, I-joists, beams, steel beams and walls only`);
  switch (m.kind) {
    case "joist":
      return designJoist(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "rafter":
      // the parts of these roofs have rafters of many lengths, their reactions shared out as jack rafters
      if (
        m.supports?.length &&
        (m.plan?.roof === "hip" || m.plan?.into || p.members.some((x) => x.plan?.into === m.id))
      )
        throw new Error(
          `${m.mark}: supports between the plate and the ridge are for gable and one-slope roofs that no other roof joins`,
        );
      return designRafter(ctx, m);
    case "ceilingJoist":
      return designCeilingJoist(ctx, {
        ...m,
        extra: [...m.extra, ...linked],
        tension: m.tensionFrom ? tensionOf(p, m.tensionFrom, outcomes) : undefined,
      });
    case "ijoist":
      return designIJoist(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "beam":
      return designBeam(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "wall":
      return designWall(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "post":
      return designPost(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "truss":
      return designTruss(ctx, m);
    case "connector": {
      const src = outcomes.get(m.sourceId);
      if (!src?.result) throw new Error(`Connector source ${markOf(p, m.sourceId)} has an error or is missing`);
      const r = src.result.reactions[m.support];
      if (!r) throw new Error(`${src.result.mark}: support ${m.support + 1} does not exist`);
      return designConnector(ctx, {
        id: m.id,
        mark: m.mark,
        description: m.description,
        hardwareId: m.hardwareId,
        quantity: m.quantity,
        sourceMark: src.result.mark,
        supportName: r.name,
        R: r.byType,
        lateral: m.lateral,
      });
    }
    case "footing": {
      const base = {
        ...m,
        extra: [...m.extra, ...linked],
        fc: p.criteria.concrete.fc,
        fy: p.criteria.concrete.fy,
        cover: p.criteria.concrete.cover,
        qa: m.qaOverride ?? p.criteria.soil.bearing,
        qaSource: m.qaOverride ? "entered on the footing" : p.criteria.soil.source,
        qaVerify: qaNeedsVerify(p, m.qaOverride ?? p.criteria.soil.bearing, !!m.qaOverride),
        soilDensity: p.criteria.soil.density,
        frostDepth: p.criteria.soil.frostDepth,
      };
      if (!m.locations?.length) return designFooting(ctx, base);
      const types = m.types?.length
        ? m.types
        : [{ mark: m.mark, B: m.B, L: m.L, h: m.h, rebar: m.rebar, rebarTop: m.rebarTop }];
      const locs = m.locations.map((loc) => ({
        label: loc.label,
        type: loc.type,
        trib: loc.trib,
        extra: [...loc.extra, ...linkLoads(p, { ...m, links: loc.links }, outcomes)],
      }));
      return designFootingSet(ctx, base, types, locs);
    }
    case "shearWall":
      return designShearWall(
        ctx,
        { ...m, top: shearWallTop(p, m, linked, outcomes) },
        shearWallDemand(p, m, lateral, outcomes),
      );
    case "shearPanel":
      return designShearPanel(ctx, m, shearWallDemand(p, m, lateral, outcomes));
    case "steelBeam": {
      let combined: SteelBeamCombined | undefined = m.combined && { ...m.combined, P: { ...m.combined.P } };
      if (m.collector) {
        const src = outcomes.get(m.collector.diaphragmId)?.result;
        if (src?.kind !== "diaphragm")
          throw new Error(`Collector source ${markOf(p, m.collector.diaphragmId)} is not a designed diaphragm`);
        const c = src.collectors.find((x) => x.line === m.collector!.line);
        if (!c) throw new Error(`${src.mark}: no collector on line ${m.collector.line}`);
        combined ??= { P: zeroLoads(), wy: zeroLoads() };
        combined.P.W += c.FW;
        combined.P.E += c.omega * c.FE;
        combined.source = `${src.mark} collector, line ${c.line}${c.omega > 1 ? ` (E × Ω0 = ${c.omega})` : ""}`;
      }
      return designSteelBeam(ctx, { ...m, extra: [...m.extra, ...linked], combined });
    }
    case "steelColumn":
      return designSteelColumn(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "basePlate": {
      const P = { ...m.P };
      const V = { ...m.V };
      let column = m.column;
      let sourceMark: string | undefined;
      if (m.sourceId) {
        const src = outcomes.get(m.sourceId)?.result;
        if (!src) throw new Error(`Column ${markOf(p, m.sourceId)} has an error or is missing`);
        if (src.kind !== "steelColumn") throw new Error(`${src.mark} is not a steel column`);
        for (const t of LOAD_TYPES) {
          P[t] += src.reactions[0].byType[t];
          V[t] += src.reactions[1].byType[t];
        }
        column = src.shape.name;
        sourceMark = src.mark;
      }
      if (m.brace) {
        const lf = lateral?.lines.find((x) => x.line.id === m.brace!.lineId);
        const bf = lf && bayForces(lf);
        if (!bf) throw new Error(`Brace line ${m.brace.lineId} has no lateral result or no braced bays`);
        const up = m.brace.side === "uplift";
        for (const t of ["W", "E"] as const) {
          P[t] += up ? -bf[t].C : bf[t].C;
          if (up) V[t] += bf[t].V;
        }
        sourceMark = [
          sourceMark,
          `${lf!.line.name}, braced bay (${m.brace.side === "uplift" ? "brace foot" : "compression column"})`,
        ]
          .filter(Boolean)
          .join(" + ");
      }
      return designBasePlateMember(ctx, {
        ...m,
        P,
        V,
        column,
        sourceMark,
        fc: p.criteria.concrete.fc,
        seismic: ["C", "D", "E", "F"].includes(p.criteria.seismic.SDC),
      });
    }
    case "diaphragm":
      return designDiaphragm(ctx, m, diaphragmDemand(p, m, lateral));
    case "transfer":
      return designTransfer(ctx, m, transferDemand(p, m, lateral, outcomes));
    case "uplift": {
      const src = outcomes.get(m.sourceId)?.result;
      if (!src) throw new Error(`Uplift source ${markOf(p, m.sourceId)} has an error or is missing`);
      const r = src.reactions[m.support];
      if (!r) throw new Error(`${src.mark}: support ${m.support + 1} does not exist`);
      if (!r.perFoot) throw new Error(`${src.mark} ${r.name}: not a repetitive member — no reaction per foot`);
      return designUplift(ctx, { ...m, sourceMark: `${src.mark} ${r.name}`, perFoot: r.perFoot });
    }
    case "ledger":
      return designLedger(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "masonryWall":
      return designMasonryWall(ctx, {
        ...m,
        extra: [...m.extra, ...linked],
        seismic: {
          include: m.seismic.include,
          Eadd: m.seismic.Eadd,
          SDC: p.criteria.seismic.SDC,
          Ie: importanceFactor(p.criteria.riskCategory),
          SDS: p.criteria.seismic.SDS,
        },
      });
    case "holdownFooting": {
      const [wall, ...more] = [m.sourceId, ...(m.alsoIds ?? [])].map((id) => {
        const src = outcomes.get(id)?.result;
        if (!src) throw new Error(`Shear wall ${markOf(p, id)} has an error or is missing`);
        if (src.kind !== "shearWall") throw new Error(`${src.mark} is not a shear wall`);
        return src;
      });
      const sc = p.criteria.soil.class ? soilClass(p.criteria.soil.class) : undefined;
      return designHoldownFooting(ctx, {
        ...m,
        extra: [...m.extra, ...linked],
        fc: p.criteria.concrete.fc,
        fy: p.criteria.concrete.fy,
        cover: p.criteria.concrete.cover,
        qa: m.qaOverride ?? p.criteria.soil.bearing,
        qaSource: m.qaOverride ? "entered on the footing" : p.criteria.soil.source,
        soilDensity: p.criteria.soil.density,
        friction: sc ? sc.friction : 0.25,
        cohesion: sc?.cohesion,
        lateralBearing: sc ? sc.lateral : 100,
        soilSource: sc
          ? `IBC Table 1806.2, class ${sc.id}`
          : "IBC Table 1806.2 (class not set — 0.25 / 100 psf/ft assumed)",
        wall,
        more,
      });
    }
    case "woodTruss":
      return designWoodTruss(ctx, m);
    case "steelTruss":
      return designSteelTruss(ctx, m);
    case "retainingWall": {
      const sc = p.criteria.soil.class ? soilClass(p.criteria.soil.class) : undefined;
      return designRetainingWall(ctx, {
        ...m,
        footing: { ...m.footing, fc: p.criteria.concrete.fc, fy: p.criteria.concrete.fy },
        soil: {
          ...m.soil,
          gamma: p.criteria.soil.density,
          passive: sc ? sc.lateral : 100,
          friction: sc ? sc.friction : 0.25,
          cohesion: sc?.cohesion,
          qa: m.soil.qaOverride ?? p.criteria.soil.bearing,
          qaSource: m.soil.qaOverride ? "entered on the wall" : p.criteria.soil.source,
          soilSource: sc
            ? `IBC Table 1806.2, class ${sc.id}`
            : "IBC Table 1806.2 (class not set — 0.25 / 100 psf/ft assumed)",
        },
        extra: [...m.extra, ...linked],
        seismicSDC: p.criteria.seismic.SDC,
      });
    }
    case "guardPost":
      return designGuardPost(ctx, m);
    case "stair":
      return designStair(ctx, m);
    case "cfsWall":
      return designCfsWall(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "purlin":
      return designPurlin(ctx, m);
    case "cfsOpening":
      return designCfsOpening(ctx, m);
    case "handCalc":
      return designHandCalc(m);
    case "woodConnection": {
      const { R, source } = connectionLoad(p, m, outcomes);
      return designWoodConnection(ctx, { ...m, R, source });
    }
    case "steelConnection": {
      const { R, source, src } = connectionLoad(p, m, outcomes);
      // the supported steel beam's own section and grade, so the calculation matches the beam
      const beam = src?.kind === "steelBeam" ? { shape: src.input.shape, grade: src.input.grade } : m.beam;
      return designSteelConnection(ctx, { ...m, beam, R, source });
    }
    case "tieIn":
      return designTieIn(ctx, {
        ...m,
        seismic: ["C", "D", "E", "F"].includes(p.criteria.seismic.SDC),
      });
    case "sillAnchor":
      return designSillAnchor(ctx, {
        ...m,
        V: p.criteria.wind.V,
        exposure: p.criteria.wind.exposure,
        Kzt: p.criteria.wind.Kzt,
        SDC: p.criteria.seismic.SDC,
      });
    case "lintel":
      return designLintel(ctx, {
        ...m,
        fc: p.criteria.concrete.fc,
        fy: p.criteria.concrete.fy,
        extra: [...m.extra, ...linked],
      });
    case "crawlSpace":
      return designCrawlSpace(ctx, m);
    case "angleBrace": {
      const T = { ...m.T };
      let source: string | undefined;
      if (m.brace) {
        const lf = lateral?.lines.find((x) => x.line.id === m.brace!.lineId);
        const bf = lf && bayForces(lf);
        if (!bf) throw new Error(`Brace line ${m.brace.lineId} has no lateral result or no braced bays`);
        T.W += bf.W.T;
        T.E += bf.E.T;
        source = `${lf!.line.name}, braced bay (T = V_bay L / b)`;
      }
      return designAngleBrace(ctx, { ...m, T, source });
    }
    case "connection":
      return designConnection(ctx, { ...m, extra: [...m.extra, ...linked] });
    case "concreteBeam":
      return designConcreteBeam(ctx, {
        ...{ ...m, ...cast },
        ...{ fy: p.criteria.concrete.fy, extra: [...m.extra, ...linked] },
      });
    case "concreteSlab":
      return designConcreteSlab(ctx, { ...m, fy: p.criteria.concrete.fy, extra: [...m.extra, ...linked] });
    case "concreteColumn":
      return designConcreteColumn(ctx, {
        ...{ ...m, ...cast },
        fy: p.criteria.concrete.fy,
        fcFooting: p.criteria.concrete.fc,
        extra: [...m.extra, ...linked],
      });
    case "slabOnGrade":
      return designSlabOnGrade(ctx, { ...m, fy: p.criteria.concrete.fy, qa: p.criteria.soil.bearing });
    case "beamBearing": {
      const R = { ...m.R };
      let beam = m.beam;
      let beamGrade = m.beamGrade;
      let sourceMark: string | undefined;
      if (m.sourceId) {
        const src = outcomes.get(m.sourceId)?.result;
        if (!src) throw new Error(`Beam ${markOf(p, m.sourceId)} has an error or is missing`);
        if (src.kind !== "steelBeam") throw new Error(`${src.mark} is not a steel beam`);
        const r = src.reactions[m.support];
        if (!r) throw new Error(`${src.mark}: support ${m.support + 1} does not exist`);
        for (const t of LOAD_TYPES) R[t] += r.byType[t];
        beam = src.shape.name;
        beamGrade = src.input.grade;
        sourceMark = `${src.mark} ${r.name}`;
      }
      return designBeamBearing(ctx, {
        ...m,
        R,
        beam,
        beamGrade,
        sourceMark,
        fc: p.criteria.concrete.fc,
        seismic: ["C", "D", "E", "F"].includes(p.criteria.seismic.SDC),
      });
    }
  }
}

/** The diaphragm above a story: span direction (perpendicular to the load) and depth (parallel to it), with their starts. */
const planOf = (p: Project, dir: Dir, storyId: string) => {
  const q = storyPlan(p.lateral!, storyId);
  return dir === "X"
    ? { Dspan: q.Ly, Dpar: q.Lx, span0: q.y, par0: q.x }
    : { Dspan: q.Lx, Dpar: q.Ly, span0: q.x, par0: q.y };
};

/** Effective length of a shear wall for line sharing and collectors (FTAO: the piers). */
const wallLength = (w: ShearWallSpec) =>
  w.opening ? w.opening.L1 + w.opening.L2 : w.perforated ? w.perforated.segments.reduce((a, L) => a + L, 0) : w.b;

/** Plan length of a panel mark (panel width × count), ft. */
const panelLength = (p: Project, w: ShearPanelSpec) =>
  ((p.hardware.find((h) => h.id === w.panelId)?.panel?.width ?? 0) / 12) * w.count;

/** Full-height segments of a perforated wall with their start positions along the line. */
function perforatedSegments(w: ShearWallSpec): Array<{ mark: string; L: number; x?: number }> {
  let at = w.x;
  return w.perforated!.segments.map((L, i) => {
    const seg = { mark: `${w.mark} segment ${i + 1}`, L, x: at };
    if (at !== undefined) at += L + (w.perforated!.openings[i]?.width ?? 0);
    return seg;
  });
}

function diaphragmDemand(p: Project, d: DiaphragmSpec, lateral: LateralResult | undefined): DiaphragmDemand {
  if (!p.lateral?.enabled || !lateral)
    throw new Error("Diaphragms need the lateral analysis — enable it under Lateral");
  const sf = lateral.stories.find((x) => x.storyId === d.storyId);
  if (!sf) throw new Error("Diaphragm: story not found");
  const lines = p.lateral.lines.filter((l) => l.storyId === d.storyId && l.dir === d.dir);
  if (!lines.length) throw new Error(`Diaphragm: no ${d.dir} wall lines in ${sf.name}`);
  const missing = lines.filter((l) => l.pos === undefined);
  if (missing.length)
    throw new Error(`Diaphragm: enter the plan position of wall line(s) ${missing.map((l) => l.name).join(", ")}`);
  const { Dspan, Dpar, span0, par0 } = planOf(p, d.dir, d.storyId);
  const from = <T extends { x?: number }>(w: T): T => ({ ...w, x: w.x === undefined ? undefined : w.x - par0 });
  return {
    storyName: sf.name,
    Fpx: sf.Fpx,
    FpxCalc: sf.FpxCalc,
    FpxMin: sf.FpxMin,
    FpxMax: sf.FpxMax,
    Fw: sf.windF[d.dir],
    Dspan,
    Dpar,
    lines: lines.map((l) => ({
      id: l.id,
      name: l.name,
      pos: Math.max(0, l.pos! - span0),
      walls: p.members
        .filter((m): m is ShearWallSpec | ShearPanelSpec => isLineMember(m) && onLine(m, l.id))
        .flatMap((w) =>
          w.kind === "shearPanel"
            ? [{ mark: w.mark, L: panelLength(p, w), x: w.x }]
            : w.skew
              ? [{ mark: w.mark, L: wallLength(w) * along(w, l.dir), x: w.lineId === l.id ? w.x : w.skew.x }]
              : // FTAO wall: its two full-height piers (the opening is spanned by the strap / header)
                w.opening
                ? [
                    { mark: `${w.mark} pier 1`, L: w.opening.L1, x: w.x },
                    {
                      mark: `${w.mark} pier 2`,
                      L: w.opening.L2,
                      x: w.x === undefined ? undefined : w.x + w.opening.L1 + w.opening.Lo,
                    },
                  ]
                : w.perforated
                  ? perforatedSegments(w)
                  : [{ mark: w.mark, L: wallLength(w), x: w.x }],
        )
        .map(from),
    })),
    Omega0: lateral.system.Omega0,
    lightFrame: p.lateral.system === "wsp",
    SDC: p.criteria.seismic.SDC,
  };
}

function transferDemand(
  p: Project,
  t: TransferSpec,
  lateral: LateralResult | undefined,
  outcomes: Map<string, DesignOutcome>,
): TransferDemand {
  if (t.source.kind === "wall") {
    const r = outcomes.get(t.source.id)?.result;
    if (!r || r.kind !== "shearWall") throw new Error("Shear transfer: source shear wall has an error or is missing");
    return { sourceText: `${r.mark} (${r.demand.lineName})`, vS: r.vS, vW: r.vW };
  }
  const src = t.source;
  const lf = lateral?.lines.find((x) => x.line.id === src.lineId);
  if (!lf || !p.lateral) throw new Error("Shear transfer: wall line not found or lateral analysis off");
  const { Dpar } = planOf(p, lf.line.dir, lf.line.storyId);
  return { sourceText: `${lf.line.name} over ${fmtFt(Dpar)}`, vS: lf.Easd / Dpar, vW: lf.Wasd / Dpar };
}

const fmtFt = (v: number) => `${Math.round(v * 100) / 100} ft`;

/**
 * Allowable soil pressure check (plan §2B Q4): a presumptive value (IBC Table
 * 1806.2) is accepted when it does not exceed the value for the stated soil
 * class; any other value needs a geotechnical report reference.
 */
export function qaNeedsVerify(p: Project, qa: number, entered: boolean): boolean {
  const src = p.criteria.soil.source;
  if (!entered && /presumptive|1806\.2/i.test(src)) {
    const cls = p.criteria.soil.class ? soilClass(p.criteria.soil.class) : undefined;
    return !cls || qa > cls.bearing;
  }
  return !/geotechnical report|soils report|geotech/i.test(src) || entered;
}

/** Existing / modified members: assumptions to field-verify and a sheet flag. */
function markExisting(m: MemberSpec, r: AnyResult) {
  if (m.status === "new") return;
  const what = m.status === "existing" ? "Existing member" : "Existing member, modified";
  r.title = `${r.title} (${m.status === "existing" ? "existing" : "existing — modified"})`;
  r.assumptions.unshift(
    fromDefault(
      what,
      `${r.callout} — size, species / grade, condition and bearing ${m.fieldVerified ? "verified in the field" : "as shown; field verify before construction"}${m.existingNote ? ` (${m.existingNote})` : ""}`,
      m.fieldVerified ? "field verified" : "assumed existing condition",
      !m.fieldVerified,
    ),
  );
  if (m.ungraded)
    r.assumptions.unshift(
      fromDefault(
        "Ungraded existing lumber",
        `No legible grade stamp: design values of the species and grade in ${r.callout} assumed — confirm by a grade stamp or grading by an approved agency`,
        "engineer's assumption",
        true,
      ),
    );
  r.flags.unshift(
    `${what.toUpperCase()} — re-checked for the new loads. ${m.fieldVerified ? "Properties verified in the field." : "Field verify size, grade, condition and bearing; notify the engineer of any difference."}`,
  );
}

/** Inputs not yet entered: a VERIFY assumption and a sheet flag. */
function markPending(m: MemberSpec, r: AnyResult) {
  const list = m.pendingInputs?.filter((x) => x.trim());
  if (!list?.length) return;
  r.assumptions.unshift(
    fromDefault(
      "Inputs not yet entered",
      `${list.join("; ")} — HouseCalc template values in use`,
      "not on the drawings",
      true,
    ),
  );
  r.flags.unshift(`REQUIRED INPUT — ${list.join("; ")}: template values in use; results are not valid until entered.`);
}

/** a source as the members under it feel it when the roof wind pushes down */
function pushedDown(o: DesignOutcome): DesignOutcome {
  if (!o.result?.reactions.some((r) => r.Wdown)) return o;
  const reactions = o.result.reactions.map((r) =>
    r.Wdown
      ? {
          ...r,
          byType: { ...r.byType, W: r.Wdown.P },
          perFoot: r.perFoot && { ...r.perFoot, W: r.Wdown.w ?? r.perFoot.W },
        }
      : r,
  );
  return { ...o, result: { ...o.result, reactions } as AnyResult };
}

/**
 * A member under a roof whose wind lifts and pushes: designed once for each direction. Every check keeps the worse
 * of the two, the sheet prints the direction that governs, and the reactions carry both on.
 */
function bothWinds(up: AnyResult, down: AnyResult): AnyResult {
  const tag = (combo: string, way: "up" | "down") => (/W/.test(combo) ? `${combo} (W ${way})` : combo);
  const show = down.governing.ratio > up.governing.ratio + 1e-9 ? "down" : "up";
  const [main, other] = show === "down" ? [down, up] : [up, down];
  const way = show === "down" ? "up" : "down";
  // the same check of the other run: its name, and its turn where a name repeats
  const key = (list: AnyResult["checks"], i: number) =>
    `${list[i].name}|${list.slice(0, i).filter((c) => c.name === list[i].name).length}`;
  const rest = new Map(other.checks.map((c, i) => [key(other.checks, i), c]));
  let changed = false;
  const checks = main.checks.map((c, i) => {
    const k = key(main.checks, i);
    const o = rest.get(k);
    rest.delete(k);
    if (!o || o.ratio <= c.ratio + 1e-9) return c;
    changed = true;
    return { ...o, combo: tag(o.combo, way) };
  });
  // a check of the other run alone, unless nothing acts in it
  const more = [...rest.values()].filter((c) => c.ratio > 1e-9);
  for (const c of more) checks.push({ ...c, combo: tag(c.combo, way) });
  changed ||= show === "down" || more.length > 0;
  const turns = up.reactions.map(
    (r, i) => !!down.reactions[i] && Math.abs(down.reactions[i].byType.W - r.byType.W) > 1e-9,
  );
  if (!changed && !turns.includes(true)) return up;
  const reactions = up.reactions.map((r, i) => {
    if (!turns[i]) return r;
    const d = down.reactions[i];
    return {
      ...r,
      Wdown: { P: d.byType.W, w: d.perFoot?.W },
      ...(d.maxDown > r.maxDown + 1e-9 ? { maxDown: d.maxDown, maxDownCombo: tag(d.maxDownCombo, "down") } : {}),
      ...(d.minNet < r.minNet - 1e-9 ? { minNet: d.minNet, minNetCombo: tag(d.minNetCombo, "down") } : {}),
    };
  });
  return {
    ...main,
    checks,
    reactions,
    pass: up.pass && down.pass,
    flags: [...new Set([...main.flags, ...other.flags])],
    assumptions: changed
      ? [
          ...main.assumptions,
          fromDefault(
            "Roof wind direction",
            `Designed for the uplift and for the downward roof wind; the calculation shown is the ${show === "down" ? "downward" : "uplift"} case, and checks marked (W ${way}) come from the other`,
            "ASCE 7 §30.3",
          ),
        ]
      : main.assumptions,
  } as AnyResult;
}

/** onMember: progress, the members designed so far of all of them (starts again when the lateral forces are shared out anew) */
export function designProject(p: Project, onMember?: (n: number, of: number) => void): ProjectDesign {
  keep = Math.max(1000, 4 * p.members.length);
  const ctx = contextOf(p);
  const basis = JSON.stringify([ctx, p.criteria]);
  if (basis !== designedFor) {
    designed.clear();
    designedFor = basis;
  }
  let lateral: LateralResult | undefined;
  let lateralError: string | undefined;
  if (p.lateral?.enabled) {
    try {
      lateral = analyseLateral(
        { ...p.lateral, Ke: p.criteria.wind.Ke ?? p.lateral.Ke },
        {
          cycleId: p.cycleId,
          riskCategory: p.criteria.riskCategory,
          SDS: p.criteria.seismic.SDS,
          SD1: p.criteria.seismic.SD1,
          V: p.criteria.wind.V,
          exposure: p.criteria.wind.exposure,
          Kzt: p.criteria.wind.Kzt,
          siteClass: p.criteria.seismic.siteClass,
        },
        p.assemblies,
      );
    } catch (e) {
      lateralError = e instanceof Error ? e.message : String(e);
    }
  }
  const { order, circular } = designOrder(p.members, p);
  const run = () => {
    const byId = new Map(p.members.map((m) => [m.id, m]));
    const outcomes = new Map<string, DesignOutcome>();
    /** the same members with the roof wind pushing down; one no roof wind reaches is the same object */
    const pushed = new Map<string, DesignOutcome>();
    for (const id of order) {
      const m = byId.get(id)!;
      onMember?.(outcomes.size + 1, order.length);
      const o: DesignOutcome = { spec: m, dependsOn: dependencies(m, p), linked: [] };
      outcomes.set(id, o);
      try {
        o.linked = linkLoads(p, m, outcomes);
        o.result = designMember(p, ctx, m, o.linked, outcomes, lateral);
        if (o.dependsOn.some((d) => pushed.get(d) !== outcomes.get(d))) {
          o.linkedDown = linkLoads(p, m, pushed);
          o.result = bothWinds(o.result, designMember(p, ctx, m, o.linkedDown, pushed, lateral));
        }
      } catch (e) {
        o.error = e instanceof Error ? e.message : String(e);
      }
      pushed.set(id, pushedDown(o));
    }
    for (const id of circular) {
      const m = byId.get(id)!;
      outcomes.set(id, {
        spec: m,
        dependsOn: dependencies(m, p),
        linked: [],
        error: "Circular load path — this member is loaded by a member it supports",
      });
    }
    return outcomes;
  };
  let outcomes = run();
  // rigid / envelope distribution: line stiffness from the shear walls of the previous pass
  if (lateral && p.lateral && p.lateral.distribution !== "flexible") {
    for (let iter = 0; iter < 3; iter++) {
      if (!applyRigid(p, lateral, outcomes)) break;
      outcomes = run();
    }
  }
  return { ctx, outcomes, order, circular, lateral, lateralError };
}

/**
 * Wall-line stiffness from the designed shear walls (secant k = Q_E / δ_xe of
 * each wall) and the rigid-diaphragm line forces; envelope takes the larger of
 * the flexible and rigid forces. Returns false when the rigid distribution
 * cannot be formed (positions or stiffness missing).
 */
/** Secant stiffness Q_E / δ_xe of a designed shear wall or panel along its length, lb/in. */
export function wallStiffness(o: DesignOutcome): number | undefined {
  const r = o.result;
  if ((r?.kind !== "shearWall" && r?.kind !== "shearPanel") || !(r.drift.dxe > 0)) return undefined;
  return r.demand.QE / r.drift.dxe;
}

/**
 * Wall-line secant stiffness, lb/in: Σ Q_E / δ_xe of the designed shear walls and panels on each line. Walls at an
 * angle are springs of their own; `dirs` adds their part along each line (k cos²).
 */
export function wallLineStiffness(outcomes: Map<string, DesignOutcome>, dirs?: Map<string, Dir>): Map<string, number> {
  const k = new Map<string, number>();
  for (const o of outcomes.values()) {
    const kw = wallStiffness(o);
    if (kw === undefined) continue;
    const m = o.spec as ShearWallSpec | ShearPanelSpec;
    const add = (id: string, v: number) => k.set(id, (k.get(id) ?? 0) + v);
    if (m.kind !== "shearWall" || !m.skew) add(m.lineId, kw);
    else
      for (const id of [m.lineId, m.skew.lineId]) if (id && dirs?.has(id)) add(id, kw * along(m, dirs.get(id)!) ** 2);
  }
  return k;
}

function applyRigid(p: Project, lateral: LateralResult, outcomes: Map<string, DesignOutcome>): boolean {
  const lat = p.lateral!;
  const k = wallLineStiffness(outcomes, new Map(lat.lines.map((l) => [l.id, l.dir])));
  const square = wallLineStiffness(outcomes);
  const results: Array<RigidStoryResult & { storyId: string; storyName: string; kind: "seismic" | "wind" }> = [];
  const semi: NonNullable<LateralResult["semiRigid"]> = [];
  let applied = false;
  for (const sf of lateral.stories) {
    const ls = lat.lines.filter((l) => l.storyId === sf.storyId);
    if (!ls.length) continue;
    if (ls.some((l) => l.pos === undefined || !(k.get(l.id)! > 0))) {
      const msg = `${sf.name}: rigid distribution needs a plan position and designed shear walls on every wall line — flexible distribution used`;
      if (!lateral.warnings.includes(msg)) lateral.warnings.push(msg);
      continue;
    }
    const rl = ls.map((l) => ({ id: l.id, dir: l.dir as Dir, pos: l.pos!, k: k.get(l.id)! }));
    // walls at an angle: springs of their own, beside the walls square to the line
    const angled = p.members.filter(
      (m): m is ShearWallSpec => m.kind === "shearWall" && !!m.skew && ls.some((l) => l.id === m.lineId),
    );
    const springs: RigidLine[] = angled.length
      ? [
          ...rl.map((l) => ({ ...l, k: square.get(l.id) ?? 0 })).filter((l) => l.k > 0),
          ...angled.flatMap((m) => {
            const kw = wallStiffness(outcomes.get(m.id)!);
            return kw ? [{ id: m.id, dir: "X" as const, pos: 0, k: kw, skew: m.skew }] : [];
          }),
        ]
      : rl;
    // the force of each diaphragm acts at its own middle
    const middle = (force: (s: LateralResult["stories"][number]) => number) => {
      if (!lat.stories.some((s) => s.plan))
        return { at: { x: lat.Lx / 2, y: lat.Ly / 2 }, plan: { Lx: lat.Lx, Ly: lat.Ly } };
      const over = lateral.stories.slice(lateral.stories.indexOf(sf));
      const F = over.reduce((a, s) => a + force(s), 0);
      const mean = (of: (q: PlanRect) => number) =>
        over.reduce((a, s) => a + (F > 0 ? force(s) / F : 1 / over.length) * of(storyPlan(lat, s.storyId)), 0);
      return {
        at: { x: mean((q) => q.x + q.Lx / 2), y: mean((q) => q.y + q.Ly / 2) },
        plan: { Lx: mean((q) => q.Lx), Ly: mean((q) => q.Ly) },
      };
    };
    const mass = middle((s) => s.Fx);
    const cm = lat.com ?? mass.at;
    const per = new Map<string, { E: number; W: number; dE: number; tE: number; dW: number; tW: number }>();
    const both = new Map<string, Record<"E" | "W", Partial<Record<Dir, RigidLineForce>>>>();
    for (const dir of ["X", "Y"] as Dir[]) {
      if (!rl.some((l) => l.dir === dir)) continue;
      if (lat.distribution === "semirigid") {
        if (lat.stories.some((s) => s.plan)) {
          const msg = "Semi-rigid distribution: the whole plan is used for every story, also where a story is smaller";
          if (!lateral.warnings.includes(msg)) lateral.warnings.push(msg);
        }
        const sr = semiRigidStory(p, lat, sf, dir, rl, cm);
        if (typeof sr === "string") {
          if (!lateral.warnings.includes(sr)) lateral.warnings.push(sr);
          continue;
        }
        semi.push(...sr.results);
        for (const [id, v] of sr.per) per.set(id, v);
        continue;
      }
      const first = rigidDistribution(springs, sf.VE, dir, cm, mass.plan, true);
      const irregular = first.torsionRatio > 1.2;
      const Ax =
        irregular && !["A", "B"].includes(p.criteria.seismic.SDC) ? Math.min(3, (first.torsionRatio / 1.2) ** 2) : 1;
      // the ratio is that with A_x = 1
      const rs =
        Ax > 1
          ? {
              ...rigidDistribution(springs, sf.VE, dir, cm, mass.plan, true, Ax),
              torsionRatio: first.torsionRatio,
            }
          : first;
      const wind = middle((s) => s.windF[dir]);
      const rw = rigidDistribution(springs, sf.VW[dir], dir, wind.at, wind.plan, false);
      results.push({ ...rs, storyId: sf.storyId, storyName: sf.name, kind: "seismic" });
      results.push({ ...rw, storyId: sf.storyId, storyName: sf.name, kind: "wind" });
      for (const l of rs.lines) {
        const cur = both.get(l.id) ?? { E: {}, W: {} };
        cur.E[dir] = l;
        cur.W[dir] = rw.lines.find((x) => x.id === l.id)!;
        both.set(l.id, cur);
      }
      // Table 12.3-1 has torsional irregularity for rigid and semirigid diaphragms only: beside the flexible
      // distribution the rigid one is a second bound
      if (irregular && lat.distribution === "rigid") {
        const msg = `${sf.name}, ${dir} direction: δmax/δavg = ${rs.torsionRatio.toFixed(2)} > 1.2 — torsional irregularity (ASCE 7 Table 12.3-1 Type 1a${rs.torsionRatio > 1.4 ? ", extreme 1b" : ""}); accidental torsion × A_x = ${Ax.toFixed(2)} (§12.8.4.3); the other requirements for this irregularity (§12.3.3) are not applied`;
        if (!lateral.warnings.includes(msg)) lateral.warnings.push(msg);
      }
    }
    for (const [id, v] of both) {
      const of = (t: "E" | "W") => {
        const kind = t === "E" ? "seismic" : "wind";
        const total = bothWays(kind, v[t].X?.total ?? 0, v[t].Y?.total ?? 0, angled.length > 0);
        const main = (v[t].X?.total ?? 0) >= (v[t].Y?.total ?? 0) ? v[t].X : v[t].Y;
        return { total, direct: main?.direct ?? 0, torsion: total - (main?.direct ?? 0) };
      };
      const [E, W] = [of("E"), of("W")];
      per.set(id, { E: E.total, dE: E.direct, tE: E.torsion, W: W.total, dW: W.direct, tW: W.torsion });
    }
    if (lat.distribution !== "semirigid")
      for (const m of angled) {
        const r = per.get(m.id);
        if (r) (lateral.skewed ??= {})[m.id] = { Eh: lateral.rho * r.E, W: r.W };
      }
    for (const lf of lateral.lines) {
      if (lf.line.storyId !== sf.storyId) continue;
      const own = per.get(lf.line.id);
      const with_ =
        lat.distribution === "semirigid" ? [] : angled.filter((m) => onLine(m, lf.line.id) && per.has(m.id));
      if (!own && !with_.length) continue;
      const r = { E: 0, W: 0, dE: 0, tE: 0, dW: 0, tW: 0, ...own };
      lf.skewed = undefined;
      if (with_.length) {
        const part = (t: "E" | "W") => with_.reduce((a, m) => a + per.get(m.id)![t] * along(m, lf.line.dir), 0);
        const [E, W] = [part("E"), part("W")];
        lf.skewed = { Eh: lateral.rho * E, W };
        Object.assign(r, { E: r.E + E, dE: r.dE + E, W: r.W + W, dW: r.dW + W });
      }
      const rigid = { Eh: lateral.rho * r.E, W: r.W, directE: r.dE, torsionE: r.tE, directW: r.dW, torsionW: r.tW };
      const env = lat.distribution === "envelope";
      lf.rigid = rigid;
      lf.method = lat.distribution;
      lf.Eh = env ? Math.max(lf.flex.Eh, rigid.Eh) : rigid.Eh;
      lf.W = env ? Math.max(lf.flex.W, rigid.W) : rigid.W;
      lf.Easd = 0.7 * lf.Eh;
      lf.Wasd = 0.6 * lf.W;
      lf.governs = lf.Easd >= lf.Wasd ? "seismic" : "wind";
      lf.share = sf.VE > 0 ? lf.Eh / (lateral.rho * sf.VE) : lf.share;
      applied = true;
    }
  }
  lateral.rigid = results;
  lateral.semiRigid = semi;
  return applied;
}

/**
 * Semi-rigid line forces of one story and direction: diaphragm EI from the designed RD / FD chord,
 * GA from the story's G_a. Returns a warning when the data are missing.
 */
function semiRigidStory(
  p: Project,
  lat: NonNullable<Project["lateral"]>,
  sf: LateralResult["stories"][number],
  dir: Dir,
  rl: Array<{ id: string; dir: Dir; pos: number; k: number }>,
  cm: { x: number; y: number },
):
  | string
  | {
      results: NonNullable<LateralResult["semiRigid"]>;
      per: Map<string, { E: number; W: number; dE: number; tE: number; dW: number; tW: number }>;
    } {
  const story = lat.stories.find((x) => x.id === sf.storyId);
  const d = p.members.find(
    (m): m is DiaphragmSpec => m.kind === "diaphragm" && m.storyId === sf.storyId && m.dir === dir,
  );
  if (!story?.diaphragmGa || !d)
    return `${sf.name}, ${dir}: semi-rigid analysis needs the diaphragm G_a on the story and an RD / FD diaphragm member — flexible distribution used`;
  const chord = resolveWood(
    { kind: "sawn", species: d.chord.species, grade: d.chord.grade, size: d.chord.size, plies: 1 },
    getCycle(p.cycleId).nds,
  );
  const span = dir === "X" ? lat.Ly : lat.Lx;
  const W = (dir === "X" ? lat.Lx : lat.Ly) * 12;
  const A = chord.bPly * chord.d;
  const EI = (chord.E * A * W * W) / 2;
  const GA = 1000 * story.diaphragmGa * W;
  const lines = rl.filter((l) => l.dir === dir).map((l) => ({ id: l.id, pos: l.pos, k: l.k }));
  const e = (dir === "X" ? cm.y : cm.x) - span / 2;
  const rs = semiRigidDistribution(lines, sf.VE, span, EI, GA, e, 0.05 * span);
  const rw = semiRigidDistribution(lines, sf.VW[dir], span, EI, GA, 0, 0);
  const per = new Map<string, { E: number; W: number; dE: number; tE: number; dW: number; tW: number }>();
  for (const l of rs.lines) {
    const w = rw.lines.find((x) => x.id === l.id)!;
    per.set(l.id, { E: l.total, dE: l.direct, tE: l.total - l.direct, W: w.total, dW: w.total, tW: 0 });
  }
  const base = { storyId: sf.storyId, storyName: sf.name, dir, chordE: chord.E, chordA: A, Ga: story.diaphragmGa };
  return {
    results: [
      { ...rs, ...base, kind: "seismic" },
      { ...rw, ...base, kind: "wind" },
    ],
    per,
  };
}
