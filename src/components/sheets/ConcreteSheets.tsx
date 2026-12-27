/** Sheets of the reinforced-concrete frame: beams and one-way slabs (diagrams, section), columns (P–M diagram, section). */

import { LOAD_TYPES } from "@/engine/core/loads";
import { fmt } from "@/engine/core/fmt";
import { bar } from "@/engine/design/concrete";
import type { CalcSheetData } from "@/engine/members/sillAnchor";
import type { MemberResultBase } from "@/engine/members";
import type { ConcreteBeamResult, ConcreteColumnResult, ConcreteSlabResult } from "@/engine/members/concreteFrame";
import { DC } from "../report/diagramColors";
import { LoadingDiagram, ResultDiagrams } from "../report/diagrams";
import { BarDot, Dim, Figure, FIG_W, INK, Leader, LW, TS, ViewTitle } from "../report/drafting";
import { DataTable, SectionHead } from "../report/primitives";
import {
  AssumptionRows,
  ChecksSummary,
  FinalSummary,
  LimitationNotes,
  LoadLines,
  MemberResult,
  ReactionTable,
} from "./blocks";
import { CalcRows } from "./CalcSheet";
import { DesignBasis, f2, f3, rich, type SheetMeta } from "./common";
import { Frame, LoadPath, verifyText } from "./Phase3Sheets";

interface Props<R> {
  m: SheetMeta;
  r: R;
  index: number;
  total: number;
  received: string[];
  connections?: string[];
}
const inch = (v: number) => `${fmt(v, v % 1 ? 2 : 0)}"`;

/** cross-section of a beam or a column: outline, stirrup or tie, bars at their places */
function Section({
  b,
  h,
  cover,
  tie,
  bars,
  notes,
  title,
}: {
  b: number;
  h: number;
  cover: number;
  tie: number;
  bars: Array<{ x: number; y: number; d: number }>;
  notes: Array<{ x: number; y: number; text: string }>;
  title: string;
}) {
  const sc = Math.min(150 / h, 170 / b);
  const x0 = 150 - (b * sc) / 2;
  const X = (v: number) => x0 + v * sc;
  const Y = (v: number) => 14 + v * sc;
  const r = 2 * tie * sc;
  return (
    <Figure title={title} height={Y(h) + 42}>
      <rect x={X(0)} y={Y(0)} width={b * sc} height={h * sc} fill="url(#h-conc)" stroke={INK} strokeWidth={LW.object} />
      <rect
        x={X(cover + tie / 2)}
        y={Y(cover + tie / 2)}
        width={(b - 2 * cover - tie) * sc}
        height={(h - 2 * cover - tie) * sc}
        rx={r}
        fill="none"
        stroke={INK}
        strokeWidth={Math.max(1.2, tie * sc)}
      />
      {bars.map((q, i) => (
        <BarDot key={i} x={X(q.x)} y={Y(q.y)} r={(q.d / 2) * sc} />
      ))}
      {notes.map((n, i) => (
        <Leader key={i} x={X(n.x)} y={Y(n.y)} tx={X(b) + 40} ty={Y(n.y)} label={n.text} />
      ))}
      <Dim a={X(0)} b={X(b)} at={Y(h) + 14} from={Y(h)} label={inch(b)} />
      <Dim a={Y(0)} b={Y(h)} at={X(0) - 14} from={X(0)} label={inch(h)} vertical side={-1} />
      <ViewTitle x={X(b / 2)} y={Y(h) + 36}>
        Section
      </ViewTitle>
    </Figure>
  );
}

/** the bars of one face of a beam, in layers */
function layered(
  x: { size: string; count: number },
  b: number,
  edge: number,
  perLayer: number,
  y: (k: number) => number,
) {
  const d = bar(x.size).d;
  const out: Array<{ x: number; y: number; d: number }> = [];
  for (let k = 0, left = x.count; left > 0; k++) {
    const n = Math.min(left, perLayer);
    for (let i = 0; i < n; i++)
      out.push({ x: n > 1 ? edge + d / 2 + ((b - 2 * edge - d) * i) / (n - 1) : b / 2, y: y(k), d });
    left -= n;
  }
  return out;
}

function BeamSection({ r }: { r: ConcreteBeamResult }) {
  const i = r.input;
  const t = bar(i.stirrup.size).d;
  const edge = i.cover + t;
  const face = (x: { size: string; count: number }, layers: number, bottom: boolean) => {
    const d = bar(x.size).d;
    return layered(x, i.b, edge, Math.ceil(x.count / layers), (k) => {
      const y = edge + d / 2 + k * (d + Math.max(1, d));
      return bottom ? i.h - y : y;
    });
  };
  const top = face(i.top, r.layers.top, false);
  const bottom = face(i.bottom, r.layers.bottom, true);
  const right = (q: typeof top) => q.reduce((a, c) => (c.x > a.x ? c : a));
  return (
    <Section
      title="Cross-section"
      b={i.b}
      h={i.h}
      cover={i.cover}
      tie={t}
      bars={[...top, ...bottom]}
      notes={[
        { ...right(top), text: `(${i.top.count}) ${i.top.size} top, continuous` },
        {
          x: i.b - i.cover - t / 2,
          y: i.h / 2,
          text: `${i.stirrup.size} closed stirrups @ ${inch(i.stirrup.end)} over ${fmt(r.endZone, 1)} ft each end, @ ${inch(i.stirrup.rest)} balance`,
        },
        { ...right(bottom), text: `(${i.bottom.count}) ${i.bottom.size} bottom, continuous` },
      ]}
    />
  );
}

/** a length of slab cut along its span */
function SlabSection({ r }: { r: ConcreteSlabResult }) {
  const i = r.input;
  const W = Math.max(36, 2.5 * i.bottom.spacing);
  const sc = Math.min(230 / W, 70 / i.h);
  const X = (v: number) => 60 + v * sc;
  const Y = (v: number) => 18 + v * sc;
  const d = (s: string) => bar(s).d;
  const yb = i.h - i.cover - d(i.bottom.size) / 2;
  const yt = i.cover + d(i.top.size) / 2;
  const ys = yb - (d(i.bottom.size) + d(i.temp.size)) / 2;
  const line = (y: number, s: string) => (
    <line x1={X(1)} x2={X(W - 1)} y1={Y(y)} y2={Y(y)} stroke={INK} strokeWidth={Math.max(1.2, d(s) * sc)} />
  );
  const dots: number[] = [];
  for (let x = i.temp.spacing / 2; x < W; x += i.temp.spacing) dots.push(x);
  return (
    <Figure title="Section along the span" height={Y(i.h) + 40}>
      <rect
        x={X(0)}
        y={Y(0)}
        width={W * sc}
        height={i.h * sc}
        fill="url(#h-conc)"
        stroke={INK}
        strokeWidth={LW.object}
      />
      {line(yt, i.top.size)}
      {line(yb, i.bottom.size)}
      {dots.map((x) => (
        <BarDot key={x} x={X(x)} y={Y(ys)} r={(d(i.temp.size) / 2) * sc} />
      ))}
      <Leader
        x={X(W - 3)}
        y={Y(yt)}
        tx={X(W) + 24}
        ty={Y(0) - 4}
        label={`${i.top.size} @ ${inch(i.top.spacing)} o.c. top`}
      />
      <Leader
        x={X(dots[dots.length - 1])}
        y={Y(ys)}
        tx={X(W) + 24}
        ty={Y(i.h / 2) + 2}
        label={`${i.temp.size} @ ${inch(i.temp.spacing)} o.c. temperature`}
      />
      <Leader
        x={X(W - 3)}
        y={Y(yb)}
        tx={X(W) + 24}
        ty={Y(i.h) + 10}
        label={`${i.bottom.size} @ ${inch(i.bottom.spacing)} o.c. bottom, ${inch(i.cover)} clear`}
      />
      <Dim a={Y(0)} b={Y(i.h)} at={X(0) - 14} from={X(0)} label={inch(i.h)} vertical side={-1} />
      <ViewTitle x={X(W / 2)} y={Y(i.h) + 34}>
        Section
      </ViewTitle>
    </Figure>
  );
}

const title = (r: MemberResultBase, index: number, total: number) => (
  <>
    {r.title} — member {index} of {total}: {r.mark}
  </>
);
const Close = ({ r }: { r: MemberResultBase & CalcSheetData }) => (
  <>
    <ChecksSummary checks={r.checks} />
    <MemberResult r={r} />
    <FinalSummary rows={[...r.summary, ["Field / EOR verification", verifyText(r)]]} />
    <AssumptionRows items={r.assumptions} />
    <LimitationNotes notes={r.limits} />
  </>
);

export function ConcreteFlexuralSheet({
  m,
  r,
  index,
  total,
  received,
  connections,
}: Props<ConcreteBeamResult | ConcreteSlabResult>) {
  const g = { total: r.totalLength, supports: r.supports, names: r.reactions.map((x) => x.name) };
  const slab = r.kind === "concreteSlab";
  return (
    <Frame m={m} r={r} title={r.sheetTitle} subtitle={title(r, index, total)}>
      <DesignBasis m={m} material={<>{r.material}</>} combos={<>{r.combos}</>} />
      {slab ? <SlabSection r={r} /> : <BeamSection r={r} />}
      <LoadLines lines={r.loadLines} title={slab ? "Unfactored loads, per foot of width" : "Unfactored loads"} />
      <LoadPath received={received} connections={connections} />
      <LoadingDiagram
        g={g}
        loads={LOAD_TYPES.flatMap((t) => r.analysis.byType[t]?.loads ?? [])}
        reactions={r.reactions.map((x) => `R = ${fmt(x.maxDown / 1000, 2)} kip${slab ? "/ft" : ""}`)}
      />
      <SectionHead title="Analysis" />
      <ResultDiagrams g={g} d={r.diagrams} kip />
      <CalcRows calc={r.calc} />
      <ReactionTable reactions={r.reactions} />
      <Close r={r} />
    </Frame>
  );
}

/** design interaction diagram: φP_n over φM_n about each axis, with every combination's P_u and M_c */
function InteractionDiagram({ r }: { r: ConcreteColumnResult }) {
  const same = r.input.b === r.input.h && r.input.bars.nb === r.input.bars.nh;
  const axes = (same ? ["x"] : ["x", "y"]) as Array<"x" | "y">;
  // the moments about both axes, on the one curve where the section is the same about them
  const pts = r.rows.flatMap((q) =>
    (["x", "y"] as const).map((a) => ({ a: same ? ("x" as const) : a, M: q[a].Mc / 12000, P: q.Pu / 1000 })),
  );
  const curves = axes.map((a) => ({ a, pts: r.curve[a] }));
  const Mx = 1.1 * Math.max(...curves.flatMap((c) => c.pts.map((p) => p[0])), ...pts.map((p) => p.M));
  const P1 = 1.08 * Math.max(...curves.flatMap((c) => c.pts.map((p) => p[1])));
  const P0 = Math.min(...curves.flatMap((c) => c.pts.map((p) => p[1])));
  const [L, R, T, B] = [70, 330, 12, 212];
  const X = (v: number) => L + (v / Mx) * (R - L);
  const Y = (v: number) => B - ((v - P0) / (P1 - P0)) * (B - T);
  const color = { x: DC.shear, y: DC.moment };
  const step = (span: number) => {
    const s = 10 ** Math.floor(Math.log10(span / 4));
    return [1, 2, 5, 10].map((k) => k * s).find((v) => span / v <= 5)!;
  };
  const ticks = (a: number, b: number) => {
    const s = step(b - a);
    const out: number[] = [];
    for (let v = Math.ceil(a / s) * s; v <= b + 1e-9; v += s) out.push(v);
    return out;
  };
  return (
    <Figure title="Interaction diagram — design strength and factored loads" height={B + 34}>
      <rect x={L} y={T} width={R - L} height={B - T} fill="#f8fafc" />
      {ticks(P0, P1).map((v) => (
        <g key={`p${v}`}>
          <line x1={L} x2={R} y1={Y(v)} y2={Y(v)} stroke="#cbd5e1" strokeWidth={LW.hatch} />
          <text x={L - 5} y={Y(v) + 2.4} textAnchor="end" style={TS}>
            {fmt(v, 0)}
          </text>
        </g>
      ))}
      {ticks(0, Mx).map((v) => (
        <g key={`m${v}`}>
          <line x1={X(v)} x2={X(v)} y1={T} y2={B} stroke="#cbd5e1" strokeWidth={LW.hatch} />
          <text x={X(v)} y={B + 10} textAnchor="middle" style={TS}>
            {fmt(v, Mx < 10 ? 1 : 0)}
          </text>
        </g>
      ))}
      <line x1={L} x2={R} y1={Y(0)} y2={Y(0)} stroke={INK} strokeWidth={LW.object} />
      <line x1={L} x2={L} y1={T} y2={B} stroke={INK} strokeWidth={LW.object} />
      {curves.map((c) => {
        const line = c.pts.map((p) => `${X(p[0])},${Y(p[1])}`).join(" ");
        return (
          <g key={c.a}>
            <polygon points={`${line} ${L},${Y(P0)}`} fill={color[c.a]} fillOpacity={0.08} />
            <polyline points={line} fill="none" stroke={color[c.a]} strokeWidth={1.6} strokeLinejoin="round" />
          </g>
        );
      })}
      {pts.map((p, i) => (
        <circle key={i} cx={X(p.M)} cy={Y(p.P)} r={2.4} fill={DC.axial} stroke="#fff" strokeWidth={0.7} />
      ))}
      <text x={(L + R) / 2} y={B + 24} textAnchor="middle" style={TS}>
        φMn, Mc (kip-ft)
      </text>
      <text
        x={L - 34}
        y={(T + B) / 2}
        textAnchor="middle"
        transform={`rotate(-90 ${L - 34} ${(T + B) / 2})`}
        style={TS}
      >
        φPn, Pu (kip)
      </text>
      {curves.map((c, k) => (
        <g key={`k${c.a}`}>
          <line
            x1={R + 14}
            x2={R + 30}
            y1={T + 14 + 14 * k}
            y2={T + 14 + 14 * k}
            stroke={color[c.a]}
            strokeWidth={1.6}
          />
          <text x={R + 35} y={T + 16.5 + 14 * k} style={TS}>
            {same ? "Design strength, both axes" : `Design strength about ${c.a}`}
          </text>
        </g>
      ))}
      <circle cx={R + 22} cy={T + 14 + 14 * curves.length} r={2.4} fill={DC.axial} />
      <text x={R + 35} y={T + 16.5 + 14 * curves.length} style={TS}>
        Factored combinations
      </text>
      <line x1={FIG_W} x2={FIG_W} y1={T} y2={T} />
    </Figure>
  );
}

function ColumnSection({ r }: { r: ConcreteColumnResult }) {
  const i = r.input;
  const t = bar(i.ties.size).d;
  const d = bar(i.bars.size).d;
  const e = i.cover + t + d / 2;
  const bars: Array<{ x: number; y: number; d: number }> = [];
  for (let a = 0; a < i.bars.nb; a++)
    for (let c = 0; c < i.bars.nh; c++)
      if (a === 0 || c === 0 || a === i.bars.nb - 1 || c === i.bars.nh - 1)
        bars.push({ x: e + ((i.b - 2 * e) * a) / (i.bars.nb - 1), y: e + ((i.h - 2 * e) * c) / (i.bars.nh - 1), d });
  return (
    <Section
      title="Cross-section"
      b={i.b}
      h={i.h}
      cover={i.cover}
      tie={t}
      bars={bars}
      notes={[
        { x: i.b - e, y: e, text: `(${r.count}) ${i.bars.size} vertical` },
        {
          x: i.b - i.cover - t / 2,
          y: i.h * 0.62,
          text: `${i.ties.size} ties @ ${inch(i.ties.spacing)} o.c., ${inch(i.cover)} clear`,
        },
      ]}
    />
  );
}

export function ConcreteColumnSheet({ m, r, index, total, received, connections }: Props<ConcreteColumnResult>) {
  return (
    <Frame m={m} r={r} title={r.sheetTitle} subtitle={title(r, index, total)}>
      <DesignBasis m={m} material={<>{r.material}</>} combos={<>{r.combos}</>} />
      <ColumnSection r={r} />
      <LoadLines lines={r.loadLines} />
      <LoadPath received={received} connections={connections} />
      <SectionHead title="Analysis results per combination" />
      <DataTable
        head={[
          "Combination",
          "P_u (kip)",
          "δ_x",
          "M_cx (kip-ft)",
          "φM_nx (kip-ft)",
          "δ_y",
          "M_cy (kip-ft)",
          "φM_ny (kip-ft)",
          "D/C",
        ].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.rows.map((q) => [
          r.input.joints && q.both ? `${q.combo.label}, joint moments` : q.combo.label,
          f2(q.Pu / 1000),
          f2(q.x.delta),
          f2(q.x.Mc / 12000),
          f2(q.x.phiMn / 12000),
          f2(q.y.delta),
          f2(q.y.Mc / 12000),
          f2(q.y.phiMn / 12000),
          f3(q.ratio),
        ])}
      />
      <InteractionDiagram r={r} />
      <CalcRows calc={r.calc} />
      <Close r={r} />
    </Frame>
  );
}
