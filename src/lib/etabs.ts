/**
 * ETABS text files (.e2k, and the .$et written with every save).
 *
 * Export: the 3D frame as solved here, lb-in. The stories are the levels of the project; a node between
 * two levels is a point its distance below the story, so every elevation is kept. Loads, end releases,
 * restraints and ASD combinations go along. AISC shapes go by name, everything else as a "General"
 * section with its properties (no shear areas, as the frame here).
 *
 * Import: stories, grids, frame objects with their sections and releases, restraints, load patterns,
 * joint, frame and uniform floor loads, wall panels. See importModel.ts for the members made from them.
 */

import type { FrameElement } from "@/engine/analysis/frame3d";
import type { FileSection, FrameFile } from "./importModel";
import {
  loadTypeOf,
  onStruts,
  restraints,
  SOIL_NOTE,
  steelName,
  toCsv,
  toSap2000,
  toStaad,
  type BarSection,
  type Exchange,
} from "./interop";

const num = (v: number) => (Math.abs(v) < 1e-12 ? "0" : Number(v.toPrecision(8)).toString());
const q = (s: string) => `"${s.replace(/"/g, "'")}"`;
const DOF = ["UX", "UY", "UZ", "RX", "RY", "RZ"];
const REL = ["P", "V2", "V3", "T", "M2", "M3"];
const TYPE: Record<string, string> = { D: "Dead", L: "Live", Lr: "Roof Live", S: "Snow", W: "Wind", E: "Seismic" };
/** isotropic: ETABS takes G from E and ν, so the torsion constant is scaled to keep G J */
const NU = 0.3;
const STEEL = "A992Fy50";

export interface FrameLevel {
  name: string;
  z: number;
}
export type ExchangeFormat = "std" | "e2k" | "s2k" | "csv";

/** the frame as a file of another program */
export function exchangeFile(k: ExchangeFormat, x: Exchange, title: string, levels: FrameLevel[]) {
  const base = title
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  const text = { std: toStaad, e2k: toEtabs, s2k: toSap2000, csv: toCsv }[k](x, title, levels);
  return { name: `${base || "frame"}.${k}`, text };
}

export function toEtabs(solved: Exchange, title: string, levels: FrameLevel[]): string {
  const r = onStruts(solved);
  const m = r.model;
  const zs = m.nodes.map((n) => n.z);
  const [lo, hi] = [Math.min(...zs), Math.max(...zs)];
  // stories bottom up: the lowest node is the base; a node above the top level gets a story of its own
  const stories: { name: string; z: number }[] = [{ name: "Base", z: lo }];
  for (const l of [...levels].sort((a, b) => a.z - b.z))
    if (l.z > stories[stories.length - 1].z + 0.5) {
      const same = stories.filter((s) => s.name.replace(/ \(\d+\)$/, "") === l.name).length;
      stories.push({ name: same ? `${l.name} (${same + 1})` : l.name, z: l.z });
    }
  if (hi > stories[stories.length - 1].z + 0.01) stories.push({ name: "Top", z: hi });
  const storyOf = m.nodes.map((n) => stories.findIndex((s) => s.z >= n.z - 0.01));

  // points: one label per plan position and distance below the story
  const label = new Map<string, number>();
  const points: string[] = [];
  const point = m.nodes.map((n, i) => {
    const dz = 12 * (stories[storyOf[i]].z - n.z);
    const at = `${num(12 * n.x)} ${num(12 * n.y)}${Math.abs(dz) > 0.12 ? ` ${num(dz)}` : ""}`;
    if (!label.has(at)) {
      label.set(at, label.size + 1);
      points.push(`  POINT "${label.size}"  ${at}`);
    }
    return label.get(at)!;
  });

  const info = (i: number): BarSection => m.info?.[i] ?? {};
  const byName = m.els.map((_, i) => info(i).steel && /^(W|C|HSS)\d/.test(info(i).steel!));
  const mats = [...new Set(m.els.flatMap((e, i) => (byName[i] ? [] : [num(e.E)])))];
  const torsion = (e: FrameElement) => (e.J * e.G * 2 * (1 + NU)) / e.E;
  const shearOf = (e: FrameElement, As = 0) => (As * e.G * 2 * (1 + NU)) / e.E;
  const secs = new Map<string, { name: string; line: string }>();
  const section = m.els.map((e, i) => {
    const s = info(i);
    if (byName[i]) {
      const name = s.steel!.toUpperCase();
      if (!secs.has(name))
        secs.set(name, { name, line: `  FRAMESECTION  "${name}"  MATERIAL "${STEEL}"  SHAPE "${name}"` });
      return name;
    }
    const mat = `HC${mats.indexOf(num(e.E)) + 1}`;
    const [b, d] = [s.b ?? Math.sqrt((12 * e.Iy) / e.A), s.d ?? Math.sqrt((12 * e.Iz) / e.A)];
    const props = `D ${num(d)} B ${num(b)} AREA ${num(e.A)} AS2 ${num(shearOf(e, e.Ay))} AS3 ${num(shearOf(e, e.Az))} I33 ${num(e.Iz)} I22 ${num(e.Iy)} TORSION ${num(torsion(e))} S33POS ${num((2 * e.Iz) / d)} S33NEG ${num((2 * e.Iz) / d)} S22POS ${num((2 * e.Iy) / b)} S22NEG ${num((2 * e.Iy) / b)}`;
    const key = `${mat} ${props}`;
    if (!secs.has(key)) {
      const base = s.b && s.d ? `${num(s.b)}x${num(s.d)}` : "Section";
      const n = [...secs.values()].filter((x) => x.name.replace(/ #\d+$/, "") === base).length;
      const name = n ? `${base} #${n + 1}` : base;
      secs.set(key, { name, line: `  FRAMESECTION  "${name}"  MATERIAL "${mat}"  SHAPE "General"  ${props}` });
    }
    return secs.get(key)!.name;
  });

  // line objects: a beam within one story; a column or brace from its lower end up to its story
  const lines: string[] = [];
  const assigns: string[] = [];
  const names: { name: string; story: string; flip: boolean; L: number }[] = [];
  const count = { B: 0, C: 0, D: 0 };
  m.els.forEach((e, i) => {
    const [a, b] = [m.nodes[e.i], m.nodes[e.j]];
    const flip = b.z < a.z - 0.001;
    const [s, t] = flip ? [e.j, e.i] : [e.i, e.j];
    const up = storyOf[t] - storyOf[s];
    const plan = Math.hypot(b.x - a.x, b.y - a.y);
    const kind = plan < 0.01 && up > 0 ? "C" : up === 0 && Math.abs(b.z - a.z) < 0.001 ? "B" : "D";
    const name = `${kind}${++count[kind]}`;
    const story = stories[storyOf[t]].name;
    names.push({ name, story, flip, L: Math.hypot(plan, b.z - a.z) });
    lines.push(
      `  LINE  "${name}"  ${{ B: "BEAM", C: "COLUMN", D: "BRACE" }[kind]}  "${point[s]}"  "${point[t]}"  ${up}`,
    );
    const rel = (d: readonly boolean[] | undefined, end: string) => REL.flatMap((k, n) => (d?.[n] ? [k + end] : []));
    const out = [...rel(flip ? e.relJ : e.relI, "I"), ...rel(flip ? e.relI : e.relJ, "J")];
    assigns.push(
      `  LINEASSIGN  "${name}"  ${q(story)}  SECTION ${q(section[i])}${out.length ? `  RELEASE "${out.join(" ")}"` : ""}  CARDINALPT 10`,
    );
  });

  const frame: string[] = [];
  const joint: string[] = [];
  for (const c of m.cases)
    for (const l of c.loads) {
      if (l.kind === "node") {
        const [fx, fy, fz, mx, my, mz] = l.F;
        joint.push(
          `  POINTLOAD  "${point[l.node]}"  ${q(stories[storyOf[l.node]].name)}  TYPE "FORCE"  LC "${c.id}"  FX ${num(fx)}  FY ${num(fy)}  FZ ${num(fz)}  MX ${num(12 * mx)}  MY ${num(12 * my)}  MZ ${num(12 * mz)}`,
        );
        continue;
      }
      const o = names[l.el];
      const at = (x: number) => num(Math.min(1, Math.max(0, (o.flip ? o.L - x : x) / o.L)));
      l.dir.forEach((cpt, k) => {
        if (Math.abs(cpt) < 1e-9) return;
        // GRAV is down: a load along −Z is positive
        const [dir, f] = k === 2 ? ["GRAV", -cpt] : ["XY"[k], cpt];
        const head = `  LINELOAD  "${o.name}"  ${q(o.story)}  TYPE`;
        const lc = `DIR "${dir}"  LC "${c.id}"`;
        if (l.kind === "point") frame.push(`${head} "POINTF"  ${lc}  FVAL ${num(l.P * f)}  RDIST ${at(l.x)}`);
        else if (Math.abs(l.w1 - l.w2) < 1e-9 && l.x1 < 1e-6 && l.x2 > o.L - 1e-6)
          frame.push(`${head} "UNIFF"  ${lc}  FVAL ${num((l.w1 * f) / 12)}`);
        else {
          const [x1, x2, w1, w2] = o.flip ? [l.x2, l.x1, l.w2, l.w1] : [l.x1, l.x2, l.w1, l.w2];
          frame.push(
            `${head} "TRAPF"  ${lc}  FSTART ${num((w1 * f) / 12)}  FEND ${num((w2 * f) / 12)}  RDSTART ${at(x1)}  RDEND ${at(x2)}`,
          );
        }
      });
    }

  const out = [
    `$ ${title}`,
    "$ HouseCalc 3D frame export, units lb, in",
    ...(r === solved ? [] : [`$ Struts 1 ft long, ${SOIL_NOTE}`]),
    "$ PROGRAM INFORMATION",
    '  PROGRAM  "ETABS"  VERSION "18.1.1"',
    "$ CONTROLS",
    '  UNITS  "LB"  "IN"  "F"',
    `  TITLE1  ${q(title)}`,
    "$ STORIES - IN SEQUENCE FROM TOP",
    ...stories
      .map((s, i) =>
        i
          ? `  STORY ${q(s.name)}  HEIGHT ${num(12 * (s.z - stories[i - 1].z))}`
          : `  STORY ${q(s.name)}  ELEV ${num(12 * s.z)}`,
      )
      .reverse(),
    "$ MATERIAL PROPERTIES",
    ...(byName.some(Boolean)
      ? [
          `  MATERIAL  "${STEEL}"    TYPE "Steel"    WEIGHTPERVOLUME 0`,
          `  MATERIAL  "${STEEL}"    SYMTYPE "Isotropic"  E 29000000  U ${NU}  A 0.0000065`,
          `  MATERIAL  "${STEEL}"    FY 50000  FU 65000  FYE 55000  FUE 71500`,
        ]
      : []),
    ...mats.flatMap((E, i) => [
      `  MATERIAL  "HC${i + 1}"    TYPE "Other"    WEIGHTPERVOLUME 0`,
      `  MATERIAL  "HC${i + 1}"    SYMTYPE "Isotropic"  E ${E}  U ${NU}  A 0`,
    ]),
    "$ FRAME SECTIONS",
    ...[...secs.values()].map((s) => s.line),
    "$ POINT COORDINATES",
    ...points,
    "$ LINE CONNECTIVITIES",
    ...lines,
    "$ POINT ASSIGNS",
    ...restraints(r).flatMap((f, i) =>
      f.some(Boolean)
        ? [
            `  POINTASSIGN  "${point[i]}"  ${q(stories[storyOf[i]].name)}  RESTRAINT "${DOF.filter((_, k) => f[k]).join(" ")}"  DIAPH "DISCONNECTED"`,
          ]
        : [],
    ),
    "$ LINE ASSIGNS",
    ...assigns,
    "$ LOAD PATTERNS",
    ...m.cases.map(
      (c) => `  LOADPATTERN "${c.id}"  TYPE  "${TYPE[c.id.replace(/^([WE])[XYd]$/, "$1")] ?? "Other"}"  SELFWEIGHT  0`,
    ),
    "$ POINT OBJECT LOADS",
    ...joint,
    "$ FRAME OBJECT LOADS",
    ...frame,
    "$ ANALYSIS OPTIONS",
    '  ACTIVEDOF "UX UY UZ RX RY RZ"',
    "$ LOAD CASES",
    ...m.cases.flatMap((c) => [
      `  LOADCASE "${c.id}"  TYPE  "Linear Static"  INITCOND  "PRESET"`,
      `  LOADCASE "${c.id}"  LOADPAT  "${c.id}"  SF  1`,
    ]),
    "$ LOAD COMBINATIONS",
    ...r.combos.flatMap((c) => [
      `  COMBO ${q(c.label)}  TYPE "Linear Add"`,
      ...m.cases.flatMap((k) => {
        const f = c.factors[k.id];
        return f ? [`  COMBO ${q(c.label)}  LOADCASE "${k.id}"  SF ${num(f)}`] : [];
      }),
    ]),
    "$ END OF MODEL FILE",
    "",
  ];
  return out.join("\n");
}

// ===================================== import =====================================

const FORCE: Record<string, number> = {
  LB: 1,
  KIP: 1000,
  N: 0.224809,
  KN: 224.809,
  KGF: 2.20462,
  TONF: 2204.62,
};
const LENGTH: Record<string, number> = { FT: 1, IN: 1 / 12, M: 3.28084, CM: 0.0328084, MM: 0.00328084 };

interface Tok {
  s: string;
  quoted: boolean;
}
const words = (line: string): Tok[] =>
  [...line.matchAll(/"([^"]*)"|[^\s"]+/g)].map((m) => ({ s: m[1] ?? m[0], quoted: m[1] !== undefined }));

export const isEtabs = (text: string) => /^\s*\$ (STORIES|CONTROLS|PROGRAM INFORMATION|LINE CONN)/im.test(text);

export function parseEtabs(text: string): FrameFile {
  const notes = new Set<string>();
  let L = 1 / 12;
  let F = 1000;
  let title = "";
  const storyRows: { name: string; h?: number; elev?: number }[] = [];
  const pts = new Map<string, { x: number; y: number; dz: number }>();
  const lines = new Map<string, { type: string; i: string; j: string; down: number }>();
  const areas = new Map<string, { type: string; p: string[]; down: number[] }>();
  const mats = new Map<string, { type?: string; E?: number }>();
  const secs = new Map<string, FileSection & { mat: string }>();
  const walls = new Map<string, { mat: string; t?: number }>();
  const lineOn = new Map<string, { line: string; story: string; section?: string; rel: string[] }>();
  const areaOn = new Map<string, { area: string; story: string; section?: string }>();
  const fixed: { point: string; story: string }[] = [];
  const cases: FrameFile["cases"] = [];
  const grids: NonNullable<FrameFile["grids"]> = [];
  const loads: { key: string; type: string; dir: string; lc: string; v: (k: string) => number }[] = [];
  const pointLoads: { point: string; story: string; lc: string; fz: number; other: boolean }[] = [];
  const areaLoads: { key: string; dir: string; lc: string; psf: number }[] = [];
  const gridLines: { name: string; dir: string; at: number }[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("$")) continue;
    const t = words(line);
    const key = t[0].s.toUpperCase();
    /** the value after an unquoted keyword */
    const val = (k: string): string | undefined => {
      const i = t.findIndex((x, n) => n > 0 && !x.quoted && x.s.toUpperCase() === k);
      return i < 0 ? undefined : t[i + 1]?.s;
    };
    const n = (k: string) => Number(val(k) ?? NaN);
    const a = t[1]?.s ?? "";
    const b = t[2]?.s ?? "";
    switch (key) {
      case "UNITS": {
        const [f, l] = [a.toUpperCase(), b.toUpperCase()];
        if (!(f in FORCE) || !(l in LENGTH)) throw new Error(`Units ${a} ${b} are not read`);
        [F, L] = [FORCE[f], LENGTH[l]];
        break;
      }
      case "TITLE1":
      case "TITLE2":
        title = title || a.trim();
        break;
      case "STORY":
        storyRows.push({
          name: a,
          ...(val("HEIGHT") !== undefined ? { h: n("HEIGHT") * L } : {}),
          ...(val("ELEV") !== undefined ? { elev: n("ELEV") * L } : {}),
        });
        break;
      case "GRID":
        if (val("COORD") !== undefined && val("LABEL"))
          gridLines.push({ name: val("LABEL")!, dir: (val("DIR") ?? "").toUpperCase(), at: n("COORD") * L });
        break;
      case "MATERIAL": {
        const m = mats.get(a) ?? {};
        const type =
          val("DESIGNTYPE") ?? (/^(ISOTROPIC|ORTHOTROPIC)$/i.test(val("TYPE") ?? "") ? undefined : val("TYPE"));
        if (type) m.type = type;
        if (Number.isFinite(n("E"))) m.E = (n("E") * F) / (12 * L) ** 2;
        mats.set(a, m);
        break;
      }
      case "FRAMESECTION":
        if (val("SHAPE") === undefined) break;
        secs.set(a, {
          name: a,
          mat: val("MATERIAL") ?? "",
          material: "other",
          steel: steelName(val("SHAPE")!) ?? steelName(a),
          // a "General" section is a rectangle only when its area is D × B
          ...(n("D") > 0 &&
          n("B") > 0 &&
          (/RECT/i.test(val("SHAPE")!) ||
            (/GENERAL/i.test(val("SHAPE")!) && Math.abs(n("AREA") / (n("D") * n("B")) - 1) < 0.02))
            ? { d: n("D") * L * 12, b: n("B") * L * 12 }
            : {}),
        });
        break;
      case "SHELLPROP":
        walls.set(a, { mat: val("MATERIAL") ?? "", t: n("WALLTHICKNESS") * L * 12 || undefined });
        break;
      case "POINT":
        pts.set(a, { x: Number(b) * L, y: Number(t[3]?.s) * L, dz: Number(t[4]?.s ?? 0) * L || 0 });
        break;
      case "LINE":
        lines.set(a, { type: b.toUpperCase(), i: t[3]?.s, j: t[4]?.s, down: Number(t[5]?.s ?? 0) });
        break;
      case "AREA": {
        const k = Number(t[3]?.s);
        areas.set(a, {
          type: b.toUpperCase(),
          p: t.slice(4, 4 + k).map((x) => x.s),
          down: t.slice(4 + k, 4 + 2 * k).map((x) => Number(x.s)),
        });
        break;
      }
      case "LINEASSIGN": {
        const o = lineOn.get(`${a}|${b}`) ?? { line: a, story: b, rel: [] };
        if (val("SECTION")) o.section = val("SECTION");
        if (val("RELEASE")) o.rel = val("RELEASE")!.toUpperCase().split(/\s+/);
        lineOn.set(`${a}|${b}`, o);
        break;
      }
      case "AREAASSIGN": {
        const o = areaOn.get(`${a}|${b}`) ?? { area: a, story: b };
        if (val("SECTION")) o.section = val("SECTION");
        areaOn.set(`${a}|${b}`, o);
        break;
      }
      case "POINTASSIGN":
        if (/\bUZ\b/.test(val("RESTRAINT") ?? "")) fixed.push({ point: a, story: b });
        break;
      case "LOADCASE": // ETABS 9: static load cases, with their self weight
      case "LOADPATTERN": {
        if (val("SELFWEIGHT") === undefined || cases.some((c) => c.name === a)) break;
        cases.push({ name: a, type: loadTypeOf(val("TYPE") ?? "", a) });
        break;
      }
      case "LINELOAD":
        loads.push({
          key: `${a}|${b}`,
          type: (val("TYPE") ?? "").toUpperCase(),
          dir: (val("DIR") ?? "").toUpperCase(),
          lc: val("LC") ?? "",
          v: n,
        });
        break;
      case "POINTLOAD":
        pointLoads.push({
          point: a,
          story: b,
          lc: val("LC") ?? "",
          fz: (n("FZ") || 0) * F,
          other: ["FX", "FY", "MX", "MY", "MZ"].some((k) => Math.abs(n(k)) > 1e-9),
        });
        break;
      case "AREALOAD":
        if (/^UNIFF$/i.test(val("TYPE") ?? ""))
          areaLoads.push({
            key: `${a}|${b}`,
            dir: (val("DIR") ?? "").toUpperCase(),
            lc: val("LC") ?? "",
            psf: (n("FVAL") * F) / L ** 2,
          });
        else notes.add(`Floor loads of type ${val("TYPE") ?? "?"} (load sets) are not read: enter them on the beams`);
        break;
    }
  }

  // stories from the top down in the file
  const up = [...storyRows].reverse();
  if (!up.length) throw new Error("No stories found: this is not an ETABS text file (.e2k or .$et)");
  const levels: { name: string; z: number }[] = [];
  for (const s of up) levels.push({ name: s.name, z: s.elev ?? (levels[levels.length - 1]?.z ?? 0) + (s.h ?? 0) });
  const at = new Map(levels.map((l, i) => [l.name, i]));

  const joints: FrameFile["joints"] = [];
  const jointAt = new Map<string, number>();
  /** the joint of a point on a story, `down` stories below it */
  const joint = (point: string, story: string, down = 0): number | undefined => {
    const p = pts.get(point);
    const i = (at.get(story) ?? NaN) - down;
    if (!p || !levels[i]) return undefined;
    const key = `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${(levels[i].z - p.dz).toFixed(3)}`;
    if (!jointAt.has(key)) {
      jointAt.set(key, joints.length);
      joints.push({ x: p.x, y: p.y, z: levels[i].z - p.dz });
    }
    return jointAt.get(key);
  };

  for (const s of secs.values()) {
    const m = mats.get(s.mat);
    const what = `${m?.type ?? ""} ${s.mat} ${s.name}`;
    s.material =
      s.steel || /STEEL|METAL|COLD/i.test(m?.type ?? "")
        ? "steel"
        : /CONC/i.test(what) || /MASON/i.test(what)
          ? "concrete"
          : /WOOD|TIMBER|LVL|PSL|LSL|GLU|GLB|DF|SPF/i.test(what) || (m?.E ?? 0) < 2.6e6
            ? "wood"
            : "steel";
  }
  const sections: FileSection[] = [];
  const secIx = new Map<string, number>();
  const sectionIx = (name: string) => {
    if (!secIx.has(name)) {
      secIx.set(name, sections.length);
      const { mat: _, ...s } = secs.get(name) ?? { name, material: "steel" as const, mat: "" };
      sections.push(s);
    }
    return secIx.get(name)!;
  };

  const bars: FrameFile["bars"] = [];
  const barAt = new Map<string, number>();
  for (const [key, o] of lineOn) {
    const l = lines.get(o.line);
    if (!l || !o.section || /^NONE$/i.test(o.section)) continue;
    const i = joint(l.i, o.story, l.down);
    const j = joint(l.j, o.story);
    if (i === undefined || j === undefined || i === j) continue;
    barAt.set(key, bars.length);
    bars.push({
      name: `${o.line} ${o.story}`,
      i,
      j,
      sec: sectionIx(o.section),
      pinI: o.rel.includes("M3I"),
      pinJ: o.rel.includes("M3J"),
    });
  }
  if (!bars.length) throw new Error("No frame objects with a section found in the ETABS file");
  for (const s of fixed) {
    const k = joint(s.point, s.story);
    if (k !== undefined) joints[k].support = true;
  }

  const caseIx = (lc: string) => cases.findIndex((c) => c.name === lc);
  const out: FrameFile["loads"] = [];
  let sideways = 0;
  /** share of a load in this direction that acts down, + down */
  const down = (dir: string) => (dir === "GRAV" ? 1 : dir === "Z" ? -1 : 0);
  for (const l of loads) {
    const bar = barAt.get(l.key);
    const c = caseIx(l.lc);
    if (bar === undefined || c < 0) continue;
    const f = down(l.dir);
    if (!f || !/F$/.test(l.type)) {
      sideways++;
      continue;
    }
    const { i, j } = bars[bar];
    const len = Math.hypot(joints[j].x - joints[i].x, joints[j].y - joints[i].y, joints[j].z - joints[i].z);
    const w = (k: string) => (l.v(k) * F * f) / L;
    if (l.type === "POINTF") out.push({ bar, case: c, x: l.v("RDIST") * len, P: l.v("FVAL") * F * f });
    else if (l.type === "UNIFF") out.push({ bar, case: c, x1: 0, x2: len, w1: w("FVAL"), w2: w("FVAL") });
    else
      out.push({
        bar,
        case: c,
        x1: l.v("RDSTART") * len,
        x2: l.v("RDEND") * len,
        w1: w("FSTART"),
        w2: w("FEND"),
      });
  }
  const jointLoads: FrameFile["jointLoads"] = [];
  for (const l of pointLoads) {
    const k = joint(l.point, l.story);
    if (l.other) sideways++;
    if (k !== undefined && caseIx(l.lc) >= 0 && l.fz) jointLoads.push({ joint: k, case: caseIx(l.lc), P: -l.fz });
  }
  if (sideways)
    notes.add(`${sideways} horizontal loads and moments left out: the lateral design is in Loads & criteria`);

  const floors: FrameFile["floors"] = [];
  const panels: FrameFile["walls"] = [];
  for (const [key, o] of areaOn) {
    const a = areas.get(o.area);
    if (!a) continue;
    const c = a.p.map((p, i) => ({ p: pts.get(p), i: (at.get(o.story) ?? NaN) - (a.down[i] ?? 0) }));
    if (c.some((x) => !x.p || !levels[x.i])) continue;
    const xs = c.map((x) => x.p!.x);
    const ys = c.map((x) => x.p!.y);
    if (/PANEL|WALL/.test(a.type)) {
      const w = walls.get(o.section ?? "");
      const what = `${mats.get(w?.mat ?? "")?.type ?? ""} ${w?.mat ?? ""} ${o.section ?? ""}`;
      const z = c.map((x) => levels[x.i].z - x.p!.dz);
      panels.push({
        name: `${o.area} ${o.story}`,
        a: [xs[0], ys[0]],
        b: [xs[1], ys[1]],
        z: [Math.min(...z), Math.max(...z)],
        t: w?.t,
        kind: /CMU|MASON|BLOCK/i.test(what) ? "cmuWall" : /CONC/i.test(what) ? "concreteWall" : "wall",
      });
      continue;
    }
    const [x, y]: [number, number][] = [
      [Math.min(...xs), Math.max(...xs)],
      [Math.min(...ys), Math.max(...ys)],
    ];
    const area =
      Math.abs(c.reduce((s, _, i) => s + xs[i] * ys[(i + 1) % c.length] - xs[(i + 1) % c.length] * ys[i], 0)) / 2;
    const rect = Math.abs(area - (x[1] - x[0]) * (y[1] - y[0])) < 0.02 * area;
    const z = levels[at.get(o.story)!].z - c[0].p!.dz;
    for (const l of areaLoads.filter((v) => v.key === key)) {
      if (!down(l.dir) || caseIx(l.lc) < 0 || !l.psf) continue;
      // shortcut: rectangular floor objects only, clip the beams to the polygon if skewed floors are needed
      if (!rect) notes.add(`Floor ${o.area} is not a rectangle: put its load on the beams by hand`);
      else floors.push({ case: caseIx(l.lc), psf: l.psf * down(l.dir), x, y, z: [z, z] });
    }
  }

  // X and Y ordinates of a grid system: a line at each, across the others
  const X = gridLines.filter((g) => g.dir === "X");
  const Y = gridLines.filter((g) => g.dir === "Y");
  const ext = (v: typeof X, d: 0 | 1) => {
    const c = v.length ? v.map((g) => g.at) : joints.map((j) => (d ? j.y : j.x));
    return [Math.min(...c) - 4, Math.max(...c) + 4];
  };
  for (const g of X) grids.push({ name: g.name, x1: g.at, x2: g.at, y1: ext(Y, 1)[0], y2: ext(Y, 1)[1] });
  for (const g of Y) grids.push({ name: g.name, y1: g.at, y2: g.at, x1: ext(X, 0)[0], x2: ext(X, 0)[1] });

  return {
    program: "ETABS",
    title: title || "ETABS model",
    joints,
    bars,
    sections,
    cases,
    loads: out,
    jointLoads,
    floors,
    walls: panels,
    levels,
    grids: grids.length ? grids : undefined,
    notes: [...notes],
  };
}
