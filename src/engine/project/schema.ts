/**
 * Project file schema (zod). A project holds the site / criteria, dead-load
 * assemblies, structures and levels, members with their load-path links, the
 * drawing register and the manual review table. Files saved by HouseCalc are
 * validated on open; schemaVersion supports later migrations.
 */

import { z } from "zod";
import { CYCLE_ALIASES, CYCLE_IDS } from "../core/codes";

const num = z.number().finite();
const pos = num.positive();
const nonneg = num.nonnegative();

export const loadTypeSchema = z.enum(["D", "L", "Lr", "S", "W", "E"]);
export const loadVectorSchema = z.object({ D: num, L: num, Lr: num, S: num, W: num, E: num });

export const speciesSchema = z.enum(["DF-L", "HF", "SPF", "SP"]);
export const gradeSchema = z.enum(["Sel Str", "No.1 & Btr", "No.1", "No.2", "No.3", "Stud"]);

export const liveUseSchema = z.enum([
  "attic-no-storage",
  "attic-limited-storage",
  "habitable-attic",
  "sleeping",
  "living",
  "stairs",
  "deck",
  "balcony",
  "garage",
  "roof-ordinary",
  "roof-garden",
  "none",
]);

/** where on the roof a rafter or truss sits, for its C&C wind (loads/wind.ts RoofWindAt) */
export const roofWindSchema = z.enum(["gableEnd", "gable", "hipEnd", "hip"]);

export const deadRefSchema = z.object({
  assemblyId: z.string().optional(),
  psf: nonneg.optional(),
  basis: z.enum(["sloped", "horizontal"]).optional(),
});
export const liveRefSchema = z.object({ use: liveUseSchema.optional(), psf: nonneg.optional() });

/** Snow drift on a lower roof (ASCE 7 §7.7) or at a parapet / projection (§7.8), applied as a triangular load. */
export const driftLoadSchema = z.object({
  case: z.enum(["step", "parapet"]),
  luUpper: pos,
  luLower: nonneg.optional(),
  hr: pos,
  /** lower roof rise, in/ft (for the balanced load p_s) */
  rise: nonneg.default(0),
  /** tributary width (joist spacing or beam tributary), ft */
  trib: pos,
  /** direction from the peak (at x) toward the drift toe */
  dir: z.enum(["right", "left"]),
});

export const openingSchema = z.object({
  type: z.enum(["hole", "notch-top", "notch-bottom"]),
  x: nonneg,
  size: pos,
  offset: num.optional(),
});

export const plyConnectionSchema = z.object({
  fastener: z.enum(["nail", "bolt"]),
  nail: z.string().optional(),
  boltDia: pos.optional(),
  rows: z.number().int().min(1),
  spacing: pos,
  load: z.enum(["top", "one-side", "both-sides"]),
});

export const fireSchema = z.object({ hours: pos, sides: z.union([z.literal(3), z.literal(4)]) });

export const extraLoadSchema = z.object({
  /** repeated: P at every `spacing` in. from x1 to x2 (trusses on a header), slid along the beam to its worst place */
  kind: z.enum(["line", "point", "drift", "repeated"]),
  type: loadTypeSchema,
  label: z.string(),
  /** line: plf at x1, and at x2 when it varies along the member */
  w: num.optional(),
  w2: num.optional(),
  x1: nonneg.optional(),
  x2: nonneg.optional(),
  P: num.optional(),
  x: nonneg.optional(),
  /** repeated: spacing of the loads, in */
  spacing: pos.optional(),
  drift: driftLoadSchema.optional(),
});

/** Load carried from another member's support reaction (load-path link). */
export const linkedLoadSchema = z.object({
  id: z.string(),
  kind: z.enum(["point", "line"]),
  sourceId: z.string(),
  support: z.number().int().min(0),
  label: z.string().default(""),
  /** point: position on this member, ft */
  x: nonneg.optional(),
  /** line: extent on this member, ft (default full length) */
  x1: nonneg.optional(),
  x2: nonneg.optional(),
  /** multiplier, e.g. 2 for rafters bearing from both sides of a ridge beam */
  factor: pos.default(1),
  /**
   * line: the part of the reaction per foot at x1 and at x2, straight between them (jack rafters get shorter
   * along a hip or valley); default all of it
   */
  taper: z.tuple([nonneg, nonneg]).optional(),
});

export const deflectionSchema = z.object({
  preset: z.enum(["floor", "roof-plaster", "roof-nonplaster", "roof-no-ceiling", "floor-stiff", "custom"]),
  live: pos.optional(),
  total: pos.optional(),
});

const common = {
  id: z.string(),
  mark: z.string().min(1),
  description: z.string().default(""),
  structureId: z.string(),
  levelId: z.string(),
  /** new, existing (re-checked for new loads) or existing-modified (strengthened / altered) */
  status: z.enum(["new", "existing", "modified"]).default("new"),
  /** existing members: properties confirmed in the field */
  fieldVerified: z.boolean().optional(),
  /** existing lumber without a legible grade stamp: grade assumed */
  ungraded: z.boolean().optional(),
  existingNote: z.string().optional(),
  /** note printed in a box at the member's result (colour: project info.report.noteColor) */
  notes: z.string().optional(),
  /** inputs still to be entered (e.g. from a drawing-data conversion); each prints VERIFY */
  pendingInputs: z.array(z.string()).optional(),
  links: z.array(linkedLoadSchema).default([]),
  /** reactions carried outside the model: support index and where it goes, typed by the engineer (printed) */
  carry: z.array(z.object({ support: z.number().int().min(0), to: z.string() })).optional(),
  /**
   * plan location for the 3D model, ft from the project origin (X east, Y north): (x1, y1) a point
   * (post, pad) or the start, (x2, y2) the end (beam, wall, strip footing) or the opposite corner of a
   * framing area; z the elevation of the base (post, wall), top (beam, joist area, truss bearing) or
   * top of footing; dir the span direction of a framing area; angle its own X and Y turned from the plan's,
   * degrees counter-clockwise (x1, y1 and x2, y2 stay its opposite corners); rise the peak rise of a truss /
   * rafter area; roof the roof form of a rafter area (hip: all four sides slope; shed: one slope, up from the
   * side of (x1, y1) to the side of (x2, y2)); a stair goes up along dir, from its foot at the side of
   * (x1, y1) and elevation z to its head at the side of (x2, y2); a retaining wall holds its soil on
   * the left of (x1, y1) → (x2, y2); also: further locations of the same typical member (each post,
   * header or wall the one design covers), drawn alike in the 3D model; z defaults to the member's z;
   * s0: for a beam drawn longer than its design span (part of it seated on a wall), where the design's
   * first support sits along (x1, y1) → (x2, y2), ft (default: the design span centred on the line);
   * into: id of the larger rafter roof this rafter roof runs into (a wing or a dormer): the two meet at valleys,
   * each framed only where its own surface is the higher one
   */
  plan: z
    .object({
      x1: num,
      y1: num,
      x2: num.optional(),
      y2: num.optional(),
      z: num.default(0),
      dir: z.enum(["X", "Y"]).optional(),
      angle: num.optional(),
      rise: nonneg.optional(),
      roof: z.enum(["gable", "hip", "shed"]).optional(),
      into: z.string().optional(),
      s0: nonneg.optional(),
      also: z
        .array(z.object({ x1: num, y1: num, x2: num.optional(), y2: num.optional(), z: num.optional() }))
        .optional(),
    })
    .optional(),
};

export const joistSpecSchema = z.object({
  kind: z.literal("joist"),
  ...common,
  species: speciesSchema,
  grade: gradeSchema,
  size: z.string(),
  spacing: pos,
  spans: z.array(pos).min(1).max(3),
  leftCantilever: nonneg.optional(),
  rightCantilever: nonneg.optional(),
  dead: deadRefSchema,
  live: liveRefSchema,
  extra: z.array(extraLoadSchema).default([]),
  bearing: z.array(pos).min(1),
  luBottom: nonneg,
  rule441: z.boolean(),
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  wetService: z.boolean().optional(),
  incised: z.boolean().optional(),
  addSelfWeight: z.boolean().optional(),
  vibration: z.boolean().optional(),
  openings: z.array(openingSchema).optional(),
  sister: z
    .object({
      species: speciesSchema,
      grade: gradeSchema,
      size: z.string(),
      connection: plyConnectionSchema.optional(),
    })
    .optional(),
});

export const rafterSpecSchema = z.object({
  kind: z.literal("rafter"),
  ...common,
  species: speciesSchema,
  grade: gradeSchema,
  size: z.string(),
  spacing: pos,
  rise: pos,
  run: pos,
  overhang: nonneg,
  ridge: z.enum(["beam", "board"]),
  plateSeat: pos,
  ridgeSeat: nonneg,
  /** purlins, beams or walls under the rafters between the plate and the ridge: horizontal distance from the plate, ft */
  supports: z.array(pos).max(2).optional(),
  /** seat length on them, in (default 1.5) */
  supportSeat: pos.optional(),
  seatCut: nonneg,
  dead: deadRefSchema,
  roofLive: z.boolean(),
  snow: z.boolean(),
  windPressure: num.optional(),
  /** roof C&C wind computed by zone (ASCE 7 Fig. 30.3-2, 30.3-5) instead of the typed pressure */
  windRoof: roofWindSchema.optional(),
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  luBottom: nonneg,
  rule441: z.boolean(),
  tieSpacing: pos.optional(),
  gable: z.boolean(),
});

export const ceilingJoistSpecSchema = z.object({
  kind: z.literal("ceilingJoist"),
  ...common,
  species: speciesSchema,
  grade: gradeSchema,
  size: z.string(),
  spacing: pos,
  spans: z.array(pos).min(1).max(3),
  dead: deadRefSchema,
  live: liveRefSchema,
  extra: z.array(extraLoadSchema).default([]),
  bearing: z.array(pos).min(1),
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  luTop: nonneg,
  rule441: z.boolean(),
  /** rafter whose thrust this joist resists as a tie */
  tensionFrom: z.string().optional(),
  heel: z.object({ nail: z.string(), count: z.number().int().positive(), rafterThickness: pos }).optional(),
});

export const ijoistSpecSchema = z.object({
  kind: z.literal("ijoist"),
  ...common,
  series: z.enum(["TJI 110", "TJI 210", "TJI 230", "TJI 360", "TJI 560"]),
  depth: z.enum(['9-1/2"', '11-7/8"', '14"', '16"', '18"']),
  spacing: pos,
  spans: z.array(pos).min(1).max(3),
  leftCantilever: nonneg.optional(),
  rightCantilever: nonneg.optional(),
  dead: deadRefSchema,
  live: liveRefSchema,
  extra: z.array(extraLoadSchema).default([]),
  bearing: z.array(pos).min(1),
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  addSelfWeight: z.boolean().optional(),
  vibration: z.boolean().optional(),
  cdOverride: pos.optional(),
});

export const woodMaterialSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sawn"),
    species: speciesSchema,
    grade: gradeSchema,
    size: z.string(),
    plies: z.number().int().min(1).max(5),
  }),
  z.object({ kind: z.literal("glulam"), combo: z.string(), b: pos, d: pos }),
  z.object({
    kind: z.literal("scl"),
    product: z.string(),
    plies: z.number().int().min(1).max(5),
    plyWidth: pos,
    d: pos,
  }),
]);

export const areaLoadSchema = z.object({
  label: z.string(),
  trib: pos,
  dead: deadRefSchema.optional(),
  live: liveRefSchema.optional(),
  roofLive: z.boolean().optional(),
  snow: z.boolean().optional(),
  rise: nonneg.optional(),
  x1: nonneg.optional(),
  x2: nonneg.optional(),
});

export const wallAboveSchema = z.object({
  label: z.string(),
  dead: deadRefSchema,
  height: pos,
  x1: nonneg.optional(),
  x2: nonneg.optional(),
});

export const beamSpecSchema = z.object({
  kind: z.literal("beam"),
  ...common,
  role: z.enum(["beam", "header", "ridge", "flush", "dropped", "hip", "valley", "purlin"]),
  material: woodMaterialSchema,
  /** a sloped beam: rise in 12 from end 1 up to end 2; the spans are horizontal */
  pitch: nonneg.optional(),
  spans: z.array(pos).min(1).max(3),
  leftCantilever: nonneg.optional(),
  rightCantilever: nonneg.optional(),
  area: z.array(areaLoadSchema).default([]),
  walls: z.array(wallAboveSchema).default([]),
  extra: z.array(extraLoadSchema).default([]),
  bearing: z.array(pos).min(1),
  luTop: nonneg,
  luBottom: nonneg,
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  selfWeight: z.boolean(),
  wetService: z.boolean().optional(),
  incised: z.boolean().optional(),
  crOverride: pos.optional(),
  /** calculated fire resistance, NDS Ch. 16 */
  fire: fireSchema.optional(),
  plyConnection: plyConnectionSchema.optional(),
  openings: z.array(openingSchema).optional(),
  /** plies spliced over the supports: one span designed simple; interior reaction 2 × R × factor */
  spliced: z.object({ factor: pos.default(1.25) }).optional(),
});

export const studPackSchema = z.object({
  x: nonneg,
  studs: z.number().int().min(1).max(6),
  label: z.string().optional(),
});
export const wallOpeningSchema = z.object({
  label: z.string(),
  x1: nonneg,
  x2: nonneg,
  kings: z.number().int().min(1).max(6),
  type: z.enum(["door", "window"]).optional(),
  head: pos.optional(),
  sill: nonneg.optional(),
  jacks: z.number().int().min(1).max(4).optional(),
  header: z.string().optional(),
});

export const wallSpecSchema = z.object({
  kind: z.literal("wall"),
  ...common,
  species: speciesSchema,
  grade: gradeSchema,
  size: z.string(),
  spacing: pos,
  plateHeight: pos,
  topPlates: z.number().int().min(1).max(3),
  bottomPlates: z.number().int().min(1).max(2),
  length: pos,
  /** a partition: its own weight and the 5 psf interior lateral load, nothing from above */
  nonBearing: z.boolean().optional(),
  sheathing: z.enum(["both", "one", "none"]),
  blocking: nonneg.optional(),
  self: deadRefSchema,
  area: z.array(areaLoadSchema).default([]),
  walls: z.array(wallAboveSchema).default([]),
  extra: z.array(extraLoadSchema).default([]),
  wind: z.object({
    mode: z.enum(["none", "computed", "entered"]),
    psf: nonneg.optional(),
    zone: z.union([z.literal(4), z.literal(5)]).optional(),
  }),
  deflN: pos,
  packs: z.array(studPackSchema).default([]),
  openings: z.array(wallOpeningSchema).default([]),
  wetService: z.boolean().optional(),
  incised: z.boolean().optional(),
});

export const postSpecSchema = z.object({
  kind: z.literal("post"),
  ...common,
  material: woodMaterialSchema,
  builtUp: z.enum(["nailed", "bolted"]).optional(),
  height: pos,
  Ke: pos,
  braceWeak: nonneg.optional(),
  braceStrong: nonneg.optional(),
  extra: z.array(extraLoadSchema).default([]),
  eccentricity: nonneg.optional(),
  wind: z.object({ psf: nonneg, width: nonneg }).optional(),
  bearing: z.object({
    on: z.enum(["wood", "concrete", "steel"]),
    species: speciesSchema.optional(),
    grade: gradeSchema.optional(),
    size: z.string().optional(),
    lb: pos.optional(),
    atEnd: z.boolean().optional(),
  }),
  selfWeight: z.boolean(),
  wetService: z.boolean().optional(),
  incised: z.boolean().optional(),
  /** calculated fire resistance, NDS Ch. 16 */
  fire: fireSchema.optional(),
});

export const trussSpecSchema = z.object({
  kind: z.literal("truss"),
  ...common,
  spacing: nonneg,
  girder: z.boolean(),
  plies: z.number().int().min(1).max(4),
  span: pos,
  designRef: z.string().default(""),
  bearings: z.array(z.object({ name: z.string(), x: nonneg, D: num, L: num, Lr: num, S: num, W: num, width: pos })),
  plate: z.object({ species: speciesSchema, grade: gradeSchema, size: z.string() }),
});

export const connectorSpecSchema = z.object({
  kind: z.literal("connector"),
  ...common,
  hardwareId: z.string(),
  quantity: z.number().int().min(1).max(8),
  sourceId: z.string(),
  support: z.number().int().min(0),
  lateral: nonneg.optional(),
});

export const footingSpecSchema = z.object({
  kind: z.literal("footing"),
  ...common,
  type: z.enum(["strip", "pad"]),
  B: pos,
  L: pos.optional(),
  h: pos,
  depth: pos,
  soilOver: nonneg.optional(),
  c1: pos,
  c2: pos.optional(),
  stem: z.object({ width: pos, height: pos }).optional(),
  rebar: z.object({ size: z.string(), spacing: pos.optional(), count: z.number().int().min(2).optional() }).optional(),
  /** top bars for negative moment under uplift */
  rebarTop: z
    .object({ size: z.string(), spacing: pos.optional(), count: z.number().int().min(2).optional() })
    .optional(),
  /** pad: monolithic grade beam counted as uplift dead load (length ft, weight plf) */
  gradeBeam: z.object({ length: pos, w: pos }).optional(),
  longitudinal: z
    .object({ size: z.string(), top: z.number().int().min(0), bottom: z.number().int().min(0) })
    .optional(),
  extra: z.array(extraLoadSchema).default([]),
  qaOverride: pos.optional(),
  stories: z.number().int().min(1).max(3),
  /** pad under a post cast as a thickened slab-on-grade */
  thickened: z.boolean().optional(),
  /** project frost depth applies (absent: strip footings yes, pads no — interior crawl-space pads) */
  frost: z.boolean().optional(),
  /** footing types (F1, F2 …) placed at the locations below; empty: the member's own geometry */
  types: z
    .array(
      z.object({
        mark: z.string().min(1),
        B: pos,
        L: pos.optional(),
        h: pos,
        rebar: z
          .object({ size: z.string(), spacing: pos.optional(), count: z.number().int().min(2).optional() })
          .optional(),
        rebarTop: z
          .object({ size: z.string(), spacing: pos.optional(), count: z.number().int().min(2).optional() })
          .optional(),
      }),
    )
    .optional(),
  /** locations (column lines) each with its own links and assigned type (absent: smallest passing) */
  locations: z
    .array(
      z.object({
        label: z.string().min(1),
        type: z.string().optional(),
        trib: nonneg.optional(),
        links: z.array(linkedLoadSchema).default([]),
        extra: z.array(extraLoadSchema).default([]),
      }),
    )
    .optional(),
  /** pad: concrete pier c1 × c2 on the pad */
  pier: z
    .object({
      height: pos,
      bars: z.object({ size: z.string(), count: z.number().int().min(4) }).optional(),
      ties: z.string().optional(),
      bearing: z.object({ b: pos, l: pos, Fcperp: pos, Cb: pos.optional() }).optional(),
    })
    .optional(),
});

export const shearWallSpecSchema = z.object({
  kind: z.literal("shearWall"),
  ...common,
  lineId: z.string(),
  b: pos,
  h: pos,
  sides: z
    .array(
      z.object({
        key: z.string(),
        spacing: pos,
        panel1532: z.boolean().optional(),
        vsOverride: pos.optional(),
        GaOverride: pos.optional(),
      }),
    )
    .min(1)
    .max(2),
  stud: z.object({ species: speciesSchema, grade: gradeSchema, size: z.string(), spacing: pos }),
  /** built-up post of up to 5 plies (NDS 15.3) */
  /** outside: thickness of studs beyond the end post at each end of the wall, in */
  endPost: z.object({
    size: z.string(),
    plies: z.number().int().min(1).max(5),
    holeDia: nonneg,
    outside: nonneg.optional(),
  }),
  top: z.object({ D: nonneg, L: nonneg, Lr: nonneg, S: nonneg }),
  /** the bearing wall this shear wall is a part of, from x ft along it: its line loads act on top, unless `top` is entered */
  topFrom: z.object({ id: z.string(), x: nonneg }).optional(),
  self: deadRefSchema,
  overturning: z.enum(["full", "endpost"]),
  holdownId: z.string().optional(),
  upliftFrom: z.string().optional(),
  sill: z.object({
    /** framing: sole plate on wood floor framing (upper story), shear transfer checked as a sole-plate transfer */
    type: z.enum(["cast-in", "post-installed", "framing"]),
    d: pos,
    spacing: pos,
    embed: pos,
    edge: pos,
    allowShear: pos.optional(),
    label: z.string().optional(),
  }),
  sillSize: z.string(),
  /** species of the sill plate under the end post (bearing, NDS 3.10); default Hem-Fir (pressure treated) */
  sillSpecies: speciesSchema.optional(),
  holdownAnchor: z
    .object({
      d: pos,
      steel: z.string(),
      hef: pos,
      edges: z.tuple([pos, pos, pos, pos]),
      plate: pos,
      cracked: z.boolean(),
      omega: z.boolean(),
      /** in place of Ω0 in SDC C to F: another option of ACI 318-19 17.10.5.3 and the reason */
      omegaAlt: z.object({ clause: z.enum(["a", "b", "c"]), reason: z.string() }).optional(),
      /** hooked vertical bars beside the anchor (ACI 318-19 17.5.2.1) */
      reinf: z.object({ bar: z.string(), n: pos, s: pos, clrTop: nonneg }).optional(),
    })
    .optional(),
  ka: pos.optional(),
  /** continuous rod tie-down in place of a hold-down device */
  rod: z
    .object({
      d: pos,
      steel: z.string(),
      plate: z.object({ w: pos, l: pos }),
      takeUp: nonneg,
      shrinkage: nonneg,
    })
    .optional(),
  windService: z.object({ factor: pos, limitN: pos }),
  /** start position along the wall line, ft (for the collector force profile) */
  x: nonneg.optional(),
  /**
   * a wall at an angle (degrees from X) works along its line `lineId` by its projected length, and along a second
   * line at right angles to it (`lineId`, `x` here) where one passes. `at`: its middle, ft from the building corner
   */
  skew: z
    .object({ angle: num, at: z.object({ x: num, y: num }), lineId: z.string().optional(), x: nonneg.optional() })
    .optional(),
  /** force transfer around one opening (FTAO) */
  opening: z.object({ L1: pos, Lo: pos, L2: pos, ha: pos, hb: nonneg, strapId: z.string().optional() }).optional(),
  /** perforated shear wall (SDPWS 4.3.2.3): full-height segments with the openings between them */
  perforated: z
    .object({ segments: z.array(pos).min(2), openings: z.array(z.object({ width: pos, height: pos })).min(1) })
    .optional(),
});

export const shearPanelSpecSchema = z.object({
  kind: z.literal("shearPanel"),
  ...common,
  lineId: z.string(),
  x: nonneg.optional(),
  panelId: z.string(),
  count: z.number().int().min(1),
  h: pos,
});

const steelMethodSchema = z.enum(["LRFD", "ASD"]);

export const steelBeamSpecSchema = z.object({
  kind: z.literal("steelBeam"),
  ...common,
  role: z.enum(["beam", "header", "lintel", "ridge", "flush", "dropped"]),
  shape: z.string(),
  grade: z.string(),
  method: steelMethodSchema,
  spans: z.array(pos).min(1).max(3),
  leftCantilever: nonneg.optional(),
  rightCantilever: nonneg.optional(),
  fixedLeft: z.boolean().optional(),
  fixedRight: z.boolean().optional(),
  area: z.array(areaLoadSchema).default([]),
  walls: z.array(wallAboveSchema).default([]),
  extra: z.array(extraLoadSchema).default([]),
  Lb: nonneg,
  CbOverride: pos.optional(),
  deflection: deflectionSchema,
  selfWeight: z.boolean(),
  bearing: z
    .array(
      z.object({
        lb: pos,
        support: z.enum(["wood", "post", "steel", "concrete"]),
        species: speciesSchema.optional(),
        grade: gradeSchema.optional(),
        size: z.string().optional(),
      }),
    )
    .min(1),
  /** collector / wall-top beam: axial load (lb, + compression), weak-axis line load (plf), compression lengths (ft) */
  combined: z
    .object({ P: loadVectorSchema, wy: loadVectorSchema, Lcx: pos.optional(), Lcy: pos.optional() })
    .optional(),
  /** axial load from a diaphragm collector line: W = F_W, E = Ω0 F_E where required */
  collector: z.object({ diaphragmId: z.string(), line: z.string() }).optional(),
  /** girt / storefront head: site C&C wind over a tributary height (ft), wall zone, bending axis */
  girt: z
    .object({ trib: pos, zone: z.union([z.literal(4), z.literal(5)]), axis: z.enum(["strong", "weak"]) })
    .optional(),
});

export const steelColumnSpecSchema = z.object({
  kind: z.literal("steelColumn"),
  ...common,
  shape: z.string(),
  grade: z.string(),
  method: steelMethodSchema,
  height: pos,
  Kx: pos,
  Ky: pos,
  Ly: pos.optional(),
  extra: z.array(extraLoadSchema).default([]),
  ex: nonneg,
  ey: nonneg,
  wind: z.object({ psf: nonneg, width: nonneg }).optional(),
  selfWeight: z.boolean(),
  cap: z.object({ length: pos, width: pos, species: speciesSchema, grade: gradeSchema }).optional(),
});

export const basePlateSpecSchema = z.object({
  kind: z.literal("basePlate"),
  ...common,
  method: steelMethodSchema,
  /** steel column above (its base reactions are the plate forces) */
  sourceId: z.string().optional(),
  column: z.string(),
  /** additional unfactored base forces by type: P (lb, + down), M (lb-ft), V (lb) */
  P: loadVectorSchema,
  M: loadVectorSchema,
  V: loadVectorSchema,
  plate: z.object({ N: pos, B: pos, tp: pos, grade: z.string() }),
  rod: z.object({
    d: pos,
    steel: z.number().int().min(0),
    nx: z.number().int().min(1).max(4),
    ny: z.number().int().min(1).max(4),
    sx: nonneg,
    sy: nonneg,
    e1: pos,
    hef: pos,
    type: z.enum(["headed", "hooked"]),
    Abrg: pos,
    eh: pos,
    washer: nonneg,
    groutPad: z.boolean(),
    nShear: z.number().int().min(1).optional(),
  }),
  foundation: z.object({
    edges: z.tuple([pos, pos, pos, pos]),
    ha: pos,
    cracked: z.boolean(),
    condition: z.enum(["A", "B"]),
  }),
  /** concrete pier under the plate: edges and h_a are derived from it (plate centred) */
  pier: z
    .object({
      bx: pos,
      by: pos,
      height: pos,
      fc: pos.optional(),
      fy: pos.optional(),
      bars: z.object({ size: z.string(), n: z.number().int().min(4) }),
      tie: z.object({ size: z.string(), s: pos }),
      clr: pos,
      hookTop: z.boolean(),
      clrTop: nonneg,
      confined: z.boolean().optional(),
      footingDepth: pos.optional(),
      footingCover: pos.optional(),
    })
    .optional(),
  /** anchor reinforcement (ACI 318 17.5.2.1): tension = pier verticals, shear = hairpins */
  anchorReinf: z
    .object({
      tension: z.boolean(),
      shear: z
        .object({
          bar: z.string(),
          nPerDir: z.number().int().min(1),
          legs: z.number().int().min(1),
          legLength: pos,
          hook: z.boolean(),
        })
        .optional(),
    })
    .optional(),
  weld: z.object({ w: pos, FEXX: pos }),
  /** column at a braced bay of a lateral line: brace foot (uplift V h/b + shear V) or the compression column (V h/b) */
  brace: z.object({ lineId: z.string(), side: z.enum(["uplift", "compression"]) }).optional(),
});

export const diaphragmSpecSchema = z.object({
  kind: z.literal("diaphragm"),
  ...common,
  level: z.enum(["roof", "floor"]),
  storyId: z.string(),
  dir: z.enum(["X", "Y"]),
  sheathing: z.string(),
  blocked: z.boolean(),
  edge: z.enum(["6/6", "4/6", "2.5/4", "2/3"]),
  unblockedCase: z.union([z.literal(1), z.literal(2)]),
  chord: z.object({
    species: speciesSchema,
    grade: gradeSchema,
    size: z.string(),
    splice: z.object({
      type: z.enum(["nails", "strap"]),
      nail: z.string(),
      nails: z.number().int().min(1),
      strapId: z.string().optional(),
    }),
  }),
  collectorOmega: z.boolean(),
});

export const transferSpecSchema = z.object({
  kind: z.literal("transfer"),
  ...common,
  interface: z.enum(["diaphragm-to-wall", "sole-plate", "rim-to-sill", "other"]),
  source: z.union([
    z.object({ kind: z.literal("wall"), id: z.string() }),
    z.object({ kind: z.literal("line"), lineId: z.string() }),
  ]),
  connector: z.union([
    z.object({ type: z.literal("clip"), hardwareId: z.string(), direction: z.enum(["F1", "F2"]) }),
    z.object({
      type: z.literal("nails"),
      nail: z.string(),
      ts: pos,
      tm: pos,
      species: speciesSchema,
      toenail: z.boolean(),
      rows: z.number().int().min(1).max(3),
    }),
  ]),
  spacing: pos,
});

export const upliftSpecSchema = z.object({
  kind: z.literal("uplift"),
  ...common,
  sourceId: z.string(),
  support: z.number().int().min(0),
  levels: z
    .array(
      z.object({
        label: z.string(),
        deadAbove: nonneg,
        connector: z.union([
          z.object({ type: z.literal("hardware"), hardwareId: z.string() }),
          z.object({ type: z.literal("entered"), capacity: pos, source: z.string(), model: z.string() }),
        ]),
        spacing: pos,
      }),
    )
    .min(1),
});

export const ledgerSpecSchema = z.object({
  kind: z.literal("ledger"),
  ...common,
  ledger: z.object({ species: speciesSchema, grade: gradeSchema, size: z.string() }),
  extra: z.array(extraLoadSchema).default([]),
  lateral: z.object({ W: nonneg, E: nonneg }),
  fastener: z.object({ type: z.enum(["bolt", "lag"]), D: pos, Fyb: pos, spacing: pos, label: z.string().optional() }),
  support: z.union([
    z.object({ kind: z.literal("wood"), species: speciesSchema, thickness: pos }),
    z.object({ kind: z.enum(["concrete", "cmu"]), Fe: pos, embed: pos }),
  ]),
  continuity: pos,
  wetService: z.boolean().optional(),
});

export const masonryWallSpecSchema = z.object({
  kind: z.literal("masonryWall"),
  ...common,
  material: z.enum(["cmu", "concrete"]),
  L: pos,
  h: pos,
  parapet: nonneg.optional(),
  support: z.enum(["pinned-fixed", "pinned-pinned", "fixed-fixed", "cantilever"]),
  t: pos,
  cmu: z
    .object({
      fm: pos,
      fmSource: z.string(),
      fcu: pos.optional(),
      mortar: z.enum(["M", "S", "N"]),
      block: z.object({
        hb: pos,
        lb: pos,
        tf: pos,
        tw: pos,
        te: pos,
        nWeb: z.number().int().min(0),
        nEnd: z.number().int().min(0),
        gammaBlock: pos,
        gammaGrout: pos,
      }),
      FbFactor: pos,
      shearDeformation: z.boolean(),
    })
    .optional(),
  concrete: z.object({ fc: pos, gamma: pos, cover: pos }).optional(),
  fy: pos,
  vertical: z.object({
    size: z.string(),
    spacing: pos,
    layout: z.enum(["center", "offset", "each-face"]),
    d: pos.optional(),
  }),
  horizontal: z.object({ size: z.string(), count: z.number().int().min(1), spacing: pos }),
  extra: z.array(extraLoadSchema).default([]),
  eccentricity: num.default(0),
  wind: z.object({ W: nonneg, Wp: nonneg }),
  seismic: z.object({ include: z.boolean(), Eadd: nonneg }),
  soil: z
    .object({
      height: nonneg,
      efp: nonneg,
      surcharge: nonneg,
      seismic: z.object({ shape: z.enum(["uniform", "inverted"]), k: nonneg }).optional(),
    })
    .optional(),
  inPlane: z.object({ W: nonneg, E: nonneg, h: pos.optional() }).optional(),
});

export const holdownFootingSpecSchema = z.object({
  kind: z.literal("holdownFooting"),
  ...common,
  sourceId: z.string(),
  /** more shear walls of the line on the same length of footing: one rigid body under all of them */
  alsoIds: z.array(z.string()).optional(),
  Lf: pos,
  B: pos,
  h: pos,
  depth: pos,
  stem: z.object({ width: pos, height: pos }).optional(),
  longitudinal: z
    .object({ size: z.string(), top: z.number().int().min(0), bottom: z.number().int().min(0) })
    .optional(),
  extra: z.array(extraLoadSchema).default([]),
  qaOverride: pos.optional(),
});

export const adhesiveSchema = z.object({
  name: z.string(),
  report: z.string(),
  tauCr: pos,
  tauUncr: pos,
  kcCr: pos,
  kcUncr: pos,
  phiBond: pos,
  phiConcrete: pos,
  cac: pos.optional(),
  verified: z.boolean().default(false),
});

export const tieInSpecSchema = z.object({
  kind: z.literal("tieIn"),
  ...common,
  joint: z.string().default(""),
  anchor: z.object({
    kind: z.enum(["rebar", "rod"]),
    size: z.string(),
    fya: pos,
    futa: pos,
    steelLabel: z.string(),
  }),
  hef: pos,
  spacing: pos,
  ca1: pos,
  ha: pos,
  existing: z.object({ fc: pos, cracked: z.boolean(), verified: z.boolean() }),
  product: adhesiveSchema,
  shearDir: z.enum(["toward-edge", "parallel-edge"]),
  demand: z.object({ Nu: nonneg, Vu: nonneg, source: z.string().default("") }),
  shearFriction: z.object({ Vu: nonneg, roughened: z.boolean(), Ac: pos }).optional(),
});

const woodPieceSchema = z.object({
  species: speciesSchema,
  grade: gradeSchema,
  size: z.string(),
  plies: z.number().int().min(1).max(4).default(1),
  theta: z.union([z.literal(0), z.literal(90)]),
  end: pos,
  loadedEdge: pos.optional(),
  nearEnd: z.boolean().optional(),
});

/** bolted / lag-screwed wood connection (NDS Ch. 12); load from a member reaction or entered */
export const woodConnectionSpecSchema = z.object({
  kind: z.literal("woodConnection"),
  ...common,
  fastener: z.object({ type: z.enum(["bolt", "lag"]), D: pos, length: pos.optional() }),
  main: woodPieceSchema,
  side: z.discriminatedUnion("kind", [
    woodPieceSchema.extend({ kind: z.literal("wood") }),
    z.object({ kind: z.literal("steel"), t: pos, w: pos, end: pos, grade: z.string() }),
  ]),
  shear: z.enum(["single", "double"]),
  n: z.number().int().min(1).max(12),
  s: pos,
  rows: z.number().int().min(1).max(6),
  g: pos,
  sense: z.enum(["tension", "compression"]).default("tension"),
  wet: z.boolean().default(false),
  sourceId: z.string().optional(),
  support: z.number().int().min(0).default(0),
  R: loadVectorSchema.optional(),
});

/** steel simple shear connection (AISC 360): shear tab or all-bolted double angle */
export const steelConnectionSpecSchema = z.object({
  kind: z.literal("steelConnection"),
  ...common,
  type: z.enum(["shearTab", "doubleAngle"]),
  method: z.enum(["LRFD", "ASD"]),
  beam: z.object({ shape: z.string(), grade: z.string() }),
  supporting: z.object({ label: z.string(), t: pos, Fu: pos }),
  bolt: z.object({
    d: pos,
    group: z.enum(["A307", "A", "B"]),
    threads: z.enum(["N", "X"]),
    n: z.number().int().min(1).max(12),
    s: pos,
    Lev: pos,
    Leh: pos,
    LehBeam: pos,
  }),
  plate: z.object({ t: pos, grade: z.string(), a: pos }),
  weld: z.object({ w: pos, FEXX: pos }),
  angle: z.object({ leg: pos, t: pos, grade: z.string(), g: pos }),
  sourceId: z.string().optional(),
  support: z.number().int().min(0).default(0),
  R: loadVectorSchema.optional(),
});

const trussLumberSchema = z.object({ species: speciesSchema, grade: gradeSchema, size: z.string() });

export const retainingWallSpecSchema = z.object({
  kind: z.literal("retainingWall"),
  ...common,
  Hr: pos,
  stem: z.object({
    material: z.enum(["cmu", "concrete"]),
    height: pos,
    t: pos,
    cmu: masonryWallSpecSchema.shape.cmu,
    concrete: masonryWallSpecSchema.shape.concrete,
    fy: pos,
    vertical: masonryWallSpecSchema.shape.vertical,
    horizontal: masonryWallSpecSchema.shape.horizontal,
    /** also check the stem as plain concrete, no credit for the bars (ACI 318-19 14.5.2, 14.5.5) */
    plain: z.boolean().optional(),
  }),
  /** return walls: dead weight and footing area added to the sliding resistance, over the wall length L */
  returns: z.object({ W: nonneg, area: nonneg, L: pos }).optional(),
  /** slab doweled into the top of the stem (prop ignored: cantilever design is conservative) */
  proppedTop: z.boolean().optional(),
  footing: z.object({
    toe: nonneg,
    heel: pos,
    h: pos,
    coverBottom: pos.default(3),
    coverTop: pos.default(2),
    bottom: z.object({ size: z.string(), spacing: pos }),
    top: z.object({ size: z.string(), spacing: pos }),
    longitudinal: z.object({ size: z.string(), count: z.number().int().min(2) }),
  }),
  soil: z.object({
    efp: pos,
    efpSource: z.string(),
    surcharge: nonneg.default(0),
    /** K_a for the surcharge (absent: efp / γ) */
    Ka: pos.optional(),
    seismic: z.object({ shape: z.enum(["uniform", "inverted"]), k: nonneg }).optional(),
    toeCover: nonneg.default(0),
    countToeSoil: z.boolean().default(false),
    neglectPassive: nonneg.default(1),
    qaOverride: pos.optional(),
  }),
  extra: z.array(extraLoadSchema).default([]),
});

export const stairSpecSchema = z.object({
  kind: z.literal("stair"),
  ...common,
  rise: pos,
  risers: z.number().int().min(2).max(60),
  treadDepth: pos,
  width: pos,
  stringers: z.number().int().min(2).max(12),
  material: woodMaterialSchema,
  cut: z.boolean(),
  treads: z.object({ species: speciesSchema, grade: gradeSchema, size: z.string() }).optional(),
  finish: z.string(),
  dead: deadRefSchema,
  live: liveRefSchema,
  extra: z.array(extraLoadSchema).default([]),
  bearing: z.array(pos).min(1),
  deflection: deflectionSchema,
  Kcr: pos.optional(),
  wetService: z.boolean().optional(),
  incised: z.boolean().optional(),
});

export const guardPostSpecSchema = z.object({
  kind: z.literal("guardPost"),
  ...common,
  post: z.object({ species: speciesSchema, grade: gradeSchema, size: z.string() }),
  wideFaceToRim: z.boolean().optional(),
  wetService: z.boolean().default(true),
  incised: z.boolean().default(true),
  guardHeight: pos,
  topBolt: nonneg,
  s: pos,
  P: pos.default(200),
  rail: z.object({ w: nonneg, spacing: nonneg }).default({ w: 0, spacing: 0 }),
  bolt: z.object({ d: pos, Fu: pos, label: z.string() }),
  washer: pos,
  device: z.object({
    model: z.string(),
    capacity: pos,
    capacityCD: pos.optional(),
    source: z.string(),
    verified: z.boolean(),
  }),
});

const sillDirSchema = z.object({
  face: pos,
  height: pos,
  sill: pos,
  CpL: z.number().max(0).optional(),
  Eh: nonneg.optional(),
});

/** SA — sill anchorage: wind (and entered seismic) sill shear vs anchor bolts (NDS 12.3.1, wood to concrete) */
export const sillAnchorSpecSchema = z.object({
  kind: z.literal("sillAnchor"),
  ...common,
  /** mean roof height, ft */
  h: pos,
  Ke: pos.default(1),
  G: pos.default(0.85),
  CpW: pos.default(0.8),
  X: sillDirSchema,
  Y: sillDirSchema,
  bolt: z.object({ d: pos, spacing: pos, embed: pos }),
  sill: z.object({ t: pos, G: pos, species: z.string() }),
  Fem: pos.default(7500),
  CD: pos.default(1.6),
});

/** LN — opening lintel in a concrete foundation wall */
export const lintelSpecSchema = z.object({
  kind: z.literal("lintel"),
  ...common,
  opening: pos,
  /** height of the opening under the lintel, ft (none: down to the base of the wall); for the 3D model */
  openingHeight: pos.optional(),
  bearing: pos,
  h: pos,
  b: pos,
  bars: z.object({ size: z.string(), count: z.number().int().min(1) }),
  cover: pos,
  stirrups: z.boolean().optional(),
  extra: z.array(extraLoadSchema).default([]),
});

/** BB — steel beam bearing plate on a concrete or CMU wall */
export const beamBearingSpecSchema = z.object({
  kind: z.literal("beamBearing"),
  ...common,
  method: steelMethodSchema,
  /** steel beam bearing here (its support reaction is the plate load) */
  sourceId: z.string().optional(),
  support: z.number().int().min(0).default(0),
  beam: z.string(),
  beamGrade: z.string().default("A992"),
  /** additional unfactored reaction (lb, + down) and horizontal force along the beam (lb) by type */
  R: loadVectorSchema,
  H: loadVectorSchema,
  plate: z.object({ N: pos, B: pos, tp: pos, grade: z.string() }),
  wall: z.object({
    material: z.enum(["concrete", "cmu"]),
    t: pos,
    fm: pos.default(2000),
    endDist: nonneg.optional(),
  }),
  weld: z.object({ w: pos, FEXX: pos }),
  anchors: z
    .object({
      d: pos,
      steel: z.number().int().min(0),
      nx: z.number().int().min(1).max(3),
      ny: z.number().int().min(1).max(3),
      sx: nonneg,
      sy: nonneg,
      hef: pos,
      type: z.enum(["headed", "hooked"]),
      Abrg: pos,
      eh: pos,
      ha: pos,
      cracked: z.boolean(),
      condition: z.enum(["A", "B"]),
    })
    .optional(),
});

/** CR — crawl space ventilation, access and clearances (IRC R408 / R317) */
export const crawlSpaceSpecSchema = z.object({
  kind: z.literal("crawlSpace"),
  ...common,
  area: pos,
  vaporRetarder: z.boolean(),
  vents: z.object({ count: z.number().int().min(0), netArea: nonneg, nearCorners: z.boolean() }),
  access: z.object({ through: z.enum(["wall", "floor"]), w: pos, h: pos, location: z.string().default("") }),
  stemAboveGrade: nonneg,
  sill: nonneg,
  girderDepth: nonneg,
  treated: z.boolean().default(false),
});

export const angleBraceSpecSchema = z.object({
  kind: z.literal("angleBrace"),
  ...common,
  shape: z.string(),
  grade: z.string(),
  method: steelMethodSchema,
  length: pos,
  crossing: z.boolean(),
  leg: z.enum(["long", "short"]),
  /** entered brace tension by load type, lb */
  T: loadVectorSchema,
  /** braced bay of a lateral line: adds the bay tension T = V_bay L / b (W, E) */
  brace: z.object({ lineId: z.string() }).optional(),
  bolts: z.object({
    d: pos,
    group: z.enum(["A", "B", "A307"]),
    threads: z.enum(["N", "X"]),
    n: z.number().int().min(2),
    s: pos,
    le: pos,
    g: pos,
  }),
  gusset: z.object({
    t: pos,
    grade: z.string(),
    le: pos,
    et: pos,
    weld: z.object({ w: pos, L: pos, FEXX: pos, theta: nonneg }).optional(),
  }),
});

export const connectionSpecSchema = z.object({
  kind: z.literal("connection"),
  ...common,
  type: z.enum(["shearTab", "knifePlate", "gusset", "splice"]),
  method: steelMethodSchema,
  /** entered force by load type, lb (shear tab: shear; others: axial, + tension); links add to it */
  F: loadVectorSchema,
  extra: z.array(extraLoadSchema).default([]),
  bolts: z.object({
    d: pos,
    group: z.enum(["A", "B", "A307"]),
    threads: z.enum(["N", "X"]),
    nLines: z.number().int().min(1),
    nPerLine: z.number().int().min(1),
    s: pos,
    sg: nonneg,
  }),
  plate: z.object({
    t: pos,
    grade: z.string(),
    w: pos,
    le: pos,
    et: pos,
    n: z.number().int().min(1).max(2).optional(),
    l: nonneg.optional(),
    K: pos.optional(),
  }),
  member: z.object({ name: z.string(), t: pos, plies: z.number().int().min(1).max(2), Fu: pos, le: pos }),
  weld: z.object({ w: pos, L: pos, FEXX: pos, theta: nonneg }).optional(),
});

export const cfsWallSpecSchema = z.object({
  kind: z.literal("cfsWall"),
  ...common,
  designation: z.string(),
  lip: pos.default(0.5),
  Fy: pos,
  height: pos,
  spacing: pos,
  extra: z.array(extraLoadSchema).default([]),
  W: nonneg,
  /** wall C&C zone: W from the site wind (ASCE 7 Fig. 30.3-1) instead of the entered psf */
  windZone: z.union([z.literal(4), z.literal(5)]).optional(),
  deflWindFactor: pos.default(0.42),
  deflLimit: pos.default(240),
  table: z.object({
    Pa: pos,
    /** blank: computed per AISI S100 */
    Ma: pos.optional(),
    Va: pos.optional(),
    Pwc: pos.optional(),
    source: z.string(),
    verified: z.boolean(),
  }),
  IxTable: pos.optional(),
  K: pos.default(1),
  /** parapet: stud cantilevered above the top support */
  cantilever: z.object({ length: pos, W: nonneg, deflLimit: pos.default(180) }).optional(),
  /** stud top connection (AISI S100 J4.3 screws; track / clip allowables from the manufacturer) */
  top: z
    .object({
      type: z.enum(["screwedTrack", "deflectionTrack", "slipClip"]),
      trackPa: pos.optional(),
      clip: z.object({ model: z.string(), Pa: pos }).optional(),
      source: z.string().optional(),
      screws: z
        .object({
          n: z.number().int().min(1),
          size: z.string(),
          t1: pos,
          Fu1: pos,
          t2: pos,
          Fu2: pos,
          Pss: pos.optional(),
        })
        .optional(),
    })
    .optional(),
});

export const purlinSpecSchema = z.object({
  kind: z.literal("purlin"),
  ...common,
  shape: z.enum(["Z", "C"]),
  D: pos,
  B: pos,
  d: pos,
  theta: pos.default(90),
  t: pos,
  R: nonneg,
  Fy: pos,
  spans: z.array(pos).min(1),
  spacing: pos,
  sagRods: z.number().int().min(0).max(6).default(0),
  roof: z.enum(["throughFastened", "standingSeam"]),
  /** nested (lapped) length each side of every interior support, ft */
  lap: nonneg.optional(),
  deadPsf: nonneg,
  roofLive: nonneg.default(0),
  snow: nonneg.default(0),
  Wup: nonneg.default(0),
  Wdown: nonneg.default(0),
  /** roof C&C zone: wind from the site (ASCE 7 Ch. 30) instead of the entered psf */
  windZone: z.enum(["1'", "1", "2", "3"]).optional(),
  deflWindFactor: pos.default(0.42),
  deflLimit: pos.default(180),
  Cb: pos.default(1),
  /** manufacturer table values (override the computed AISI S100 strengths) */
  table: z
    .object({
      Ma: pos.optional(),
      Mad: pos.optional(),
      Va: pos.optional(),
      Ix: pos.optional(),
      source: z.string(),
      verified: z.boolean(),
    })
    .optional(),
});

const openingMemberSchema = z.object({
  designation: z.string(),
  build: z.enum(["single", "backToBack", "boxed"]),
  track: z.string().optional(),
});

export const cfsOpeningSpecSchema = z.object({
  kind: z.literal("cfsOpening"),
  ...common,
  width: pos,
  headHeight: pos,
  /** 0 = door (no sill) */
  sillHeight: nonneg,
  wallHeight: pos,
  spacing: pos,
  Fy: pos,
  W: nonneg,
  windZone: z.union([z.literal(4), z.literal(5)]).optional(),
  deflWindFactor: pos.default(0.42),
  head: openingMemberSchema,
  sill: openingMemberSchema,
  /** n blank: the number of studs required */
  jamb: z.object({ designation: z.string(), n: z.number().int().min(1).optional() }),
  headDeflLimit: pos.default(360),
  jambDeflLimit: pos.default(600),
});

export const handCalcRowSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: z.string() }),
  z.object({
    type: z.literal("row"),
    label: z.string(),
    value: z.string(),
    ratio: nonneg.optional(),
    pass: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("table"),
    caption: z.string().optional(),
    head: z.array(z.string()),
    rows: z.array(z.array(z.string())),
  }),
]);

export const handCalcSpecSchema = z.object({
  kind: z.literal("handCalc"),
  ...common,
  title: z.string().default(""),
  /** printed sheet number, e.g. "11A" (blank = package sequence) */
  sheetLabel: z.string().optional(),
  /** member id this sheet follows in the package */
  follows: z.string().optional(),
  rows: z.array(handCalcRowSchema).default([]),
  result: z.string().default(""),
});

export const woodTrussSpecSchema = z.object({
  kind: z.literal("woodTruss"),
  ...common,
  type: z.enum(["fink", "howe", "king", "queen", "king-queen", "parallel", "custom"]),
  /** custom: joints (ft, origin at the left bearing) and members; bearings at the outer bottom-chord joints */
  customLayout: z
    .object({
      nodes: z.array(z.object({ x: z.number(), y: z.number(), top: z.boolean(), bottom: z.boolean() })),
      members: z.array(
        z.object({ a: z.number().int().min(0), b: z.number().int().min(0), group: z.enum(["TC", "BC", "WEB", "EV"]) }),
      ),
    })
    .optional(),
  span: pos,
  pitch: nonneg,
  depth: pos.optional(),
  panels: z.number().int().min(2).max(20).optional(),
  pattern: z.enum(["warren", "pratt"]).optional(),
  overhang: nonneg,
  spacing: pos,
  bearingLen: pos,
  tc: trussLumberSchema,
  bc: trussLumberSchema,
  web: trussLumberSchema,
  webBracing: z.enum(["none", "midpoint"]),
  roofDead: deadRefSchema,
  ceilingDead: deadRefSchema,
  atticLive: nonneg,
  roofLive: z.boolean(),
  snow: z.boolean(),
  windUplift: nonneg,
  windRoof: roofWindSchema.optional(),
  netSection: pos,
  joint: z.union([
    z.object({ type: z.literal("plate"), value: pos, zone: pos, source: z.string() }),
    z.object({ type: z.literal("nailed"), nail: z.string(), gusset: pos }),
    z.object({ type: z.literal("bolted"), D: pos, gusset: pos }),
  ]),
  deflection: deflectionSchema,
});

const steelTrussSectionSchema = z.object({ shape: z.string(), grade: z.string() });

const trussTensionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("welded") }),
  z.object({ kind: z.literal("gusset"), l: pos, slot: pos }),
  z.object({ kind: z.literal("entered") }),
]);

export const steelTrussSpecSchema = z.object({
  kind: z.literal("steelTruss"),
  ...common,
  pattern: z.enum([
    "king",
    "queen",
    "pratt",
    "howe",
    "warren",
    "fink",
    "double-fink",
    "fan",
    "modified-queen",
    "scissors",
    "north-light",
    "bowstring",
    "pitched-parallel",
  ]),
  span: pos,
  /** 0 allowed for a flat parallel-chord truss ("pitched-parallel" with a chord depth) */
  rise: nonneg,
  chordDepth: nonneg,
  overhang: nonneg,
  panels: z.number().int().min(4).max(16),
  spacing: pos,
  method: steelMethodSchema,
  sections: z.object({
    TC: steelTrussSectionSchema,
    BC: steelTrussSectionSchema,
    EV: steelTrussSectionSchema.optional(),
    V: steelTrussSectionSchema.optional(),
    D: steelTrussSectionSchema.optional(),
  }),
  topBracing: nonneg,
  bottomBracing: nonneg,
  roofDead: deadRefSchema,
  ceilingDead: deadRefSchema,
  roofLive: z.boolean(),
  snow: z.boolean(),
  windDown: nonneg,
  windUplift: nonneg,
  windRoof: roofWindSchema.optional(),
  selfWeight: z.boolean(),
  netArea: pos.max(1),
  U: pos.max(1),
  /** tension end connection of chords and webs (absent: the entered A_n / A_g and U) */
  tensionConn: z.object({ chord: trussTensionSchema, web: trussTensionSchema }).optional(),
  deflection: deflectionSchema,
});

/** the parts a concrete beam and a one-way slab share; h, cover, support (width along the span) in in. */
const flexuralSchema = {
  spans: z.array(pos).min(1).max(3),
  leftCantilever: nonneg.optional(),
  rightCantilever: nonneg.optional(),
  fixedLeft: z.boolean().optional(),
  fixedRight: z.boolean().optional(),
  extra: z.array(extraLoadSchema).default([]),
  h: pos,
  cover: pos,
  fc: pos,
  support: pos,
  deflection: deflectionSchema,
  /** share of the live load that stays on */
  sustained: nonneg.max(1).default(0.25),
  selfWeight: z.boolean().default(true),
};
const beamBarsSchema = z.object({ size: z.string(), count: z.number().int().min(2).max(12) });
const slabBarsSchema = z.object({ size: z.string(), spacing: pos });

/** CB: reinforced concrete beam (ACI 318-19) */
export const concreteBeamSpecSchema = z.object({
  kind: z.literal("concreteBeam"),
  ...common,
  ...flexuralSchema,
  b: pos,
  bottom: beamBarsSchema,
  top: beamBarsSchema,
  stirrup: z.object({ size: z.string(), end: pos, rest: pos }),
  area: z.array(areaLoadSchema).default([]),
  walls: z.array(wallAboveSchema).default([]),
});

/** S: reinforced concrete one-way slab, per foot of width */
export const concreteSlabSpecSchema = z.object({
  kind: z.literal("concreteSlab"),
  ...common,
  ...flexuralSchema,
  bottom: slabBarsSchema,
  top: slabBarsSchema,
  temp: slabBarsSchema,
  dead: deadRefSchema,
  live: liveRefSchema,
});

/** CC: tied rectangular concrete column, b along X and h along Y on plan (in) */
export const concreteColumnSpecSchema = z.object({
  kind: z.literal("concreteColumn"),
  ...common,
  b: pos,
  h: pos,
  bars: z.object({ size: z.string(), nb: z.number().int().min(2).max(8), nh: z.number().int().min(2).max(8) }),
  ties: z.object({ size: z.string(), spacing: pos }),
  cover: pos,
  fc: pos,
  height: pos,
  K: pos,
  ex: nonneg,
  ey: nonneg,
  extra: z.array(extraLoadSchema).default([]),
  selfWeight: z.boolean().default(true),
});

/** SG: slab on grade */
export const slabOnGradeSpecSchema = z.object({
  kind: z.literal("slabOnGrade"),
  ...common,
  h: pos,
  bars: slabBarsSchema,
  fc: pos,
  /** modulus of subgrade reaction, pci */
  k: pos,
  live: liveRefSchema,
  wheel: z.object({ P: nonneg, area: pos }).optional(),
  /** control joints, ft o.c. */
  joints: pos,
  base: z.string(),
  vapor: z.string(),
});

export const memberSpecSchema = z.discriminatedUnion("kind", [
  joistSpecSchema,
  rafterSpecSchema,
  ceilingJoistSpecSchema,
  ijoistSpecSchema,
  beamSpecSchema,
  wallSpecSchema,
  postSpecSchema,
  trussSpecSchema,
  connectorSpecSchema,
  footingSpecSchema,
  shearWallSpecSchema,
  shearPanelSpecSchema,
  steelBeamSpecSchema,
  steelColumnSpecSchema,
  basePlateSpecSchema,
  diaphragmSpecSchema,
  transferSpecSchema,
  upliftSpecSchema,
  ledgerSpecSchema,
  masonryWallSpecSchema,
  holdownFootingSpecSchema,
  tieInSpecSchema,
  woodConnectionSpecSchema,
  steelConnectionSpecSchema,
  woodTrussSpecSchema,
  steelTrussSpecSchema,
  retainingWallSpecSchema,
  guardPostSpecSchema,
  cfsWallSpecSchema,
  purlinSpecSchema,
  cfsOpeningSpecSchema,
  handCalcSpecSchema,
  sillAnchorSpecSchema,
  lintelSpecSchema,
  crawlSpaceSpecSchema,
  beamBearingSpecSchema,
  angleBraceSpecSchema,
  connectionSpecSchema,
  concreteBeamSpecSchema,
  concreteColumnSpecSchema,
  concreteSlabSpecSchema,
  slabOnGradeSpecSchema,
  stairSpecSchema,
]);

export const hardwareItemSchema = z.object({
  id: z.string(),
  model: z.string(),
  kind: z.enum(["holdown", "tie", "hanger", "post-cap", "post-base", "strap", "angle", "panel"]),
  manufacturer: z.string(),
  description: z.string(),
  fasteners: z.string(),
  report: z.string(),
  down: z
    .object({ "100": nonneg.optional(), "115": nonneg.optional(), "125": nonneg.optional(), "160": nonneg.optional() })
    .optional(),
  uplift: nonneg.optional(),
  F1: nonneg.optional(),
  F2: nonneg.optional(),
  tension: nonneg.optional(),
  deflection: nonneg.optional(),
  anchorDia: pos.optional(),
  minPost: pos.optional(),
  posts: z.array(z.object({ t: pos, w: pos, df: nonneg, spf: nonneg, defl: nonneg })).optional(),
  cl: nonneg.optional(),
  size: z.object({ seat: pos.optional(), post: pos.optional(), H: pos.optional() }).optional(),
  end: z.boolean().optional(),
  slope: z.boolean().optional(),
  panel: z
    .object({
      type: z.enum(["prefab", "portal"]),
      width: pos,
      height: pos,
      Vs: nonneg,
      Vw: nonneg,
      drift: nonneg.optional(),
      anchorT: nonneg.optional(),
    })
    .optional(),
  checked: z.boolean(),
  source: z.string(),
});

export const weightItemSchema = z.object({
  label: z.string(),
  kind: z.enum(["area", "wall", "lump"]),
  qty: nonneg,
  height: nonneg.optional(),
  assemblyId: z.string().optional(),
  psf: nonneg.optional(),
  sloped: z.boolean().optional(),
  W: nonneg.optional(),
  /** taken from the 3D model (lateral.fromModel), replaced when it changes */
  fromModel: z.boolean().optional(),
});

export const wallLineOpeningSchema = z.object({
  id: z.string(),
  label: z.string().default(""),
  type: z.enum(["door", "window"]),
  /** start along the line, ft */
  x: nonneg,
  /** width and height, ft */
  w: pos,
  h: pos,
  /** sill height above the floor, ft (windows) */
  sill: nonneg.default(0),
});

export const lateralSchema = z.object({
  enabled: z.boolean(),
  /**
   * plan size, roof, stories, seismic weights and wall lines are taken from the placed members and follow them
   * (src/lib/lateralModel.ts); origin: the plan point of the building corner that line positions and
   * shear wall x are measured from (absent: 0, 0)
   */
  fromModel: z.boolean().optional(),
  origin: z.object({ x: num, y: num }).optional(),
  system: z.enum(["wsp", "other"]),
  rho: pos,
  TL: pos,
  S1: nonneg.optional(),
  driftLowRise: z.boolean(),
  Lx: pos,
  Ly: pos,
  ridge: z.enum(["X", "Y"]),
  pitch: nonneg,
  roofRise: nonneg,
  Ke: pos,
  stories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      height: pos,
      items: z.array(weightItemSchema).default([]),
      /** rectangle of the diaphragm above, ft from the building corner, where it is not the whole plan */
      plan: z.object({ x: num, y: num, Lx: pos, Ly: pos }).optional(),
      /** apparent shear stiffness of the diaphragm above, kips/in (SDPWS Table 4.2A), semi-rigid analysis */
      diaphragmGa: pos.optional(),
    }),
  ),
  lines: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      storyId: z.string(),
      dir: z.enum(["X", "Y"]),
      trib: pos,
      pos: nonneg.optional(),
      /** wall line length, ft (elevation of the line on the shear-wall sheets), and its start from the building corner */
      length: pos.optional(),
      start: nonneg.optional(),
      /** door / window openings along the line, ft from the line start */
      openings: z.array(wallLineOpeningSchema).optional(),
      /** braced frame line: n tension-only X-braced bays of width b and height h, ft */
      bays: z.object({ n: z.number().int().min(1), width: pos, height: pos }).optional(),
    }),
  ),
  distribution: z.enum(["flexible", "rigid", "envelope", "semirigid"]).default("flexible"),
  com: z.object({ x: nonneg, y: nonneg }).optional(),
  /** MWFRS procedure: Ch. 28 Part 1 envelope or Ch. 27 Part 1 directional */
  windMethod: z.enum(["envelope", "directional"]).optional(),
  /** seismic procedure: §12.8 ELF or §12.14 simplified alternative */
  seismicMethod: z.enum(["elf", "simplified"]).optional(),
});

export const assemblySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["roof", "floor", "ceiling", "wall", "deck"]),
  basis: z.enum(["sloped", "horizontal", "wall"]),
  components: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      psf: nonneg,
      source: z.enum(["C3.1-1a", "typical", "computed", "user"]),
      overridden: z.boolean().optional(),
    }),
  ),
  designValue: nonneg.optional(),
});

export const structureSchema = z.object({
  id: z.string(),
  name: z.string(),
  levels: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        number: z.number().int().min(0),
        /** 3D model datum: elevation the level's walls and posts stand on (top of slab / subfloor), ft */
        elevation: num.optional(),
      }),
    )
    .min(1),
});

export const drawingSchema = z.object({
  id: z.string(),
  name: z.string(),
  pages: z.number().int().nonnegative(),
  addedAt: z.string(),
  /** sheet labels by page (e.g. "S-1"), entered or read from the title block */
  sheets: z.record(z.string()).default({}),
});

/** a plan under a level of the 3D model, to trace over by hand; the file stays in this browser (src/lib/pdfStore.ts) */
export const underlaySchema = z.object({
  id: z.string(),
  levelId: z.string(),
  /** key of the stored file, its name, and the page of a PDF */
  file: z.string(),
  name: z.string(),
  page: z.number().int().positive().default(1),
  /** plan point of the lower left corner of the sheet, ft; ft per unit of the file (PDF point, pixel, DXF unit) */
  x: num,
  y: num,
  scale: pos,
  /** degrees, counter-clockwise */
  rot: num.default(0),
  opacity: z.number().min(0).max(1).default(0.8),
  show: z.boolean().default(true),
  /** drawing snaps to its lines */
  snap: z.boolean().default(true),
});

/** a building section: a line on plan, seen with its first point on the left (src/lib/sectionCut.ts) */
export const sectionLineSchema = z.object({
  /** the letter in the section marker */
  name: z.string().min(1),
  x1: num,
  y1: num,
  x2: num,
  y2: num,
  /** finish grade, ft; absent: from the depth the footings are designed for, where the model agrees with it */
  grade: num.optional(),
});

export const reviewItemSchema = z.object({
  id: z.string(),
  drawingId: z.string(),
  page: z.number().int().positive(),
  sheet: z.string().default(""),
  /** what was read, e.g. "Rafter size R-1" */
  item: z.string(),
  value: z.string(),
  /** member / field it feeds, when linked */
  target: z.object({ memberId: z.string(), field: z.string() }).optional(),
  confirmed: z.boolean().default(false),
  note: z.string().default(""),
});

export const projectSchema = z.object({
  schemaVersion: z.literal(1),
  /** Software the file was last saved with (src/engine/version.ts). */
  software: z
    .object({
      engine: z.string(),
      engineHash: z.string(),
      data: z.string(),
      dataHash: z.string(),
      locked: z.boolean(),
    })
    .optional(),
  info: z.object({
    name: z.string(),
    address: z.string().default(""),
    jobRef: z.string().default(""),
    client: z.string().default(""),
    jurisdiction: z.string().default(""),
    preparedBy: z.string().default(""),
    checkedBy: z.string().default(""),
    approvedBy: z.string().default(""),
    date: z.string().default(""),
    revision: z.string().default("0"),
    /** engineering firm and its logo (image data URL) in the title-block corner; absent = no such cell */
    firm: z.string().optional(),
    logo: z
      .string()
      .regex(/^data:image\/(png|jpeg);base64,/)
      .optional(),
    /** construction type per the architectural drawings (printed on S0 general notes; blank = omitted) */
    constructionType: z.string().optional(),
    /** printed issue (absent = "final"): "final" = issued calculations (no VERIFY / review wording); "check" = working copy */
    issue: z.enum(["final", "check"]).optional(),
    /** final-issue switches (absent = on: client and job ref not printed, no design input log) */
    report: z
      .object({
        hideClient: z.boolean().optional(),
        hideJobRef: z.boolean().optional(),
        includeInputLog: z.boolean().optional(),
        /**
         * compact = every member's own worked calculation without the repeated blocks (default); full = every
         * calculation sheet with every block; typical = one calculation sheet per design, for its member with the
         * highest D/C; summary = short report, one result card per member
         */
        format: z.enum(["compact", "full", "typical", "summary"]).optional(),
        /** compact: print the load path, schedules and general notes (they go on the drawings) */
        drawingPages: z.boolean().optional(),
        /** 3D frame analysis sheet: list every node and element of the analysis input */
        frameInput: z.boolean().optional(),
        /** member note box colour (CSS colour; absent = black) */
        noteColor: z.string().optional(),
      })
      .optional(),
  }),
  cycleId: z.preprocess((v) => (typeof v === "string" && CYCLE_ALIASES[v]) || v, z.enum(CYCLE_IDS)),
  criteria: z.object({
    riskCategory: z.enum(["I", "II", "III", "IV"]),
    liveBasis: z.enum(["IRC", "IBC"]),
    roofLive: z.object({ L0: pos, reduce: z.boolean() }),
    snow: z.object({
      pg: nonneg,
      Ce: pos,
      Ct: pos,
      Is: pos,
      slippery: z.boolean(),
      W2: pos.optional(),
      /** where p_g comes from, e.g. "ASCE Hazard Tool, 2026-12-01" (ASCE 7-22 risk-targeted value) */
      pgSource: z.string().optional(),
    }),
    Kcr: pos,
    seismic: z.object({ SDS: nonneg, SD1: nonneg, siteClass: z.string(), SDC: z.string() }),
    wind: z.object({
      V: pos,
      exposure: z.enum(["B", "C", "D"]),
      Kzt: pos,
      /** mean roof height, ft, and roof pitch, in 12 (absent: from the lateral model) */
      h: pos.optional(),
      pitch: nonneg.optional(),
      /** ground elevation factor K_e (absent: lateral model value, else 1.0) */
      Ke: pos.optional(),
      /** Table 26.13-1: enclosed (GCpi ±0.18, default) or partially enclosed (±0.55) */
      enclosure: z.enum(["enclosed", "partial"]).optional(),
    }),
    soil: z.object({
      bearing: pos,
      source: z.string(),
      class: z.enum(["1", "2", "3", "4", "5"]).optional(),
      density: pos.default(120),
      frostDepth: nonneg.optional(),
      /** modulus of subgrade reaction k_s, lb/in³, for footings on soil springs (absent: from the bearing value) */
      ks: pos.optional(),
      /** fill compaction for the foundation notes (blank = "90 % relative compaction (ASTM D1557)") */
      compaction: z.string().optional(),
    }),
    concrete: z
      .object({
        fc: pos,
        fy: pos,
        cover: pos,
        /** ACI 318-19 Table 19.3.1.1 exposure classes (absent = F0 / S0 / W0 / C0) */
        exposure: z
          .object({
            F: z.enum(["F0", "F1", "F2", "F3"]),
            S: z.enum(["S0", "S1", "S2", "S3"]),
            W: z.enum(["W0", "W1", "W2"]),
            C: z.enum(["C0", "C1", "C2"]),
          })
          .optional(),
      })
      .default({ fc: 2500, fy: 60000, cover: 3 }),
  }),
  assemblies: z.array(assemblySchema),
  structures: z.array(structureSchema).min(1),
  members: z.array(memberSpecSchema),
  marks: z.record(z.string()),
  hardware: z.array(hardwareItemSchema).default([]),
  /** drawing index for the general notes sheet (sheet number, title) */
  drawingIndex: z.array(z.object({ number: z.string(), title: z.string() })).optional(),
  /** S0 sheet: per-panel replacement of the standard note text (data/s0Template.ts), keyed by panel title */
  s0Notes: z.record(z.string()).optional(),
  /**
   * details sheets selection, keyed by detail id (calculated and general typical details): leave a
   * detail out (on: false), add a general one (on: true), or move it to another sheet (cat)
   */
  detailSheets: z
    .record(
      z.object({
        on: z.boolean().optional(),
        cat: z.enum(["foundation", "lateral", "wall", "floor", "roof", "concrete", "steel"]).optional(),
      }),
    )
    .optional(),
  lateral: lateralSchema.optional(),
  /** print the 3D frame analysis sheet in the calculation package (absent / false: the package without it) */
  frameReport: z.boolean().optional(),
  /** 3D frame: footings on soil springs (absent: rigid supports) */
  footingSprings: z.boolean().optional(),
  /** 3D frame: concrete beams and columns cast together (absent: beams pinned on the columns) */
  rigidConcrete: z.boolean().optional(),
  /** print the 3D structural model sheet (absent / true: when the project has members placed on plan) */
  modelReport: z.boolean().optional(),
  /** print the building lateral analysis (3D rigid-diaphragm model: modal, drift, P-delta) in the package */
  buildingReport: z.boolean().optional(),
  /** add the framing plans and building sections drawn from the 3D model to the permit set */
  framingPlans: z.boolean().optional(),
  /** building sections cut through the 3D model */
  sections: z.array(sectionLineSchema).optional(),
  /** the drawings' structural grid lines (ft, plan origin) for the 3D model; none: grids follow the members */
  grids: z.array(z.object({ name: z.string(), x1: num, y1: num, x2: num, y2: num })).optional(),
  /** named sets of members of the 3D model, to select, show or hide together */
  groups: z.array(z.object({ name: z.string().min(1), ids: z.array(z.string()) })).optional(),
  drawings: z.array(drawingSchema).default([]),
  underlays: z.array(underlaySchema).optional(),
  review: z.array(reviewItemSchema).default([]),
  notes: z.string().default(""),
  /** drawing import: open items, conflicts and assumptions (shown in the app, not printed) */
  importLog: z.array(z.string()).optional(),
  /** slab-on-grade specification for the notes (thickened slabs are checked as pads) */
  slab: z
    .object({
      thickness: pos,
      reinforcement: z.string(),
      vaporRetarder: z.string(),
      base: z.string(),
      joints: z.string(),
    })
    .optional(),
});

export type Project = z.infer<typeof projectSchema>;
export type MemberSpec = z.infer<typeof memberSpecSchema>;
export type SectionLine = z.infer<typeof sectionLineSchema>;
export type JoistSpec = z.infer<typeof joistSpecSchema>;
export type RafterSpec = z.infer<typeof rafterSpecSchema>;
export type CeilingJoistSpec = z.infer<typeof ceilingJoistSpecSchema>;
export type IJoistSpec = z.infer<typeof ijoistSpecSchema>;
export type BeamSpec = z.infer<typeof beamSpecSchema>;
export type WallSpec = z.infer<typeof wallSpecSchema>;
export type PostSpec = z.infer<typeof postSpecSchema>;
export type TrussSpec = z.infer<typeof trussSpecSchema>;
export type ConnectorSpec = z.infer<typeof connectorSpecSchema>;
export type FootingSpec = z.infer<typeof footingSpecSchema>;
export type ShearWallSpec = z.infer<typeof shearWallSpecSchema>;
export type ShearPanelSpec = z.infer<typeof shearPanelSpecSchema>;
export type SteelBeamSpec = z.infer<typeof steelBeamSpecSchema>;
export type SteelColumnSpec = z.infer<typeof steelColumnSpecSchema>;
export type BasePlateSpec = z.infer<typeof basePlateSpecSchema>;
export type DiaphragmSpec = z.infer<typeof diaphragmSpecSchema>;
export type TransferSpec = z.infer<typeof transferSpecSchema>;
export type UpliftSpec = z.infer<typeof upliftSpecSchema>;
export type LedgerSpec = z.infer<typeof ledgerSpecSchema>;
export type MasonryWallSpec = z.infer<typeof masonryWallSpecSchema>;
export type HoldownFootingSpec = z.infer<typeof holdownFootingSpecSchema>;
export type TieInSpec = z.infer<typeof tieInSpecSchema>;
export type WoodConnectionSpec = z.infer<typeof woodConnectionSpecSchema>;
export type SteelConnectionSpec = z.infer<typeof steelConnectionSpecSchema>;
export type WoodTrussSpec = z.infer<typeof woodTrussSpecSchema>;
export type SteelTrussSpec = z.infer<typeof steelTrussSpecSchema>;
export type RetainingWallSpec = z.infer<typeof retainingWallSpecSchema>;
export type GuardPostSpec = z.infer<typeof guardPostSpecSchema>;
export type SillAnchorSpec = z.infer<typeof sillAnchorSpecSchema>;
export type LintelSpec = z.infer<typeof lintelSpecSchema>;
export type BeamBearingSpec = z.infer<typeof beamBearingSpecSchema>;
export type CrawlSpaceSpec = z.infer<typeof crawlSpaceSpecSchema>;
export type CfsWallSpec = z.infer<typeof cfsWallSpecSchema>;
export type PurlinSpec = z.infer<typeof purlinSpecSchema>;
export type CfsOpeningSpec = z.infer<typeof cfsOpeningSpecSchema>;
export type HandCalcSpec = z.infer<typeof handCalcSpecSchema>;
export type StairSpec = z.infer<typeof stairSpecSchema>;
export type AngleBraceSpec = z.infer<typeof angleBraceSpecSchema>;
export type ConnectionSpec = z.infer<typeof connectionSpecSchema>;
export type ConcreteBeamSpec = z.infer<typeof concreteBeamSpecSchema>;
export type ConcreteColumnSpec = z.infer<typeof concreteColumnSpecSchema>;
export type ConcreteSlabSpec = z.infer<typeof concreteSlabSpecSchema>;
export type SlabOnGradeSpec = z.infer<typeof slabOnGradeSpecSchema>;
export type LateralSpec = z.infer<typeof lateralSchema>;
export type WallLineOpening = z.infer<typeof wallLineOpeningSchema>;
export type HardwareSpec = z.infer<typeof hardwareItemSchema>;
export type LinkedLoad = z.infer<typeof linkedLoadSchema>;
export type ReviewItem = z.infer<typeof reviewItemSchema>;
export type DrawingMeta = z.infer<typeof drawingSchema>;
export type Structure = z.infer<typeof structureSchema>;

/** Closest allowed value to a mistyped one (case / punctuation first, then edit distance ≤ 1/3 of its length). */
export function closestOption(received: string, options: readonly string[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = options.find((o) => norm(o) === norm(received));
  if (exact) return exact;
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0];
      d[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const t = d[j];
        d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = t;
      }
    }
    return d[b.length];
  };
  const best = options
    .map((o) => ({ o, d: dist(norm(received), norm(o)) }))
    .reduce((a, b) => (b.d < a.d ? b : a), { o: "", d: Infinity });
  return best.d <= Math.max(1, norm(received).length / 3) ? best.o : undefined;
}

/** One validation issue as text; bad enum values list the allowed values and the closest match. */
export function issueText(i: z.ZodIssue): string {
  const at = i.path.join(".") || "(root)";
  if (i.code === "invalid_enum_value" || i.code === "invalid_union_discriminator") {
    const opts = i.options.map(String);
    const got = i.code === "invalid_enum_value" ? String(i.received) : undefined;
    const near = got !== undefined ? closestOption(got, opts) : undefined;
    return `${at}: ${got !== undefined ? `"${got}" is not allowed` : "invalid value"}${near ? ` — did you mean "${near}"?` : ""} Allowed: ${opts.join(", ")}`;
  }
  return `${at}: ${i.message}`;
}
