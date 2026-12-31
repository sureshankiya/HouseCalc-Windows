/**
 * House report composition: the ordered list of sheets (plan §11) with sheet
 * numbers, used by the report renderer, the table of contents and the
 * package navigator. Members are grouped roof first, then floors from the top
 * down; within a level: rafters, ceiling joists, ridge beams, beams and
 * headers, joists, I-joists.
 */

import { inputChecks } from "@/lib/inputChecks";
import { BEAMS, POSTS, STANDING } from "@/lib/kinds";
import { findLoadPath, type RawHit } from "@/lib/loadPath";
import { footOnFraming } from "@/lib/stairs";
import { exposureRequirements } from "@/engine/data/concreteExposure";
import type { AnyResult, MemberSpec, Project, ProjectDesign } from "@/engine/project";
import { duplicateMarks } from "@/engine/project";
import { onLine } from "@/engine/project/skew";
import { markRanges } from "@/engine/core/fmt";

export type SheetKind =
  | "cover"
  | "summary"
  | "criteria"
  | "loads"
  | "model"
  | "lateral"
  | "member"
  | "member-summary"
  | "loadpath"
  | "frame"
  | "building"
  | "schedules"
  | "general-notes"
  | "assumptions";

export interface SheetEntry {
  key: string;
  kind: SheetKind;
  /** title-block "Section" */
  section: string;
  /** contents line */
  title: string;
  memberId?: string;
  /** the members on a results sheet (summary report) or covered by a typical calculation (the governing one first) */
  memberIds?: string[];
  group?: string;
  sheetNo: number;
  /** printed sheet number: the sequence, or a hand-calc sheet's own label (e.g. "11A") */
  label: string;
}

const KIND_ORDER: Record<string, number> = {
  truss: 0,
  rafter: 0,
  ceilingJoist: 1,
  ridge: 2,
  beam: 3,
  header: 3,
  flush: 3,
  dropped: 3,
  joist: 4,
  ijoist: 5,
  wall: 6,
  post: 7,
  shearWall: 8,
  shearPanel: 8.1,
  connector: 9,
  footing: 10,
  steelBeam: 3,
  steelColumn: 7,
  basePlate: 7.5,
  ledger: 4.5,
  diaphragm: 7.8,
  transfer: 8.5,
  uplift: 9.5,
  masonryWall: 9.8,
  holdownFooting: 10.5,
  tieIn: 10.8,
  woodConnection: 9.2,
  steelConnection: 7.6,
  woodTruss: 1,
  steelTruss: 1.2,
  retainingWall: 10.9,
  guardPost: 4.6,
  cfsWall: 6.5,
  purlin: 1.3,
  cfsOpening: 6.6,
  handCalc: 12,
  sillAnchor: 9.7,
  lintel: 9.9,
  crawlSpace: 11,
  beamBearing: 9.95,
  angleBrace: 7.2,
  connection: 7.3,
};

function orderKey(m: MemberSpec): number {
  return m.kind === "beam" ? KIND_ORDER[m.role] : KIND_ORDER[m.kind];
}

export function levelGroups(p: Project): Array<{ key: string; title: string; members: MemberSpec[] }> {
  const groups: Array<{ key: string; title: string; members: MemberSpec[] }> = [];
  for (const s of p.structures) {
    const levels = [...s.levels].sort((a, b) => b.number - a.number);
    for (const lv of levels) {
      const members = p.members
        .filter((m) => m.structureId === s.id && m.levelId === lv.id)
        .sort((a, b) => orderKey(a) - orderKey(b) || a.mark.localeCompare(b.mark, undefined, { numeric: true }));
      if (members.length)
        groups.push({
          key: `${s.id}:${lv.id}`,
          title: `${p.structures.length > 1 ? `${s.name} — ` : ""}${lv.name}`,
          members,
        });
    }
  }
  const placed = new Set(groups.flatMap((g) => g.members.map((m) => m.id)));
  const loose = p.members.filter((m) => !placed.has(m.id));
  if (loose.length) groups.push({ key: "unassigned", title: "Unassigned level", members: loose });
  return groups;
}

/** the 3D structural model sheet: from two walls, beams or posts placed on plan */
export const modelAvailable = (p: Project) =>
  p.members.filter((m) => m.plan && (STANDING.has(m.kind) || BEAMS.has(m.kind))).length >= 2;
const modelSheet = (p: Project) =>
  p.modelReport !== false && modelAvailable(p)
    ? [
        {
          key: "model",
          kind: "model" as const,
          section: "3D structural model",
          title: "3D structural model — framing, bearing and shear walls, foundation",
        },
      ]
    : [];

export type ReportFormat = NonNullable<NonNullable<Project["info"]["report"]>["format"]>;

/** summary report: cover, contents and member summary, criteria, result cards by level, schedules */
function summaryPackage(p: Project): SheetEntry[] {
  const out: Omit<SheetEntry, "sheetNo" | "label">[] = [
    { key: "cover", kind: "cover", section: "Cover", title: "Cover — project, code cycle, Engineer of Record" },
    {
      key: "summary",
      kind: "summary",
      section: "Contents & summary",
      title: "Table of contents, member summary and package checks",
    },
    { key: "criteria", kind: "criteria", section: "Design criteria", title: "Design criteria" },
    ...modelSheet(p),
    ...levelGroups(p).map((g) => ({
      key: `results-${g.key}`,
      kind: "member-summary" as const,
      section: `Member results — ${g.title}`,
      title: `Member results — ${g.title} (${g.members.length})`,
      memberIds: g.members.map((m) => m.id),
      group: g.title,
    })),
    {
      key: "schedules",
      kind: "schedules",
      section: "Schedules",
      title: "Framing, beam, wall, post, shear wall, hold-down, connector and foundation schedules",
    },
  ];
  return out.map((s, i) => ({ ...s, sheetNo: i + 1, label: String(i + 1) }));
}

/** members of one design: same kind and callout but for their lengths (a wall also by its lateral load) */
const designKey = (r: AnyResult) =>
  [
    r.kind,
    r.title,
    r.kind === "handCalc" ? r.id : "",
    r.kind === "wall" ? (r.wind ? "wind" : "") : "",
    (r.kind === "connector" ? r.callout.replace(/ at .*$/, "") : r.callout).replace(/[\d.]+(′-[\d/-]+[″"]| ft\b)/g, ""),
  ].join("|");

/** compact report: members that print the same sheet (same callout with its lengths, ratio and reactions) */
const sameKey = (r: AnyResult) =>
  [
    r.kind,
    r.title,
    r.callout,
    r.pass,
    r.governing.ratio.toFixed(3),
    r.reactions.map((x) => `${x.x.toFixed(2)}:${x.maxDown.toFixed(0)}:${x.minNet.toFixed(0)}`).join(","),
  ].join("|");

/** typical report: the members covered by each calculation sheet, by the id of the one that governs */
export function typicalGroups(p: Project, design: ProjectDesign, key = designKey): Map<string, string[]> {
  const groups = new Map<string, AnyResult[]>();
  for (const m of p.members) {
    const r = design.outcomes.get(m.id)?.result;
    if (r) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  }
  return new Map(
    [...groups.values()].map((g) => {
      const top = g.reduce((a, b) =>
        a.pass !== b.pass ? (a.pass ? b : a) : b.governing.ratio > a.governing.ratio ? b : a,
      );
      return [top.id, [top.id, ...g.filter((r) => r !== top).map((r) => r.id)]];
    }),
  );
}

export function buildPackage(p: Project, design: ProjectDesign, format: ReportFormat = "full"): SheetEntry[] {
  if (format === "summary") return summaryPackage(p);
  const out: Omit<SheetEntry, "sheetNo" | "label">[] = [
    { key: "cover", kind: "cover", section: "Cover", title: "Cover — project, code cycle, Engineer of Record" },
    {
      key: "summary",
      kind: "summary",
      section: "Contents & summary",
      title: "Table of contents, member summary and package checks",
    },
    { key: "criteria", kind: "criteria", section: "Design criteria", title: "Design criteria" },
    { key: "loads", kind: "loads", section: "Design loads", title: "Dead, live, roof live and snow loads" },
    ...modelSheet(p),
  ];
  if (p.lateral?.enabled)
    out.push({
      key: "lateral",
      kind: "lateral",
      section: "Lateral analysis",
      title: "Seismic (ELF) and wind (MWFRS) story forces, wall-line distribution",
    });
  if (p.lateral?.enabled && p.buildingReport)
    out.push({
      key: "building",
      kind: "building",
      section: "Building lateral analysis",
      title: "3D rigid-diaphragm model — modal periods, story drift, torsion, P-delta, wall-line forces",
    });
  const typical =
    format === "typical"
      ? typicalGroups(p, design)
      : format === "compact"
        ? typicalGroups(p, design, sameKey)
        : undefined;
  for (const g of levelGroups(p)) {
    for (const m of g.members) {
      const o = design.outcomes.get(m.id);
      const covers = typical?.get(m.id);
      if (typical && o?.result && !covers) continue;
      const title = o?.result
        ? `${m.mark} — ${o.result.title}: ${o.result.callout}`
        : `${m.mark} — ${o?.error ? "ERROR" : "not designed"}`;
      out.push({
        key: `m-${m.id}`,
        kind: "member",
        section: `${m.mark} — ${o?.result?.title ?? m.kind}${
          covers && covers.length > 1
            ? format === "compact"
              ? ` (also ${markRanges(covers.slice(1).map((id) => design.outcomes.get(id)!.spec.mark)).join(", ")})`
              : ` (typical of ${covers.length})`
            : ""
        }`,
        title,
        memberId: m.id,
        ...(covers && covers.length > 1 ? { memberIds: covers } : {}),
        group: g.title,
      });
    }
  }
  // compact: the load path, schedules and notes go on the drawings; the load path prints while a reaction is open
  const drawing = format !== "compact" || !!p.info.report?.drawingPages;
  const openPath =
    !drawing && packageChecks(p, design).some((c) => !c.ok && /not yet carried|without a connector/.test(c.text));
  out.push(
    {
      key: "loadpath",
      kind: "loadpath",
      section: "Load path",
      title: "Load-path summary — reactions carried from roof to foundation",
    },
    ...(p.frameReport && frameAvailable(p)
      ? [
          {
            key: "frame",
            kind: "frame" as const,
            section: "3D frame analysis",
            title: "3D frame analysis — whole structure, member design vs frame, final results",
          },
        ]
      : []),
    {
      key: "schedules",
      kind: "schedules",
      section: "Schedules",
      title: "Framing, beam, wall, post, shear wall, hold-down, connector and foundation schedules",
    },
    {
      key: "general-notes",
      kind: "general-notes",
      section: "General notes",
      title: "General structural notes and specific notes",
    },
  );
  if (!drawing)
    for (let i = out.length - 1; i >= 0; i--)
      if ((out[i].kind === "loadpath" && !openPath) || out[i].kind === "schedules" || out[i].kind === "general-notes")
        out.splice(i, 1);
  // the design input log prints on a working copy, and on a final issue only when switched on
  if (p.info.issue === "check" || p.info.report?.includeInputLog)
    out.push({ key: "assumptions", kind: "assumptions", section: "Design input log", title: "Design input log" });
  // hand-calc sheets placed after the member they follow (in their own order)
  const follows = (k: (typeof out)[number]) => {
    const m = k.memberId ? p.members.find((x) => x.id === k.memberId) : undefined;
    return m?.kind === "handCalc" && m.follows && out.some((e) => e.memberId === m.follows) ? m.follows : undefined;
  };
  const moved = out.filter((k) => follows(k));
  const ordered = out.filter((k) => !follows(k));
  for (const k of moved) {
    let at = ordered.findIndex((e) => e.memberId === follows(k));
    while (at + 1 < ordered.length && follows(ordered[at + 1]) === follows(k)) at++;
    ordered.splice(at + 1, 0, k);
  }
  // a labelled sheet keeps its label and takes no sequence number
  let n = 0;
  return ordered.map((s, i) => {
    const m = s.memberId ? p.members.find((x) => x.id === s.memberId) : undefined;
    const own = m?.kind === "handCalc" && m.sheetLabel?.trim() ? m.sheetLabel.trim() : undefined;
    if (!own) n++;
    return { ...s, sheetNo: i + 1, label: own ?? String(n) };
  });
}

/**
 * Cross-references in sheet text: {{sheet:KEY}} → the printed sheet number, {{page:KEY}} → the first
 * page of that sheet when the layout is known (PDF export), else "sheet <n>". KEY = member mark, sheet
 * label or entry key; an unknown KEY is left as written so it shows on the check.
 */
export function refResolver(p: Project, entries: SheetEntry[], pages?: Record<string, number>) {
  const find = (k: string) => {
    const key = k.trim().toLowerCase();
    return entries.find(
      (e) =>
        e.key.toLowerCase() === key ||
        e.label.toLowerCase() === key ||
        p.members.some((m) => m.mark.toLowerCase() === key && (e.memberId === m.id || e.memberIds?.includes(m.id))),
    );
  };
  return (s: string) =>
    s.replace(/\{\{(sheet|page):([^}]+)\}\}/g, (all, what: string, k: string) => {
      const e = find(k);
      if (!e) return all;
      if (what === "sheet") return e.label;
      return pages?.[e.key] !== undefined ? String(pages[e.key]) : `sheet ${e.label}`;
    });
}

/** these end the load path: on the soil, on the wall they are anchored to */
const ENDS = new Set<MemberSpec["kind"]>(["retainingWall", "beamBearing", "guardPost"]);
/** bolted, welded or cast at their ends: the joint takes tension without a wood connector (see the connection schedule) */
const HELD = new Set<MemberSpec["kind"]>([
  ...(["steelBeam", "steelColumn", "steelTruss", "purlin", "guardPost"] as const),
  ...(["masonryWall", "concreteBeam", "concreteColumn", "concreteSlab"] as const),
]);

export interface PackageCheck {
  ok: boolean;
  text: string;
  /** the VERIFY-count check (an internal QA item, not printed when issued as final) */
  verifyItems?: boolean;
}

/** Package consistency checks (plan §11): marks, errors, failures, VERIFY data, load path, uplift ties, lateral. */
/** a shear wall whose loads are all also on a bearing wall of its level: the same studs, counted there */
function inBearingWall(p: Project, s: MemberSpec): boolean {
  if (!s.links.length) return false;
  const key = (l: MemberSpec["links"][number]) => `${l.sourceId}:${l.support}`;
  return p.members.some(
    (w) =>
      w.kind === "wall" &&
      !w.nonBearing &&
      w.levelId === s.levelId &&
      s.links.every((l) => w.links.some((x) => key(x) === key(l))),
  );
}

export function packageChecks(p: Project, design: ProjectDesign): PackageCheck[] {
  const dup = duplicateMarks(p);
  const outcomes = [...design.outcomes.values()];
  const errors = outcomes.filter((o) => o.error);
  const fails = outcomes.filter((o) => o.result && !o.result.pass);
  const verify = outcomes.reduce((n, o) => n + (o.result ? o.result.assumptions.filter((a) => a.verify).length : 0), 0);
  const carried = new Set([
    ...p.members.flatMap((m) => m.links.map((l) => `${l.sourceId}:${l.support}`)),
    ...p.members.flatMap((m) =>
      m.kind === "footing" ? (m.locations ?? []).flatMap((x) => x.links.map((l) => `${l.sourceId}:${l.support}`)) : [],
    ),
    ...p.members.flatMap((m) => (m.kind === "basePlate" && m.sourceId ? [`${m.sourceId}:0`, `${m.sourceId}:1`] : [])),
    ...p.members.flatMap((m) => (m.kind === "beamBearing" && m.sourceId ? [`${m.sourceId}:${m.support}`] : [])),
    // the footing under a shear wall line carries the walls' gravity
    ...p.members.flatMap((m) =>
      m.kind === "holdownFooting" ? [m.sourceId, ...(m.alsoIds ?? [])].map((id) => `${id}:0`) : [],
    ),
  ]);
  /** reactions the engineer says go outside the model, with where */
  const noted: string[] = [];
  const tied = new Set(
    p.members.flatMap((m) => (m.kind === "connector" || m.kind === "uplift" ? [`${m.sourceId}:${m.support}`] : [])),
  );
  // a wind uplift path ties the walls and headers from its source down
  const onPath = new Set(p.members.flatMap((m) => (m.kind === "uplift" ? [m.sourceId] : [])));
  for (let n = 0; n < onPath.size;) {
    n = onPath.size;
    for (const m of p.members)
      if (
        (m.kind === "wall" || (m.kind === "beam" && m.role === "header")) &&
        m.links.some((l) => onPath.has(l.sourceId))
      )
        onPath.add(m.id);
  }
  for (const m of p.members) if (m.kind === "uplift") onPath.delete(m.sourceId);
  // a repeated member (typical post, pad) is linked at its governing location only: the others are in the geometry
  let hits: RawHit[] | undefined;
  const typical = (id: string, support: number) =>
    (hits ??= p.members.some((m) => m.plan) ? findLoadPath(p, design).hits : []).some(
      (h) =>
        h.src.m.id === id &&
        h.support === support &&
        (h.covered || h.recv.m.links.some((l) => l.sourceId === id || h.recv.m.plan?.also?.length)),
    );
  const uncarried: string[] = [];
  const untied: string[] = [];
  for (const o of outcomes) {
    if (!o.result) continue;
    o.result.reactions.forEach((r, i) => {
      // ridge-board rafters: the ridge reaction is resisted by the opposing rafter (internal to the pair)
      if (o.result!.kind === "rafter" && o.result!.input.ridge === "board" && i === 1) return;
      // ledgers deliver their load into the wall they are anchored to (outside the member model)
      if (o.result!.kind === "ledger") return;
      // a shear wall in a bearing wall: its gravity comes down in the bearing wall's reactions
      if (o.spec.kind === "shearWall" && (o.spec.topFrom || inBearingWall(p, o.spec))) return;
      // its foot on the slab
      if (o.spec.kind === "stair" && !i && !footOnFraming(p, o.spec)) return;
      if (ENDS.has(o.result!.kind) || (o.spec.kind === "wall" && o.spec.nonBearing)) return;
      const to = o.spec.carry?.find((c) => c.support === i)?.to.trim();
      if (r.maxDown > 1 && to && !carried.has(`${o.spec.id}:${i}`)) noted.push(`${o.result!.mark} ${r.name} to ${to}`);
      else if (r.maxDown > 1 && !carried.has(`${o.spec.id}:${i}`) && !typical(o.spec.id, i))
        uncarried.push(`${o.result!.mark} ${r.name}`);
      if (r.minNet < -1 && !tied.has(`${o.spec.id}:${i}`) && !onPath.has(o.spec.id) && !HELD.has(o.spec.kind))
        untied.push(`${o.result!.mark} ${r.name}`);
    });
  }
  const out: PackageCheck[] = [
    { ok: dup.length === 0, text: dup.length ? `Duplicate marks: ${dup.join(", ")}` : "Member marks are unique" },
    {
      ok: errors.length === 0,
      text: errors.length
        ? `Members with errors: ${errors.map((e) => e.spec.mark).join(", ")}`
        : "Every member designed without error",
    },
    {
      ok: fails.length === 0,
      text: fails.length
        ? `Members failing: ${fails.map((e) => e.spec.mark).join(", ")}`
        : "Every member passes all checks",
    },
    {
      ok: verify === 0,
      verifyItems: true,
      text: verify ? `${verify} item(s) marked VERIFY — resolve before the package is issued` : "No VERIFY items",
    },
    {
      ok: uncarried.length === 0,
      text: uncarried.length
        ? `Reactions not yet carried to a supporting member or footing: ${uncarried.join(", ")}`
        : "Every reaction is carried down to a supporting member or footing",
    },
    ...(noted.length ? [{ ok: true, text: `Reactions carried outside the model, as noted: ${noted.join("; ")}` }] : []),
    {
      ok: untied.length === 0,
      text: untied.length
        ? `Net uplift without a connector: ${untied.join(", ")}`
        : "Every net uplift reaction has a connector",
    },
  ];
  if (p.lateral?.enabled) {
    if (design.lateralError) out.push({ ok: false, text: `Lateral analysis: ${design.lateralError}` });
    for (const w of design.lateral?.warnings ?? []) out.push({ ok: false, text: `Lateral: ${w}` });
    const lines = design.lateral?.lines ?? [];
    const empty = lines.filter((l) => !p.members.some((m) => onLine(m, l.line.id)));
    out.push({
      ok: empty.length === 0,
      text: empty.length
        ? `Wall lines without shear walls: ${empty.map((l) => l.line.name).join(", ")}`
        : "Every wall line has at least one shear wall",
    });
    const missing: string[] = [];
    for (const st of p.lateral.stories)
      for (const dir of ["X", "Y"] as const)
        if (
          p.lateral.lines.some((l) => l.storyId === st.id && l.dir === dir) &&
          !p.members.some((m) => m.kind === "diaphragm" && m.storyId === st.id && m.dir === dir)
        )
          missing.push(`${st.name} ${dir}`);
    out.push({
      ok: missing.length === 0,
      text: missing.length
        ? `Diaphragm not designed for: ${missing.join(", ")}`
        : "Diaphragm, chords and collectors designed for every story and direction",
    });
  }
  return out;
}

export interface ValidationItem {
  /** "Package" = whole-package check; otherwise the member mark */
  where: string;
  memberId?: string;
  text: string;
}

const r3 = (x: number) => String(Math.round(x * 1000) / 1000);

/**
 * Everything to resolve before the package is issued: failing package checks, member
 * errors, doubtful input and failing checks, REQUIRED INPUT / VERIFY notes and VERIFY assumptions.
 * Listed in the app's Validation panel; never printed in the final package.
 */
export function validationItems(p: Project, design: ProjectDesign): ValidationItem[] {
  const out: ValidationItem[] = packageChecks(p, design)
    .filter((c) => !c.ok)
    .map((c) => ({ where: "Package", text: c.text }));
  const exp = p.criteria.concrete.exposure;
  const minFc = exp ? exposureRequirements(exp).fc : 2500;
  if (p.criteria.concrete.fc < minFc)
    out.push({
      where: "Criteria",
      text: `Concrete f'c ${p.criteria.concrete.fc} psi is below the ACI 318-19 Table 19.3.2.1 minimum of ${minFc} psi for exposure ${exp ? `${exp.F} / ${exp.S} / ${exp.W} / ${exp.C}` : ""}: raise f'c or change the exposure classes`,
    });
  if (design.circular.length)
    out.push({
      where: "Package",
      text: `Circular load path: ${design.circular.map((id) => p.members.find((m) => m.id === id)?.mark ?? id).join(", ")}`,
    });
  for (const m of p.members) {
    const o = design.outcomes.get(m.id);
    const at = (text: string) => out.push({ where: m.mark, memberId: m.id, text });
    if (!o) continue;
    for (const c of inputChecks(p, m)) at(`CHECK INPUT — ${c}`);
    if (o.error) {
      at(`Error: ${o.error}`);
      continue;
    }
    const r = o.result;
    if (!r) continue;
    for (const c of r.checks)
      if (!c.pass)
        at(`FAIL — ${c.name}: ${r3(c.demand)} / ${r3(c.capacity)} ${c.unit} = D/C ${r3(c.ratio)} (${c.combo})`);
    for (const f of r.flags) if (/REQUIRED INPUT|VERIFY/.test(f)) at(f);
    for (const a of r.assumptions) if (a.verify) at(`VERIFY — ${a.item}: ${a.value}`);
  }
  return out;
}

/** the 3D frame analysis needs at least two beams / posts placed on plan */
export const frameAvailable = (p: Project) =>
  p.members.filter((m) => m.plan && (BEAMS.has(m.kind) || POSTS.has(m.kind))).length >= 2;
