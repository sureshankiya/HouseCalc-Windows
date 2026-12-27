/**
 * Lightest standard sizes that pass every check of a member, tried in the full design (loads carried
 * from other members included). Nothing is changed here: the caller applies a choice.
 */

import { fmt, fmtInFraction } from "@/engine/core/fmt";
import { TJI_SERIES, tjiDepths } from "@/engine/data/ijoist";
import { GLULAM_WIDTHS, PSL_WIDTHS, sawnDressed, SCL_DEPTHS } from "@/engine/data/sections";

import { steelShape, W_SHAPES, HSS_NAMES } from "@/engine/data/steel";
import { castWith } from "@/engine/project/castJoints";
import { dependencies, designProject } from "@/engine/project/design";
import { barsPerLayer } from "@/engine/members/concreteFrame";
import { bar } from "@/engine/design/concrete";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame } from "./frameModel";
import { strengthOf, type StripResult, type WidePart } from "./frameSoil";

export interface SizeOption {
  label: string;
  member: MemberSpec;
  ratio: number;
  governing: string;
}

/** group: variants of one size (bar counts), of which only the lightest is offered */
type Cand = { label: string; w: number; member: MemberSpec; group?: string };

const SAWN = ["2x4", "2x6", "2x8", "2x10", "2x12"];
/** bearing area of a heavy hex head, in² (across the flats 1.5 d + 1/8 in.) */
const headArea = (d: number) => (Math.sqrt(3) / 2) * (1.5 * d + 0.125) ** 2 - (Math.PI * d * d) / 4;
const area = (size: string) => {
  const [b, d] = size.split("x").map(Number);
  return b * d;
};

/** dressed depth of a nominal size, near enough to rank by */
const dress = (size: string) => {
  const d = Number(size.split("x")[1]);
  return d > 7 ? d - 0.75 : d - 0.5;
};

/** all: also the timbers that are ordered specially, for the section list; a search for a size leaves them out */
function candidates(m: MemberSpec, all = false): Cand[] {
  const set = (label: string, w: number, patch: object): Cand => ({
    label,
    w,
    member: { ...m, ...patch } as MemberSpec,
  });
  switch (m.kind) {
    case "joist":
    case "rafter":
    case "ceilingJoist":
      return SAWN.flatMap((size) =>
        [24, 16, 12]
          .filter((s) => s <= Math.max(16, m.spacing))
          .map((spacing) => set(`${size} @ ${spacing} in. o.c.`, area(size) / spacing, { size, spacing })),
      );
    case "wall":
      return ["2x4", "2x6", "2x8"].flatMap((size) =>
        [16, 12].map((spacing) => set(`${size} @ ${spacing} in. o.c.`, area(size) / spacing, { size, spacing })),
      );
    case "ijoist":
      return TJI_SERIES.flatMap((series, i) =>
        tjiDepths(series).flatMap((depth) =>
          [16, 12].map((spacing) =>
            set(`${series} ${depth} @ ${spacing} in. o.c.`, (parseFloat(depth) * (10 + i)) / spacing, {
              series,
              depth,
              spacing,
            }),
          ),
        ),
      );
    case "beam":
    case "post": {
      const mat = m.material;
      const mk = (label: string, w: number, patch: object) => {
        const scl = "kind" in patch && patch.kind !== mat.kind;
        return set(label, w, { material: scl ? patch : { ...mat, ...patch } });
      };
      const lvl = (product: string, plyWidth: number, plies: number, d: number) =>
        mk(
          `${plies > 1 ? `(${plies}) ` : ""}${fmtInFraction(plyWidth)} × ${fmtInFraction(d)} ${product}`,
          plies * plyWidth * d,
          {
            kind: "scl",
            product,
            plies,
            plyWidth,
            d,
          },
        );
      const LVL = (product: string, plyWidth: number) =>
        SCL_DEPTHS.filter((d) => d >= 7.25).flatMap((d) => [1, 2, 3, 4].map((n) => lvl(product, plyWidth, n, d)));
      if (mat.kind === "sawn") {
        if (m.kind === "post")
          return [
            "4x4",
            "4x6",
            ...(all ? ["4x8"] : []),
            "6x6",
            "6x8",
            ...(all ? ["6x10"] : []),
            "8x8",
            ...(all ? ["8x10"] : []),
          ].map((size) => mk(size, area(size), { size, plies: 1 }));
        return [
          ...SAWN.slice(1).flatMap((size) =>
            [2, 3, 4].map((n) => mk(`(${n}) ${size}`, 1.5 * dress(size) * n, { size, plies: n })),
          ),
          ...["4x6", "4x8", "4x10", "4x12", "6x8", "6x10", "6x12", ...(all ? ["6x14", "8x8", "8x10", "8x12"] : [])].map(
            (size) => mk(size, (Number(size[0]) - 0.5) * dress(size), { size, plies: 1 }),
          ),
          ...LVL("LVL 2.0E", 1.75),
        ];
      }
      if (mat.kind === "glulam")
        return GLULAM_WIDTHS.flatMap((b) =>
          Array.from({ length: 13 }, (_, i) => (i + 4) * 1.5).map((d) =>
            mk(`${fmt(b, 3)} × ${fmt(d, 1)} ${mat.combo}`, b * d, { b, d }),
          ),
        );
      return mat.product.startsWith("PSL")
        ? SCL_DEPTHS.filter((d) => d >= 9.25).flatMap((d) => PSL_WIDTHS.map((w) => lvl(mat.product, w, 1, d)))
        : LVL(mat.product, mat.plyWidth);
    }
    case "stair": {
      const mat = m.material;
      const sizes: [string, number, object][] =
        mat.kind === "sawn"
          ? ["2x12", "2x14"].map((size) => [size, dress(size), { size }])
          : SCL_DEPTHS.filter((d) => d >= 11.25 && d <= 18).map((d) => [
              mat.kind === "scl" ? `${fmtInFraction(mat.plyWidth)} × ${fmtInFraction(d)} ${mat.product}` : "",
              d,
              { d },
            ]);
      return [0, 1, 2].flatMap((more) =>
        sizes.map(([label, d, size]) =>
          set(`(${m.stringers + more}) ${label}`, (m.stringers + more) * d, {
            stringers: m.stringers + more,
            material: { ...mat, ...size },
          }),
        ),
      );
    }
    case "steelBeam":
    case "steelColumn": {
      const names = m.shape.startsWith("HSS") ? HSS_NAMES : W_SHAPES.map((s) => s.name);
      return names.map((shape) => set(shape, steelShape(shape).A, { shape }));
    }
    case "concreteBeam":
      return [10, 12, 14, 16].flatMap((b) =>
        [12, 14, 16, 18, 20, 24, 28].flatMap((h) =>
          ["#5", "#6", "#7", "#8"].flatMap((size) =>
            [2, 3, 4, 5].map((count) => {
              // stirrups at the widest spacing of 9.7.6.2.2 for this depth
              const s = Math.max(3, Math.min(12, Math.floor((h - m.cover - 1) / 2)));
              return {
                group: `${b}x${h}`,
                ...set(`${b} × ${h} in., (${count}) ${size}`, b * h + 40 * count * bar(size).A, {
                  b,
                  h,
                  bottom: { size, count },
                  top: m.spans.length > 1 || m.fixedLeft || m.fixedRight ? { size, count } : m.top,
                  stirrup: { ...m.stirrup, end: s, rest: s },
                }),
              };
            }),
          ),
        ),
      );
    case "concreteSlab":
      return [4, 5, 6, 7, 8, 10, 12].flatMap((h) =>
        ["#4", "#5", "#6"].flatMap((size) =>
          [18, 12, 9, 6]
            .filter((spacing) => spacing <= 3 * h)
            .map((spacing) => ({
              group: String(h),
              ...set(`${h} in., ${size} @ ${spacing} in.`, h + (4 * bar(size).A * 12) / spacing, {
                h,
                bottom: { size, spacing },
                top: { size, spacing },
              }),
            })),
        ),
      );
    case "concreteColumn":
      return [10, 12, 14, 16, 18, 20].flatMap((b) =>
        ["#5", "#6", "#7", "#8"].flatMap((size) =>
          [2, 3].map((n) => ({
            group: String(b),
            ...set(`${b} × ${b} in., (${n === 2 ? 4 : 8}) ${size}`, b * b + 40 * (n === 2 ? 4 : 8) * bar(size).A, {
              b,
              h: b,
              bars: { size, nb: n, nh: n },
              ties: { ...m.ties, spacing: Math.floor(Math.min(16 * bar(size).d, 48 * bar(m.ties.size).d, b)) },
            }),
          })),
        ),
      );
    case "steelConnection": {
      const sh = steelShape(m.beam.shape);
      const most = Math.min(8, Math.floor((sh.d - 2 * sh.kdes - 2 * m.bolt.Lev) / m.bolt.s) + 1);
      return [0.75, 0.875].flatMap((d) =>
        [0.25, 0.375, 0.5].flatMap((t) =>
          Array.from({ length: Math.max(0, most - 1) }, (_, i) => i + 2).map((n) =>
            set(`(${n}) ${fmtInFraction(d)} in. bolts, ${fmtInFraction(t)} in. plate`, n * d * d + t, {
              bolt: { ...m.bolt, d, n },
              plate: { ...m.plate, t },
              angle: { ...m.angle, t: Math.max(0.25, t) },
              // 5/8 of the plate thickness: the plate yields before the weld
              weld: { ...m.weld, w: Math.ceil((t * 5) / 8 / 0.0625) * 0.0625 },
            }),
          ),
        ),
      );
    }
    case "basePlate": {
      const sh = steelShape(m.column);
      return [4, 6, 8].flatMap((over) => {
        // the rods outside the column, 1-1/2 in. from the plate's edge
        const [N, B] = [Math.ceil(sh.d) + over + 2, Math.ceil(sh.bf) + over + 2];
        // not over the edge of the wall or footing
        const [x1, x2, y1, y2] = m.foundation.edges;
        if (!m.pier && (N / 2 > Math.min(x1, x2) || B / 2 > Math.min(y1, y2))) return [];
        return [0.625, 0.75, 1].flatMap((d) =>
          [0.5, 0.75, 1, 1.25].map((tp) =>
            set(`${N} × ${B} × ${fmtInFraction(tp)} in., (4) ${fmtInFraction(d)} in. rods`, N * B * tp + 40 * d * d, {
              plate: { ...m.plate, N, B, tp },
              rod: { ...m.rod, d, sx: N - 3, sy: B - 3, e1: 1.5, Abrg: headArea(d) },
            }),
          ),
        );
      });
    }
    case "beamBearing": {
      const sh = steelShape(m.beam);
      const N = Math.min(m.wall.t - 1, 8);
      return [2, 4, 6].flatMap((over) =>
        [0.5, 0.75, 1, 1.25].map((tp) => {
          const B = Math.ceil(sh.bf) + over;
          return set(`${fmt(N, 1)} × ${B} × ${fmtInFraction(tp)} in.`, N * B * tp, {
            plate: { ...m.plate, N, B, tp },
            ...(m.anchors ? { anchors: { ...m.anchors, sy: Math.max(m.anchors.sy, B - 3) } } : {}),
          });
        }),
      );
    }
    case "footing": {
      const n0 = m.rebar?.count;
      const steps = m.type === "pad" ? 0.5 : 0.25;
      const out: Cand[] = [];
      for (let B = m.type === "pad" ? 1.5 : 1; B <= (m.type === "pad" ? 8 : 4) + 1e-9; B += steps)
        for (const h of [...new Set([m.h, 12, 18, 24])])
          for (const count of n0 ? [2, 3, 4, 5, 6, 8, 10] : [undefined])
            out.push({
              group: `${B}x${h}`,
              ...set(
                `${fmt(B * 12, 0)}${m.type === "pad" ? ` × ${fmt(B * 12, 0)}` : " wide"} × ${fmt(h, 0)} in.${count ? `, (${count}) ${m.rebar!.size}` : ""}`,
                B * (m.type === "pad" ? B : 1) * h + (count ?? 0) * 0.01,
                {
                  B,
                  ...(m.type === "pad" ? { L: B } : {}),
                  h,
                  ...(count ? { rebar: { ...m.rebar!, count } } : {}),
                },
              ),
            });
      return out;
    }
    default:
      return [];
  }
}

export const canSize = (m: MemberSpec) => candidates(m).length > 0;

const WOOD: Extract<MemberSpec, { kind: "beam" }>["material"][] = [
  { kind: "sawn", species: "DF-L", grade: "No.2", size: "4x10", plies: 1 },
  { kind: "scl", product: "LVL 2.0E", plies: 2, plyWidth: 1.75, d: 11.875 },
  { kind: "scl", product: "PSL 2.2E", plies: 1, plyWidth: 3.5, d: 11.875 },
  { kind: "glulam", combo: "24F-V4", b: 5.125, d: 12 },
];
const STRINGER: Extract<MemberSpec, { kind: "stair" }>["material"][] = [
  { kind: "sawn", species: "DF-L", grade: "No.2", size: "2x12", plies: 1 },
  { kind: "scl", product: "LSL 1.55E", plies: 1, plyWidth: 1.75, d: 14 },
  { kind: "scl", product: "LVL 2.0E", plies: 1, plyWidth: 1.75, d: 14 },
];
const groupOf = (m: MemberSpec) =>
  m.kind === "beam" || m.kind === "post" || m.kind === "stair"
    ? m.material.kind === "sawn"
      ? `Sawn ${m.material.species} ${m.material.grade}`
      : m.material.kind === "glulam"
        ? `Glulam ${m.material.combo}`
        : m.material.product
    : m.kind === "steelBeam" || m.kind === "steelColumn"
      ? m.shape.startsWith("HSS")
        ? "HSS"
        : "W shapes"
      : "Sizes";

/**
 * The standard sections a member can be given, in every material of its kind; within its own material
 * the species, grade or combination stays. A footing keeps its bar count.
 */
export function sectionOptions(m: MemberSpec): { group: string; label: string; member: MemberSpec }[] {
  const as: MemberSpec[] =
    m.kind === "beam" || m.kind === "post"
      ? [
          m,
          ...WOOD.filter((w) => w.kind !== m.material.kind || w.kind === "scl").map((material) => ({ ...m, material })),
        ]
      : m.kind === "stair"
        ? [
            m,
            ...STRINGER.filter((w) => w.kind !== m.material.kind || w.kind === "scl").map((material) => ({
              ...m,
              material,
            })),
          ]
        : m.kind === "steelBeam" || m.kind === "steelColumn"
          ? [W_SHAPES[0].name, HSS_NAMES[0]].map((shape) => ({ ...m, shape }))
          : [m];
  const bars = m.kind === "footing" ? m.rebar?.count : undefined;
  const seen = new Set<string>();
  return as
    .flatMap((x) => candidates(x, true))
    .filter((c) => bars === undefined || (c.member as { rebar?: { count?: number } }).rebar?.count === bars)
    .filter((c) => !seen.has(c.label) && seen.add(c.label))
    .map(({ label, member }) => ({ group: groupOf(member), label, member }));
}

/** members whose design needs the whole project (their demand is shared along a wall line) */
const LATERAL = new Set<MemberSpec["kind"]>(["shearWall", "shearPanel", "diaphragm"]);

/** the member and everything it takes load from */
function upstream(p: Project, m: MemberSpec): Project {
  const byId = new Map(p.members.map((x) => [x.id, x]));
  const keep = new Set([m.id]);
  const stack = [m.id];
  while (stack.length)
    for (const d of dependencies(byId.get(stack.pop()!)!, p))
      if (byId.has(d) && !keep.has(d)) {
        keep.add(d);
        stack.push(d);
      }
  // the columns under a concrete beam cast with them restrain it: without what they carry
  const under = new Set([...keep].flatMap((id) => castWith(p, byId.get(id)!)).filter((id) => !keep.has(id)));
  const members = p.members.flatMap((x) =>
    keep.has(x.id) ? [x] : under.has(x.id) ? [{ ...x, links: [] } as MemberSpec] : [],
  );
  // the plan size, roof height and slope stay: the roof wind reads them
  return members.some((x) => LATERAL.has(x.kind))
    ? p
    : { ...p, lateral: p.lateral && { ...p.lateral, enabled: false }, members };
}

/** the `n` lightest sizes that pass, lightest first; `fits`: sizes to try at all */
export function passingSizes(p: Project, m: MemberSpec, n = 5, fits?: (m: MemberSpec) => boolean): SizeOption[] {
  const sub = upstream(p, m);
  const out: SizeOption[] = [];
  const done = new Set<string>();
  for (const c of candidates(m).sort((a, b) => a.w - b.w)) {
    if ((c.group && done.has(c.group)) || fits?.(c.member) === false) continue;
    const r = designProject({ ...sub, members: sub.members.map((x) => (x.id === m.id ? c.member : x)) }).outcomes.get(
      m.id,
    )?.result;
    if (!r?.pass) continue;
    if (c.group) done.add(c.group);
    out.push({ label: c.label, member: c.member, ratio: r.governing.ratio, governing: r.governing.name });
    if (out.length === n) break;
  }
  return out;
}

export interface Resize {
  id: string;
  mark: string;
  /** the size now */
  now?: string;
  /** D/C now (undefined: the member does not design) */
  before?: number;
  option?: SizeOption;
}

/** m is lighter than the size x offered for it */
const lighter = (m: MemberSpec, x: MemberSpec) => {
  const key = (s: MemberSpec) => JSON.stringify(s);
  const all = candidates(m);
  const w = (s: MemberSpec) => all.find((c) => key(c.member) === key(s))?.w;
  return (w(m) ?? Infinity) <= (w(x) ?? 0);
};
/**
 * What a lighter size must keep: the depth of the floor, roof and flush framing, the thickness of the walls, and the
 * material and width of a wood beam or post, which its wall and its caps fit
 */
const keeps = (m: MemberSpec) => (x: MemberSpec) =>
  !(m.kind === "beam" || m.kind === "post") ? keepsDepth(m)(x) : woodKept(m, x as typeof m);
const woodKept = (m: WoodStick, x: WoodStick) => {
  const [a, b] = [woodSize(m), woodSize(x)];
  const flush = m.kind === "beam" && m.role === "flush";
  return m.material.kind === x.material.kind && Math.abs(a.b - b.b) < 0.1 && (!flush || Math.abs(a.d - b.d) < 0.1);
};
const keepsDepth = (m: MemberSpec) => (x: MemberSpec) =>
  "size" in m && "size" in x
    ? m.size === x.size
    : m.kind === "ijoist"
      ? (x as typeof m).depth === m.depth
      : m.kind === "concreteSlab"
        ? (x as typeof m).h === m.h
        : // the depth under the notches of a stringer
          m.kind !== "stair" || JSON.stringify((x as typeof m).material) === JSON.stringify(m.material);
type WoodStick = Extract<MemberSpec, { kind: "beam" | "post" }>;
const woodSize = ({ material: w }: WoodStick) => {
  if (w.kind === "glulam") return w;
  if (w.kind === "scl") return { b: w.plies * w.plyWidth, d: w.d };
  const s = sawnDressed(w.size);
  return { b: w.plies * s.b, d: s.d };
};

/**
 * The lightest passing size for one failing member after another, down the load path, each with the
 * sizes chosen before it in place. `all`: a lighter size for the passing members too, where one passes.
 * Members existing on site are left to the engineer.
 */
export async function sizeFailing(
  p: Project,
  onStep: (done: number, of: number) => void,
  all = false,
): Promise<Resize[]> {
  const d = designProject(p);
  const passes = (m: MemberSpec) => !!d.outcomes.get(m.id)?.result?.pass;
  const failing = d.order
    .map((id) => p.members.find((m) => m.id === id)!)
    .filter((m) => m.status === "new" && (all || !passes(m)) && canSize(m));
  let q = p;
  const out: Resize[] = [];
  for (const [i, m] of failing.entries()) {
    onStep(i, failing.length);
    await new Promise((r) => setTimeout(r)); // let the page draw between members
    const option = passingSizes(q, m, 1, passes(m) ? keeps(m) : undefined)[0];
    const same = option && JSON.stringify(option.member) === JSON.stringify(m);
    // the size it has is the lightest, or lighter than any listed
    if (passes(m) && (!option || same || lighter(m, option.member))) continue;
    if (option) q = { ...q, members: q.members.map((x) => (x.id === m.id ? option.member : x)) };
    const r = d.outcomes.get(m.id)?.result;
    out.push({ id: m.id, mark: m.mark, now: r?.callout, before: r?.governing.ratio, option });
  }
  return out;
}

type RcBeam = Extract<MemberSpec, { kind: "concreteBeam" }>;
type RcColumn = Extract<MemberSpec, { kind: "concreteColumn" }>;
export interface BarChoice {
  id: string;
  mark: string;
  before?: string;
  after?: string;
  /** D/C with the new bars; undefined: no bars of this size carry it in this section */
  ratio?: number;
}

/** the checks that fail with a member as given (undefined: it has no design), designed with what it takes load from */
function failsOf(p: Project, m: MemberSpec) {
  const sub = upstream(p, m);
  const r = designProject({ ...sub, members: sub.members.map((x) => (x.id === m.id ? m : x)) }).outcomes.get(
    m.id,
  )?.result;
  return r && { r, names: r.checks.filter((c) => !c.pass).map((c) => c.name) };
}
const upTo = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);

/** fewest bars top and bottom, in two layers at most, and the widest stirrups to the whole inch */
function beamBars(p: Project, m: RcBeam): RcBeam | undefined {
  const free = (q: RcBeam, what: RegExp) => !(failsOf(p, q)?.names ?? [""]).some((n) => !n || what.test(n));
  const most = (size: string) => Math.min(12, 2 * barsPerLayer(m.b, m.cover, bar(m.stirrup.size).d, bar(size).d));
  const bottom = upTo(2, most(m.bottom.size)).find((count) =>
    free({ ...m, bottom: { ...m.bottom, count } }, /positive moment/),
  );
  const top = upTo(2, most(m.top.size)).find((count) => free({ ...m, top: { ...m.top, count } }, /negative moment/));
  if (!bottom || !top) return undefined;
  const wide = upTo(3, 12).reverse();
  // more bottom bars than bending needs where the deflection asks for them
  for (const count of upTo(bottom, most(m.bottom.size))) {
    const at = (end: number, rest: number): RcBeam => ({
      ...{ ...m, bottom: { ...m.bottom, count }, top: { ...m.top, count: top } },
      stirrup: { ...m.stirrup, end, rest },
    });
    const rest = wide.find((s) => free(at(s, s), /spacing, balance/));
    const end = rest && wide.find((s) => s <= rest && free(at(s, rest), /./));
    if (end) return at(end, rest);
  }
  return undefined;
}

/** fewest bars, of the arrangements with as many the one with the lowest D/C */
function columnBars(p: Project, m: RcColumn): RcColumn | undefined {
  const spacing = Math.floor(Math.min(16 * bar(m.bars.size).d, 48 * bar(m.ties.size).d, m.b, m.h));
  const sets = upTo(2, 6).flatMap((nb) => upTo(2, 6).map((nh) => ({ nb, nh, n: 2 * nb + 2 * (nh - 2) })));
  for (const n of [...new Set(sets.map((s) => s.n))].sort((a, b) => a - b)) {
    const ok = sets
      .filter((s) => s.n === n)
      .flatMap(({ nb, nh }) => {
        const q: RcColumn = { ...m, bars: { ...m.bars, nb, nh }, ties: { ...m.ties, spacing } };
        const d = failsOf(p, q);
        return d && !d.names.length ? [{ q, ratio: d.r.governing.ratio }] : [];
      });
    if (ok.length) return ok.reduce((a, b) => (b.ratio < a.ratio ? b : a)).q;
  }
  return undefined;
}

/**
 * The reinforcement of the new concrete beams and columns, each with the bar sizes and the section it has. Bars do not
 * change the stiffness, so the members are independent of each other.
 */
export async function designBars(
  p: Project,
  onStep: (done: number, of: number) => void = () => {},
): Promise<{ members: MemberSpec[]; choices: BarChoice[] }> {
  const todo = p.members.filter(
    (m): m is RcBeam | RcColumn => m.status === "new" && (m.kind === "concreteBeam" || m.kind === "concreteColumn"),
  );
  const members: MemberSpec[] = [];
  const choices: BarChoice[] = [];
  for (const [i, m] of todo.entries()) {
    onStep(i, todo.length);
    await new Promise((r) => setTimeout(r)); // let the page draw between members
    const q = m.kind === "concreteBeam" ? beamBars(p, m) : columnBars(p, m);
    const after = q && failsOf(p, q)?.r;
    const before = failsOf(p, m)?.r.callout;
    choices.push({ id: m.id, mark: m.mark, before, after: after?.callout, ratio: after?.governing.ratio });
    if (q) members.push(q);
  }
  return { members, choices };
}

type Strip = Extract<MemberSpec, { kind: "footing" }>;
type Bars = NonNullable<Strip["longitudinal"]>;

/**
 * The bars along a strip that carry its bending and shear on soil springs, one set for its whole length: up to four
 * a face, then the next size. `had`: the bars there now, which the hold-down uplift needs.
 */
function stripBars(p: Project, m: Strip, runs: { s: StripResult; wide: WidePart[] }[], had: Bars[]): Bars | undefined {
  const across = [m.B, ...runs.flatMap((r) => r.wide.map((w) => w.B))].map(
    (B) => B * 12 - 2 * p.criteria.concrete.cover,
  );
  // 3 in. to 18 in. apart
  const most = Math.floor(Math.min(...across) / 3) + 1;
  const few = Math.ceil(Math.max(...across) / 18 - 1e-6) + 1;
  for (const size of ["#4", "#5", "#6"]) {
    const { A } = bar(size);
    const from = (face: "top" | "bottom") =>
      Math.max(few, ...had.map((l) => Math.ceil((l[face] * bar(l.size).A) / A - 1e-6)));
    const long: Bars = { size, top: from("top"), bottom: from("bottom") };
    const short = () => {
      for (const { s, wide } of runs) {
        const parts = wide.map((w) => (w.mark ? { ...w, long } : w));
        const caps = new Map(
          [...new Set(s.mid)].map((x) => [x, strengthOf({ ...m, longitudinal: long }, p, parts, x)]),
        );
        for (const [i, x] of s.mid.entries()) {
          const cap = caps.get(x)!;
          if (s.Mmax[i] > cap.bottom) return "bottom";
          if (-s.Mmin[i] > cap.top) return "top";
          if (Math.max(s.Vmax[i], -s.Vmin[i]) > cap.V) return long.top < long.bottom ? "top" : "bottom";
        }
      }
      return undefined;
    };
    const limit = size === "#6" ? most : Math.min(4, most);
    while (long.top <= limit && long.bottom <= limit) {
      const face = short();
      if (!face) return long;
      long[face]++;
    }
  }
  return undefined;
}

/**
 * Bars along the new strip footings that fail in bending or shear on soil springs, the same in the footings under
 * the shear walls of the line. Bars do not change the stiffness of the frame, so it is solved once. A strip that
 * needs more depth or width is left as it is; Check model names it.
 */
export function sizeStripBars(p: Project): Project {
  const q: Project = { ...p, footingSprings: true };
  const { soil, model } = analyseFrame(q, designProject(q));
  const bars = new Map<string, Bars>();
  for (const id of new Set(soil!.strips.map((s) => s.memberId))) {
    const m = q.members.find((x) => x.id === id) as Strip;
    const runs = soil!.strips
      .filter((s) => s.memberId === id)
      .map((s) => ({ s, wide: model.soil!.strips.find((x) => x.key === s.key)!.wide }));
    const marks = new Set(runs.flatMap((r) => r.wide.map((w) => w.mark)));
    const line = [m, ...q.members.flatMap((x) => (x.kind === "holdownFooting" && marks.has(x.mark) ? [x] : []))];
    const over = runs.some(({ s }) => [s.bottom, s.top, s.shear].some((c) => c.demand > c.capacity));
    if (!over || line.some((x) => x.status !== "new")) continue;
    const l = stripBars(q, m, runs, line.flatMap((x) => x.longitudinal ?? [])); // prettier-ignore
    if (l) for (const x of line) bars.set(x.id, l);
  }
  const at = (x: MemberSpec) => bars.get(x.id);
  return {
    ...q,
    members: q.members.map((x) =>
      (x.kind === "footing" || x.kind === "holdownFooting") && at(x) ? { ...x, longitudinal: at(x) } : x,
    ),
  };
}
