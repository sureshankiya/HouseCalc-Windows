/**
 * Exchange the 3D frame with other analysis programs, for cross-checking.
 *
 * Export the model as solved here (src/lib/frameModel.ts), with its nodes, members, section
 * properties, supports, member-end releases, load cases and ASD combinations:
 *  - STAAD.Pro input (.std), global Y up. HouseCalc (X, Y, Z) → STAAD (X, Z, −Y).
 *    Geometry and loads in FEET POUND; section properties, E and G in INCHES POUND.
 *  - SAP2000 text (.s2k), global Z up as here, all in lb-in.
 *  - CSV: the model and the HouseCalc results (reactions and displacements by load case).
 * DOFs that the solver restrained automatically (no stiffness) are exported as support restraints.
 * Without them the other program would report the same instabilities.
 *
 * Import results to compare with the frame here:
 *  - STAAD.Pro output (.anl): SUPPORT REACTIONS, JOINT DISPLACEMENT and MEMBER END FORCES tables;
 *  - result tables saved as CSV / TXT from SAP2000 (Joint Reactions, Joint Displacements,
 *    CSV export) or STAAD.Pro (Support Reactions, Node Displacements tables);
 *  - joints and load cases are matched by the numbering and names of the export.
 *    STAAD: primary loads 1..n, combinations 101.., strength combinations 201.. SAP2000: case ids, combinations ASD1...
 */

import {
  localAxes,
  solveFrame,
  type Dofs,
  type FrameCase,
  type FrameLoad,
  type FrameElement,
  type FrameNode,
  type FrameSolution,
  type Six,
  type Vec3,
} from "@/engine/analysis/frame3d";
import type { LoadType } from "@/engine/core/loads";
import { C_SHAPES, PIPES, steelShape as steelShapeOf } from "@/engine/data/steel";

/** what an element is made of, when it is a standard piece: an AISC shape, or a rectangle b × d (in) */
export interface BarSection {
  steel?: string;
  b?: number;
  d?: number;
}
/** concrete members with the same data, for the concrete design of STAAD.Pro */
export interface RcDesign {
  type: "BEAM" | "COLUMN";
  /** element indices */
  els: number[];
  /** ksi; clear cover of the main bars, in; bar numbers (#6: 6) of the main bars and the stirrups or ties */
  fc: number;
  fy: number;
  cover: number;
  main: number;
  tie: number;
}
export type BarInfo = { mark: string; role: string } & BarSection;

/** a solved frame: the HouseCalc 3D frame (FrameResult) or a model read from a STAAD.Pro file */
export interface Exchange {
  model: { nodes: FrameNode[]; els: FrameElement[]; cases: FrameCase[]; info?: Array<BarInfo> };
  combos: Array<{ label: string; factors: Partial<Record<string, number>> }>;
  /** strength combinations, and the concrete members to design with them */
  strength?: Exchange["combos"];
  rcDesign?: RcDesign[];
  sol: FrameSolution;
  /** STAAD load numbers of the cases and combinations (default 1.. and 101..) */
  loadNo?: number[];
  comboNo?: number[];
  /** joint and member numbers (default 1..) */
  jointNo?: number[];
  memberNo?: number[];
}

const loadNoOf = (r: Exchange, i: number) => r.loadNo?.[i] ?? i + 1;
const comboNoOf = (r: Exchange, k: number) => r.comboNo?.[k] ?? 101 + k;
export const jointNoOf = (r: Exchange, i: number) => r.jointNo?.[i] ?? i + 1;
export const memberNoOf = (r: Exchange, i: number) => r.memberNo?.[i] ?? i + 1;
/** the strength combinations are numbered from here */
const STRENGTH_NO = 201;
/** the nodes on soil springs */
const sprung = (r: Exchange) => r.model.nodes.flatMap((n, i) => (n.kz ? [i] : []));
/** node index of a joint number (the foot of a soil strut: the node over it), −1 when not in the model */
const nodeIx = (r: Exchange, no: number) => {
  const i = r.jointNo ? r.jointNo.indexOf(no) : no - 1;
  return i < r.model.nodes.length ? i : (sprung(r)[i - r.model.nodes.length] ?? -1);
};

/** soil springs as pinned struts 1 ft long on a fixed joint, E A / L = k, for the files without a spring table */
export function onStruts(r: Exchange): Exchange {
  const { nodes, els, info } = r.model;
  const on = sprung(r);
  if (!on.length) return r;
  const [T, F] = [true, false];
  const pin: Dofs = [F, F, F, F, T, T];
  const E = 1e6;
  const strut = (i: number, k: number): FrameElement => ({
    ...{ i: nodes.length + k, j: i, E, G: E / 2.6, A: (nodes[i].kz! * 12) / E, Iy: 1, Iz: 1, J: 1 },
    ...{ relI: pin, relJ: pin },
  });
  const last = Math.max(0, ...(r.jointNo ?? []));
  return {
    ...r,
    ...(r.jointNo ? { jointNo: [...r.jointNo, ...on.map((_, k) => last + 1 + k)] } : {}),
    model: {
      ...r.model,
      nodes: [
        ...nodes.map(({ kz: _, ...n }) => n),
        ...on.map((i): FrameNode => ({ ...nodes[i], kz: undefined, z: nodes[i].z - 1, fix: [T, T, T, T, T, T] })),
      ],
      els: [...els, ...on.map(strut)],
      info: info && [...info, ...on.map(() => ({ mark: "Soil", role: "soil spring" }))],
    },
  };
}
export const SOIL_NOTE = "footings on linear soil springs: they also pull where the soil would let go";

const num = (v: number) => (Math.abs(v) < 1e-12 ? "0" : Number(v.toPrecision(8)).toString());
/** by case, wind and seismic with or without a direction (W, Wd, WX, WY, E, EX, EY) */
const typeIn = (names: Record<string, string>, id: string) => names[id] ?? names[id.replace(/^([WE])[XYd]$/, "$1")];
const STAAD_LOADTYPE: Record<string, string> = {
  D: "Dead",
  L: "Live",
  Lr: "Roof Live",
  S: "Snow",
  W: "Wind",
  E: "Seismic",
};
const SAP_TYPE: Record<string, string> = { D: "Dead", L: "Live", Lr: "Roof Live", S: "Snow", W: "Wind", E: "Quake" };

/** restraints as exported: the model's supports plus the automatic restraints */
export function restraints(r: Exchange): Dofs[] {
  const fix = r.model.nodes.map((n) => [...(n.fix ?? [false, false, false, false, false, false])] as Dofs);
  for (const a of r.sol.auto) fix[a.node][a.dof] = true;
  return fix;
}

/** member list "1 TO 4 7 9 TO 10", wrapped with STAAD's " -" continuation */
function staadList(ids: number[]): string[] {
  const parts: string[] = [];
  const s = [...ids].sort((a, b) => a - b);
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i + 1 ? `${s[i]} TO ${s[j]}` : j === i + 1 ? `${s[i]} ${s[j]}` : `${s[i]}`);
    i = j + 1;
  }
  const lines: string[] = [];
  let cur = "";
  for (const p of parts) {
    if (cur && cur.length + p.length > 50) {
      lines.push(`${cur} -`);
      cur = p;
    } else cur = cur ? `${cur} ${p}` : p;
  }
  lines.push(cur);
  return lines;
}

/** group equal keys → member numbers (1-based) */
function groups<T>(items: T[], key: (t: T) => string): Map<string, number[]> {
  const g = new Map<string, number[]>();
  items.forEach((t, i) => {
    const k = key(t);
    g.set(k, [...(g.get(k) ?? []), i + 1]);
  });
  return g;
}

const toStaadVec = (v: Vec3): Vec3 => [v[0], v[2], -v[1]];
const STAAD_DOF = ["FX", "FY", "FZ", "MX", "MY", "MZ"];
/** STAAD DOF k ← HouseCalc DOF index */
const STAAD_FROM = [0, 2, 1, 3, 5, 4];

export function toStaad(r: Exchange, title: string): string {
  const m = r.model;
  const deep = m.els.some((e) => e.Ay || e.Az);
  const out: string[] = [
    "STAAD SPACE",
    `* ${title}`,
    "* HouseCalc 3D frame export. Global Y up: STAAD (X, Y, Z) = HouseCalc (X, Z, -Y)",
    "* Geometry and loads FEET POUND; section properties, E and G INCHES POUND",
    ...(sprung(r).length ? [`* KFY: ${SOIL_NOTE}`] : []),
    "UNIT FEET POUND",
    // STAAD.Pro adds the deflection from shear unless it is told not to; the HouseCalc frame has none
    ...(deep ? [] : ["SET SHEAR"]),
    "JOINT COORDINATES",
    ...m.nodes.map((n, i) => `${jointNoOf(r, i)} ${num(n.x)} ${num(n.z)} ${num(-n.y)}`),
    "MEMBER INCIDENCES",
    ...m.els.map((e, i) => `${i + 1} ${jointNoOf(r, e.i)} ${jointNoOf(r, e.j)}`),
    "UNIT INCHES POUND",
    "MEMBER PROPERTY AMERICAN",
  ];
  // W shapes by name; everything else by its properties, a rectangle with its depth and width
  const props = m.els.map((e, i) => {
    const s: BarSection = m.info?.[i] ?? {};
    // without SET SHEAR: a member that has no shear deformation here gets none there
    const shear = [e.Ay, e.Az].map((a, k) => (a || deep ? ` ${"AY AZ".split(" ")[k]} ${num(a || 1e6)}` : "")).join("");
    if (s.steel && /^W\d/.test(s.steel)) return `TABLE ST ${s.steel.toUpperCase()}`;
    const size = s.b && s.d ? ` YD ${num(s.d)} ZD ${num(s.b)}` : "";
    return `PRIS AX ${num(e.A)}${shear} IX ${num(e.J)} IY ${num(e.Iy)} IZ ${num(e.Iz)}${size}`;
  });
  for (const [k, ids] of groups(props, (x) => x)) {
    const l = staadList(ids);
    l[l.length - 1] += " -";
    out.push(...l, k);
  }
  out.push("CONSTANTS");
  for (const [k, ids] of groups(m.els, (e) => `E ${num(e.E)}`)) {
    const l = staadList(ids);
    out.push(`${k} MEMB ${l[0]}`, ...l.slice(1));
  }
  for (const [k, ids] of groups(m.els, (e) => `G ${num(e.G)}`)) {
    const l = staadList(ids);
    out.push(`${k} MEMB ${l[0]}`, ...l.slice(1));
  }
  out.push("UNIT FEET POUND", "SUPPORTS");
  restraints(r).forEach((f, i) => {
    const s = STAAD_FROM.map((h) => f[h]);
    const { kz } = m.nodes[i];
    if (!s.some(Boolean) && !kz) return;
    const free = STAAD_DOF.filter((d, k) => !s[k] && !(kz && d === "FY"));
    // lb/ft
    if (kz) free.push(`KFY ${num(12 * kz)}`);
    out.push(`${jointNoOf(r, i)} FIXED${free.length ? ` BUT ${free.join(" ")}` : ""}`);
  });
  const rel = m.els.flatMap((e, i) =>
    (
      [
        ["START", e.relI],
        ["END", e.relJ],
      ] as const
    ).flatMap(([end, d]) =>
      d?.some(Boolean) ? [`${i + 1} ${end} ${STAAD_DOF.filter((_, k) => d[k]).join(" ")}`] : [],
    ),
  );
  if (rel.length) out.push("MEMBER RELEASE", ...rel);
  m.cases.forEach((c, ci) => {
    out.push(`LOAD ${loadNoOf(r, ci)} LOADTYPE ${typeIn(STAAD_LOADTYPE, c.id) ?? "None"} TITLE ${c.id}`);
    const mem: string[] = [];
    const jnt: string[] = [];
    for (const l of c.loads) {
      if (l.kind === "node") {
        const f = toStaadVec([l.F[0], l.F[1], l.F[2]]);
        const mm = toStaadVec([l.F[3], l.F[4], l.F[5]]);
        const parts = [...f, ...mm].flatMap((v, k) => (Math.abs(v) > 1e-9 ? [`${STAAD_DOF[k]} ${num(v)}`] : []));
        if (parts.length) jnt.push(`${jointNoOf(r, l.node)} ${parts.join(" ")}`);
        continue;
      }
      const d = toStaadVec(l.dir);
      d.forEach((cpt, k) => {
        if (Math.abs(cpt) < 1e-9) return;
        const ax = `G${"XYZ"[k]}`;
        if (l.kind === "point") mem.push(`${l.el + 1} CON ${ax} ${num(l.P * cpt)} ${num(l.x)}`);
        else if (Math.abs(l.w1 - l.w2) < 1e-9)
          mem.push(`${l.el + 1} UNI ${ax} ${num(l.w1 * cpt)} ${num(l.x1)} ${num(l.x2)}`);
        else mem.push(`${l.el + 1} TRAP ${ax} ${num(l.w1 * cpt)} ${num(l.w2 * cpt)} ${num(l.x1)} ${num(l.x2)}`);
      });
    }
    if (mem.length) out.push("MEMBER LOAD", ...mem);
    if (jnt.length) out.push("JOINT LOAD", ...jnt);
  });
  const combine = (c: Exchange["combos"][number], no: number) => {
    out.push(`LOAD COMBINATION ${no} ${c.label}`);
    const f = m.cases.flatMap((cs, ci) => (c.factors[cs.id] ? [`${loadNoOf(r, ci)} ${num(c.factors[cs.id]!)}`] : []));
    out.push(f.join(" "));
  };
  r.combos.forEach((c, k) => combine(c, comboNoOf(r, k)));
  const rc = r.rcDesign ?? [];
  const strength = rc.length ? (r.strength ?? []) : [];
  const first = Math.max(200, ...r.combos.map((_, k) => comboNoOf(r, k))) + 1;
  strength.forEach((c, k) => combine(c, first + k));
  out.push("PERFORM ANALYSIS", "PRINT SUPPORT REACTION", "PRINT JOINT DISPLACEMENTS");
  if (strength.length) {
    const lines = (head: string, els: number[]) => {
      const l = staadList(els.map((e) => e + 1));
      return [`${head} ${l[0]}`, ...l.slice(1)];
    };
    out.push("PRINT MEMBER FORCES", `LOAD LIST ${staadList(strength.map((_, k) => first + k)).join("\n")}`);
    // ACI 318-14 is the newest edition of the concrete design in the STAAD.Pro input file
    out.push("START CONCRETE DESIGN", "CODE ACI 2014", "UNIT INCHES KIP");
    const params: Record<string, (g: RcDesign) => number> = {
      ...{ FC: (g) => g.fc, FYMAIN: (g) => g.fy, FYSEC: (g) => Math.min(60, g.fy) },
      ...{ CLT: (g) => g.cover, CLB: (g) => g.cover, CLS: (g) => g.cover },
      ...{ MINMAIN: (g) => g.main, MAXMAIN: (g) => g.main, MINSEC: (g) => g.tie, TRACK: () => 2 },
    };
    for (const [name, of] of Object.entries(params)) {
      const values = [...new Set(rc.map(of))];
      for (const v of values) {
        const els = rc.flatMap((g) => (of(g) === v ? g.els : []));
        out.push(...(values.length === 1 ? [`${name} ${num(v)} ALL`] : lines(`${name} ${num(v)} MEMB`, els)));
      }
    }
    for (const type of ["BEAM", "COLUMN"] as const) {
      const els = rc.flatMap((g) => (g.type === type ? g.els : []));
      if (els.length) out.push(...lines(`DESIGN ${type}`, els));
    }
    out.push("END CONCRETE DESIGN");
  }
  out.push("FINISH", "");
  return out.join("\n");
}

const sapCombo = (k: number) => `ASD${k + 1}`;

export function toSap2000(solved: Exchange, title: string): string {
  const r = onStruts(solved);
  const m = r.model;
  const q = (s: string) => `"${s.replace(/"/g, "'")}"`;
  const yn = (b: boolean | undefined) => (b ? "Yes" : "No");
  const out: string[] = [
    `$ ${title}`,
    "$ HouseCalc 3D frame export, global Z up, units lb, in",
    ...(r === solved ? [] : [`$ Struts 1 ft long, ${SOIL_NOTE}`]),
    "$ Materials: nu = 0.3; torsion constants scaled so that G J equals the HouseCalc model",
    'TABLE:  "PROGRAM CONTROL"',
    '   ProgramName=SAP2000   CurrUnits="Lb, in, F"   SteelCode=None   ConcCode=None',
    'TABLE:  "JOINT COORDINATES"',
    ...m.nodes.map(
      (n, i) =>
        `   Joint=${jointNoOf(r, i)}   CoordSys=GLOBAL   CoordType=Cartesian   XorR=${num(12 * n.x)}   Y=${num(12 * n.y)}   Z=${num(12 * n.z)}`,
    ),
    'TABLE:  "CONNECTIVITY - FRAME"',
    ...m.els.map((e, i) => `   Frame=${i + 1}   JointI=${jointNoOf(r, e.i)}   JointJ=${jointNoOf(r, e.j)}`),
  ];
  // one material per E with ν = 0.3 (SAP2000 derives G from E and ν); the torsion constant is scaled
  // so that G J is the one used here (wood G = E / 16 has no isotropic ν)
  const NU = 0.3;
  const Jsap = (e: FrameElement) => (e.J * e.G * 2 * (1 + NU)) / e.E;
  const mats = groups(m.els, (e) => num(e.E));
  const matName = new Map<string, string>();
  out.push('TABLE:  "MATERIAL PROPERTIES 01 - GENERAL"');
  [...mats.keys()].forEach((k, i) => {
    matName.set(k, `HC${i + 1}`);
    out.push(`   Material=HC${i + 1}   Type=Other   SymType=Isotropic`);
  });
  out.push('TABLE:  "MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES"');
  for (const k of mats.keys()) {
    const E = Number(k);
    out.push(
      `   Material=${matName.get(k)}   UnitWeight=0   UnitMass=0   E1=${num(E)}   G12=${num(E / (2 * (1 + NU)))}   U12=${NU}`,
    );
  }
  // shear areas likewise; 0 = no shear deformation there
  const shearOf = (e: FrameElement, As = 0) => (As * e.G * 2 * (1 + NU)) / e.E;
  const secKey = (e: FrameElement) =>
    `${num(e.E)}#${[e.A, Jsap(e), e.Iz, e.Iy, shearOf(e, e.Ay), shearOf(e, e.Az)].map(num).join("|")}`;
  const secs = groups(m.els, secKey);
  const secName = new Map<string, string>();
  out.push('TABLE:  "FRAME SECTION PROPERTIES 01 - GENERAL"');
  [...secs.keys()].forEach((k, i) => {
    const [mk, props] = k.split("#");
    const [A, J, I33, I22, AS2, AS3] = props.split("|").map(Number);
    secName.set(k, `HCSEC${i + 1}`);
    out.push(
      `   SectionName=HCSEC${i + 1}   Material=${matName.get(mk)}   Shape=General   t3=0   t2=0   Area=${num(A)}   TorsConst=${num(J)}   I33=${num(I33)}   I22=${num(I22)}   I23=0   AS2=${num(AS2)}   AS3=${num(AS3)}`,
    );
  });
  out.push('TABLE:  "FRAME SECTION ASSIGNMENTS"');
  m.els.forEach((e, i) =>
    out.push(
      `   Frame=${i + 1}   SectionType=General   AutoSelect=N.A.   AnalSect=${secName.get(secKey(e))}   MatProp=Default`,
    ),
  );
  out.push('TABLE:  "JOINT RESTRAINT ASSIGNMENTS"');
  restraints(r).forEach((f, i) => {
    if (!f.some(Boolean)) return;
    out.push(
      `   Joint=${jointNoOf(r, i)}   U1=${yn(f[0])}   U2=${yn(f[1])}   U3=${yn(f[2])}   R1=${yn(f[3])}   R2=${yn(f[4])}   R3=${yn(f[5])}`,
    );
  });
  // SAP2000 local 1-2-3 = x-y-z here (2 up for a horizontal member, global +X for a vertical one)
  const relRows = m.els.flatMap((e, i) => {
    const a = e.relI ?? [];
    const b = e.relJ ?? [];
    if (!a.some(Boolean) && !b.some(Boolean)) return [];
    return [
      `   Frame=${i + 1}   PI=${yn(a[0])}   V2I=${yn(a[1])}   V3I=${yn(a[2])}   TI=${yn(a[3])}   M2I=${yn(a[4])}   M3I=${yn(a[5])}   PJ=${yn(b[0])}   V2J=${yn(b[1])}   V3J=${yn(b[2])}   TJ=${yn(b[3])}   M2J=${yn(b[4])}   M3J=${yn(b[5])}   PartialFix=No`,
    ];
  });
  if (relRows.length) out.push('TABLE:  "FRAME RELEASE 1 - GENERAL"', ...relRows);
  out.push('TABLE:  "LOAD PATTERN DEFINITIONS"');
  for (const c of m.cases)
    out.push(`   LoadPat=${c.id}   DesignType=${q(typeIn(SAP_TYPE, c.id) ?? "Other")}   SelfWtMult=0`);
  out.push('TABLE:  "LOAD CASE DEFINITIONS"');
  for (const c of m.cases)
    out.push(
      `   Case=${c.id}   Type=LinStatic   InitialCond=Zero   DesignType=${q(typeIn(SAP_TYPE, c.id) ?? "Other")}`,
    );
  out.push('TABLE:  "CASE - STATIC 1 - LOAD ASSIGNMENTS"');
  for (const c of m.cases) out.push(`   Case=${c.id}   LoadType="Load pattern"   LoadName=${c.id}   LoadSF=1`);
  const dist: string[] = [];
  const point: string[] = [];
  const joint: string[] = [];
  for (const c of m.cases)
    for (const l of c.loads) {
      if (l.kind === "node") {
        const F = l.F as Six;
        joint.push(
          `   Joint=${jointNoOf(r, l.node)}   LoadPat=${c.id}   CoordSys=GLOBAL   F1=${num(F[0])}   F2=${num(F[1])}   F3=${num(F[2])}   M1=${num(12 * F[3])}   M2=${num(12 * F[4])}   M3=${num(12 * F[5])}`,
        );
        continue;
      }
      l.dir.forEach((cpt, k) => {
        if (Math.abs(cpt) < 1e-9) return;
        const dir = "XYZ"[k];
        if (l.kind === "point")
          point.push(
            `   Frame=${l.el + 1}   LoadPat=${c.id}   CoordSys=GLOBAL   Type=Force   Dir=${dir}   DistType=AbsDist   AbsDist=${num(12 * l.x)}   Force=${num(l.P * cpt)}`,
          );
        else
          dist.push(
            `   Frame=${l.el + 1}   LoadPat=${c.id}   CoordSys=GLOBAL   Type=Force   Dir=${dir}   DistType=AbsDist   AbsDistA=${num(12 * l.x1)}   AbsDistB=${num(12 * l.x2)}   FOverLA=${num((l.w1 * cpt) / 12)}   FOverLB=${num((l.w2 * cpt) / 12)}`,
          );
      });
    }
  if (dist.length) out.push('TABLE:  "FRAME LOADS - DISTRIBUTED"', ...dist);
  if (point.length) out.push('TABLE:  "FRAME LOADS - POINT"', ...point);
  if (joint.length) out.push('TABLE:  "JOINT LOADS - FORCE"', ...joint);
  if (r.combos.length) {
    out.push('TABLE:  "COMBINATION DEFINITIONS"');
    r.combos.forEach((c, k) => {
      const f = m.cases.filter((cs) => c.factors[cs.id]);
      f.forEach((cs, i) =>
        out.push(
          `   ComboName=${sapCombo(k)}   ${i === 0 ? 'ComboType="Linear Add"   ' : ""}CaseName=${cs.id}   ScaleFactor=${num(c.factors[cs.id]!)}${i === 0 ? `   Notes=${q(c.label)}` : ""}`,
        ),
      );
    });
  }
  out.push("END TABLE DATA", "");
  return out.join("\n");
}

const csvCell = (v: string | number) => {
  const s = typeof v === "number" ? num(v) : v;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(r: Exchange, title: string): string {
  const m = r.model;
  const fix = restraints(r);
  const rows: Array<Array<string | number>> = [
    ["HouseCalc 3D frame", title],
    [
      "Units",
      "coordinates ft; A in2; I and J in4; E and G psi; forces lb; moments lb-ft; displacements in; rotations rad",
    ],
    [],
    ["NODES"],
    ["Node", "X (ft)", "Y (ft)", "Z (ft)", "UX", "UY", "UZ", "RX", "RY", "RZ", "Soil spring UZ (lb/in)"],
    ...m.nodes.map((n, i) => [
      ...[jointNoOf(r, i), n.x, n.y, n.z],
      ...fix[i].map((b) => (b ? "fixed" : "")),
      n.kz ?? "",
    ]),
    [],
    ["MEMBERS"],
    [
      "Member",
      "Node I",
      "Node J",
      "Mark",
      "Role",
      "E (psi)",
      "G (psi)",
      "A (in2)",
      "Iy (in4)",
      "Iz (in4)",
      "J (in4)",
      "Released I",
      "Released J",
    ],
    ...m.els.map((e, i) => {
      const rel = (d?: Dofs) => STAAD_DOF.filter((_, k) => d?.[k]).join(" ");
      return [
        i + 1,
        jointNoOf(r, e.i),
        jointNoOf(r, e.j),
        m.info?.[i]?.mark ?? "",
        m.info?.[i]?.role ?? "",
        e.E,
        e.G,
        e.A,
        e.Iy,
        e.Iz,
        e.J,
        rel(e.relI),
        rel(e.relJ),
      ];
    }),
    [],
    ["REACTIONS (support nodes)"],
    ["Node", "Case", "FX (lb)", "FY (lb)", "FZ (lb)", "MX (lb-ft)", "MY (lb-ft)", "MZ (lb-ft)"],
  ];
  const solved = r.sol.cases.slice(0, m.cases.length);
  solved.forEach((c) =>
    c.R.forEach((R, i) => {
      if ((fix[i].some(Boolean) || m.nodes[i].kz) && R.some((v) => Math.abs(v) > 1e-6))
        rows.push([jointNoOf(r, i), c.id, ...R]);
    }),
  );
  rows.push(
    [],
    ["DISPLACEMENTS"],
    ["Node", "Case", "UX (in)", "UY (in)", "UZ (in)", "RX (rad)", "RY (rad)", "RZ (rad)"],
  );
  solved.forEach((c) => c.d.forEach((d, i) => rows.push([jointNoOf(r, i), c.id, ...d])));
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

// ===================================== import =====================================

export interface ImportedResults {
  source: string;
  /** vertical reaction, lb (up +), by node index and HouseCalc case id or combination label */
  reactions: Array<{ node: number; case: string; F: number }>;
  /** vertical displacement, in (up +) */
  disp: Array<{ node: number; case: string; U: number }>;
  /** forces at the ends of the members, by element index: axial, shear and moment (lb, lb-ft) */
  ends: Array<{ el: number; end: 0 | 1; case: string; F: EndForce }>;
  warnings: string[];
}
/** axial force, and the shear and the bending moment of both axes together: the same for any local axes */
export type EndForce = [N: number, V: number, M: number];
const endForce = (q: number[]): EndForce => [q[0], Math.hypot(q[1], q[2]), Math.hypot(q[4], q[5])];

const FORCE: Record<string, number> = {
  POUN: 1,
  LB: 1,
  LBS: 1,
  KIP: 1000,
  KIPS: 1000,
  KN: 224.809,
  NEWT: 0.224809,
  N: 0.224809,
};
const LENGTH: Record<string, number> = {
  INCH: 1,
  IN: 1,
  FEET: 12,
  FT: 12,
  CM: 0.393701,
  MM: 0.0393701,
  METE: 39.3701,
  M: 39.3701,
};

/** case name from a STAAD load number (as exported) or a SAP2000 case / combination name */
function caseName(r: Exchange, token: string): string | undefined {
  const t = token.trim();
  const num = /^(\d+)/.exec(t);
  if (num) {
    const k = Number(num[1]);
    const ci = r.model.cases.findIndex((_, i) => loadNoOf(r, i) === k);
    if (ci >= 0) return r.model.cases[ci].id;
    const cc = r.combos.findIndex((_, i) => comboNoOf(r, i) === k);
    return (cc >= 0 ? r.combos[cc] : r.strength?.[k - STRENGTH_NO])?.label;
  }
  const c = r.model.cases.find((x) => x.id.toUpperCase() === t.toUpperCase());
  if (c) return c.id;
  const a = /^ASD(\d+)$/i.exec(t);
  if (a && Number(a[1]) <= r.combos.length) return r.combos[Number(a[1]) - 1].label;
  return undefined;
}

function parseStaadOutput(text: string, r: Exchange): ImportedResults {
  const out: ImportedResults = { source: "STAAD.Pro output", reactions: [], disp: [], ends: [], warnings: [] };
  let mode: "" | "R" | "D" | "F" = "";
  let scale = 1;
  let joint = 0;
  let member = 0;
  let load = 0;
  let long = 1;
  const skipped = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const up = line.toUpperCase();
    if (up.includes("SUPPORT REACTIONS")) {
      mode = "R";
      const u = /UNIT\s+(\w+)/.exec(up);
      scale = FORCE[u?.[1] ?? "POUN"] ?? 1;
      if (u && !(u[1] in FORCE)) out.warnings.push(`Unknown force unit ${u[1]}; values taken as lb`);
      continue;
    }
    if (up.includes("JOINT DISPLACEMENT")) {
      mode = "D";
      const u = /\(\s*(\w+)/.exec(up);
      scale = LENGTH[u?.[1] ?? "INCH"] ?? 1;
      continue;
    }
    if (up.includes("MEMBER END FORCES")) {
      mode = "F";
      continue;
    }
    const units = mode === "F" && /ALL UNITS ARE\W+(\w+)\s+(\w+)/.exec(up);
    if (units) {
      scale = FORCE[units[1]] ?? 1;
      long = (LENGTH[units[2]] ?? 12) / 12;
      if (!(units[1] in FORCE && units[2] in LENGTH))
        out.warnings.push(`Unknown units ${units[1]} ${units[2]} of the member forces; taken as lb and ft`);
      continue;
    }
    if (
      !mode ||
      !line ||
      /^-+$/.test(line) ||
      up.startsWith("JOINT") ||
      up.startsWith("MEMBER") ||
      up.includes("PAGE NO") ||
      up.startsWith("STAAD")
    )
      continue;
    if (/^\*{3,}/.test(line) || /[A-DF-Z]/i.test(line.replace(/E[+-]?\d+/gi, ""))) {
      mode = "";
      continue;
    }
    const v = line.split(/\s+/).map(Number);
    if (v.some((x) => !Number.isFinite(x))) continue;
    let vals: number[];
    // member, load and joint, each left out where it is that of the line above
    if (mode === "F") {
      if (v.length < 7 || v.length > 9) continue;
      vals = v.slice(-6);
      if (v.length === 9) member = v[0];
      if (v.length > 7) load = v[v.length - 8];
      joint = v[v.length - 7];
    } else if (v.length === 8) [joint, load, ...vals] = v;
    else if (v.length === 7) [load, ...vals] = v;
    else continue;
    const c = caseName(r, String(load));
    if (!c) {
      skipped.add(String(load));
      continue;
    }
    // STAAD global Y = HouseCalc Z (up)
    if (mode === "F") {
      const el = r.memberNo ? r.memberNo.indexOf(member) : member - 1;
      const e = r.model.els[el];
      const node = nodeIx(r, joint);
      if (!e || (node !== e.i && node !== e.j)) continue;
      const F = endForce(vals.map((x, k) => x * scale * (k < 3 ? 1 : long)));
      out.ends.push({ el, end: node === e.i ? 0 : 1, case: c, F });
    } else if (mode === "R") out.reactions.push({ node: nodeIx(r, joint), case: c, F: vals[1] * scale });
    else out.disp.push({ node: nodeIx(r, joint), case: c, U: vals[1] * scale });
  }
  if (skipped.size) out.warnings.push(`Load numbers not in the export, skipped: ${[...skipped].join(", ")}`);
  return out;
}

function splitRow(line: string, sep: string): string[] {
  if (sep === "\t") return line.split("\t").map((s) => s.trim());
  const cells: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === sep && !quoted) {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** unit factor of a header like "Fy kip", "F3 (Lb)", "Y (in)" or a units row cell */
function unitOf(s: string, table: Record<string, number>): number | undefined {
  const m = /\b(kip|kips|lb|lbs|kn|n|in|ft|mm|cm|m)\b/i.exec(s.replace(/[()[\]]/g, " "));
  if (!m) return undefined;
  const u = m[1].toUpperCase();
  return table[u];
}

function parseTable(text: string, r: Exchange): ImportedResults {
  const out: ImportedResults = { source: "results table", reactions: [], disp: [], ends: [], warnings: [] };
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const sep = lines.some((l) => l.includes("\t")) ? "\t" : ",";
  const rows = lines.map((l) => splitRow(l, sep));
  let i = 0;
  while (i < rows.length) {
    const h = rows[i].map((c) => c.toLowerCase());
    const nodeCol = h.findIndex((c) => /^(joint|node)\b/.test(c));
    const caseCol = h.findIndex((c) => /^(outputcase|l\/c|load case|case|load)\b/.test(c));
    if (nodeCol < 0 || caseCol < 0) {
      i++;
      continue;
    }
    // SAP2000 (Z up): F3 / U3; STAAD (Y up as exported): Fy / Y
    const sapF = h.findIndex((c) => /^f3\b/.test(c));
    const sapU = h.findIndex((c) => /^u3\b/.test(c));
    const stF = h.findIndex((c) => /^(fy|force-y)\b|vertical fy/.test(c));
    const stU = h.findIndex((c) => /^(y|y-transl)\b/.test(c));
    const col = [sapF, stF].find((c) => c >= 0) ?? -1;
    const ucol = [sapU, stU].find((c) => c >= 0) ?? -1;
    const kind = col >= 0 ? "R" : ucol >= 0 ? "D" : "";
    if (!kind) {
      i++;
      continue;
    }
    const at = kind === "R" ? col : ucol;
    out.source = sapF >= 0 || sapU >= 0 ? "SAP2000 table" : "STAAD.Pro table";
    let scale = unitOf(rows[i][at], kind === "R" ? FORCE : LENGTH);
    let j = i + 1;
    // SAP2000 CSV: a units row under the header
    if (rows[j] && !/\d/.test(rows[j][nodeCol] ?? "")) {
      scale ??= unitOf(rows[j][at] ?? "", kind === "R" ? FORCE : LENGTH);
      j++;
    }
    if (scale === undefined) {
      scale = 1;
      out.warnings.push(
        `No unit found for the ${kind === "R" ? "reaction (lb assumed)" : "displacement (in assumed)"} column`,
      );
    }
    const skipped = new Set<string>();
    let last = 0;
    for (; j < rows.length; j++) {
      const row = rows[j];
      const nodeTxt = row[nodeCol] ?? "";
      if (nodeTxt && !/^\d+$/.test(nodeTxt)) break;
      const node = nodeTxt ? Number(nodeTxt) : last;
      last = node;
      const c = caseName(r, row[caseCol] ?? "");
      const v = Number(row[at]);
      if (!c) {
        if (row[caseCol]) skipped.add(row[caseCol]);
        continue;
      }
      if (!Number.isFinite(v)) continue;
      if (kind === "R") out.reactions.push({ node: nodeIx(r, node), case: c, F: v * scale });
      else out.disp.push({ node: nodeIx(r, node), case: c, U: v * scale });
    }
    if (skipped.size) out.warnings.push(`Cases not in the export, skipped: ${[...skipped].slice(0, 8).join(", ")}`);
    i = j;
  }
  return out;
}

export function parseResults(text: string, r: Exchange): ImportedResults {
  const res =
    /SUPPORT REACTIONS|JOINT DISPLACEMENT|MEMBER END FORCES/i.test(text) && /STRUCTURE TYPE/i.test(text)
      ? parseStaadOutput(text, r)
      : parseTable(text, r);
  if (!res.reactions.length && !res.disp.length && !res.ends.length)
    res.warnings.push(
      "No results recognised. Import a STAAD.Pro output (.anl) or a SAP2000 / STAAD.Pro joint reactions or displacements table saved as CSV / TXT.",
    );
  return res;
}

export interface CompareRow {
  case: string;
  node: number;
  ours: number;
  theirs: number;
}

export interface ResultsComparison {
  reactions: CompareRow[];
  disp: CompareRow[];
  /** Σ vertical reactions per case */
  sums: Array<{ case: string; ours: number; theirs: number }>;
  ends: Array<{ case: string; el: number; end: 0 | 1; ours: EndForce; theirs: EndForce }>;
  /** largest axial force, shear and moment here */
  endRef: EndForce;
  /** largest difference, % of the larger HouseCalc value in the set */
  maxDiff: { reactions: number; disp: number; ends: number };
}

function caseVector(r: Exchange, name: string, f: (i: number) => number): number | undefined {
  const ci = r.model.cases.findIndex((c) => c.id === name);
  if (ci >= 0) return f(ci);
  const combo = [...r.combos, ...(r.strength ?? [])].find((c) => c.label === name);
  if (!combo) return undefined;
  return r.model.cases.reduce((s, c, i) => s + (combo.factors[c.id] ?? 0) * f(i), 0);
}

export function compareResults(r: Exchange, imp: ImportedResults): ResultsComparison {
  const reactions = imp.reactions.flatMap((x) => {
    const ours = caseVector(r, x.case, (i) => r.sol.cases[i].R[x.node]?.[2] ?? 0);
    return ours === undefined || x.node < 0 || x.node >= r.model.nodes.length
      ? []
      : [{ case: x.case, node: x.node, ours, theirs: x.F }];
  });
  const disp = imp.disp.flatMap((x) => {
    const ours = caseVector(r, x.case, (i) => r.sol.cases[i].d[x.node]?.[2] ?? 0);
    return ours === undefined || x.node < 0 || x.node >= r.model.nodes.length
      ? []
      : [{ case: x.case, node: x.node, ours, theirs: x.U }];
  });
  const sums = [...new Set(reactions.map((x) => x.case))].map((c) => {
    const rs = reactions.filter((x) => x.case === c);
    return { case: c, ours: rs.reduce((s, x) => s + x.ours, 0), theirs: rs.reduce((s, x) => s + x.theirs, 0) };
  });
  const maxDiff = (rows: CompareRow[]) => {
    const ref = Math.max(0, ...rows.map((x) => Math.abs(x.ours)));
    return ref > 0 ? (100 * Math.max(0, ...rows.map((x) => Math.abs(x.theirs - x.ours)))) / ref : 0;
  };
  const ends = imp.ends.flatMap((x) => {
    const q = [0, 1, 2, 3, 4, 5].map((k) => caseVector(r, x.case, (i) => r.sol.cases[i].end[x.el][x.end][k]));
    return q.some((v) => v === undefined)
      ? []
      : [{ case: x.case, el: x.el, end: x.end, ours: endForce(q as number[]), theirs: x.F }];
  });
  const endRef = [0, 1, 2].map((k) => ends.reduce((m, x) => Math.max(m, Math.abs(x.ours[k])), 0)) as EndForce;
  const endDiff = ends.reduce(
    (m, x) => Math.max(m, ...endRef.map((ref, k) => (ref ? (100 * Math.abs(x.theirs[k] - x.ours[k])) / ref : 0))),
    0,
  );
  return {
    ...{ reactions, disp, sums, ends, endRef },
    maxDiff: { reactions: maxDiff(reactions), disp: maxDiff(disp), ends: endDiff },
  };
}

// ================================ STAAD.Pro input (.std) ================================

/** the AISC shape behind a STAAD.Pro or ETABS section name (W12X26, HSST6X6X0.25, HSS6X6X1/4, PIPE4STD) */
export function steelName(raw: string): string | undefined {
  let n = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^HSS[TP](?=\d)/, "HSS")
    .replace(/^PIP[EX]?(?=\d)/, "PIPE");
  const pipe = Object.keys(PIPES).find((k) => k.toUpperCase() === n);
  if (pipe) return pipe;
  // a rectangular tube's wall as a decimal: AISC names it in sixteenths
  const w = /^(HSS[\d.]+X[\d.]+)X(0?\.\d+)$/.exec(n);
  if (w) {
    let [a, b] = [Math.round(Number(w[2]) * 16), 16];
    if (Math.abs(a / 16 - Number(w[2])) > 0.006) return undefined;
    while (a % 2 === 0) [a, b] = [a / 2, b / 2];
    n = `${w[1]}X${a}/${b}`;
  }
  n = n.replace(/X/g, "x");
  // STAAD.Pro leaves the decimals of a channel out (C12X20 is C12x20.7)
  if (/^C\d+x\d+$/.test(n)) n = C_SHAPES.find((c) => c.name.startsWith(`${n}.`))?.name ?? n;
  try {
    return /^(W|C|HSS)\d/.test(n) ? steelShapeOf(n).name : undefined;
  } catch {
    return undefined;
  }
}

/** the load type of a case from its declared type, else from its name */
export function loadTypeOf(type: string, name = ""): LoadType | undefined {
  const t = type.toUpperCase().replace(/[^A-Z]/g, "");
  if (/^(ROOFLIVE|RLIVE|REDUCIBLEROOFLIVE)/.test(t)) return "Lr";
  if (/^(DEAD|SUPERDEAD|SDL)/.test(t)) return "D";
  if (/^(LIVE|REDUCIBLELIVE|REDUCELIVE)/.test(t)) return "L";
  if (/^SNOW/.test(t)) return "S";
  if (/^WIND/.test(t)) return "W";
  if (/^(SEISMIC|QUAKE)/.test(t)) return "E";
  const n = name.toUpperCase().trim();
  if (/^LR\b|ROOF ?LIVE|^RLL?\b/.test(n)) return "Lr";
  if (/^(D|DL|SDL|SW)\b|DEAD|SELF/.test(n)) return "D";
  if (/^(L|LL)\b|LIVE/.test(n)) return "L";
  if (/^(S|SL)\b|SNOW/.test(n)) return "S";
  if (/^W[LXYZ]?\b|WIND/.test(n)) return "W";
  if (/^E[QLXYZ]?\b|SEISMIC|QUAKE/.test(n)) return "E";
  return undefined;
}

/** a floor load of a STAAD.Pro file: psf down over the beams at an elevation, in HouseCalc plan coordinates */
export interface FloorLoad {
  case: number;
  psf: number;
  z: [number, number];
  x: [number, number];
  y: [number, number];
}

/** a STAAD.Pro input file as read, not yet solved */
export interface StaadFile extends Omit<Exchange, "sol"> {
  title: string;
  /** STAAD member numbers, in element order */
  memberNo: number[];
  jointNo: number[];
  /** section name in the file and what it is made of, in element order */
  sections: Array<BarSection & { name: string }>;
  /** HouseCalc load type of each case, where the file says it */
  caseTypes: Array<LoadType | undefined>;
  floors: FloorLoad[];
  /** SELFWEIGHT, by case index: left out of the cases (an import has the self weight of the HouseCalc sizes) */
  self: Array<{ case: number; loads: FrameLoad[] }>;
  /** members without a section or E: the frame cannot be solved */
  missing: number[];
  warnings: string[];
}
export type StaadModel = StaadFile & Exchange;

const LEN_FT: Record<string, number> = {
  FEET: 1,
  FEE: 1,
  FT: 1,
  INCHES: 1 / 12,
  INCH: 1 / 12,
  INC: 1 / 12,
  IN: 1 / 12,
  METER: 3.28084,
  METERS: 3.28084,
  MET: 3.28084,
  M: 3.28084,
  CM: 0.0328084,
  CMS: 0.0328084,
  MM: 0.00328084,
  MMS: 0.00328084,
};
const FORCE_LB: Record<string, number> = {
  POUND: 1,
  POU: 1,
  LB: 1,
  LBS: 1,
  KIP: 1000,
  KIPS: 1000,
  KN: 224.809,
  NEWTON: 0.224809,
  NEW: 0.224809,
  N: 0.224809,
  MTON: 2204.62,
  KG: 2.20462,
};
const STEEL_E = 29e6;
/** STAAD.Pro built-in density of steel, lb/in³ */
const STEEL_DENSITY = 0.283;
const isNum = (t: string | undefined) => t !== undefined && /^[-+]?(\d+\.?\d*|\.\d+)(E[-+]?\d+)?$/.test(t);

/** Read a STAAD.Pro input file. */
export function parseStaad(text: string): StaadFile {
  const warnings = new Set<string>();
  // statements: comments out, "-" continuations joined, ";" separators split
  const stmts: Array<{ u: string; raw: string }> = [];
  let carry = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\t/g, " ").trim();
    if (!line || line.startsWith("*") || line.startsWith("!")) continue;
    const body = carry + " " + line;
    if (/\s-$/.test(body) || body.endsWith(" -")) {
      carry = body.replace(/-$/, "");
      continue;
    }
    carry = "";
    for (const s of body.split(";")) if (s.trim()) stmts.push({ u: s.trim().toUpperCase(), raw: s.trim() });
  }
  let L = 1; // ft per length unit
  let F = 1; // lb per force unit
  let zUp = false;
  let shear = true;
  let still: string[] = [];
  let title = "";
  const joints = new Map<number, Vec3>();
  const members = new Map<number, [number, number]>();
  type Props = Pick<FrameElement, "A" | "Iy" | "Iz" | "J" | "Ay" | "Az">;
  const props = new Map<number, Props>();
  const secs = new Map<number, BarSection & { name: string }>();
  const E = new Map<number, number>();
  const G = new Map<number, number>();
  const nu = new Map<number, number>();
  const beta = new Map<number, number>();
  const mats = new Map<string, { E?: number; G?: number; nu?: number; dens?: number }>();
  const dens = new Map<number, number>();
  let mat = "";
  const sup = new Map<number, boolean[]>();
  const spring = new Map<number, number>();
  const rel = new Map<number, { I?: boolean[]; J?: boolean[] }>();
  const cases: Array<{
    no: number;
    id: string;
    type?: LoadType;
    loads: Array<{ m?: number[]; j?: number[]; spec: string[]; L: number; F: number }>;
    /** REPEAT LOAD: load number, factor, … */
    repeat: number[];
    self: Array<{ dir: string; f: number; ids?: number[] }>;
  }> = [];
  const floors: FloorLoad[] = [];
  const combos: Array<{ no: number; label: string; pairs: number[] }> = [];
  const groups = new Map<string, number[]>();
  /** the last line of joints or members, which REPEAT copies */
  let last: number[] = [];
  let mode = "";

  const memberIds = () => [...members.keys()];
  const jointIds = () => [...joints.keys()];
  /** a list "1 TO 5 BY 2 8 ALL" from tokens[i..]; stops at the first other token */
  const takeList = (t: string[], i: number, all: () => number[]): [number[], number] => {
    const ids: number[] = [];
    while (i < t.length) {
      if (t[i] === "ALL") {
        ids.push(...all());
        i++;
      } else if (t[i] === "MEMB" || t[i] === "MEM" || t[i] === "MEMBER" || t[i] === "JOINT" || t[i] === "LIST") i++;
      else if (/^\d+$/.test(t[i])) {
        const a = Number(t[i]);
        if (t[i + 1] === "TO" && /^\d+$/.test(t[i + 2] ?? "")) {
          const b = Number(t[i + 2]);
          let step = 1;
          i += 3;
          if (t[i] === "BY" && /^\d+$/.test(t[i + 1] ?? "")) {
            step = Number(t[i + 1]);
            i += 2;
          }
          for (let k = a; k <= b; k += step) ids.push(k);
        } else {
          ids.push(a);
          i++;
        }
      } else if (t[i].startsWith("_")) {
        const g = groups.get(t[i]);
        if (g) ids.push(...g);
        else warnings.add(`Group ${t[i]} is not defined in the file`);
        i++;
      } else break;
    }
    return [ids, i];
  };
  // STAAD DOF order (FX FY FZ MX MY MZ) → HouseCalc; Y up swaps Y and Z (an involution)
  const dofMap = (f: boolean[]) => (zUp ? f : STAAD_FROM.map((k) => f[k]));
  const dofFlags = (t: string[]) => STAAD_DOF.map((d) => t.includes(d));
  const toOurs = (v: Vec3): Vec3 => (zUp ? v : [v[0], -v[2], v[1]]);

  for (const { u, raw } of stmts) {
    // STAAD.Pro takes shortened commands: MEMB PROP, MEMB LOAD, MEMBER INCIDENCE …
    const st = u.replace(/^MEMB?\s/, "MEMBER ").replace(/^LOADING\s/, "LOAD ");
    const t = st.split(/\s+/);
    /** original-case words from word k on (titles keep their case) */
    const words = (k: number) => raw.split(/\s+/).slice(k).join(" ");
    if (t[0] === "UNIT" || t[0] === "UNITS") {
      for (const x of t.slice(1)) {
        if (x in LEN_FT) L = LEN_FT[x];
        else if (x in FORCE_LB) F = FORCE_LB[x];
      }
      continue;
    }
    if (/^SET\s+Z\s+UP/.test(st)) {
      zUp = true;
      warnings.add(
        "SET Z UP: local member axes taken as y up for horizontal members (HouseCalc convention) — check member orientation",
      );
      continue;
    }
    if (/^SET\s+SHEAR/.test(st)) {
      shear = false;
      continue;
    }
    if (/^STAAD\s+(SPACE|PLANE|FLOOR|TRUSS)/.test(st)) {
      title = words(2);
      // what does not move in these structures
      if (t[1] === "PLANE") still = ["FZ", "MX", "MY"];
      if (t[1] === "FLOOR") still = ["FX", "FZ", "MY"];
      continue;
    }
    if (/^JOINT COO/.test(st)) {
      mode = "J";
      continue;
    }
    if (/^MEMBER INC/.test(st)) {
      mode = "M";
      continue;
    }
    if (/^MEMBER PROP/.test(st)) {
      mode = "P";
      continue;
    }
    if (/^CONSTANT/.test(st)) {
      mode = "C";
      continue;
    }
    if (/^DEFINE MATERIAL/.test(st)) {
      mode = "MAT";
      continue;
    }
    if (/^END DEFINE MATERIAL/.test(st)) {
      mode = "";
      continue;
    }
    if (/^START GROUP/.test(st)) {
      mode = "GROUP";
      continue;
    }
    if (mode === "GROUP") {
      if (/^END/.test(st)) mode = "";
      else if (t[0].startsWith("_")) groups.set(t[0], takeList(t, 1, memberIds)[0]);
      continue;
    }
    if (/^SUPPORT/.test(st) && t.length === 1) {
      mode = "S";
      continue;
    }
    if (/^MEMBER REL/.test(st)) {
      mode = "R";
      continue;
    }
    if (/^MEMBER TRUSS/.test(st)) {
      mode = "TRUSS";
      continue;
    }
    if (/^LOAD COMB/.test(st)) {
      const no = Number(t[2]);
      combos.push({ no, label: words(3) || `Combination ${no}`, pairs: [] });
      mode = "COMB";
      continue;
    }
    if (/^LOAD\s+LIST/.test(st)) continue;
    if (/^LOAD\s+\d+/.test(st)) {
      const no = Number(t[1]);
      const ti = t.indexOf("TITLE");
      const lt = t.indexOf("LOADTYPE");
      const name = ti >= 0 ? words(ti + 1) : lt < 0 ? words(2) : "";
      // "DEAD + LIVE" is a combination, not a type
      const type = loadTypeOf(
        lt >= 0 ? t.slice(lt + 1, ti < 0 ? undefined : ti).join("") : "",
        /\+|&|\bAND\b/i.test(name) ? "" : name,
      );
      cases.push({ no, id: name ? `${no} ${name}` : `${no}`, type, loads: [], repeat: [], self: [] });
      mode = "L";
      continue;
    }
    if (/^REPEAT LOAD/.test(st) && cases.length) {
      mode = "RL";
      if (t.length <= 2) continue;
      t.splice(0, 2);
    }
    if (mode === "RL" && t.every(isNum)) {
      cases[cases.length - 1].repeat.push(...t.map(Number));
      continue;
    }
    if (/^SELF/.test(st) && mode !== "DEFINE" && mode !== "DESIGN" && cases.length) {
      const dir = t.findIndex((k) => /^[XYZ]$/.test(k));
      if (dir < 0 || !isNum(t[dir + 1])) warnings.add(`Not imported: ${words(0)}`);
      else {
        const [ids] = takeList(t, dir + 2, memberIds);
        cases[cases.length - 1].self.push({ dir: t[dir], f: Number(t[dir + 1]), ids: ids.length ? ids : undefined });
      }
      mode = "L";
      continue;
    }
    if (/^(FLOOR|ONEWAY) LOAD/.test(st)) {
      mode = "FL";
      if (t.length <= 2) continue;
      t.splice(0, 2);
    }
    if (mode === "FL" && /^[XYZ]RANGE$/.test(t[0])) {
      const range = (k: string): [number, number] => {
        const i = t.indexOf(k);
        return i < 0 ? [-Infinity, Infinity] : [Number(t[i + 1]) * L, Number(t[i + 2]) * L];
      };
      const load = t.findIndex((k) => /^(FLOAD|ONELOAD)$/.test(k));
      const [X, Y, Z] = [range("XRANGE"), range("YRANGE"), range("ZRANGE")];
      if (load < 0 || !cases.length || t.some((k) => /^G[XYZ]$/.test(k) && k !== (zUp ? "GZ" : "GY")))
        warnings.add(`Floor load not read: ${words(0)}`);
      else
        floors.push({
          case: cases.length - 1,
          psf: Math.abs((Number(t[load + 1]) * F) / L ** 2),
          x: X,
          // Y up: HouseCalc y = −Z
          y: zUp ? Y : [-Z[1], -Z[0]],
          z: zUp ? Z : Y,
        });
      continue;
    }
    if (/^MEMBER LOAD/.test(st)) {
      mode = "ML";
      continue;
    }
    if (/^JOINT LOAD/.test(st)) {
      mode = "JL";
      continue;
    }
    if (mode === "C" || mode === "MAT") {
      if (mode === "MAT") {
        if (t[0] === "ISOTROPIC") {
          mat = t[1];
          mats.set(mat, {});
        } else if (mat && ["E", "G", "POISSON", "DENSITY"].includes(t[0]) && isNum(t[1])) {
          const m = mats.get(mat)!;
          const v = Number(t[1]);
          if (t[0] === "E") m.E = (v * F) / (L * 12) ** 2;
          else if (t[0] === "G") m.G = (v * F) / (L * 12) ** 2;
          else if (t[0] === "DENSITY") m.dens = (v * F) / (L * 12) ** 3;
          else m.nu = v;
        }
        continue;
      }
      const key = t[0];
      if (key === "MATERIAL") {
        const [ids] = takeList(t, 2, memberIds);
        const name = t[1];
        const m = mats.get(name) ?? (name === "STEEL" ? { E: STEEL_E, nu: 0.3, dens: STEEL_DENSITY } : undefined);
        if (!m) warnings.add(`Material ${name} not defined in the file — its members need E`);
        else
          for (const id of ids) {
            if (m.E !== undefined) E.set(id, m.E);
            if ("G" in m && m.G !== undefined) G.set(id, m.G);
            if (m.nu !== undefined) nu.set(id, m.nu);
            if (m.dens !== undefined) dens.set(id, m.dens);
          }
        continue;
      }
      if (key === "E" || key === "G" || key === "POISSON" || key === "BETA" || key.startsWith("DENS")) {
        const named = !isNum(t[1]);
        let v = named ? NaN : Number(t[1]);
        if (named) {
          if (t[1] === "STEEL")
            v = key === "E" ? STEEL_E : key === "POISSON" ? 0.3 : key.startsWith("DENS") ? STEEL_DENSITY : NaN;
          if (!Number.isFinite(v)) {
            warnings.add(`${key} ${t[1]} is not a built-in value here — enter the value in the file`);
            continue;
          }
        } else if (key === "E" || key === "G") v = (v * F) / (L * 12) ** 2;
        else if (key.startsWith("DENS")) v = (v * F) / (L * 12) ** 3;
        const [ids] = takeList(t, 2, memberIds);
        const map = key === "E" ? E : key === "G" ? G : key === "POISSON" ? nu : key === "BETA" ? beta : dens;
        for (const id of ids) map.set(id, v);
      }
      continue;
    }
    // blocks of commands for STAAD's own design and lateral loads: one line in the notes for each
    if (mode === "DESIGN" && !/^END /.test(st)) continue;
    if (
      mode === "DEFINE" &&
      /^(ZONE|SELFWEIGHT|(JOINT|MEMBER|ELEMENT|FLOOR|ONEWAY) WEIGHT|TYPE|INT|EXP|YRANGE|\d)/.test(st)
    )
      continue;
    if (/^START .*DESIGN/.test(st) || /^DEFINE /.test(st) || /^PARAMETER/.test(st)) {
      mode = t[0] === "DEFINE" ? "DEFINE" : "DESIGN";
      warnings.add(`Not imported: ${st}`);
      continue;
    }
    if ((mode === "J" || mode === "M") && /^R(EP(EAT)?)?$/.test(t[0])) {
      const all = /^A(LL)?$/.test(t[1]);
      const [n, ...by] = t.slice(all ? 2 : 1).map(Number);
      if (mode === "J") {
        const from = all ? jointIds() : last;
        const step = Math.max(...from) - Math.min(...from) + 1;
        const d = [0, 0, 0];
        for (let k = 1; k <= n; k++) {
          // one set of increments, or one for each repetition
          const s = 3 * Math.min(k - 1, Math.floor(by.length / 3) - 1);
          d.forEach((_, c) => (d[c] += (by[s + c] ?? 0) * L));
          for (const id of from) joints.set(id + k * step, joints.get(id)!.map((v, c) => v + d[c]) as Vec3);
        }
      } else {
        const [dm, dj] = by;
        for (const id of all ? memberIds() : last)
          for (let k = 1; k <= n; k++)
            members.set(id + k * dm, members.get(id)!.map((j) => j + k * dj) as [number, number]);
      }
      continue;
    }
    if (!/^\d/.test(st) && !st.startsWith("ALL")) {
      if (
        !/^(PERFORM|END .*DESIGN|PRINT|FINISH|START JOB|END JOB|JOB|ENGINEER|CHECKER|APPROVED|COMMENT|REV|PART|REF|DATE|INPUT|PAGE|LOAD LIST)/.test(
          st,
        )
      )
        warnings.add(
          st.startsWith("PDELTA")
            ? "P-Delta analysis: solved here without the second-order effects"
            : `Not imported: ${t.slice(0, 2).join(" ")}`,
        );
      mode = "";
      continue;
    }
    if (mode === "J") {
      const v = t.map(Number);
      if (v.length >= 3 && t.every(isNum)) {
        // no z in a plane frame; a second joint: those between are equally spaced
        const w = v.length === 3 || v.length === 6 || v.length === 7 ? 2 : 3;
        const at = (k: number): Vec3 => [v[k + 1] * L, v[k + 2] * L, w === 3 ? v[k + 3] * L : 0];
        const [no, a] = [v[0], at(0)];
        const [to, b, inc] = v.length > 5 ? [v[w + 1], at(w + 1), v[2 * w + 2] ?? 1] : [no, a, 1];
        last = [];
        for (let id = no; id <= to; id += inc) {
          const s = to > no ? (id - no) / (to - no) : 0;
          joints.set(id, a.map((q, c) => q + s * (b[c] - q)) as Vec3);
          last.push(id);
        }
      } else warnings.add(`Joint line not read: ${words(0)}`);
    } else if (mode === "M") {
      const v = t.map(Number);
      if (v.length >= 3 && v.every(Number.isFinite)) {
        const [m0, i0, j0, m1 = m0, dm = 1, dj = 1] = v;
        last = [];
        for (let m = m0, k = 0; m <= m1; m += dm, k++) {
          members.set(m, [i0 + k * dj, j0 + k * dj]);
          last.push(m);
        }
      } else warnings.add(`Member line not read: ${words(0)}`);
    } else if (mode === "TRUSS") {
      for (const id of takeList(t, 0, memberIds)[0])
        rel.set(id, { I: dofFlags(["MY", "MZ"]), J: dofFlags(["MY", "MZ"]) });
    } else if (mode === "P") {
      const [ids, i] = takeList(t, 0, memberIds);
      const rest = t.slice(i);
      // raw value of a keyword, scaled to inches: length^pow
      const val = (k: string, pow: number) => {
        const p = rest.indexOf(k);
        return p >= 0 && isNum(rest[p + 1]) ? Number(rest[p + 1]) * (L * 12) ** pow : undefined;
      };
      let p: Props | undefined;
      if (/^PR(I|IS|ISMATIC)?$/.test(rest[0])) {
        const AXv = val("AX", 2);
        const IZ = val("IZ", 4);
        const YD = val("YD", 1);
        const ZD = val("ZD", 1);
        // given with YD and ZD, they replace the ones of the rectangle
        const given = Object.entries({
          ...{ A: AXv, Iz: IZ, Iy: val("IY", 4), J: val("IX", 4) },
          ...{ Ay: val("AY", 2), Az: val("AZ", 2) },
        }).filter(([, v]) => v !== undefined);
        for (const id of ids)
          secs.set(id, {
            name:
              YD && ZD
                ? `${num(Number(ZD.toFixed(3)))} x ${num(Number(YD.toFixed(3)))} in`
                : rest.slice(0, 5).join(" "),
            ...(YD && ZD ? { b: ZD, d: YD } : {}),
          });
        if (YD !== undefined && ZD !== undefined) {
          const [b, d] = [Math.min(YD, ZD), Math.max(YD, ZD)];
          const r = b / d;
          p = {
            A: YD * ZD,
            Iz: (ZD * YD ** 3) / 12,
            Iy: (YD * ZD ** 3) / 12,
            J: d * b ** 3 * (1 / 3 - 0.21 * r * (1 - r ** 4 / 12)),
            ...{ Ay: (5 / 6) * YD * ZD, Az: (5 / 6) * YD * ZD },
          };
        } else if (YD !== undefined) {
          const I = (Math.PI * YD ** 4) / 64;
          const A = (Math.PI * YD ** 2) / 4;
          p = { A, Iz: I, Iy: I, J: 2 * I, Ay: (5 / 6) * A, Az: (5 / 6) * A };
        } else if (AXv !== undefined && IZ !== undefined) p = { A: AXv, Iz: IZ, Iy: IZ, J: 0 };
        if (p) Object.assign(p, Object.fromEntries(given));
      } else if (/^TA(B|BL|BLE)?$/.test(rest[0]) && rest[2]) {
        const steel = steelName(rest[2]);
        if (rest[1] !== "ST") warnings.add(`${rest[2]}: "${rest[1]}" (double, cover plate …) read as the single shape`);
        for (const id of ids) secs.set(id, { name: rest[2], steel });
        if (steel) {
          const sh = steelShapeOf(steel);
          p = { A: sh.A, Iz: sh.Ix, Iy: sh.Iy, J: sh.J };
          // shortcut: no shear deformation of HSS and pipe, until a STAAD.Pro result shows the areas it takes
          if (/^[WC]\d/.test(steel)) Object.assign(p, { Ay: sh.d * sh.tw, Az: (5 / 3) * sh.bf * sh.tf });
        } else warnings.add(`Section ${rest[2]} is not in the HouseCalc steel tables (AISC W, C, HSS and pipe)`);
      }
      if (p) for (const id of ids) props.set(id, p);
      else if (!rest[0]?.startsWith("TA")) warnings.add(`Member property not read: ${rest.slice(0, 3).join(" ")}`);
    } else if (mode === "S") {
      const [ids, i] = takeList(t, 0, jointIds);
      const rest = t.slice(i);
      const up = zUp ? "KFZ" : "KFY";
      if (rest.some((x) => /^K[FM][XYZ]$/.test(x) && x !== up))
        warnings.add("Spring supports other than vertical ones are not read (the DOF is left free)");
      const k = (Number(rest[rest.indexOf(up) + 1]) * F) / (12 * L);
      if (rest.includes(up) && k > 0) for (const id of ids) spring.set(id, k);
      const f =
        rest[0] === "PINNED"
          ? [true, true, true, false, false, false]
          : rest[0] === "FIXED" || rest[0] === "ENFORCED"
            ? STAAD_DOF.map((d) => !(rest.includes("BUT") && (rest.includes(d) || rest.includes(`K${d}`))))
            : undefined;
      if (!f) warnings.add(`Support not read: ${rest.join(" ")}`);
      else for (const id of ids) sup.set(id, dofMap(f));
    } else if (mode === "R") {
      const [ids, i] = takeList(t, 0, memberIds);
      const rest = t.slice(i);
      if (rest.some((x) => /^(K[FM][XYZ]|MP[XYZ]?)$/.test(x))) warnings.add("Partial / spring releases are not read");
      const f = dofFlags(rest);
      for (const id of ids) {
        const r0 = rel.get(id) ?? {};
        if (rest[0] === "START" || rest[0] === "BOTH") r0.I = f;
        if (rest[0] === "END" || rest[0] === "BOTH") r0.J = f;
        rel.set(id, r0);
      }
    } else if (mode === "ML" || mode === "JL") {
      const c = cases[cases.length - 1];
      if (!c) continue;
      const [ids, i] = takeList(t, 0, mode === "ML" ? memberIds : jointIds);
      c.loads.push({ ...(mode === "ML" ? { m: ids } : { j: ids }), spec: t.slice(i), L, F });
    } else if (mode === "COMB") {
      combos[combos.length - 1].pairs.push(...t.map(Number));
    }
  }

  // ---- assemble ----
  const jointNo = jointIds();
  const bare = (n: number): BarSection => {
    const { steel, b, d } = secs.get(n) ?? {};
    return { steel, b, d };
  };
  const jIx = new Map(jointNo.map((n, i) => [n, i]));
  const nodes = jointNo.map((n) => {
    const [x, y, z] = toOurs(joints.get(n)!);
    const s = sup.get(n);
    const held = still.length ? dofMap(dofFlags(still)) : undefined;
    const f = held ? held.map((v, k) => v || !!s?.[k]) : s;
    return { x, y, z, ...(f ? { fix: f as Dofs } : {}), ...(spring.has(n) ? { kz: spring.get(n) } : {}) };
  });
  const memberNo = memberIds();
  const missing: number[] = [];
  const els = memberNo.map((no) => {
    const [i, j] = members.get(no)!;
    if (!jIx.has(i) || !jIx.has(j)) throw new Error(`Member ${no}: joint ${jIx.has(i) ? j : i} is not defined`);
    const pr = props.get(no);
    const e = E.get(no);
    if (!pr || e === undefined) missing.push(no);
    const g = G.get(no) ?? (e ?? STEEL_E) / (2 * (1 + (nu.get(no) ?? 0.3)));
    let { Iy, Iz, Ay, Az }: Omit<Props, "A" | "J"> = pr ?? { Iy: 1, Iz: 1 };
    let relI = rel.get(no)?.I;
    let relJ = rel.get(no)?.J;
    const b = beta.get(no) ?? 0;
    if (Math.abs((((b % 180) + 180) % 180) - 90) < 1e-6) {
      // BETA 90 / 270: the principal axes swap
      [Iy, Iz, Ay, Az] = [Iz, Iy, Az, Ay];
      const sw = (d?: boolean[]) => (d ? [d[0], d[2], d[1], d[3], d[5], d[4]] : d);
      relI = sw(relI);
      relJ = sw(relJ);
    } else if (b % 180 !== 0) warnings.add(`Member ${no}: BETA ${b}° not supported (taken as 0)`);
    return {
      i: jIx.get(i)!,
      j: jIx.get(j)!,
      E: e ?? STEEL_E,
      G: g,
      A: pr?.A ?? 1,
      Iy,
      Iz,
      J: Math.max(pr?.J ?? 0, 1e-6),
      ...(shear && Ay ? { Ay } : {}),
      ...(shear && Az ? { Az } : {}),
      ...(relI?.some(Boolean) ? { relI: relI as Dofs } : {}),
      ...(relJ?.some(Boolean) ? { relJ: relJ as Dofs } : {}),
    };
  });
  const mIx = new Map(memberNo.map((n, i) => [n, i]));
  const AX: Record<string, Vec3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

  const loadNo = cases.map((c) => c.no);
  /** the earlier cases a case repeats, with their factors */
  const repeats = cases.map((c, k) =>
    c.repeat.flatMap((no, i) => {
      if (i % 2) return [];
      const from = loadNo.indexOf(no);
      if (from >= 0 && from < k) return [{ from, f: c.repeat[i + 1] ?? 1 }];
      warnings.add(`Load ${c.no}: REPEAT LOAD ${no} not found before it`);
      return [];
    }),
  );
  const scaled = (l: FrameLoad, f: number): FrameLoad =>
    l.kind === "node"
      ? { ...l, F: l.F.map((v) => v * f) as Six }
      : l.kind === "point"
        ? { ...l, P: l.P * f }
        : { ...l, w1: l.w1 * f, w2: l.w2 * f };
  const frameCases: FrameCase[] = [];
  cases.forEach((c, n) => {
    const loads: FrameCase["loads"] = repeats[n].flatMap((r) => frameCases[r.from].loads.map((l) => scaled(l, r.f)));
    for (const l of c.loads) {
      const s = l.spec;
      const { L, F } = l;
      if (l.j) {
        const v = (k: string) => {
          const p = s.indexOf(k);
          return p >= 0 && isNum(s[p + 1]) ? Number(s[p + 1]) : 0;
        };
        const f = toOurs([v("FX") * F, v("FY") * F, v("FZ") * F]);
        const mm = toOurs([v("MX") * F * L, v("MY") * F * L, v("MZ") * F * L]);
        for (const id of l.j)
          if (jIx.has(id)) loads.push({ kind: "node", node: jIx.get(id)!, F: [...f, ...mm] as Six });
        continue;
      }
      const type = s[0];
      const dirTok = s[1] ?? "";
      const nums = s.slice(2).filter(isNum).map(Number);
      if (!["UNI", "CON", "TRAP", "LIN"].includes(type)) {
        warnings.add(`Member load ${type} not read`);
        continue;
      }
      for (const id of l.m ?? []) {
        const k = mIx.get(id);
        if (k === undefined) continue;
        const e = els[k];
        const a = nodes[e.i];
        const b = nodes[e.j];
        const ax = localAxes([a.x, a.y, a.z], [b.x, b.y, b.z]);
        const Lm = ax.L;
        let dir: Vec3;
        let factor = 1;
        const g = /^([GP]?)([XYZ])$/.exec(dirTok);
        if (!g) {
          warnings.add(`Member load direction ${dirTok} not read`);
          continue;
        }
        if (g[1]) {
          dir = toOurs(AX[g[2]]);
          // projected load: per unit length of the member's projection normal to the load
          if (g[1] === "P")
            factor = Math.sqrt(Math.max(0, 1 - (ax.ex[0] * dir[0] + ax.ex[1] * dir[1] + ax.ex[2] * dir[2]) ** 2));
        } else {
          const vertical = Math.abs(ax.ex[2]) > 0.999;
          // local axes as STAAD's (a vertical member's y and z are reversed here)
          dir = g[2] === "X" ? ax.ex : g[2] === "Y" ? ax.ey : ax.ez;
          if (vertical && g[2] !== "X" && !zUp) dir = [-dir[0], -dir[1], -dir[2]];
        }
        const w = (v: number) => (v * F * factor) / L;
        if (type === "CON") {
          const x = nums[1] !== undefined ? nums[1] * L : Lm / 2;
          loads.push({ kind: "point", el: k, x, P: nums[0] * F, dir });
        } else if (type === "UNI") {
          const [w1, d1 = 0, d2] = nums;
          loads.push({
            kind: "dist",
            el: k,
            x1: d1 * L,
            x2: d2 !== undefined ? d2 * L : Lm,
            w1: w(w1),
            w2: w(w1),
            dir,
          });
        } else {
          if (type === "LIN" && nums.length > 2) {
            warnings.add("LIN loads with a mid value are not read");
            continue;
          }
          const [w1, w2, d1 = 0, d2] = nums;
          loads.push({
            kind: "dist",
            el: k,
            x1: d1 * L,
            x2: d2 !== undefined ? d2 * L : Lm,
            w1: w(w1),
            w2: w(w2),
            dir,
          });
        }
      }
    }
    frameCases.push({ id: c.id, loads });
  });
  repeats.forEach((rs, n) => {
    for (const r of rs)
      for (const f of floors.filter((q) => q.case === r.from)) floors.push({ ...f, case: n, psf: f.psf * r.f });
  });
  const own: FrameLoad[][] = [];
  cases.forEach((c, n) => {
    const loads = repeats[n].flatMap((r) => own[r.from].map((l) => scaled(l, r.f)));
    for (const { dir, f, ids } of c.self)
      for (const id of ids ?? memberNo) {
        const k = mIx.get(id);
        if (k === undefined) continue;
        if (!dens.has(id)) warnings.add("SELFWEIGHT: members without a density have none");
        const w = (dens.get(id) ?? 0) * els[k].A * 12 * f;
        const [a, b] = [nodes[els[k].i], nodes[els[k].j]];
        const x2 = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        if (w) loads.push({ kind: "dist", el: k, x1: 0, x2, w1: w, w2: w, dir: toOurs(AX[dir]) });
      }
    own.push(loads);
  });
  const self = own.flatMap((loads, k) => (loads.length ? [{ case: k, loads }] : []));
  const combosOut = combos.map((c) => {
    const factors: Record<string, number> = {};
    for (let i = 0; i + 1 < c.pairs.length; i += 2) {
      const ci = loadNo.indexOf(c.pairs[i]);
      if (ci >= 0) factors[cases[ci].id] = (factors[cases[ci].id] ?? 0) + c.pairs[i + 1];
      else warnings.add(`Combination ${c.no}: load ${c.pairs[i]} not found`);
    }
    return { label: `${c.no} ${c.label}`, factors };
  });
  if (!els.length) throw new Error("No members found in the STAAD file");
  if (!frameCases.length) warnings.add("No load cases found");
  return {
    title: title || "STAAD.Pro model",
    model: {
      nodes,
      els,
      cases: frameCases,
      info: memberNo.map((n) => ({ mark: `M${n}`, role: "member", ...bare(n) })),
    },
    combos: combosOut,
    loadNo,
    comboNo: combos.map((c) => c.no),
    jointNo,
    memberNo,
    sections: memberNo.map((n) => secs.get(n) ?? { name: "no section" }),
    caseTypes: cases.map((c) => c.type),
    floors,
    self,
    missing,
    warnings: [...warnings],
  };
}

/** Read a STAAD.Pro input file and solve it with the HouseCalc frame solver. */
export function readStaad(text: string): StaadModel {
  const f = parseStaad(text);
  if (f.missing.length) throw new Error(`Members without a section or E: ${f.missing.slice(0, 12).join(", ")}`);
  const warnings = [...f.warnings];
  if (f.floors.length) warnings.push("Floor loads are not in this solution (File → Import puts them on the beams)");
  for (const s of f.self) f.model.cases[s.case].loads.push(...s.loads);
  const sol = solveFrame(f.model.nodes, f.model.els, f.model.cases);
  const translational = sol.auto.filter((a) => a.dof < 3);
  if (translational.length)
    warnings.push(
      `Unstable: ${translational.length} translation(s) without stiffness restrained (joints ${[...new Set(translational.map((a) => f.jointNo[a.node]))].slice(0, 10).join(", ")})`,
    );
  return { ...f, sol, warnings };
}
