/**
 * The output file of an analysis run: plain text to read, search, print and keep, in the order of a STAAD.Pro or
 * ETABS output (input as understood, problem statistics, equilibrium, displacements, reactions, member forces,
 * design results, messages).
 */

import { getCycle } from "@/engine/core/codes";
import { fmt } from "@/engine/core/fmt";
import { assemblySum } from "@/engine/loads/dead";
import type { ProjectDesign } from "@/engine/project/design";
import type { Project } from "@/engine/project/schema";
import { softwareText } from "@/engine/version";
import { spansText } from "@/lib/spansText";
import type { AnalysisRun, Message } from "./analysisRun";
import { statics, type FrameResult } from "./frameModel";

export interface OutputSection {
  title: string;
  lines: string[];
}

const WIDTH = 118;
type Cell = string | number;

/** columns as wide as their longest cell; text to the left, numbers to the right */
function table(head: string[], rows: Cell[][]): string[] {
  if (!rows.length) return ["  None."];
  const text = rows.map((r) => r.map(String));
  const w = head.map((h, i) => text.reduce((a, r) => Math.max(a, r[i].length), h.length));
  const left = head.map((_, i) => rows.some((r) => typeof r[i] === "string" && !/^[-\d.,—]*$/.test(r[i] as string)));
  const line = (r: string[]) =>
    ("  " + r.map((c, i) => (left[i] ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  ")).trimEnd();
  return [line(head), "  " + w.map((n) => "-".repeat(n)).join("  "), ...text.map(line)];
}
const pairs = (rows: [string, string][]) => {
  const w = Math.max(...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `  ${k.padEnd(w)} : ${v}`);
};
/** long text on lines of its own */
function wrap(text: string, indent: string): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of text.split(" ")) {
    if (line && indent.length + line.length + w.length + 1 > WIDTH) {
      out.push(line);
      line = "";
    }
    line += (line ? " " : "") + w;
  }
  return [...out, line].map((l) => indent + l);
}
/** a long size or check name, cut so that the row stays on the page */
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const f0 = (v: number) => fmt(v, 0);
const f2 = (v: number) => fmt(v, 2);

export function outputFile({
  p,
  design,
  frame,
  messages,
  count,
  at,
}: {
  p: Project;
  design: ProjectDesign;
  frame?: FrameResult;
  messages: Message[];
  count: AnalysisRun["count"];
  at: Date;
}): OutputSection[] {
  const out: OutputSection[] = [];
  const add = (title: string, ...lines: string[]) => out.push({ title, lines });
  const cr = p.criteria;
  const cycle = getCycle(p.cycleId);
  const of = (k: Message["kind"]) => messages.filter((m) => m.kind === k);

  add(
    "Run",
    ...pairs([
      ["Program", softwareText(p.cycleId)],
      ["Date and time", at.toLocaleString("en-US")],
      ["Project", p.info.name || "Untitled"],
      ...(p.info.address ? [["Address", p.info.address] as [string, string]] : []),
      ...(p.info.jobRef ? [["Job ref", p.info.jobRef] as [string, string]] : []),
      ...(p.info.preparedBy ? [["Prepared by", p.info.preparedBy] as [string, string]] : []),
      ["Units", "ft, in, lb, lb-ft, psf, plf, psi"],
      ["Result", `${count.pass} members pass, ${count.fail} fail, ${count.error} without a design`],
      ["Messages", `${of("error").length} error(s), ${of("warning").length} warning(s), ${of("note").length} note(s)`],
    ]),
  );
  for (const [kind, title] of [
    ["error", "Errors"],
    ["warning", "Warnings"],
    ["note", "Notes"],
  ] as const) {
    const list = of(kind);
    add(
      title,
      ...(list.length
        ? list.flatMap((m, i) => {
            const no = `${String(i + 1).padStart(4)}. `;
            const [first, ...rest] = wrap(m.text, " ".repeat(no.length + 2));
            return [`  ${no}${first.trimStart()}`, ...rest];
          })
        : ["  None."]),
    );
  }
  add(
    "Design criteria",
    ...pairs([
      ["Code", `${cycle.label}: ${cycle.building}, ${cycle.asce7}, ${cycle.nds}`],
      ["Risk category", cr.riskCategory],
      ["Roof live load", `${cr.roofLive.L0} psf${cr.roofLive.reduce ? ", reduced by tributary area and slope" : ""}`],
      ["Ground snow", `p_g ${cr.snow.pg} psf, Ce ${cr.snow.Ce}, Ct ${cr.snow.Ct}, Is ${cr.snow.Is}`],
      ["Wind", `V ${cr.wind.V} mph, exposure ${cr.wind.exposure}, Kzt ${cr.wind.Kzt}`],
      [
        "Seismic",
        `SDS ${cr.seismic.SDS}, SD1 ${cr.seismic.SD1}, site class ${cr.seismic.siteClass}, SDC ${cr.seismic.SDC}`,
      ],
      ["Soil bearing", `${f0(cr.soil.bearing)} psf`],
      ["Concrete", `f'c ${f0(cr.concrete.fc)} psi, fy ${f0(cr.concrete.fy)} psi`],
    ]),
    "",
    ...table(
      ["Dead load assembly", "psf"],
      p.assemblies.map((a) => [a.name, f2(a.designValue ?? assemblySum(a))]),
    ),
  );

  const level = new Map(p.structures.flatMap((s) => s.levels.map((l) => [l.id, l.name])));
  add(
    "Members",
    ...table(
      ["Mark", "Type", "Level", "Size and material", "Span", "Places", "X, Y, Z start", "End"],
      p.members.map((m) => {
        const r = design.outcomes.get(m.id)?.result;
        const pl = m.plan;
        return [
          m.mark,
          r?.title ?? m.kind,
          level.get(m.levelId) ?? "",
          cut(r?.callout ?? "", 48),
          r ? spansText(r) : "",
          pl ? 1 + (pl.also?.length ?? 0) : "not placed",
          pl ? `${f2(pl.x1)}, ${f2(pl.y1)}, ${f2(pl.z)}` : "",
          pl?.x2 !== undefined ? `${f2(pl.x2)}, ${f2(pl.y2 ?? pl.y1)}` : "",
        ];
      }),
    ),
  );

  const lat = design.lateral;
  if (lat)
    add(
      "Wind and seismic",
      ...pairs([
        ["Seismic system", `${lat.system.label}, R ${lat.system.R}`],
        ["Cs, T", `${fmt(lat.cs.Cs, 4)}, ${fmt(lat.cs.T, 3)} s`],
        ["Effective weight", `${f0(lat.weights.reduce((s, w) => s + w.W, 0))} lb`],
        ["Redundancy factor", String(lat.rho)],
      ]),
      "",
      ...table(
        ["Story", "Seismic Fx, lb", "Wind X, lb", "Wind Y, lb"],
        lat.stories.map((s) => [s.name, f0(s.Fx), f0(s.windF.X), f0(s.windF.Y)]),
      ),
    );

  if (frame) {
    const { model: md, sol, ix } = frame;
    const cases = md.cases.map((c, i) => ({ id: c.id, i }));
    add(
      "Problem statistics (3D frame)",
      ...pairs([
        ["Joints / members / supports", `${md.nodes.length} / ${md.els.length} / ${md.supports.length}`],
        ["Equations", String(sol.dofs)],
        ["Primary load cases", cases.map((c) => c.id).join(", ")],
        ["Load combinations (ASD)", String(frame.combos.length)],
        ["Rotations held for lack of stiffness (pinned ends)", String(sol.auto.filter((a) => a.dof > 2).length)],
        ["Time to solve", `${f0(frame.ms)} ms`],
      ]),
      "",
      ...md.notes.flatMap((n) => wrap(n, "  ")),
    );
    const DOF = ["FX", "FY", "FZ", "MX", "MY", "MZ"];
    add(
      "Joint coordinates and supports, ft",
      ...table(
        ["Joint", "X", "Y", "Z", "Held"],
        md.nodes.map((n, i) => [
          i + 1,
          f2(n.x),
          f2(n.y),
          f2(n.z),
          `${DOF.filter((_, k) => n.fix?.[k]).join(" ")}${n.kz ? ` spring ${f0(n.kz)} lb/in` : ""}`,
        ]),
      ),
    );
    add(
      "Member incidences and properties",
      ...table(
        [
          "Member",
          "Mark",
          "Part",
          "Joint i",
          "Joint j",
          "Length, ft",
          "Section",
          "A, in2",
          "Iz, in4",
          "Iy, in4",
          "E, ksi",
        ],
        md.els.map((e, k) => {
          const q = md.info[k];
          return [
            k + 1,
            q.mark,
            q.role,
            e.i + 1,
            e.j + 1,
            f2(sol.axes[k].L),
            q.steel ?? (q.b ? `${fmt(q.b, 2)} x ${fmt(q.d ?? 0, 2)}` : ""),
            f2(e.A),
            f2(e.Iz),
            f2(e.Iy),
            f0(e.E / 1000),
          ];
        }),
      ),
    );
    add(
      "Load combinations",
      ...table(
        ["No.", "Combination", "Factors"],
        frame.combos.map((c, i) => [
          i + 1,
          c.label,
          Object.entries(c.factors)
            .map(([t, f]) => `${fmt(f ?? 0, 3)} ${t}`)
            .join(" + ")
            .replaceAll("+ -", "- "),
        ]),
      ),
    );
    add(
      "Static load and reaction equilibrium, lb",
      ...table(
        ["Case", "Load on the frame", "Straight on footings", "Reactions", "Difference", "Check"],
        statics(frame).map((s) => [
          s.id,
          f0(s.applied),
          f0(s.direct),
          f0(s.R),
          fmt(s.R - s.applied, 3),
          s.ok ? "OK" : "NOT EQUAL",
        ]),
      ),
    );
    // the soil takes back load in extra cases: only the primary ones are listed
    add(
      "Joint displacements, in",
      ...table(
        ["Case", "Largest down", "Joint", "Largest up", "Joint"],
        cases.map(({ id, i }) => {
          const z = sol.cases[i].d.map((d) => d[2]);
          const lo = z.reduce((a, v, k) => (v < z[a] ? k : a), 0);
          const hi = z.reduce((a, v, k) => (v > z[a] ? k : a), 0);
          return [id, fmt(-z[lo], 4), lo + 1, fmt(z[hi], 4), hi + 1];
        }),
      ),
      "",
      ...table(
        ["Joint", ...cases.map((c) => `UZ ${c.id}`)],
        md.nodes.map((_, n) => [n + 1, ...cases.map(({ i }) => fmt(sol.cases[i].d[n][2], 4))]),
      ),
    );
    add(
      "Support reactions, lb (up +)",
      ...table(
        ["Joint", "Under", ...cases.map((c) => c.id)],
        frame.reactions.map(({ support: s, v }) => [
          s.node + 1,
          `${s.mark}${s.why === "gap" ? " (added: nothing below)" : ""}`,
          ...cases.map((c) => f0(v[c.id as "D"] ?? 0)),
        ]),
      ),
    );
    add(
      "Member end forces, lb and lb-ft",
      "  Axial tension +, shear in the plane of the loads, moment sagging +.",
      ...table(
        ["Member", "Mark", "Case", "Axial i", "Shear i", "Moment i", "Axial j", "Shear j", "Moment j"],
        md.els.flatMap((_, k) =>
          cases.map((c) => {
            const f = frame.forces[k][ix.get(c.id as "D") ?? c.i];
            const n = f.x.length - 1;
            return [k + 1, md.info[k].mark, c.id, ...[0, n].flatMap((j) => [f0(f.N[j]), f0(f.Vy[j]), f0(f.Mz[j])])];
          }),
        ),
      ),
    );
    add(
      "Member design against the 3D frame",
      ...table(
        ["Mark", "Place", "Quantity", "Unit", "Design", "Frame", "Combination"],
        frame.compare.map((c) => [c.mark, c.k + 1, c.quantity, c.unit, f0(c.design), f0(c.frame), c.combo]),
      ),
    );
  }

  add(
    "Member reactions, lb or plf (governing ASD)",
    ...table(
      ["Mark", "Support", "Down", "Combination", "Least", "Combination"],
      [...design.outcomes.values()].flatMap((o) =>
        (
          (o.result?.reactions ?? []) as {
            name: string;
            maxDown?: number;
            maxDownCombo?: string;
            minNet?: number;
            minNetCombo?: string;
          }[]
        )
          .filter((r) => r.maxDown !== undefined)
          .map((r) => [
            o.spec.mark,
            r.name,
            f0(r.maxDown!),
            r.maxDownCombo ?? "",
            r.minNet === undefined ? "" : f0(r.minNet),
            r.minNetCombo ?? "",
          ]),
      ),
    ),
  );
  add(
    "Design results",
    ...table(
      ["Mark", "Size and material", "Governing check", "D/C", "Result", "Combination"],
      [...design.outcomes.values()].map((o) => {
        const g = o.result?.governing;
        return g
          ? [
              o.spec.mark,
              cut(o.result!.callout, 40),
              cut(g.name, 48),
              f2(g.ratio),
              o.result!.pass ? "PASS" : "FAIL",
              g.combo,
            ]
          : [o.spec.mark, "", cut(o.error ?? "", 48), "", "ERROR", ""];
      }),
    ),
  );
  add(
    "All design checks",
    ...table(
      ["Mark", "Check", "Demand", "Capacity", "Unit", "D/C", "Result", "Combination"],
      [...design.outcomes.values()].flatMap((o) =>
        (o.result?.checks ?? []).map((c) => [
          o.spec.mark,
          cut(c.name, 56),
          fmt(c.demand, 3),
          fmt(c.capacity, 3),
          c.unit,
          f2(c.ratio),
          c.pass ? "PASS" : "FAIL",
          c.combo,
        ]),
      ),
    ),
  );
  return out;
}

/** the file as text, each section under its heading */
export const outputText = (sections: OutputSection[]): string =>
  [
    ...sections.flatMap((s, i) => [...headingOf(i, s.title), ...s.lines, ""]),
    "*".repeat(WIDTH),
    `${"*".repeat(42)}  END OF THE HOUSECALC OUTPUT  ${"*".repeat(45)}`.slice(0, WIDTH),
    "*".repeat(WIDTH),
    "",
  ].join("\r\n");
export const headingOf = (i: number, title: string): string[] => [
  "=".repeat(WIDTH),
  `  ${i + 1}. ${title.toUpperCase()}`,
  "=".repeat(WIDTH),
];
