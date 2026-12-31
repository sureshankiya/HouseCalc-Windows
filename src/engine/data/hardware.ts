/**
 * Connector hardware catalogue — hold-downs, hurricane ties, hangers, post
 * caps / bases and straps. The catalogue is copied into each project so the
 * engineer can enter or correct values; every item carries a "checked" flag
 * and prints VERIFY until it is checked against the current manufacturer
 * catalogue / ICC-ES report.
 *
 * Capacities are allowable (ASD) loads for DF-L / SP framing, by load-duration
 * column as published (100 = floor, 115 = snow, 125 = roof, 160 = wind / seismic).
 * Values are entered only where the published value is known; blank values must
 * be entered by the engineer before the connector can be checked.
 */

export type HardwareKind = "holdown" | "tie" | "hanger" | "post-cap" | "post-base" | "strap" | "angle" | "panel";

export const HARDWARE_KIND_LABEL: Record<HardwareKind, string> = {
  holdown: "Hold-down",
  tie: "Hurricane / rafter tie",
  hanger: "Joist / beam hanger",
  "post-cap": "Post cap",
  "post-base": "Post base",
  strap: "Strap tie",
  angle: "Framing angle / clip",
  panel: "Prefabricated shear panel / portal frame",
};

export interface HoldownPost {
  t: number;
  w: number;
  df: number;
  spf: number;
  defl: number;
}

export interface HardwareItem {
  id: string;
  model: string;
  kind: HardwareKind;
  manufacturer: string;
  description: string;
  fasteners: string;
  report: string;
  /** downward allowable load by duration column, lb */
  down?: Partial<Record<"100" | "115" | "125" | "160", number>>;
  /** uplift allowable load, C_D = 1.6, lb */
  uplift?: number;
  /** lateral allowable loads, C_D = 1.6, lb */
  F1?: number;
  F2?: number;
  /** tension allowable load (hold-downs, straps), C_D = 1.6, lb */
  tension?: number;
  /** device deflection at the allowable tension (hold-downs), in */
  deflection?: number;
  /** anchor diameter (hold-downs), in */
  anchorDia?: number;
  /** minimum post / end-member thickness (hold-downs), in */
  minPost?: number;
  /**
   * hold-downs: allowable tension by post size, t = thickness along the screws (ESR-2330 Table 1B), w = least width
   * (in; the catalog writes the post as w x t, e.g. 3-1/2 x 7-1/4 for HDU14 on a 4x8), DF/SP and SPF/HF
   * values (lb, C_D = 1.6) and the deflection at the allowable load (in). A post smaller than every row is not listed.
   */
  posts?: HoldownPost[];
  /** hold-downs: anchor centerline from the face of the post (catalog CL), in */
  cl?: number;
  /** member it is made for, in: inside width of a hanger seat or cap saddle, post width of a cap or base, hanger height */
  size?: { seat?: number; post?: number; H?: number };
  /** cap for the end of a beam (one-sided) */
  end?: boolean;
  /** hanger with a sloped seat, for rafters at a ridge beam */
  slope?: boolean;
  /** prefabricated shear panel / portal frame: size (in), allowable in-plane shears (ASD, lb),
   *  drift at the allowable seismic shear (in), allowable anchor tension (lb) */
  panel?: {
    type: "prefab" | "portal";
    width: number;
    height: number;
    Vs: number;
    Vw: number;
    drift?: number;
    anchorT?: number;
  };
  checked: boolean;
  source: string;
}

const SIMPSON = "Simpson Strong-Tie";
const CAT = "Simpson Strong-Tie Wood Construction Connectors catalog (DF/SP)";
/** checked 2026-10-09 against the Simpson catalogue pages (C-C-2019 / C-C-2017 HDU, HTT, CS tables, DF/SP) */
const CAT19 = "Simpson Strong-Tie C-C-2019 catalog (DF/SP) — checked 2026-10-09; confirm against the current edition";

/** hold-down with per-post rows [t, w, DF/SP, SPF/HF, deflection]; `tension` is the smallest-post DF/SP value */
const hd = (
  model: string,
  rows: Array<[number, number, number, number, number]>,
  anchorDia: number,
  fasteners: string,
  cl: number,
): HardwareItem => {
  const posts = rows.map(([t, w, df, spf, defl]) => ({ t, w, df, spf, defl }));
  return {
    id: model,
    model,
    kind: "holdown",
    manufacturer: SIMPSON,
    description: `${model} hold-down`,
    fasteners,
    report: "ICC-ES ESR-2330",
    tension: posts[0].df,
    deflection: posts[0].defl,
    anchorDia,
    minPost: posts[0].t,
    posts,
    cl,
    checked: true,
    source: HDU_SRC,
  };
};

/** checked 2026-12-31: Simpson HDU/DTT load table (DF/SP and SPF/HF by post) and ICC-ES ESR-2330 (May 2026) Table 1B */
const HDU_SRC =
  "Simpson Strong-Tie HDU/DTT load table and ICC-ES ESR-2330 (reissued May 2026) — checked 2026-12-31; confirm against the current edition";

/** the row a post fits: the highest DF/SP value whose t and w the post meets; undefined if none */
export function holdownRow(item: HardwareItem, t: number, w: number): HoldownPost | undefined {
  const fits = (item.posts ?? []).filter((r) => t >= r.t - 1e-6 && w >= r.w - 1e-6);
  return fits.reduce<HoldownPost | undefined>((a, r) => (!a || r.df > a.df ? r : a), undefined);
}

/** SPF and Hem-Fir framing take the SPF/HF column */
export const spfHf = (species: string) => species === "SPF" || species === "HF";

const blank = (
  model: string,
  kind: HardwareKind,
  description: string,
  fasteners: string,
  report = "",
): HardwareItem => ({
  id: model,
  model,
  kind,
  manufacturer: SIMPSON,
  description,
  fasteners,
  report,
  checked: false,
  source: `${CAT} — enter the published values`,
});

const ESR = (no: string, date: string) => `ICC-ES ${no} (reissued ${date}), DF/SP`;
const FACE = ESR("ESR-2552", "April 2026");
/** face-mount hanger: seat width and height (in), nails header / joist, uplift, down at C_D 1.0, 1.15, 1.25 */
const hanger = (
  model: string,
  W: number,
  H: number,
  nails: string,
  uplift: number,
  down: [number, number, number],
  use: string,
): HardwareItem => ({
  id: model,
  model,
  kind: "hanger",
  manufacturer: SIMPSON,
  description: `${model} face-mount hanger, ${use}`,
  fasteners: nails,
  report: "ICC-ES ESR-2552",
  uplift,
  down: { "100": down[0], "115": down[1], "125": down[2] },
  size: { seat: W, H },
  checked: true,
  source: FACE,
});
const nails = (header: number, joist: number, d: "10d" | "16d") =>
  `(${header}) ${d} common to the header, (${joist}) ${d} common to the joist`;
/** field-sloped rafter hanger LRUZ at a ridge beam, 10d nails */
const ridgeHanger = (
  model: string,
  H: number,
  joist: number,
  header: number,
  uplift: number,
  down: [number, number, number],
  use: string,
): HardwareItem => ({
  ...hanger(model, 1.5625, H, nails(header, joist, "10d"), uplift, down, use),
  description: `${model} field-sloped rafter hanger, ${use}`,
  report: "ICC-ES ESR-2551",
  slope: true,
  source: ESR("ESR-2551", "February 2026"),
});
/** I-joist hanger IUS (ESR-2552 Table 15B): the load goes by the header nails */
const IUS: Record<number, [number, number, number]> = {
  8: [950, 1080, 1165],
  10: [1185, 1345, 1455],
  12: [1420, 1615, 1745],
  14: [1660, 1805, 1805],
};
const ius = (W: number, name: string, first: number): HardwareItem[] =>
  (
    [
      [9.5, "9.5", first],
      [11.875, "11.88", first + 2],
      [14, "14", 12],
      [16, "16", 14],
    ] as [number, string, number][]
  ).map(([H, d, n]) =>
    hanger(
      `IUS${name}/${d}`,
      W,
      H,
      `(${n}) 10d common to the header`,
      70,
      IUS[n],
      `${d.replace(".88", "-7/8").replace(".5", "-1/2")} in. I-joist`,
    ),
  );
/** column cap for a continuous beam (CCQ) and for the end of a beam (ECCQ): beam and post width, uplift, down */
const cap = (model: string, beam: number, post: number, uplift: number, down: number, end = false): HardwareItem => ({
  id: model,
  model: `${model}SDS2.5`,
  kind: "post-cap",
  manufacturer: SIMPSON,
  description: `${model} column cap, ${end ? "end of beam" : "continuous beam"}`,
  fasteners: `(${end ? 14 : 16}) SDS 1/4 x 2-1/2 in. screws to the beam, (14) to the post`,
  report: "ICC-ES ESR-2604",
  uplift,
  down: { "100": down },
  size: { seat: beam, post },
  ...(end ? { end } : {}),
  checked: true,
  source: ESR("ESR-2604", "January 2026, revised July 2026"),
});
const base = (model: string, post: number, uplift: number, down: number, n: number, anchors: string): HardwareItem => ({
  id: model,
  model: `${model}Z`,
  kind: "post-base",
  manufacturer: SIMPSON,
  description: `${model}Z adjustable post base with standoff`,
  fasteners: `(${n}) 16d common to the post, ${anchors} dia. anchor bolt${anchors.startsWith("(2)") ? "s" : ""}`,
  report: "ICC-ES ESR-1622",
  uplift,
  down: { "100": down },
  size: { post },
  checked: true,
  source: ESR("ESR-1622", "January 2026, revised April 2026"),
});
const tie = (model: string, use: string, fasteners: string, uplift: number, F1: number, F2: number): HardwareItem => ({
  id: model,
  model,
  kind: "tie",
  manufacturer: SIMPSON,
  description: `${model} hurricane tie, ${use}`,
  fasteners,
  report: "ICC-ES ESR-2613",
  uplift,
  F1,
  F2,
  checked: true,
  source: ESR("ESR-2613", "June 2026"),
});
const strap = (model: string, description: string, fasteners: string, tension: number): HardwareItem => ({
  id: model,
  model,
  kind: "strap",
  manufacturer: SIMPSON,
  description,
  fasteners,
  report: "ICC-ES ESR-2105",
  tension,
  checked: true,
  source: ESR("ESR-2105", "January 2026"),
});
const clip = (model: string, description: string, fasteners: string, F1: number, F2?: number): HardwareItem => ({
  id: model,
  model,
  kind: "angle",
  manufacturer: SIMPSON,
  description,
  fasteners,
  report: "ICC-ES ESR-3096",
  F1,
  ...(F2 ? { F2 } : {}),
  checked: true,
  source: ESR("ESR-3096", "January 2026"),
});

export function defaultHardware(): HardwareItem[] {
  return [
    hd("HDU2-SDS2.5", [[3, 3.5, 3075, 2215, 0.088]], 0.625, "(6) SDS 1/4 × 2-1/2 in.", 1.3125),
    hd("HDU4-SDS2.5", [[3, 3.5, 4565, 3285, 0.114]], 0.625, "(10) SDS 1/4 × 2-1/2 in.", 1.3125),
    hd("HDU5-SDS2.5", [[3, 3.5, 5645, 4340, 0.115]], 0.625, "(14) SDS 1/4 × 2-1/2 in.", 1.3125),
    hd(
      "HDU8-SDS2.5",
      [
        [3, 3.5, 6765, 5820, 0.11],
        [3.5, 3.5, 6970, 5995, 0.116],
        [4.5, 3.5, 7870, 6580, 0.113],
      ],
      0.875,
      "(20) SDS 1/4 × 2-1/2 in.",
      1.375,
    ),
    hd(
      "HDU11-SDS2.5",
      [
        [5.5, 3.5, 9535, 8030, 0.137],
        [7.25, 3.5, 11175, 9610, 0.137],
      ],
      1.0,
      "(30) SDS 1/4 × 2-1/2 in.",
      1.375,
    ),
    // 4x6: either face (catalog footnote 2)
    hd(
      "HDU14-SDS2.5",
      [
        [3.5, 5.5, 10770, 9260, 0.122],
        [5.5, 3.5, 10770, 9260, 0.122],
        [7.25, 3.5, 14390, 12375, 0.177],
        [5.5, 5.5, 14445, 12425, 0.172],
      ],
      1.0,
      "(36) SDS 1/4 × 2-1/2 in., heavy-hex anchor nut",
      1.5625,
    ),
    {
      id: "HTT4",
      model: "HTT4",
      kind: "holdown",
      manufacturer: SIMPSON,
      description: "HTT4 tension tie (nailed; 4,455 lb with (18) #10 × 1-1/2 in. SD screws)",
      fasteners: "(18) 0.162 × 2-1/2 in. nails",
      report: "ICC-ES ESR-2613",
      tension: 4235,
      deflection: 0.123,
      anchorDia: 0.625,
      minPost: 3,
      checked: true,
      source: CAT19,
    },
    {
      id: "H2.5A",
      model: "H2.5A",
      kind: "tie",
      manufacturer: SIMPSON,
      description: "H2.5A hurricane tie, rafter / truss to plate",
      fasteners: "(10) 8d × 1-1/2 in. nails",
      report: "ICC-ES ESR-2613",
      uplift: 535,
      F1: 110,
      F2: 110,
      checked: false,
      source: `${CAT} — F1 / F2 110 lb confirmed (C-C-2019); uplift 535 lb (C-2008) is below the C-C-2019 value of 565 lb with 0.131 × 2-1/2 in. nails — confirm the fastener used`,
    },
    {
      id: "CS16",
      model: "CS16",
      kind: "strap",
      manufacturer: SIMPSON,
      description: "CS16 coiled strap, 16 ga",
      fasteners: "(20) 0.148 × 2-1/2 in. nails (11 in. end length) or (22) 0.131 × 2-1/2 in. (13 in.)",
      report: "ICC-ES ESR-2105",
      tension: 1705,
      checked: true,
      source: CAT19,
    },
    hanger("LUS26", 1.5625, 4.75, nails(4, 4, "10d"), 1165, [865, 990, 1060], "2x6"),
    hanger("LUS28", 1.5625, 6.625, nails(6, 4, "10d"), 1165, [1100, 1260, 1350], "2x8"),
    hanger("LUS210", 1.5625, 7.8125, nails(8, 4, "10d"), 1165, [1335, 1530, 1640], "2x10, 2x12"),
    hanger("HUS28", 1.625, 7.0625, nails(22, 8, "16d"), 1760, [4095, 4095, 4095], "2x8, 2x10"),
    hanger("HUS210", 1.625, 9.0625, nails(30, 10, "16d"), 2635, [5450, 5795, 5830], "2x10, 2x12"),
    hanger("LUS26-2", 3.125, 4.9375, nails(4, 4, "16d"), 1060, [1030, 1170, 1265], "(2) 2x6"),
    hanger("LUS28-2", 3.125, 7, nails(6, 4, "16d"), 1060, [1315, 1490, 1610], "(2) 2x8"),
    hanger("LUS210-2", 3.125, 8.9375, nails(8, 6, "16d"), 1445, [1830, 2075, 2245], "(2) 2x10"),
    hanger("LUS214-2", 3.125, 10.9375, nails(10, 6, "16d"), 1445, [2110, 2395, 2590], "(2) 2x12, (2) 2x14"),
    hanger("HHUS210-2", 3.3125, 9.125, nails(30, 10, "16d"), 3550, [5690, 6420, 6485], "(2) 2x10, (2) 2x12"),
    hanger("LUS210-3", 4.625, 8.8125, nails(8, 6, "16d"), 1445, [1830, 2075, 2245], "(3) 2x10"),
    hanger("HGUS210-3", 4.9375, 9.1875, nails(46, 16, "16d"), 4095, [9100, 9100, 9100], "(3) 2x10, (3) 2x12"),
    hanger("LUS46", 3.5625, 4.75, nails(4, 4, "16d"), 1060, [1030, 1170, 1265], "4x6"),
    hanger("LUS48", 3.5625, 6.75, nails(6, 4, "16d"), 1060, [1315, 1490, 1610], "4x8"),
    hanger("LUS410", 3.5625, 8.75, nails(8, 6, "16d"), 1445, [1830, 2075, 2245], "4x10, 4x12"),
    hanger("LUS414", 3.5625, 10.75, nails(10, 6, "16d"), 1445, [2110, 2395, 2590], "4x12, 4x14"),
    hanger("HHUS48", 3.625, 7.125, nails(22, 8, "16d"), 1760, [4255, 4800, 5165], "4x8, 4x10"),
    hanger("HHUS410", 3.625, 9, nails(30, 10, "16d"), 3550, [5690, 6420, 6485], "3-1/2 in. beam, 9 to 15 in. deep"),
    hanger(
      "HGUS410",
      3.625,
      9.0625,
      nails(46, 16, "16d"),
      4095,
      [9100, 9100, 9100],
      "3-1/2 in. beam, 9-1/4 to 15 in. deep",
    ),
    hanger(
      "HGUS412",
      3.625,
      10.4375,
      nails(56, 20, "16d"),
      5205,
      [11915, 13330, 14290],
      "3-1/2 in. beam, 11-1/4 to 17 in. deep",
    ),
    hanger("HHUS5.50/10", 5.5, 9, nails(30, 10, "16d"), 3550, [5690, 6420, 6485], "5-1/2 in. beam, 9 to 15 in. deep"),
    hanger(
      "HGUS5.50/10",
      5.5,
      8.9375,
      nails(46, 16, "16d"),
      4095,
      [9100, 9100, 9100],
      "5-1/2 in. beam, 9 to 14 in. deep",
    ),
    hanger(
      "HGUS5.50/12",
      5.5,
      10.5,
      nails(56, 20, "16d"),
      5205,
      [11915, 13330, 14290],
      "5-1/2 in. beam, 11 to 17 in. deep",
    ),
    hanger(
      "HGUS5.25/12",
      5.25,
      10.625,
      nails(56, 20, "16d"),
      5205,
      [11915, 13330, 14290],
      "5-1/4 in. beam, 11 to 17 in. deep",
    ),
    ridgeHanger("LRU26Z", 5.25, 5, 4, 600, [865, 990, 990], "2x6"),
    ridgeHanger("LRU28Z", 6.9375, 5, 6, 805, [1050, 1050, 1050], "2x8"),
    ridgeHanger("LRU210Z", 8.1875, 7, 6, 1015, [1295, 1480, 1495], "2x10"),
    ridgeHanger("LRU212Z", 10.6875, 7, 6, 1305, [1295, 1430, 1430], "2x12"),
    ...ius(1.875, "1.81", 8),
    ...ius(2.125, "2.06", 8),
    ...ius(2.4375, "2.37", 8),
    ...ius(3.625, "3.56", 10),
    cap("CCQ44", 3.625, 3.625, 5370, 19020),
    cap("CCQ46", 3.625, 5.5, 6785, 24065),
    cap("CCQ5-6", 5.25, 5.5, 6785, 28190),
    cap("CCQ64", 5.5, 3.625, 5370, 28585),
    cap("CCQ66", 5.5, 5.5, 6785, 33275),
    cap("CCQ68", 5.5, 7.5, 6785, 37815),
    cap("ECCQ44", 3.625, 3.625, 3785, 7655, true),
    cap("ECCQ46", 3.625, 5.5, 3785, 12030, true),
    cap("ECCQ5-6", 5.25, 5.5, 5355, 17615, true),
    cap("ECCQ64", 5.5, 3.625, 3785, 12030, true),
    cap("ECCQ66", 5.5, 5.5, 3785, 18905, true),
    cap("ECCQ68", 5.5, 7.5, 3785, 25780, true),
    blank("BC4", "post-cap", "BC4 post cap, 4x post", "per catalog"),
    blank("BC6", "post-cap", "BC6 post cap, 6x post", "per catalog"),
    base("ABU44", 3.5625, 1900, 7570, 12, "5/8 in."),
    base("ABU46", 3.5625, 2405, 12520, 12, "5/8 in."),
    base("ABU66", 5.5, 2475, 18205, 12, "5/8 in."),
    base("ABU88", 7.5, 2570, 22405, 18, "(2) 5/8 in."),
    clip("A35", "A35 framing angle", "(12) SD #9 x 1-1/2 in. screws", 695, 845),
    clip("LTP4", "LTP4 lateral tie plate", "(12) SD #9 x 1-1/2 in. screws", 910),
    tie(
      "H1",
      "rafter / truss to plates",
      '(6) 0.131" x 1-1/2" to the rafter, (4) 0.131" x 2-1/2" to the plates',
      470,
      510,
      190,
    ),
    tie("H1A", "rafter / truss to plates", '(4) 0.131" x 1-1/2" to the rafter, (4) to the plates', 545, 420, 265),
    tie("H10A", "rafter / truss to plates", '(9) 0.148" x 1-1/2" to the rafter, (9) to the plates', 1040, 565, 285),
    strap("LSTA24", "LSTA24 strap tie, 20 ga x 24 in.", "(18) 10d x 2-1/2 in. common, half in each member", 1235),
    strap("MSTA36", "MSTA36 strap tie, 16 ga x 36 in.", "(26) 10d x 2-1/2 in. common, half in each member", 2050),
    strap("MSTC40", "MSTC40 strap tie, 16 ga x 40-1/4 in.", "(52) 16d sinkers, half in each member", 4735),
    strap("CMST14", "CMST14 coiled strap, 14 ga", "(56) 16d x 2-1/2 in. common, half in each member", 6475),
  ];
}

/**
 * Allowable downward load for a load-duration factor. Published columns are
 * used directly; C_D = 0.9 takes 0.9 × the 100 column; a missing column falls
 * back to the next lower published column (conservative).
 */
export function downCapacity(h: HardwareItem, CD: number): number | undefined {
  const d = h.down;
  if (!d) return undefined;
  const cols: Array<[number, "100" | "115" | "125" | "160"]> = [
    [1.0, "100"],
    [1.15, "115"],
    [1.25, "125"],
    [1.6, "160"],
  ];
  if (CD < 1) return d["100"] !== undefined ? d["100"] * CD : undefined;
  let best: number | undefined;
  for (const [cd, k] of cols) if (cd <= CD + 1e-9 && d[k] !== undefined) best = d[k];
  return best;
}

export const hardwareLabel = (h: HardwareItem) => `${h.manufacturer} ${h.model}`;
