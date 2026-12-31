/** Sheet metadata, title-block fields, footers and the design-basis (code-cycle) block. */

import type React from "react";
import { getCycle, type CodeCycle } from "@/engine/core/codes";
import { DATA_VERSION, ENGINE_VERSION, PRERELEASE, VERSION_LOCKED, softwareText } from "@/engine/version";
import { fmt } from "@/engine/core/fmt";
import { TABLES } from "@/engine/data/library";
import type { Project } from "@/engine/project";
import { B, Flag, SectionHead, TR, useCompact, useFinal, type TitleFields } from "../report/primitives";

export interface SheetMeta {
  project: Project;
  cycle: CodeCycle;
  sheetNo: number;
  /** printed sheet number */
  label?: string;
  totalSheets: number;
  /** e.g. "R-1 — Rafter" */
  section: string;
  first?: boolean;
}

export function metaFor(
  project: Project,
  sheetNo: number,
  totalSheets: number,
  section: string,
  label?: string,
): SheetMeta {
  return { project, cycle: getCycle(project.cycleId), sheetNo, label, totalSheets, section, first: sheetNo === 1 };
}

export function titleFields(m: SheetMeta): TitleFields {
  const i = m.project.info;
  return {
    projectName: i.name,
    projectAddress: i.address,
    section: m.section,
    jobRef: i.jobRef,
    sheet: m.label ?? String(m.sheetNo),
    revision: i.revision,
    preparedBy: i.preparedBy,
    date: i.date,
    checkedBy: i.checkedBy,
    approvedBy: i.approvedBy,
    firm: i.firm,
    logo: i.logo,
    hideJobRef: i.report?.hideJobRef !== false,
  };
}

const CONCRETE_FRAME = ["concreteBeam", "concreteColumn", "concreteSlab", "slabOnGrade"];
const NON_WOOD = new Set([
  "steelBeam",
  "steelColumn",
  "basePlate",
  "steelTruss",
  "beamBearing",
  "cfsWall",
  "purlin",
  "cfsOpening",
  "footing",
  "holdownFooting",
  "retainingWall",
  "masonryWall",
  "tieIn",
  "lintel",
  ...CONCRETE_FRAME,
]);

/** Material families present in the package (drives the standards line and the wood-only items). */
export function materialsUsed(p: Project) {
  const k = new Set<string>(p.members.map((x) => x.kind));
  const has = (...xs: string[]) => xs.some((x) => k.has(x));
  return {
    wood: p.members.some((x) => !NON_WOOD.has(x.kind)),
    steel: has("steelBeam", "steelColumn", "basePlate", "steelTruss", "beamBearing"),
    cfs: has("cfsWall", "purlin", "cfsOpening"),
    concrete: has(
      "footing",
      "holdownFooting",
      "retainingWall",
      "masonryWall",
      "tieIn",
      "lintel",
      "basePlate",
      "beamBearing",
      "shearWall",
      "sillAnchor",
      "crawlSpace",
      ...CONCRETE_FRAME,
    ),
    masonry: p.members.some(
      (x) =>
        (x.kind === "masonryWall" && x.material === "cmu") || (x.kind === "retainingWall" && x.stem.material === "cmu"),
    ),
  };
}

/** Referenced standards actually used by the members in the package. */
export function referencedStandards(p: Project, c: CodeCycle): string {
  const u = materialsUsed(p);
  return [
    c.asce7,
    u.wood ? `ANSI/AWC ${c.nds} and ${c.ndsSupplement}` : "",
    u.wood && p.members.some((x) => ["shearWall", "diaphragm", "transfer", "shearPanel"].includes(x.kind))
      ? c.sdpws
      : "",
    u.concrete ? c.aci318 : "",
    u.steel ? c.aisc360 : "",
    u.cfs ? "AISI S100-16 (2020) / AISI S240-20" : "",
    u.masonry ? c.tms402 : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function footers(m: SheetMeta) {
  const i = m.project.info;
  return {
    left: `${i.name} — ${m.section}`,
    // short code name (base-code parenthesis dropped) so the centre box stays clear of the page number
    center: `${i.issue === "check" ? `Rev. ${i.revision}  |  ` : ""}${i.date}  |  ${m.cycle.label.replace(/\s*\([^)]*\)\s*$/, "")}`,
  };
}

export const DESIGN_AID =
  "HouseCalc is a design aid. These calculations are valid only when reviewed, completed where noted and stamped by the Engineer of Record.";

/**
 * Design basis of a sheet: the standards and tables this calculation uses and the calculation version. The
 * criteria sheet (full) spells the code cycle out once for the package.
 */
export function DesignBasis({
  m,
  material,
  tables,
  combos,
  full,
}: {
  m: SheetMeta;
  material?: React.ReactNode;
  tables?: string[];
  combos?: React.ReactNode;
  full?: boolean;
}) {
  const c = m.cycle;
  const final = useFinal();
  const compact = useCompact();
  const loads = combos ?? <>{c.asce7} Ch. 2 (ASD §2.4), Ch. 4, Ch. 7</>;
  const listed = (tables ?? []).flatMap((id) => (TABLES[id] ? [TABLES[id]] : []));
  // compact: the codes are stated once, on the criteria sheet
  if (compact && !full) return null;
  return (
    <>
      <SectionHead title="Design basis" />
      {full ? (
        <>
          <TR desc="Code cycle" expr={<B>{c.label}</B>} />
          <TR
            desc="Governing codes"
            expr={
              <>
                <span className="block">{c.building} (engineered design)</span>
                <span className="block">{c.residential}</span>
              </>
            }
          />
          <TR desc="Loads and combinations" expr={loads} />
        </>
      ) : (
        <TR
          desc="Code and loads"
          expr={
            <>
              {c.building}; {loads}
            </>
          }
        />
      )}
      {material ? <TR desc="Material standard" expr={material} /> : null}
      {listed.length ? (
        <TR
          desc="Reference design values"
          expr={listed.map((t, i) => (
            <span key={i}>
              {i ? "; " : ""}
              {t.source.replace("{BC}", c.building)}
              {t.edition === "{BC}" ? "" : ` (${t.edition})`}
              {t.status === "verified" ? (
                " — checked"
              ) : (
                <Flag>{t.status === "corroborated" ? " — corroborated; VERIFY" : " — VERIFY"}</Flag>
              )}
            </span>
          ))}
        />
      ) : null}
      <TR
        desc={full ? "Engine / data library" : "Calculation version"}
        expr={
          !full && final ? (
            `HouseCalc ${ENGINE_VERSION}, data library ${DATA_VERSION}`
          ) : VERSION_LOCKED && !PRERELEASE ? (
            softwareText(c.id)
          ) : final ? (
            softwareText(c.id, true)
          ) : (
            <Flag>{softwareText(c.id)}</Flag>
          )
        }
      />
    </>
  );
}

export const f0 = (v: number) => fmt(v, 0);
export const f1 = (v: number) => fmt(v, 1);
export const f2 = (v: number) => fmt(v, 2);
export const f3 = (v: number) => fmt(v, 3);

export const unitOf = (u: string) => (u === "psi" ? "lb/in²" : u);

/**
 * Engine strings write subscripts as "M_p", "f_p,max", "c'_a1"; print them as
 * subscripts on the sheets.
 */
export function rich(text: string): React.ReactNode {
  const re = /([A-Za-zφΩλψΔδθσγεταβμρℓ]'?)_([A-Za-z0-9,Δθ]+)/g;
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <span key={k++}>
        {m[1]}
        <sub>{m[2]}</sub>
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length === 1 && typeof out[0] === "string" ? out[0] : <>{out}</>;
}
