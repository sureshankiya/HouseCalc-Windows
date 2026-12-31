/**
 * Tedds-style report primitives, copied from the JoistCalc / StudCalc /
 * TrussCalc report layout: repeating title block, description / expression
 * rows with bold-italic PASS / FAIL, section heads, verdict lines, summary and
 * data tables. Black on white; colour only for the status (and in the diagrams):
 * PASS / OK green, FAIL red, warnings (overrides, VERIFY data, open items) orange.
 */

import React, { createContext, useContext } from "react";
import { Expr } from "./math";
import { fmt } from "@/engine/core/fmt";

/** status colours: PASS / OK green, FAIL red, warnings orange */
export const STATUS = { pass: "#1a7f37", fail: "#c62828", warn: "#d97706" } as const;
const RULE = "border border-black";
export const RED: React.CSSProperties = { color: STATUS.warn };

/** bold-italic PASS / FAIL (or the given text) in the status colour */
export function Status({ pass, children }: { pass: boolean; children?: React.ReactNode }) {
  return (
    <b className="italic" style={{ color: pass ? STATUS.pass : STATUS.fail }}>
      {children ?? (pass ? "PASS" : "FAIL")}
    </b>
  );
}

/**
 * Issue status of the printed package. "final" (default) prints the sheets as issued
 * calculations: no design-aid disclaimer, no VERIFY / review wording, flags in black.
 * "check" is the working copy with every VERIFY item flagged in red.
 */
export const IssueContext = createContext<{
  final: boolean;
  compact?: boolean;
  /** compact: assumptions printed once in the design criteria (item | value) */
  shared?: Set<string>;
}>({ final: false });
export const useFinal = () => useContext(IssueContext).final;
/** a compact final issue: the repeated blocks (design basis, inputs, notes, summary tables) print nothing */
export const useCompact = () => {
  const c = useContext(IssueContext);
  return c.final && !!c.compact;
};
/** {{sheet:…}} / {{page:…}} cross-reference resolver for user text */
export const RefsContext = createContext<(s: string) => string>((s) => s);
/** typical report: the other members this calculation sheet covers */
export const CoversContext = createContext("");
/** page numbers are being laid out (PDF): the contents list has a page column, filled once the pages are known */
export const PagedContext = createContext(false);
/** drawn in the program's window, not for print or a file: what takes long may come a little later */
export const LiveContext = createContext(false);
/** member notes by result id and the note box colour (project settings) */
export const NotesContext = createContext<{ byId: Record<string, string>; color: string }>({ byId: {}, color: "#000" });

const SCRUB: Array<[RegExp, string]> = [
  [/\s*[—–-]\s*corroborated(?: by secondary sources)?;\s*VERIFY[^;)\]]*/g, ""],
  [/HouseCalc template values in use/g, ""],
  [/;?\s*results are not valid until entered\.?/g, "."],
  [/\s*\(\s*VERIFY\b[^)]*\)/g, ""],
  // "— VERIFY: <reason>" to the end of the clause (CFS_VERIFY, K_VERIFY)
  [/\s*[—–]?\s*\bVERIFY:[^;)\]]*/g, ""],
  [
    /\s*(?:[—–,;/]|\bor\b)?\s*\bVERIFY\b(?:\s+(?:against|with|basis|method|connection|Table|the|applicability|product)\b[^;.)\]]*)?/g,
    "",
  ],
  // EOR-directed "— verify with …" / ", verify" (contractor "field verify" notes stay)
  [/\s*[—–,]\s*verify\b[^;.)]*/g, ""],
  [/\s*\bREQUIRED INPUT\.(?=\s|$)/g, ""],
  // provenance and working wording: from the drawings, entered, default, assumed, to be confirmed
  [/\bFrom the drawings:\s*/gi, ""],
  [/\s*\(enter width\)/gi, ""],
  [/\s*[—–]\s*assumed values used/g, ""],
  [/\(entered,\s*/g, "("],
  [/\s*\(entered\)/g, ""],
  [/\s+entered directly\b/g, ""],
  [/\(entered loads only\)/g, "(loads on this sheet only)"],
  [/\bentered \/ from load path\b/g, "direct / from load path"],
  [/\bWind: entered,\s*/g, "Wind: "],
  [/\bvalue entered\b/g, "value"],
  [/\bNo in-plane load entered\b/g, "No in-plane load"],
  [/\bgeometry entered there\b/g, "geometry given there"],
  [/included only where entered as loads/g, "included where shown as loads"],
  [/\s*\(default\)/gi, ""],
  [/\s+values used as defaults\b/g, " values"],
  [/\s*\(Tedds input\)/g, ""],
  [/\s*\(replace with the ICC-ES report values\)/g, ""],
  [/\s*\(product to be confirmed\)/g, ""],
  [/\s*(?:[—–]\s*)?\bto be confirmed(?: by the Engineer of Record)?/g, ""],
  [/\bare to be detailed\b/g, "shall be detailed"],
  // "— confirm …" / "— enter …" up to the end of the clause (a parenthesised reference included)
  [/\s*[—–]\s*(?:confirm|enter)\b(?:[^;()]|\([^)]*\))*/g, ""],
  [/\s*[—–]\s*S_D1 assumed\b/g, ""],
  [/\s*[—–]\s*assumed,\s*/g, " — "],
  [/\s*[—–]\s*assumed\b/g, ""],
  [/\(assumed\s+/g, "("],
  [/\s+assumed(?= as | at )/g, ""],
  [/\s+each way assumed\b/g, " each way"],
  [/\s+assumed(?=\s*[;)]|\s+[—–])/g, ""],
  [/\(estimated length = /g, "(length = "],
  [/\s*\(UNCONFIRMED\)/g, ""],
  [/\s*\(\s*\)/g, ""],
  [/\s+([;,.)])/g, "$1"],
  [/\.\./g, "."],
];
/** Text as issued: the VERIFY / review / provisional wording removed (final issue). */
export function scrubText(s: string): string {
  let t = s;
  for (const [re, by] of SCRUB) t = t.replace(re, by);
  return t === s ? s : t.trim() ? t : "";
}
/** scrubText over every string in a React node tree (strings and element children). */
export function scrub(node: React.ReactNode): React.ReactNode {
  if (typeof node === "string") return scrubText(node);
  if (Array.isArray(node)) return node.map(scrub);
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    if (props.children === undefined) return node;
    const el = node as React.ReactElement<{ children?: React.ReactNode }>;
    // static children stay positional (spread) so React does not ask for keys
    return Array.isArray(props.children)
      ? React.cloneElement(el, undefined, ...props.children.map(scrub))
      : React.cloneElement(el, undefined, scrub(props.children));
  }
  return node;
}
/** scrub() when the package is issued as final, else the node unchanged. */
export function useIssued() {
  const final = useFinal();
  return (n: React.ReactNode) => (final ? scrub(n) : n);
}

export interface TitleFields {
  projectName: string;
  projectAddress: string;
  section: string;
  jobRef: string;
  sheet: string;
  revision: string;
  preparedBy: string;
  date: string;
  checkedBy: string;
  approvedBy: string;
  /** engineering firm and logo (data URL) for the corner cell */
  firm?: string;
  logo?: string;
  /** final issue without the Job Ref. cell (Project widens to fill it) */
  hideJobRef?: boolean;
}

export function TitleBlock({ f }: { f: TitleFields }) {
  const final = useFinal();
  const cell = (label: string, value: React.ReactNode, colSpan = 1) => (
    <td className="border border-black px-2 py-[2px] align-top" colSpan={colSpan}>
      <div className="text-[7pt] leading-tight text-black">{label}</div>
      <div className="text-[9pt] font-bold leading-tight text-black">{value || "\u00a0"}</div>
    </td>
  );
  const job = !(final && f.hideJobRef);
  return (
    <table
      className="w-full table-fixed border-collapse border-[1.5px] border-black text-black"
      style={{ fontFamily: "Arial, Helvetica, sans-serif" }}
    >
      <colgroup>
        {f.firm || f.logo ? <col style={{ width: "1.45in" }} /> : null}
        {Array.from({ length: 6 }, (_, i) => (
          <col key={i} />
        ))}
      </colgroup>
      <tbody>
        <tr>
          {f.firm || f.logo ? (
            <td rowSpan={3} className="border border-black px-1 py-1 text-center align-middle">
              {f.logo ? (
                // an SVG image goes through the PDF and Word writers like a diagram
                <svg viewBox="0 0 130 44" className="mx-auto block w-full" role="img" aria-label={f.firm || "Logo"}>
                  <image href={f.logo} width={130} height={44} preserveAspectRatio="xMidYMid meet" />
                </svg>
              ) : null}
              {f.firm ? <div className="text-[8pt] font-bold leading-tight">{f.firm}</div> : null}
            </td>
          ) : null}
          {cell("Project", `${f.projectName}${f.projectAddress ? `, ${f.projectAddress}` : ""}`, job ? 4 : 6)}
          {job ? cell("Job Ref.", f.jobRef, 2) : null}
        </tr>
        <tr>
          {cell("Section", f.section, 4)}
          {cell(
            final ? "Sheet no." : "Sheet no./rev.",
            <span data-sheet-no={f.sheet}>{final ? f.sheet : `${f.sheet} / ${f.revision}`}</span>,
            2,
          )}
        </tr>
        <tr>
          {cell("Calc. by", f.preparedBy)}
          {cell("Date", f.date)}
          {cell("Chk'd by", f.checkedBy)}
          {cell("Date", "")}
          {cell("App'd by", f.approvedBy)}
          {cell("Date", "")}
        </tr>
      </tbody>
    </table>
  );
}

export function TR({
  desc,
  expr,
  pass,
  ratio,
  keepNext,
}: {
  desc?: React.ReactNode;
  expr: React.ReactNode;
  pass?: boolean | null;
  /** demand / capacity, printed before the status */
  ratio?: number;
  /** stays on the page of the row below */
  keepNext?: boolean;
}) {
  const is = useIssued();
  desc = is(desc);
  expr = is(expr);
  return (
    <tr className={`avoid-break align-baseline ${keepNext ? "keep-next" : ""}`}>
      <td className="w-[40%] px-1 py-[1.5px] text-[9pt] leading-snug">
        <Expr inline>{desc}</Expr>
      </td>
      <td className="px-1 py-[1.5px] text-[9pt] leading-snug">
        <Expr>{expr}</Expr>
        {ratio !== undefined && Number.isFinite(ratio) ? <span className="ml-2">— D/C = {fmt(ratio, 3)}</span> : null}
        {pass != null && (
          <span className="ml-3">
            <Status pass={pass} />
          </span>
        )}
      </td>
    </tr>
  );
}

/** rows with a small figure to their right */
export function Beside({ figure, children }: { figure: React.ReactNode; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={2} className="p-0">
        <div className="grid grid-cols-[1fr_auto] items-center gap-3 pr-1">
          <table className="w-full border-collapse">
            <tbody>{children}</tbody>
          </table>
          <div>{figure}</div>
        </div>
      </td>
    </tr>
  );
}

export function SectionHead({ title }: { title: React.ReactNode }) {
  title = useIssued()(title);
  return (
    <tr className="avoid-break keep-next">
      <td colSpan={2} className="px-1 pt-2 pb-[3px]">
        <div className="border-b border-black pb-px text-[9.5pt] font-bold">
          <Expr inline>{title}</Expr>
        </div>
      </td>
    </tr>
  );
}

export function SubHead({ title }: { title: React.ReactNode }) {
  return (
    <tr className="avoid-break keep-next">
      <td colSpan={2} className="px-1 pt-[5px] pb-px text-[9pt] font-bold italic">
        <Expr inline>{title}</Expr>
      </td>
    </tr>
  );
}

export function VerdictLine({ pass, message }: { pass: boolean; message: string }) {
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 py-[2px] text-right text-[9pt] font-bold italic">
        <Status pass={pass} /> — {message}
      </td>
    </tr>
  );
}

export function Divider() {
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 py-1">
        <div className="border-t border-black/60" />
      </td>
    </tr>
  );
}

/** Free-text row spanning both columns. */
export function TextRow({ children, italic }: { children: React.ReactNode; italic?: boolean }) {
  children = useIssued()(children);
  return (
    <tr className="avoid-break">
      <td colSpan={2} className={`px-1 py-[1.5px] text-[8.5pt] leading-snug ${italic ? "italic" : ""}`}>
        <Expr inline>{children}</Expr>
      </td>
    </tr>
  );
}

export const B = ({ children }: { children: React.ReactNode }) => <b>{children}</b>;
export const eq = (v: string) => (
  <>
    {" "}
    = <B>{v}</B>
  </>
);

/** Red text for overrides and VERIFY items (plain text, VERIFY wording removed, when issued as final). */
export function Flag({ children }: { children: React.ReactNode }) {
  return useFinal() ? <span>{scrub(children)}</span> : <span style={RED}>{children}</span>;
}

/** Working-copy note row (red); not printed in the final issue — the item stays in the package checks. */
export function VerifyRow({ children }: { children: React.ReactNode }) {
  return useFinal() ? null : (
    <tr className="avoid-break align-baseline">
      <td className="w-[40%] px-1 py-[1.5px] text-[9pt] leading-snug">Note</td>
      <td className="px-1 py-[1.5px] text-[9pt] leading-snug" style={RED}>
        {children}
      </td>
    </tr>
  );
}

export type SummaryRow = [string, string, string, string, boolean];

export function SummaryTable({ rows, title }: { rows: SummaryRow[]; title?: React.ReactNode }) {
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 pb-1.5">
        <table className="w-full border-collapse text-[8.5pt]">
          <thead>
            {title ? (
              <tr>
                <th colSpan={5} className="px-0 pb-1 pt-2 text-left text-[9.5pt] font-bold">
                  {title}
                </th>
              </tr>
            ) : null}
            <tr>
              {["Check", "Demand", "Capacity", "D/C", "Result"].map((h) => (
                <th key={h} className={`${RULE} px-1.5 py-[2px] text-left font-bold`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([check, demand, cap, dc, pass], i) => (
              <tr key={`${check}-${i}`} className="avoid-break">
                <td className={`${RULE} px-1.5 py-[2px]`}>
                  <Expr inline>{check}</Expr>
                </td>
                <td className={`${RULE} px-1.5 py-[2px]`}>{demand}</td>
                <td className={`${RULE} px-1.5 py-[2px]`}>{cap}</td>
                <td className={`${RULE} px-1.5 py-[2px]`}>{dc}</td>
                <td className={`${RULE} px-1.5 py-[2px]`}>
                  <Status pass={pass} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </td>
    </tr>
  );
}

/** member marks (2SW-10) do not break at their hyphen */
const MARKS = /(\b\d?[A-Z]{1,4}-\d+\b)/;
const whole = (c: React.ReactNode) =>
  typeof c === "string" && MARKS.test(c)
    ? c.split(MARKS).map((s, i) =>
        i % 2 ? (
          <span key={i} className="whitespace-nowrap">
            {s}
          </span>
        ) : (
          s
        ),
      )
    : c;

export function DataTable({
  head,
  rows,
  caption,
  small,
  align,
  widths,
}: {
  head: React.ReactNode[];
  rows: React.ReactNode[][];
  caption?: React.ReactNode;
  small?: boolean;
  /** column widths, % */
  widths?: number[];
  /** per-column alignment; numbers read best right-aligned */
  align?: Array<"left" | "right" | "center">;
}) {
  const is = useIssued();
  head = head.map(is);
  rows = rows.map((r) => r.map(is));
  caption = is(caption);
  const cls = (i: number) =>
    align?.[i] === "right" ? "text-right" : align?.[i] === "center" ? "text-center" : "text-left";
  // a table of many columns (truss member forces) is set smaller to stay within the page
  const wide = head.length > 10;
  const px = wide ? "px-[3px]" : "px-1.5";
  return (
    <tr className="avoid-break">
      <td colSpan={2} className="px-1 pb-1.5">
        <table className={`w-full border-collapse ${wide ? "text-[7pt]" : small ? "text-[8pt]" : "text-[8.5pt]"}`}>
          {widths ? (
            <colgroup>
              {widths.map((w, i) => (
                <col key={i} style={{ width: `${w}%` }} />
              ))}
            </colgroup>
          ) : null}
          <thead>
            {caption ? (
              <tr>
                <th colSpan={head.length} className="px-0 pb-[3px] pt-1 text-left text-[8.5pt] font-bold leading-tight">
                  {caption}
                </th>
              </tr>
            ) : null}
            {head.length ? (
              <tr>
                {head.map((h, i) => (
                  <th key={i} className={`${RULE} ${px} py-[2px] font-bold ${cls(i)}`}>
                    <Expr inline>{h}</Expr>
                  </th>
                ))}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="avoid-break">
                {r.map((c, j) => (
                  <td
                    key={j}
                    // marks, sizes and values stay on one line; a table of many columns needs the breaks to fit the page
                    className={`${RULE} ${px} py-[1.5px] ${cls(j)} ${typeof c === "string" && (r.length <= 8 ? c.length <= 14 : j === 0 && c.length <= 8) ? "whitespace-nowrap" : ""}`}
                  >
                    <Expr inline>{whole(c)}</Expr>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </td>
    </tr>
  );
}

export function SheetTitle({ title, subtitle }: { title: string; subtitle?: React.ReactNode }) {
  const covers = useContext(CoversContext);
  return (
    <>
      <tr className="avoid-break">
        <td colSpan={2} className="px-1 pt-1 pb-px text-[11.5pt] font-bold uppercase">
          {title}
        </td>
      </tr>
      {subtitle ? (
        <tr className="avoid-break">
          <td colSpan={2} className="px-1 pb-1 text-[8.5pt]">
            {subtitle}
          </td>
        </tr>
      ) : null}
      {covers ? (
        <tr className="avoid-break">
          <td colSpan={2} className="px-1 pb-1">
            <div className="border border-black px-2 py-1 text-[8.5pt]">{covers}</div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function ResultBlock({ pass, lines }: { pass: boolean; lines: React.ReactNode[] }) {
  const is = useIssued();
  lines = lines.map(is).filter((l) => l !== "");
  return (
    <>
      <SectionHead title="Result" />
      <tr className="avoid-break">
        <td colSpan={2} className="px-1 py-1">
          <div className="border border-black px-3 py-1.5 text-center text-[10pt] font-bold uppercase tracking-wide">
            <span style={{ color: pass ? STATUS.pass : STATUS.fail }}>
              {pass ? "Member adequate — all checks pass" : "Member inadequate — redesign required"}
            </span>
            {lines.map((l, i) => (
              <div key={i} className="mt-0.5 text-[9pt] font-normal normal-case tracking-normal">
                <Expr inline>{l}</Expr>
              </div>
            ))}
          </div>
        </td>
      </tr>
    </>
  );
}

export function NotesList({ title = "Notes & limitations", notes }: { title?: string; notes: React.ReactNode[] }) {
  const is = useIssued();
  notes = notes.map(is).filter((n) => n !== "" && n !== null && n !== undefined);
  if (!notes.length) return null;
  return (
    <>
      <SectionHead title={title} />
      <tr className="avoid-break">
        <td colSpan={2} className="px-1 pb-2 text-[8.5pt] leading-snug">
          <ol className="list-decimal space-y-px pl-5">
            {notes.map((n, i) => (
              <li key={i}>
                <Expr inline>{n}</Expr>
              </li>
            ))}
          </ol>
        </td>
      </tr>
    </>
  );
}

const cssString = (t: string) => `"${t.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ")}"`;

/**
 * One calculation sheet. The title block repeats on every printed page
 * (thead). Each sheet prints on its own named page so its footer carries
 * "Project — Section" (left) and revision / date / code cycle (centre);
 * the page number comes from the generic @page rule.
 */
export function Sheet({
  f,
  footerLeft,
  footerCenter,
  first,
  children,
  id,
}: {
  f: TitleFields;
  footerLeft: string;
  footerCenter: string;
  first?: boolean;
  children: React.ReactNode;
  id?: string;
}) {
  const pageName = `hc-sheet-${f.sheet.replace(/[^A-Za-z0-9]/g, "")}`;
  const footerCss = `@page ${pageName} { @bottom-left { content: ${cssString(footerLeft)}; font-family: Arial, Helvetica, sans-serif; font-size: 8pt; color: #000; } @bottom-center { content: ${cssString(footerCenter)}; font-family: Arial, Helvetica, sans-serif; font-size: 8pt; color: #000; } }`;
  return (
    <article
      id={id}
      data-footer-left={footerLeft}
      data-footer-center={footerCenter}
      className="report-root tedds-report mx-auto mb-6 max-w-[8.5in] border border-border bg-white p-[0.6in] text-black shadow-sm"
      style={
        {
          fontFamily: "Arial, Helvetica, sans-serif",
          ...(first ? {} : { breakBefore: "page", pageBreakBefore: "always" as const }),
          page: pageName,
        } as React.CSSProperties
      }
    >
      <style>{footerCss}</style>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <td colSpan={2} className="px-0 pt-0 pb-2">
              <TitleBlock f={f} />
            </td>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </article>
  );
}
