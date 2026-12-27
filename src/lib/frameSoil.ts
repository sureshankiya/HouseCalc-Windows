/**
 * Footings on soil springs in the 3D frame (project.footingSprings; else rigid supports).
 *
 * A strip footing is a beam on the soil (Winkler): elements ≤ 1 ft of B × h, E_c = 57,000 √f'c (ACI 318 19.2.2.1), gross
 * section, on springs k_s B s at their ends; a pad on its own is one spring k_s B L, and a pad cast with a strip makes the
 * strip as wide and as thick as the pad over its length, and so does the footing under a shear wall. Strips that meet are joined; their torsional stiffness is left out,
 * so a corner passes shear and not moment.
 *
 *  - k_s: entered (geotechnical report), else 12 (SF) q_a (kcf, q_a in ksf) with SF = 3: q_ult at 1 in. of settlement
 *    (Bowles, Foundation Analysis and Design, Eq. 9-9);
 *  - the loads are net: footing and soil weight press on the soil without bending the footing. They are added to the
 *    pressure, as in the footing design, and they are what holds a footing down;
 *  - the soil does not pull. In a combination where a spring would, it is let go (its weight hangs on the footing) and the
 *    frame settles again, until the springs that bear all push. The change is kept as one more case of that combination, so
 *    every result of the frame has it;
 *  - checks: gross pressure ≤ q_a (ASD); bending and shear along the strip (strength) against its longitudinal bars.
 */

import type { CaseSolution, ElementForces, FrameSolution, SolvedFrame } from "@/engine/analysis/frame3d";
import { solveLinear } from "@/engine/analysis/trussSolver";
import { fmt } from "@/engine/core/fmt";
import { bar, flexure, oneWayShear, plainFlexure, plainOneWayShear } from "@/engine/design/concrete";
import type { FootingSpec, MasonryWallSpec, Project } from "@/engine/project/schema";
import {
  combineCases,
  vectorOf,
  type CaseId,
  type CaseVector,
  type FrameCombo,
  type LateralTable,
} from "./frameLateral";
import type { FrameModel } from "./frameModel";

/** share of its stiffness a spring keeps when the soil lets go, so a footing that lifts off is found, not lost */
const KEEP = 1e-4;
/** a footing that rises this much has nothing to hold it down, in */
const RISE = 1;

export interface SoilSpring {
  node: number;
  /** soil area on the spring, sf */
  A: number;
  /** footing and soil over it, lb */
  W: number;
}

/** a stretch of a strip cast with a pad, or designed as the footing under a shear wall: width, ft, thickness, in, bars */
export interface WidePart extends Pick<FootingSpec, "h" | "rebar" | "rebarTop"> {
  /** the footing under a shear wall: its mark, and its bars along the strip in place of the strip's own */
  mark?: string;
  long?: FootingSpec["longitudinal"];
  from: number;
  to: number;
  B: number;
}
/** a masonry or concrete wall standing on a strip: with it they are one deep beam along the footing */
export interface WallBeam {
  mark: string;
  from: number;
  to: number;
  /** E I cracked, less its shear deformation over its length, lb-in² */
  EI: number;
  /** strength in its plane, bending (horizontal bars) and shear, lb-ft and lb */
  M: number;
  V: number;
}
/** share of the walls in the section of a strip (concrete, `E`, b × h, in) at x */
export const wallShare = (walls: WallBeam[], x: number, E: number, b: number, h: number) => {
  const EI = walls.filter((w) => x > w.from && x < w.to).reduce((s, w) => s + w.EI, 0);
  return EI / (EI + (E * b * h ** 3) / 12);
};
/** the wall as a beam of its length, on its side: 0.35 I_g (ACI 318-19 Table 6.6.3.1.1(a)), G = 0.4 E */
export function wallBeam(m: MasonryWallSpec, from: number, to: number): WallBeam {
  const [H, t, l] = [m.h * 12, m.t, (to - from) * 12];
  const cmu = m.material === "cmu" && m.cmu;
  const f = cmu ? cmu.fm : (m.concrete?.fc ?? 2500);
  const E = cmu ? 900 * f : concreteE(f);
  const Ig = (t * H ** 3) / 12;
  // the horizontal bars over the height yield (T = A_s f_y), the edge in compression
  const T = ((m.horizontal.count * bar(m.horizontal.size).A * H) / m.horizontal.spacing) * m.fy;
  const a = T / ((cmu ? 0.8 : 0.85) * f * t);
  return {
    ...{ mark: m.mark, from, to },
    // a load at the middle: 5/6 of the section in shear
    EI: (0.35 * E * Ig) / (1 + (12 * 0.35 * Ig) / (0.4 * ((5 * t * H) / 6) * l ** 2)),
    M: (0.9 * T * Math.max(0, H - a)) / 2 / 12,
    // TMS 402 §9.3.3 with M / (V d) = 1, φ = 0.8; ACI 318 22.5.5.1 with 0.8 H, φ = 0.75
    V: cmu ? 0.8 * 2.25 * Math.sqrt(f) * t * H : 0.75 * 2 * Math.sqrt(f) * t * 0.8 * H,
  };
}
/** the section of a strip at x: its own, or with the pad or the shear-wall footing there */
export const widest = (m: Pick<FootingSpec, "B" | "h" | "longitudinal">, wide: WidePart[], x: number) => {
  const at = wide.filter((q) => x > q.from && x < q.to);
  return {
    B: Math.max(m.B, ...at.map((q) => q.B)),
    h: Math.max(m.h, ...at.map((q) => q.h)),
    pad: at.find((q) => !q.mark),
    long: at.find((q) => q.long)?.long ?? m.longitudinal,
  };
};

export interface FrameSoil {
  /** modulus of subgrade reaction, lb/in³ */
  ks: number;
  source: string;
  springs: SoilSpring[];
  /** strip footings: stations along each and the node there */
  strips: {
    key: string;
    mark: string;
    k: number;
    memberId: string;
    L: number;
    x: number[];
    nodes: number[];
    wide: WidePart[];
    walls: WallBeam[];
  }[];
  /** loads that land straight on a footing location from members outside the frame */
  direct: Map<string, CaseVector>;
}

/** the subgrade modulus of a project, lb/in³ */
export function subgrade(p: Project): { ks: number; source: string } {
  const { ks, bearing } = p.criteria.soil;
  return ks
    ? { ks, source: "entered" }
    : {
        ks: (36 * bearing) / 1728,
        source: `from the allowable pressure: 12 (SF) q_a = 36 × ${fmt(bearing / 1000, 2)} ksf = ${fmt((36 * bearing) / 1000, 0)} kcf (Bowles Eq. 9-9, SF = 3, 1 in. of settlement at the ultimate pressure)`,
      };
}

export const concreteE = (fc: number) => 57000 * Math.sqrt(fc);

/** the springs that pull in each combination let go: the combinations with that case added, and the cases */
export function liftOff(sol: SolvedFrame, soil: FrameSoil, ix: Map<CaseId, number>, combos: FrameCombo[]) {
  const { springs, ks } = soil;
  const k = springs.map((s) => ks * 144 * s.A);
  const u0 = springs.map((s) => vectorOf(ix, (i) => sol.cases[i].d[s.node][2]));
  /** movement of every spring under 1 lb up at one of them */
  const unit = new Map<number, number[]>();
  const G = (t: number) => {
    if (!unit.has(t)) {
      const c = { id: "", loads: [{ kind: "node" as const, node: springs[t].node, F: [0, 0, 1, 0, 0, 0] as never }] };
      const { d } = sol.respond([c])[0];
      unit.set(
        t,
        springs.map((s) => d[s.node][2]),
      );
    }
    return unit.get(t)!;
  };
  const cases: CaseSolution[] = [];
  const out = combos.map((c): FrameCombo => {
    const u = u0.map((v) => combineCases(v, c));
    const hang = springs.map((s) => (c.factors.D ?? 0) * s.W);
    let off: number[] = [];
    let f: number[] = [];
    let now = u;
    for (let turn = 0; ; turn++) {
      // springs that go back and forth stay let go in the end, so that it settles
      const kept = new Set(turn < 25 ? [] : off);
      const next = springs.flatMap((_, s) => (k[s] * now[s] > hang[s] + 0.01 || kept.has(s) ? [s] : []));
      if (next.length === off.length && next.every((s, i) => s === off[i])) break;
      off = next;
      // up force at each loose spring: what it would pull, less the weight it carries
      const a = 1 - KEEP;
      f = solveLinear(
        off.map((s) => off.map((t) => (s === t ? 1 : 0) - a * k[s] * G(t)[s])),
        off.map((s) => a * (k[s] * u[s] - hang[s])),
      );
      now = u.map((v, s) => off.reduce((sum, t, i) => sum + f[i] * G(t)[s], v));
    }
    if (!off.length) return c;
    const id = `~${cases.length + 1}` as const;
    const loads = off.map((s, i) => ({
      kind: "node" as const,
      node: springs[s].node,
      F: [0, 0, f[i], 0, 0, 0] as never,
    }));
    const r = sol.respond([{ id, loads }])[0];
    off.forEach((s, i) => (r.R[springs[s].node][2] += f[i]));
    cases.push(r);
    return { ...c, factors: { ...c.factors, [id]: 1 } };
  });
  return { combos: out, cases };
}

export interface StripPeak {
  demand: number;
  /** ft from the start of the footing */
  x: number;
  combo: string;
  capacity: number;
}

export interface StripResult {
  key: string;
  memberId: string;
  mark: string;
  k: number;
  L: number;
  B: number;
  h: number;
  /** shear-wall footings on its line with another size or other bars, which count over their length */
  under: string[];
  /** no longitudinal bars: plain concrete */
  plain: boolean;
  /** along the footing: largest and least gross pressure, psf (ASD) */
  x: number[];
  q: number[];
  qMin: number[];
  /** bending and shear envelopes, strength level, lb-ft and lb */
  xs: number[];
  /** middle of the element each station is on: which side of a change of section it is */
  mid: number[];
  Mmax: number[];
  Mmin: number[];
  Vmax: number[];
  Vmin: number[];
  pressure: StripPeak;
  bottom: StripPeak;
  top: StripPeak;
  shear: StripPeak;
  /** the walls on it as deep beams along it: their part of the bending and shear */
  walls: { mark: string; bending: StripPeak; shear: StripPeak }[];
  /** in (ASD, footing weight not included): largest, and largest difference along the footing in one combination */
  settlement: { max: number; combo: string; diff: number; diffCombo: string };
  /** least share of the length on the soil (ASD) */
  contact: { share: number; combo: string };
  /** a combination that lifts it off the soil */
  loose?: string;
  pass: boolean;
}

export interface SoilResult {
  strips: StripResult[];
  /** combinations (ASD and strength) in which part of a footing leaves the soil */
  lifted: number;
  of: number;
}

/** strength of a strip at x: its longitudinal bars and those of a pad cast there, or plain; shear without stirrups */
export function strengthOf(m: FootingSpec, p: Project, wide: WidePart[], x: number) {
  const { fc, fy, cover } = p.criteria.concrete;
  const { B, h, pad, long: l } = widest(m, wide, x);
  const b = B * 12;
  const face = (n: number, across: number, bars: WidePart["rebar"]) => {
    const own = l && n ? { d: bar(l.size).d, As: n * bar(l.size).A } : { d: 0, As: 0 };
    const more = bars
      ? { d: bar(bars.size).d, As: (bars.count ?? Math.floor(b / (bars.spacing ?? b))) * bar(bars.size).A }
      : own;
    const As = own.As + (bars ? more.As : 0);
    // cast against soil the outer 2 in. do not count (ACI 318 14.5.1.7)
    if (!As) return { M: plainFlexure(fc, (b * (h - 2) ** 2) / 6), V: plainOneWayShear(fc, b, h - 2), plain: true };
    // to the upper of the bars each way
    const d = h - cover - Math.max(across, bars ? more.d : 0) - Math.max(own.d, more.d) / 2;
    // less than the minimum steel (9.6.1.2): it has to cover 4/3 of the moment (9.6.1.3)
    const min = (Math.max(3 * Math.sqrt(fc), 200) / fy) * b * d;
    return {
      M: flexure(As, b, d, fc, fy).phiMn * (As < min ? 0.75 : 1),
      V: oneWayShear(b, d, As, fc).phiVc,
      plain: false,
    };
  };
  const bottom = face(l?.bottom ?? 0, m.rebar ? bar(m.rebar.size).d : 0, pad?.rebar);
  const top = face(l?.top ?? 0, 0, pad?.rebarTop);
  return { bottom: bottom.M / 12, top: top.M / 12, V: Math.min(bottom.V, top.V), plain: bottom.plain || top.plain };
}

export function soilResult(
  p: Project,
  model: FrameModel,
  sol: FrameSolution,
  ix: Map<CaseId, number>,
  forces: ElementForces[][],
  asd: FrameCombo[],
  strength: FrameCombo[],
): SoilResult {
  const soil = model.soil!;
  const at = new Map(soil.springs.map((s) => [s.node, s]));
  const strips = soil.strips.map((st): StripResult => {
    const m = p.members.find((x) => x.id === st.memberId) as FootingSpec;
    const o = model.objs.find((x) => x.key === st.key)!;
    const qa = m.qaOverride ?? p.criteria.soil.bearing;
    const cap = strengthOf(m, p, [], 0);
    const peak = (capacity: number): StripPeak => ({ demand: 0, x: 0, combo: "", capacity });
    const take = (q: StripPeak, demand: number, x: number, combo: string, capacity = q.capacity) => {
      if (demand / capacity > q.demand / q.capacity) Object.assign(q, { demand, x, combo, capacity });
    };
    const pressure = peak(qa);
    const settlement = { max: 0, combo: "", diff: 0, diffCombo: "" };
    const contact = { share: 1, combo: "" };
    let loose: string | undefined;
    const u = st.nodes.map((n) => vectorOf(ix, (i) => sol.cases[i].d[n][2]));
    const q = st.x.map(() => 0);
    const qMin = st.x.map(() => Infinity);
    const share = st.x.map((x, i) => ((st.x[i + 1] ?? x) - (st.x[i - 1] ?? x)) / 2);
    for (const c of asd) {
      const d = u.map((v) => combineCases(v, c));
      let on = 0;
      d.forEach((v, i) => {
        const s = at.get(st.nodes[i])!;
        const g = Math.max(0, (c.factors.D ?? 0) * (s.W / s.A) - soil.ks * 144 * v);
        if (g > 0) on += share[i];
        q[i] = Math.max(q[i], g);
        qMin[i] = Math.min(qMin[i], g);
        take(pressure, g, st.x[i], c.label);
      });
      const [down, up] = [-Math.min(...d), -Math.max(...d)];
      if (down > settlement.max) Object.assign(settlement, { max: down, combo: c.label });
      if (down - up > settlement.diff) Object.assign(settlement, { diff: down - up, diffCombo: c.label });
      if (on / st.L < contact.share - 1e-6) Object.assign(contact, { share: on / st.L, combo: c.label });
      if (-up > RISE) loose ??= c.label;
    }
    const [bottom, top, shear] = [peak(cap.bottom), peak(cap.top), peak(cap.V)];
    const env = { xs: [] as number[], mid: [], Mmax: [], Mmin: [], Vmax: [], Vmin: [] } as Pick<
      StripResult,
      "xs" | "mid" | "Mmax" | "Mmin" | "Vmax" | "Vmin"
    >;
    const walls = st.walls.map((w) => ({ mark: w.mark, bending: peak(w.M), shear: peak(w.V) }));
    for (const e of o.els.filter((q) => q >= 0)) {
      const mid = model.info[e].s + sol.axes[e].L / 2;
      const here = strengthOf(m, p, st.wide, mid);
      const { b = 0, d = 0 } = model.info[e];
      const EI = (concreteE(p.criteria.concrete.fc) * b * d ** 3) / 12;
      const on = st.walls.map((w) => (mid > w.from && mid < w.to ? w.EI : 0));
      const all = on.reduce((s, v) => s + v, EI);
      forces[e][0].x.forEach((xx, j) => {
        const x = model.info[e].s + xx;
        const part = EI / all;
        const M = vectorOf(ix, (i) => forces[e][i].Mz[j] * part);
        const V = vectorOf(ix, (i) => forces[e][i].Vy[j] * part);
        const [ms, vs] = [strength.map((c) => combineCases(M, c)), strength.map((c) => combineCases(V, c))];
        strength.forEach((c, i) => {
          take(bottom, ms[i], x, c.label, here.bottom);
          take(top, -ms[i], x, c.label, here.top);
          take(shear, Math.abs(vs[i]), x, c.label, here.V);
          walls.forEach((w, n) => {
            take(w.bending, Math.abs(ms[i] * on[n]) / EI, x, c.label);
            take(w.shear, Math.abs(vs[i] * on[n]) / EI, x, c.label);
          });
        });
        env.xs.push(x);
        env.mid.push(mid);
        env.Mmax.push(Math.max(...ms));
        env.Mmin.push(Math.min(...ms));
        env.Vmax.push(Math.max(...vs));
        env.Vmin.push(Math.min(...vs));
      });
    }
    const bars = (l: FootingSpec["longitudinal"]) => (l ? `${l.top} T & ${l.bottom} B ${l.size}` : "no bars");
    const under = st.wide.flatMap((q) => {
      if (!q.mark) return [];
      const at = widest(m, [q], (q.from + q.to) / 2);
      return at.B > m.B || at.h > m.h || bars(at.long) !== bars(m.longitudinal)
        ? [`${q.mark} ${fmt(at.B, 2)} ft × ${fmt(at.h, 0)} in, ${bars(at.long)}`]
        : [];
    });
    return {
      under,
      ...{ key: st.key, memberId: st.memberId, mark: st.mark, k: st.k, L: st.L, B: m.B, h: m.h },
      ...{
        plain: cap.plain,
        x: st.x,
        q,
        qMin,
        ...env,
        pressure,
        bottom,
        top,
        shear,
        walls,
        settlement,
        contact,
        loose,
      },
      pass:
        !loose &&
        [pressure, bottom, top, shear, ...walls.flatMap((w) => [w.bending, w.shear])].every(
          (v) => v.demand <= v.capacity,
        ),
    };
  });
  const lift = (c: FrameCombo) => Object.keys(c.factors).some((t) => t.startsWith("~"));
  return {
    strips,
    lifted: [...asd, ...strength].filter(lift).length,
    of: asd.length + strength.length,
  };
}

/** the check of a strip that is nearest its limit */
export const stripWorst = (s: StripResult) =>
  (
    [
      ["soil pressure", s.pressure],
      ["bending, bottom", s.bottom],
      ["bending, top", s.top],
      ["shear", s.shear],
      ...s.walls.flatMap((w) => [
        [`bending of ${w.mark} along it`, w.bending] as const,
        [`shear of ${w.mark} along it`, w.shear] as const,
      ]),
    ] as [string, StripPeak][]
  ).reduce((a, b) => (b[1].demand / b[1].capacity > a[1].demand / a[1].capacity ? b : a));

export function soilTables(r: SoilResult): LateralTable[] {
  const n = (v: number) => fmt(v, 0);
  const name = (s: StripResult) => `${s.mark}${s.k ? ` (loc. ${s.k + 1})` : ""}`;
  const of = (q: StripPeak) => `${n(q.demand)} / ${n(q.capacity)}`;
  const where = (q: StripPeak) => (q.combo ? `${q.combo}, x = ${fmt(q.x, 1)} ft` : "—");
  return [
    {
      title: "Strip footings on soil springs: soil pressure and settlement (ASD)",
      head: [
        "Footing",
        "B × h",
        "Pressure / allowable (psf)",
        "Combination",
        "D/C",
        "Settlement (in)",
        "Difference along it (in)",
        "On the soil",
        "Result",
      ],
      align: ["left", "left", "right", "left", "right", "right", "right", "right", "center"],
      rows: r.strips.map((s) => ({
        id: s.memberId,
        cells: [
          name(s),
          [`${fmt(s.B, 2)} ft × ${n(s.h)} in`, ...s.under].join("; "),
          of(s.pressure),
          s.loose ? `lifts off the soil in ${s.loose}` : where(s.pressure),
          fmt(s.pressure.demand / s.pressure.capacity, 2),
          fmt(s.settlement.max, 2),
          fmt(s.settlement.diff, 2),
          `${n(100 * s.contact.share)} %${s.contact.combo ? ` (${s.contact.combo})` : ""}`,
        ],
        pass: !s.loose && s.pressure.demand <= s.pressure.capacity,
      })),
    },
    {
      title: "Strip footings on soil springs: bending and shear along the footing (strength)",
      head: [
        "Footing",
        "Mu bottom / φMn (lb-ft)",
        "Combination",
        "Mu top / φMn (lb-ft)",
        "Combination",
        "Vu / φVn (lb)",
        "Combination",
        "D/C",
        "Result",
      ],
      align: ["left", "right", "left", "right", "left", "right", "left", "right", "center"],
      rows: r.strips.map((s) => {
        const all = [s.bottom, s.top, s.shear];
        return {
          id: s.memberId,
          cells: [
            `${name(s)}${s.plain ? " (plain)" : ""}`,
            of(s.bottom),
            where(s.bottom),
            of(s.top),
            where(s.top),
            of(s.shear),
            where(s.shear),
            fmt(Math.max(...all.map((q) => q.demand / q.capacity)), 2),
          ],
          pass: all.every((q) => q.demand <= q.capacity),
        };
      }),
    },
    {
      title: "Masonry and concrete walls along the footings on soil springs (strength)",
      head: ["Wall", "Footing", "Mu / φMn (lb-ft)", "Combination", "Vu / φVn (lb)", "Combination", "D/C", "Result"],
      align: ["left", "left", "right", "left", "right", "left", "right", "center"],
      rows: r.strips.flatMap((s) =>
        s.walls.map((w) => ({
          id: s.memberId,
          cells: [
            w.mark,
            name(s),
            of(w.bending),
            where(w.bending),
            of(w.shear),
            where(w.shear),
            fmt(Math.max(...[w.bending, w.shear].map((q) => q.demand / q.capacity)), 2),
          ],
          pass: [w.bending, w.shear].every((q) => q.demand <= q.capacity),
        })),
      ),
    },
  ].filter((t) => t.rows.length) as LateralTable[];
}

/** what the footings on springs mean, for the panel and the sheet */
export const soilNotes = (soil: FrameSoil, r: SoilResult): string[] => [
  `Footings on soil springs: modulus of subgrade reaction k_s = ${fmt(soil.ks, 1)} lb/in³ (${fmt(soil.ks * 1.728, 0)} kcf), ${soil.source}.`,
  "Strip footings are beam elements of B × h, 1 ft or less, E_c = 57,000 √f'c (ACI 318 19.2.2.1), gross section, with a spring k_s B s at each node; a pad on its own is one spring k_s B L; a pad cast with a strip widens the strip over its length, with its bars; the footing designed under a shear wall of the line (HF) gives its width, depth and bars over its length. Footings that meet are joined at that point for settlement and shear, not for torsion.",
  ...(r.strips.some((s) => s.walls.length)
    ? [
        "A masonry or concrete wall on a strip is a deep beam with it: 0.35 I_g (ACI 318-19 Table 6.6.3.1.1(a)) less its shear deformation over its length. The two share the bending and shear by stiffness; the wall carries its part with its horizontal bars, A_s f_y (H − a) / 2.",
      ]
    : []),
  "The pressure includes the footing and the soil over it and is compared with the allowable value without a one-third increase. Moments and shears are from the net pressure and are taken at the loads, not at a distance d from them.",
  "Bending along the strip: longitudinal bars (ACI 318 22.2, 13.3.2.1); with less than the minimum steel of 9.6.1.2 the bars cover 4/3 of the moment (9.6.1.3). Without bars: plain concrete (14.5.2, 14.5.5). Bending across the strip is in the footing's own design.",
  r.lifted
    ? `The soil does not pull: in ${r.lifted} of ${r.of} combinations a part of a footing leaves the soil, and the frame is solved again without it. The drift of the shear walls is taken with the soil in contact.`
    : "The soil does not pull; every footing stays on the soil along its whole length in every combination.",
];
