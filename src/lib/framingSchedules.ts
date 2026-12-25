/** Rows of the stud wall and header schedules, in the engineer's column order, from the designed members. */
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import type { AnyResult, ProjectDesign } from "@/engine/project/design";
import type { MemberSpec, Project } from "@/engine/project/schema";

type Of<K extends AnyResult["kind"]> = Extract<AnyResult, { kind: K }>;
type Spec<K extends MemberSpec["kind"]> = Extract<MemberSpec, { kind: K }>;

/** shear walls drawn along a stud wall at the same height */
export function shearWallsOn(p: Project, wall: Spec<"wall">): Spec<"shearWall">[] {
  const w = wall.plan;
  if (!w) return [];
  const [ux, uy] = [(w.x2 ?? w.x1) - w.x1, (w.y2 ?? w.y1) - w.y1];
  const L = Math.hypot(ux, uy) || 1;
  /** along the wall from its start, and square to it, ft */
  const at = (x: number, y: number) => [
    ((x - w.x1) * ux + (y - w.y1) * uy) / L,
    ((y - w.y1) * ux - (x - w.x1) * uy) / L,
  ];
  return p.members.filter((m): m is Spec<"shearWall"> => {
    if (m.kind !== "shearWall" || !m.plan || Math.abs((m.plan.z ?? 0) - (w.z ?? 0)) > 0.5) return false;
    const a = at(m.plan.x1, m.plan.y1);
    const b = at(m.plan.x2 ?? m.plan.x1, m.plan.y2 ?? m.plan.y1);
    const over = Math.min(L, Math.max(a[0], b[0])) - Math.max(0, Math.min(a[0], b[0]));
    return Math.abs(a[1]) < 0.75 && Math.abs(b[1]) < 0.75 && over > 0.5;
  });
}

const join = (v: string[]) => [...new Set(v)].join("; ") || "—";
/** each value once, with the shear walls it is for */
const perMark = (v: string[][]) =>
  [...new Set(v.map(([x]) => x))]
    .map((x) => `${x} (${[...new Set(v.filter(([y]) => y === x).map(([, m]) => m))].join(", ")})`)
    .join("; ");
const n0 = (x: number) => fmt(x, 0);

export const WALL_HEAD = [
  "Wall ID",
  "Studs",
  "Sheathing",
  "Nailing",
  "Insulation",
  "Grade",
  "Roof load",
  "Wall load",
  "Lateral load",
  "Plates",
  "Studs at openings and point loads",
  "Type",
];

/** one stud wall: studs, sheathing and nailing of the shear walls on it, loads at its base (ASD), plates, packs, type */
export function wallRow(p: Project, design: ProjectDesign, r: Of<"wall">): string[] {
  const m = p.members.find((x): x is Spec<"wall"> => x.kind === "wall" && x.id === r.id);
  const sws = (m ? shearWallsOn(p, m) : [])
    .map((s) => design.outcomes.get(s.id)?.result)
    .filter((x): x is Of<"shearWall"> => x?.kind === "shearWall");
  const assembly = p.assemblies.find((a) => a.id === m?.self.assemblyId);
  const made = [assembly?.name ?? "", ...(assembly?.components ?? []).map((c) => c.name)].join(" ");
  const roof = (["Lr", "S"] as const).map((t) => Math.max(0, ...r.segments.map((s) => s.peak[t])));
  const i = r.input;
  const packs = new Map<string, number[]>();
  for (const k of [...r.packs].sort((a, b) => (a.x ?? 0) - (b.x ?? 0)))
    packs.set(`(${k.n})`, [...(packs.get(`(${k.n})`) ?? []), k.x ?? 0]);
  return [
    r.mark,
    `${i.size} @ ${n0(i.spacing)}" o.c.`,
    sws.length
      ? perMark(sws.flatMap((s) => s.sides.map((x) => [x.row.label, s.mark])))
      : i.sheathing === "none"
        ? `None; blocking @ ${fmtFtIn(i.blocking || i.plateHeight / 2)}`
        : `Finish on ${i.sheathing === "both" ? "both faces" : "one face"}`,
    sws.length
      ? perMark(sws.flatMap((s) => s.sides.map((x) => [`${x.row.nail} @ ${x.spacing}" edge, 12" field`, s.mark])))
      : "IBC Table 2304.10.2",
    /insul/i.test(made) ? "Batt, full depth of stud" : "—",
    `${i.species} ${i.grade}`,
    roof.some((x) => x > 0.5) ? `Lr ${n0(roof[0])} / S ${n0(roof[1])} plf` : "—",
    `${n0(r.reactions[0].maxDown)} plf`,
    [
      r.wind ? `Wind ${fmt(r.wind.p, 1)} psf` : r.interior ? `${fmt(r.interior, 0)} psf interior` : "",
      sws.length ? perMark(sws.map((s) => [`v = ${n0(Math.max(s.vS, s.vW))} plf`, s.mark])) : "",
    ]
      .filter(Boolean)
      .join("; ") || "—",
    `(${i.topPlates}) top, (${i.bottomPlates}) bottom`,
    join([
      ...i.openings.map((o) => `${o.label}: (${o.kings}) king${o.jacks ? `, (${o.jacks}) jack` : ""} each side`),
      ...[...packs].map(([n, xs]) => `${n} studs @ ${xs.map((x) => fmtFtIn(x)).join(", ")}`),
    ]),
    `${r.wind ? "Exterior" : "Interior"} ${i.nonBearing ? "non-bearing" : "bearing"}${sws.length ? ", shear wall" : ""}`,
  ];
}

/** the stud walls by level: the schedule of the second-floor walls (2W-…) is a table of its own */
export function wallsByLevel(p: Project, walls: Of<"wall">[]): { level: string; walls: Of<"wall">[] }[] {
  const of = new Map(p.members.map((m) => [m.id, m.levelId]));
  const names = new Map(p.structures.flatMap((s) => s.levels.map((l) => [l.id, l.name] as const)));
  const by = new Map<string, Of<"wall">[]>();
  for (const w of walls) {
    const id = of.get(w.id) ?? "";
    by.set(id, [...(by.get(id) ?? []), w]);
  }
  return [...by].map(([id, ws]) => ({ level: by.size > 1 ? (names.get(id) ?? "") : "", walls: ws }));
}

/** jack and king studs each side of the opening a header spans, from the wall that carries it */
export function headerStuds(p: Project, mark: string): string {
  for (const w of p.members) {
    if (w.kind !== "wall") continue;
    const pack = w.packs.find((k) => k.label?.endsWith(` under ${mark}`));
    if (!pack) continue;
    const o = w.openings.find((q) => Math.abs(q.x1 - pack.x) < 0.1 || Math.abs(q.x2 - pack.x) < 0.1);
    return `(${pack.studs}) jack${o ? `, (${o.kings}) king` : ""}`;
  }
  return "—";
}
