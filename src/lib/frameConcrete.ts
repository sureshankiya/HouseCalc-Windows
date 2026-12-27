/**
 * Concrete beams and columns cast together in the 3D frame (project.rigidConcrete): no hinge where a concrete beam
 * meets a concrete column. The frame moments are checked against the bars of the members' own designs, with live load
 * on any set of spans (ACI 318-19 6.4). Gravity frames only: every joint is held sideways by the walls and diaphragms.
 */

import { elementForces, type ElementForces, type FrameCase, type FrameElement } from "@/engine/analysis/frame3d";
import type { SolvedFrame } from "@/engine/analysis/frame3d";
import { fmt } from "@/engine/core/fmt";
import { bar, momentAtAxial, oneWayShear } from "@/engine/design/concrete";
import { concreteE, rowsOf, type ConcreteBeamResult, type ConcreteColumnResult } from "@/engine/members/concreteFrame";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import {
  combineCases,
  vectorOf,
  type CaseId,
  type CaseVector,
  type FrameCombo,
  type LateralTable,
} from "./frameLateral";
import type { FrameModel } from "./frameModel";
import type { StripPeak } from "./frameSoil";
import type { RcDesign } from "./interop";

interface Place {
  memberId: string;
  mark: string;
  /** placed location (0: the member's own plan location) */
  k: number;
}
export interface CastBeam extends Place {
  /** lb-ft and lb; hogging at the face of the column, shear at d from it */
  sag: StripPeak;
  hog: StripPeak;
  shear: StripPeak;
  pass: boolean;
}
export interface CastColumn extends Place {
  /** the governing combination: lb, lb-ft; M with slenderness, φM at P */
  P: number;
  Mx: number;
  My: number;
  phiMx: number;
  phiMy: number;
  ratio: number;
  combo: string;
  axial: StripPeak;
  shear: StripPeak;
  pass: boolean;
}
export interface CastResult {
  beams: CastBeam[];
  columns: CastColumn[];
}

/** live loads act on any set of spans; a part of the snow stays (ASCE 7 7.5: half) */
const LEAST: Partial<Record<CaseId, number>> = { L: 0, Lr: 0, S: 0.5 };
const FRAME_N = 24;

/** a value by case, and the part of it from the load on each span, by case */
interface Response {
  v: CaseVector;
  spans: { t: CaseId; v: number }[];
}
/** a response in a combination with the load on the spans that make it largest (sign 1) or least (−1) */
const extreme = ({ v, spans }: Response, c: FrameCombo, sign: 1 | -1) =>
  spans.reduce(
    (s, q) => {
      const off = (c.factors[q.t] ?? 0) * (LEAST[q.t]! - 1) * q.v;
      return sign * off > 0 ? s + off : s;
    },
    combineCases(v, c),
  );

export function castResult(
  design: ProjectDesign,
  model: FrameModel,
  els: FrameElement[],
  sol: SolvedFrame,
  ix: Map<CaseId, number>,
  combos: FrameCombo[],
): CastResult {
  const out: CastResult = { beams: [], columns: [] };
  const cast = model.cast!;
  const resultOf = <T>(id: string) => design.outcomes.get(id)?.result as T | undefined;
  const members = model.objs.flatMap((o) => {
    const m = o.inst.m;
    const ends = o.els.filter((e) => e >= 0);
    const on = ends.some((e) => cast.has(els[e].i) || cast.has(els[e].j));
    return on && (m.kind === "concreteBeam" || m.kind === "concreteColumn") ? [{ o, ends }] : [];
  });

  // the load of each beam span on its own
  const spanAt = new Map<number, string>();
  for (const o of model.objs)
    if (o.inst.m.kind === "concreteBeam") {
      const stops = (resultOf<ConcreteBeamResult>(o.inst.m.id)?.supports ?? []).slice(1, -1);
      o.els.forEach(
        (e, i) => e >= 0 && spanAt.set(e, `${o.key}/${stops.filter((x) => o.stations[i] > x - 0.1).length}`),
      );
    }
  const parts: { t: CaseId; c: FrameCase }[] = [];
  for (const c of model.cases) {
    const t = c.id as CaseId;
    if (LEAST[t] === undefined) continue;
    const by = new Map<string, FrameCase>();
    for (const l of c.loads) {
      const key = (l.kind === "node" ? undefined : spanAt.get(l.el)) ?? "rest";
      const g = by.get(key) ?? { id: t, loads: [] };
      g.loads.push(l);
      by.set(key, g);
    }
    for (const g of by.values()) parts.push({ t, c: g });
  }
  const alone = sol.respond(parts.map((q) => q.c));
  const respond = (k: number, extra: number[] = []) => {
    const cuts = model.cases.flatMap((c) =>
      c.loads.flatMap((l) => (l.kind === "node" || l.el !== k ? [] : l.kind === "dist" ? [l.x1, l.x2] : [l.x])),
    );
    const at = [...cuts, ...extra];
    const all = sol.cases.map((c, i) => elementForces(els[k], k, sol, c, model.cases[i]?.loads ?? [], FRAME_N, at));
    const some = alone.map((c, i) => elementForces(els[k], k, sol, c, parts[i].c.loads, FRAME_N, at));
    return {
      x: all[0].x,
      of: (f: (e: ElementForces) => number): Response => ({
        v: vectorOf(ix, (i) => f(all[i])),
        spans: some.map((e, i) => ({ t: parts[i].t, v: f(e) })),
      }),
    };
  };
  const peak = (capacity: number): StripPeak => ({ demand: 0, x: 0, combo: "", capacity });
  const take = (q: StripPeak, demand: number, x: number, combo: string, capacity = q.capacity) => {
    if (demand * q.capacity > q.demand * capacity) Object.assign(q, { demand, x, combo, capacity });
  };
  const under = (q: StripPeak) => q.demand <= q.capacity;

  for (const { o, ends } of members) {
    const m = o.inst.m;
    const place: Place = { memberId: m.id, mark: m.mark, k: o.inst.k };
    if (m.kind === "concreteBeam") {
      const r = resultOf<ConcreteBeamResult>(m.id);
      if (!r) continue;
      // supports: the faces of the columns, of the other bearings by the support width of the beam
      const faces = new Map<number, number>();
      for (const x of r.supports) faces.set(x, m.support / 24);
      o.stations.forEach((s, i) => {
        const e = o.els[i] >= 0 ? els[o.els[i]].i : i > 0 && o.els[i - 1] >= 0 ? els[o.els[i - 1]].j : -1;
        const c = cast.get(e);
        if (!c) return;
        for (const x of faces.keys()) if (Math.abs(x - s) < 0.1) faces.delete(x);
        faces.set(s, (Math.abs(o.u[0]) * c.b + Math.abs(o.u[1]) * c.h) / 24);
      });
      const d = r.d / 12;
      const stations = ends.flatMap((k) => {
        const s0 = model.info[k].s;
        const f = respond(
          k,
          [...faces].flatMap(([x, c]) => [-c - d, -c, c, c + d].map((q) => x + q - s0)),
        );
        return f.x.map((x, j) => ({
          x: s0 + x,
          M: f.of((e) => e.Mz[j]),
          V: f.of((e) => e.Vy[j]),
        }));
      });
      // a load that lands within d of a face: the shear at the face counts (9.4.3.2)
      const jump = (from: number, to: number) =>
        stations.some((q, i) => {
          const n = stations[i + 1];
          if (!n || n.x - q.x > 1e-6 || q.x < from || q.x > to) return false;
          return Object.keys(q.V.v).some((t) => Math.abs(n.V.v[t as CaseId]! - q.V.v[t as CaseId]!) > 1);
        });
      const clear = [...faces].map(([x, c]) => ({
        ...{ x, c },
        before: jump(x - c - d, x - c) ? c : c + d,
        after: jump(x + c, x + c + d) ? c : c + d,
      }));
      const b: Omit<CastBeam, keyof Place | "pass"> = {
        sag: peak(r.phiMpos),
        hog: peak(r.phiMneg),
        shear: peak(r.phiV),
      };
      for (const { x, M, V } of stations) {
        const far = Math.min(...clear.map((q) => Math.abs(x - q.x) - q.c));
        const shears = clear.every((q) => (x < q.x ? q.x - x >= q.before - 1e-6 : x - q.x >= q.after - 1e-6));
        for (const c of combos) {
          take(b.sag, extreme(M, c, 1), x, c.label);
          if (far > -1e-6) take(b.hog, -extreme(M, c, -1), x, c.label);
          if (shears)
            take(
              b.shear,
              Math.max(extreme(V, c, 1), -extreme(V, c, -1)),
              x,
              c.label,
              far <= r.endZone ? r.phiV : r.phiVrest,
            );
        }
      }
      out.beams.push({ ...place, ...b, pass: [b.sag, b.hog, b.shear].every(under) });
      continue;
    }
    if (m.kind !== "concreteColumn") continue;
    const r = resultOf<ConcreteColumnResult>(m.id);
    if (!r) continue;
    const { fc, fy, bars, K } = r.input;
    const db = bar(bars.size);
    const edge = m.cover + bar(m.ties.size).d + db.d / 2;
    // bending about x: depth h (along Y), the element's My; about y: depth b (along X), its Mz
    const axes = {
      x: { t: m.h, w: m.b, bars: rowsOf(m.h, bars.nb, bars.nh, edge, db.A) },
      y: { t: m.b, w: m.h, bars: rowsOf(m.b, bars.nh, bars.nb, edge, db.A) },
    };
    const Lu = m.height * 12;
    const f = respond(ends[0]);
    const n = f.x.length - 1;
    const rs = [
      f.of((e) => -e.N[0]),
      f.of((e) => e.My[n]),
      f.of((e) => e.Mz[n]),
      f.of((e) => e.My[0]),
      f.of((e) => e.Mz[0]),
    ];
    const [shearY, shearX] = [f.of((e) => e.Vz[0]), f.of((e) => e.Vy[0])];
    const phiVc = (a: (typeof axes)["x"]) =>
      oneWayShear(a.w, a.t - edge, a.bars.slice(1).reduce((s, q) => s + q.A, 0) / 2, fc).phiVc / 2;
    const c0: CastColumn = {
      ...place,
      ...{ P: 0, Mx: 0, My: 0, phiMx: 0, phiMy: 0, ratio: 0, combo: "", pass: false },
      axial: peak(r.phiPnMax),
      shear: peak(Math.min(phiVc(axes.x), phiVc(axes.y))),
    };
    const one = (axis: "x" | "y", P: number, top: number, base: number, PD: number) => {
      const a = axes[axis];
      const M2 = Math.max(Math.abs(top), Math.abs(base)) * 12;
      // M1 / M2 is negative in single curvature (6.2.5.1): end moments of the same sign in the diagram
      const ratio = M2 > 0 ? (-Math.sign(top * base) * Math.min(Math.abs(top), Math.abs(base)) * 12) / M2 : 0;
      const least = P > 0 ? P * (0.6 + 0.03 * a.t) : 0;
      const slender = (K * Lu) / (0.3 * a.t) > Math.min(40, 34 + 12 * ratio);
      const magnify = (Cm: number) => {
        if (!slender || P <= 0) return 1;
        const EI = (0.4 * concreteE(fc) * ((a.w * a.t ** 3) / 12)) / (1 + Math.min(1, Math.max(0, PD / P)));
        const Pc = (Math.PI ** 2 * EI) / (K * Lu) ** 2;
        return 0.75 * Pc > P ? Math.max(1, Cm / (1 - P / (0.75 * Pc))) : 99;
      };
      const cap = P >= 0 ? momentAtAxial(P, a.w, a.t, a.bars, fc, fy).phiMn : 0;
      // the least moment acts about one axis at a time (6.6.4.5.4)
      const M = magnify(0.6 - 0.4 * ratio) * M2;
      const Mleast = least > M2 ? magnify(1) * least : M;
      const q = (v: number) => (cap > 0 ? v / cap : v > 0 ? 99 : 0);
      return { M: M / 12, Mleast: Mleast / 12, phiM: cap / 12, q: q(M), qLeast: q(Mleast) };
    };
    // each combination with the load on the spans that make P, or a moment, or two moments together the largest
    const weights = [0, 1, 2, 3, 4]
      .flatMap((i) => [1, -1].map((s) => rs.map((_, j) => (i === j ? s : 0))))
      .concat([1, -1].flatMap((s) => [1, -1].map((t) => [0, s, t, 0, 0])));
    for (const c of combos) {
      take(c0.axial, extreme(rs[0], c, 1), 0, c.label);
      for (const s of [shearX, shearY]) take(c0.shear, Math.max(extreme(s, c, 1), -extreme(s, c, -1)), 0, c.label);
      const full = rs.map((q) => combineCases(q.v, c));
      const sets = weights.map((w) => {
        const off = parts.map(({ t }, i) => {
          const k = (c.factors[t] ?? 0) * (LEAST[t]! - 1);
          return k * rs.reduce((s, q, j) => s + w[j] * q.spans[i].v, 0) > 0 ? k : 0;
        });
        return full.map((v, j) => v + off.reduce((s, k, i) => s + k * rs[j].spans[i].v, 0));
      });
      const PD = (c.factors.D ?? 0) * rs[0].v.D;
      for (const [P, xt, yt, xb, yb] of [full, ...sets]) {
        const [x, y] = [one("x", P, xt, xb, PD), one("y", P, yt, yb, PD)];
        for (const [ratio, Mx, My] of [
          [x.q + y.q, x.M, y.M],
          [x.qLeast, x.Mleast, 0],
          [y.qLeast, 0, y.Mleast],
        ])
          if (ratio > c0.ratio) Object.assign(c0, { P, Mx, My, phiMx: x.phiM, phiMy: y.phiM, ratio, combo: c.label });
      }
    }
    out.columns.push({ ...c0, pass: c0.ratio <= 1 && under(c0.axial) && under(c0.shear) });
  }
  return out;
}

/** the members that are cast together, by their data: what STAAD.Pro needs to design them */
export function rcGroups(p: Project, model: FrameModel): RcDesign[] {
  const no = (size: string) => Number(size.slice(1));
  return model.objs.flatMap(({ inst: { m }, els }): RcDesign[] => {
    const on = els.filter((e) => e >= 0);
    if (!on.length || (m.kind !== "concreteBeam" && m.kind !== "concreteColumn")) return [];
    const [main, tie] = m.kind === "concreteBeam" ? [m.bottom.size, m.stirrup.size] : [m.bars.size, m.ties.size];
    return [
      {
        ...{ type: m.kind === "concreteBeam" ? "BEAM" : "COLUMN", els: on },
        ...{ fc: m.fc / 1000, fy: p.criteria.concrete.fy / 1000, cover: m.cover + bar(tie).d },
        ...{ main: no(main), tie: no(tie) },
      },
    ];
  });
}

const dc = (q: StripPeak) => q.demand / q.capacity;
export const beamWorst = (b: CastBeam): [string, StripPeak] =>
  (
    [
      ["bending at the bottom", b.sag],
      ["bending at the top, at the column face", b.hog],
      ["shear", b.shear],
    ] as [string, StripPeak][]
  ).reduce((a, q) => (dc(q[1]) > dc(a[1]) ? q : a));

/** the largest D/C of each member over its locations */
export function castRatios(r: CastResult): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string, v: number) => out.set(id, Math.max(v, out.get(id) ?? 0));
  for (const b of r.beams) add(b.memberId, dc(beamWorst(b)[1]));
  for (const c of r.columns) add(c.memberId, Math.max(c.ratio, dc(c.axial), dc(c.shear)));
  return out;
}

/** what does not pass, for the model check */
export const castFailures = (r: CastResult): (Place & { text: string })[] => [
  ...r.beams.flatMap((b) => {
    if (b.pass) return [];
    const [name, q] = beamWorst(b);
    return [
      {
        ...b,
        text: `${b.mark} cast with its columns fails: ${name}, D/C ${fmt(dc(q), 2)}, ${q.combo}, ${fmt(q.x, 1)} ft from its start`,
      },
    ];
  }),
  ...r.columns.flatMap((c) =>
    c.pass
      ? []
      : [
          {
            ...c,
            text: `${c.mark} cast with its beams fails: axial load and bending D/C ${fmt(c.ratio, 2)} (${c.combo}), axial load ${fmt(dc(c.axial), 2)}, shear ${fmt(dc(c.shear), 2)}`,
          },
        ],
  ),
];

export function castTables(r: CastResult): LateralTable[] {
  const n = (v: number) => fmt(v, 0);
  const name = (s: Place) => `${s.mark}${s.k ? ` (loc. ${s.k + 1})` : ""}`;
  const of = (q: StripPeak) => `${n(q.demand)} / ${n(q.capacity)}`;
  return [
    {
      title: "Concrete beams cast with their columns (strength, live load on any spans)",
      head: [
        "Beam",
        "Mu bottom / φMn (lb-ft)",
        "Mu top at column face / φMn (lb-ft)",
        "Vu / φVn (lb)",
        "Governing",
        "D/C",
        "Result",
      ],
      align: ["left", "right", "right", "right", "left", "right", "center"],
      rows: r.beams.map((b) => {
        const [, g] = beamWorst(b);
        return {
          id: b.memberId,
          cells: [name(b), of(b.sag), of(b.hog), of(b.shear), `${g.combo}, x = ${fmt(g.x, 1)} ft`, fmt(dc(g), 2)],
          pass: b.pass,
        };
      }),
    },
    {
      title: "Concrete columns cast with their beams (strength, live load on any spans)",
      head: [
        "Column",
        "Pu (lb)",
        "Mcx / φMnx (lb-ft)",
        "Mcy / φMny (lb-ft)",
        "Combination",
        "Interaction",
        "Pu / φPn,max",
        "Vu / (φVc / 2)",
        "Result",
      ],
      align: ["left", "right", "right", "right", "left", "right", "right", "right", "center"],
      rows: r.columns.map((c) => ({
        id: c.memberId,
        cells: [
          name(c),
          n(c.P),
          `${n(c.Mx)} / ${n(c.phiMx)}`,
          `${n(c.My)} / ${n(c.phiMy)}`,
          c.combo,
          fmt(c.ratio, 2),
          fmt(dc(c.axial), 2),
          fmt(dc(c.shear), 2),
        ],
        pass: c.pass,
      })),
    },
  ].filter((t) => t.rows.length) as LateralTable[];
}

export const CAST_NOTES = [
  "Concrete beams and columns are cast together: the joints carry the beam end moments into the columns. Column bases are pinned on the footings; shear deformation is included (5/6 of the section); a beam that frames into another beam is pinned there. The torsional stiffness of the beams is left out: they twist only to follow the joints (compatibility torsion, ACI 318-19 R6.3.1.1).",
  "Every joint is held sideways by the walls and diaphragms: gravity frames braced against sidesway. Lateral forces on concrete moment frames (ACI 318-19 Ch. 18) are not covered.",
  "Live and roof live load act on any set of beam spans, snow with at least half on each (ACI 318-19 6.4.2, ASCE 7 §7.5). Hogging is taken at the face of the column (9.4.2.1), shear at d from it (9.4.3.2).",
  "Columns: end moments with slenderness by moment magnification, nonsway (6.6.4.5); both axes together by M_cx / φM_nx + M_cy / φM_ny ≤ 1; the least moment P_u (0.6 + 0.03 h) about one axis at a time. Shear up to φV_c / 2 needs no shear reinforcement (10.6.2.1).",
];
