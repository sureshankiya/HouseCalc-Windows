/** Renders the house report (all sheets in order) or a single sheet from the package list. */

import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { markRanges } from "@/engine/core/fmt";
import type { Project, ProjectDesign } from "@/engine/project";
import {
  HoldownFootingSheet,
  MasonryWallSheet,
  SteelTrussSheet,
  TieInSheet,
  WoodTrussSheet,
} from "../sheets/Phase4Sheets";
import {
  CfsOpeningSheet,
  CfsWallSheet,
  GuardPostSheet,
  HandCalcSheet,
  PurlinSheet,
  RetainingWallSheet,
} from "../sheets/Phase5Sheets";
import { ConnectionSheet } from "../sheets/ConnectionSheets";
import { assumptionKey, sharedAssumptions } from "../sheets/blocks";
import { metaFor } from "../sheets/common";
import { ConcreteColumnSheet, ConcreteFlexuralSheet } from "../sheets/ConcreteSheets";
import { CalcSheet } from "../sheets/CalcSheet";
import { IJoistSheet } from "../sheets/IJoistSheet";
import {
  AssumptionLogSheet,
  CoverSheet,
  CriteriaSheet,
  GeneralNotesSheet,
  LoadsSheet,
  SchedulesSheet,
  SummarySheet,
} from "../sheets/PackageSheets";
import { MemberSummarySheet } from "../sheets/MemberSummarySheet";
import { WoodMemberSheet } from "../sheets/WoodMemberSheet";
import {
  ConnectorSheet,
  FootingSheet,
  PostSheet,
  ShearWallSheet,
  ShearPanelSheet,
  TrussSheet,
  WallSheet,
} from "../sheets/Phase2Sheets";
import { ModelSheet } from "../sheets/ModelSheet";
import { FrameSheet } from "../sheets/FrameSheet";
import { BuildingSheet } from "../sheets/BuildingSheet";
import { LateralSheet, LoadPathSheet } from "../sheets/LateralSheets";
import {
  BasePlateSheet,
  DiaphragmSheet,
  LedgerSheet,
  SteelBeamSheet,
  SteelColumnSheet,
  TransferSheet,
  UpliftSheet,
} from "../sheets/Phase3Sheets";
import {
  CoversContext,
  Flag,
  IssueContext,
  LiveContext,
  NotesContext,
  PagedContext,
  RefsContext,
  Sheet,
  SheetTitle,
  TextRow,
} from "./primitives";
import { packageChecks, refResolver, type SheetEntry } from "./package";
import { footers, titleFields } from "../sheets/common";

function receivedFrom(p: Project, design: ProjectDesign, id: string): string[] {
  const o = design.outcomes.get(id);
  if (!o) return [];
  const out = new Set<string>();
  for (const l of o.spec.links) {
    const src = p.members.find((m) => m.id === l.sourceId);
    const r = design.outcomes.get(l.sourceId)?.result?.reactions[l.support];
    out.add(
      `${src?.mark ?? "?"} reaction ${r?.name ?? l.support + 1}${l.factor !== 1 ? ` × ${l.factor}` : ""}${l.taper ? ` × ${l.taper[0]} to ${l.taper[1]}` : ""} (${l.kind === "line" ? "line load" : "point load"})`,
    );
  }
  const spec = o.spec;
  if (spec.kind === "connector") {
    const src = p.members.find((m) => m.id === spec.sourceId);
    out.add(`${src?.mark ?? "?"} reaction ${spec.support + 1}`);
  }
  if (spec.kind === "beamBearing" && spec.sourceId) {
    const src = p.members.find((m) => m.id === spec.sourceId);
    out.add(`${src?.mark ?? "?"} reaction ${spec.support + 1}`);
  }
  if (spec.kind === "basePlate" && spec.sourceId) {
    const src = p.members.find((m) => m.id === spec.sourceId);
    out.add(`${src?.mark ?? "?"} base reactions (axial and shear)`);
  }
  if (spec.kind === "uplift") {
    const src = p.members.find((m) => m.id === spec.sourceId);
    out.add(`${src?.mark ?? "?"} reaction ${spec.support + 1} (per foot, wind uplift)`);
  }
  if (spec.kind === "ceilingJoist" && spec.tensionFrom) {
    const src = p.members.find((m) => m.id === spec.tensionFrom);
    out.add(`${src?.mark ?? "?"} thrust (tension)`);
  }
  return [...out];
}

function connectionsOf(project: Project, design: ProjectDesign, id: string): string[] {
  return project.members
    .filter((m) => (m.kind === "connector" || m.kind === "uplift") && m.sourceId === id)
    .map((m) => {
      const r = design.outcomes.get(m.id)?.result;
      return r ? `${r.mark}: ${r.callout}` : `${m.mark}: (error)`;
    });
}

export function SheetView({
  project,
  design,
  entries,
  entry,
}: {
  project: Project;
  design: ProjectDesign;
  entries: SheetEntry[];
  entry: SheetEntry;
}) {
  const meta = { ...metaFor(project, entry.sheetNo, entries.length, entry.section, entry.label), first: true };
  return (
    <LiveContext.Provider value>
      <RefsContext.Provider value={refResolver(project, entries)}>
        <SheetBody project={project} design={design} entries={entries} entry={entry} meta={meta} />
      </RefsContext.Provider>
    </LiveContext.Provider>
  );
}

/** typical report: which members the sheet stands for */
function coversText(design: ProjectDesign, e: SheetEntry, same: boolean): string {
  if (e.kind !== "member" || !e.memberIds) return "";
  const marks = e.memberIds.slice(1).map((id) => design.outcomes.get(id)!.spec.mark);
  if (same)
    return `This calculation also stands for ${markRanges(marks).join(", ")}: same section, lengths and loads, with the same D/C and reactions.`;
  return `Typical calculation, also for ${markRanges(marks).join(", ")}: same section and material, each designed for its own spans and loads, with no higher D/C than this one (summary of member checks).`;
}

function SheetBody({
  project,
  design,
  entries,
  entry,
  meta,
}: {
  project: Project;
  design: ProjectDesign;
  entries: SheetEntry[];
  entry: SheetEntry;
  meta: ReturnType<typeof metaFor>;
}) {
  return (
    <IssueContext.Provider
      value={{
        final: project.info.issue !== "check",
        compact: (project.info.report?.format ?? "compact") === "compact",
        shared: new Set(
          sharedAssumptions([...design.outcomes.values()].flatMap((o) => (o.result ? [o.result] : []))).map((g) =>
            assumptionKey(g.a),
          ),
        ),
      }}
    >
      <NotesContext.Provider
        value={{
          byId: Object.fromEntries(project.members.flatMap((x) => (x.notes?.trim() ? [[x.id, x.notes.trim()]] : []))),
          color: project.info.report?.noteColor || "#000",
        }}
      >
        <CoversContext.Provider
          value={coversText(design, entry, (project.info.report?.format ?? "compact") === "compact")}
        >
          <SheetSwitch project={project} design={design} entries={entries} entry={entry} meta={meta} />
        </CoversContext.Provider>
      </NotesContext.Provider>
    </IssueContext.Provider>
  );
}

function SheetSwitch({
  project,
  design,
  entries,
  entry,
  meta,
}: {
  project: Project;
  design: ProjectDesign;
  entries: SheetEntry[];
  entry: SheetEntry;
  meta: ReturnType<typeof metaFor>;
}) {
  switch (entry.kind) {
    case "cover":
      return <CoverSheet m={meta} entries={entries} />;
    case "summary":
      return <SummarySheet m={meta} design={design} entries={entries} checks={packageChecks(project, design)} />;
    case "criteria":
      return <CriteriaSheet m={meta} design={design} />;
    case "loads":
      return <LoadsSheet m={meta} />;
    case "model":
      return <ModelSheet m={meta} design={design} />;
    case "lateral":
      return <LateralSheet m={meta} design={design} />;
    case "loadpath":
      return <LoadPathSheet m={meta} design={design} />;
    case "frame":
      return <FrameSheet m={meta} design={design} />;
    case "building":
      return <BuildingSheet m={meta} design={design} />;
    case "schedules":
      return <SchedulesSheet m={meta} design={design} />;
    case "general-notes":
      return <GeneralNotesSheet m={meta} design={design} />;
    case "assumptions":
      return <AssumptionLogSheet m={meta} design={design} />;
    case "member-summary":
      return <MemberSummarySheet m={meta} design={design} ids={entry.memberIds ?? []} level={entry.group ?? ""} />;
    case "member": {
      const o = design.outcomes.get(entry.memberId!);
      const members = entries.filter((e) => e.kind === "member");
      const index = members.findIndex((e) => e.key === entry.key) + 1;
      const received = receivedFrom(project, design, entry.memberId!);
      if (!o?.result) {
        const ft = footers(meta);
        return (
          <Sheet f={titleFields(meta)} footerLeft={ft.left} footerCenter={ft.center} first={meta.first}>
            <SheetTitle title={`${o?.spec.mark ?? "Member"} — not designed`} />
            <TextRow>
              <Flag>{o?.error ?? "Member not found"}</Flag>
            </TextRow>
          </Sheet>
        );
      }
      const r = o.result;
      const common = {
        m: meta,
        index,
        total: members.length,
        received,
        connections: connectionsOf(project, design, r.id),
      };
      switch (r.kind) {
        case "ijoist":
          return <IJoistSheet m={meta} r={r} index={index} total={members.length} received={received} />;
        case "wall":
          return <WallSheet {...common} r={r} />;
        case "post":
          return <PostSheet {...common} r={r} />;
        case "truss":
          return <TrussSheet {...common} r={r} />;
        case "connector":
          return <ConnectorSheet {...common} r={r} />;
        case "footing":
          return <FootingSheet {...common} r={r} />;
        case "shearWall":
          return <ShearWallSheet {...common} r={r} />;
        case "shearPanel":
          return <ShearPanelSheet {...common} r={r} />;
        case "steelBeam":
          return <SteelBeamSheet {...common} r={r} />;
        case "steelColumn":
          return <SteelColumnSheet {...common} r={r} />;
        case "basePlate":
          return <BasePlateSheet {...common} r={r} />;
        case "diaphragm":
          return <DiaphragmSheet {...common} r={r} />;
        case "transfer":
          return <TransferSheet {...common} r={r} />;
        case "uplift":
          return <UpliftSheet {...common} r={r} />;
        case "ledger":
          return <LedgerSheet {...common} r={r} />;
        case "masonryWall":
          return <MasonryWallSheet {...common} r={r} />;
        case "holdownFooting":
          return <HoldownFootingSheet {...common} r={r} />;
        case "tieIn":
          return <TieInSheet {...common} r={r} />;
        case "woodConnection":
        case "steelConnection":
          return <ConnectionSheet m={meta} r={r} index={index} total={members.length} />;
        case "woodTruss":
          return <WoodTrussSheet {...common} r={r} />;
        case "steelTruss":
          return <SteelTrussSheet {...common} r={r} />;
        case "retainingWall":
          return <RetainingWallSheet {...common} r={r} />;
        case "guardPost":
          return <GuardPostSheet {...common} r={r} />;
        case "cfsWall":
          return <CfsWallSheet {...common} r={r} />;
        case "purlin":
          return <PurlinSheet {...common} r={r} />;
        case "cfsOpening":
          return <CfsOpeningSheet {...common} r={r} />;
        case "handCalc":
          return <HandCalcSheet {...common} r={r} />;
        case "sillAnchor":
        case "lintel":
        case "crawlSpace":
        case "beamBearing":
        case "angleBrace":
        case "connection":
        case "slabOnGrade":
          return <CalcSheet {...common} r={r} />;
        case "concreteBeam":
        case "concreteSlab":
          return <ConcreteFlexuralSheet {...common} r={r} />;
        case "concreteColumn":
          return <ConcreteColumnSheet {...common} r={r} />;
        default:
          return (
            <WoodMemberSheet
              m={meta}
              r={r}
              index={index}
              total={members.length}
              received={received}
              connections={common.connections}
            />
          );
      }
    }
  }
}

/** a sheet drawn once it comes near the view: a package can have hundreds of them */
function LazySheet({ children }: { children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const seen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), {
      root: place.current!.closest("main"),
      rootMargin: "1500px 0px",
    });
    seen.observe(place.current!);
    return () => seen.disconnect();
  }, [near]);
  return near ? children : <div ref={place} className="mx-auto mb-6 h-[11in] w-[8.5in] max-w-full bg-white" />;
}

/** the report in the program's window: sheets as they are scrolled to, all of them for printing */
export function LivePackage(props: { project: Project; design: ProjectDesign; entries: SheetEntry[] }) {
  const [print, setPrint] = useState(false);
  useEffect(() => {
    const all = () => flushSync(() => setPrint(true));
    const back = () => setPrint(false);
    window.addEventListener("beforeprint", all);
    window.addEventListener("afterprint", back);
    return () => {
      window.removeEventListener("beforeprint", all);
      window.removeEventListener("afterprint", back);
    };
  }, []);
  return (
    <LiveContext.Provider value={!print}>
      <ReportPackage {...props} />
    </LiveContext.Provider>
  );
}

export function ReportPackage({
  project,
  design,
  entries,
  pages,
}: {
  project: Project;
  design: ProjectDesign;
  entries: SheetEntry[];
  /** first page of each sheet (entry key), from a previous layout pass, for {{page:…}} references */
  pages?: Record<string, number>;
}) {
  const live = useContext(LiveContext);
  return (
    <RefsContext.Provider value={refResolver(project, entries, pages)}>
      <PagedContext.Provider value={pages !== undefined}>
        {entries.map((e) => {
          const sheet = (
            <SheetBody
              key={e.key}
              project={project}
              design={design}
              entries={entries}
              entry={e}
              meta={metaFor(project, e.sheetNo, entries.length, e.section, e.label)}
            />
          );
          return live ? <LazySheet key={e.key}>{sheet}</LazySheet> : sheet;
        })}
      </PagedContext.Provider>
    </RefsContext.Provider>
  );
}
