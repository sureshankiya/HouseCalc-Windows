import {
  BookOpen,
  BookCopy,
  BookText,
  Box,
  Briefcase,
  Building2,
  ClipboardList,
  DraftingCompass,
  FileCode2,
  FileDown,
  FileInput,
  FileOutput,
  FileUp,
  FilePlus2,
  FileText,
  FileType,
  Files,
  FolderOpen,
  Home,
  Import,
  LayoutGrid,
  ListTree,
  NotebookText,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Printer,
  Redo2,
  Save,
  ScanText,
  ShieldCheck,
  Table2,
  Undo2,
  Weight,
  Wind,
  Wrench,
  X,
  type LucideIcon,
  Ruler,
  Play,
  History,
  ScrollText,
} from "lucide-react";
import { createFileRoute } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { LivePackage, SheetView } from "@/components/report/ReportPackage";
import { hillsideHouseProject } from "@/lib/hillsideHouse";
import { rccBuildingProject } from "@/lib/rccBuilding";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";
import {
  buildPackage,
  frameAvailable,
  modelAvailable,
  validationItems,
  type ReportFormat,
} from "@/components/report/package";
import { MemberEditor } from "@/components/editors/MemberEditor";
import {
  AssembliesPanel,
  CriteriaPanel,
  HardwarePanel,
  LateralPanel,
  LevelsPanel,
  MembersPanel,
  OfficePanel,
  ProjectInfoPanel,
  ValidationPanel,
} from "@/components/editors/ProjectPanels";
import { MemberAssist, SizingPanel } from "@/components/editors/MemberAssist";
import { DetailsPanel } from "@/components/editors/DetailsPanel";
import { WizardPanel } from "@/components/editors/WizardPanel";
import { DrawingsPanel } from "@/components/drawings/DrawingsPanel";
import { PlanSheets } from "@/components/drawings/PlanSheets";
import { followSizes } from "@/lib/modelFollow";
import { ModelView } from "@/components/model/ModelView";
import { ModelRibbon } from "@/components/model/ModelRibbon";
import { useModelTools } from "@/components/model/modelTools";
import { ImportDialog } from "@/components/editors/ImportDialog";
import { NewProjectDialog } from "@/components/editors/NewProjectDialog";
import { exchangeFile, type ExchangeFormat } from "@/lib/etabs";
import type { AnalysisRun } from "@/lib/analysisRun";
import { analyseFrame, keepFrame } from "@/lib/frameModel";
import { dropUnsaved, keepUnsaved, newKey, unsavedProjects } from "@/lib/recovery";
import { buildModel3D } from "@/lib/model3d";
import { levelRows } from "@/lib/modelEdit";
import { removeMember } from "@/lib/modelEdit";
import { MarkdownExportDialog, MarkdownImportDialog } from "@/components/editors/MarkdownDialog";
import { openFromFile, prepareDownloads, saveFile, saveMessage, saveToFile, type FileHandle } from "@/lib/download";
import { reportHtml } from "@/lib/reportHtml";
import { jobFileName, reportFileName } from "@/lib/exportLayout";
import {
  CheckCommand,
  Command,
  FileMenu,
  RibbonGroup,
  RibbonTabs,
  SmallCommand,
  Stack,
} from "@/components/shell/Ribbon";
import { AnalysisWindow, MessageList, OutputWindow } from "@/components/shell/AnalysisWindow";
import { CrashGuard } from "@/components/shell/CrashGuard";
import { RecoveryManager, StartWindow } from "@/components/shell/StartWindows";
import { MemberHeader, ResultsTable, StatusBar } from "@/components/shell/Docks";
import { getCycle } from "@/engine/core/codes";
import {
  designProject,
  duplicateMember,
  exampleProject,
  sanMiguelProject,
  padenDriveProject,
  eastLincolnTrussProject,
  deckExampleProject,
  fileNameFor,
  newMemberSpec,
  parseProject,
  newProject,
  serializeProject,
  type MemberSpec,
  type Project,
} from "@/engine/project";

export const Route = createFileRoute("/")({ component: Index });

type Mode = "model" | "sheet" | "package" | "plans";
type RibbonTab = "home" | "model" | "loads" | "analysis" | "report" | "drawings";
type Panel =
  | "members"
  | "project"
  | "criteria"
  | "loads"
  | "levels"
  | "lateral"
  | "hardware"
  | "office"
  | "wizard"
  | "details"
  | "sizing"
  | "import";

const PANEL_NAME: Record<Panel, string> = {
  members: "Members",
  project: "Project information",
  criteria: "Design criteria",
  sizing: "Size members",
  loads: "Dead-load assemblies",
  levels: "Structures and levels",
  lateral: "Lateral system",
  hardware: "Hardware library",
  office: "Office defaults",
  wizard: "House wizard",
  details: "Details sheets",
  import: "Read drawings",
};

const EXAMPLES: { label: string; title: string; make: () => Project; model?: boolean; text: string }[] = [
  { label: "Example", title: "Example house", make: exampleProject, text: "Example house loaded." },
  {
    label: "San Miguel",
    title: "1109 San Miguel Avenue addition, rebuilt from the permit drawings",
    make: sanMiguelProject,
    text: "San Miguel addition (validation project) loaded.",
  },
  {
    label: "Paden Dr",
    title: "215 Paden Drive ADU over the existing garage, rebuilt from the permit drawings and placed in 3D",
    make: padenDriveProject,
    model: true,
    text: "215 Paden Drive ADU loaded (3D model from S-1, S-2, S-3).",
  },
  {
    label: "Two-story",
    title: "Two-story house on bearing walls, shear walls and strip footings, drawn in 3D",
    make: twoStoryHouseProject,
    model: true,
    text: "Two-story house loaded (3D model on bearing walls, shear walls and strip footings).",
  },
  {
    label: "Hillside",
    title:
      "Two-story house on a hillside with every member type: basement, crawl space, hip roof, deck, concrete garage, steel workshop",
    make: hillsideHouseProject,
    model: true,
    text: "Hillside house loaded (3D model of the house, the garage and terrace, and the workshop).",
  },
  {
    label: "Concrete building",
    title: "One-story reinforced concrete building, beams and columns cast together, for comparison with STAAD.Pro",
    make: rccBuildingProject,
    model: true,
    text: "Concrete building loaded (3D model of the slab, beams, columns and pads).",
  },
  {
    label: "Truss check",
    title: "130 East Lincoln 45 ft truss, designed in HouseCalc",
    make: eastLincolnTrussProject,
    text: "East Lincoln truss check loaded.",
  },
  {
    label: "Deck + RW",
    title: "Phase 5 options: deck framing, guard post and site retaining wall",
    make: deckExampleProject,
    text: "Deck and retaining wall check loaded.",
  },
];

function Index() {
  return (
    <CrashGuard>
      <Workbench />
    </CrashGuard>
  );
}

function Workbench() {
  const [project, setRawProject] = useState<Project>(() => newProject(""));
  /** undo / redo: project states before each change; a burst of changes within 600 ms is one step */
  const hist = useRef<{ past: Project[]; future: Project[]; t: number; cur: Project }>({
    past: [],
    future: [],
    t: 0,
    cur: project,
  });
  const [, setHistTick] = useState(0);
  /** counts the projects opened: the 3D view starts afresh for each */
  const [openNo, setOpenNo] = useState(0);
  /** a different project (new, open, example): history starts over */
  const setProject = (p: Project) => {
    hist.current = { past: [], future: [], t: 0, cur: p };
    setRawProject(p);
    setHistTick((n) => n + 1);
    setOpenNo((n) => n + 1);
  };
  const [activeId, setActiveId] = useState<string>();
  const [mode, setMode] = useState<Mode>("model");
  const [sheetKey, setSheetKey] = useState<string>("cover");
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  const [ribbon, setRibbon] = useState<RibbonTab>("home");
  const tools = useModelTools(project);
  const [dialog, setDialog] = useState<
    "start" | "recovery" | "new" | "importModel" | "analysis" | "output" | undefined
  >();
  /** the last analysis run and the project it was of */
  const [ran, setRan] = useState<{ p: Project; run: AnalysisRun }>();
  const [panel, setPanel] = useState<Panel>("members");
  /** docks shown: navigator, properties, results (narrow windows start with the view alone) */
  const [docks, setDocks] = useState({ left: true, right: true, bottom: false });
  const [bottomTab, setBottomTab] = useState<"results" | "validation" | "messages">("results");
  const toggle = (k: keyof typeof docks) => setDocks((d) => ({ ...d, [k]: !d[k] }));
  useEffect(() => {
    if (window.innerWidth < 1024) setDocks({ left: false, right: false, bottom: false });
  }, []);
  const openPanel = (k: Panel) => {
    setPanel(k);
    setDocks((d) => ({ ...d, left: true }));
  };
  const fileRef = useRef<HTMLInputElement>(null);
  /** the project as last saved or opened; undefined: in no file yet (recovered, imported) */
  const saved = useRef<Project | undefined>(project);
  /** its file on the disk, where the program can write to it again */
  const handle = useRef<FileHandle>(undefined);
  /** where its unsaved work is kept for the Recovery Manager */
  const unsavedKey = useRef("");
  const [unsaved, setUnsaved] = useState(0);
  const [mdDialog, setMdDialog] = useState<"import" | "export">();
  const [exporting, setExporting] = useState<"pdf" | "docx">();
  const [mdInitial, setMdInitial] = useState<{ text: string; name: string }>();

  useEffect(() => {
    void prepareDownloads();
  }, []);

  // nothing is opened by itself: unsaved work of the last time is offered first
  useEffect(() => {
    unsavedKey.current = newKey();
    const n = unsavedProjects().length;
    setUnsaved(n);
    setDialog(n ? "recovery" : "start");
  }, []);
  // changes that are in no file are kept for the Recovery Manager
  const keep = useRef(() => {});
  keep.current = () => {
    const p = hist.current.cur;
    if (!unsavedKey.current) return;
    if (p === saved.current) dropUnsaved(unsavedKey.current);
    else if (!keepUnsaved(unsavedKey.current, p))
      setMessage({
        tone: "error",
        text: "This project cannot be kept for recovery (the storage is full): save it to a file.",
      });
  };
  useEffect(() => {
    const t = setTimeout(() => keep.current(), 600);
    return () => clearTimeout(t);
  }, [project]);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (hist.current.cur === saved.current) return;
      keep.current();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, []);
  // what went well needs no answer
  useEffect(() => {
    if (message?.tone !== "info") return;
    const t = setTimeout(() => setMessage(undefined), 9000);
    return () => clearTimeout(t);
  }, [message]);

  const deferred = useDeferredValue(project);
  /** a project was opened and its results are not there yet: those on the screen are the previous project's */
  const opening = useDeferredValue(openNo) !== openNo;
  const busy = opening || deferred !== project;
  const design = useMemo(() => designProject(deferred), [deferred]);
  /** title block of the drawing sheets */
  const pi = deferred.info;
  const info = useMemo(
    () => ({
      project: pi.name,
      address: pi.address,
      client: pi.client,
      jobRef: pi.jobRef,
      date: pi.date,
      revision: pi.revision,
      preparedBy: pi.preparedBy,
    }),
    [pi.name, pi.address, pi.client, pi.jobRef, pi.date, pi.revision, pi.preparedBy],
  );
  const entries = useMemo(() => buildPackage(deferred, design), [deferred, design]);
  /** the issued report: every calculation sheet, or the short summary report */
  const format = project.info.report?.format ?? "compact";
  const reportEntries = useMemo(() => buildPackage(deferred, design, format), [deferred, design, format]);
  const validation = useMemo(() => validationItems(deferred, design), [deferred, design]);
  const cycle = getCycle(project.cycleId);
  const active = project.members.find((m) => m.id === activeId);
  const outcome = activeId ? design.outcomes.get(activeId) : undefined;
  const entry = entries.find((e) => e.key === sheetKey) ?? entries[0];

  const set = (fn: (p: Project) => Project) => {
    const h = hist.current;
    const next = followSizes(h.cur, fn(h.cur));
    if (next === h.cur) return;
    const now = Date.now();
    if (now - h.t > 600) h.past = [...h.past.slice(-99), h.cur];
    h.t = now;
    h.future = [];
    h.cur = next;
    setRawProject(next);
    setHistTick((n) => n + 1);
  };
  const undo = () => {
    const h = hist.current;
    const prev = h.past.pop();
    if (!prev) return;
    h.future = [h.cur, ...h.future];
    h.cur = prev;
    h.t = 0;
    setRawProject(prev);
    setHistTick((n) => n + 1);
  };
  const redo = () => {
    const h = hist.current;
    const [next, ...rest] = h.future;
    if (!next) return;
    h.past = [...h.past, h.cur];
    h.future = rest;
    h.cur = next;
    h.t = 0;
    setRawProject(next);
    setHistTick((n) => n + 1);
  };
  // Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) outside text fields, where the field's own undo applies
  const keys = useRef<Record<"undo" | "redo" | "save" | "open" | "new" | "run", () => void>>(undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const go = e.key === "F5" ? "run" : ({ s: "save", o: "open", n: "new" } as const)[e.key.toLowerCase()];
      if (go && (go === "run" || ((e.ctrlKey || e.metaKey) && !e.altKey))) {
        e.preventDefault();
        if (!document.querySelector("[role=dialog]")) keys.current![go]();
        return;
      }
      const t = e.target as HTMLElement | null;
      if (!(e.ctrlKey || e.metaKey) || t?.closest("input, textarea, select, [contenteditable=true]")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) keys.current!.undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) keys.current!.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  /** select a member: shown in the open view (highlighted in 3D, else its calculation sheet) */
  const selectMember = (id: string) => {
    setActiveId(id);
    setSheetKey(`m-${id}`);
    setMode((m) => (m === "model" ? m : "sheet"));
  };
  /** ask before a different project replaces changes that are in no file */
  const mayReplace = () =>
    hist.current.cur === saved.current ||
    window.confirm(
      `"${hist.current.cur.info.name || "This project"}" has changes that are not saved to a file. Close it without saving?`,
    );
  /** a different project: back to its cover, first member open; false when the open one is kept */
  const load = (p: Project, text: string, first: string | null = p.members[0]?.id ?? null): boolean => {
    if (!mayReplace()) return false;
    dropUnsaved(unsavedKey.current);
    unsavedKey.current = newKey();
    handle.current = undefined;
    setProject(p);
    saved.current = p;
    setRan(undefined);
    tools.setEdState((x) => ({ ...x, tool: "select", sel: undefined, more: [] }));
    setActiveId(first ?? undefined);
    setSheetKey("cover");
    setMessage({ tone: "info", text });
    return true;
  };
  /** the Model tab over the 3D view, ready to draw */
  const openModel = () => {
    setRibbon("model");
    setMode("model");
    tools.setEditing(true);
  };
  const exportModel = (k: ExchangeFormat) => {
    try {
      const frame = analyseFrame(project, design);
      const levels = levelRows(project, buildModel3D(project, design)?.datums);
      const { name, text } = exchangeFile(k, frame, project.info.name || "HouseCalc frame", levels);
      saveFile(name, text, "text/plain").then((o) => {
        const m = saveMessage(name, o);
        setMessage({
          ...m,
          text: `${m.text} ${frame.model.nodes.length} joints and ${frame.model.els.length} members${k === "e2k" ? "; in ETABS: File › Import › ETABS .e2k Text File" : ""}.`,
        });
      });
    } catch (e) {
      setMessage({
        tone: "error",
        text: `Nothing exported: ${e instanceof Error ? e.message : String(e)}. The export is the 3D frame, so draw beams and posts or bearing walls on the Model tab first.`,
      });
    }
  };
  const updateMember = (m: MemberSpec) =>
    set((p) => ({ ...p, members: p.members.map((x) => (x.id === m.id ? m : x)) }));

  function openFile(f: File, h?: FileHandle) {
    f.text().then((text) => {
      const r = parseProject(text);
      if (!r.ok) {
        setMessage({ tone: "error", text: `Could not open ${f.name}: ${r.errors.join("; ")}` });
        return;
      }
      if (!load(r.project, "")) return;
      handle.current = h;
      setDialog(undefined);
      setMessage(
        r.warnings.length
          ? {
              tone: "error",
              text: `Opened ${f.name}. Saved with different software — ${r.warnings.join("; ")}. Re-check every sheet before issue.`,
            }
          : { tone: "info", text: `Opened ${f.name}.` },
      );
    });
  }

  async function chooseFile() {
    const r = await openFromFile();
    if (r === false) fileRef.current?.click();
    else if (r) openFile(r.file, r.handle);
  }

  /** false: not saved */
  async function saveProject(as = false) {
    const name = fileNameFor(project);
    const r = await saveToFile(as ? undefined : handle.current, name, serializeProject(project));
    if (r.outcome === "saved" || r.outcome === "zipped") {
      saved.current = project;
      handle.current = r.handle;
      dropUnsaved(unsavedKey.current);
      setHistTick((n) => n + 1);
    }
    setMessage(saveMessage(r.handle?.name ?? name, r.outcome));
    return saved.current === project;
  }
  // "Save" of the desktop program's question when the window is closed
  (globalThis as { saveHouseCalc?: () => Promise<boolean> }).saveHouseCalc = saveProject;

  const openSample = (x: (typeof EXAMPLES)[number]) => {
    setMessage({ tone: "info", text: `Building ${x.label}…` });
    // the message first: a drawn house takes a few seconds
    setTimeout(() => {
      if (!load(x.make(), x.text, x.model ? null : undefined)) return;
      setDialog(undefined);
      if (x.model) setMode("model");
    }, 30);
  };

  function printBlocked(): boolean {
    const errors = [...design.outcomes.values()].filter((o) => o.error);
    if (!errors.length) return false;
    setMessage({
      tone: "error",
      text: `Printing blocked — fix the members with errors first: ${errors.map((e) => `${e.spec.mark} (${e.error})`).join("; ")}`,
    });
    return true;
  }

  /** final issue with open validation items: say so with the export result */
  const withOpen = (msg: { tone: "info" | "error"; text: string }) =>
    validation.length && deferred.info.issue !== "check"
      ? {
          tone: "error" as const,
          text: `${msg.text} Final issue with ${validation.length} validation item(s) still open — see the Validation tab.`,
        }
      : msg;

  function downloadReport() {
    if (printBlocked()) return;
    const name = reportFileName(project, "html");
    const html = reportHtml(deferred, design, reportEntries);
    saveFile(name, html, "text/html").then((o) =>
      setMessage(
        o === "saved"
          ? withOpen({ tone: "info", text: `Saved ${name} — open it in your browser and print to PDF (Letter).` })
          : o === "copied"
            ? {
                tone: "info",
                text: `This view cannot save files or print, so the report (${reportEntries.length} sheets) was copied to the clipboard — paste it into a plain-text editor, save it as ${name}, open that file in your browser and print to PDF (Letter).`,
              }
            : saveMessage(name, o),
      ),
    );
  }

  async function exportDxf() {
    if (printBlocked() || exporting) return;
    const name = `${jobFileName(deferred)}-schedules.dxf`;
    try {
      const text = await (await import("@/lib/dxf")).scheduleDxf(deferred, design, entries);
      setMessage(saveMessage(name, await saveFile(name, text, "application/dxf")));
    } catch (e) {
      setMessage({ tone: "error", text: `Could not export ${name}: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  /** the framing plans and building sections drawn from the 3D model, numbered as in the permit set */
  async function exportPlans() {
    if (printBlocked() || exporting) return;
    const base = jobFileName(deferred);
    const name = `${base}-framing-plans.dxf`;
    try {
      const text = (await import("@/lib/dxf")).framingPlansDxf(deferred, design, info);
      setMessage(saveMessage(name, await saveFile(name, text, "application/dxf")));
    } catch (e) {
      setMessage({ tone: "error", text: `Could not export ${name}: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  /** one of the drawing-set DXFs; all three share the set's sheet numbers, drawing index and detail references */
  async function exportSet(what: "set" | "notes" | "details", kind: "pdf" | "dxf" = "dxf") {
    if (printBlocked() || exporting) return;
    const base = jobFileName(deferred);
    let name = `${base}-permit-set.${kind}`;
    if (what === "set") setMessage({ tone: "info", text: `Preparing ${name}…` });
    try {
      const dxf = await import("@/lib/dxf");
      const tables = await dxf.scheduleTables(deferred, design, entries);
      const set = dxf.planPermitSet(deferred, design, tables);
      const file = (no: string) => no.replace(/[^\w.-]+/g, "");
      let text: string | Uint8Array;
      if (kind === "pdf") text = await (await import("@/lib/drawingsPdf")).drawingsPdf(set, info);
      else if (what === "notes") {
        name = `${base}-${file(set.notes.sheetNo)}-general-notes.dxf`;
        text = dxf.generalNotesDxf(set.notes, info);
      } else if (what === "details") {
        if (!set.details.length)
          return setMessage({ tone: "info", text: "No details selected (see the Details sheets panel)." });
        name = `${base}-${file(set.detailNumbers[0])}-details.dxf`;
        text = dxf.detailsDxf(
          set.details.flatMap((sh) => sh.items.map((x) => x.d)),
          info,
          set.detailNumbers[0],
        );
      } else text = dxf.permitSetDxf(deferred, design, tables, info);
      const saved = saveMessage(name, await saveFile(name, text, `application/${kind}`));
      setMessage(
        what === "set"
          ? {
              ...saved,
              text: `${saved.text} Sheets: ${dxf
                .setSheets(set)
                .map((x) => x.number)
                .join(", ")}.`,
            }
          : saved,
      );
    } catch (e) {
      setMessage({ tone: "error", text: `Could not export ${name}: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  async function exportReport(kind: "pdf" | "docx") {
    if (printBlocked() || exporting) return;
    const name = reportFileName(deferred, kind);
    setExporting(kind);
    setMessage({ tone: "info", text: `Preparing ${name}…` });
    try {
      const { data, pages } =
        kind === "pdf"
          ? await (await import("@/lib/pdfExport")).reportPdf(deferred, design, reportEntries)
          : {
              data: await (await import("@/lib/docxExport")).reportDocx(deferred, design, reportEntries),
              pages: undefined,
            };
      const mime =
        kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const o = await saveFile(name, data, mime);
      const saved = saveMessage(name, o);
      setMessage(
        o === "unavailable"
          ? {
              tone: "error",
              text: `This view cannot save files — open HouseCalc from a regular web host to export ${name}.`,
            }
          : o === "saved" || typeof o === "object"
            ? withOpen({ ...saved, text: pages ? `${saved.text.replace(/\.$/, "")} (${pages} pages).` : saved.text })
            : saved,
      );
    } catch (e) {
      setMessage({ tone: "error", text: `Could not export ${name}: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setExporting(undefined);
    }
  }

  function handlePrint() {
    if (printBlocked()) return;
    // the claude.ai Artifact viewer cannot open the print dialog: export the PDF instead
    if (typeof (window as Window & { claude?: { use?: unknown } }).claude?.use === "function") {
      void exportReport("pdf");
      return;
    }
    setMode("package");
    setTimeout(() => window.print(), 150);
  }

  const setFormat = (f: ReportFormat) => {
    set((p) => ({ ...p, info: { ...p.info, report: { ...p.info.report, format: f } } }));
    setMode("package");
  };
  const views: [Mode, string][] = [
    ["model", "3D model"],
    ["sheet", "Calculation sheet"],
    [
      "package",
      `${{ compact: "Compact package", full: "Full package", typical: "Typical package", summary: "Summary report" }[format]}`,
    ],
    ["plans", "Drawings"],
  ];
  const panelCommand = (k: Panel, icon: LucideIcon, label: string, Button = Command) => (
    <Button
      icon={icon}
      label={label}
      title={PANEL_NAME[k]}
      on={docks.left && panel === k}
      onClick={() => openPanel(k)}
    />
  );
  const runCommands = (
    <>
      <Command
        icon={Play}
        label="Run analysis"
        title="Design and check every member, solve the 3D frame and write the output file (F5)"
        disabled={!project.members.length}
        onClick={() => setDialog("analysis")}
      />
      <Command
        icon={ScrollText}
        label="Output file"
        title={ran ? "The output file of the last analysis" : "Run the analysis first"}
        disabled={!ran}
        onClick={() => setDialog("output")}
      />
    </>
  );
  const duplicate = (m: MemberSpec) => {
    const c = duplicateMember(project, m);
    set((p) => ({ ...p, members: [...p.members, c] }));
    selectMember(c.id);
  };
  const showBottom = (k: typeof bottomTab) => {
    setBottomTab(k);
    setDocks((d) => ({ ...d, bottom: true }));
  };
  keys.current = {
    undo,
    redo,
    save: () => void saveProject(),
    open: () => void chooseFile(),
    new: () => setDialog("new"),
    run: () => setDialog("analysis"),
  };
  const changed = project !== saved.current;
  const title = `${project.info.name || "Untitled"}${changed ? "*" : ""}`;
  useEffect(() => {
    document.title = `${title} - HouseCalc`;
  }, [title]);
  const EXPORTS = [
    ["std", "Export to STAAD.Pro", "STAAD.Pro input file (.std)"],
    ["e2k", "Export to ETABS", "ETABS text file (.e2k)"],
    ["s2k", "Export to SAP2000", "SAP2000 text file (.s2k)"],
  ] as const;
  const quick = "app-no-drag px-1.5 hover:bg-black/10 disabled:opacity-35 disabled:hover:bg-transparent";
  const dockBtn = (on: boolean) => `p-1 ${on ? "bg-[#cfe3fa] text-primary" : "text-muted-foreground hover:bg-white"}`;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground print:block print:h-auto print:overflow-visible print:bg-white">
      <header className="no-print shrink-0">
        {/* the title bar of the window: in the desktop program it is drawn here, beside the window's own buttons */}
        <div className="title-bar flex h-8 items-stretch bg-[#e4e7eb]">
          <span className="flex items-center gap-1.5 pl-2.5 pr-2">
            <Box className="h-4 w-4 fill-[#d9e6f5] text-[#1f4e87]" aria-hidden />
            <h1 className="sr-only">HouseCalc</h1>
          </span>
          {(
            [
              [FilePlus2, "New (Ctrl+N)", () => setDialog("new"), false],
              [FolderOpen, "Open (Ctrl+O)", () => void chooseFile(), false],
              [Save, "Save project file", () => void saveProject(), false],
              [Undo2, "Undo", undo, !hist.current.past.length],
              [Redo2, "Redo", redo, !hist.current.future.length],
              [Play, "Run analysis (F5)", () => setDialog("analysis"), !project.members.length],
            ] as const
          ).map(([Icon, label, onClick, disabled]) => (
            <button
              key={label}
              type="button"
              className={quick}
              title={
                { Undo: "Undo (Ctrl+Z)", Redo: "Redo (Ctrl+Y)", "Save project file": "Save (Ctrl+S)" }[
                  label as string
                ] ?? label
              }
              aria-label={label}
              disabled={disabled}
              onClick={onClick}
            >
              <Icon className="h-4 w-4" strokeWidth={1.6} aria-hidden />
            </button>
          ))}
          <span className="flex min-w-0 flex-1 items-center justify-center px-3 text-xs">
            <span className="truncate">{title} - HouseCalc</span>
          </span>
        </div>
        <div className="flex h-7 items-stretch bg-[#e4e7eb]">
          <FileMenu
            entries={[
              { icon: FilePlus2, label: "New project…", keys: "Ctrl+N", onClick: () => setDialog("new") },
              { icon: FolderOpen, label: "Open…", keys: "Ctrl+O", onClick: () => void chooseFile() },
              { icon: Save, label: "Save", keys: "Ctrl+S", onClick: () => void saveProject() },
              { icon: Save, label: "Save as…", onClick: () => void saveProject(true) },
              { icon: History, label: "Recovery Manager…", onClick: () => setDialog("recovery") },
              { heading: "Exchange" },
              { icon: Import, label: "Import STAAD.Pro or ETABS…", onClick: () => setDialog("importModel") },
              ...EXPORTS.map(([k, label]) => ({ icon: FileUp, label: `${label}…`, onClick: () => exportModel(k) })),
              { icon: FileInput, label: "Fill from input sheet (.md)…", onClick: () => setMdDialog("import") },
              { icon: FileOutput, label: "Export input sheet (.md)…", onClick: () => setMdDialog("export") },
              { heading: "Report" },
              { icon: FileDown, label: "Export PDF…", onClick: () => void exportReport("pdf") },
              { icon: Printer, label: "Print…", onClick: handlePrint },
              { heading: "Sample projects" },
              ...EXAMPLES.map((x) => ({ icon: Building2, label: x.label, onClick: () => openSample(x) })),
            ]}
          />
          <RibbonTabs
            tabs={[
              ["home", "Home"],
              ["model", "Model"],
              ["loads", "Loads & criteria"],
              ["analysis", "Analysis & design"],
              ["report", "Report"],
              ["drawings", "Drawings"],
            ]}
            tab={ribbon}
            onTab={(k) => {
              setRibbon(k);
              tools.setEditing(k === "model");
              if (k === "model") setMode("model");
              if (k === "report") setMode("package");
              if (k === "drawings") setMode("plans");
            }}
          />
        </div>
        {/* wider than a small window: the wheel moves it sideways */}
        <div
          className="flex h-[84px] items-stretch overflow-x-auto overflow-y-hidden border-b border-[#b9c1cb] bg-card py-1 [scrollbar-width:none]"
          onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY)}
        >
          {ribbon === "home" ? (
            <>
              <RibbonGroup name="Project">
                <Command
                  icon={FilePlus2}
                  label="New"
                  title="New project: name, grid and stories, with your office defaults"
                  onClick={() => setDialog("new")}
                />
                <Command icon={FolderOpen} label="Open…" onClick={() => void chooseFile()} />
                <Command icon={Save} label="Save" onClick={() => void saveProject()} />
              </RibbonGroup>
              <RibbonGroup name="STAAD.Pro · ETABS · SAP2000">
                <Command
                  icon={Import}
                  label="Import model…"
                  title="Make HouseCalc members from a STAAD.Pro (.std) or ETABS (.e2k, .$et) model"
                  onClick={() => setDialog("importModel")}
                />
                <Stack>
                  {EXPORTS.map(([k, label, title]) => (
                    <SmallCommand
                      key={k}
                      icon={FileUp}
                      label={label}
                      title={`${title}: geometry, sections, releases, supports, loads and combinations of the 3D model`}
                      onClick={() => exportModel(k)}
                    />
                  ))}
                </Stack>
              </RibbonGroup>
              <RibbonGroup name="Build">
                {panelCommand("wizard", Home, "House wizard")}
                {panelCommand("import", ScanText, "Read drawings")}
              </RibbonGroup>
              <RibbonGroup name="Input sheet">
                <Command
                  icon={FileInput}
                  label="Fill from .md…"
                  title="Fill every field — project data and members — from a Markdown input sheet"
                  onClick={() => setMdDialog("import")}
                />
                <Command
                  icon={FileOutput}
                  label="Export .md"
                  title="The current project as a Markdown input sheet (also the template)"
                  onClick={() => setMdDialog("export")}
                />
              </RibbonGroup>
              <RibbonGroup name="Analysis">{runCommands}</RibbonGroup>
              <RibbonGroup name="Settings">
                {panelCommand("project", ClipboardList, "Project info")}
                {panelCommand("office", Briefcase, "Office defaults")}
              </RibbonGroup>
            </>
          ) : ribbon === "model" ? (
            <>
              <ModelRibbon
                tools={{
                  ...tools,
                  use: (t) => {
                    setMode("model");
                    tools.use(t);
                  },
                  draw: (k) => {
                    setMode("model");
                    tools.draw(k);
                  },
                }}
                extra={panelCommand("wizard", Home, "House wizard")}
                sizing={panelCommand("sizing", Ruler, "Size failing", SmallCommand)}
                hasMembers={project.members.some((m) => m.plan)}
                properties={{ on: docks.right, toggle: () => toggle("right") }}
                members={{
                  on: docks.left && panel === "members",
                  toggle: () => (docks.left && panel === "members" ? toggle("left") : openPanel("members")),
                }}
              />
            </>
          ) : ribbon === "loads" ? (
            <>
              <RibbonGroup name="Basis">
                {panelCommand("criteria", BookOpen, "Codes & criteria")}
                {panelCommand("loads", Weight, "Dead loads")}
              </RibbonGroup>
              <RibbonGroup name="Lateral">{panelCommand("lateral", Wind, "Wind & seismic")}</RibbonGroup>
              <RibbonGroup name="Libraries">{panelCommand("hardware", Wrench, "Hardware")}</RibbonGroup>
            </>
          ) : ribbon === "analysis" ? (
            <>
              <RibbonGroup name="Analysis">{runCommands}</RibbonGroup>
              <RibbonGroup name="Results">
                <Command
                  icon={Table2}
                  label="Member results"
                  title="Every member with D/C, moment and shear under its governing combination, and deflection"
                  on={docks.bottom && bottomTab === "results"}
                  onClick={() => showBottom("results")}
                />
                <Command
                  icon={ShieldCheck}
                  label={`Validation (${validation.length})`}
                  title="Failing checks, errors and items to verify"
                  on={docks.bottom && bottomTab === "validation"}
                  onClick={() => showBottom("validation")}
                />
                <Command
                  icon={Box}
                  label="3D results"
                  title="Results on the 3D model"
                  onClick={() => setMode("model")}
                />
              </RibbonGroup>
              <RibbonGroup name="Design">{panelCommand("sizing", Ruler, "Size failing")}</RibbonGroup>
              <div className="flex max-w-[420px] items-center px-3 text-[11px] leading-snug text-muted-foreground">
                Members are re-analyzed on every change. Moment, shear, deflection and utilization contours, and the 3D
                frame solver, are in the Results mode of the 3D view.
              </div>
            </>
          ) : ribbon === "report" ? (
            <>
              <RibbonGroup name="Report type">
                <Command
                  icon={BookText}
                  label="Compact"
                  title="Every member's own worked calculation, without the blocks that repeat: design basis, design inputs, notes, final summary and checks tables. Load path, schedules and notes only when ticked"
                  on={format === "compact"}
                  onClick={() => setFormat("compact")}
                />
                <Command
                  icon={BookText}
                  label="Full"
                  title="Every calculation sheet, step by step"
                  on={format === "full"}
                  onClick={() => setFormat("full")}
                />
                <Command
                  icon={BookCopy}
                  label="Typical"
                  title="One step-by-step calculation per design: members of the same section and material share the sheet of the one with the highest D/C"
                  on={format === "typical"}
                  onClick={() => setFormat("typical")}
                />
                <Command
                  icon={FileText}
                  label="Summary"
                  title="Short report: criteria, member summary, one result card per member, schedules"
                  on={format === "summary"}
                  onClick={() => setFormat("summary")}
                />
              </RibbonGroup>
              <RibbonGroup name="Add to the report">
                <Stack>
                  <CheckCommand
                    label="3D structural model"
                    title={
                      modelAvailable(project)
                        ? "Full and summary report: the 3D model with its bearing walls, shear walls and foundation"
                        : "Place at least two walls, beams or posts on plan (3D model tab) to include the 3D structural model"
                    }
                    disabled={!modelAvailable(project)}
                    checked={project.modelReport !== false && modelAvailable(project)}
                    onChange={(v) => set((p) => ({ ...p, modelReport: v }))}
                  />
                  <CheckCommand
                    label="3D frame analysis"
                    title={
                      frameAvailable(project)
                        ? "Full report: add the 3D frame analysis section (model, diagrams, reactions, design vs frame) to the calculation package"
                        : "Place at least two beams or posts on plan (3D model tab) to include the 3D frame analysis"
                    }
                    disabled={!frameAvailable(project)}
                    checked={!!project.frameReport && frameAvailable(project)}
                    onChange={(v) => set((p) => ({ ...p, frameReport: v }))}
                  />
                  <CheckCommand
                    label="3D lateral analysis"
                    title={
                      project.lateral?.enabled
                        ? "Full report: add the building lateral analysis (3D rigid-diaphragm model: modal periods, story drift, torsion, P-delta) to the calculation package"
                        : "Enable the lateral analysis (Loads & criteria tab) to include the building lateral analysis"
                    }
                    disabled={!project.lateral?.enabled}
                    checked={!!project.buildingReport && !!project.lateral?.enabled}
                    onChange={(v) => set((p) => ({ ...p, buildingReport: v }))}
                  />
                </Stack>
                <Stack>
                  <CheckCommand
                    label="Load path, schedules, notes"
                    title="Compact report: print the load path summary, the schedules and the general notes (they go on the drawings). The load path prints anyway while a reaction is not carried"
                    disabled={format !== "compact"}
                    checked={!!project.info.report?.drawingPages}
                    onChange={(v) =>
                      set((p) => ({ ...p, info: { ...p.info, report: { ...p.info.report, drawingPages: v } } }))
                    }
                  />
                  <CheckCommand
                    label="Frame input listing"
                    title="With the 3D frame analysis: list every node and element with its properties, as in a frame program's output"
                    disabled={!project.frameReport || !frameAvailable(project)}
                    checked={!!project.info.report?.frameInput}
                    onChange={(v) =>
                      set((p) => ({ ...p, info: { ...p.info, report: { ...p.info.report, frameInput: v } } }))
                    }
                  />
                </Stack>
              </RibbonGroup>
              <RibbonGroup name="Output">
                <Command
                  icon={FileDown}
                  label={exporting === "pdf" ? "Exporting…" : "Export PDF"}
                  title="The report as a PDF (US Letter)"
                  disabled={!!exporting}
                  onClick={() => void exportReport("pdf")}
                />
                <Command
                  icon={FileType}
                  label={exporting === "docx" ? "Exporting…" : "Export Word"}
                  title="The report as an editable Word document (.docx)"
                  disabled={!!exporting}
                  onClick={() => void exportReport("docx")}
                />
                <Command
                  icon={FileCode2}
                  label="Export HTML"
                  title="The report as one HTML file — open it in a browser and print to PDF"
                  onClick={downloadReport}
                />
                <Command icon={Printer} label="Print" title="Print / Save PDF" onClick={handlePrint} />
              </RibbonGroup>
              <RibbonGroup name="Issue">{panelCommand("project", ClipboardList, "Title block & issue")}</RibbonGroup>
            </>
          ) : (
            <>
              <RibbonGroup name="Permit set">
                <Command
                  icon={FileText}
                  label="Permit set (PDF)"
                  title="The drawing set as a PDF, ARCH D (36 x 24) at full size: the same sheets as the DXF"
                  onClick={() => void exportSet("set", "pdf")}
                />
                <Command
                  icon={Files}
                  label="Permit set (DXF)"
                  title="The drawing set in one DXF: S0 general notes, details sheets and schedule sheets, numbered on from the plan sheets in the drawing index; the index and the detail references in the schedules are filled in"
                  onClick={() => void exportSet("set")}
                />
              </RibbonGroup>
              <RibbonGroup name="Single sheets (DXF)">
                <Command
                  icon={LayoutGrid}
                  label="Plans & sections"
                  title="Framing plans and building sections drawn from the 3D model"
                  onClick={() => void exportPlans()}
                />
                <Command
                  icon={NotebookText}
                  label="S0 general notes"
                  title="S0.0 general notes drawing sheet (ARCH D, 36 x 24): drawing index, codes, design criteria, notes, nailing, hardware and special inspections"
                  onClick={() => void exportSet("notes")}
                />
                <Command
                  icon={Table2}
                  label="Schedules"
                  title="Schedules and general notes as an AutoCAD DXF (text and table grid) to place on the drawings"
                  onClick={exportDxf}
                />
                <Command
                  icon={DraftingCompass}
                  label="Details sheets"
                  title="Details sheets (ARCH D): the details ticked in the Details sheets panel, calculated and general typicals, grouped by sheet"
                  onClick={() => void exportSet("details")}
                />
              </RibbonGroup>
              <RibbonGroup name="Content">
                {panelCommand("details", ListTree, "Select details")}
                {panelCommand("import", ScanText, "Read drawings")}
              </RibbonGroup>
            </>
          )}
        </div>
        {message ? (
          <div
            role="status"
            className={`flex items-center gap-2 border-b px-3 py-1 text-xs ${message.tone === "error" ? "border-red-200 bg-red-50 text-red-800" : "border-border bg-[#fffbe6] text-slate-800"}`}
          >
            <span className="flex-1">{message.text}</span>
            <button type="button" aria-label="Dismiss" title="Dismiss" onClick={() => setMessage(undefined)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) openFile(f);
            e.target.value = "";
          }}
        />
      </header>
      {dialog === "start" ? (
        <StartWindow
          samples={EXAMPLES.map((x) => ({ label: x.label, title: x.title, open: () => openSample(x) }))}
          unsaved={unsaved}
          onNew={() => setDialog("new")}
          onOpen={() => void chooseFile()}
          onImport={() => setDialog("importModel")}
          onRecovery={() => setDialog("recovery")}
          onClose={() => setDialog(undefined)}
        />
      ) : null}
      {dialog === "recovery" ? (
        <RecoveryManager
          current={unsavedKey.current}
          onRecover={(u, text) => {
            const r = parseProject(text);
            if (!r.ok)
              return `This version cannot open it: ${r.errors.join("; ")}. Save it to a file, so that nothing is lost.`;
            if (!load(r.project, `${u.name} recovered. Save it to a file to keep it.`)) return undefined;
            // it stays where it was kept until it is saved
            unsavedKey.current = u.key;
            saved.current = undefined;
            setDialog(undefined);
            return undefined;
          }}
          onMessage={setMessage}
          onClose={() => {
            setUnsaved(unsavedProjects().filter((u) => u.key !== unsavedKey.current).length);
            // at the start, then how to begin
            setDialog(openNo || project !== saved.current ? undefined : "start");
          }}
        />
      ) : null}
      {dialog === "analysis" ? (
        <AnalysisWindow
          project={project}
          onDone={(run) => {
            // the frame is solved: the 3D view and the report take it
            if (run.frame && deferred === project) keepFrame(project, design, run.frame);
            setRan({ p: project, run });
          }}
          onClose={() => setDialog(undefined)}
          onSelect={(id) => {
            setDialog(undefined);
            showBottom("messages");
            selectMember(id);
          }}
          onOutput={() => setDialog("output")}
          onResults={() => {
            setDialog(undefined);
            showBottom("results");
          }}
        />
      ) : null}
      {dialog === "output" && ran ? (
        <OutputWindow
          output={ran.run.output}
          name={`${jobFileName(ran.p)}-output.txt`}
          old={ran.p !== project}
          onMessage={setMessage}
          onClose={() => setDialog(undefined)}
        />
      ) : null}
      {dialog === "new" ? (
        <NewProjectDialog
          onClose={() => setDialog(undefined)}
          onImport={() => setDialog("importModel")}
          onDone={(p, grid) => {
            if (!load(p, `${p.info.name} started.`, null)) return;
            setDialog(undefined);
            if (grid) openModel();
          }}
        />
      ) : null}
      {dialog === "importModel" ? (
        <ImportDialog
          onClose={() => setDialog(undefined)}
          onDone={(p, text) => {
            if (!load(p, text)) return;
            saved.current = undefined;
            setDialog(undefined);
            openModel();
          }}
        />
      ) : null}
      {mdDialog === "import" ? (
        <MarkdownImportDialog
          project={project}
          initial={mdInitial}
          onClose={() => {
            setMdDialog(undefined);
            setMdInitial(undefined);
          }}
          onApply={(p, summary) => {
            setProject(p);
            if (!p.members.some((m) => m.id === activeId)) setActiveId(p.members[0]?.id);
            setSheetKey("cover");
            setMdDialog(undefined);
            setMdInitial(undefined);
            setMessage({ tone: "info", text: summary });
          }}
        />
      ) : null}
      {mdDialog === "export" ? <MarkdownExportDialog project={project} onClose={() => setMdDialog(undefined)} /> : null}

      <div className={`relative flex min-h-0 flex-1 print:block ${busy ? "updating" : ""}`} aria-busy={busy}>
        {opening ? (
          <div role="status" className="absolute inset-0 z-40 flex items-center justify-center bg-background text-sm">
            Opening {project.info.name || "the project"}: analyzing {project.members.length} members…
          </div>
        ) : null}
        {docks.left ? (
          <aside className="no-print flex w-[320px] shrink-0 flex-col border-r border-border bg-card max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:shadow-xl">
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-muted px-2">
              <select
                aria-label="Navigator panel"
                className="min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none"
                value={panel}
                onChange={(e) => setPanel(e.target.value as Panel)}
              >
                {(Object.keys(PANEL_NAME) as Panel[]).map((k) => (
                  <option key={k} value={k}>
                    {PANEL_NAME[k]}
                  </option>
                ))}
              </select>
              <button type="button" aria-label="Close navigator" onClick={() => toggle("left")}>
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            </div>
            <div className="dock-body min-h-0 flex-1 overflow-y-auto">
              {panel === "members" ? (
                <MembersPanel
                  p={project}
                  design={design}
                  activeId={activeId}
                  onSelect={selectMember}
                  onAdd={(kind, sid, lid) => {
                    const m = newMemberSpec(project, kind, sid, lid);
                    set((p) => ({ ...p, members: [...p.members, m] }));
                    selectMember(m.id);
                  }}
                  onDuplicate={duplicate}
                  onRemove={(id) => {
                    set((p) => removeMember(p, id));
                    if (activeId === id) setActiveId(undefined);
                  }}
                />
              ) : panel === "project" ? (
                <ProjectInfoPanel p={project} set={set} />
              ) : panel === "office" ? (
                <OfficePanel p={project} set={set} />
              ) : panel === "criteria" ? (
                <CriteriaPanel p={project} set={set} />
              ) : panel === "loads" ? (
                <AssembliesPanel p={project} set={set} />
              ) : panel === "wizard" ? (
                <WizardPanel
                  p={project}
                  set={set}
                  onDone={(text) => {
                    setActiveId(undefined);
                    setSheetKey("cover");
                    setMessage({ tone: "info", text });
                  }}
                />
              ) : panel === "levels" ? (
                <LevelsPanel p={project} set={set} />
              ) : panel === "lateral" ? (
                <LateralPanel p={project} set={set} />
              ) : panel === "hardware" ? (
                <HardwarePanel p={project} set={set} />
              ) : panel === "sizing" ? (
                <SizingPanel p={project} set={set} onSelect={selectMember} />
              ) : panel === "details" ? (
                <DetailsPanel p={deferred} set={set} design={design} />
              ) : (
                <DrawingsPanel
                  p={project}
                  set={set}
                  onReadText={(doc, name, info) => {
                    setMdInitial({ text: doc, name: `${name} (drawing text: ${info.found.length} items read)` });
                    setMdDialog("import");
                  }}
                />
              )}
            </div>
          </aside>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col print:block">
          <div className="no-print flex min-h-8 shrink-0 flex-wrap items-stretch gap-1 border-b border-border bg-muted px-1">
            <button
              type="button"
              className={`${dockBtn(docks.left)} self-center`}
              title="Navigator"
              aria-label="Navigator"
              aria-pressed={docks.left}
              onClick={() => toggle("left")}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            {views.map(([k, name]) => (
              <button
                key={k}
                type="button"
                aria-pressed={mode === k}
                className={`h-8 whitespace-nowrap border-b-2 px-3 text-xs ${mode === k ? "border-primary bg-card font-semibold" : "border-transparent hover:bg-card/60"}`}
                onClick={() => setMode(k)}
              >
                {name}
              </button>
            ))}
            {mode === "sheet" ? (
              <select
                aria-label="Calculation sheet"
                className="my-1 min-w-0 flex-1 rounded border border-border bg-card px-2 text-xs"
                value={entry?.key}
                onChange={(e) => {
                  setSheetKey(e.target.value);
                  const id = entries.find((x) => x.key === e.target.value)?.memberId;
                  if (id) setActiveId(id);
                }}
              >
                {entries.map((e) => (
                  <option key={e.key} value={e.key}>
                    {e.label}. {e.group ? `${e.group}: ` : ""}
                    {e.title}
                  </option>
                ))}
              </select>
            ) : (
              <span className="flex-1" />
            )}
            <button
              type="button"
              className={`${dockBtn(docks.bottom)} self-center`}
              title="Results and validation"
              aria-label="Results and validation"
              aria-pressed={docks.bottom}
              onClick={() => toggle("bottom")}
            >
              <PanelBottom className="h-4 w-4" />
            </button>
            <button
              type="button"
              className={`${dockBtn(docks.right)} self-center`}
              title="Properties"
              aria-label="Properties"
              aria-pressed={docks.right}
              onClick={() => toggle("right")}
            >
              <PanelRight className="h-4 w-4" />
            </button>
          </div>
          <main
            className={`min-h-0 flex-1 print:overflow-visible ${mode === "model" || mode === "plans" ? "" : "overflow-auto bg-[#dfe3e9] p-6 print:bg-white print:p-0"}`}
          >
            <div className={`report-preview ${mode === "model" || mode === "plans" ? "h-full" : ""}`}>
              <CrashGuard on={[deferred, mode, sheetKey]}>
                {mode === "model" ? (
                  <ModelView
                    key={openNo}
                    project={deferred}
                    design={design}
                    activeId={activeId}
                    onSelect={(id) => {
                      setActiveId(id);
                      setSheetKey(`m-${id}`);
                    }}
                    onProperties={() => setDocks((d) => ({ ...d, right: true }))}
                    onProject={set}
                    tools={tools}
                    onEditing={(on) => {
                      tools.setEditing(on);
                      if (on) setRibbon("model");
                    }}
                  />
                ) : mode === "plans" ? (
                  <PlanSheets
                    project={deferred}
                    design={design}
                    info={info}
                    onProject={set}
                    entries={entries}
                    onExport={(kind) => void exportSet("set", kind)}
                  />
                ) : mode === "package" ? (
                  <LivePackage project={deferred} design={design} entries={reportEntries} />
                ) : entry ? (
                  <SheetView project={deferred} design={design} entries={entries} entry={entry} />
                ) : null}
              </CrashGuard>
            </div>
          </main>
          {docks.bottom ? (
            <section className="no-print flex h-[230px] shrink-0 flex-col border-t border-border bg-card">
              <div className="flex h-7 shrink-0 items-stretch gap-1 border-b border-border bg-muted px-1 text-xs">
                {(
                  [
                    ["results", "Member results"],
                    ["validation", `Validation (${validation.length})`],
                    ...(ran
                      ? [
                          [
                            "messages",
                            `Analysis messages (${ran.run.messages.length})${ran.p === project ? "" : ", before the last changes"}`,
                          ] as const,
                        ]
                      : []),
                  ] as const
                ).map(([k, name]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={bottomTab === k}
                    className={`border-b-2 px-3 ${bottomTab === k ? "border-primary bg-card font-semibold" : "border-transparent"}`}
                    onClick={() => setBottomTab(k)}
                  >
                    {name}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="Close results"
                  className="ml-auto px-1"
                  onClick={() => toggle("bottom")}
                >
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {bottomTab === "messages" && ran ? (
                  <MessageList messages={ran.run.messages} onSelect={selectMember} />
                ) : bottomTab !== "validation" ? (
                  <ResultsTable design={design} activeId={activeId} onSelect={selectMember} />
                ) : (
                  <ValidationPanel items={validation} onSelect={selectMember} />
                )}
              </div>
            </section>
          ) : null}
        </div>

        {docks.right ? (
          <aside
            aria-label="Properties"
            className="no-print flex w-[380px] shrink-0 flex-col border-l border-border bg-card max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-xl"
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-border bg-muted px-3 text-xs font-semibold">
              Properties
              <button type="button" aria-label="Close properties" onClick={() => toggle("right")}>
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            </div>
            {active ? (
              <>
                {outcome ? <MemberHeader o={outcome} onSheet={() => setMode("sheet")} /> : null}
                <div className="dock-body min-h-0 flex-1 overflow-y-auto">
                  <MemberAssist p={project} m={active} set={set} />
                  <MemberEditor p={project} m={active} onChange={updateMember} />
                </div>
              </>
            ) : (
              <p className="p-4 text-xs text-muted-foreground">
                No member selected. Click a member in the 3D view, the Members navigator or the results table.
              </p>
            )}
          </aside>
        ) : null}
      </div>
      <StatusBar design={design} cycle={cycle} busy={busy} />
    </div>
  );
}
