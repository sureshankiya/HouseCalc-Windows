/**
 * Material list of the placed members, measured on the pieces of the 3D model: net cut lengths, areas and
 * volumes, without waste, laps or hooks. Existing members and framing not placed on plan are left out.
 */
import { fmt, fmtFtIn, fmtInFraction } from "@/engine/core/fmt";
import { angleShape, steelShape } from "@/engine/data/steel";
import { buildSteelTruss } from "@/engine/members/steelTruss";
import type { ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { shearWallsOn } from "./framingSchedules";
import { dressed, IN, MAX_PARTS, sameFooting, sizeTag, type Model3D, type Stick } from "./model3d";
import type { Cell } from "./modelTables";
import { stringersOf } from "./stairs";

const GROUPS = [
  "Sawn lumber",
  "Engineered wood",
  "Trusses",
  "Sheathing and board",
  "Structural steel",
  "Cold-formed steel",
  "Concrete",
  "Masonry",
  "Reinforcement",
  "Hardware",
] as const;

export interface MaterialRow {
  group: (typeof GROUPS)[number];
  item: string;
  /** length to order, or the cut length; blank for areas and volumes */
  length: string;
  pieces: number;
  /** net total length, ft (0: not a length) */
  feet: number;
  qty: number;
  unit: "bd ft" | "ft" | "sf" | "cu yd" | "lb" | "ea";
  marks: string[];
}

const NOMINAL = [2, 3, 4, 6, 8, 10, 12, 14, 16];
/** nominal size of a sawn piece from its dressed sides, in: the nearest listed depth (a ridge board is drawn 2 in. deeper) */
export function nominalSize(a: number, b: number): string {
  const [thin, deep] = [Math.min(a, b), Math.max(a, b)];
  const near = (v: number, of: (n: number) => number) =>
    NOMINAL.reduce((p, n) => (Math.abs(of(n) - v) < Math.abs(of(p) - v) ? n : p));
  const t = near(thin, (n) => n - 0.5);
  return `${t}x${near(deep, (n) => dressed(`${t}x${n}`)!.d)}`;
}

const lengthOf = (s: Stick) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
const upright = (s: Stick) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) < 1e-6;
/** stock lengths of sawn lumber: even feet, 8 to 20 */
const stock = (ft: number) => (ft > 20 ? "over 20′" : `${Math.max(8, 2 * Math.ceil(ft / 2 - 1e-6))}′`);
const pounds = (name: string): number | undefined => {
  for (const f of [steelShape, angleShape])
    try {
      return f(name).wt;
    } catch {
      /* the other kind of shape */
    }
  return undefined;
};

export function materialList(
  p: Project,
  model: Model3D,
  design?: ProjectDesign,
): { rows: MaterialRow[]; short: string[] } {
  const rows = new Map<string, MaterialRow & { at: number }>();
  /** marks with more pieces than the model draws: their quantities are too small */
  const short = new Set<string>();
  const members = model.members.filter((m) => {
    const spec = p.members.find((x) => x.id === m.id);
    return spec && spec.status !== "existing";
  });
  for (const m of members) {
    const spec = p.members.find((x) => x.id === m.id)!;
    const add = (
      group: MaterialRow["group"],
      item: string,
      v: { ft?: number; order?: boolean; pieces?: number; qty?: number; unit: MaterialRow["unit"] },
    ) => {
      const n = v.pieces ?? 1;
      const length = v.ft === undefined ? "" : v.order ? stock(v.ft) : fmtFtIn(Math.round(v.ft * 12) / 12);
      const key = [group, item, length, v.unit].join("|");
      const row = rows.get(key) ?? {
        group,
        item,
        length,
        pieces: 0,
        feet: 0,
        qty: 0,
        unit: v.unit,
        marks: [],
        at: v.ft ?? 0,
      };
      row.pieces += n;
      row.feet += n * (v.ft ?? 0);
      row.qty += v.qty ?? n * (v.ft ?? 1);
      if (!row.marks.includes(spec.mark)) row.marks.push(spec.mark);
      rows.set(key, row);
    };
    const sawn = (size: string, grade: string, ft: number, pieces = 1) => {
      const [b, d] = size.split("x").map(Number);
      add("Sawn lumber", `${size} ${grade}`.trim(), {
        ft,
        order: true,
        pieces,
        qty: (pieces * ft * b * d) / 12,
        unit: "bd ft",
      });
    };
    type Wood = Extract<MemberSpec, { kind: "beam" }>["material"];
    const timber = (mat: Wood, ft: number, pieces = 1) => {
      if (mat.kind === "sawn") sawn(mat.size, `${mat.species} ${mat.grade}`, ft, pieces * mat.plies);
      else if (mat.kind === "glulam")
        add("Engineered wood", `${fmtInFraction(mat.b)}x${fmtInFraction(mat.d)} GLB ${mat.combo}`, {
          ft,
          pieces,
          unit: "ft",
        });
      else
        add("Engineered wood", `${fmtInFraction(mat.plyWidth)}x${fmtInFraction(mat.d)} ${mat.product}`, {
          ft,
          pieces: pieces * mat.plies,
          unit: "ft",
        });
    };
    /** panels in 4x8 sheets by net area */
    const board = (item: string, sf: number) =>
      sf > 0.5 && add("Sheathing and board", item, { pieces: 0, qty: sf, unit: "sf" });
    const steel = (shape: string, ft: number, pieces = 1) => {
      const wt = pounds(shape);
      add("Structural steel", shape, { ft, pieces, ...(wt ? { qty: wt * ft * pieces, unit: "lb" } : { unit: "ft" }) });
    };
    const sticks = m.physical;
    const of = (mat: string) => sticks.filter((s) => (s.mat ?? "wood") === mat);
    if (sticks.length >= MAX_PARTS) short.add(spec.mark);

    // concrete, masonry and bars, whatever the member
    const twice =
      spec.kind === "holdownFooting" && members.some((f) => f.kind === "footing" && f !== m && sameFooting(f, m));
    if (!twice) {
      const what =
        spec.kind === "footing" || spec.kind === "holdownFooting"
          ? "Footings"
          : spec.kind === "masonryWall" || spec.kind === "retainingWall"
            ? "Walls"
            : spec.kind === "slabOnGrade"
              ? "Slab on grade"
              : spec.kind === "concreteSlab"
                ? "Slabs"
                : "Beams, columns, lintels";
      for (const s of of("concrete")) {
        const cy = (s.w * s.d * lengthOf(s)) / 27;
        add("Concrete", spec.kind === "retainingWall" && s === of("concrete").at(-1) ? "Footings" : what, {
          pieces: 0,
          qty: cy,
          unit: "cu yd",
        });
      }
      for (const s of of("masonry"))
        add("Masonry", `${Math.ceil(s.w * 12)}" CMU wall`, { pieces: 0, qty: s.d * lengthOf(s), unit: "sf" });
      for (const s of of("rebar")) {
        // 490 pcf on the nominal area of the bar
        const d = s.w * 12;
        const ft = lengthOf(s);
        add("Reinforcement", `#${Math.round(d * 8)} bar`, {
          pieces: 1,
          qty: ((Math.PI / 4) * d * d * 490 * ft) / 144,
          unit: "lb",
        });
        rows.get(`Reinforcement|#${Math.round(d * 8)} bar||lb`)!.feet += ft;
      }
    }

    const roofDeck = () => {
      for (const s of of("sheathing")) board("Roof sheathing", lengthOf(s) * Math.max(s.w, s.d));
      for (const q of m.panels) board("Roof sheathing", areaOf3(q.pts));
    };
    switch (spec.kind) {
      case "beam": {
        for (const s of sticks) timber(spec.material, lengthOf(s));
        break;
      }
      case "post":
        for (const s of sticks) timber(spec.material, lengthOf(s));
        break;
      case "joist":
      case "ceilingJoist":
      case "rafter":
        for (const s of of("wood")) sawn(nominalSize(s.w * 12, s.d * 12), `${spec.species} ${spec.grade}`, lengthOf(s));
        if (spec.kind === "joist") for (const s of of("sheathing")) board("Floor sheathing", lengthOf(s) * s.w);
        else roofDeck();
        break;
      case "ijoist":
        for (const s of sticks) {
          if (s.mat === "sheathing" && s.w > s.d) board("Floor sheathing", lengthOf(s) * s.w);
          else if (s.mat === "sheathing")
            add("Engineered wood", `${spec.depth} ${spec.series}`, { ft: lengthOf(s), unit: "ft" });
          // the flanges are part of the joist
          else if (Math.abs(s.w - 1.5 * IN) < 1e-6 && s.d > 0.5)
            add("Engineered wood", `${spec.depth} rim board`, { ft: lengthOf(s), unit: "ft" });
        }
        break;
      case "wall":
      case "shearWall": {
        const [size, grade] =
          spec.kind === "wall"
            ? [spec.size, `${spec.species} ${spec.grade}`]
            : [spec.stud.size, `${spec.stud.species} ${spec.stud.grade}`];
        const t = (dressed(size)?.d ?? 5.5) * IN;
        for (const s of of("wood")) {
          const header = !upright(s) && s.d > 0.2;
          const o =
            header && spec.kind === "wall"
              ? spec.openings.find((x) => Math.abs(x.x2 - x.x1 - lengthOf(s)) < 0.02 && x.header)
              : undefined;
          if (header) sawn(o?.header ?? "4x8", o?.header ? "header" : "header (size not entered)", lengthOf(s));
          else sawn(nominalSize(1.5, t * 12), grade, lengthOf(s));
        }
        const L =
          spec.plan!.x2 === undefined
            ? 0
            : Math.hypot(spec.plan!.x2 - spec.plan!.x1, (spec.plan!.y2 ?? 0) - spec.plan!.y1);
        const open = (m.analytical.openings ?? []).reduce((v, q) => v + areaOf3(q), 0);
        if (spec.kind === "wall") {
          // a shear wall drawn along this wall brings its own panels
          const own = shearWallsOn(p, spec).filter((s) => s.status !== "existing");
          const area = (side: 0 | 1) =>
            Math.max(0, L * spec.plateHeight - open - own.reduce((v, s) => v + (s.sides[side] ? s.b * s.h : 0), 0));
          if (spec.sheathing !== "none") board("Wall sheathing", area(0));
          if (spec.sheathing === "both") board("Gypsum board", area(1));
        } else {
          const r = design?.outcomes.get(spec.id)?.result;
          spec.sides.forEach((s, i) =>
            board(`Shear wall: ${r?.kind === "shearWall" ? r.sides[i].row.label : s.key}`, spec.b * spec.h - open),
          );
          if (spec.holdownId || spec.rod)
            add("Hardware", spec.rod ? `${fmtInFraction(spec.rod.d)}" hold-down rod` : `${spec.holdownId} hold-down`, {
              pieces: 2,
              unit: "ea",
            });
          // one square washer to a bolt
          const bolts = of("steel").filter((s) => Math.abs(lengthOf(s) - 0.25 * IN) < 1e-6).length;
          if (bolts) add("Hardware", `${fmtInFraction(spec.sill.d)}" sill anchor`, { pieces: bolts, unit: "ea" });
        }
        break;
      }
      case "woodTruss":
      case "truss": {
        // seven pieces to a truss as drawn
        add("Trusses", `Wood truss, ${fmtFtIn(lengthOf(sticks[2]))} between bearings`, {
          pieces: of("wood").length / 7,
          unit: "ea",
        });
        roofDeck();
        break;
      }
      case "steelTruss": {
        const { g, groups } = buildSteelTruss(spec);
        const n = g.members.length;
        sticks.forEach((s, i) => steel((spec.sections[groups[i % n]] ?? spec.sections.BC).shape, lengthOf(s)));
        break;
      }
      case "steelBeam":
      case "steelColumn":
        steel(spec.shape, lengthOf(sticks[0]));
        break;
      case "angleBrace":
        for (const [a, b] of m.analytical.lines) steel(spec.shape, lengthOf({ a, b, w: 0, d: 0 }));
        break;
      case "purlin":
        for (const [a, b] of m.analytical.lines)
          add("Cold-formed steel", sizeTag(spec).replace(/ @.*/, " purlin"), {
            ft: lengthOf({ a, b, w: 0, d: 0 }),
            unit: "ft",
          });
        roofDeck();
        break;
      case "cfsWall": {
        // by their webs: a stud's is square to the wall, a track's lies flat
        const deep = Math.max(...sticks.filter(upright).map((s) => s.d));
        for (const s of sticks)
          if (upright(s) && s.w < 0.05 && Math.abs(s.d - deep) < 1e-6)
            add("Cold-formed steel", `${spec.designation} stud`, { ft: lengthOf(s), unit: "ft" });
          else if (!upright(s) && s.w > deep && s.d < 0.05)
            add("Cold-formed steel", `${spec.designation} track`, { ft: lengthOf(s), unit: "ft" });
        break;
      }
      case "cfsOpening":
        add("Cold-formed steel", `${spec.head.designation} header`, {
          ft: lengthOf(sticks[0]),
          pieces: spec.head.build === "single" ? 1 : 2,
          unit: "ft",
        });
        break;
      case "ledger": {
        sawn(spec.ledger.size, `${spec.ledger.species} ${spec.ledger.grade}`, lengthOf(sticks[0]));
        const type = spec.fastener.type === "bolt" ? "ledger bolt" : "ledger lag screw";
        add("Hardware", `${fmtInFraction(spec.fastener.D)}" ${type}`, { pieces: of("steel").length, unit: "ea" });
        break;
      }
      case "guardPost":
        sawn(spec.post.size, `${spec.post.species} ${spec.post.grade}`, lengthOf(sticks[0]));
        break;
      case "stair": {
        const n = stringersOf(spec).across.length;
        timber(spec.material, lengthOf(sticks[0]), n);
        for (const s of sticks.slice(n))
          if (s.mat === "engineered") board("Stair treads and risers", lengthOf(s) * Math.max(s.w, s.d));
          else if (s === sticks.at(-1) || !spec.treads) sawn("2x4", "stringer plate", lengthOf(s));
          else sawn(spec.treads.size, `${spec.treads.species} ${spec.treads.grade} tread`, lengthOf(s));
        break;
      }
    }
  }
  const out = [...rows.values()].sort(
    (a, b) =>
      GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) ||
      a.item.localeCompare(b.item, "en", { numeric: true }) ||
      a.at - b.at,
  );
  for (const r of out) if (r.group === "Sheathing and board") r.pieces = Math.ceil(r.qty / 32 - 1e-6);
  return { rows: out, short: [...short] };
}

/** area of a flat outline in space, sf */
function areaOf3(pts: [number, number, number][]): number {
  const n = [0, 0, 0];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    for (const k of [0, 1, 2]) n[k] += a[(k + 1) % 3] * b[(k + 2) % 3] - a[(k + 2) % 3] * b[(k + 1) % 3];
  });
  return Math.hypot(...n) / 2;
}

/** the material list as a table */
export const materialTable = (rows: MaterialRow[]): { head: string[]; rows: Cell[][] } => ({
  head: ["Material", "Item", "Length", "Pieces", "Total (ft)", "Quantity", "Unit", "Members"],
  rows: rows.map((r) => [
    r.group,
    r.item,
    r.length,
    r.pieces ? fmt(r.pieces, 0) : "",
    r.feet ? fmt(r.feet, 0) : "",
    fmt(r.qty, r.unit === "cu yd" ? 1 : 0),
    r.unit,
    r.marks.join(", "),
  ]),
});
