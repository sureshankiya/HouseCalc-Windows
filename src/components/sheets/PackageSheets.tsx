/** Package-level sheets: cover, contents & summary, criteria, loads, schedules, notes, assumption log. */

import { ANCHOR_STEELS } from "@/engine/design/anchors";
import { Fragment, useContext } from "react";
import type React from "react";
import { CD_TABLE_NOTE, asdCombinations, loadDurationFactor } from "@/engine/core/combos";
import { fmt, fmtFtIn, markRanges } from "@/engine/core/fmt";
import { provenanceLabel } from "@/engine/core/provenance";
import { assemblyDesignValue, assemblySum, needsVerify } from "@/engine/loads/dead";
import { DEFLECTION_PRESETS } from "@/engine/loads/deflection";
import { LIVE_LOADS, liveLoad } from "@/engine/loads/live";
import { snowLoads } from "@/engine/loads/snow";
import { ccTable, type RoofShape } from "@/engine/loads/wind";
import { hardwareLabel } from "@/engine/data/hardware";
import { steelGrade } from "@/engine/data/steel";
import { fmtInFraction } from "@/engine/core/fmt";
import { issuedNoteLine } from "@/engine/project/drawingData";
import { STEEL_TRUSS_PATTERNS } from "@/engine/members/steelTruss";
import { contextOf, generateNotes, hardwareSchedule, type AnyResult, type ProjectDesign } from "@/engine/project";
import {
  B,
  DataTable,
  Flag,
  NotesList,
  PagedContext,
  SectionHead,
  Sheet,
  SheetTitle,
  Status,
  TextRow,
  TR,
  eq,
  scrubText,
  useFinal,
} from "../report/primitives";
import { connectionSchedule, typicalJoints } from "@/lib/connections";
import { headerStuds, WALL_HEAD, wallRow, wallsByLevel } from "@/lib/framingSchedules";
import { buildModel3D } from "@/lib/model3d";
import { Figure, PhysicalFigure, RatioLegend } from "./FrameFigures";
import { issuedAssumptions, issuedSource } from "./blocks";
import type { PackageCheck, SheetEntry } from "../report/package";
import {
  DESIGN_AID,
  DesignBasis,
  f0,
  f1,
  f2,
  f3,
  footers,
  materialsUsed,
  referencedStandards,
  rich,
  titleFields,
  type SheetMeta,
} from "./common";

export function spansText(r: AnyResult): string {
  switch (r.kind) {
    case "wall":
      return `${fmtFtIn(r.input.length)} long, ${fmtFtIn(r.input.plateHeight)} plate ht.`;
    case "post":
      return `${fmtFtIn(r.input.height)} high`;
    case "truss":
      return fmtFtIn(r.input.span);
    case "shearWall":
      return `${fmtFtIn(r.input.b)} × ${fmtFtIn(r.input.h)}`;
    case "shearPanel":
      return `${r.input.count} × ${fmtFtIn((r.item.panel?.width ?? 0) / 12)} × ${fmtFtIn(r.input.h)}`;
    case "footing":
      return r.input.type === "strip" ? "continuous" : `${fmtFtIn(r.input.B)} × ${fmtFtIn(r.input.L ?? r.input.B)}`;
    case "connector":
    case "basePlate":
    case "transfer":
    case "uplift":
    case "ledger":
      return "—";
    case "steelColumn":
    case "concreteColumn":
      return `${fmtFtIn(r.input.height)} high`;
    case "slabOnGrade":
      return `joints @ ${fmt(r.input.joints, 0)} ft`;
    case "diaphragm":
      return `${r.input.dir}-direction load`;
    case "masonryWall":
      return `${fmtFtIn(r.input.L)} long × ${fmtFtIn(r.input.h)} high`;
    case "holdownFooting":
      return `${fmtFtIn(r.input.Lf)} long`;
    case "tieIn":
      return "—";
    case "woodConnection":
      return `${r.nf} fasteners`;
    case "steelConnection":
      return `${r.input.bolt.n} bolts`;
    case "woodTruss":
    case "steelTruss":
      return fmtFtIn(r.input.span);
    case "retainingWall":
      return `${fmtFtIn(r.input.Hr)} retained`;
    case "guardPost":
      return `${fmt(r.input.guardHeight, 0)} in. guard`;
    case "cfsWall":
      return `${fmtFtIn(r.input.height)} high`;
    case "purlin":
      return `${r.input.spans.map((s) => fmtFtIn(s)).join(" + ")} @ ${fmtFtIn(r.input.spacing)} o.c.`;
    case "cfsOpening":
      return `${fmtFtIn(r.input.width)} opening`;
    case "handCalc":
      return "—";
    case "sillAnchor":
      return `bolts @ ${fmt(r.input.bolt.spacing, 0)} in.`;
    case "lintel":
      return `${fmtFtIn(r.input.opening)} opening`;
    case "beamBearing":
      return `${r.input.wall.material === "cmu" ? "CMU" : "concrete"} wall`;
    case "crawlSpace":
      return `${fmt(r.input.area, 0)} ft²`;
    case "angleBrace":
      return `${fmtFtIn(r.input.length)} long`;
    case "connection":
      return r.title;
    case "stair":
      return `${fmtFtIn(r.flight.run)} run, ${fmtFtIn(r.input.rise)} rise`;
  }
  const s = r.kind === "rafter" ? [r.input.run] : r.input.spans;
  const base = s.map((x) => fmtFtIn(x)).join(" + ");
  if (r.kind === "rafter")
    return `${base} run${r.input.supports?.length ? `, supported at ${r.input.supports.map((x) => fmtFtIn(x)).join(", ")}` : ""}${r.input.overhang ? ` + ${fmtFtIn(r.input.overhang)} OH` : ""}`;
  const lc = "leftCantilever" in r.input ? (r.input.leftCantilever ?? 0) : 0;
  const rc = "rightCantilever" in r.input ? (r.input.rightCantilever ?? 0) : 0;
  return `${lc ? `${fmtFtIn(lc)} OH + ` : ""}${base}${rc ? ` + ${fmtFtIn(rc)} OH` : ""}`;
}

export function CoverSheet({ m, entries }: { m: SheetMeta; entries: SheetEntry[] }) {
  const p = m.project;
  const c = m.cycle;
  const ft = footers(m);
  const final = useFinal();
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first id="sheet-cover">
      <tr>
        <td colSpan={2} className="px-1 pt-[0.7in] pb-1 text-center text-[22pt] font-bold uppercase">
          Structural calculations
          {entries.some((e) => e.kind === "member-summary") ? (
            <div className="text-[10pt] font-normal normal-case tracking-normal">
              Summary report — governing results only; detailed calculations are in the full report
            </div>
          ) : null}
        </td>
      </tr>
      <tr>
        <td colSpan={2} className="px-1 pb-[0.5in] text-center text-[14pt] font-bold">
          <div className="mx-auto mb-3 mt-1 w-[4.6in] border-t-2 border-black" />
          {p.info.name}
          {p.info.address ? <div className="mt-1 text-[11pt] font-normal">{p.info.address}</div> : null}
          {p.info.firm ? <div className="mt-4 text-[11pt]">{p.info.firm}</div> : null}
        </td>
      </tr>
      <DataTable
        head={[]}
        rows={[
          ...(final && p.info.report?.hideClient !== false ? [] : [["Client", p.info.client || "—"]]),
          ["Jurisdiction", p.info.jurisdiction || "—"],
          ...(final && p.info.report?.hideJobRef !== false ? [] : [["Job reference", p.info.jobRef || "—"]]),
          final ? ["Date", p.info.date || "—"] : ["Date / revision", `${p.info.date || "—"} / Rev. ${p.info.revision}`],
          ["Prepared by", p.info.preparedBy || "—"],
          ["Code cycle", <b key="c">{c.label}</b>],
          p.criteria.liveBasis === "IRC"
            ? ["Building / residential code", `${c.building}; ${c.residential}`]
            : ["Building code", c.building],
          [
            "Referenced standards",
            // a standard's number and year stay on one line
            referencedStandards(p, c)
              .split("; ")
              .map((s, i, a) => (
                <Fragment key={s}>
                  <span className="whitespace-nowrap">
                    {s}
                    {i < a.length - 1 ? ";" : ""}
                  </span>{" "}
                </Fragment>
              )),
          ],
        ]
          .filter(([, v]) => !final || v !== "—")
          .map(([k, v]) => [
            <b key="k" className="whitespace-nowrap">
              {k}
            </b>,
            v,
          ])}
      />
      <SectionHead title="Engineer of Record" />
      <tr className="avoid-break">
        <td colSpan={2} className="px-1 pb-3">
          <div className="grid grid-cols-[1fr_1.8in] gap-4">
            <div className="text-[9.5pt] leading-snug">
              {final ? (
                <p>
                  These structural calculations were prepared by or under the direct supervision of the undersigned
                  Engineer of Record.
                </p>
              ) : (
                <>
                  <p className="font-bold">{DESIGN_AID}</p>
                  <p className="mt-2">
                    The Engineer of Record has reviewed the design criteria, loads, member design and the items listed
                    in the assumption log, and accepts responsibility for this package by signature and seal.
                  </p>
                </>
              )}
              <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 text-[9pt]">
                <div className="border-t border-black pt-1">Engineer of Record</div>
                <div className="border-t border-black pt-1">License no. / expiration</div>
                <div className="border-t border-black pt-1">Signature</div>
                <div className="border-t border-black pt-1">Date</div>
              </div>
            </div>
            <div className="flex h-[1.8in] items-center justify-center border border-black text-[9pt]">
              Seal / stamp
            </div>
          </div>
        </td>
      </tr>
    </Sheet>
  );
}

/** the sheets of the package in two columns, with the first page of each where the pages are known (PDF) */
function Contents({ entries }: { entries: SheetEntry[] }) {
  const paged = useContext(PagedContext);
  const cells = (e?: SheetEntry): React.ReactNode[] => [
    e?.label ?? "",
    e?.section ?? "",
    ...(paged ? [e ? <span key="p" data-page-of={e.key} /> : ""] : []),
  ];
  const n = Math.ceil(entries.length / 2);
  const head = ["Sheet", "Contents", ...(paged ? ["Page"] : [])];
  const align = (["right", "left", "right"] as const).slice(0, head.length);
  return (
    <DataTable
      caption="Table of contents"
      head={[...head, ...head]}
      align={[...align, ...align]}
      small
      rows={entries.slice(0, n).map((e, i) => [...cells(e), ...cells(entries[n + i])])}
    />
  );
}

export function SummarySheet({
  m,
  design,
  entries,
  checks,
}: {
  m: SheetMeta;
  design: ProjectDesign;
  entries: SheetEntry[];
  checks: PackageCheck[];
}) {
  const ft = footers(m);
  const final = useFinal();
  const rows: React.ReactNode[][] = [];
  const listed = entries.flatMap((e) =>
    (e.memberIds ?? (e.memberId ? [e.memberId] : [])).map((id) => ({ id, label: e.label })),
  );
  const model = buildModel3D(m.project, design);
  for (const e of listed) {
    const o = design.outcomes.get(e.id);
    if (!o?.result) {
      rows.push([
        o?.spec.mark ?? "?",
        <Flag key="e">ERROR</Flag>,
        o?.error ?? "",
        "—",
        "—",
        e.label,
        <Flag key="r">ERR</Flag>,
      ]);
      continue;
    }
    const r = o.result;
    rows.push([
      r.mark,
      r.title,
      r.callout,
      spansText(r),
      f3(r.governing.ratio),
      e.label,
      <Status key="p" pass={r.pass} />,
    ]);
  }
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-summary">
      <SheetTitle title="Contents and summary of member checks" subtitle={<>{m.cycle.label}</>} />
      <Contents entries={entries} />
      {model?.members.length ? (
        <Figure n={1} title="Structural model colored by governing D/C (isometric)" note={<RatioLegend />}>
          <PhysicalFigure model={model} dc />
        </Figure>
      ) : null}
      <DataTable
        caption="Framing schedule — summary of member checks"
        head={["Mark", "Member", "Size / species / spacing", "Span", "Gov. D/C", "Sheet", "Result"]}
        align={["left", "left", "left", "left", "right", "right", "left"]}
        small
        rows={rows}
      />
      <SectionHead title="Package checks" />
      {/* final issue prints the passing checks only; open items are in the app's Validation panel */}
      <TextRow>
        <Status pass>OK</Status> —{" "}
        {checks
          .filter((c) => c.ok)
          .map((c) => c.text)
          .join("; ")}
      </TextRow>
      {final
        ? null
        : checks
            .filter((c) => !c.ok)
            .map((c, k) => (
              <TextRow key={k}>
                <Flag>ATTENTION — {c.text}</Flag>
              </TextRow>
            ))}
    </Sheet>
  );
}

/** Material entries (category, description) for the criteria sheet. */
export function materialsOf(r: AnyResult, c: { fc: number; fy: number }): [string, string][] {
  const concrete = (rebar = true, fc = c.fc): [string, string] => [
    "Concrete",
    `f'c = ${fc} psi${rebar ? `; reinforcing ASTM A615 Grade ${c.fy / 1000}` : ""}`,
  ];
  if ("design" in r) return [["Wood", r.design.mat.speciesLabel]];
  switch (r.kind) {
    case "wall":
      return [["Wood", r.typical.mat.speciesLabel]];
    case "post":
      return [["Wood", r.mat.speciesLabel]];
    case "shearWall":
      return [
        ["Wood", r.post.speciesLabel],
        ["Sheathing", "Wood structural panels per the shear wall schedule"],
      ];
    case "diaphragm":
      return [["Sheathing", "Wood structural panels per the diaphragm schedule"]];
    case "ledger":
      return [["Wood", `${r.input.ledger.species} ${r.input.ledger.grade}`]];
    case "footing":
      return [concrete(!!r.input.rebar)];
    case "holdownFooting":
    case "tieIn":
      return [concrete()];
    case "concreteBeam":
    case "concreteColumn":
    case "concreteSlab":
    case "slabOnGrade":
      return [concrete(true, r.input.fc)];
    case "retainingWall":
      return r.input.stem.material === "cmu"
        ? [concrete(), ["Masonry", "Concrete masonry units, ASTM C90; grout ASTM C476"]]
        : [concrete()];
    case "masonryWall":
      return r.input.material === "cmu"
        ? [["Masonry", `Concrete masonry units, ASTM C90; f'm = ${r.mat.fm ?? "—"} psi`]]
        : [concrete()];
    case "steelBeam":
    case "steelColumn":
      return [["Structural steel", `${r.shape.name}: ${r.gradeLabel}`]];
    case "basePlate":
      return [
        ["Structural steel", `Base plate: ${steelGrade(r.input.plate.grade).label}, F_y = ${fmt(r.FyPlate, 0)} ksi`],
        ["Anchor rods", r.rodSteel.label],
      ];
    case "beamBearing":
      return [
        ["Structural steel", `Bearing plate: ${steelGrade(r.input.plate.grade).label}`],
        ...(r.input.wall.material === "cmu"
          ? [["Masonry", `Concrete masonry units, ASTM C90; f'm = ${r.input.wall.fm} psi`] as [string, string]]
          : [concrete()]),
        ...(r.input.anchors
          ? [["Anchor rods", (ANCHOR_STEELS[r.input.anchors.steel] ?? ANCHOR_STEELS[0]).label] as [string, string]]
          : []),
      ];
    case "steelTruss":
      return Object.values(r.mats).map((x): [string, string] => [
        "Structural steel",
        `${x!.shape.name}: ${x!.gradeLabel}`,
      ]);
    case "cfsWall":
      return [["Cold-formed steel", `${r.input.designation}, F_y = ${fmt(r.input.Fy / 1000, 0)} ksi (AISI S100)`]];
    case "cfsOpening":
      return [
        ["Cold-formed steel", `${r.text.head} / ${r.text.jamb}, F_y = ${fmt(r.input.Fy / 1000, 0)} ksi (AISI S100)`],
      ];
    case "purlin":
      return [["Cold-formed steel", `${r.input.shape} purlin, F_y = ${fmt(r.input.Fy / 1000, 0)} ksi (AISI S100)`]];
    case "connector":
      return [["Connectors", `${r.item.manufacturer} connectors`]];
    case "woodConnection":
      return [
        ["Wood", `${r.input.main.species} ${r.input.main.grade}`],
        ["Bolts / lag screws", r.input.fastener.type === "lag" ? "Lag screws, ASME B18.2.1" : "Bolts, ASTM A307"],
        ...(r.input.side.kind === "steel"
          ? [["Structural steel", `Side plates: ${steelGrade(r.input.side.grade).label}`] as [string, string]]
          : []),
      ];
    case "steelConnection":
      return [
        [
          "Structural steel",
          `Connection material: ${steelGrade(r.input.type === "shearTab" ? r.input.plate.grade : r.input.angle.grade).label}`,
        ],
        [
          "Bolts",
          r.input.bolt.group === "A307"
            ? "ASTM A307"
            : `ASTM F3125 Grade ${r.input.bolt.group === "A" ? "A325" : "A490"}`,
        ],
        ...(r.input.type === "shearTab"
          ? [["Welding", `E${r.input.weld.FEXX}XX electrodes, AWS D1.1`] as [string, string]]
          : []),
      ];
    case "transfer":
    case "uplift":
      return [["Connectors", "Nails / connectors per the shear transfer and uplift schedules"]];
    case "truss":
      return [["Wood", "Prefabricated wood trusses (by manufacturer)"]];
    case "lintel":
      return [concrete()];
    case "sillAnchor":
      return [["Wood", `Sill plate: ${r.input.sill.species}`], concrete(false)];
    case "crawlSpace":
      return [];
    default:
      return [["Wood", "Wood members per the member sheets"]];
  }
}

export function CriteriaSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const p = m.project;
  const cr = p.criteria;
  const wood = materialsUsed(p).wood;
  const wcc = contextOf(p).windCC;
  const hip = p.members.some(
    (x) => ("windRoof" in x && x.windRoof?.startsWith("hip")) || (x.kind === "rafter" && x.plan?.roof === "hip"),
  );
  // a single slope has its own figure for its own pitch
  const monoSlopes = p.members.flatMap((x) =>
    x.kind === "rafter" && !x.gable && x.windRoof ? [+((Math.atan(x.rise / 12) * 180) / Math.PI).toFixed(1)] : [],
  );
  const roofShapes: Array<[RoofShape, string, number]> = [
    ["gable", "gable", wcc?.thetaDeg ?? 0],
    ...(hip ? [["hip", "hip", wcc?.thetaDeg ?? 0] as [RoofShape, string, number]] : []),
    ...[...new Set(monoSlopes)]
      .sort((x, y) => x - y)
      .map((t): [RoofShape, string, number] => ["mono", "single-slope", t]),
  ];
  const ft = footers(m);
  const used = new Map<string, [string, string]>();
  for (const o of design.outcomes.values())
    if (o.result) for (const [cat, text] of materialsOf(o.result, cr.concrete)) used.set(`${cat}|${text}`, [cat, text]);
  const presets = new Set(p.members.flatMap((x) => ("deflection" in x ? [x.deflection.preset] : [])));
  const combos = asdCombinations({
    includeWind: true,
    includeSeismic: true,
    SDS: cr.seismic.SDS,
    asce7: m.cycle.asce7,
  });
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-criteria">
      <SheetTitle
        title="Design criteria"
        subtitle={
          <>
            Engineered design per {m.cycle.building}
            {cr.liveBasis === "IRC" ? `; dwellings per ${m.cycle.residential}` : ""}
          </>
        }
      />
      <DesignBasis
        m={m}
        material={
          wood ? (
            <>
              ANSI/AWC {m.cycle.nds} and {m.cycle.ndsSupplement}; manufacturer ESRs for SCL and I-joists
            </>
          ) : (
            <>{referencedStandards(p, m.cycle)}</>
          )
        }
        tables={["ibc-1607.1", "ibc-1604.3", "asce7-C3.1"]}
        full
      />
      <SectionHead title="General" />
      <TR desc="Risk Category (IBC Table 1604.5)" expr={<B>{cr.riskCategory}</B>} />
      <TR
        desc="Live load basis"
        expr={
          <>{cr.liveBasis === "IRC" ? `${m.cycle.residential} Table R301.5` : `${m.cycle.building} Table 1607.1`}</>
        }
      />
      <TR
        desc="Roof live load"
        expr={
          <>
            L<sub>0</sub>
            {eq(`${f0(cr.roofLive.L0)} psf`)}{" "}
            {cr.roofLive.reduce ? "reduced per ASCE 7 §4.8.2 by tributary area and slope" : "— no reduction taken"}
          </>
        }
      />
      <TR
        desc="Long-term deflection factor (default)"
        expr={
          <>
            K<sub>cr</sub>
            {eq(f2(cr.Kcr))}
          </>
        }
      />
      <SectionHead title={`Deflection limits — ${m.cycle.building} Table 1604.3`} />
      <DataTable
        head={["Member group", "Live (L, Lr, S)", "Total (K_cr D + live)", "Used"]}
        rows={Object.values(DEFLECTION_PRESETS).map((d) => [
          d.label,
          `L / ${d.live}`,
          `L / ${d.total}`,
          presets.has(d.preset) ? "Yes" : "—",
        ])}
      />
      <TextRow italic>
        Cantilevers: L taken as twice the cantilever length. IRC Table R301.7 live-load limits are met or exceeded by
        these values.
      </TextRow>
      <SectionHead title="Snow" />
      <TR
        desc="Ground snow load"
        expr={
          <>
            p<sub>g</sub>
            {eq(`${f0(cr.snow.pg)} psf`)} {cr.snow.pg === 0 ? "— no snow load at this site" : ""}
            {cr.snow.pg > 0 && cr.snow.pgSource ? ` (${cr.snow.pgSource})` : ""}
          </>
        }
      />
      {cr.snow.pg > 0 ? (
        <TR
          desc="Factors"
          expr={
            <>
              C<sub>e</sub> = {f2(cr.snow.Ce)}; C<sub>t</sub> = {f2(cr.snow.Ct)};{" "}
              {m.cycle.snowIncludesIs ? (
                <>
                  I<sub>s</sub> = {f2(cr.snow.Is)};{" "}
                </>
              ) : null}
              {cr.snow.slippery ? "slippery surface" : "non-slippery surface"}
            </>
          }
        />
      ) : null}
      <SectionHead title="Wind and seismic — lateral analysis sheet" />
      <TR
        desc="Basic wind speed / exposure / topography"
        expr={
          <>
            V = {f0(cr.wind.V)} mph; Exposure {cr.wind.exposure}; K<sub>zt</sub> = {f2(cr.wind.Kzt)}
          </>
        }
      />
      {wcc ? (
        <>
          <TR
            desc={`Velocity pressure at h = ${f2(wcc.h)} ft (${m.cycle.asce7} Eq. 26.10-1)`}
            expr={
              <>
                K<sub>h</sub> = {f3(wcc.Kz ?? 0)}; q<sub>h</sub> = {f1(wcc.q ?? 0)} psf; q<sub>h</sub> K<sub>d</sub> ={" "}
                {f1(wcc.qEff)} psf; GC<sub>pi</sub> = ±{f2(wcc.GCpi ?? 0.18)}
              </>
            }
          />
          {roofShapes.map(([shape, name, theta], i) => (
            <DataTable
              key={`${shape}${theta}`}
              caption={`Components and cladding, ${name} roof at θ = ${f1(theta)}°, A = 10 ft², p = qh Kd [(GCp) − (GCpi)] ≥ 16 psf (${m.cycle.asce7} Ch. 30 Part 1)`}
              head={["Zone", "GCp (+ / −)", "p+ (psf)", "p− (psf)"]}
              align={["left", "right", "right", "right"]}
              small
              rows={ccTable(wcc.qEff, 10, theta, wcc.GCpi, { asce7: m.cycle.asce7, shape })
                .filter((r) => !i || r.surface === "roof")
                .map((r) => [
                  `${r.surface === "wall" ? "Wall" : "Roof"} zone ${r.zone}`,
                  `${f2(r.pos)} / ${f2(r.neg)}`,
                  `+${f1(r.pPos)}`,
                  `−${f1(r.pNeg)}`,
                ])}
            />
          ))}
        </>
      ) : null}
      <TR
        desc="Seismic"
        expr={
          <>
            S<sub>DS</sub> = {f3(cr.seismic.SDS)}; S<sub>D1</sub> = {f3(cr.seismic.SD1)}; Site Class{" "}
            {cr.seismic.siteClass}; SDC {cr.seismic.SDC}
          </>
        }
      />
      <SectionHead title="Foundation" />
      <TR
        desc="Allowable soil bearing"
        expr={
          <>
            q<sub>a</sub>
            {eq(`${f0(cr.soil.bearing)} psf`)} — <Flag>{cr.soil.source}</Flag>
          </>
        }
      />
      <TR
        desc="Soil unit weight / frost depth"
        expr={
          <>
            γ = {f0(cr.soil.density)} pcf; frost depth{" "}
            {cr.soil.frostDepth ? `${f0(cr.soil.frostDepth)} in` : "— (not applicable)"}
          </>
        }
      />
      <TR
        desc="Concrete / reinforcement"
        expr={
          <>
            f'<sub>c</sub> = {f0(cr.concrete.fc)} psi (28 day); f<sub>y</sub> = {f0(cr.concrete.fy)} psi; cover{" "}
            {f1(cr.concrete.cover)} in. cast against earth
          </>
        }
      />
      <SectionHead title="Materials used in this package" />
      {[...used.entries()]
        .sort((a, b) => a[1][0].localeCompare(b[1][0]))
        .map(([k, [cat, text]]) => (
          <TR key={k} desc={cat} expr={<>{text}</>} />
        ))}
      <SectionHead title="Load combinations — ASCE 7 §2.4.1 and §2.4.5 (ASD)" />
      <DataTable
        head={wood ? ["Ref.", "Combination", "C_D (NDS Table 2.3.2)"] : ["Ref.", "Combination"]}
        small
        rows={combos.map((c) => (wood ? [c.ref, c.label, f2(loadDurationFactor(c))] : [c.ref, c.label]))}
      />
      <TextRow italic>
        {wood ? `${CD_TABLE_NOTE}. ` : ""}Each member lists only the combinations relevant to the loads it carries.
      </TextRow>
    </Sheet>
  );
}

export function LoadsSheet({ m }: { m: SheetMeta }) {
  const final = useFinal();
  const p = m.project;
  const ft = footers(m);
  const liveUses = new Set<string>();
  for (const x of p.members) {
    if ("live" in x && x.live?.use) liveUses.add(x.live.use);
    if (x.kind === "beam") for (const a of x.area) if (a.live?.use) liveUses.add(a.live.use);
  }
  const usedAssemblies = new Set<string>();
  for (const x of p.members) {
    if ("dead" in x && x.dead?.assemblyId) usedAssemblies.add(x.dead.assemblyId);
    if (x.kind === "beam" || x.kind === "wall") {
      for (const a of x.area) if (a.dead?.assemblyId) usedAssemblies.add(a.dead.assemblyId);
      for (const w of x.walls) if (w.dead.assemblyId) usedAssemblies.add(w.dead.assemblyId);
    }
    if ((x.kind === "wall" || x.kind === "shearWall") && x.self.assemblyId) usedAssemblies.add(x.self.assemblyId);
  }
  if (p.lateral?.enabled)
    for (const st of p.lateral.stories) for (const it of st.items) if (it.assemblyId) usedAssemblies.add(it.assemblyId);
  const cr = p.criteria;
  const snowExample =
    cr.snow.pg > 0
      ? snowLoads({
          edition: m.cycle.asce7,
          pg: cr.snow.pg,
          pgSource: cr.snow.pgSource,
          Ce: cr.snow.Ce,
          Ct: cr.snow.Ct,
          Is: cr.snow.Is,
          rise: 0,
          slippery: cr.snow.slippery,
          W: 20,
          gable: true,
        })
      : undefined;
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-loads">
      <SheetTitle
        title="Design loads"
        subtitle={
          <>
            Dead loads per ASCE 7 Table C3.1-1a; live loads per{" "}
            {cr.liveBasis === "IRC" ? `${m.cycle.residential} Table R301.5` : `${m.cycle.building} Table 1607.1`}; roof
            live and snow per {m.cycle.asce7}
          </>
        }
      />
      <DesignBasis m={m} tables={["asce7-C3.1", "ibc-1607.1"]} />
      <SectionHead title="Dead load assemblies" />
      {p.assemblies
        .filter((a) => usedAssemblies.has(a.id))
        .map((a) => {
          const sum = assemblySum(a);
          let design: string;
          try {
            design = `${f1(assemblyDesignValue(a))} psf`;
          } catch (e) {
            design = e instanceof Error ? e.message : "invalid";
          }
          return (
            <DataTable
              key={a.id}
              caption={`${a.id} — ${a.name} (${a.basis === "sloped" ? "per ft² of roof surface" : a.basis === "wall" ? "per ft² of wall" : "per ft² of plan area"})`}
              head={["Component", "psf", "Source"]}
              align={["left", "right", "left"]}
              small
              rows={[
                ...a.components.map((c) => [
                  c.overridden ? <Flag key="n">{c.name}</Flag> : c.name,
                  needsVerify(c) ? <Flag key="v">{f2(c.psf)}</Flag> : f2(c.psf),
                  c.overridden ? (
                    final ? (
                      "Engineer of Record"
                    ) : (
                      <Flag key="s">Override — VERIFY</Flag>
                    )
                  ) : c.source === "C3.1-1a" ? (
                    "ASCE 7 Table C3.1-1a"
                  ) : c.source === "typical" ? (
                    final ? (
                      "Material unit weight"
                    ) : (
                      <Flag key="t">Typical value — VERIFY with product</Flag>
                    )
                  ) : c.source === "computed" ? (
                    "Computed"
                  ) : final ? (
                    "Engineer of Record"
                  ) : (
                    "Entered"
                  ),
                ]),
                [<b key="s">Itemized sum</b>, <b key="v">{f2(sum)}</b>, ""],
                [
                  <b key="d">Design value</b>,
                  <b key="w">{design}</b>,
                  a.designValue !== undefined ? "Rounded up for design" : "Itemized sum",
                ],
              ]}
            />
          );
        })}
      {!final && p.assemblies.some((a) => !usedAssemblies.has(a.id)) ? (
        <TextRow italic>
          Assemblies defined but not used by any member:{" "}
          {p.assemblies
            .filter((a) => !usedAssemblies.has(a.id))
            .map((a) => `${a.id} ${a.name}`)
            .join("; ")}
          .
        </TextRow>
      ) : null}
      <SectionHead title="Live loads" />
      <DataTable
        head={["Use", "psf", "Reference", "Used"]}
        align={["left", "right", "left", "left"]}
        small
        rows={LIVE_LOADS.filter((l) => l.use !== "none").map((l) => {
          const v = liveLoad(l.use, cr.liveBasis, m.cycle);
          return [
            l.label + (l.concentrated ? ` — concentrated ${l.concentrated}` : ""),
            f0(v.psf),
            v.ref,
            liveUses.has(l.use) ? "Yes" : "—",
          ];
        })}
      />
      <TextRow italic>
        Floor live load reduction (ASCE 7 §4.7) is not taken. Uninhabitable attic loads are not combined with other live
        loads.
      </TextRow>
      <SectionHead title="Roof live load — ASCE 7 §4.8" />
      <TR
        desc="Ordinary roof live load"
        expr={
          <>
            L<sub>0</sub>
            {eq(`${f0(cr.roofLive.L0)} psf`)} on horizontal projection
          </>
        }
      />
      <TR
        desc="Reduction"
        expr={
          cr.roofLive.reduce ? (
            <>
              L<sub>r</sub> = L<sub>0</sub> R<sub>1</sub> R<sub>2</sub>, 12 ≤ L<sub>r</sub> ≤ 20 psf; R<sub>1</sub> from
              tributary area, R<sub>2</sub> from rise F (Eq. 4.8-1) — computed on each member sheet
            </>
          ) : (
            <>None taken (conservative)</>
          )
        }
      />
      <SectionHead title={`Snow — ${m.cycle.asce7} Chapter 7`} />
      {snowExample ? (
        <>
          <TR
            desc="Flat-roof snow load"
            expr={
              <>
                p<sub>f</sub> = 0.7 C<sub>e</sub> C<sub>t</sub>{" "}
                {m.cycle.snowIncludesIs ? (
                  <>
                    I<sub>s</sub>{" "}
                  </>
                ) : null}
                p<sub>g</sub>
                {eq(`${f2(snowExample.pf)} psf`)} ({snowExample.refs.pf})
              </>
            }
          />
          <TR
            desc="Sloped-roof snow load"
            expr={
              <>
                p<sub>s</sub> = C<sub>s</sub> p<sub>f</sub> — C<sub>s</sub> from Fig. 7.4-1 for each roof slope (member
                sheets)
              </>
            }
          />
          <TR
            desc="Minimum snow load, slopes < 15°"
            expr={
              <>
                p<sub>m</sub>
                {eq(`${f2(snowExample.pm)} psf`)} ({snowExample.refs.pm})
              </>
            }
          />
          {snowExample.flags.map((f, i) => (
            <TextRow key={i}>
              <Flag>{f}</Flag>
            </TextRow>
          ))}
        </>
      ) : (
        <TR
          desc="Ground snow load"
          expr={
            <>
              p<sub>g</sub> = 0 psf — snow loads do not apply
            </>
          }
        />
      )}
    </Sheet>
  );
}

const byMark = <T extends { mark: string }>(a: T, b: T) => a.mark.localeCompare(b.mark, undefined, { numeric: true });
const pf = (r: { pass: boolean }) => <Status pass={r.pass} />;

export function SchedulesSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const p = m.project;
  const results = [...design.outcomes.values()].map((o) => o.result).filter((r): r is AnyResult => !!r);
  const of = <K extends AnyResult["kind"]>(...k: K[]) =>
    results.filter((r): r is Extract<AnyResult, { kind: K }> => (k as string[]).includes(r.kind)).sort(byMark);
  const framing = of("joist", "rafter", "ceilingJoist", "ijoist");
  const trusses = of("truss");
  const wts = of("woodTruss");
  const strs = of("steelTruss");
  const beams = of("beam");
  const walls = of("wall");
  const posts = of("post");
  const sws = of("shearWall");
  const spn = of("shearPanel");
  const cns = of("connector");
  const ftgs = of("footing");
  const sbs = of("steelBeam");
  const scs = of("steelColumn");
  const bps = of("basePlate");
  const dias = of("diaphragm");
  const sts = of("transfer");
  const ups = of("uplift");
  const lgs = of("ledger");
  const cws = of("masonryWall");
  const hfs = of("holdownFooting");
  const tis = of("tieIn");
  const cons = [...of("woodConnection"), ...of("steelConnection")];
  const rws = of("retainingWall");
  const gps = of("guardPost");
  const strp = of("stair");
  const css = of("cfsWall");
  const pus = of("purlin");
  const ops = of("cfsOpening");
  const cbs = of("concreteBeam");
  const ccs = of("concreteColumn");
  const css2 = of("concreteSlab");
  const sgs = of("slabOnGrade");
  const joints = typicalJoints(connectionSchedule(p, design));
  /** hold-downs with the same device, end post and anchor are one row */
  const holds: {
    device: string;
    marks: string[];
    T: number;
    allow: number;
    post: string;
    fasteners: string;
    anchor: string;
  }[] = [];
  for (const r of sws) {
    if (!r.holdown) continue;
    const { item, T } = r.holdown;
    const a = r.input.holdownAnchor;
    const e = r.input.endPost;
    const row = {
      device: hardwareLabel(item),
      post: `(${e.plies}) ${e.size}`,
      fasteners: item.fasteners || "—",
      anchor: a
        ? `${fmtInFraction(a.d)}" ${a.steel}, embed ${f0(a.hef)}"${a.reinf ? `, w/ (${a.reinf.n}) ${a.reinf.bar} hooked verticals` : ""}`
        : `${fmtInFraction(item.anchorDia ?? 0.625)}" ${r.input.sill.type === "framing" ? "rod through the floor to the wall below" : "anchor per manufacturer"}`,
    };
    const same = holds.find((h) => (Object.keys(row) as (keyof typeof row)[]).every((k) => h[k] === row[k]));
    if (same) {
      same.marks.push(r.mark);
      same.T = Math.max(same.T, T);
    } else holds.push({ ...row, marks: [r.mark], T, allow: item.tension ?? 0 });
  }
  const usedHw = new Set<string>([
    ...cns.map((c) => c.item.id),
    ...sws.flatMap((x) => (x.holdown ? [x.holdown.item.id] : [])),
    ...spn.map((x) => x.item.id),
    ...sws.flatMap((x) => (x.ftao?.strap ? [x.ftao.strap.item.id] : [])),
    ...dias.flatMap((x) =>
      x.input.chord.splice.type === "strap" && x.input.chord.splice.strapId ? [x.input.chord.splice.strapId] : [],
    ),
    ...sts.flatMap((x) => (x.input.connector.type === "clip" ? [x.input.connector.hardwareId] : [])),
    ...ups.flatMap((x) =>
      x.input.levels.flatMap((l) => (l.connector.type === "hardware" ? [l.connector.hardwareId] : [])),
    ),
  ]);
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-schedules">
      <SheetTitle
        title="Schedules"
        subtitle={<>Generated from the member results — schedules and sheets cannot disagree</>}
      />
      {framing.length ? (
        <DataTable
          caption="Framing schedule (repetitive members)"
          head={[
            "Mark",
            "Member",
            "Size / species / grade",
            "Spacing",
            "Span",
            "Bearing / connection",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={framing.map((r) => [
            r.mark,
            r.title,
            r.kind === "ijoist" ? `${r.input.depth} ${r.input.series}` : r.design.mat.label,
            `${fmt(r.input.spacing, r.input.spacing % 1 ? 1 : 0)} in. o.c.`,
            spansText(r),
            r.kind === "ceilingJoist" && r.tension?.nail
              ? `Heel: ${r.tension.nail.provided} × ${r.tension.nail.label.split(" (")[0]}`
              : r.kind === "rafter"
                ? `Seat ${fmtInFraction(r.input.plateSeat)} in.${r.input.seatCut ? `, birdsmouth ${fmtInFraction(r.input.seatCut)} in.` : ""}`
                : `${r.input.bearing.map((b) => fmtInFraction(b)).join(" / ")} in.`,
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {cbs.length ? (
        <DataTable
          caption="Concrete beam schedule"
          head={[
            "Mark",
            "b × h (in.)",
            "f'c (psi)",
            "Span",
            "Bottom bars",
            "Top bars",
            "Stirrups",
            "Cover (in.)",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={cbs.map((r) => [
            r.mark,
            `${f0(r.input.b)} × ${f0(r.input.h)}`,
            f0(r.input.fc),
            spansText(r),
            `(${r.input.bottom.count}) ${r.input.bottom.size} cont.`,
            `(${r.input.top.count}) ${r.input.top.size} cont.`,
            r.input.stirrup.end === r.input.stirrup.rest
              ? `${r.input.stirrup.size} @ ${f0(r.input.stirrup.end)}" full length`
              : `${r.input.stirrup.size} @ ${f0(r.input.stirrup.end)}" for ${fmtFtIn(r.endZone)} each end, @ ${f0(r.input.stirrup.rest)}" bal.`,
            fmtInFraction(r.input.cover),
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {ccs.length ? (
        <DataTable
          caption="Concrete column schedule"
          head={[
            "Mark",
            "b × h (in.)",
            "f'c (psi)",
            "Height",
            "Vertical bars",
            "Ties",
            "Cover (in.)",
            "Base reaction max (lb)",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={ccs.map((r) => [
            r.mark,
            `${f0(r.input.b)} × ${f0(r.input.h)}`,
            f0(r.input.fc),
            fmtFtIn(r.input.height),
            `(${r.count}) ${r.input.bars.size}, matching dowels`,
            `${r.input.ties.size} @ ${f0(r.input.ties.spacing)}"`,
            fmtInFraction(r.input.cover),
            f0(r.reactions[0].maxDown),
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {css2.length || sgs.length ? (
        <DataTable
          caption="Concrete slab schedule"
          head={[
            "Mark",
            "Type",
            "Thickness (in.)",
            "f'c (psi)",
            "Span / joints",
            "Bottom bars",
            "Top bars",
            "Other bars",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={[
            ...css2.map((r) => [
              r.mark,
              "One-way slab",
              fmtInFraction(r.input.h),
              f0(r.input.fc),
              spansText(r),
              `${r.input.bottom.size} @ ${f0(r.input.bottom.spacing)}"`,
              `${r.input.top.size} @ ${f0(r.input.top.spacing)}"`,
              `${r.input.temp.size} @ ${f0(r.input.temp.spacing)}" temp.`,
              f3(r.governing.ratio),
              pf(r),
            ]),
            ...sgs.map((r) => [
              r.mark,
              "Slab on grade",
              fmtInFraction(r.input.h),
              f0(r.input.fc),
              spansText(r),
              "—",
              "—",
              `${r.input.bars.size} @ ${f0(r.input.bars.spacing)}" e.w. mid-depth`,
              f3(r.governing.ratio),
              pf(r),
            ]),
          ]}
        />
      ) : null}
      {trusses.length ? (
        <DataTable
          caption="Truss schedule (deferred submittal — reactions from the truss design)"
          head={["Mark", "Type", "Span", "Spacing", "Max down per bearing (lb)", "Max uplift (lb)", "Design ref."]}
          small
          rows={trusses.map((r) => [
            r.mark,
            r.title,
            fmtFtIn(r.input.span),
            r.input.girder ? `${r.input.plies}-ply girder` : `${f0(r.input.spacing)} in. o.c.`,
            r.reactions.map((x) => `${x.name} ${f0(x.maxDown)}`).join("; "),
            r.reactions.some((x) => x.minNet < 0) ? f0(-Math.min(...r.reactions.map((x) => x.minNet))) : "—",
            r.input.designRef || "—",
          ])}
        />
      ) : null}
      {wts.length ? (
        <DataTable
          caption="Wood truss schedule"
          head={[
            "Mark",
            "Type",
            "Span",
            "Spacing",
            "Top chord",
            "Bottom chord",
            "Webs",
            "Joints",
            "Max down / uplift (lb)",
            "Result",
          ]}
          small
          rows={wts.map((r) => [
            r.mark,
            r.input.type === "parallel"
              ? `Parallel chord, ${r.input.panels ?? 8} panels`
              : r.input.type[0].toUpperCase() + r.input.type.slice(1),
            fmtFtIn(r.input.span),
            `${f0(r.input.spacing)} in. o.c.`,
            `${r.input.tc.size} ${r.input.tc.species} ${r.input.tc.grade}`,
            `${r.input.bc.size} ${r.input.bc.species} ${r.input.bc.grade}`,
            `${r.input.web.size} ${r.input.web.species} ${r.input.web.grade}${r.input.webBracing === "midpoint" ? ", braced at mid-length" : ""}`,
            r.input.joint.type === "plate"
              ? "metal plates (by manufacturer)"
              : r.input.joint.type === "nailed"
                ? "nailed gussets"
                : "bolted gussets",
            r.reactions.map((x) => `${f0(x.maxDown)}${x.minNet < 0 ? ` / ${f0(-x.minNet)} up` : ""}`).join("; "),
            pf(r),
          ])}
        />
      ) : null}
      {strs.length ? (
        <DataTable
          caption="Steel truss schedule"
          head={[
            "Mark",
            "Pattern",
            "Span / rise",
            "Spacing",
            "Top chord",
            "Bottom chord",
            "Webs",
            "Chord bracing (top / bottom)",
            "Max down / uplift (lb)",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={strs.map((r) => [
            r.mark,
            `${STEEL_TRUSS_PATTERNS[r.input.pattern].label}, ${r.panels} panels`,
            `${fmtFtIn(r.input.span)} / ${fmtFtIn(r.input.rise)}`,
            `${f2(r.input.spacing)} ft o.c.`,
            `${r.input.sections.TC.shape} ${r.input.sections.TC.grade}`,
            `${r.input.sections.BC.shape} ${r.input.sections.BC.grade}`,
            (["EV", "V", "D"] as const)
              .filter((g) => r.input.sections[g])
              .map((g) => `${g}: ${r.input.sections[g]!.shape}`)
              .join("; "),
            `${r.input.topBracing ? fmtFtIn(r.input.topBracing) : "panel pts"} / ${r.input.bottomBracing ? fmtFtIn(r.input.bottomBracing) : "panel pts"}`,
            r.reactions.map((x) => `${f0(x.maxDown)}${x.minNet < 0 ? ` / ${f0(-x.minNet)} up` : ""}`).join("; "),
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {[
        { caption: "Beam schedule", rows: beams.filter((r) => r.input.role !== "header"), studs: false },
        { caption: "Header schedule", rows: beams.filter((r) => r.input.role === "header"), studs: true },
      ].map(({ caption, rows, studs }) =>
        rows.length ? (
          <DataTable
            key={caption}
            caption={caption}
            head={[
              "Mark",
              "Type",
              "Size / grade",
              "Span",
              "Bearing (in.)",
              ...(studs ? ["Studs each side"] : []),
              "Reactions, max down (lb)",
              "Gov. D/C",
              "Result",
            ]}
            small
            rows={rows.map((r) => [
              r.mark,
              r.title,
              r.callout,
              spansText(r),
              r.input.bearing.map((b) => fmtInFraction(b)).join(" / "),
              ...(studs ? [headerStuds(p, r.mark)] : []),
              r.reactions.map((x) => `${x.name} ${f0(x.maxDown)}`).join("; "),
              f3(r.governing.ratio),
              pf(r),
            ])}
          />
        ) : null,
      )}
      {wallsByLevel(p, walls).map((t) => (
        <DataTable
          key={t.level}
          caption={`Wall schedule (stud walls)${t.level ? ` — ${t.level}` : ""}`}
          head={[...WALL_HEAD, "Gov. D/C", "Result"]}
          small
          rows={t.walls.map((r) => [...wallRow(p, design, r), f3(r.governing.ratio), pf(r)])}
        />
      ))}
      {posts.length ? (
        <DataTable
          caption="Post schedule"
          head={[
            "Mark",
            "Size / grade",
            "Height",
            "Base reaction max (lb)",
            "Uplift (lb)",
            "Cap / base",
            "Gov. D/C",
            "Result",
          ]}
          small
          rows={posts.map((r) => [
            r.mark,
            r.callout.split(",")[0],
            fmtFtIn(r.input.height),
            f0(r.reactions[0].maxDown),
            r.reactions[0].minNet < 0 ? f0(-r.reactions[0].minNet) : "—",
            joints
              .filter((j) => j.supported.includes(r.mark) || j.receivers.includes(r.mark))
              .map((j) => `${j.mark} ${j.hardware}`)
              .join("; ") || "per schedule",
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {sws.length ? (
        <DataTable
          caption="Shear wall schedule"
          head={[
            "Mark",
            "Line",
            "Length × height",
            "Sheathing",
            "Edge / field nailing",
            "v (plf) / allow.",
            "Hold-down",
            "Sill anchor",
            "Result",
          ]}
          small
          rows={sws.map((r) => [
            r.mark,
            r.demand.lineName,
            `${fmtFtIn(r.input.b)} × ${fmtFtIn(r.input.h)}`,
            r.sides.map((x) => x.row.label).join(" + "),
            r.sides.map((x) => `${x.row.nail} @ ${x.spacing}" / 12"`).join(" + "),
            `${f0(Math.max(r.vS, r.vW))} / ${f0(r.vS >= r.vW ? r.vAllowS : r.vAllowW)}`,
            r.holdown ? r.holdown.item.model : "—",
            r.input.sill.type === "framing"
              ? `Sole plate, ${sts.find((t) => t.input.interface === "sole-plate" && t.demand.sourceText.startsWith(`${r.mark} `))?.mark ?? "see ST"}`
              : `${r.input.sill.type === "cast-in" ? `${fmtInFraction(r.input.sill.d)}" A.B.` : (r.input.sill.label ?? "PIA")} @ ${f0(r.input.sill.spacing)}"`,
            pf(r),
          ])}
        />
      ) : null}
      {spn.length ? (
        <DataTable
          caption="Portal frame / prefabricated shear panel schedule"
          head={["Mark", "Line", "Product", "Qty", "Size (W × H)", "V (lb) / allow.", "Drift (in) / allow.", "Result"]}
          small
          rows={spn.map((r) => [
            r.mark,
            r.demand.lineName,
            `${r.item.manufacturer} ${r.item.model}`,
            String(r.input.count),
            `${fmtFtIn((r.item.panel?.width ?? 0) / 12)} × ${fmtFtIn((r.item.panel?.height ?? 0) / 12)}`,
            r.Vs / (r.item.panel?.Vs || 1) >= r.Vw / (r.item.panel?.Vw || 1)
              ? `${f0(r.Vs)} / ${f0(r.item.panel?.Vs ?? 0)} (E)`
              : `${f0(r.Vw)} / ${f0(r.item.panel?.Vw ?? 0)} (W)`,
            r.drift.dxe > 0 ? `${f2(r.drift.dx)} / ${f2(r.drift.allow)}` : "—",
            pf(r),
          ])}
        />
      ) : null}
      {holds.length ? (
        <DataTable
          caption="Hold-down schedule"
          head={[
            "Hold-down",
            "Each end of",
            "Max. tension T (lb)",
            "Allowable (lb)",
            "End post",
            "Fasteners",
            "Anchor",
          ]}
          small
          rows={holds.map((h) => [
            h.device,
            markRanges(h.marks).join(", "),
            f0(h.T),
            f0(h.allow),
            h.post,
            h.fasteners,
            h.anchor,
          ])}
        />
      ) : null}
      {joints.length ? (
        <DataTable
          caption="Connection schedule"
          head={[
            "Mark",
            "Connection",
            "Supported",
            "Supported by",
            "Hardware, plates and bolts",
            "Fasteners",
            "Max. load, ASD",
            "Calculation",
          ]}
          widths={[5, 10, 12, 13, 22, 18, 10, 10]}
          small
          rows={joints.map((j) => [
            j.mark,
            j.name,
            markRanges(j.supported).join(", "),
            markRanges(j.receivers).join(", "),
            j.hardware,
            j.fasteners ?? "—",
            [j.down > 0.5 ? `${f0(j.down)} ${j.unit}` : "", j.uplift > 0.5 ? `${f0(j.uplift)} ${j.unit} uplift` : ""]
              .filter(Boolean)
              .join("; ") || "—",
            j.designs.length
              ? markRanges(j.designs).join(", ")
              : j.status === "by design"
                ? "with the member"
                : j.status === "schedule"
                  ? "typical detail"
                  : j.status === "suggested"
                    ? "allowable per catalog"
                    : "to be selected",
          ])}
        />
      ) : null}
      {cns.length ? (
        <DataTable
          caption="Connector schedule"
          head={["Tag", "Model", "Location", "Qty", "Max demand (lb)", "Gov. D/C", "Result"]}
          small
          rows={cns.map((r) => [
            r.mark,
            r.item.model,
            `${r.input.sourceMark} ${r.input.supportName}`,
            String(r.input.quantity),
            f0(r.governing.demand),
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {ftgs.length ? (
        <DataTable
          caption="Foundation schedule"
          head={["Type mark", "Ftg. size", "Reinforcement", "Depth below grade", "q max / q_a (psf)", "Result"]}
          small
          rows={ftgs.map((r) => [
            r.mark,
            r.input.type === "strip"
              ? `${fmtFtIn(r.input.B)} W × ${f0(r.input.h)}" D continuous`
              : `${fmtFtIn(r.input.B)} × ${fmtFtIn(r.input.L ?? r.input.B)} × ${f0(r.input.h)}" D`,
            [
              r.input.rebar
                ? r.input.type === "strip"
                  ? `${r.input.rebar.size} @ ${f0(r.input.rebar.spacing ?? 12)}" transverse`
                  : `(${r.input.rebar.count}) ${r.input.rebar.size} each way`
                : r.input.longitudinal
                  ? ""
                  : "plain concrete",
              r.input.longitudinal
                ? `(${r.input.longitudinal.top}) ${r.input.longitudinal.size} T & (${r.input.longitudinal.bottom}) ${r.input.longitudinal.size} B`
                : "",
            ]
              .filter(Boolean)
              .join("; "),
            `${f0(r.input.depth)}"`,
            `${f0(r.serviceGov.q)} / ${f0(r.input.qa)}`,
            pf(r),
          ])}
        />
      ) : null}
      {sbs.length || scs.length ? (
        <DataTable
          caption="Steel beam and column schedule"
          head={["Mark", "Member", "Section / grade", "Span / height", "Bracing", "Method", "Gov. D/C", "Result"]}
          small
          rows={[
            ...sbs.map((r) => [
              r.mark,
              r.title,
              r.callout,
              spansText(r),
              r.input.Lb > 0 ? rich(`L_b = ${fmtFtIn(r.input.Lb)}`) : "continuous",
              r.method,
              f3(r.governing.ratio),
              pf(r),
            ]),
            ...scs.map((r) => [
              r.mark,
              r.title,
              `${r.shape.name} ${r.gradeLabel}`,
              fmtFtIn(r.input.height),
              `K = ${r.input.Kx} / ${r.input.Ky}`,
              r.method,
              f3(r.governing.ratio),
              pf(r),
            ]),
          ]}
        />
      ) : null}
      {bps.length ? (
        <DataTable
          caption="Base plate schedule"
          head={["Mark", "Column", "Plate N × B × t", "Anchor rods", "Embedment", "Weld", "Result"]}
          small
          rows={bps.map((r) => [
            r.mark,
            r.input.sourceMark ? `${r.input.sourceMark} (${r.col.name})` : r.col.name,
            `${fmtInFraction(r.input.plate.N)}" × ${fmtInFraction(r.input.plate.B)}" × ${fmtInFraction(r.input.plate.tp)}"`,
            `(${r.input.rod.nx * r.input.rod.ny}) ${fmtInFraction(r.input.rod.d)}" ${r.rodSteel.label} @ ${fmtInFraction(r.input.rod.sx)}" × ${fmtInFraction(r.input.rod.sy)}"`,
            `${fmtInFraction(r.input.rod.hef)}" ${r.input.rod.type}`,
            `${fmtInFraction(r.input.weld.w)}" fillet all round`,
            pf(r),
          ])}
        />
      ) : null}
      {dias.length ? (
        <DataTable
          caption="Diaphragm schedule"
          head={[
            "Mark",
            "Level / load dir.",
            "Sheathing",
            "Nailing (edge / field)",
            "Blocking",
            "Max v (plf) / allow.",
            "Chord splice",
            "Result",
          ]}
          small
          rows={dias.map((r) => {
            const vs = Math.max(...r.segments.map((x) => 0.7 * x.vE));
            const vw = Math.max(...r.segments.map((x) => 0.6 * x.vW));
            return [
              r.mark,
              `${r.input.level} / ${r.input.dir}`,
              r.values.row.label,
              r.input.blocked
                ? `${r.input.edge.replace("2.5", "2-1/2").replace("/", '" / ')}" (boundary / other edges), 12" field`
                : '6" edge, 12" field',
              r.input.blocked ? "Blocked" : "Unblocked",
              `${f0(Math.max(vs, vw))} / ${f0(vs >= vw ? r.vAllowS : r.vAllowW)}`,
              r.chord.spliceText.split(":")[0],
              pf(r),
            ];
          })}
        />
      ) : null}
      {sts.length || ups.length ? (
        <DataTable
          caption="Shear transfer and uplift connection schedule"
          head={["Tag", "Connection", "Connector", "Spacing", "Demand / capacity (lb)", "Result"]}
          small
          rows={[
            ...sts.map((r) => [
              r.mark,
              `${r.input.interface.replace(/-/g, " ")} — ${r.demand.sourceText}`,
              r.callout,
              `${f0(r.input.spacing)}" o.c.`,
              `${f0(r.perFastener)} / ${f0(r.capacity)}`,
              pf(r),
            ]),
            ...ups.flatMap((r) =>
              r.rows.map((x, i) => [
                i === 0 ? r.mark : "",
                `${x.label} (${r.input.sourceMark})`,
                x.model,
                `${f0(x.spacing)}" o.c.`,
                `${f0(x.F)} / ${f0(x.capacity)}`,
                <Status key="s" pass={x.F <= x.capacity}>
                  {x.F <= x.capacity ? "OK" : "FAIL"}
                </Status>,
              ]),
            ),
          ]}
        />
      ) : null}
      {lgs.length ? (
        <DataTable
          caption="Ledger schedule"
          head={["Mark", "Member size", "Anchorage", "Support", "Gov. D/C", "Result"]}
          small
          rows={lgs.map((r) => [
            r.mark,
            `${r.input.ledger.size} ${r.input.ledger.species} ${r.input.ledger.grade}`,
            `${fmtInFraction(r.input.fastener.D)}" ${r.input.fastener.type === "bolt" ? "bolts" : "lag screws"} @ ${f0(r.input.fastener.spacing)}" o.c.`,
            r.supportText,
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {cws.length ? (
        <DataTable
          caption="Concrete / CMU wall schedule"
          head={["Mark", "Wall", "Height", "Vertical reinf.", "Horizontal reinf.", "Material", "Gov. D/C", "Result"]}
          small
          rows={cws.map((r) => [
            r.mark,
            `${fmtInFraction(r.input.t)}" ${r.input.material === "cmu" ? "CMU, fully grouted" : "concrete"}`,
            fmtFtIn(r.input.h) +
              (r.input.parapet && r.input.support !== "cantilever" ? ` + ${fmtFtIn(r.input.parapet)} parapet` : ""),
            `${r.input.vertical.size} @ ${f0(r.input.vertical.spacing)}" o.c.${r.input.vertical.layout === "each-face" ? " E.F." : ""}`,
            `${r.input.horizontal.count > 1 ? `(${r.input.horizontal.count}) ` : ""}${r.input.horizontal.size} @ ${f0(r.input.horizontal.spacing)}" o.c.`,
            r.input.material === "cmu"
              ? `f'm ${f0(r.input.cmu!.fm)} psi, Type ${r.input.cmu!.mortar} mortar, Gr. ${f0(r.input.fy / 1000)}`
              : `f'c ${f0(r.input.concrete!.fc)} psi, Gr. ${f0(r.input.fy / 1000)}`,
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {hfs.length ? (
        <DataTable
          caption="Shear-wall / hold-down footing schedule"
          head={["Mark", "Under", "Footing size", "Reinforcement", "q_max / q_a", "Overturning", "Result"].map((h) =>
            rich(h),
          )}
          small
          rows={hfs.map((r) => [
            r.mark,
            r.wallMark,
            `${f0(r.input.B * 12)}" W × ${f0(r.input.h)}" D × ${fmtFtIn(r.input.Lf)}`,
            r.input.longitudinal
              ? `(${r.input.longitudinal.top}) ${r.input.longitudinal.size} T, (${r.input.longitudinal.bottom}) ${r.input.longitudinal.size} B`
              : "plain",
            f3(r.govBearing.qRatio),
            f3(r.govOT.otRatio),
            pf(r),
          ])}
        />
      ) : null}
      {tis.length ? (
        <DataTable
          caption="Tie-in to existing concrete schedule"
          head={["Mark", "Joint", "Dowel / anchor", "Embedment", "Adhesive", "φN_n / φV_n (plf)", "Result"].map((h) =>
            rich(h),
          )}
          small
          rows={tis.map((r) => [
            r.mark,
            r.input.joint,
            `${r.input.anchor.kind === "rebar" ? r.input.anchor.size : `${fmtInFraction(r.d)}" rod`} @ ${f0(r.input.spacing)}" o.c.`,
            `${f1(r.input.hef)}"`,
            `${r.input.product.name} (${r.input.product.report})`,
            `${f0(r.perFoot.phiNn)} / ${f0(r.perFoot.phiVn)}`,
            pf(r),
          ])}
        />
      ) : null}
      {cons.length ? (
        <DataTable
          caption="Bolted, nailed and welded connections designed"
          head={["Mark", "Type", "Connection", "Load from", "Gov. D/C", "Result"]}
          small
          rows={cons.map((r) => [
            r.mark,
            r.title,
            r.callout,
            r.input.source || "entered",
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {rws.length ? (
        <DataTable
          caption="Retaining wall schedule"
          head={[
            "Mark",
            "Retained",
            "Stem",
            "Stem reinforcement",
            "Footing B × h",
            "Toe / heel",
            "Footing bars",
            "FS sliding / OT",
            "q_max (psf)",
            "Result",
          ].map((h) => rich(h))}
          small
          rows={rws.map((r) => {
            const w = r.input;
            const minS = Math.min(...r.stability.map((x) => x.FSs));
            const minO = Math.min(...r.stability.map((x) => x.FSo));
            return [
              r.mark,
              fmtFtIn(w.Hr),
              `${fmtFtIn(w.stem.height)} × ${fmt(w.stem.t, 3).replace(/0+$/, "").replace(/\.$/, "")}" ${w.stem.material === "cmu" ? "CMU" : "conc."}`,
              `${w.stem.vertical.size} @ ${f0(w.stem.vertical.spacing)}" vert., ${w.stem.horizontal.size} @ ${f0(w.stem.horizontal.spacing)}" horiz.; dowels ${w.stem.vertical.size} std. hook`,
              `${fmtFtIn(r.geo.B)} × ${f0(w.footing.h)}"`,
              `${fmtFtIn(w.footing.toe)} / ${fmtFtIn(w.footing.heel)}`,
              `${w.footing.bottom.size} @ ${f0(w.footing.bottom.spacing)}" bot., ${w.footing.top.size} @ ${f0(w.footing.top.spacing)}" top, (${w.footing.longitudinal.count}) ${w.footing.longitudinal.size} long.`,
              `${f2(minS)} / ${f2(minO)}`,
              Number.isFinite(r.bearingGov.qmax) ? f0(r.bearingGov.qmax) : "—",
              pf(r),
            ];
          })}
        />
      ) : null}
      {css.length ? (
        <DataTable
          caption="Cold-formed steel stud wall schedule"
          head={["Mark", "Stud", "F_y", "Spacing", "Height", "Wind (psf)", "Table P_a / M_a", "Combined", "Result"].map(
            (h) => rich(h),
          )}
          small
          rows={css.map((r) => [
            r.mark,
            r.input.designation,
            `${f0(r.input.Fy / 1000)} ksi`,
            `${f0(r.input.spacing)}" o.c.`,
            fmtFtIn(r.input.height),
            f1(r.input.W),
            `${f0(r.input.table.Pa)} lb / ${f0(r.Ma)} lb-in`,
            f3(r.gov.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {ops.length ? (
        <DataTable
          caption="Cold-formed steel opening schedule (head / sill / jambs, wind)"
          head={["Mark", "Opening W × H", "Head", "Sill", "Jambs (each side)", "Wind (psf)", "Max D/C", "Result"]}
          small
          rows={ops.map((r) => [
            r.mark,
            `${fmtFtIn(r.input.width)} × ${fmtFtIn(r.input.headHeight - r.input.sillHeight)}`,
            r.text.head,
            r.text.sill ?? "— (door)",
            r.text.jamb,
            f1(Math.max(r.head.W, r.jamb.W)),
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {pus.length ? (
        <DataTable
          caption="Cold-formed steel purlin schedule"
          head={["Mark", "Section", "F_y", "Spacing", "Spans", "Sag rods / span", "Nested lap", "Max D/C", "Result"]}
          small
          rows={pus.map((r) => [
            r.mark,
            `${r.input.shape} ${f3(r.input.D)} × ${f3(r.input.B)} × ${r.input.t.toFixed(4)}"`,
            `${f0(r.input.Fy / 1000)} ksi`,
            fmtFtIn(r.input.spacing),
            r.input.spans.map((s) => fmtFtIn(s)).join(" + "),
            String(r.input.sagRods),
            r.nested.length ? `${fmtFtIn(r.input.lap ?? 0)} each side` : "—",
            f3(r.governing.ratio),
            pf(r),
          ])}
        />
      ) : null}
      {strp.length ? (
        <DataTable
          caption="Stair schedule"
          head={["Mark", "Stringers", "Risers", "Treads", "Width", "Run", "Under the notches", "Result"]}
          small
          rows={strp.map((r) => [
            r.mark,
            `(${r.input.stringers}) ${r.design.mat.label}${r.input.cut ? ", cut" : ""} @ ${fmtInFraction(r.spacing * 12)}"`,
            `${r.input.risers} @ ${fmtInFraction(r.flight.r)}"`,
            `${r.flight.treads} @ ${fmtInFraction(r.flight.t)}"`,
            fmtFtIn(r.input.width),
            fmtFtIn(r.flight.run),
            r.input.cut ? `${f2(r.throat)}"` : "—",
            pf(r),
          ])}
        />
      ) : null}
      {gps.length ? (
        <DataTable
          caption="Deck guard post schedule"
          head={["Mark", "Post", "Guard height", "Bolts", "Plate washer", "Tension device", "T (lb)", "Result"]}
          small
          rows={gps.map((r) => [
            r.mark,
            `${r.input.post.size} ${r.input.post.species} ${r.input.post.grade}${r.input.incised ? " PT" : ""}`,
            `${f0(r.input.guardHeight)}"`,
            `(2) ${r.input.bolt.label} @ ${f1(r.input.s)}"`,
            `${f2(r.input.washer)}" sq.`,
            r.input.device.model,
            f0(r.T),
            pf(r),
          ])}
        />
      ) : null}
      {usedHw.size ? (
        <DataTable
          caption="Connector hardware data used (project hardware list)"
          head={["Model", "Type", "Fasteners", "Allowable loads (lb)", "Report", "Status"]}
          small
          rows={p.hardware
            .filter((h) => usedHw.has(h.id))
            .map((h) => [
              h.model,
              h.description,
              h.fasteners,
              [
                h.down
                  ? `down ${Object.entries(h.down)
                      .map(([k, v]) => `${v} (${k})`)
                      .join(", ")}`
                  : "",
                h.uplift !== undefined ? `uplift ${h.uplift}` : "",
                h.tension !== undefined ? `tension ${h.tension}` : "",
                h.F1 !== undefined ? `F1 ${h.F1}` : "",
              ]
                .filter(Boolean)
                .join("; "),
              h.report || "—",
              h.checked ? "Checked" : <Flag key="v">VERIFY</Flag>,
            ])}
        />
      ) : null}
      <TextRow italic>Typical nailing per {m.cycle.residential} Table R602.3(1) unless scheduled above.</TextRow>
    </Sheet>
  );
}

export function GeneralNotesSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const c = m.cycle;
  const n = generateNotes(m.project, design);
  const final = useFinal();
  const specific = final ? n.specific.filter((x) => !x.note.startsWith("REQUIRED INPUT")) : n.specific;
  const hw = hardwareSchedule(m.project, design);
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-notes">
      <SheetTitle title="General structural notes" subtitle={<>{c.label} — generated from the designed members</>} />
      {n.sections.map((sec) => (
        <NotesList key={sec.title} title={sec.title} notes={sec.notes.map((t) => rich(t))} />
      ))}
      {m.project.notes.trim() ? (
        <NotesList
          title={final ? "Project notes" : "Project notes (entered)"}
          notes={m.project.notes
            .split(/\n+/)
            .map((l) => (final ? issuedNoteLine(l) : l))
            .filter(Boolean)}
        />
      ) : null}
      {final ? null : <NotesList title="Responsibility" notes={[DESIGN_AID]} />}
      {hw.length ? (
        <>
          <SectionHead title="Hardware schedule" />
          <DataTable
            head={["Model", "Description", "Fasteners", "Used at", "Max D/C", "Report", ...(final ? [] : ["Status"])]}
            small
            rows={hw.map((h) => [
              h.model,
              h.description,
              h.fasteners,
              h.usedAt.join("; "),
              f3(h.maxRatio),
              h.report || "—",
              ...(final ? [] : [h.checked ? "Checked" : <Flag key="v">VERIFY</Flag>]),
            ])}
          />
        </>
      ) : null}
      {n.inspections.length ? (
        <>
          <SectionHead title="Special inspections (IBC Ch. 17) — to be confirmed by the Engineer of Record" />
          <DataTable
            head={["Item", "Basis", "Type", "Members"]}
            small
            rows={n.inspections.map((i) => [i.item, i.basis, i.type, i.members])}
          />
        </>
      ) : null}
      {n.deferred.length ? <NotesList title="Deferred submittals" notes={n.deferred} /> : null}
      <SectionHead title="Specific notes by member" />
      {specific.length ? (
        <DataTable
          head={["Mark", "Note"]}
          small
          rows={[...new Set(specific.map((x) => x.note))].map((note) => [
            specific
              .filter((x) => x.note === note)
              .map((x) => x.mark)
              .join(", "),
            note.includes("VERIFY") ? <Flag key="f">{note}</Flag> : rich(note),
          ])}
        />
      ) : (
        <TextRow italic>No specific notes.</TextRow>
      )}
      {final ? null : (
        <>
          <SectionHead title="Field verification and items to confirm" />
          {n.fieldVerify.length ? (
            <DataTable
              head={["Mark", "Item", "Value / basis"]}
              small
              rows={n.fieldVerify.map((x) => [x.mark, x.item, <Flag key="v">{x.value}</Flag>])}
            />
          ) : (
            <TextRow italic>None.</TextRow>
          )}
        </>
      )}
    </Sheet>
  );
}

export function AssumptionLogSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const final = useFinal();
  const rows: React.ReactNode[][] = [];
  for (const o of design.outcomes.values()) {
    if (o.error) rows.push([o.spec.mark, "Design error", <Flag key="e">{o.error}</Flag>, "—"]);
    for (const a of issuedAssumptions(o.result?.assumptions ?? [], final))
      rows.push(
        final
          ? [o.spec.mark, a.item, scrubText(a.value), issuedSource(a.provenance)]
          : [
              o.spec.mark,
              a.item,
              a.verify || a.provenance.kind === "override" ? <Flag key="v">{a.value}</Flag> : a.value,
              <>
                {provenanceLabel(a.provenance)}
                {a.verify ? <Flag> — VERIFY</Flag> : null}
              </>,
            ],
      );
  }
  const verify = [...design.outcomes.values()].reduce(
    (n, o) => n + (o.result?.assumptions.filter((a) => a.verify).length ?? 0) + (o.error ? 1 : 0),
    0,
  );
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-assumptions">
      <SheetTitle
        title={final ? "Design input log" : "Assumption log"}
        subtitle={
          final ? (
            <>Design parameters and their basis, by member</>
          ) : (
            <>Every default, override and item requiring verification, by member</>
          )
        }
      />
      <DataTable head={["Mark", "Item", "Value", final ? "Basis" : "Source"]} small rows={rows} />
      {final ? (
        <TextRow italic>{rows.length} entries.</TextRow>
      ) : (
        <TextRow italic>
          {rows.length} entries; {verify} marked VERIFY or in error. Items marked VERIFY must be resolved by the
          Engineer of Record before the package is issued.
        </TextRow>
      )}
    </Sheet>
  );
}
