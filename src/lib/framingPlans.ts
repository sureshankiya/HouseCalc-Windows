/**
 * Framing plans drawn from the members placed in the 3D model, in the engineer's sheet style (S-1
 * foundation plan, S-2 wall layout plan, S-3 roof framing plan): grid lines with bubbles, tick-mark
 * dimension strings, member tags, repetitive members at their spacing with a span arrow and callout,
 * shear walls filled with a tag, north arrow, circled view title with the scale. Per sheet a schedule
 * and notes; dxf.ts puts them, with the title block, on the ARCH D sheet.
 *
 * Sheets, bottom up: FOUNDATION PLAN (footings, the lowest level's posts and raised-floor framing),
 * then per level a WALL LAYOUT PLAN (walls, shear walls, posts standing on it) and the FRAMING PLAN of
 * the level above (beams, joists, rafters, trusses on it; walls and posts below dashed).
 */
import { fmtFtIn } from "@/engine/core/fmt";
import { steelShape } from "@/engine/data/steel";
import type { MemberSpec, Project, ProjectDesign } from "@/engine/project";
import type { DxfNotes, DxfTable, Pen } from "./dxf";
import { buildModel3D, dressed, sizeTag, woodSection, type ModelWall } from "./model3d";
import { locations, type P2 } from "./modelEdit";

type Loc = { m: MemberSpec; k: number; a: P2; b: P2; z: number };

export interface PlanSheet {
  key: string;
  kind: "foundation" | "walls" | "framing";
  /** sheet and view title, e.g. "ROOF FRAMING PLAN" */
  title: string;
  items: Loc[];
  /** the level below, dashed (posts and walls under a framing plan) */
  below: Loc[];
  /** lateral model wall lines and shear wall segments on this level, and below it */
  walls: ModelWall[];
  shear: ModelWall[];
  belowWalls: ModelWall[];
  grids: { name: string; a: P2; b: P2 }[];
  schedule: DxfTable;
  notes: DxfNotes;
  /** marks drawn on the sheet that do not pass the calculations */
  failing: string[];
}

const FOUNDATION = new Set<string>(["footing", "retainingWall", "holdownFooting"]);
const STANDING = new Set<string>(["wall", "shearWall", "post", "steelColumn", "masonryWall", "cfsWall"]);
const POSTS = new Set<string>(["post", "steelColumn"]);
const AREAS = new Set<string>(["joist", "ijoist", "ceilingJoist", "rafter", "truss", "woodTruss", "steelTruss"]);
const ROOF = new Set<string>(["rafter", "truss", "woodTruss", "steelTruss"]);
/** lateral model walls carry no stud size */
const LATERAL_T = 5.5 / 12;

const levelName = (s: string) =>
  s
    .replace(/\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

function describe(m: MemberSpec): string {
  switch (m.kind) {
    case "footing":
      return m.type === "pad" ? "PAD FOOTING" : "CONT. FOOTING";
    case "holdownFooting":
      return "SHEAR WALL FOOTING";
    case "beam":
      return m.role === "header" ? "HEADER" : m.role === "ridge" ? "RIDGE BEAM" : "BEAM";
    case "joist":
      return "FLOOR JOISTS";
    case "ijoist":
      return "I-JOISTS";
    case "ceilingJoist":
      return "CEILING JOISTS";
    case "rafter":
      return "RAFTERS";
    case "truss":
    case "woodTruss":
    case "steelTruss":
      return "TRUSSES";
    case "wall":
      return "STUD WALL";
    case "shearWall":
      return "SHEAR WALL";
    case "post":
      return "POST";
    case "steelColumn":
      return "STEEL COLUMN";
    case "steelBeam":
      return "STEEL BEAM";
    case "masonryWall":
      return m.material === "cmu" ? "CMU WALL" : "CONCRETE WALL";
    case "retainingWall":
      return "RETAINING WALL";
    default:
      return m.kind.replace(/([A-Z])/g, " $1").toUpperCase();
  }
}

const upper = (s: string) => s.replace(/ o\.c\./g, " O.C.").toUpperCase();

/** size as scheduled: footings as width x length x depth, the others as tagged */
function sizeText(m: MemberSpec): string {
  if (m.kind === "holdownFooting") return `${fmtFtIn(m.B)} W X ${m.h}" D`;
  if (m.kind !== "footing") return upper(sizeTag(m));
  return m.type === "pad" ? `${fmtFtIn(m.B)} X ${fmtFtIn(m.L ?? m.B)} X ${m.h}" D` : `${fmtFtIn(m.B)} W X ${m.h}" D`;
}

/** rows alike but for the mark (description, size, remarks) as one row: the marks listed, quantities added */
function mergeRows(rows: string[][]): string[][] {
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const key = [r[1], r[2], r[4]].join("|");
    const o = out.get(key);
    if (o) {
      o[0] = `${o[0]}, ${r[0]}`;
      o[3] = String(Number(o[3]) + Number(r[3]));
    } else out.set(key, [...r]);
  }
  return [...out.values()];
}

/** what the design callout adds to the size (after its first comma): rebar, stud length, span ... */
function remarks(m: MemberSpec, callout?: string): string {
  const rest = callout?.split(", ").slice(1).join(", ");
  if (rest) return upper(rest);
  if (m.kind === "footing" && m.rebar)
    return `${m.rebar.count ? `(${m.rebar.count}) ` : ""}${m.rebar.size}${m.rebar.spacing ? ` @ ${m.rebar.spacing}" O.C.` : ""}`.toUpperCase();
  return "-";
}

/** the plan sheets of the project, bottom up; none when nothing is placed on plan */
export function planSheets(p: Project, d?: ProjectDesign): PlanSheet[] {
  const model = buildModel3D(p, d);
  if (!model) return [];
  // shortcut: several structures are drawn level by level in structure order, on shared sheets per level index
  const levels = p.structures.flatMap((st) => [...st.levels].sort((a, b) => a.number - b.number));
  if (!levels.length) return [];
  const idx = new Map(levels.map((l, i) => [l.id, i]));
  const n = levels.length;
  const locs: Loc[] = locations(p).map((l) => ({ m: l.m, k: l.k, a: l.a, b: l.b, z: l.z }));

  // lateral wall lines to the level whose datum is nearest their base (else by story order)
  const zs = [...new Set(model.lines.map((w) => w.z0))].sort((a, b) => a - b);
  const levelOfZ = (z: number) => {
    if (model.datums.length) {
      const near = [...model.datums].sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z))[0];
      return idx.get(near.id) ?? 0;
    }
    return Math.min(n - 1, Math.max(0, zs.indexOf(z)));
  };

  const fnd: Loc[] = [];
  const walls: Loc[][] = levels.map(() => []);
  const framing: Loc[][] = levels.map(() => []);
  for (const l of locs) {
    const i = idx.get(l.m.levelId) ?? 0;
    if (FOUNDATION.has(l.m.kind) || (l.m.kind === "masonryWall" && i === 0)) fnd.push(l);
    // crawl-space posts (base below the first floor): foundation plan only
    else if (POSTS.has(l.m.kind) && i === 0 && l.z < 0) fnd.push(l);
    else if (STANDING.has(l.m.kind)) {
      walls[i].push(l);
      if (i === 0 && POSTS.has(l.m.kind)) fnd.push(l);
    }
    // headers on the framing plan of the floor or roof they carry (walls of their story drawn below it)
    else if (l.m.kind === "beam" && l.m.role === "header") framing[Math.min(i + 1, n - 1)].push(l);
    // a framed first floor (over a crawl space): its own framing plan
    else if (i === 0 && (AREAS.has(l.m.kind) || l.m.kind === "beam" || l.m.kind === "steelBeam")) framing[0].push(l);
    else if (i === 0) fnd.push(l);
    else framing[i].push(l);
  }
  const latLines = levels.map((_, i) => model.lines.filter((w) => levelOfZ(w.z0) === i));
  const latShear = levels.map((_, i) => model.shearWalls.filter((w) => levelOfZ(w.z0) === i));

  const grids = model.grids.map((g) => ({ name: g.name, a: g.a as P2, b: g.b as P2 }));
  const check = (id: string) => {
    const o = d?.outcomes.get(id);
    return { fail: !!o && (!!o.error || (!!o.result && !o.result.pass)), callout: o?.result?.callout };
  };
  const levelsWithWalls = walls.filter((w, i) => w.length || latLines[i].length).length;
  const crit = p.criteria;

  const sheets: PlanSheet[] = [];
  const add = (
    key: string,
    kind: PlanSheet["kind"],
    title: string,
    items: Loc[],
    o: { below?: Loc[]; walls?: ModelWall[]; shear?: ModelWall[]; belowWalls?: ModelWall[] } = {},
  ) => {
    const shear = o.shear ?? [];
    if (!items.length && !(o.walls?.length || shear.length)) return;
    // schedule: one row per mark, in the order first drawn
    const rows = new Map<string, string[]>();
    const failing = new Set<string>();
    for (const l of items) {
      const r = rows.get(l.m.id);
      if (r) {
        r[3] = String(Number(r[3]) + 1);
        continue;
      }
      const c = check(l.m.id);
      if (c.fail) failing.add(l.m.mark);
      rows.set(l.m.id, [l.m.mark, describe(l.m), sizeText(l.m), "1", remarks(l.m, c.callout)]);
    }
    for (const w of shear) {
      const m = p.members.find((x) => x.id === w.memberId);
      if (!m || rows.has(m.id)) continue;
      const c = check(m.id);
      if (c.fail) failing.add(m.mark);
      rows.set(m.id, [m.mark, "SHEAR WALL", sizeText(m), "1", remarks(m, c.callout)]);
    }
    const head = [
      "TYPE MARK",
      "DESCRIPTION",
      "SIZE",
      "QTY",
      kind === "foundation" ? "REINFORCEMENT / REMARKS" : "REMARKS",
    ];
    const scheduleTitle =
      kind === "foundation" ? "FOUNDATION SCHEDULE" : kind === "walls" ? "WALL SCHEDULE" : "FRAMING SCHEDULE";
    const lines = notesFor(
      kind,
      items,
      shear.length > 0,
      crit,
      items.some((l) => ROOF.has(l.m.kind)),
    );
    if (failing.size)
      lines.unshift(
        `NOT FOR CONSTRUCTION: ${[...failing].join(", ")} DO NOT PASS THE CALCULATIONS. REVISE THE MEMBERS AND REISSUE THIS SHEET.`,
      );
    sheets.push({
      key,
      kind,
      title,
      items,
      below: o.below ?? [],
      walls: o.walls ?? [],
      shear,
      belowWalls: o.belowWalls ?? [],
      grids,
      schedule: { title: scheduleTitle, head, rows: mergeRows([...rows.values()]) },
      notes: {
        title: kind === "foundation" ? "FOUNDATION NOTES" : kind === "walls" ? "WALL FRAMING NOTES" : "FRAMING NOTES",
        lines,
      },
      failing: [...failing],
    });
  };

  add("foundation", "foundation", "FOUNDATION PLAN", fnd);
  levels.forEach((lv, i) => {
    const name = levelName(lv.name);
    if (i === 0) add(`framing:${lv.id}`, "framing", `${name} FRAMING PLAN`, framing[0], { below: fnd });
    if (i > 0) {
      const roof = i === n - 1 || framing[i].some((l) => ROOF.has(l.m.kind));
      add(`framing:${lv.id}`, "framing", roof ? "ROOF FRAMING PLAN" : `${name} FRAMING PLAN`, framing[i], {
        below: walls[i - 1],
        belowWalls: [...latLines[i - 1], ...latShear[i - 1]],
      });
    }
    // the lowest level's posts alone are on the foundation plan
    const own = walls[i];
    if (i === 0 && !latLines[0].length && own.every((l) => POSTS.has(l.m.kind))) return;
    add(`walls:${lv.id}`, "walls", levelsWithWalls > 1 ? `${name} WALL LAYOUT PLAN` : "WALL LAYOUT PLAN", own, {
      walls: latLines[i],
      shear: latShear[i],
    });
  });
  return sheets;
}

function notesFor(
  kind: PlanSheet["kind"],
  items: Loc[],
  lateralShear: boolean,
  c: Project["criteria"],
  roof: boolean,
): string[] {
  const has = (k: string) => items.some((l) => l.m.kind === k);
  const common = [
    "VERIFY ALL EXISTING CONDITIONS AND DIMENSIONS PRIOR TO CONSTRUCTION. NOTIFY THE ENGINEER OF ANY DISCREPANCY.",
    "MEMBERS TAGGED WITH THE SAME MARK ARE TYPICAL; SEE SCHEDULE FOR SIZE AND THE CALCULATIONS FOR DESIGN.",
  ];
  if (kind === "foundation")
    return [
      ...common,
      `ALL FOOTINGS SHALL BEAR ON UNDISTURBED NATIVE SOIL OR ENGINEERED FILL COMPACTED TO ${(c.soil.compaction || "90% RELATIVE COMPACTION (ASTM D1557)").toUpperCase()}.`,
      `ALLOWABLE SOIL BEARING PRESSURE: ${c.soil.bearing} PSF${c.soil.source ? ` (${c.soil.source.toUpperCase()})` : ""}.`,
      `CONCRETE: f'c = ${c.concrete.fc} PSI AT 28 DAYS.`,
      `REINFORCING STEEL: ASTM A615 GRADE ${Math.round(c.concrete.fy / 1000)}.`,
      `PROVIDE ${c.concrete.cover}" CLEAR COVER TO REINFORCEMENT IN CONCRETE CAST AGAINST EARTH.`,
      c.soil.frostDepth
        ? `BOTTOM OF EXTERIOR FOOTINGS NOT LESS THAN ${c.soil.frostDepth}" BELOW FINISHED GRADE (FROST DEPTH).`
        : 'BOTTOM OF EXTERIOR FOOTINGS NOT LESS THAN 12" BELOW UNDISTURBED GRADE U.N.O.',
      ...(items.some((l) => POSTS.has(l.m.kind))
        ? ["POSTS ON FOOTINGS: POST BASE CONNECTOR PER HARDWARE SCHEDULE, CENTERED ON THE FOOTING U.N.O."]
        : []),
    ];
  if (kind === "walls")
    return [
      ...common,
      'STUD SIZE, GRADE AND SPACING PER WALL SCHEDULE. DOUBLE TOP PLATE AT ALL BEARING WALLS, SPLICES STAGGERED 48" MIN.',
      "PRESSURE-TREATED BOTTOM PLATE WHERE IN CONTACT WITH CONCRETE.",
      ...(has("shearWall") || lateralShear
        ? [
            "SHEAR WALLS (FILLED, TAGGED) PER SHEAR WALL SCHEDULE: SHEATHING, EDGE NAILING, HOLD-DOWNS AND SILL ANCHORAGE.",
          ]
        : []),
      ...(has("post") ? ["POSTS: FULL BEARING TOP AND BOTTOM, CONNECTOR PER HARDWARE SCHEDULE."] : []),
      "FIELD-VERIFY WALL HEIGHT AND LENGTH AGAINST THE AS-BUILT CONDITION; NOTIFY THE ENGINEER IF DIFFERENT.",
    ];
  return [
    ...common,
    "SPAN ARROWS SHOW THE SPAN DIRECTION OF REPETITIVE MEMBERS; MEMBERS AT THE SPACING CALLED OUT.",
    "PROVIDE SOLID BLOCKING AT ALL BEARING POINTS AND OVER BEAMS AND WALLS BELOW.",
    "BEAMS AND HEADERS: FULL BEARING ON POSTS OR STUDS BELOW; CONNECTORS PER HARDWARE SCHEDULE.",
    ...(roof ? ["PROVIDE HURRICANE TIES AT EACH RAFTER / TRUSS-TO-WALL CONNECTION PER HARDWARE SCHEDULE."] : []),
    ...(items.some((l) => l.m.kind === "truss" || l.m.kind === "woodTruss")
      ? [
          "TRUSSES DESIGNED BY THE MANUFACTURER; SUBMIT SIGNED TRUSS CALCULATIONS AND LAYOUT TO THE ENGINEER FOR REVIEW.",
        ]
      : []),
    "NOTCHING OR DRILLING OF STRUCTURAL MEMBERS IS NOT PERMITTED UNLESS APPROVED BY THE ENGINEER.",
  ];
}

/* ---------------------------------------------------------------- drawing */

/** standard architectural scales, paper inches per foot, largest first (none above 1/4" as on the issued sheets) */
const SCALES: Array<[number, string]> = [
  [0.25, '1/4" = 1\'-0"'],
  [0.1875, '3/16" = 1\'-0"'],
  [0.125, '1/8" = 1\'-0"'],
  [0.09375, '3/32" = 1\'-0"'],
  [0.0625, '1/16" = 1\'-0"'],
  [0.03125, '1/32" = 1\'-0"'],
];
const TW = 0.8; // advance per character, × text height
const tw = (s: string, h: number) => s.length * TW * h;
/** plotted text heights, in: tags and labels 3/32", dimensions 1/8" */
const TAG_H = 3 / 32;
const DIM_H = 1 / 8;
/** members tagged beside their length, on the side away from the plan centre */
const SIDE_TAGGED = (l: Loc) =>
  (l.m.kind === "footing" && l.m.type === "strip") ||
  ["holdownFooting", "masonryWall", "retainingWall", "wall", "cfsWall", "shearWall"].includes(l.m.kind);
/** half width and half height of a tag, in */
const tagSize = (text: string, shape: "box" | "hex"): P2 => [
  tw(text, TAG_H) / 2 + 0.06 + (shape === "hex" ? 0.08 : 0),
  0.1,
];
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const len = (v: P2) => Math.hypot(v[0], v[1]);

/** plan extents of what the sheet draws, ft */
function extents(s: PlanSheet): [number, number, number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  const pt = (x: number, y: number) => (xs.push(x), ys.push(y));
  for (const l of [...s.items, ...s.below]) {
    if (l.m.kind === "footing" && l.m.type === "pad") {
      const B = l.m.B / 2;
      const L = (l.m.L ?? l.m.B) / 2;
      pt(l.a[0] - B, l.a[1] - L);
      pt(l.a[0] + B, l.a[1] + L);
    } else {
      pt(...l.a);
      pt(...l.b);
    }
  }
  for (const w of [...s.walls, ...s.shear, ...s.belowWalls]) {
    pt(w.x0, w.y0);
    pt(w.dir === "X" ? w.x0 + w.length : w.x0, w.dir === "Y" ? w.y0 + w.length : w.y0);
  }
  if (!xs.length)
    for (const g of s.grids) {
      pt(...g.a);
      pt(...g.b);
    }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Draws the plan of a sheet into the paper area (inches), at the largest standard scale that fits with
 * its grid bubbles and dimension strings. Returns the scale used.
 */
export function drawPlan(w: Pen, s: PlanSheet, area: { x0: number; y0: number; x1: number; y1: number }): string {
  const [ex0, ey0, ex1, ey1] = extents(s);
  const vert = s.grids.filter((g) => Math.abs(g.a[0] - g.b[0]) < 1e-6);
  const horiz = s.grids.filter((g) => Math.abs(g.a[1] - g.b[1]) < 1e-6);
  const gx = [...new Set(vert.map((g) => g.a[0]))].sort((a, b) => a - b);
  const gy = [...new Set(horiz.map((g) => g.a[1]))].sort((a, b) => a - b);
  // content incl. the grid lines it is set out on
  const x0 = Math.min(ex0, ...gx);
  const x1 = Math.max(ex1, ...gx);
  const y0 = Math.min(ey0, ...gy);
  const y1 = Math.max(ey1, ...gy);
  const rowsX = gx.length > 2 ? 2 : 1;
  const rowsY = gy.length > 2 ? 2 : 1;
  const DIM = 0.4;
  const BUB = 0.22;
  // the first dimension string clears the tags beside the walls
  const tags = [
    ...s.items.filter(SIDE_TAGGED).map((l) => tagSize(l.m.mark, l.m.kind === "shearWall" ? "hex" : "box")[0]),
    ...s.shear.map((l) => tagSize(l.label, "hex")[0]),
  ];
  const D0 = tags.length ? Math.max(...tags) + 0.6 : 0.35;
  const mTop = D0 + rowsX * DIM + (vert.length ? 0.35 + 2 * BUB : 0);
  const mLeft = D0 + rowsY * DIM + (horiz.length ? 0.35 + 2 * BUB : 0);
  const mBottom = D0 + 0.7;
  const mRight = 0.6;
  const aw = area.x1 - area.x0 - mLeft - mRight - 1.2; // north arrow
  const ah = area.y1 - area.y0 - mTop - mBottom;
  const W = Math.max(x1 - x0, 1);
  const Hh = Math.max(y1 - y0, 1);
  const [k, label] = SCALES.find(([f]) => W * f <= aw && Hh * f <= ah) ?? SCALES[SCALES.length - 1];
  // centred in the area
  const cx = area.x0 + 1.2 + mLeft + (aw - W * k) / 2;
  const cy = area.y0 + mBottom + (ah - Hh * k) / 2;
  const P = (x: number, y: number): P2 => [cx + (x - x0) * k, cy + (y - y0) * k];
  const [px0, py0] = P(x0, y0);
  const [px1, py1] = P(x1, y1);
  const mid: P2 = [(x0 + x1) / 2, (y0 + y1) / 2];

  // grid lines, bubbles at the top (numbers) and left (letters)
  const G = "S-GRID";
  const S = "S-ANNO-SYMB";
  const topBub = py1 + D0 + (rowsX - 1) * DIM + 0.35 + BUB;
  const leftBub = px0 - (D0 + (rowsY - 1) * DIM + 0.35 + BUB);
  for (const g of vert) {
    const [x] = P(g.a[0], 0);
    w.line(G, x, py0 - 0.3, x, topBub - BUB);
    w.circle(S, x, topBub, BUB);
    w.text(S, x, topBub, 0.15, g.name, { center: true, style: "HC-TITLE" });
  }
  for (const g of horiz) {
    const [, y] = P(0, g.a[1]);
    w.line(G, px1 + 0.3, y, leftBub + BUB, y);
    w.circle(S, leftBub, y, BUB);
    w.text(S, leftBub, y, 0.15, g.name, { center: true, style: "HC-TITLE" });
  }

  // dimension strings: bays between grids and overall; the plan extents where there are no grids
  const D = "S-ANNO-DIMS";
  const tick = (x: number, y: number) =>
    w.pline(
      D,
      [
        [x - 0.05, y - 0.05],
        [x + 0.05, y + 0.05],
      ],
      0.015,
    );
  const hdim = (xs: number[], yd: number, ext?: number) => {
    const ps = xs.map((x) => P(x, 0)[0]);
    w.line(D, ps[0] - 0.08, yd, ps[ps.length - 1] + 0.08, yd);
    ps.forEach((x) => {
      tick(x, yd);
      if (ext !== undefined) w.line(D, x, ext + 0.06, x, yd + 0.06);
    });
    for (let i = 1; i < xs.length; i++)
      w.text(D, (ps[i - 1] + ps[i]) / 2, yd + 0.05, DIM_H, fmtFtIn(xs[i] - xs[i - 1]), { ha: 1 });
  };
  const vdim = (ys: number[], xd: number, ext?: number) => {
    const ps = ys.map((y) => P(0, y)[1]);
    w.line(D, xd, ps[0] - 0.08, xd, ps[ps.length - 1] + 0.08);
    ps.forEach((y) => {
      tick(xd, y);
      if (ext !== undefined) w.line(D, ext - 0.06, y, xd - 0.06, y);
    });
    for (let i = 1; i < ys.length; i++)
      w.text(D, xd - 0.05, (ps[i - 1] + ps[i]) / 2, DIM_H, fmtFtIn(ys[i] - ys[i - 1]), { ha: 1, rot: 90 });
  };
  if (gx.length > 1) {
    hdim(gx, py1 + D0);
    if (gx.length > 2) hdim([gx[0], gx[gx.length - 1]], py1 + D0 + DIM);
  } else hdim([ex0, ex1], py1 + D0, P(0, ey1)[1]);
  if (gy.length > 1) {
    vdim(gy, px0 - D0);
    if (gy.length > 2) vdim([gy[0], gy[gy.length - 1]], px0 - D0 - DIM);
  } else vdim([ey0, ey1], px0 - D0, P(ex0, 0)[0]);

  // members
  for (const l of s.belowWalls) drawLateral(w, l, P, mid, true);
  for (const l of s.below) drawMember(w, l, P, k, mid, true);
  for (const l of s.walls) drawLateral(w, l, P, mid, false);
  for (const l of s.shear) drawLateral(w, l, P, mid, false);
  // areas first so beams, posts and tags draw over the repetitive members
  const order = [...s.items].sort((a, b) => Number(AREAS.has(b.m.kind)) - Number(AREAS.has(a.m.kind)));
  for (const l of order) drawMember(w, l, P, k, mid, false);

  // north arrow (plan north = +Y) at the top left of the area
  const na: P2 = [area.x0 + 0.6, area.y1 - 0.7];
  w.circle(S, na[0], na[1], 0.3);
  w.solid(S, [
    [na[0], na[1] + 0.42],
    [na[0] - 0.09, na[1] - 0.2],
    [na[0], na[1] - 0.1],
  ]);
  w.line(S, na[0], na[1] + 0.42, na[0] + 0.09, na[1] - 0.2);
  w.line(S, na[0] + 0.09, na[1] - 0.2, na[0], na[1] - 0.1);
  w.text(S, na[0], na[1] + 0.58, 0.14, "N", { center: true, style: "HC-TITLE" });

  // view title: circled number, title over the line, scale under it
  const ty = py0 - D0 - 0.35;
  const title = `PROPOSED ${s.title}`;
  w.circle(S, px0 + 0.2, ty, 0.17);
  w.text(S, px0 + 0.2, ty, 0.13, "1", { center: true, style: "HC-TITLE" });
  w.text(S, px0 + 0.47, ty + 0.05, 0.16, title, { style: "HC-TITLE" });
  w.line(S, px0 + 0.37, ty, px0 + 0.5 + tw(title, 0.16), ty);
  w.text(S, px0 + 0.47, ty - 0.18, 0.1, `SCALE: ${label}`, { style: "HC-TITLE" });
  return label;
}

type Map2 = (x: number, y: number) => P2;

/** two lines t apart along a → b (ft), closed at the ends and at each gap [s0, s1] along it; filled: solid */
function band(w: Pen, layer: string, P: Map2, a: P2, b: P2, t: number, gaps: [number, number][] = [], fill = false) {
  const L = len(sub(b, a));
  if (L < 1e-6) return;
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const n: P2 = [-u[1] * (t / 2), u[0] * (t / 2)];
  const at = (s: number, side: number): P2 => P(a[0] + u[0] * s + n[0] * side, a[1] + u[1] * s + n[1] * side);
  const solidParts: [number, number][] = [];
  let s0 = 0;
  for (const [g0, g1] of [...gaps].sort((p, q) => p[0] - q[0])) {
    if (g0 > s0) solidParts.push([s0, Math.min(g0, L)]);
    s0 = Math.max(s0, g1);
  }
  if (s0 < L) solidParts.push([s0, L]);
  for (const [p0, p1] of solidParts) {
    const q = [at(p0, -1), at(p1, -1), at(p1, 1), at(p0, 1)];
    if (fill) w.solid(layer, q);
    w.line(layer, ...q[0], ...q[1]);
    w.line(layer, ...q[3], ...q[2]);
    w.line(layer, ...q[0], ...q[3]);
    w.line(layer, ...q[1], ...q[2]);
  }
  // a thin line across each opening (sash / door leaf)
  for (const [g0, g1] of gaps) if (!fill) w.line("S-WALL-PATT", ...at(g0, 0), ...at(g1, 0));
}

/** a tag: text in a box (walls, footings) or a hexagon (shear walls) centred at `at` */
function tag(w: Pen, at: P2, text: string, shape: "box" | "hex") {
  const S = "S-ANNO-SYMB";
  const [hw, hh] = tagSize(text, shape);
  if (shape === "box") w.rect(S, at[0] - hw, at[1] - hh, at[0] + hw, at[1] + hh);
  else {
    const q: P2[] = [
      [at[0] - hw, at[1]],
      [at[0] - hw + 0.08, at[1] + hh],
      [at[0] + hw - 0.08, at[1] + hh],
      [at[0] + hw, at[1]],
      [at[0] + hw - 0.08, at[1] - hh],
      [at[0] - hw + 0.08, at[1] - hh],
    ];
    q.forEach((p, i) => w.line(S, ...p, ...q[(i + 1) % q.length]));
  }
  w.text("S-ANNO-TEXT", at[0], at[1], TAG_H, text, { center: true });
}

/** text along a → b (paper), above it, reading left to right or bottom to top */
function along(w: Pen, a: P2, b: P2, text: string, h: number, off: number) {
  let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  if (ang > 90.01) ang -= 180;
  if (ang <= -89.99) ang += 180;
  const r = (ang * Math.PI) / 180;
  const m: P2 = [(a[0] + b[0]) / 2 - Math.sin(r) * off, (a[1] + b[1]) / 2 + Math.cos(r) * off];
  w.text("S-ANNO-TEXT", m[0], m[1], h, text, { ha: 1, rot: ang || undefined });
}

/**
 * a tag beside the middle of a → b (ft) on the side away from the plan centre `mid`, `gap` paper inches
 * clear of the member's centre line; leader: a line from the member to the tag
 */
function tagBeside(
  w: Pen,
  P: Map2,
  a: P2,
  b: P2,
  mid: P2,
  gap: number,
  text: string,
  shape: "box" | "hex",
  leader = false,
) {
  const c: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const L = len(sub(b, a));
  let n: P2 = L > 1e-6 ? [-(b[1] - a[1]) / L, (b[0] - a[0]) / L] : [Math.SQRT1_2, -Math.SQRT1_2];
  const side = (c[0] - mid[0]) * n[0] + (c[1] - mid[1]) * n[1] >= 0 ? 1 : -1;
  n = [n[0] * side, n[1] * side];
  const [hw, hh] = tagSize(text, shape);
  const reach = Math.abs(n[0]) * hw + Math.abs(n[1]) * hh;
  const from = P(...c);
  const at: P2 = [from[0] + n[0] * (gap + reach), from[1] + n[1] * (gap + reach)];
  if (leader) w.line("S-ANNO-SYMB", ...from, at[0] - n[0] * reach, at[1] - n[1] * reach);
  tag(w, at, text, shape);
}

function drawLateral(w: Pen, l: ModelWall, P: Map2, mid: P2, hidden: boolean) {
  const a: P2 = [l.x0, l.y0];
  const b: P2 = l.dir === "X" ? [l.x0 + l.length, l.y0] : [l.x0, l.y0 + l.length];
  const shear = !!l.memberId;
  const gaps = l.openings.map((o) => [o.x, o.x + o.w] as [number, number]);
  band(w, hidden ? "S-HIDN" : "S-WALL", P, a, b, LATERAL_T, hidden ? [] : gaps, shear && !hidden);
  if (shear && !hidden) tagBeside(w, P, a, b, mid, 0.3, l.label, "hex", true);
}

function drawMember(w: Pen, l: Loc, P: Map2, k: number, mid: P2, hidden: boolean) {
  const m = l.m;
  const L = hidden ? "S-HIDN" : undefined;
  const mark = m.mark;
  if (m.kind === "footing" || m.kind === "holdownFooting") {
    if (m.kind === "footing" && m.type === "pad") {
      const B = m.B / 2;
      const D = (m.L ?? m.B) / 2;
      const p0 = P(l.a[0] - B, l.a[1] - D);
      const p1 = P(l.a[0] + B, l.a[1] + D);
      w.rect(L ?? "S-FNDN", p0[0], p0[1], p1[0], p1[1]);
      if (!hidden) tag(w, [p1[0] + 0.05 + tagSize(mark, "box")[0], p0[1] - 0.16], mark, "box");
    } else {
      band(w, L ?? "S-FNDN", P, l.a, l.b, m.B);
      if (!hidden) tagBeside(w, P, l.a, l.b, mid, (m.B * k) / 2 + 0.1, mark, "box");
    }
    return;
  }
  if (m.kind === "masonryWall" || m.kind === "retainingWall") {
    const t = (m.kind === "masonryWall" ? m.t : m.stem.t) / 12;
    band(w, L ?? "S-WALL", P, l.a, l.b, t);
    if (!hidden) {
      // diagonal hatch along the wall
      const Lft = len(sub(l.b, l.a));
      const u: P2 = [(l.b[0] - l.a[0]) / Lft, (l.b[1] - l.a[1]) / Lft];
      const n: P2 = [-u[1], u[0]];
      const step = 0.08 / k;
      for (let s = step / 2; s + t < Lft; s += step) {
        const p = P(l.a[0] + u[0] * s - (n[0] * t) / 2, l.a[1] + u[1] * s - (n[1] * t) / 2);
        const q = P(l.a[0] + u[0] * (s + t) + (n[0] * t) / 2, l.a[1] + u[1] * (s + t) + (n[1] * t) / 2);
        w.line("S-WALL-PATT", ...p, ...q);
      }
      tagBeside(w, P, l.a, l.b, mid, (t * k) / 2 + 0.1, mark, "box");
    }
    return;
  }
  if (m.kind === "wall" || m.kind === "cfsWall" || m.kind === "shearWall") {
    const size = m.kind === "wall" ? m.size : m.kind === "shearWall" ? m.stud.size : "2x6";
    const t = (dressed(size)?.d ?? 5.5) / 12;
    const shear = m.kind === "shearWall";
    band(w, L ?? "S-WALL", P, l.a, l.b, t, [], shear && !hidden);
    if (!hidden) tagBeside(w, P, l.a, l.b, mid, (t * k) / 2 + (shear ? 0.3 : 0.1), mark, shear ? "hex" : "box", shear);
    return;
  }
  if (m.kind === "post" || m.kind === "steelColumn") {
    let b = 5.5;
    let d = 5.5;
    if (m.kind === "post") ({ b, d } = woodSection(m.material));
    else {
      try {
        const sh = steelShape(m.shape);
        [b, d] = [sh.bf, sh.d];
      } catch {
        /* unknown shape: nominal symbol */
      }
    }
    const hb = Math.max((b / 12) * k, 0.1) / 2;
    const hd = Math.max((d / 12) * k, 0.1) / 2;
    const [x, y] = P(...l.a);
    const layer = L ?? "S-COLS";
    w.rect(layer, x - hb, y - hd, x + hb, y + hd);
    if (m.kind === "steelColumn" && !hidden)
      w.solid(layer, [
        [x - hb, y - hd],
        [x + hb, y - hd],
        [x + hb, y + hd],
        [x - hb, y + hd],
      ]);
    else {
      w.line(layer, x - hb, y - hd, x + hb, y + hd);
      w.line(layer, x - hb, y + hd, x + hb, y - hd);
    }
    if (!hidden) w.text("S-ANNO-TEXT", x + hb + 0.05, y + hd + 0.04, TAG_H, mark);
    return;
  }
  if (AREAS.has(m.kind)) {
    drawArea(w, l, P, hidden);
    return;
  }
  // line members (beams, headers, ridges, ledgers) and anything else placed on plan
  const a = P(...l.a);
  const b = P(...l.b);
  if (len(sub(b, a)) < 1e-6) {
    w.circle(L ?? "S-BEAM", a[0], a[1], 0.05);
    if (!hidden) w.text("S-ANNO-TEXT", a[0] + 0.08, a[1] + 0.04, TAG_H, mark);
    return;
  }
  if (hidden) w.line("S-HIDN", ...a, ...b);
  else {
    w.pline("S-BEAM", [a, b], 0.035);
    along(w, a, b, `${mark}: ${upper(sizeTag(m))}`, TAG_H, 0.06);
  }
}

/** a framing area: outline, the members at their spacing, ridge / hips of a roof, span arrow with the callout */
function drawArea(w: Pen, l: Loc, P: Map2, hidden: boolean) {
  const m = l.m;
  const x0 = Math.min(l.a[0], l.b[0]);
  const x1 = Math.max(l.a[0], l.b[0]);
  const y0 = Math.min(l.a[1], l.b[1]);
  const y1 = Math.max(l.a[1], l.b[1]);
  const p0 = P(x0, y0);
  const p1 = P(x1, y1);
  const J = hidden ? "S-HIDN" : "S-JOIS";
  w.rect(J, p0[0], p0[1], p1[0], p1[1]);
  if (hidden) return;
  const dir = m.plan?.dir ?? (x1 - x0 <= y1 - y0 ? "X" : "Y");
  const spacing = ("spacing" in m && typeof m.spacing === "number" ? m.spacing : 24) / 12;
  // members run in the span direction, spaced across it
  const across = dir === "X" ? [y0, y1] : [x0, x1];
  let step = spacing;
  while ((across[1] - across[0]) / step > 300) step *= 2;
  for (let s = across[0] + step; s < across[1] - 1e-6; s += step)
    if (dir === "X") w.line(J, ...P(x0, s), ...P(x1, s));
    else w.line(J, ...P(s, y0), ...P(s, y1));
  // roof: ridge across the middle of the span; hips from the corners
  const rise = m.plan?.rise ?? 0;
  if (ROOF.has(m.kind) && rise > 0) {
    const R = "S-BEAM";
    if (dir === "X") {
      const xm = (x0 + x1) / 2;
      const half = (x1 - x0) / 2;
      const hip = m.plan?.roof === "hip";
      const ya = hip ? Math.min(y0 + half, (y0 + y1) / 2) : y0;
      const yb = hip ? Math.max(y1 - half, (y0 + y1) / 2) : y1;
      w.pline(R, [P(xm, ya), P(xm, yb)], 0.02);
      if (hip)
        for (const [cx, cy, ey] of [
          [x0, y0, ya],
          [x1, y0, ya],
          [x0, y1, yb],
          [x1, y1, yb],
        ])
          w.line(R, ...P(cx, cy), ...P(xm, ey));
    } else {
      const ym = (y0 + y1) / 2;
      const half = (y1 - y0) / 2;
      const hip = m.plan?.roof === "hip";
      const xa = hip ? Math.min(x0 + half, (x0 + x1) / 2) : x0;
      const xb = hip ? Math.max(x1 - half, (x0 + x1) / 2) : x1;
      w.pline(R, [P(xa, ym), P(xb, ym)], 0.02);
      if (hip)
        for (const [cx, cy, ex] of [
          [x0, y0, xa],
          [x0, y1, xa],
          [x1, y0, xb],
          [x1, y1, xb],
        ])
          w.line(R, ...P(cx, cy), ...P(ex, ym));
    }
  }
  // span arrow through the middle of the area, the callout along it
  const c: P2 = [(x0 + x1) / 2, (y0 + y1) / 2];
  // off the ridge: a quarter of the way across
  const cc: P2 = dir === "X" ? [c[0], y0 + (y1 - y0) * 0.35] : [x0 + (x1 - x0) * 0.35, c[1]];
  const a = dir === "X" ? P(x0, cc[1]) : P(cc[0], y0);
  const b = dir === "X" ? P(x1, cc[1]) : P(cc[0], y1);
  const A = "S-ANNO-SYMB";
  const u: P2 = dir === "X" ? [1, 0] : [0, 1];
  const ins = 0.08;
  const ea: P2 = [a[0] + u[0] * ins, a[1] + u[1] * ins];
  const eb: P2 = [b[0] - u[0] * ins, b[1] - u[1] * ins];
  w.line(A, ...ea, ...eb);
  const head = (p: P2, sgn: number) =>
    w.solid(A, [
      p,
      [p[0] + sgn * u[0] * 0.14 - u[1] * 0.045, p[1] + sgn * u[1] * 0.14 + u[0] * 0.045],
      [p[0] + sgn * u[0] * 0.14 + u[1] * 0.045, p[1] + sgn * u[1] * 0.14 - u[0] * 0.045],
    ]);
  head(ea, 1);
  head(eb, -1);
  along(w, ea, eb, `${m.mark}: ${upper(sizeTag(m))}`, TAG_H, 0.07);
}

/** the symbols used on the sheet, boxed under the notes (as the engineer's WALL LEGEND); returns the bottom y */
export function drawLegend(w: Pen, s: PlanSheet, x: number, y: number, width: number): number {
  const has = (...k: string[]) => s.items.some((l) => k.includes(l.m.kind));
  const S = "S-ANNO-SYMB";
  type Sym = (x0: number, yc: number) => void;
  const bandSym =
    (layer: string, fill = false, hatch = false): Sym =>
    (x0, yc) => {
      const q: P2[] = [
        [x0, yc - 0.05],
        [x0 + 0.7, yc - 0.05],
        [x0 + 0.7, yc + 0.05],
        [x0, yc + 0.05],
      ];
      if (fill) w.solid(layer, q);
      q.forEach((p, i) => w.line(layer, ...p, ...q[(i + 1) % 4]));
      if (hatch)
        for (let t = 0.05; t < 0.7; t += 0.08) w.line("S-WALL-PATT", x0 + t, yc - 0.05, x0 + t + 0.1, yc + 0.05);
    };
  const postSym: Sym = (x0, yc) => {
    w.rect("S-COLS", x0 + 0.3, yc - 0.06, x0 + 0.42, yc + 0.06);
    w.line("S-COLS", x0 + 0.3, yc - 0.06, x0 + 0.42, yc + 0.06);
    w.line("S-COLS", x0 + 0.3, yc + 0.06, x0 + 0.42, yc - 0.06);
  };
  const rows: [Sym, string][] = [];
  if (s.kind === "foundation") {
    if (s.items.some((l) => l.m.kind === "footing" && l.m.type === "pad"))
      rows.push([(x0, yc) => w.rect("S-FNDN", x0 + 0.2, yc - 0.08, x0 + 0.52, yc + 0.08), "PAD FOOTING, SEE SCHEDULE"]);
    if (s.items.some((l) => l.m.kind === "footing" && l.m.type === "strip"))
      rows.push([bandSym("S-FNDN"), "CONTINUOUS FOOTING, SEE SCHEDULE"]);
    if (has("masonryWall", "retainingWall")) rows.push([bandSym("S-WALL", false, true), "CMU / CONCRETE WALL"]);
    if (has("post", "steelColumn")) rows.push([postSym, "POST / COLUMN ABOVE ON FOOTING"]);
  } else if (s.kind === "walls") {
    if (has("shearWall") || s.shear.length) rows.push([bandSym("S-WALL", true), "SHEAR WALL, SEE SHEAR WALL SCHEDULE"]);
    if (has("wall", "cfsWall") || s.walls.length) rows.push([bandSym("S-WALL"), "STUD WALL, SEE WALL SCHEDULE"]);
    if (has("post")) rows.push([postSym, "WOOD POST"]);
  } else {
    if (has("beam", "steelBeam", "ledger", "lintel"))
      rows.push([
        (x0, yc) =>
          w.pline(
            "S-BEAM",
            [
              [x0, yc],
              [x0 + 0.7, yc],
            ],
            0.035,
          ),
        "BEAM / HEADER, MARK: SIZE",
      ]);
    if (s.items.some((l) => AREAS.has(l.m.kind)))
      rows.push([
        (x0, yc) => {
          w.line(S, x0, yc, x0 + 0.7, yc);
          w.solid(S, [
            [x0, yc],
            [x0 + 0.12, yc + 0.04],
            [x0 + 0.12, yc - 0.04],
          ]);
          w.solid(S, [
            [x0 + 0.7, yc],
            [x0 + 0.58, yc + 0.04],
            [x0 + 0.58, yc - 0.04],
          ]);
        },
        "SPAN OF REPETITIVE MEMBERS, MARK: SIZE @ SPACING",
      ]);
    if (s.below.length || s.belowWalls.length) rows.push([bandSym("S-HIDN"), "WALL / POST BELOW"]);
  }
  if (!rows.length) return y;
  const top = y;
  w.text("S-ANNO-TTLB", x + 0.1, top - 0.22, 0.125, "LEGEND");
  let yy = top - 0.5;
  for (const [sym, text] of rows) {
    sym(x + 0.15, yy);
    w.text("S-ANNO-NOTE", x + 1.05, yy - 0.045, TAG_H, text);
    yy -= 0.3;
  }
  w.rect("S-ANNO-NOTE", x, yy + 0.08, x + width, top);
  return yy + 0.08;
}
