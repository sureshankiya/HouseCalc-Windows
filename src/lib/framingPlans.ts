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
import { maxOf, minOf } from "./extent";
import { fmtInFraction } from "@/engine/core/fmt";
import { steelShape } from "@/engine/data/steel";
import { flight } from "@/engine/members/stair";
import type { AnyResult, MemberSpec, Project, ProjectDesign } from "@/engine/project";
import { up } from "./detailKit";
import type { DxfNotes, DxfTable, Pen } from "./dxf";
import { AREAS, BEAMS, FLOORS, isTruss, ON_GRADE, POSTS, ROOF, STANDING } from "./kinds";
import { areaBox, areaCorners, buildModel3D, dressed, sizeTag, woodSection, type ModelWall } from "./model3d";
import { inArea, locations, type P2 } from "./modelEdit";
import { placeTags, Recorder, segBox, segGap, type Rect, type TagAsk } from "./noteLayout";
import { arialWidth, clearMid, ftIn, sectionMarker } from "./penTools";
import { rafterLines, roofShapes, type RoofCell } from "./roof";
import { flightOn } from "./stairs";

type Loc = {
  m: MemberSpec;
  k: number;
  a: P2;
  b: P2;
  z: number;
  cells?: RoofCell[];
  /** the floor framing a flight of stairs passes under */
  under?: Loc[];
};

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
  /** shear walls with hold-downs: anchored in the foundation shown, or standing on the level shown */
  holds: Loc[];
}

/** a section line on plan, and the sheet its section is on */
export interface PlanCut {
  name: string;
  a: P2;
  b: P2;
  sheet: string;
}

const FOUNDATION = new Set<string>(["footing", "retainingWall", "holdownFooting", ...ON_GRADE]);
/** members that belong to the walls of a story */
const IN_WALLS = new Set<string>(["lintel", "cfsOpening", "angleBrace"]);
/** a foundation wall this tall encloses a story: it is on the wall layout too */
const STORY = 6;
/** lateral model walls carry no stud size */
const LATERAL_T = 5.5 / 12;

export const levelName = (s: string) =>
  s
    .replace(/\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

export function describe(m: MemberSpec): string {
  switch (m.kind) {
    case "footing":
      return m.type === "pad" ? "PAD FOOTING" : "CONT. FOOTING";
    case "holdownFooting":
      return "SHEAR WALL FOOTING";
    case "beam":
      return m.role === "header"
        ? "HEADER"
        : m.role === "purlin"
          ? "PURLIN"
          : m.role === "ridge" || m.role === "hip" || m.role === "valley"
            ? `${m.role.toUpperCase()} BEAM`
            : "BEAM";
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
      return m.nonBearing ? "NON-BEARING STUD WALL" : "BEARING STUD WALL";
    case "cfsWall":
      return "STEEL STUD WALL";
    case "cfsOpening":
      return "OPENING IN STEEL STUD WALL";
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
    case "concreteBeam":
      return "CONCRETE BEAM";
    case "concreteColumn":
      return "CONCRETE COLUMN";
    case "concreteSlab":
      return "CONCRETE FLOOR SLAB";
    case "slabOnGrade":
      return "SLAB ON GRADE";
    case "purlin":
      return "STEEL PURLINS";
    case "lintel":
      return "CONCRETE LINTEL";
    case "angleBrace":
      return "STEEL BRACING";
    case "stair":
      return "STAIR STRINGERS";
    default:
      return m.kind.replace(/([A-Z])/g, " $1").toUpperCase();
  }
}

/** size as scheduled: footings as width x length x depth, the others as tagged */
export function sizeText(m: MemberSpec): string {
  if (m.kind === "holdownFooting") return `${ftIn(m.B)} W X ${m.h}" D`;
  if (m.kind !== "footing") return up(sizeTag(m));
  return m.type === "pad" ? `${ftIn(m.B)} X ${ftIn(m.L ?? m.B)} X ${m.h}" D` : `${ftIn(m.B)} W X ${m.h}" D`;
}

/** size as scheduled, a shear wall by its sheathing */
const sizeOf = (m: MemberSpec, r: AnyResult | undefined) =>
  r?.kind === "shearWall" ? up(r.sides.map((x) => x.row.label).join(" + ")) : sizeText(m);

/** rows alike but for the mark (description, size, remarks) as one row: the marks listed, quantities added */
function mergeRows(rows: string[][]): string[][] {
  const out = new Map<string, string[]>();
  for (const r of rows) {
    // a header schedule lists every mark
    const key = r[1] === "HEADER" ? r[0] : [r[1], r[2], r[4]].join("|");
    const o = out.get(key);
    if (o) {
      o[0] = `${o[0]}, ${r[0]}`;
      o[3] = o[3] === PER_PLAN ? PER_PLAN : String(Number(o[3]) + Number(r[3]));
    } else out.set(key, [...r]);
  }
  return [...out.values()];
}

/** quantity of repetitive members: as many as the area takes at the spacing */
const PER_PLAN = "PER PLAN";

/** what the size leaves open: spans, bearing, heights, bars, plates, nailing, hold-downs; elevations on a foundation plan */
function remarks(m: MemberSpec, r: AnyResult | undefined, z?: number): string {
  const spans = (x: { spans: number[]; leftCantilever?: number; rightCantilever?: number }) =>
    `SPAN ${x.spans.map(ftIn).join(" + ")}${
      x.leftCantilever || x.rightCantilever
        ? `, ${[x.leftCantilever, x.rightCantilever].flatMap((c) => (c ? [ftIn(c)] : [])).join(" / ")} CANT.`
        : ""
    }`;
  const bearing = (lb: number[]) => `${fmtInFraction(Math.min(...lb))}" MIN. BEARING`;
  const el = (name: string, v: number) => (z === undefined ? [] : [`${name} EL. ${ftIn(v)}`]);
  // the callout after the size: its first comma
  const rest = r?.callout
    .split(", ")
    .slice(1)
    .join(", ")
    .replace(/^(\d+) #/, "($1) #");
  const out = ((): string[] => {
    switch (m.kind) {
      case "beam":
        return [spans(m), bearing(m.bearing)];
      case "steelBeam":
        return [spans(m), bearing(m.bearing.map((b) => b.lb))];
      case "purlin":
        return [spans(m)];
      case "joist":
      case "ijoist":
      case "ceilingJoist":
        return [spans(m), bearing(m.bearing)];
      case "rafter":
        return [
          `${m.rise}:12 SLOPE`,
          `${ftIn(m.run)} RUN`,
          ...(m.supports?.length ? [`SUPPORTED AT ${m.supports.map(ftIn).join(" AND ")}`] : []),
          ...(m.overhang ? [`${ftIn(m.overhang)} OVERHANG`] : []),
        ];
      case "post":
      case "steelColumn":
      case "cfsWall":
        return [`${ftIn(m.height)} HIGH`];
      case "wall": {
        const pl = m.plan;
        const back = !!pl && ((pl.x2 ?? pl.x1) - pl.x1 || (pl.y2 ?? pl.y1) - pl.y1) < 0;
        return [
          `${ftIn(m.plateHeight)} PLATE HEIGHT`,
          `(${m.topPlates}) TOP, (${m.bottomPlates}) BOTTOM PLATES`,
          ...[...new Set(m.packs.map((k) => k.studs))].map(
            (n) =>
              `(${n}) STUD PACKS AT ${m.packs
                .filter((k) => k.studs === n)
                .map((k) => (back ? m.length - k.x : k.x))
                .sort((a, b) => a - b)
                .map(ftIn)
                .join(", ")}`,
          ),
        ];
      }
      case "shearWall":
        if (r?.kind !== "shearWall") return [];
        return [
          `${ftIn(m.b)} X ${ftIn(m.h)}`,
          ...r.sides.map((x) => `${x.row.nail} @ ${x.spacing}" EDGE, 12" FIELD`),
          ...(r.holdown ? [`${r.holdown.item.model} EACH END`] : []),
          m.sill.type === "framing"
            ? "SOLE PLATE PER TRANSFER DETAIL"
            : `${m.sill.type === "cast-in" ? `${fmtInFraction(m.sill.d)}" ANCHOR BOLTS` : (m.sill.label ?? "ANCHORS")} @ ${m.sill.spacing}" O.C.`,
        ];
      case "footing":
        return [
          rest ||
            (m.rebar
              ? `${m.rebar.count ? `(${m.rebar.count}) ` : ""}${m.rebar.size}${m.rebar.spacing ? ` @ ${m.rebar.spacing}" O.C.` : ""}`
              : ""),
          ...el("T.O.F.", z ?? 0),
        ];
      case "holdownFooting":
        return [rest ?? "", ...el("T.O.F.", z ?? 0)];
      case "masonryWall":
        return [rest ?? "", ...el("T.O.W.", (z ?? 0) + m.h)];
      case "retainingWall": {
        const f = m.footing;
        return [
          r?.kind === "retainingWall" ? r.stem.callout.split(", ").slice(1).join(", ") : "",
          `FTG. ${ftIn(f.toe + m.stem.t / 12 + f.heel)} W X ${fmtInFraction(f.h)}" D (TOE ${ftIn(f.toe)}, HEEL ${ftIn(f.heel)})`,
          `${f.bottom.size} @ ${f.bottom.spacing}" BOTTOM, ${f.top.size} @ ${f.top.spacing}" TOP, (${f.longitudinal.count}) ${f.longitudinal.size} LONGIT.`,
          ...el("T.O.F.", z ?? 0),
        ];
      }
      case "crawlSpace":
        return [r?.callout ?? ""];
      case "concreteBeam":
      case "concreteSlab":
        return [spans(m), rest ?? ""];
      case "concreteColumn":
        return [`${ftIn(m.height)} HIGH`, rest ?? ""];
      case "slabOnGrade":
        return [`SAWCUT JOINTS PER PLAN`, ...el("T.O.S.", z ?? 0)];
      case "stair": {
        const g = flight(m);
        return [
          `${m.risers} RISERS @ ${fmtInFraction(g.r)}"`,
          `${g.treads} TREADS @ ${fmtInFraction(g.t)}"`,
          `${ftIn(m.width)} WIDE X ${ftIn(g.run)} RUN`,
          ...(r?.kind === "stair"
            ? [
                `STRINGERS @ ${fmtInFraction(r.spacing * 12)}" O.C.`,
                // rounded down: what the calculation leaves is the least the cut may
                ...(m.cut ? [`${fmtInFraction(Math.floor(r.throat * 16) / 16)}" MIN. UNDER THE NOTCHES`] : []),
              ]
            : []),
        ];
      }
      // the size says it all
      case "ledger":
        return [];
      default:
        return [rest ?? ""];
    }
  })();
  return up(out.filter(Boolean).join("; ")) || "-";
}

/** the plan sheets of the project, bottom up; none when nothing is placed on plan */
export function planSheets(p: Project, d?: ProjectDesign): PlanSheet[] {
  const model = buildModel3D(p, d);
  if (!model) return [];
  // structure after structure, each bottom up
  const levels = p.structures.flatMap((st) => {
    const own = [...st.levels].sort((a, b) => a.number - b.number);
    return own.map((l, i) => ({ ...l, st, low: i === 0, top: i === own.length - 1 }));
  });
  if (!levels.length) return [];
  const idx = new Map(levels.map((l, i) => [l.id, i]));
  const n = levels.length;
  const roofs = roofShapes(p);
  const locs: Loc[] = locations(p).map((l) => ({
    m: l.m,
    k: l.k,
    a: l.a,
    b: l.b,
    z: l.z,
    cells: roofs.get(`${l.id}#${l.k}`)?.cells,
  }));

  // lateral wall lines to the level whose datum is nearest their base (else by story order)
  const zs = [...new Set(model.lines.map((w) => w.z0))].sort((a, b) => a - b);
  const levelOfZ = (z: number) => {
    if (model.datums.length) {
      const near = [...model.datums].sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z))[0];
      return idx.get(near.id) ?? 0;
    }
    return Math.min(n - 1, Math.max(0, zs.indexOf(z)));
  };

  const zOf = (i: number) => model.datums.find((x) => x.id === levels[i].id)?.z;
  const fnd: Loc[] = [];
  const walls: Loc[][] = levels.map(() => []);
  const framing: Loc[][] = levels.map(() => []);
  for (const l of locs) {
    const i = idx.get(l.m.levelId) ?? 0;
    const { low, top } = levels[i] ?? levels[0];
    if (l.m.kind === "masonryWall" && low) {
      fnd.push(l);
      if (l.m.h >= STORY) walls[i].push(l);
    } else if (FOUNDATION.has(l.m.kind)) fnd.push(l);
    else if (IN_WALLS.has(l.m.kind)) walls[i].push(l);
    // crawl-space posts (base below the first floor): foundation plan only
    else if (POSTS.has(l.m.kind) && low && l.z < (zOf(i) ?? 0)) fnd.push(l);
    else if (STANDING.has(l.m.kind)) {
      // posts on the top plates hold up the ridge: on the plan of the roof
      if (top && !low && POSTS.has(l.m.kind)) framing[i].push(l);
      else walls[i].push(l);
      if (low && POSTS.has(l.m.kind)) fnd.push(l);
    }
    // headers on the framing plan of the floor or roof they carry (walls of their story drawn below it), stairs on
    // the plan of the floor they go up to
    else if ((l.m.kind === "beam" && l.m.role === "header") || l.m.kind === "stair") framing[top ? i : i + 1].push(l);
    // a framed first floor (over a crawl space): its own framing plan
    else if (low && !AREAS.has(l.m.kind) && !BEAMS.has(l.m.kind)) fnd.push(l);
    else framing[i].push(l);
  }
  for (const own of framing)
    for (const l of own) if (l.m.kind === "stair") l.under = own.filter((x) => FLOORS.has(x.m.kind));
  // wall lines taken from the drawn walls are not walls of their own
  const latLines = levels.map((_, i) => (p.lateral?.fromModel ? [] : model.lines.filter((w) => levelOfZ(w.z0) === i)));
  const latShear = levels.map((_, i) => model.shearWalls.filter((w) => levelOfZ(w.z0) === i));

  const grids = model.grids.map((g) => ({ name: g.name, a: g.a as P2, b: g.b as P2 }));
  const check = (id: string) => {
    const o = d?.outcomes.get(id);
    return { fail: !!o && (!!o.error || (!!o.result && !o.result.pass)), result: o?.result };
  };
  const levelsWithWalls = walls.filter((w, i) => w.length || latLines[i].length).length;
  const crit = p.criteria;

  /** the grid lines a sheet is set out on: something on it ends on them */
  const gridsOf = (items: Loc[], lines: ModelWall[]) => {
    const pts = [
      ...items.flatMap((l) =>
        AREAS.has(l.m.kind) || l.m.kind === "stair" ? areaCorners(areaBox(l.m.plan, l.a, l.b)) : [l.a, l.b],
      ),
      ...lines.flatMap((w): P2[] => [[w.x0, w.y0], w.dir === "X" ? [w.x0 + w.length, w.y0] : [w.x0, w.y0 + w.length]]),
    ];
    return grids.filter((g) => {
      const L = len(sub(g.b, g.a)) || 1;
      return pts.some(
        (q) => Math.abs((q[0] - g.a[0]) * (g.b[1] - g.a[1]) - (q[1] - g.a[1]) * (g.b[0] - g.a[0])) / L < 1,
      );
    });
  };
  /** shear walls whose hold-downs show on a sheet */
  const held = (keep: (m: Extract<MemberSpec, { kind: "shearWall" }>, i: number) => boolean) =>
    locs.filter((l) => {
      const r = d?.outcomes.get(l.m.id)?.result;
      return (
        l.m.kind === "shearWall" &&
        r?.kind === "shearWall" &&
        !!(r.holdown || r.rod) &&
        keep(l.m, idx.get(l.m.levelId) ?? 0)
      );
    });

  const sheets: PlanSheet[] = [];
  const add = (
    key: string,
    kind: PlanSheet["kind"],
    title: string,
    items: Loc[],
    o: { below?: Loc[]; walls?: ModelWall[]; shear?: ModelWall[]; belowWalls?: ModelWall[]; holds?: Loc[] } = {},
  ) => {
    const shear = o.shear ?? [];
    if (!items.length && !(o.walls?.length || shear.length)) return;
    // schedule: one row per mark, in the order first drawn
    const rows = new Map<string, string[]>();
    const failing = new Set<string>();
    for (const l of items) {
      const r = rows.get(l.m.id);
      if (r) {
        if (r[3] !== PER_PLAN) r[3] = String(Number(r[3]) + 1);
        continue;
      }
      const c = check(l.m.id);
      if (c.fail) failing.add(l.m.mark);
      rows.set(l.m.id, [
        l.m.mark,
        describe(l.m),
        sizeOf(l.m, c.result),
        AREAS.has(l.m.kind) ? PER_PLAN : "1",
        remarks(l.m, c.result, kind === "foundation" ? l.z : undefined),
      ]);
    }
    for (const w of shear) {
      const m = p.members.find((x) => x.id === w.memberId);
      if (!m || rows.has(m.id)) continue;
      const c = check(m.id);
      if (c.fail) failing.add(m.mark);
      rows.set(m.id, [m.mark, "SHEAR WALL", sizeOf(m, c.result), "1", remarks(m, c.result)]);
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
      items.some((l) => l.m.status !== "new"),
    );
    if (kind === "foundation") {
      const zero = model.datums.find((x) => Math.abs(x.z) < 0.01);
      lines.push(
        `ELEVATIONS ARE FROM ${zero ? `THE ${levelName(zero.name)} LEVEL` : "THE DATUM OF THE MODEL"} = 0'-0"; T.O.S. = TOP OF SLAB, T.O.F. = TOP OF FOOTING, T.O.W. = TOP OF WALL.`,
      );
    }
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
      grids: gridsOf([...items, ...(o.below ?? [])], [...(o.walls ?? []), ...shear, ...(o.belowWalls ?? [])]),
      holds: o.holds ?? [],
      schedule: { title: scheduleTitle, head, rows: mergeRows([...rows.values()]) },
      notes: {
        title: kind === "foundation" ? "FOUNDATION NOTES" : kind === "walls" ? "WALL FRAMING NOTES" : "FRAMING NOTES",
        lines,
      },
      failing: [...failing],
    });
  };

  add("foundation", "foundation", "FOUNDATION PLAN", fnd, {
    holds: held((m, i) => !!m.holdownAnchor || levels[i].low),
  });
  levels.forEach((lv, i) => {
    const name = levelName(lv.name);
    if (lv.low)
      add(`framing:${lv.id}`, "framing", `${name} FRAMING PLAN`, framing[i], {
        below: fnd.filter((l) => levels[idx.get(l.m.levelId) ?? 0].st === lv.st),
      });
    else {
      const roof = framing[i].some((l) => ROOF.has(l.m.kind));
      const floor = framing[i].some((l) => AREAS.has(l.m.kind) && !ROOF.has(l.m.kind) && l.m.kind !== "ceilingJoist");
      const several = levels.filter((x, j) => x.top && framing[j].some((l) => ROOF.has(l.m.kind))).length > 1;
      const st = levelName(lv.st.name);
      const title = floor
        ? `${name}${roof ? " AND LOW ROOF" : ""} FRAMING PLAN`
        : roof || lv.top
          ? `${several ? `${st} ` : ""}ROOF FRAMING PLAN`
          : `${name} FRAMING PLAN`;
      // on the crawl space or basement walls of its structure
      const base = levels[i - 1].low
        ? fnd.filter((l) => l.m.kind === "masonryWall" && l.m.levelId === levels[i - 1].id)
        : [];
      add(`framing:${lv.id}`, "framing", title, framing[i], {
        below: [...new Set([...walls[i - 1], ...base])],
        belowWalls: [...latLines[i - 1], ...latShear[i - 1]],
      });
    }
    // the lowest level's posts alone are on the foundation plan
    const own = walls[i];
    if (lv.low && !latLines[i].length && own.every((l) => POSTS.has(l.m.kind))) return;
    add(`walls:${lv.id}`, "walls", levelsWithWalls > 1 ? `${name} WALL LAYOUT PLAN` : "WALL LAYOUT PLAN", own, {
      walls: latLines[i],
      shear: latShear[i],
      // the flights that stand on it
      below: framing.flat().filter((l) => l.m.kind === "stair" && l.m.levelId === lv.id),
      holds: held((_, j) => j === i),
    });
  });
  return sheets;
}

/** framing of sawn lumber or engineered wood */
const woody = (l: Loc) =>
  ["beam", "joist", "ijoist", "rafter", "ceilingJoist", "truss", "woodTruss", "ledger", "stair"].includes(l.m.kind);

function notesFor(
  kind: PlanSheet["kind"],
  items: Loc[],
  lateralShear: boolean,
  c: Project["criteria"],
  roof: boolean,
  existing: boolean,
): string[] {
  const has = (k: string) => items.some((l) => l.m.kind === k);
  const wood = items.some(woody);
  const steel = ["steelBeam", "steelColumn", "steelTruss", "purlin", "angleBrace"].some(has);
  const STEEL = "STRUCTURAL STEEL: BOLTS, WELDS, PLATES AND ANCHORS PER DETAIL.";
  const common = [
    `CHECK ALL ${existing ? "EXISTING CONDITIONS AND " : ""}DIMENSIONS PRIOR TO CONSTRUCTION. NOTIFY THE ENGINEER OF ANY DISCREPANCY.`,
    "MEMBERS TAGGED WITH THE SAME MARK ARE TYPICAL; SEE SCHEDULE FOR SIZE, BEARING AND THE DETAIL (NUMBER / SHEET).",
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
        ? ["POSTS ON FOOTINGS: POST BASE CONNECTOR PER CONNECTION SCHEDULE, CENTERED ON THE FOOTING U.N.O."]
        : []),
    ];
  if (kind === "walls")
    return [
      ...common,
      ...(has("wall") || has("shearWall") || lateralShear
        ? [
            'STUD SIZE, GRADE AND SPACING PER WALL SCHEDULE. DOUBLE TOP PLATE AT ALL BEARING WALLS, SPLICES STAGGERED 48" MIN.',
            "PRESSURE-TREATED BOTTOM PLATE WHERE IN CONTACT WITH CONCRETE.",
          ]
        : []),
      ...(items.some((l) => l.m.kind === "wall" && l.m.packs.length > 0)
        ? ["STUD PACKS ARE MEASURED FROM THE LEFT OR BOTTOM END OF THE WALL ON THE PLAN."]
        : []),
      ...(has("masonryWall") ? ["CONCRETE AND MASONRY WALLS: BARS, LAPS AND GROUT PER SCHEDULE AND DETAIL."] : []),
      ...(has("shearWall") || lateralShear
        ? ["SHEAR WALLS (FILLED, TAGGED): SHEATHING, EDGE NAILING, HOLD-DOWN EACH END AND SILL ANCHORAGE PER SCHEDULE."]
        : []),
      ...(steel ? [STEEL] : []),
      ...(has("post") ? ["POSTS: FULL BEARING TOP AND BOTTOM, CONNECTOR PER CONNECTION SCHEDULE."] : []),
      ...(existing
        ? ["FIELD-VERIFY WALL HEIGHT AND LENGTH AGAINST THE AS-BUILT CONDITION; NOTIFY THE ENGINEER IF DIFFERENT."]
        : []),
    ];
  return [
    ...common,
    "SPAN ARROWS SHOW THE SPAN DIRECTION OF REPETITIVE MEMBERS; MEMBERS AT THE SPACING CALLED OUT.",
    ...(wood
      ? [
          "PROVIDE SOLID BLOCKING AT ALL BEARING POINTS AND OVER BEAMS AND WALLS BELOW.",
          "BEAMS AND HEADERS: FULL BEARING ON POSTS OR STUDS BELOW; CONNECTORS PER CONNECTION SCHEDULE.",
        ]
      : []),
    ...(has("stair")
      ? [
          "STAIRS: ALL RISERS OF EQUAL HEIGHT AND ALL TREADS OF EQUAL DEPTH. STRINGERS, TREADS AND THEIR SUPPORT PER DETAIL.",
        ]
      : []),
    ...(steel ? [STEEL] : []),
    ...(has("concreteBeam") || has("concreteSlab")
      ? [
          "CONCRETE BEAMS AND SLABS: BAR SIZE, SPACING, HOOKS, LAPS AND COVER PER SCHEDULE AND DETAIL. CAST MONOLITHICALLY U.N.O.",
        ]
      : []),
    ...(roof && wood
      ? ["PROVIDE HURRICANE TIES AT EACH RAFTER / TRUSS-TO-WALL CONNECTION PER CONNECTION SCHEDULE."]
      : []),
    ...(items.some((l) => isTruss(l.m) && l.m.kind !== "steelTruss")
      ? [
          "TRUSSES DESIGNED BY THE MANUFACTURER; SUBMIT SIGNED TRUSS CALCULATIONS AND LAYOUT TO THE ENGINEER FOR REVIEW.",
        ]
      : []),
    `NOTCHING OR DRILLING OF STRUCTURAL MEMBERS${items.some((l) => l.m.kind === "stair" && l.m.cut) ? ", OTHER THAN THE STAIR STRINGERS AS DETAILED," : ""} IS NOT PERMITTED UNLESS APPROVED BY THE ENGINEER.`,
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
const tw = arialWidth;
/** plotted text heights, in: tags and labels 3/32", dimensions 1/8" */
const TAG_H = 3 / 32;
const DIM_H = 1 / 8;
/** members tagged beside their length, on the side away from the plan centre */
const SIDE_TAGGED = (l: Loc) =>
  (l.m.kind === "footing" && l.m.type === "strip") ||
  ["holdownFooting", "masonryWall", "retainingWall", "wall", "cfsWall", "shearWall"].includes(l.m.kind);
/** half width and half height of a tag, in */
export const tagSize = (text: string, shape: "box" | "hex"): P2 => [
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
    } else if (AREAS.has(l.m.kind) || ON_GRADE.has(l.m.kind) || l.m.kind === "stair")
      for (const v of areaCorners(areaBox(l.m.plan, l.a, l.b))) pt(...v);
    else {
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
  return [minOf(xs), minOf(ys), maxOf(xs), maxOf(ys)];
}

/**
 * Draws the plan of a sheet into the paper area (inches), at the largest standard scale that fits with
 * its grid bubbles and dimension strings. Returns the scale used.
 */
export function drawPlan(
  pen: Pen,
  s: PlanSheet,
  area: { x0: number; y0: number; x1: number; y1: number },
  cuts: PlanCut[] = [],
): string {
  const w = new Recorder(pen);
  const v = new Marked(w);
  // the sections through what the sheet shows
  const cut = cuts.filter((c) => segBox(c.a, c.b, extents(s)));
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
  // footings drawn in one place (the footing, and the check of it under a shear wall) share one tag
  const place = (l: Loc) =>
    FOUNDATION.has(l.m.kind) ? [...l.a, ...l.b].map((v) => Math.round(v * 20)).join() : `${l.m.id}#${l.k}`;
  const shared = new Map<string, Loc[]>();
  for (const l of s.items) shared.set(place(l), [...(shared.get(place(l)) ?? []), l]);
  const markOf = (l: Loc) => {
    const at = shared.get(place(l))!;
    return at[0] === l ? [...new Set(at.map((x) => x.m.mark))].join(" / ") : "";
  };
  // the first dimension string clears the tags beside the walls
  const tags = [
    ...s.items.filter(SIDE_TAGGED).map((l) => tagSize(markOf(l), l.m.kind === "shearWall" ? "hex" : "box")[0]),
    ...s.shear.map((l) => tagSize(l.label, "hex")[0]),
  ];
  // and leaves room for the section markers
  const D0 = (tags.length ? Math.max(...tags) + 0.6 : 0.35) + (cut.length ? 0.6 : 0);
  const mTop = D0 + rowsX * DIM + (vert.length ? 0.35 + 2 * BUB : 0);
  const mLeft = D0 + rowsY * DIM + (horiz.length ? 0.35 + 2 * BUB : 0);
  const mBottom = D0 + 0.7;
  const mRight = cut.length ? 1.2 : 0.6;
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
    v.line(G, x, py0 - 0.3, x, topBub - BUB);
    w.circle(S, x, topBub, BUB);
    w.text(S, x, topBub, 0.15, g.name, { center: true, style: "HC-TITLE" });
  }
  for (const g of horiz) {
    const [, y] = P(0, g.a[1]);
    v.line(G, px1 + 0.3, y, leftBub + BUB, y);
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
    for (let i = 1; i < xs.length; i++) {
      const text = ftIn(xs[i] - xs[i - 1]);
      const across = gx.map((x) => P(x, 0)[0]);
      w.text(D, clearMid(ps[i - 1], ps[i], across, arialWidth(text, DIM_H) / 2), yd + 0.05, DIM_H, text, { ha: 1 });
    }
  };
  const vdim = (ys: number[], xd: number, ext?: number) => {
    const ps = ys.map((y) => P(0, y)[1]);
    w.line(D, xd, ps[0] - 0.08, xd, ps[ps.length - 1] + 0.08);
    ps.forEach((y) => {
      tick(xd, y);
      if (ext !== undefined) w.line(D, ext - 0.06, y, xd - 0.06, y);
    });
    for (let i = 1; i < ys.length; i++) {
      const text = ftIn(ys[i] - ys[i - 1]);
      const across = gy.map((y) => P(0, y)[1]);
      const at = clearMid(ps[i - 1], ps[i], across, arialWidth(text, DIM_H) / 2);
      w.text(D, xd - 0.05, at, DIM_H, text, { ha: 1, rot: 90 });
    }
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
  for (const l of s.belowWalls) drawLateral(v, l, P, mid, true);
  for (const l of s.below) drawMember(v, l, P, k, mid, true);
  for (const l of s.walls) drawLateral(v, l, P, mid, false);
  for (const l of s.shear) drawLateral(v, l, P, mid, false);
  v.roof = s.items.some((l) => ROOF.has(l.m.kind));
  // areas first so beams, posts and tags draw over the repetitive members
  const layer = (l: Loc) => (ON_GRADE.has(l.m.kind) ? 0 : AREAS.has(l.m.kind) ? 1 : 2);
  const order = [...s.items].sort((a, b) => layer(a) - layer(b));
  const lintels = s.items.filter((l) => l.m.kind === "lintel" || l.m.kind === "cfsOpening");
  for (const l of order) drawMember(v, l, P, k, mid, false, markOf(l), lintels);
  // the section markers first: the tags keep clear of them
  for (const l of s.holds) drawHoldowns(v, l, P, k, mid);
  drawCuts(v, w, cut, P, [ex0, ey0, ex1, ey1], k);
  placeTags(w, [area.x0, area.y0, area.x1, area.y1], v.tags, "S-ANNO-SYMB", v.softLines());
  v.place();
  v.flush();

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

/** a section line at each of its ends: a stub of the cut and the marker, moved out along the line until it is clear */
function drawCuts(w: Marked, on: Recorder, cuts: PlanCut[], P: Map2, [x0, y0, x1, y1]: Rect, k: number) {
  for (const { name, a, b, sheet } of cuts) {
    const L = len(sub(b, a));
    const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    // drawn far outside the building the ends come in to 0.35 in. from it
    const m = 0.35 / k;
    let [s0, s1] = [0, L];
    for (const [q, d, lo, hi] of [
      [a[0], u[0], x0 - m, x1 + m],
      [a[1], u[1], y0 - m, y1 + m],
    ]) {
      if (Math.abs(d) < 1e-6) continue;
      const t = [(lo - q) / d, (hi - q) / d].sort((x, y) => x - y);
      s0 = Math.max(s0, t[0]);
      s1 = Math.min(s1, t[1]);
    }
    if (s1 <= s0) continue;
    const look: P2 = [-u[1], u[0]];
    for (const [s, side] of [
      [s0, -1],
      [s1, 1],
    ]) {
      const end = P(a[0] + u[0] * s, a[1] + u[1] * s);
      const at = (d: number): P2 => [end[0] + u[0] * side * d, end[1] + u[1] * side * d];
      let d = 0.2;
      const clear = (c: P2) => on.clear(c, 0.34) && !w.softLines("S-GRID").some(([p, q]) => segGap(p, q, c, c) < 0.24);
      while (d < 3 && !clear(at(d))) d += 0.05;
      if (d >= 3) d = 0.2;
      sectionMarker(w, at(d), look, name, sheet);
      w.pline("S-SECT-LINE", [at(d - 0.2), at(-0.6)], 0.02);
    }
  }
}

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
export function tag(w: Pen, at: P2, text: string, shape: "box" | "hex") {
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
  w.text("S-ANNO-TEXT", at[0], at[1], TAG_H, text, { center: true, style: "HC-NOTE" });
}

/** layers whose lines a callout keeps clear of (not the repetitive members, hidden lines and grids) */
const CLEAR_OF = new Set(["S-SECT-LINE", "S-BEAM", "S-ANNO-SYMB", "S-WALL", "S-FNDN", "S-COLS"]);
/** lines that break where a text lies over them, drawn last: repetitive members, hidden lines, grids */
const SOFT = new Set(["S-JOIS", "S-HIDN", "S-GRID"]);
/** the part of the segment p → q (0 to 1) in the box |x| ≤ hw, 0 ≤ y ≤ h set at o along the direction u */
function through(p: P2, q: P2, o: P2, u: P2, hw: number, h: number): [number, number] | undefined {
  const own = (v: P2): P2 => [(v[0] - o[0]) * u[0] + (v[1] - o[1]) * u[1], (v[1] - o[1]) * u[0] - (v[0] - o[0]) * u[1]];
  const [a, b] = [own(p), own(q)];
  let [t0, t1] = [0, 1];
  for (const [i, lo, hi] of [
    [0, -hw, hw],
    [1, 0, h],
  ] as const) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-9) {
      if (a[i] < lo || a[i] > hi) return undefined;
      continue;
    }
    const [s, e] = [(lo - a[i]) / d, (hi - a[i]) / d].sort((x, y) => x - y);
    t0 = Math.max(t0, s);
    t1 = Math.min(t1, e);
  }
  return t0 < t1 ? [t0, t1] : undefined;
}

/** passes the plan on to the pen, and places the callouts at the end, clear of its lines and of each other */
class Marked implements Pen {
  private lines: [P2, P2][] = [];
  private soft: { layer: string; p: P2; q: P2 }[] = [];
  /** the texts the soft lines break at */
  private masks: { o: P2; u: P2; hw: number; h: number }[] = [];
  private calls: { a: P2; b: P2; m: MemberSpec; off: number }[] = [];
  /** the tags beside walls and footings, placed once everything is drawn */
  tags: TagAsk[] = [];
  /** whether the sheet shows a roof */
  roof = false;
  constructor(private w: Pen) {}
  private keep(layer: string, p: P2, q: P2) {
    if (CLEAR_OF.has(layer)) this.lines.push([p, q]);
  }
  text: Pen["text"] = (...a) => {
    const [, x, y, h, s, o] = a;
    // marks in tags
    const x0 = o?.center ? x - tw(s, h) / 2 : x;
    this.mask([x0 + tw(s, h) / 2, o?.center ? y - h / 2 : y], [1, 0], tw(s, h) / 2, h);
    this.block([x0, y - (o?.center ? h / 2 : 0)], [x0 + tw(s, h), y + (o?.center ? h / 2 : h)]);
    this.w.text(...a);
  };
  /** a box the callouts keep clear of */
  block(p: P2, q: P2) {
    this.lines.push([p, q], [[p[0], q[1]], [q[0], p[1]]], [p, [q[0], p[1]]], [[p[0], q[1]], q]); // prettier-ignore
  }
  solid: Pen["solid"] = (layer, q) => {
    if (layer === "S-ANNO-SYMB") q.forEach((p, i) => this.lines.push([p, q[(i + 1) % q.length]]));
    this.w.solid(layer, q);
  };
  circle: Pen["circle"] = (...a) => this.w.circle(...a);
  pline: Pen["pline"] = (layer, q, width) => {
    q.slice(1).forEach((p, i) => this.keep(layer, q[i], p));
    this.w.pline(layer, q, width);
  };
  rect: Pen["rect"] = (layer, x0, y0, x1, y1) => {
    this.keep(layer, [x0, y0], [x1, y1]);
    this.keep(layer, [x0, y1], [x1, y0]);
    this.w.rect(layer, x0, y0, x1, y1);
  };
  line: Pen["line"] = (layer, x1, y1, x2, y2) => {
    this.keep(layer, [x1, y1], [x2, y2]);
    if (SOFT.has(layer)) this.soft.push({ layer, p: [x1, y1], q: [x2, y2] });
    else this.w.line(layer, x1, y1, x2, y2);
  };
  softLines(layer?: string) {
    return this.soft.filter((l) => !layer || l.layer === layer).map((l): [P2, P2] => [l.p, l.q]);
  }
  /** a text h high from o up, hw to both sides along u */
  mask(o: P2, u: P2, hw: number, h: number) {
    const g = 0.03;
    this.masks.push({ o: [o[0] + u[1] * g, o[1] - u[0] * g], u, hw: hw + g, h: h + 2 * g });
  }
  /** the soft lines, broken at the texts */
  flush() {
    for (const { layer, p, q } of this.soft) {
      const gaps = this.masks.flatMap((k) => through(p, q, k.o, k.u, k.hw, k.h) ?? []);
      const at = (t: number): P2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      let t = 0;
      const cuts = gaps.flatMap((_, i) => (i % 2 ? [] : [[gaps[i], gaps[i + 1]]])).sort((a, b) => a[0] - b[0]);
      for (const [t0, t1] of [...cuts, [1, 1]]) {
        if (t0 > t) this.w.line(layer, ...at(t), ...at(t0));
        t = Math.max(t, t1);
      }
    }
  }
  /** a text along a direction, the callouts kept off it */
  label(o: P2, h: number, text: string, rot: number) {
    const [c, s, hw] = [Math.cos((rot * Math.PI) / 180), Math.sin((rot * Math.PI) / 180), tw(text, h) / 2];
    this.lines.push([
      [o[0] - c * hw - (s * h) / 2, o[1] - s * hw + (c * h) / 2],
      [o[0] + c * hw - (s * h) / 2, o[1] + s * hw + (c * h) / 2],
    ]);
    this.w.text("S-ANNO-TEXT", o[0], o[1], h, text, { ha: 1, rot: rot || undefined, style: "HC-NOTE" });
  }
  /** the callout of a member along a → b (paper): mark and size, `off` clear of the line */
  callout(m: MemberSpec, a: P2, b: P2, off: number) {
    this.calls.push({ m, a, b, off });
  }
  /**
   * each callout above its line, reading left to right or bottom to top: at the middle, else as near to it as it
   * is clear of other members, else under the line; the mark alone where the size does not fit
   */
  place() {
    const h = TAG_H;
    for (const { m, a, b, off } of this.calls) {
      const L = len(sub(b, a));
      let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      if (ang > 90.01) ang -= 180;
      if (ang <= -89.99) ang += 180;
      const u: P2 = [Math.cos((ang * Math.PI) / 180), Math.sin((ang * Math.PI) / 180)];
      const spot = (text: string) => {
        const hw = tw(text, h) / 2;
        const slack = Math.max(0, L / 2 - hw - 0.05);
        let best: { at: P2; hits: number; hw: number; text: string } | undefined;
        for (const up of [off, -off - h, off + 0.1, -off - h - 0.1])
          for (const f of [0, 0.2, -0.2, 0.4, -0.4, 0.6, -0.6, 0.8, -0.8, 1, -1]) {
            const s = f * slack;
            const at: P2 = [(a[0] + b[0]) / 2 + u[0] * s - u[1] * up, (a[1] + b[1]) / 2 + u[1] * s + u[0] * up];
            const over = (p: P2, q: P2) => !!through(p, q, at, u, hw + 0.02, h);
            // a line that breaks at the text counts little, least the repetitive members
            const hits =
              this.lines.filter(([p, q]) => over(p, q)).length +
              this.soft.reduce((n, l) => n + (over(l.p, l.q) ? (l.layer === "S-JOIS" ? 0.01 : 0.15) : 0), 0);
            if (!best || hits < best.hits) best = { at, hits, hw, text };
          }
        return best!;
      };
      const full = `${m.mark}: ${up(sizeTag(m))}`;
      const long = tw(full, h) <= 0.9 * L ? spot(full) : undefined;
      const short = long && long.hits < 1 ? undefined : spot(m.mark);
      const c = long && (!short || long.hits <= short.hits) ? long : short!;
      const corner = (x: number, y: number): P2 => [c.at[0] + u[0] * x - u[1] * y, c.at[1] + u[1] * x + u[0] * y];
      this.lines.push([corner(-c.hw, 0), corner(c.hw, h)], [corner(-c.hw, h), corner(c.hw, 0)]);
      this.mask(c.at, u, c.hw, h);
      this.w.text("S-ANNO-TEXT", c.at[0], c.at[1], h, c.text, { ha: 1, rot: ang || undefined, style: "HC-NOTE" });
    }
  }
}

/** a tag, the lines behind it broken */
function tagOver(w: Marked, at: P2, text: string, shape: "box" | "hex") {
  const [hw, hh] = tagSize(text, shape);
  w.mask([at[0], at[1] - hh], [1, 0], hw, 2 * hh);
  tag(w, at, text, shape);
}

/**
 * a tag beside a → b (ft), `gap` paper inches clear of the member's centre line: at the middle on the side away from
 * the plan centre `mid`, else as near to that as it is clear; leader: a line from the member to the tag
 */
function tagBeside(
  w: Marked,
  P: Map2,
  a: P2,
  b: P2,
  mid: P2,
  gap: number,
  text: string,
  shape: "box" | "hex",
  leader = false,
) {
  if (!text) return;
  const c: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const L = len(sub(b, a));
  let n: P2 = L > 1e-6 ? [-(b[1] - a[1]) / L, (b[0] - a[0]) / L] : [Math.SQRT1_2, -Math.SQRT1_2];
  const side = (c[0] - mid[0]) * n[0] + (c[1] - mid[1]) * n[1] >= 0 ? 1 : -1;
  n = [n[0] * side, n[1] * side];
  const [hw, hh] = tagSize(text, shape);
  const reach = Math.abs(n[0]) * hw + Math.abs(n[1]) * hh;
  const spots = [gap, gap + 0.25, gap + 0.5].flatMap((g) =>
    [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].flatMap((f) =>
      [1, -1].map((s) => {
        const from = P(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f);
        const at: P2 = [from[0] + s * n[0] * (g + reach), from[1] + s * n[1] * (g + reach)];
        // the leader leaves the member's face, not its centre line
        const face = Math.min(0.12, g / 2);
        return {
          at,
          to: leader || g > gap ? ([from[0] + s * n[0] * face, from[1] + s * n[1] * face] as P2) : undefined,
        };
      }),
    ),
  );
  w.tags.push({ half: [hw, hh], spots, draw: (at) => tagOver(w, at, text, shape) });
}

function drawLateral(w: Marked, l: ModelWall, P: Map2, mid: P2, hidden: boolean) {
  const a: P2 = [l.x0, l.y0];
  const b: P2 = l.dir === "X" ? [l.x0 + l.length, l.y0] : [l.x0, l.y0 + l.length];
  const shear = !!l.memberId;
  const gaps = l.openings.map((o) => [o.x, o.x + o.w] as [number, number]);
  band(w, hidden ? "S-HIDN" : "S-WALL", P, a, b, LATERAL_T, hidden ? [] : gaps, shear && !hidden);
  if (shear && !hidden) tagBeside(w, P, a, b, mid, 0.3, l.label, "hex", true);
}

/** ft along the wall of the openings other members make in it */
function gapsIn(l: Loc, openings: Loc[]): [number, number][] {
  const L = len(sub(l.b, l.a)) || 1;
  const u: P2 = [(l.b[0] - l.a[0]) / L, (l.b[1] - l.a[1]) / L];
  return openings.flatMap((o) => {
    const [p, q] = [o.a, o.b].map((v) => {
      const d = sub(v, l.a);
      return { s: d[0] * u[0] + d[1] * u[1], off: Math.abs(d[0] * u[1] - d[1] * u[0]) };
    });
    const [s0, s1] = [Math.max(0, Math.min(p.s, q.s)), Math.min(L, Math.max(p.s, q.s))];
    return p.off < 0.75 && q.off < 0.75 && s1 - s0 > 0.1 ? [[s0, s1] as [number, number]] : [];
  });
}
/** diagonal hatch along a wall t ft thick, `gap` paper inches apart, clear of its openings */
function hatchWall(w: Pen, l: Loc, P: Map2, k: number, t: number, gaps: [number, number][], both = false) {
  const L = len(sub(l.b, l.a));
  if (L < 1e-6) return;
  const u: P2 = [(l.b[0] - l.a[0]) / L, (l.b[1] - l.a[1]) / L];
  const n: P2 = [-u[1], u[0]];
  const at = (s: number, o: number) => P(l.a[0] + u[0] * s + n[0] * o, l.a[1] + u[1] * s + n[1] * o);
  const step = 0.08 / k;
  for (let s = step / 2; s + t < L; s += step) {
    if (gaps.some(([a, b]) => s + t > a && s < b)) continue;
    w.line("S-WALL-PATT", ...at(s, -t / 2), ...at(s + t, t / 2));
    if (both) w.line("S-WALL-PATT", ...at(s, t / 2), ...at(s + t, -t / 2));
  }
}

function drawMember(
  w: Marked,
  l: Loc,
  P: Map2,
  k: number,
  mid: P2,
  hidden: boolean,
  mark = l.m.mark,
  openings: Loc[] = [],
) {
  const m = l.m;
  const L = hidden ? "S-HIDN" : undefined;
  if (m.kind === "footing" || m.kind === "holdownFooting") {
    if (m.kind === "footing" && m.type === "pad") {
      const B = m.B / 2;
      const D = (m.L ?? m.B) / 2;
      const p0 = P(l.a[0] - B, l.a[1] - D);
      const p1 = P(l.a[0] + B, l.a[1] + D);
      w.rect(L ?? "S-FNDN", p0[0], p0[1], p1[0], p1[1]);
      const [hw, hh] = tagSize(mark, "box");
      if (!hidden && mark)
        w.tags.push({
          half: [hw, hh],
          // at a corner, else beside a face
          spots: [
            [p1[0] + 0.1 + hw, p0[1] - 0.1 - hh],
            [p0[0] - 0.1 - hw, p0[1] - 0.1 - hh],
            [p1[0] + 0.1 + hw, p1[1] + 0.1 + hh],
            [p0[0] - 0.1 - hw, p1[1] + 0.1 + hh],
            [p1[0] + 0.1 + hw, (p0[1] + p1[1]) / 2],
            [p0[0] - 0.1 - hw, (p0[1] + p1[1]) / 2],
            [(p0[0] + p1[0]) / 2, p0[1] - 0.1 - hh],
            [(p0[0] + p1[0]) / 2, p1[1] + 0.1 + hh],
          ].map((at) => ({ at: at as P2 })),
          draw: (at) => tagOver(w, at, mark, "box"),
        });
    } else {
      band(w, L ?? "S-FNDN", P, l.a, l.b, m.B);
      if (!hidden) tagBeside(w, P, l.a, l.b, mid, (m.B * k) / 2 + 0.1, mark, "box");
    }
    return;
  }
  if (m.kind === "masonryWall" || m.kind === "retainingWall") {
    const t = (m.kind === "masonryWall" ? m.t : m.stem.t) / 12;
    const gaps = hidden ? [] : gapsIn(l, openings);
    if (m.kind === "retainingWall") {
      // its footing: the heel under the soil, left of the line
      const off = (m.footing.heel - m.footing.toe) / 2;
      const d = len(sub(l.b, l.a)) || 1;
      const n: P2 = [(-(l.b[1] - l.a[1]) / d) * off, ((l.b[0] - l.a[0]) / d) * off];
      const wide = m.footing.toe + t + m.footing.heel;
      band(w, L ?? "S-FNDN", P, [l.a[0] + n[0], l.a[1] + n[1]], [l.b[0] + n[0], l.b[1] + n[1]], wide);
    }
    band(w, L ?? "S-WALL", P, l.a, l.b, t, gaps);
    if (!hidden) {
      const cmu = (m.kind === "masonryWall" ? m.material : m.stem.material) === "cmu";
      hatchWall(w, l, P, k, t, gaps, cmu);
      tagBeside(w, P, l.a, l.b, mid, (t * k) / 2 + 0.1, mark, "box");
    }
    return;
  }
  if (m.kind === "wall" || m.kind === "cfsWall" || m.kind === "shearWall") {
    const size = m.kind === "wall" ? m.size : m.kind === "shearWall" ? m.stud.size : "";
    const cfs = m.kind === "cfsWall" ? /^(\d+)S/.exec(m.designation)?.[1] : undefined;
    const t = (cfs ? Number(cfs) / 100 : (dressed(size)?.d ?? 5.5)) / 12;
    const shear = m.kind === "shearWall";
    const gaps = hidden
      ? []
      : m.kind === "wall"
        ? m.openings.map((o) => [o.x1, o.x2] as [number, number])
        : gapsIn(l, openings);
    band(w, L ?? "S-WALL", P, l.a, l.b, t, gaps, shear && !hidden);
    // a bearing wall is hatched, a partition left open
    if (!hidden && !shear && !(m.kind === "wall" && m.nonBearing)) hatchWall(w, l, P, k, t, gaps);
    if (!hidden) tagBeside(w, P, l.a, l.b, mid, (t * k) / 2 + (shear ? 0.3 : 0.1), mark, shear ? "hex" : "box", shear);
    return;
  }
  if (m.kind === "lintel" || m.kind === "cfsOpening") {
    // the band of its wall is open there: the lintel over it, dashed, with its mark
    band(w, "S-HIDN", P, l.a, l.b, (m.kind === "lintel" ? m.b : 5.5) / 12);
    if (!hidden) tagBeside(w, P, l.a, l.b, mid, 0.2, mark, "box", true);
    return;
  }
  if (POSTS.has(m.kind) || m.kind === "guardPost") {
    let b = 5.5;
    let d = 5.5;
    if (m.kind === "post") ({ b, d } = woodSection(m.material));
    else if (m.kind === "concreteColumn") [b, d] = [m.b, m.h];
    else if (m.kind === "guardPost") [b, d] = [3.5, 3.5];
    else if (m.kind === "steelColumn") {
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
    w.block([x - hb - 0.03, y - hd - 0.03], [x + hb + 0.03, y + hd + 0.03]);
    if ((m.kind === "steelColumn" || m.kind === "concreteColumn") && !hidden)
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
    if (!hidden && mark) markBeside(w, [x, y], hb, hd, mark);
    return;
  }
  if (AREAS.has(m.kind)) {
    // under the rafters: only their span arrow and size
    drawArea(w, l, P, hidden, m.kind === "ceilingJoist" && w.roof);
    return;
  }
  if (ON_GRADE.has(m.kind)) {
    if (!hidden) drawOnGrade(w, l, P);
    return;
  }
  if (m.kind === "stair") {
    drawStair(w, l, P, k, hidden);
    return;
  }
  if (m.kind === "concreteBeam") {
    band(w, L ?? "S-BEAM", P, l.a, l.b, m.b / 12);
    if (!hidden) w.callout(m, P(...l.a), P(...l.b), (m.b / 24) * k + 0.06);
    return;
  }
  if (m.kind === "ledger" && !hidden) {
    // on the face of its wall, to the left of the line it is drawn on
    const d = len(sub(l.b, l.a)) || 1;
    const o = 0.35;
    const n: P2 = [(-(l.b[1] - l.a[1]) / d) * o, ((l.b[0] - l.a[0]) / d) * o];
    const [a, b] = [P(l.a[0] + n[0], l.a[1] + n[1]), P(l.b[0] + n[0], l.b[1] + n[1])];
    w.pline("S-BEAM", [a, b], 0.035);
    w.callout(m, a, b, 0.06);
    return;
  }
  // line members (beams, headers, ridges, ledgers) and anything else placed on plan
  const a = P(...l.a);
  const b = P(...l.b);
  if (len(sub(b, a)) < 1e-6) {
    w.circle(L ?? "S-BEAM", a[0], a[1], 0.05);
    if (!hidden && mark) markBeside(w, a, 0.05, 0.05, mark);
    return;
  }
  if (hidden) w.line("S-HIDN", ...a, ...b);
  else {
    w.pline("S-BEAM", [a, b], 0.035);
    // a header's size clear of the wall it is in
    w.callout(m, a, b, "role" in m && m.role === "header" ? 0.23 * k + 0.05 : 0.06);
  }
}

/** the mark of a post or point beside it, half size hb × hd: at a corner, else beside a face */
function markBeside(w: Marked, [x, y]: P2, hb: number, hd: number, mark: string) {
  const [hw, hh] = [tw(mark, TAG_H) / 2, TAG_H / 2];
  const [ax, ay] = [hb + 0.05 + hw, hd + 0.04 + hh];
  const spots = [0, 0.1, 0.2].flatMap((e): P2[] => [
    [x + ax + e, y + ay + e],
    [x - ax - e, y + ay + e],
    [x + ax + e, y - ay - e],
    [x - ax - e, y - ay - e],
    [x + ax + 0.05 + e, y],
    [x - ax - 0.05 - e, y],
    [x, y + ay + 0.05 + e],
    [x, y - ay - 0.05 - e],
  ]);
  w.tags.push({
    half: [Math.max(0.01, hw - 0.03), Math.max(0.01, hh - 0.02)],
    spots: spots.map((at) => ({ at })),
    draw: (at) => w.text("S-ANNO-TEXT", at[0], at[1], TAG_H, mark, { center: true, style: "HC-NOTE" }),
  });
}

/** hold-downs of a shear wall: a solid triangle on its face at each end, on the side toward the plan centre */
function drawHoldowns(w: Marked, l: Loc, P: Map2, k: number, mid: P2) {
  const L = len(sub(l.b, l.a));
  if (L < 1e-6) return;
  const u: P2 = [(l.b[0] - l.a[0]) / L, (l.b[1] - l.a[1]) / L];
  const c: P2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
  const side = (mid[0] - c[0]) * -u[1] + (mid[1] - c[1]) * u[0] >= 0 ? 1 : -1;
  const n: P2 = [-u[1] * side, u[0] * side];
  const face = Math.max(0.25 * k, 0.04);
  for (const s of [Math.min(0.4, L / 4), L - Math.min(0.4, L / 4)]) {
    const o = P(l.a[0] + u[0] * s, l.a[1] + u[1] * s);
    const at = (x: number, y: number): P2 => [o[0] + u[0] * x + n[0] * (face + y), o[1] + u[1] * x + n[1] * (face + y)];
    w.solid("S-ANNO-SYMB", [at(0, 0), at(-0.05, 0.1), at(0.05, 0.1)]);
  }
}

/** a flight of stairs: its sides and risers, dashed under the floor, and the arrow down it (up it, from the floor below) */
function drawStair(w: Marked, l: Loc, P: Map2, k: number, hidden: boolean) {
  if (l.m.kind !== "stair") return;
  const { t, treads } = flight(l.m);
  const on = flightOn({ x1: l.a[0], y1: l.a[1], x2: l.b[0], y2: l.b[1], dir: l.m.plan?.dir, angle: l.m.plan?.angle });
  const at = (s: number, c: number) => P(...on.at(s, c));
  const line = (s0: number, c0: number, s1: number, c1: number) => {
    const under = l.under?.some((x) => inArea(x, on.at((s0 + s1) / 2, (c0 + c1) / 2)));
    w.line(hidden || under ? "S-HIDN" : "S-JOIS", ...at(s0, c0), ...at(s1, c1));
  };
  for (let i = 0; i <= treads; i++) {
    const s = Math.min(on.run, (i * t) / 12);
    line(s, 0, s, on.width);
    if (i) for (const c of [0, on.width]) line(((i - 1) * t) / 12, c, s, c);
  }
  // from the end it is seen from, 1/4 of its width off the side
  const c = on.width / 4;
  const [a, b] = hidden ? [at(0.3, c), at(on.run - 0.3, c)] : [at(on.run - 1, c), at(0.3, c)];
  const L = len(sub(b, a)) || 1;
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const A = "S-ANNO-SYMB";
  const word = `${hidden ? "UP" : "DN"} ${l.m.risers} R`;
  // the text at the tail of the arrow, reading left to right or bottom to top
  const hw = tw(word, TAG_H) / 2;
  const deg = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  const rot = deg > 90.01 ? deg - 180 : deg <= -89.99 ? deg + 180 : deg;
  const [cs, sn] = [Math.cos((rot * Math.PI) / 180), Math.sin((rot * Math.PI) / 180)];
  const o: P2 = [a[0] + u[0] * hw + (sn * TAG_H) / 2, a[1] + u[1] * hw - (cs * TAG_H) / 2];
  w.mask(o, [cs, sn], hw, TAG_H);
  w.label(o, TAG_H, word, rot);
  const tail: P2 = [a[0] + u[0] * (2 * hw + 0.06), a[1] + u[1] * (2 * hw + 0.06)];
  w.line(A, ...tail, ...b);
  w.solid(A, [
    b,
    [b[0] - u[0] * 0.14 - u[1] * 0.045, b[1] - u[1] * 0.14 + u[0] * 0.045],
    [b[0] - u[0] * 0.14 + u[1] * 0.045, b[1] - u[1] * 0.14 - u[0] * 0.045],
  ]);
  if (!hidden) w.callout(l.m, at(0, on.width * 0.6), at(on.run, on.width * 0.6), Math.min(0.05, (on.width * k) / 20));
}

/** a slab on grade or a crawl space: its outline, the control joints, the callout across the middle */
function drawOnGrade(w: Marked, l: Loc, P: Map2) {
  const { s, c, at } = areaBox(l.m.plan, l.a, l.b);
  const q = areaCorners(areaBox(l.m.plan, l.a, l.b)).map((v) => P(...v));
  q.forEach((v, i) => w.line("S-HIDN", ...v, ...q[(i + 1) % 4]));
  if (l.m.kind === "slabOnGrade" && l.m.joints > 0) {
    const [S, C] = [s[1] - s[0], c[1] - c[0]];
    const [ns, nc] = [S, C].map((v) => Math.ceil(v / (l.m as { joints: number }).joints - 1e-6));
    for (let i = 1; i < ns; i++) {
      const x = s[0] + (S * i) / ns;
      w.line("S-HIDN", ...P(...at(x, c[0])), ...P(...at(x, c[1])));
    }
    for (let i = 1; i < nc; i++) {
      const y = c[0] + (C * i) / nc;
      w.line("S-HIDN", ...P(...at(s[0], y)), ...P(...at(s[1], y)));
    }
  }
  const cm = c[0] + (c[1] - c[0]) * 0.42;
  w.callout(l.m, P(...at(s[0], cm)), P(...at(s[1], cm)), 0.05);
}

/** a framing area: outline, the members at their spacing, ridge / hips of a roof, span arrow with the callout */
function drawArea(w: Marked, l: Loc, P: Map2, hidden: boolean, bare = false) {
  const m = l.m;
  const box = areaBox(m.plan, l.a, l.b);
  const [s0, s1] = box.s;
  const [c0, c1] = box.c;
  const at = (s: number, c: number) => P(...box.at(s, c));
  const J = hidden ? "S-HIDN" : "S-JOIS";
  // purlins and steel trusses are spaced in feet
  const feet = m.kind === "purlin" || m.kind === "steelTruss";
  const spacing = ("spacing" in m && typeof m.spacing === "number" && m.spacing > 0 ? m.spacing : 24) / (feet ? 1 : 12);
  // members run in the span direction, spaced across it
  let step = spacing;
  while ((c1 - c0) / step > 300) step *= 2;
  const lined = !l.cells && m.kind !== "concreteSlab" && c1 - c0 > 2 * step;
  if (l.cells) {
    // a hip roof or one joined to another: the edges of its slopes, then the rafters of each
    const seen = new Set<string>();
    for (const x of l.cells)
      for (const [edge, [a, b]] of [
        [x.lower, x.lo],
        [x.upper, x.hi],
      ] as const) {
        const id = [a, b]
          .map((v) => `${v[0].toFixed(1)},${v[1].toFixed(1)}`)
          .sort()
          .join();
        if (seen.has(id) || len(sub([b[0], b[1]], [a[0], a[1]])) < 0.05) continue;
        seen.add(id);
        const main = !hidden && (edge === "ridge" || edge === "hip" || edge === "valley");
        if (main) w.pline("S-BEAM", [P(a[0], a[1]), P(b[0], b[1])], 0.02);
        else w.line(J, ...P(a[0], a[1]), ...P(b[0], b[1]));
      }
    const lines = rafterLines(l.cells, hidden ? 1e6 : step);
    for (const [a, b] of lines) w.line(J, ...P(a[0], a[1]), ...P(b[0], b[1]));
  } else {
    const q = areaCorners(box).map((v) => P(...v));
    q.forEach((v, i) => w.line(J, ...v, ...q[(i + 1) % 4]));
    if (!hidden && !bare && m.kind !== "concreteSlab")
      for (let c = c0 + step; c < c1 - 1e-6; c += step) w.line(J, ...at(s0, c), ...at(s1, c));
  }
  if (hidden) return;
  // roof: ridge across the middle of the span, hips from the corners; one slope has neither
  const ridge = ROOF.has(m.kind) && (m.plan?.rise ?? 0) > 0 && m.plan?.roof !== "shed";
  if (ridge && !l.cells) w.pline("S-BEAM", [at((s0 + s1) / 2, c0), at((s0 + s1) / 2, c1)], 0.02);
  // span arrow through the area, the callout along it; off the middle: a third of the way across
  // on one of the members, its callout in the bay beside it
  const cc = lined ? c0 + step * Math.max(1, Math.round(((c1 - c0) * 0.35) / step)) : c0 + (c1 - c0) * 0.35;
  const [a, b] = [at(s0, cc), at(s1, cc)];
  const A = "S-ANNO-SYMB";
  const Lp = len(sub(b, a)) || 1;
  const u: P2 = [(b[0] - a[0]) / Lp, (b[1] - a[1]) / Lp];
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
  const bay = len(sub(at(s0, c0 + step), at(s0, c0)));
  w.callout(m, ea, eb, lined && bay > TAG_H + 0.08 ? Math.min((bay - TAG_H) / 2, 0.12) : 0.07);
}

/** the symbols used on the sheet, boxed under the notes (as the engineer's WALL LEGEND); returns the bottom y */
export function drawLegend(w: Pen, s: PlanSheet, x: number, y: number, width: number): number {
  const has = (...k: string[]) => s.items.some((l) => k.includes(l.m.kind));
  const S = "S-ANNO-SYMB";
  type Sym = (x0: number, yc: number) => void;
  const bandSym =
    (layer: string, fill = false, hatch = 0): Sym =>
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
        for (let t = 0.05; t < 0.6; t += 0.08) {
          w.line("S-WALL-PATT", x0 + t, yc - 0.05, x0 + t + 0.1, yc + 0.05);
          if (hatch > 1) w.line("S-WALL-PATT", x0 + t, yc + 0.05, x0 + t + 0.1, yc - 0.05);
        }
    };
  const postSym: Sym = (x0, yc) => {
    w.rect("S-COLS", x0 + 0.3, yc - 0.06, x0 + 0.42, yc + 0.06);
    w.line("S-COLS", x0 + 0.3, yc - 0.06, x0 + 0.42, yc + 0.06);
    w.line("S-COLS", x0 + 0.3, yc + 0.06, x0 + 0.42, yc - 0.06);
  };
  const solidSym: Sym = (x0, yc) =>
    w.solid("S-COLS", [
      [x0 + 0.3, yc - 0.06],
      [x0 + 0.42, yc - 0.06],
      [x0 + 0.42, yc + 0.06],
      [x0 + 0.3, yc + 0.06],
    ]);
  const stairSym =
    (layer: string): Sym =>
    (x0, yc) => {
      for (const y of [-0.07, 0.07]) w.line(layer, x0, yc + y, x0 + 0.7, yc + y);
      for (let i = 0; i <= 6; i++) w.line(layer, x0 + (i * 0.7) / 6, yc - 0.07, x0 + (i * 0.7) / 6, yc + 0.07);
    };
  const beamSym: Sym = (x0, yc) => w.pline("S-BEAM", [[x0, yc], [x0 + 0.7, yc]], 0.035); // prettier-ignore
  const holdSym: Sym = (x0, yc) =>
    w.solid(S, [
      [x0 + 0.36, yc - 0.05],
      [x0 + 0.31, yc + 0.05],
      [x0 + 0.41, yc + 0.05],
    ]);
  const material = (l: Loc) =>
    l.m.kind === "masonryWall" ? l.m.material : l.m.kind === "retainingWall" ? l.m.stem.material : undefined;
  const foundationWalls = () => {
    if (s.items.some((l) => material(l) === "concrete"))
      rows.push([bandSym("S-WALL", false, 1), "CONCRETE WALL, SEE SCHEDULE"]);
    if (s.items.some((l) => material(l) === "cmu")) rows.push([bandSym("S-WALL", false, 2), "CMU WALL, SEE SCHEDULE"]);
  };
  const rows: [Sym, string][] = [];
  if (s.kind === "foundation") {
    if (s.items.some((l) => l.m.kind === "footing" && l.m.type === "pad"))
      rows.push([(x0, yc) => w.rect("S-FNDN", x0 + 0.2, yc - 0.08, x0 + 0.52, yc + 0.08), "PAD FOOTING, SEE SCHEDULE"]);
    if (s.items.some((l) => l.m.kind === "footing" && l.m.type === "strip"))
      rows.push([bandSym("S-FNDN"), "CONTINUOUS FOOTING, SEE SCHEDULE"]);
    foundationWalls();
    if (has("post")) rows.push([postSym, "WOOD POST ON FOOTING"]);
    if (has("steelColumn", "concreteColumn")) rows.push([solidSym, "STEEL / CONCRETE COLUMN ON FOOTING"]);
    if (s.items.some((l) => l.m.kind === "slabOnGrade" && l.m.joints > 0))
      rows.push([(x0, yc) => w.line("S-HIDN", x0, yc, x0 + 0.7, yc), "EDGE OR CONTROL JOINT OF SLAB ON GRADE"]);
    if (s.holds.length) rows.push([holdSym, "HOLD-DOWN ANCHOR OF THE SHEAR WALL ABOVE"]);
  } else if (s.kind === "walls") {
    if (has("shearWall") || s.shear.length) rows.push([bandSym("S-WALL", true), "SHEAR WALL, SEE SCHEDULE"]);
    if (s.items.some((l) => l.m.kind === "wall" && !l.m.nonBearing))
      rows.push([bandSym("S-WALL", false, 1), "BEARING STUD WALL, SEE SCHEDULE"]);
    if (has("cfsWall")) rows.push([bandSym("S-WALL", false, 1), "STEEL STUD WALL, SEE SCHEDULE"]);
    if (s.items.some((l) => l.m.kind === "wall" && l.m.nonBearing) || s.walls.length)
      rows.push([bandSym("S-WALL"), s.walls.length ? "STUD WALL" : "NON-BEARING STUD WALL"]);
    foundationWalls();
    if (has("post")) rows.push([postSym, "WOOD POST"]);
    if (has("steelColumn", "concreteColumn")) rows.push([solidSym, "STEEL / CONCRETE COLUMN"]);
    if (has("angleBrace")) rows.push([beamSym, "VERTICAL BRACING, MARK: SIZE"]);
    if (has("lintel", "cfsOpening")) rows.push([bandSym("S-HIDN"), "LINTEL / HEADER OVER OPENING"]);
    if (s.holds.length) rows.push([holdSym, "HOLD-DOWN, SEE SCHEDULE"]);
    if (s.below.some((l) => l.m.kind === "stair")) rows.push([stairSym("S-HIDN"), "STAIRS, SEE FRAMING PLAN ABOVE"]);
  } else {
    if (has("concreteBeam")) rows.push([bandSym("S-BEAM"), "CONCRETE BEAM, MARK: SIZE"]);
    if (has("guardPost")) rows.push([postSym, "GUARD POST"]);
    if (has("beam", "steelBeam", "ledger"))
      rows.push([beamSym, `${s.items.some((l) => woody(l)) ? "BEAM / HEADER / LEDGER" : "BEAM"}, MARK: SIZE`]);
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
    if (has("stair")) rows.push([stairSym("S-JOIS"), "STAIRS, DASHED UNDER THE FLOOR"]);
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
