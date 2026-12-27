/**
 * HouseCalc members from a STAAD.Pro or ETABS model file.
 *
 * An analysis model is joints and bars; here a member is a beam with its spans or a post on a level.
 *  - bars in line with one section become one beam: through every joint without a column, and over a
 *    column when nothing stands on it, no end is released there and there are three spans at most;
 *  - vertical bars become posts or steel columns, story by story;
 *  - AISC shapes keep their name, wood rectangles become the sawn, LVL, PSL or glulam size they are, concrete
 *    rectangles keep their size and start with the default bars;
 *  - vertical loads stay with their load type; a uniform floor load goes one way to the nearest beams;
 *  - beam tops are put at the joint elevation, as in ETABS.
 * Left out and reported: sloped and diagonal bars, horizontal loads and moments.
 */

import type { LoadType } from "@/engine/core/loads";
import { DIMENSION_SIZES, PSL_WIDTHS, sawnDressed, TIMBER_SIZES } from "@/engine/data/sections";
import { steelShape } from "@/engine/data/steel";
import { BARS } from "@/engine/design/concrete";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { newId } from "@/engine/project/templates";
import { addLocation, clearHeight, drawMember, gridLetter, toSeg, type DrawKind, type P2 } from "./modelEdit";
import { follow } from "./modelFollow";
import type { StaadFile } from "./interop";

export interface FileSection {
  name: string;
  material: "wood" | "steel" | "concrete" | "other";
  /** AISC shape */
  steel?: string;
  /** overall width and depth, in */
  b?: number;
  d?: number;
}

/** a model file in HouseCalc axes and units: ft, lb, Z up, loads + down */
export interface FrameFile {
  program: "STAAD.Pro" | "ETABS";
  title: string;
  joints: { x: number; y: number; z: number; support?: boolean }[];
  /** pinI, pinJ: major-axis moment released; turned: the section stands on its side (a column: its depth along Y) */
  bars: { name: string; i: number; j: number; sec: number; pinI?: boolean; pinJ?: boolean; turned?: boolean }[];
  sections: FileSection[];
  cases: { name: string; type?: LoadType }[];
  loads: ({ bar: number; case: number } & BarLoad)[];
  jointLoads: { joint: number; case: number; P: number }[];
  floors: { case: number; psf: number; x: [number, number]; y: [number, number]; z: [number, number] }[];
  walls: { name: string; a: P2; b: P2; z: [number, number]; t?: number; kind: DrawKind }[];
  levels?: { name: string; z: number }[];
  grids?: Project["grids"];
  notes: string[];
}
type BarLoad = { x1: number; x2: number; w1: number; w2: number } | { x: number; P: number };

export interface ImportOptions {
  /** load type per case; undefined: the case is left out */
  types: (LoadType | undefined)[];
  /** member per section; skip: its bars are left out */
  as: ("wood" | "steel" | "concrete" | "skip")[];
  /** members alike in size, length and load share a mark, or a mark each */
  marks: "typical" | "own";
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r1 = (v: number) => Math.round(v * 10) / 10;
const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;

/** a STAAD.Pro file as a FrameFile */
export function staadFrame(s: StaadFile): FrameFile {
  const { nodes, els, cases } = s.model;
  const sections: FileSection[] = [];
  const secIx = s.sections.map((x, i) => {
    const E = els[i].E;
    const at = sections.findIndex((y) => y.name === x.name);
    if (at >= 0) return at;
    const material =
      x.steel || E > 2e7 ? "steel" : s.missing.includes(s.memberNo[i]) ? "other" : E < 2.6e6 ? "wood" : "concrete";
    return sections.push({ ...x, material }) - 1;
  });
  const loads: FrameFile["loads"] = [];
  const jointLoads: FrameFile["jointLoads"] = [];
  let sideways = 0;
  cases.forEach((c, k) => {
    for (const l of c.loads) {
      if (l.kind === "node") {
        if (l.F[2]) jointLoads.push({ joint: l.node, case: k, P: -l.F[2] });
        if (l.F.some((v, i) => i !== 2 && Math.abs(v) > 1e-6)) sideways++;
        continue;
      }
      const f = -l.dir[2];
      if (Math.abs(f) < 0.999) sideways++;
      if (Math.abs(f) < 1e-6) continue;
      if (l.kind === "point") loads.push({ bar: l.el, case: k, x: l.x, P: l.P * f });
      else loads.push({ bar: l.el, case: k, x1: l.x1, x2: l.x2, w1: l.w1 * f, w2: l.w2 * f });
    }
  });
  const notes = s.warnings.filter((w) => !/SELFWEIGHT/.test(w));
  if (s.self.length || s.warnings.some((w) => /SELFWEIGHT/.test(w)))
    notes.push("SELFWEIGHT left out: HouseCalc adds the self weight of its own sizes");
  if (sideways)
    notes.push(`${sideways} horizontal loads and moments left out: the lateral design is in Loads & criteria`);
  return {
    program: "STAAD.Pro",
    title: s.title,
    joints: nodes.map((n) => ({ x: n.x, y: n.y, z: n.z, support: !!n.fix?.[2] })),
    bars: els.map((e, i) => ({
      name: String(s.memberNo[i]),
      i: e.i,
      j: e.j,
      sec: secIx[i],
      pinI: !!e.relI?.[5],
      pinJ: !!e.relJ?.[5],
      // BETA 90 swaps the inertias
      turned: (sections[secIx[i]].d ?? 0) > (sections[secIx[i]].b ?? 0) === e.Iz < e.Iy && !near(e.Iz, e.Iy, 1),
    })),
    sections,
    cases: cases.map((c, i) => ({ name: c.id, type: s.caseTypes[i] })),
    loads,
    jointLoads,
    floors: s.floors.flatMap((l) => {
      // the region ends where the beams do
      const on = els.flatMap((e) => {
        const v = [nodes[e.i], nodes[e.j]];
        return near(v[0].z, v[1].z) && v.every((n) => within(n.z, l.z) && within(n.x, l.x) && within(n.y, l.y))
          ? v
          : [];
      });
      return [...new Set(on.map((n) => r3(n.z)))].map((z) => {
        const at = on.filter((n) => near(n.z, z));
        const span = (d: "x" | "y"): [number, number] => [
          Math.min(...at.map((n) => n[d])),
          Math.max(...at.map((n) => n[d])),
        ];
        return { case: l.case, psf: l.psf, x: span("x"), y: span("y"), z: [z, z] as [number, number] };
      });
    }),
    walls: [],
    notes,
  };
}
const within = (v: number, [a, b]: [number, number]) => v >= a - 0.05 && v <= b + 0.05;

type WoodMaterial = Extract<MemberSpec, { kind: "beam" }>["material"];
/** the wood size a rectangle b × d (in) is; any other size as a glulam of these dimensions */
export function woodOf(b: number, d: number, of: WoodMaterial): { material: WoodMaterial; exact: boolean } {
  const [w, h] = [Math.min(b, d), Math.max(b, d)];
  const is = (x: number, y: number) => near(x, y, 0.06);
  const grade =
    of.kind === "sawn" ? { species: of.species, grade: of.grade } : ({ species: "DF-L", grade: "No.2" } as const);
  for (const plies of [1, 2, 3, 4])
    for (const size of plies === 1 ? [...DIMENSION_SIZES, ...TIMBER_SIZES] : DIMENSION_SIZES) {
      const s = sawnDressed(size);
      if (plies > 1 && !is(s.b, 1.5)) continue;
      // a built-up piece can be wider than deep: three 2x4 are 4.5 × 3.5
      const [p, q] = [s.b * plies, s.d];
      if ((is(p, w) && is(q, h)) || (is(p, h) && is(q, w)))
        return { material: { kind: "sawn", ...grade, size, plies }, exact: true };
    }
  if (PSL_WIDTHS.some((x) => is(x, w)) && h >= 9)
    return w > 3.6
      ? { material: { kind: "scl", product: "PSL 2.2E", plies: 1, plyWidth: w, d: h }, exact: true }
      : { material: { kind: "scl", product: "LVL 2.0E", plies: 2, plyWidth: 1.75, d: h }, exact: true };
  if (is(w % 1.75, 0) && w < 7.1)
    return {
      material: { kind: "scl", product: "LVL 2.0E", plies: Math.round(w / 1.75), plyWidth: 1.75, d: h },
      exact: true,
    };
  return {
    material: { kind: "glulam", combo: "24F-V4", b: r3(w), d: r3(h) },
    exact: [3.125, 5.125, 6.75, 8.75].some((x) => is(x, w)),
  };
}

/** column bars to start from: the least that make 1% of the section, on all faces */
function leastBars(Ag: number): Extract<MemberSpec, { kind: "concreteColumn" }>["bars"] {
  const all = ["#5", "#6", "#7", "#8"].flatMap((size) =>
    [2, 3, 4, 5, 6].map((n) => ({ size, nb: n, nh: n, As: BARS[size].A * 4 * (n - 1) })),
  );
  const { As: _, ...bars } = all.filter((x) => x.As >= 0.01 * Ag).sort((a, b) => a.As - b.As)[0] ?? all[all.length - 1];
  return bars;
}

export interface ImportCount {
  beams: number;
  columns: number;
  walls: number;
  marks: number;
}

/** the members of a model file, in a project without members on plan */
export function importFrame(
  p0: Project,
  f: FrameFile,
  o: ImportOptions,
  say: (text: string) => void = () => {},
): { project: Project; count: ImportCount; notes: string[] } {
  if (p0.members.some((m) => m.plan)) throw new Error("Import into a new project");
  const notes = [...f.notes];
  const J = f.joints;
  const len = (b: FrameFile["bars"][number]) => {
    const [a, c] = [J[b.i], J[b.j]];
    return { h: Math.hypot(c.x - a.x, c.y - a.y), v: Math.abs(c.z - a.z) };
  };
  const kept = f.bars.map((b, k) => ({ ...b, k })).filter((b) => o.as[b.sec] !== "skip");
  const flat = kept.filter((b) => len(b).h > 0.25 && len(b).v <= 0.045 * len(b).h);
  const plumb = kept.filter((b) => len(b).h < 0.1 && len(b).v > 0.25);
  const list = (v: string[]) => `${v.slice(0, 8).join(", ")}${v.length > 8 ? ` and ${v.length - 8} more` : ""}`;
  const slanted = kept.filter((b) => !flat.includes(b) && !plumb.includes(b));
  if (slanted.length)
    notes.push(
      `${slanted.length} sloped or diagonal members (rafters, braces) left out: ${list(slanted.map((b) => b.name))}`,
    );
  const dropped = f.bars.length - kept.length;
  if (dropped) notes.push(`${dropped} members left out by section`);
  if (!flat.length && !plumb.length) throw new Error("No level beams or vertical columns in the file");
  const horiz = new Map<number, typeof kept>();
  const above = new Set<number>();
  const below = new Map<number, number>();
  for (const b of flat) for (const j of [b.i, b.j]) horiz.set(j, [...(horiz.get(j) ?? []), b]);
  for (const b of plumb) {
    const [lo, hi] = J[b.i].z < J[b.j].z ? [b.i, b.j] : [b.j, b.i];
    above.add(lo);
    below.set(hi, b.k);
  }

  // ---------------- levels ----------------
  let levels = f.levels;
  if (!levels) {
    const base = Math.min(...J.map((j) => j.z));
    const by = new Map<number, number>();
    for (const b of flat) by.set(r1(J[b.i].z), (by.get(r1(J[b.i].z)) ?? 0) + len(b).h);
    // framing within 3 ft of the elevation with the most of it is on that level
    const zs: number[] = [];
    for (const [z] of [...by].sort((a, b) => b[1] - a[1])) if (zs.every((v) => Math.abs(v - z) > 3)) zs.push(z);
    if (zs.every((z) => z - base > 3)) zs.push(r3(base));
    zs.sort((a, b) => a - b);
    levels = zs.map((z, i) => ({ z, name: i === 0 ? "Foundation" : i === zs.length - 1 ? "Roof" : `Level ${i + 1}` }));
  }
  const rows = levels.map((l, i) => ({ id: newId("lv"), name: l.name, number: i + 1, elevation: r3(l.z) }));
  /** the level framing at z belongs to, and the one something standing at z starts from */
  const levelAt = (z: number) => rows.reduce((a, b) => (Math.abs(b.elevation - z) < Math.abs(a.elevation - z) ? b : a));
  const floorOf = (z: number) => rows.filter((r) => r.elevation <= z + 1).at(-1) ?? rows[0];

  // ---------------- grids ----------------
  let grids = f.grids;
  if (!grids && plumb.length) {
    const uniq = (v: number[]) => v.sort((a, b) => a - b).filter((x, i, a) => i === 0 || x - a[i - 1] > 0.5);
    const X = uniq(plumb.map((b) => J[b.i].x));
    const Y = uniq(plumb.map((b) => J[b.i].y));
    if (X.length <= 30 && Y.length <= 30)
      grids = [
        ...X.map((x, i) => ({ name: `${i + 1}`, x1: r3(x), x2: r3(x), y1: r3(Y[0] - 4), y2: r3(Y[Y.length - 1] + 4) })),
        ...Y.map((y, i) => ({
          name: gridLetter(i),
          y1: r3(y),
          y2: r3(y),
          x1: r3(X[0] - 4),
          x2: r3(X[X.length - 1] + 4),
        })),
      ];
  }
  const used = p0.members.length > 0;
  const st = used ? { id: newId("st"), name: f.title, levels: [] } : p0.structures[0];
  let p: Project = {
    ...p0,
    grids,
    structures: [...(used ? p0.structures : p0.structures.slice(1)), { ...st, levels: rows }],
  };

  // ---------------- loads by bar ----------------
  say("Putting the loads on the members");
  const onBar = new Map<number, { case: number; l: BarLoad }[]>();
  const add = (bar: number, c: number, l: BarLoad) => onBar.set(bar, [...(onBar.get(bar) ?? []), { case: c, l }]);
  for (const { bar, case: c, ...l } of f.loads) add(bar, c, l as BarLoad);
  let lost = 0;
  for (const r of f.floors)
    lost += spread(
      r,
      flat.map((b) => ({ k: b.k, a: J[b.i], b: J[b.j] })),
      (k, l) => add(k, r.case, l),
    );
  if (f.floors.length)
    notes.push(
      "Floor loads go one way, across the closer-spaced beams, to the beams on either side: check the span direction",
    );
  if (lost > 1)
    notes.push(`${Math.round(lost).toLocaleString("en-US")} lb of floor load is not over any beam and was left out`);

  // ---------------- members ----------------
  const made = new Map<string, string>();
  const count: ImportCount = { beams: 0, columns: 0, walls: 0, marks: 0 };
  const other = new Set<string>();
  const put = (
    kind: DrawKind,
    key: string,
    a: P2,
    b: P2 | undefined,
    z: number,
    patch: (m: MemberSpec) => MemberSpec,
  ) => {
    const stands = !b || kind === "wall" || kind === "cmuWall" || kind === "concreteWall";
    const lv = stands ? floorOf(z) : levelAt(z);
    const full = `${kind}|${lv.id}|${key}`;
    const id = o.marks === "typical" ? made.get(full) : undefined;
    if (id) {
      p = addLocation(p, id, a, b, z);
      return;
    }
    const r = drawMember(p, kind, lv.id, a, b, {
      z: stands ? z : lv.elevation,
      height: 9,
      offset: stands ? 0 : z - lv.elevation,
    });
    made.set(full, r.id);
    count.marks++;
    p = { ...r.project, members: r.project.members.map((m) => (m.id === r.id ? patch(m) : m)) };
  };
  /** the member's piece from the file's section; the template's size where the file has none HouseCalc knows */
  const piece = (m: MemberSpec, sec: number, turned = false): MemberSpec => {
    const s = f.sections[sec];
    if (m.kind === "steelBeam" || m.kind === "steelColumn") {
      if (s.steel) return { ...m, shape: s.steel };
      other.add(s.name);
    } else if (m.kind === "concreteBeam" || m.kind === "concreteColumn") {
      if (!s.b || !s.d || s.steel) other.add(s.name);
      // a column's depth is along X, a beam's is down, unless it is turned
      else {
        const [side, deep] = [s.b, s.d].map((v) => Math.round(v * 100) / 100);
        const upright = (m.kind === "concreteBeam") === !turned;
        const size = upright ? { b: side, h: deep } : { b: deep, h: side };
        // stirrups and ties start no wider than the section allows: d/2 (9.7.6.2.2), least side and 16 bars (25.7.2.1)
        if (m.kind === "concreteColumn") {
          const bars = leastBars(side * deep);
          const spacing = Math.max(3, Math.floor(Math.min(m.ties.spacing, side, deep, 16 * BARS[bars.size].d)));
          return { ...m, ...size, bars, ties: { ...m.ties, spacing } };
        }
        const most = Math.max(3, Math.floor((size.h - 2.5) / 2));
        const { stirrup } = m;
        return {
          ...m,
          ...size,
          stirrup: { ...stirrup, end: Math.min(stirrup.end, most), rest: Math.min(stirrup.rest, most) },
        };
      }
    } else if (m.kind === "beam" || m.kind === "post") {
      const w = s.b && s.d && !s.steel ? woodOf(s.b, s.d, m.material) : undefined;
      if (!w?.exact) other.add(s.name);
      if (w) return { ...m, material: w.material };
    }
    return m;
  };
  type Extra = Extract<MemberSpec, { kind: "beam" }>["extra"];
  const label = (c: number) => `${f.program} ${f.cases[c].name}`;

  // beams: bars in line, joined through the joints that do not divide them
  const free = new Set(flat.map((b) => b.k));
  const dir = (b: (typeof flat)[number], from: number): P2 => {
    const [a, c] = b.i === from ? [J[b.i], J[b.j]] : [J[b.j], J[b.i]];
    const L = Math.hypot(c.x - a.x, c.y - a.y);
    return [(c.x - a.x) / L, (c.y - a.y) / L];
  };
  const holds = (j: number) => below.has(j) || !!J[j].support;
  const area = f.sections.map((x) => (x.steel ? steelShape(x.steel).A : (x.b ?? 1) * (x.d ?? 1)));
  /** a beam ends at a joint without a column when a girder runs through it the other way */
  const onGirder = (at: number, sec: number, u: P2) => {
    const across = (v: P2) => Math.abs(u[0] * v[0] + u[1] * v[1]) < 0.9998;
    const cross = horiz.get(at)!.filter((b) => across(dir(b, at)));
    const through = cross.filter((b) =>
      cross.some((c) => c !== b && dir(b, at)[0] * dir(c, at)[0] + dir(b, at)[1] * dir(c, at)[1] < -0.9998),
    );
    // the heavier of two crossing lines is the girder; equal ones: the line along X runs through
    if (
      through.some(
        (b) => area[b.sec] > area[sec] + 0.01 || (near(area[b.sec], area[sec], 0.01) && Math.abs(u[1]) > 0.7),
      )
    )
      return true;
    // ETABS does not divide a girder where a beam lands on it
    const q: P2 = [J[at].x, J[at].y];
    return flat.some((b) => {
      const [a, c] = [J[b.i], J[b.j]];
      if (b.i === at || b.j === at || Math.abs(a.z - J[at].z) > 0.1 || !across(dir(b, b.i))) return false;
      return toSeg(q, [a.x, a.y], [c.x, c.y]) < 0.05;
    });
  };
  const chains: { chain: typeof flat; js: number[] }[] = [];
  for (const b0 of flat) {
    if (!free.delete(b0.k)) continue;
    const chain = [b0];
    let supports = 0;
    for (const end of ["j", "i"] as const) {
      let at = b0[end];
      let last = b0;
      for (;;) {
        const u = dir(last, last.i === at ? last.j : last.i);
        const next = horiz.get(at)!.find((b) => {
          if (!free.has(b.k) || b.sec !== last.sec) return false;
          const v = dir(b, at);
          return u[0] * v[0] + u[1] * v[1] > 0.9998;
        });
        const pin = (b: (typeof flat)[number]) => (b.i === at ? b.pinI : b.pinJ);
        if (!next || above.has(at) || pin(last) || pin(next) || (holds(at) && supports === 2)) break;
        if (!holds(at) && onGirder(at, last.sec, u)) break;
        if (holds(at)) supports++;
        free.delete(next.k);
        if (end === "j") chain.push(next);
        else chain.unshift(next);
        at = next.i === at ? next.j : next.i;
        last = next;
      }
    }
    // from the end with the smaller X (then Y): the joints along the beam
    const first =
      chain.length === 1 ? b0.i : [chain[0].i, chain[0].j].find((j) => j !== chain[1].i && j !== chain[1].j)!;
    const js = [first];
    for (const b of chain) js.push(b.i === js[js.length - 1] ? b.j : b.i);
    if (
      J[js[0]].x - J[js[js.length - 1]].x > 0.01 ||
      (near(J[js[0]].x, J[js[js.length - 1]].x) && J[js[0]].y > J[js[js.length - 1]].y)
    ) {
      js.reverse();
      chain.reverse();
    }
    chains.push({ chain, js });
  }
  // a joint load over a column goes down it; else it is on the beam that runs through, or the first that ends there
  const carrier = new Map<number, unknown>();
  for (const c of chains) for (const j of c.js.slice(1, -1)) if (!carrier.has(j)) carrier.set(j, c);
  for (const c of chains) for (const j of c.js) if (!carrier.has(j)) carrier.set(j, c);
  let continuous = 0;
  say(`Making the beams: ${chains.length}`);
  for (const c of chains) {
    const { chain, js } = c;
    const b0 = chain[0];
    const s = [0];
    chain.forEach((b) => s.push(r3(s[s.length - 1] + len(b).h)));
    const L = s[s.length - 1];
    const extra = combine(
      chain
        .flatMap((b, i) =>
          (onBar.get(b.k) ?? []).map(({ case: c, l }) => {
            const w = len(b).h;
            const x = (v: number) => s[i] + (b.i === js[i] ? v : w - v);
            if ("P" in l) return { case: c, l: { x: x(l.x), P: l.P } };
            return b.i === js[i]
              ? { case: c, l: { x1: x(l.x1), x2: x(l.x2), w1: l.w1, w2: l.w2 } }
              : { case: c, l: { x1: x(l.x2), x2: x(l.x1), w1: l.w2, w2: l.w1 } };
          }),
        )
        .concat(
          js.flatMap((j, i) =>
            below.has(j) || carrier.get(j) !== c
              ? []
              : f.jointLoads.filter((q) => q.joint === j).map((q) => ({ case: q.case, l: { x: s[i], P: q.P } })),
          ),
        ),
      L,
      o.types,
      label,
    );
    const stops = [0, ...s.slice(1, -1).filter((_, i) => holds(js[i + 1])), L];
    const spans = stops.slice(1).map((v, i) => r3(v - stops[i]));
    if (spans.length > 1) continuous++;
    const kind = ({ wood: "beam", concrete: "concreteBeam" } as const)[o.as[b0.sec] as string] ?? "steelBeam";
    const [a, z] = [J[js[0]], J[js[js.length - 1]]];
    put(
      kind,
      JSON.stringify([b0.sec, b0.turned, spans, extra]),
      [r3(a.x), r3(a.y)],
      [r3(z.x), r3(z.y)],
      r3(a.z),
      (m) => {
        const v = m as Extract<MemberSpec, { kind: "beam" | "steelBeam" | "concreteBeam" }>;
        return piece(
          {
            ...v,
            description: `${f.program} member ${list(chain.map((b) => b.name))}`,
            spans,
            ...("bearing" in v
              ? { bearing: [v.bearing[0], ...spans.slice(1).map(() => v.bearing[0]), v.bearing[v.bearing.length - 1]] }
              : {}),
            area: [],
            walls: [],
            extra,
          } as MemberSpec,
          b0.sec,
          b0.turned,
        );
      },
    );
    count.beams++;
  }

  for (const w of f.walls)
    if (Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) > 0.5) {
      const h = r3(w.z[1] - w.z[0]);
      const at = (v: P2): P2 => [r3(v[0]), r3(v[1])];
      put(
        w.kind,
        JSON.stringify([w.t, h, r1(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]))]),
        at(w.a),
        at(w.b),
        r3(w.z[0]),
        (m) => {
          const d = { description: `${f.program} wall ${w.name}` };
          if (m.kind === "masonryWall") return { ...m, ...d, h, ...(w.t ? { t: r3(w.t) } : {}), extra: [] };
          return m.kind === "wall" ? { ...m, ...d, plateHeight: h, area: [], walls: [], extra: [] } : { ...m, ...d };
        },
      );
      count.walls++;
    }

  // columns from the top down, so each is as tall as what is above it leaves; no beam or level: one piece
  const cols = plumb.map((b) => {
    const [lo, hi] = J[b.i].z < J[b.j].z ? [b.i, b.j] : [b.j, b.i];
    return { ks: [b.k], names: [b.name], sec: b.sec, turned: b.turned, lo, hi };
  });
  for (let i = 0; i < cols.length;) {
    const c = cols[i];
    const on = cols.findIndex(
      (d) =>
        d.lo === c.hi && d.sec === c.sec && !horiz.has(c.hi) && rows.every((r) => !near(r.elevation, J[c.hi].z, 0.5)),
    );
    if (on < 0) {
      i++;
      continue;
    }
    const d = cols[on];
    Object.assign(c, { ks: [...c.ks, ...d.ks], names: [...c.names, ...d.names], hi: d.hi });
    cols.splice(on, 1);
    if (on < i) i--;
  }
  cols.sort((a, b) => J[b.lo].z - J[a.lo].z);
  let along = 0;
  say(`Making the columns: ${cols.length}`);
  // the clear heights of one story: what stands beside a column does not matter to it
  let above0 = p;
  let zAbove = NaN;
  for (const c of cols) {
    const at: P2 = [r3(J[c.lo].x), r3(J[c.lo].y)];
    const z = r3(J[c.lo].z);
    const L = r3(J[c.hi].z - J[c.lo].z);
    along += c.ks.reduce((n, k) => n + (onBar.get(k)?.length ?? 0), 0);
    const extra = combine(
      f.jointLoads.filter((q) => q.joint === c.hi).map((q) => ({ case: q.case, l: { x: 0, P: q.P } })),
      1,
      o.types,
      label,
    );
    if (!near(z, zAbove, 1)) [above0, zAbove] = [p, z];
    const height = clearHeight(above0, at, z) ?? L;
    const kind = ({ wood: "post", concrete: "concreteColumn" } as const)[o.as[c.sec] as string] ?? "steelColumn";
    put(kind, JSON.stringify([c.sec, c.turned, height, extra]), at, undefined, z, (m) =>
      piece(
        { ...m, description: `${f.program} member ${list(c.names)}`, height, extra } as MemberSpec,
        c.sec,
        c.turned,
      ),
    );
    count.columns++;
  }
  if (along) notes.push(`${along} loads along columns left out`);
  if (other.size)
    notes.push(
      `No matching HouseCalc size for ${list([...other])}: these members have a starting size, choose theirs in Properties or with Analysis → Size failing`,
    );
  if (continuous) notes.push(`${continuous} beams run continuous over a column, as in the file`);
  notes.push(
    "Unbraced lengths, bearing lengths and steel grades are not in the file: they start from the HouseCalc defaults",
  );
  if (kept.some((b) => o.as[b.sec] === "concrete"))
    notes.push(
      "Concrete bars and f'c are not read from the file: beams start with the same bars and columns with about 1% steel, set them in Properties",
    );
  const untyped = f.cases.filter((_, i) => !o.types[i]).map((c) => c.name);
  if (untyped.length) notes.push(`Load cases left out: ${list(untyped)}`);

  say(`Connecting the load path: ${p.members.length} members`);
  return { project: follow(p0, p).project, count, notes: [...new Set(notes)] };

  function combine(
    all: { case: number; l: BarLoad }[],
    L: number,
    types: ImportOptions["types"],
    name: (c: number) => string,
  ): Extra {
    const out: Extra = [];
    for (const c of [...new Set(all.map((x) => x.case))].sort((a, b) => a - b)) {
      const type = types[c];
      if (!type) continue;
      const own = all.filter((x) => x.case === c).map((x) => x.l);
      const line = own.flatMap((l) => ("P" in l ? [] : [l]));
      // every partial load summed between its ends; one that varies is stepped, eight to its length
      const cuts = new Set<number>([0, L]);
      for (const l of line) {
        cuts.add(l.x1).add(l.x2);
        if (Math.abs(l.w1 - l.w2) > 0.01) for (let i = 1; i < 8; i++) cuts.add(l.x1 + ((l.x2 - l.x1) * i) / 8);
      }
      const xs = [...cuts].sort((a, b) => a - b).filter((x, i, v) => i === 0 || x - v[i - 1] > 0.01);
      const parts: { x1: number; x2: number; w: number }[] = [];
      for (let i = 0; i + 1 < xs.length; i++) {
        const mid = (xs[i] + xs[i + 1]) / 2;
        const w = r1(
          line.reduce(
            (sum, l) => (mid < l.x1 || mid > l.x2 ? sum : sum + l.w1 + ((l.w2 - l.w1) * (mid - l.x1)) / (l.x2 - l.x1)),
            0,
          ),
        );
        const last = parts[parts.length - 1];
        if (last && near(last.w, w, 0.051) && near(last.x2, xs[i], 0.02)) last.x2 = xs[i + 1];
        else if (w) parts.push({ x1: xs[i], x2: xs[i + 1], w });
      }
      for (const q of parts)
        out.push({
          kind: "line",
          type,
          label: name(c),
          w: q.w,
          ...(q.x1 > 0.02 ? { x1: r3(q.x1) } : {}),
          ...(q.x2 < L - 0.02 ? { x2: r3(q.x2) } : {}),
        });
      const at = new Map<number, number>();
      for (const l of own) if ("P" in l) at.set(r3(l.x), (at.get(r3(l.x)) ?? 0) + l.P);
      for (const [x, P] of [...at].sort((a, b) => a[0] - b[0]))
        out.push({ kind: "point", type, label: name(c), P: r1(P), x });
    }
    return out;
  }
}

/**
 * A uniform load over a rectangle, one way to the beams in and along it: across the direction in which they
 * are closer together, half the distance to the next beam on either side. Gives back what found no beam, lb.
 */
function spread(
  r: FrameFile["floors"][number],
  bars: { k: number; a: { x: number; y: number; z: number }; b: { x: number; y: number; z: number } }[],
  put: (k: number, l: BarLoad) => void,
): number {
  const lines = (along: "x" | "y") => {
    const over = along === "x" ? "y" : "x";
    return bars.flatMap(({ k, a, b }) => {
      if (!within(a.z, r.z) || !near(a[over], b[over], 0.1) || !within(a[over], r[over])) return [];
      const [lo, hi] = [
        Math.max(Math.min(a[along], b[along]), r[along][0]),
        Math.min(Math.max(a[along], b[along]), r[along][1]),
      ];
      return hi - lo > 0.05 ? [{ k, at: a[over], lo, hi, x0: a[along], sign: Math.sign(b[along] - a[along]) }] : [];
    });
  };
  const gap = (v: ReturnType<typeof lines>, over: "x" | "y") => {
    const at = [...new Set(v.map((l) => r1(l.at)))];
    return at.length ? (r[over][1] - r[over][0]) / Math.max(at.length - 1, 0.5) : Infinity;
  };
  const [X, Y] = [lines("x"), lines("y")];
  const [along, over] = gap(X, "y") <= gap(Y, "x") ? (["x", "y"] as const) : (["y", "x"] as const);
  const on = along === "x" ? X : Y;
  const cuts = [...new Set([...r[along], ...on.flatMap((l) => [l.lo, l.hi])].map(r3))].sort((a, b) => a - b);
  let lost = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [u, v] = [cuts[i], cuts[i + 1]];
    if (v - u < 0.01) continue;
    const here = on.filter((l) => l.lo <= u + 0.01 && l.hi >= v - 0.01).sort((a, b) => a.at - b.at);
    if (!here.length) lost += r.psf * (v - u) * (r[over][1] - r[over][0]);
    here.forEach((l, n) => {
      const lo = n ? (here[n - 1].at + l.at) / 2 : r[over][0];
      const hi = n + 1 < here.length ? (l.at + here[n + 1].at) / 2 : r[over][1];
      const w = r.psf * (hi - lo);
      const [x1, x2] = [u, v].map((x) => (x - l.x0) * l.sign).sort((a, b) => a - b);
      put(l.k, { x1, x2, w1: w, w2: w });
    });
  }
  return lost;
}
