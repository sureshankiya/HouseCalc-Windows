/**
 * Lateral analysis (LD): seismic and wind story forces for each direction and
 * their distribution to wall lines by tributary width (flexible diaphragm).
 *
 *  - Seismic: ASCE 7 §12.8 ELF with T = Ta; seismic weight per diaphragm from
 *    itemised dead loads; Fx (Eq. 12.8-11); story shear Vx; Eh = ρ Q_E (§12.4.2.1)
 *  - Wind: ASCE 7 Ch. 28 Part 1 envelope procedure, qh at mean roof height;
 *    each diaphragm takes the wall band from mid-height of the story below to
 *    mid-height of the story above (roof: upper half story + roof projection);
 *    Load Case A normal to the ridge, Load Case B parallel to it; §28.3.4 minimum
 *  - Wall lines: V_line = (trib_line / Σ trib) × V_story in the same direction. When every
 *    line of a story and direction has a plan position, the tributary widths are computed
 *    (simple-span diaphragm between lines, overhangs to the end lines)
 *  - Diaphragm design force F_px (ASCE 7 Eq. 12.10-1) with 0.2 S_DS I_e w_px ≤ F_px ≤ 0.4 S_DS I_e w_px
 *  - Rigid-diaphragm distribution with inherent and accidental torsion (lateral/rigid.ts),
 *    applied in project design once the shear wall stiffnesses are known
 * All forces here are strength level; ASD demands are 0.7E and 0.6W.
 */

import { fmt } from "../core/fmt";
import { getCycle, type CycleId } from "../core/codes";
import { assemblyDesignValue, type DeadAssembly } from "../loads/dead";
import {
  IMPORTANCE_SEISMIC,
  seismicCoefficient,
  seismicSystem,
  verticalDistribution,
  type BaseShearResult,
  type SeismicSystem,
  type VerticalDistribution,
} from "../loads/seismic";
import {
  directionalBandForce,
  endZoneA,
  mwfrsBandForce,
  velocityPressure,
  type Exposure,
  type VelocityPressure,
  type WindForce,
} from "../loads/wind";

export type Dir = "X" | "Y";

export interface WeightItem {
  label: string;
  kind: "area" | "wall" | "lump";
  /** area: ft² of plan; wall: length, ft */
  qty: number;
  /** wall: tributary height, ft */
  height?: number;
  assemblyId?: string;
  psf?: number;
  /** area items on a sloped roof: assembly psf of roof surface → / cos θ on plan */
  sloped?: boolean;
  /** lump: weight, lb */
  W?: number;
}

export interface Story {
  id: string;
  name: string;
  /** story height, floor to the diaphragm above, ft */
  height: number;
  /** rectangle of the diaphragm above, where it is not the whole plan (a story smaller than the one below) */
  plan?: PlanRect;
  /** apparent shear stiffness of the diaphragm above, kips/in (SDPWS Table 4.2A) — semi-rigid analysis */
  diaphragmGa?: number;
  /** diaphragm weight items at the top of this story */
  items: WeightItem[];
}

/** ft from the building corner */
export interface PlanRect {
  x: number;
  y: number;
  Lx: number;
  Ly: number;
}
/** the diaphragm on top of a story */
export const storyPlan = (
  lat: { Lx: number; Ly: number; stories: Array<{ id: string; plan?: PlanRect }> },
  storyId: string,
): PlanRect => lat.stories.find((s) => s.id === storyId)?.plan ?? { x: 0, y: 0, Lx: lat.Lx, Ly: lat.Ly };

export interface WallLine {
  id: string;
  name: string;
  storyId: string;
  dir: Dir;
  /** tributary diaphragm width, ft (computed when every line in the story / direction has a position) */
  trib: number;
  /** plan position, ft: Y coordinate of an X line, X coordinate of a Y line */
  pos?: number;
  /** braced frame line: n tension-only X-braced bays, width b and height h, ft */
  bays?: { n: number; width: number; height: number };
}

/**
 * Forces in one braced bay of a line (strength level): V_bay = V_line / n; tension-only brace
 * T = V_bay L / b, L = √(b² + h²); column overturning C = V_bay h / b (uplift at the brace foot,
 * compression at the other column).
 */
export function bayForces(lf: Pick<LineForce, "line" | "W" | "Eh">) {
  const b = lf.line.bays;
  if (!b) return undefined;
  const L = Math.hypot(b.width, b.height);
  const of = (V: number) => {
    const Vbay = V / b.n;
    return { V: Vbay, T: (Vbay * L) / b.width, C: (Vbay * b.height) / b.width };
  };
  return { n: b.n, b: b.width, h: b.height, L, W: of(lf.W), E: of(lf.Eh) };
}

export type Distribution = "flexible" | "rigid" | "envelope" | "semirigid";

export interface LateralInput {
  enabled: boolean;
  system: "wsp" | "other";
  rho: number;
  TL: number;
  S1?: number;
  /** ASCE 7 Table 12.12-1, structures ≤ 4 stories with systems designed to accommodate drift */
  driftLowRise: boolean;
  /** plan dimensions, ft: Lx along X, Ly along Y */
  Lx: number;
  Ly: number;
  ridge: Dir;
  /** roof pitch, in 12 */
  pitch: number;
  /** roof rise, eave plate to ridge, ft */
  roofRise: number;
  Ke: number;
  stories: Story[];
  lines: WallLine[];
  /** diaphragm idealisation for the wall-line distribution (default flexible) */
  distribution?: Distribution;
  /** centre of mass, ft (default: plan centre) */
  com?: { x: number; y: number };
  /** MWFRS procedure: Ch. 28 Part 1 envelope (default) or Ch. 27 Part 1 directional */
  windMethod?: "envelope" | "directional";
  /** seismic procedure: §12.8 ELF (default) or the §12.14 simplified alternative */
  seismicMethod?: "elf" | "simplified";
}

export interface Site {
  cycleId: CycleId;
  riskCategory: "I" | "II" | "III" | "IV";
  SDS: number;
  SD1: number;
  V: number;
  exposure: Exposure;
  Kzt: number;
  siteClass?: string;
}

export interface StoryForces {
  storyId: string;
  name: string;
  /** level height above base, ft */
  hx: number;
  w: number;
  Fx: number;
  /** seismic story shear, strength (Q_E, without ρ) */
  VE: number;
  /** wind force at the diaphragm and story shear by direction, strength */
  windF: Record<Dir, number>;
  VW: Record<Dir, number>;
  windBands: Record<Dir, WindForce & { wallHeight: number; roofHeight: number; width: number }>;
  /** diaphragm force (Eq. 12.10-1 with limits 12.10-2 / 12.10-3), strength, ρ = 1.0 */
  Fpx: number;
  FpxCalc: number;
  FpxMin: number;
  FpxMax: number;
}

export interface LineForce {
  line: WallLine;
  share: number;
  sumTrib: number;
  /** strength level: Eh = ρ Q_E share, W share */
  Eh: number;
  W: number;
  /** ASD: 0.7 Eh, 0.6 W */
  Easd: number;
  Wasd: number;
  governs: "seismic" | "wind";
  /** tributary width used, ft, and whether computed from positions */
  trib: number;
  tribComputed: boolean;
  /** flexible (tributary) forces; rigid forces when the rigid / envelope option has been applied */
  flex: { Eh: number; W: number };
  rigid?: { Eh: number; W: number; directE: number; torsionE: number; directW: number; torsionW: number };
  /** the part of `rigid` that shear walls at an angle take, along the line */
  skewed?: { Eh: number; W: number };
  method: Distribution;
}

export interface LateralResult {
  system: SeismicSystem;
  Ie: number;
  hn: number;
  cs: BaseShearResult;
  dist: VerticalDistribution;
  weights: Array<{
    storyId: string;
    items: Array<WeightItem & { psfUsed: number; W: number; text: string }>;
    W: number;
  }>;
  vp: VelocityPressure;
  h: number;
  thetaDeg: number;
  a: number;
  stories: StoryForces[];
  lines: LineForce[];
  warnings: string[];
  rho: number;
  /** rigid-diaphragm distribution per story and direction, when applied */
  rigid?: Array<import("./rigid").RigidStoryResult & { storyId: string; storyName: string; kind: "seismic" | "wind" }>;
  distribution: Distribution;
  /** rigid diaphragm: force along each shear wall at an angle to X and Y (strength level), by member id */
  skewed?: Record<string, { Eh: number; W: number }>;
  windMethod: "envelope" | "directional";
  /** seismic procedure: §12.8 ELF or §12.14 simplified alternative (F factor) */
  seismicMethod: "elf" | "simplified";
  F12_14?: number;
  /** semi-rigid diaphragm distribution per story and direction, when applied */
  semiRigid?: Array<
    import("./semiRigid").SemiRigidResult & {
      storyId: string;
      storyName: string;
      dir: Dir;
      kind: "seismic" | "wind";
      chordE: number;
      chordA: number;
      Ga: number;
    }
  >;
}

/**
 * Tributary widths of the lines of one story and direction. With a position on
 * every line, each line takes half the distance to its neighbours, and the end
 * lines also take the overhang to the building edge; otherwise the entered
 * widths are used. The diaphragm runs from `start` over `depth`.
 */
export function computedTribs(ls: WallLine[], depth: number, start = 0): Array<{ trib: number; computed: boolean }> {
  if (!ls.length || ls.some((l) => l.pos === undefined)) return ls.map((l) => ({ trib: l.trib, computed: false }));
  const order = ls.map((l, k) => ({ k, p: l.pos! })).sort((a, b) => a.p - b.p);
  const out = ls.map(() => ({ trib: 0, computed: true }));
  order.forEach((o, j) => {
    const lo = j === 0 ? start : (order[j - 1].p + o.p) / 2;
    const hi = j === order.length - 1 ? start + depth : (o.p + order[j + 1].p) / 2;
    out[o.k].trib = Math.max(0, hi - lo);
  });
  return out;
}

/** walls of two stories within this distance stand on one another, ft */
const STACKED = 2;

/**
 * Flexible diaphragms of different plan size: the force of each diaphragm (`F`) goes to the lines under it by its own
 * tributary widths. The force of the lines above comes down on the line under them, or on the lines at each side of
 * them by the lever rule; past the last line the lever adds to that line and nothing is taken off the next.
 * Returns the force of each line by id; every line needs a position.
 */
export function steppedLineForces(
  inp: Pick<LateralInput, "Lx" | "Ly" | "stories" | "lines">,
  dir: Dir,
  F: number[],
): Map<string, number> {
  const out = new Map<string, number>();
  let above: WallLine[] = [];
  for (let i = inp.stories.length - 1; i >= 0; i--) {
    const s = inp.stories[i];
    const ls = inp.lines.filter((l) => l.storyId === s.id && l.dir === dir).sort((a, b) => a.pos! - b.pos!);
    if (!ls.length) continue;
    const q = storyPlan(inp, s.id);
    const tribs = dir === "X" ? computedTribs(ls, q.Ly, q.y) : computedTribs(ls, q.Lx, q.x);
    const sum = tribs.reduce((a, t) => a + t.trib, 0);
    ls.forEach((l, k) => out.set(l.id, sum > 0 ? (F[i] * tribs[k].trib) / sum : 0));
    const add = (l: WallLine, v: number) => out.set(l.id, out.get(l.id)! + v);
    for (const u of above) {
      const V = out.get(u.id)!;
      const off = (l: WallLine) => Math.abs(l.pos! - u.pos!);
      const near = ls.reduce((a, l) => (off(l) < off(a) ? l : a));
      const next = ls.findIndex((l) => l.pos! > u.pos!);
      if (off(near) <= STACKED || ls.length === 1) add(near, V);
      else if (next <= 0) {
        const span = next < 0 ? ls[ls.length - 1].pos! - ls[ls.length - 2].pos! : ls[1].pos! - ls[0].pos!;
        add(near, V * (1 + off(near) / span));
      } else {
        const [a, b] = [ls[next - 1], ls[next]];
        add(a, (V * off(b)) / (b.pos! - a.pos!));
        add(b, (V * off(a)) / (b.pos! - a.pos!));
      }
    }
    above = ls;
  }
  return out;
}

function itemWeight(it: WeightItem, assemblies: DeadAssembly[], cos: number) {
  let psf = it.psf ?? 0;
  let src = "entered";
  if (it.assemblyId) {
    const a = assemblies.find((x) => x.id === it.assemblyId);
    if (!a) throw new Error(`Weight item ${it.label}: assembly ${it.assemblyId} not found`);
    psf = assemblyDesignValue(a);
    src = a.id;
  }
  if (it.kind === "lump") return { psfUsed: 0, W: it.W ?? 0, text: `${fmt(it.W ?? 0, 0)} lb (entered)` };
  if (it.kind === "wall") {
    const W = psf * it.qty * (it.height ?? 0);
    return {
      psfUsed: psf,
      W,
      text: `${fmt(psf, 1)} psf (${src}) × ${fmt(it.qty, 1)} ft × ${fmt(it.height ?? 0, 2)} ft`,
    };
  }
  const p = it.sloped ? psf / cos : psf;
  return {
    psfUsed: p,
    W: p * it.qty,
    text: `${fmt(psf, 1)} psf (${src})${it.sloped ? ` / cos θ` : ""} × ${fmt(it.qty, 0)} ft²`,
  };
}

export function analyseLateral(inp: LateralInput, site: Site, assemblies: DeadAssembly[]): LateralResult {
  if (!inp.stories.length) throw new Error("Lateral: define at least one story");
  const warnings: string[] = [];
  const cycle = getCycle(site.cycleId);
  const system = seismicSystem(inp.system);
  const Ie = IMPORTANCE_SEISMIC[site.riskCategory];
  const theta = Math.atan(inp.pitch / 12);
  const thetaDeg = (theta * 180) / Math.PI;
  const cos = Math.cos(theta);

  // heights
  let acc = 0;
  const hx = inp.stories.map((s) => (acc += s.height));
  const plate = acc;
  const hn = plate + inp.roofRise / 2;
  const h = thetaDeg <= 10 ? plate : plate + inp.roofRise / 2;

  // seismic
  const weights = inp.stories.map((s) => {
    const items = s.items.map((it) => ({ ...it, ...itemWeight(it, assemblies, cos) }));
    return { storyId: s.id, items, W: items.reduce((x, y) => x + y.W, 0) };
  });
  const n = inp.stories.length;
  const simplified = inp.seismicMethod === "simplified";
  let cs = seismicCoefficient({ SDS: site.SDS, SD1: site.SD1, S1: inp.S1, R: system.R, Ie, hn, TL: inp.TL });
  let dist = verticalDistribution(
    inp.stories.map((s, i) => ({ id: s.id, w: weights[i].W, h: hx[i] })),
    cs.Cs,
    cs.T,
  );
  let F12_14: number | undefined;
  if (simplified) {
    // §12.14.1.1 limits checked here; the remaining ones (system, irregularities, rigid-diaphragm
    // structures) are the engineer's to confirm and are listed on the sheet
    if (n > 3) throw new Error("ASCE 7 §12.14: the simplified procedure is limited to 3 stories");
    if (site.riskCategory === "III" || site.riskCategory === "IV")
      throw new Error("ASCE 7 §12.14: the simplified procedure is limited to Risk Category I and II");
    if (site.siteClass && /^[EF]$/i.test(site.siteClass.trim()))
      throw new Error("ASCE 7 §12.14: the simplified procedure does not apply to Site Class E or F");
    F12_14 = [1.0, 1.1, 1.2][n - 1];
    const Cs = (F12_14 * site.SDS) / system.R;
    cs = { ...cs, Cs, governs: "12.14-11" };
    // Eq. 12.14-12: F_x = w_x / W × V (uniform distribution, k = 0)
    dist = verticalDistribution(
      inp.stories.map((s, i) => ({ id: s.id, w: weights[i].W, h: 1 })),
      Cs,
      cs.T,
    );
    dist = {
      ...dist,
      k: 0,
      rows: dist.rows.map((r) => ({ ...r, h: hx[inp.stories.findIndex((s) => s.id === r.id)] ?? r.h, whk: r.w })),
    };
  }
  const rho = simplified ? 1 : inp.rho;

  // wind
  const vp = velocityPressure(
    cycle.asce7,
    site.V,
    h,
    site.exposure,
    site.Kzt,
    inp.Ke,
    inp.windMethod !== "directional",
  );
  const a = endZoneA(Math.min(inp.Lx, inp.Ly), h);
  const windAt = (i: number, dir: Dir) => {
    const width = dir === "X" ? inp.Ly : inp.Lx;
    const transverse = dir !== inp.ridge; // force along the direction normal to the ridge
    const upper = inp.stories[i].height / 2;
    const above = i < n - 1 ? inp.stories[i + 1].height / 2 : 0;
    const wallHeight = upper + above;
    const roofHeight = i === n - 1 ? (transverse ? inp.roofRise : inp.roofRise / 2) : 0;
    const band = { width, wallHeight, roofHeight };
    let f: WindForce;
    if (inp.windMethod === "directional") {
      // windward wall pressure at the top of the band (conservative within the band), z ≤ h
      const z = i === n - 1 ? h : Math.min(hx[i] + above, h);
      const qz = velocityPressure(cycle.asce7, site.V, z, site.exposure, site.Kzt, inp.Ke, false).qEff;
      f = directionalBandForce(qz, vp.qEff, z, band, thetaDeg, transverse, dir === "X" ? inp.Lx : inp.Ly, h);
    } else f = mwfrsBandForce(vp.qEff, band, thetaDeg, transverse, a);
    return { ...f, F: Math.max(f.F, f.Fmin), wallHeight, roofHeight, width };
  };

  const SDSIe = site.SDS * Ie;
  const stories: StoryForces[] = inp.stories.map((s, i) => {
    const row = dist.rows.find((r) => r.id === s.id)!;
    // Eq. 12.10-1: F_px = ΣF_i / Σw_i × w_px over the levels at and above x
    const above = dist.rows.filter((r) => inp.stories.findIndex((x) => x.id === r.id) >= i);
    const sumF = above.reduce((a, r) => a + r.Fx, 0);
    const sumW = above.reduce((a, r) => a + r.w, 0);
    const FpxCalc = sumW > 0 ? (sumF / sumW) * row.w : 0;
    const FpxMin = 0.2 * SDSIe * row.w;
    const FpxMax = 0.4 * SDSIe * row.w;
    const Fpx = Math.min(Math.max(FpxCalc, FpxMin), FpxMax);
    const bx = windAt(i, "X");
    const by = windAt(i, "Y");
    return {
      storyId: s.id,
      name: s.name,
      hx: hx[i],
      w: row.w,
      Fx: row.Fx,
      VE: row.Vx,
      windF: { X: bx.F, Y: by.F },
      VW: { X: 0, Y: 0 },
      windBands: { X: bx, Y: by },
      Fpx,
      FpxCalc,
      FpxMin,
      FpxMax,
    };
  });
  for (let i = n - 1; i >= 0; i--) {
    const up = i < n - 1 ? stories[i + 1].VW : { X: 0, Y: 0 };
    stories[i].VW = { X: up.X + stories[i].windF.X, Y: up.Y + stories[i].windF.Y };
  }

  // wall lines
  const lines: LineForce[] = [];
  const stepped =
    inp.stories.some((s) => s.plan) && inp.lines.every((l) => l.pos !== undefined)
      ? (["X", "Y"] as const).map((dir) => ({
          E: steppedLineForces(
            inp,
            dir,
            stories.map((s) => s.Fx),
          ),
          W: steppedLineForces(
            inp,
            dir,
            stories.map((s) => s.windF[dir]),
          ),
        }))
      : undefined;
  for (const s of inp.stories) {
    for (const dir of ["X", "Y"] as Dir[]) {
      const ls = inp.lines.filter((l) => l.storyId === s.id && l.dir === dir);
      if (!ls.length) {
        warnings.push(`${s.name}: no wall lines resisting ${dir}-direction forces`);
        continue;
      }
      const q = storyPlan(inp, s.id);
      const [depth, start] = dir === "X" ? [q.Ly, q.y] : [q.Lx, q.x];
      const tribs = computedTribs(ls, depth, start);
      const sumTrib = tribs.reduce((x, t) => x + t.trib, 0);
      if (Math.abs(sumTrib - depth) > 0.05 * depth)
        warnings.push(
          `${s.name}, ${dir} lines: Σ tributary width ${fmt(sumTrib, 1)} ft differs from the building depth ${fmt(depth, 1)} ft`,
        );
      const sf = stories.find((x) => x.storyId === s.id)!;
      ls.forEach((l, k) => {
        const own = stepped?.[dir === "X" ? 0 : 1];
        const share = own ? own.E.get(l.id)! / (sf.VE || 1) : sumTrib > 0 ? tribs[k].trib / sumTrib : 0;
        const Eh = rho * sf.VE * share;
        const W = own ? own.W.get(l.id)! : sf.VW[dir] * share;
        lines.push({
          line: l,
          share,
          sumTrib,
          Eh,
          W,
          Easd: 0.7 * Eh,
          Wasd: 0.6 * W,
          governs: 0.7 * Eh >= 0.6 * W ? "seismic" : "wind",
          trib: tribs[k].trib,
          tribComputed: tribs[k].computed,
          flex: { Eh, W },
          method: "flexible",
        });
      });
    }
  }
  return {
    system,
    Ie,
    hn,
    cs,
    dist,
    weights,
    vp,
    h,
    thetaDeg,
    a,
    stories,
    lines,
    warnings,
    rho,
    seismicMethod: simplified ? "simplified" : "elf",
    F12_14,
    distribution: inp.distribution ?? "flexible",
    windMethod: inp.windMethod ?? "envelope",
  };
}
