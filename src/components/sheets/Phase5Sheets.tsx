/**
 * Phase 5 member sheets — cantilever retaining walls and deck guard posts — in the
 * Tedds-style layout of the other sheets.
 */

import { RetainingRebar } from "../report/rebarDiagrams";
import { Dim, Figure, Grade, INK, LW, TS } from "../report/drafting";
import type React from "react";
import type { CfsWallResult } from "@/engine/members/cfsWall";
import type { PurlinResult } from "@/engine/members/purlin";
import type { CfsOpeningResult, OpeningSpanResult } from "@/engine/members/cfsOpening";
import type { HandCalcResult } from "@/engine/members/handCalc";
import { useContext } from "react";
import type { GuardPostResult } from "@/engine/members/guardPost";
import type { RetainingWallResult } from "@/engine/members/retainingWall";
import { B, DataTable, RefsContext, SectionHead, SubHead, TR, VerifyRow } from "../report/primitives";
import { DesignBasis, f0, f1, f2, f3, rich } from "./common";
import { AssumptionRows, ChecksSummary, FinalSummary, LimitationNotes, LoadLines, MemberResult } from "./blocks";
import { Frame, LoadPath, verifyText } from "./Phase3Sheets";
import { WallDiagrams } from "./Phase4Sheets";
import type { SheetMeta } from "./common";

interface SheetProps<R> {
  m: SheetMeta;
  r: R;
  index: number;
  total: number;
  received: string[];
  connections?: string[];
}

const txt: React.CSSProperties = { fontFamily: "Arial, Helvetica, sans-serif", fontSize: 8, fill: "black" };
const line = { stroke: "black", fill: "none", strokeWidth: 1 } as const;

/** Section through the wall: stem, footing, retained soil, grades, earth pressure, dimensions. */
function RetainingSection({ r }: { r: RetainingWallResult }) {
  const w = r.input;
  const { B: Bw, ts, hf } = r.geo;
  const totalH = w.stem.height + hf;
  const sc = Math.min(210 / Bw, 190 / totalH);
  const x0 = 70;
  const yb = 14 + totalH * sc;
  const X = (x: number) => x0 + x * sc;
  const Y = (y: number) => yb - y * sc;
  const toe = w.footing.toe;
  const yTop = hf + w.stem.height;
  const yGrade = hf + w.Hr;
  const yToe = hf + w.soil.toeCover;
  const back = X(Bw) + 30;
  const pw = 40;
  return (
    <Figure title="Geometry" height={yb + 40}>
      {/* retained soil behind the stem */}
      <rect x={X(toe + ts)} y={Y(yGrade)} width={back - X(toe + ts)} height={Y(hf) - Y(yGrade)} fill="url(#h-earth)" />
      <rect x={X(Bw)} y={Y(hf)} width={back - X(Bw)} height={Y(0) - Y(hf)} fill="url(#h-earth)" />
      <line x1={X(toe + ts)} y1={Y(yGrade)} x2={back} y2={Y(yGrade)} stroke={INK} strokeWidth={LW.object} />
      {w.soil.toeCover > 0 ? <Grade x1={X(0) - 30} x2={X(toe)} y={Y(yToe)} depth={6} /> : null}
      <polygon
        points={`${X(0)},${Y(0)} ${X(Bw)},${Y(0)} ${X(Bw)},${Y(hf)} ${X(toe + ts)},${Y(hf)} ${X(toe + ts)},${Y(yTop)} ${X(toe)},${Y(yTop)} ${X(toe)},${Y(hf)} ${X(0)},${Y(hf)}`}
        fill={w.stem.material === "cmu" ? "url(#h-conc)" : "url(#h-conc)"}
        stroke={INK}
        strokeWidth={LW.object}
      />
      {w.stem.material === "cmu" ? (
        <rect
          x={X(toe)}
          y={Y(yTop)}
          width={ts * sc}
          height={(yTop - hf) * sc}
          fill="url(#h-cmu)"
          stroke={INK}
          strokeWidth={LW.object}
        />
      ) : null}
      {/* earth pressure on the vertical plane through the heel */}
      <polygon
        points={`${back + 8},${Y(yGrade)} ${back + 8},${Y(0)} ${back + 8 + pw},${Y(0)}`}
        fill="#fff"
        stroke={INK}
        strokeWidth={LW.thin}
      />
      {Array.from({ length: 5 }, (_, k) => {
        const y = Y(yGrade) + ((k + 1) / 6) * (Y(0) - Y(yGrade));
        const len = (pw * (k + 1)) / 6;
        return (
          <line
            key={k}
            x1={back + 8 + len}
            y1={y}
            x2={back + 9}
            y2={y}
            stroke={INK}
            strokeWidth={LW.hatch}
            markerEnd="url(#ah)"
          />
        );
      })}
      <text x={back + 10 + pw} y={Y(0) - 2} style={TS}>
        {f0(w.soil.efp)} pcf
      </text>
      {w.soil.surcharge ? (
        <text x={back + 10} y={Y(yGrade) - 4} style={TS}>
          q = {f0(w.soil.surcharge)} psf
        </text>
      ) : null}
      <Dim a={X(0)} b={X(toe)} at={yb + 12} from={yb} label={`${f2(toe)} ft`} />
      <Dim a={X(toe)} b={X(toe + ts)} at={yb + 12} from={yb} label={`${f1(w.stem.t)}"`} />
      <Dim a={X(toe + ts)} b={X(Bw)} at={yb + 12} from={yb} label={`${f2(w.footing.heel)} ft`} />
      <Dim a={X(0)} b={X(Bw)} at={yb + 26} from={yb} label={`B = ${f2(Bw)} ft`} />
      <Dim a={Y(hf)} b={yb} at={X(0) - 12} from={X(0)} label={`${f0(w.footing.h)}"`} vertical side={-1} />
      <Dim a={Y(yTop)} b={Y(hf)} at={X(0) - 12} from={X(toe)} label={`${f2(w.stem.height)} ft`} vertical side={-1} />
      <Dim a={Y(yGrade)} b={Y(hf)} at={X(toe + ts) + 12} from={X(toe + ts)} label={`H_r = ${f2(w.Hr)} ft`} vertical />
    </Figure>
  );
}

export function RetainingWallSheet({ m, r, index, total, received, connections }: SheetProps<RetainingWallResult>) {
  const w = r.input;
  const f = w.footing;
  const s = w.soil;
  const st = r.stem;
  const cmu = w.stem.material === "cmu";
  const tg = r.footing.toe;
  const hg = r.footing.heel;
  return (
    <Frame
      m={m}
      r={r}
      title={`Cantilever retaining wall (${m.cycle.building} §1807.2, ${m.cycle.aci318}${cmu ? `, ${m.cycle.tms402}` : ""})`}
      subtitle={
        <>
          Stability, soil bearing, stem and footing design per foot of wall — member {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={
          <>
            {m.cycle.building} §1610, §1806, §1807.2; {m.cycle.aci318} Ch. 7, 22, 24, 25
            {cmu ? `; ${m.cycle.tms402} Ch. 8` : ""}
          </>
        }
        tables={["ibc-1806.2", ...(cmu ? ["tms602-2", "tms402-8.3"] : [])]}
        combos={
          <>
            Stability: nominal loads with 0.7E (IBC 1807.2.3); bearing {m.cycle.asce7} §2.4 with 1.0H; concrete §2.3
            with 1.6H
          </>
        }
      />
      <SectionHead title="Geometry" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      <RetainingSection r={r} />
      <RetainingRebar
        B={r.geo.B}
        hf={r.geo.hf * 12}
        toe={w.footing.toe}
        ts={r.geo.ts * 12}
        stemH={w.stem.height}
        stem={{ ...w.stem.vertical, cover: w.stem.material === "cmu" ? 0 : (w.stem.concrete?.cover ?? 2) }}
        footing={w.footing}
      />
      <TR
        desc="Wall"
        expr={
          <>
            Retained height H<sub>r</sub> = {f2(w.Hr)} ft; stem {f2(w.stem.height)} ft × {f3(w.stem.t)} in{" "}
            {cmu ? "CMU, fully grouted" : "concrete"}; footing B = {f2(r.geo.B)} ft × h<sub>f</sub> = {f1(f.h)} in; toe{" "}
            {f2(f.toe)} ft; heel {f2(f.heel)} ft; soil over the toe {f2(s.toeCover)} ft
          </>
        }
      />
      <TR
        desc="Pressure height"
        expr={
          <>
            H<sub>t</sub> = H<sub>r</sub> + h<sub>f</sub> = {f2(w.Hr)} + {f3(r.geo.hf)} = {f3(r.geo.Ht)} ft (vertical
            plane through the heel)
          </>
        }
      />
      <SectionHead title="Soil" />
      <TR
        desc="Backfill"
        expr={
          <>
            γ = {f0(s.gamma)} pcf; active equivalent fluid {f0(s.efp)} pcf ({s.efpSource}); K<sub>a</sub> = efp / γ ={" "}
            {f3(r.geo.Ka)}; drained — no hydrostatic pressure
          </>
        }
      />
      <TR
        desc="Foundation soil"
        expr={
          <>
            q<sub>a</sub> = {f0(s.qa)} psf ({s.qaSource});{" "}
            {s.friction !== undefined ? <>μ = {f2(s.friction)}</> : <>cohesion {f0(s.cohesion ?? 0)} psf ≤ ½ D</>};
            lateral bearing {f0(s.passive)} psf/ft ({s.soilSource})
          </>
        }
      />
      {s.seismic && s.seismic.k > 0 ? (
        <TR
          desc="Seismic increment"
          expr={
            <>
              {f1(s.seismic.k)}H psf, {s.seismic.shape === "uniform" ? "uniform" : "inverted triangle"} (geotechnical
              report, IBC 1803.5.12)
            </>
          }
        />
      ) : null}
      <LoadPath received={received} connections={connections} />
      <LoadLines lines={r.loadLines} title="Loads per foot of wall" />
      <DataTable
        caption="Vertical loads (per foot, arms from the toe)"
        head={["Item", "Type", "W (lb/ft)", "x (ft)", "W x (lb-ft/ft)", "Resists sliding / OT"]}
        align={["left", "left", "right", "right", "right", "left"]}
        small
        rows={r.vertical.map((v) => [v.label, v.type, f0(v.W), f3(v.x), f0(v.W * v.x), v.resists ? "yes" : "no"])}
      />
      <DataTable
        caption="Lateral loads (per foot, on the plane through the heel)"
        head={["Item", "Expression", "P (lb/ft)", "y (ft)", "P y (lb-ft/ft)"]}
        align={["left", "left", "right", "right", "right"]}
        small
        rows={r.lateral.map((l) => [l.label, rich(l.expr), f0(l.P), f3(l.y), f0(l.P * l.y)])}
      />
      <SectionHead title="Stability (IBC 1807.2.3)" />
      <TR
        desc="Passive on the toe"
        expr={
          <>
            P<sub>p</sub> = ½ × {f0(s.passive)} × ({f3(r.passive.dp)}² − {f3(r.passive.dn)}²) = {f0(r.passive.Pp)} lb/ft
            (top {f2(r.passive.dn)} ft ignored)
          </>
        }
      />
      <DataTable
        caption="Sliding and overturning about the toe"
        head={[
          "Case",
          "H (lb/ft)",
          "ΣW_r (lb/ft)",
          "Friction (lb/ft)",
          "R (lb/ft)",
          "FS sliding",
          "M_o (lb-ft/ft)",
          "M_r (lb-ft/ft)",
          "FS OT",
          "FS req.",
        ].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.stability.map((x) => [
          x.label,
          f0(x.H),
          f0(x.Wr),
          f0(x.friction),
          f0(x.R),
          f2(x.FSs),
          f0(x.Mo),
          f0(x.Mr),
          f2(x.FSo),
          f1(x.FSreq),
        ])}
      />
      {r.stability.map((x, i) => (
        <TR
          key={i}
          desc={i === 0 ? "Factors of safety" : undefined}
          expr={
            <>
              {x.label}: FS<sub>sliding</sub> = R / H = {f0(x.R)} / {f0(x.H)} = {f2(x.FSs)}; FS<sub>OT</sub> = M
              <sub>r</sub> / M<sub>o</sub> = {f0(x.Mr)} / {f0(x.Mo)} = {f2(x.FSo)} ≥ {f1(x.FSreq)}
            </>
          }
          pass={x.FSs >= x.FSreq && x.FSo >= x.FSreq}
        />
      ))}
      <SectionHead title="Soil bearing" />
      <DataTable
        caption="Bearing per ASD combination (1.0H)"
        head={["Combination", "P (lb/ft)", "x̄ (ft)", "e (ft)", "q_max (psf)", "q_min (psf)", "q / q_a"].map((h) =>
          rich(h),
        )}
        align={["left", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.bearing.map((x) => [
          x.combo.label,
          f0(x.P),
          f3(x.xbar),
          f3(x.e),
          Number.isFinite(x.qmax) ? f0(x.qmax) : "overturns",
          f0(x.qmin),
          Number.isFinite(x.ratio) ? f3(x.ratio) : "—",
        ])}
      />
      <TR
        desc="Governing"
        expr={
          <>
            x̄ = (ΣW x − M<sub>o</sub>) / ΣW = {f3(r.bearingGov.xbar)} ft; e = B/2 − x̄ = {f3(r.bearingGov.e)} ft{" "}
            {Math.abs(r.bearingGov.e) <= r.geo.B / 6 ? "≤" : ">"} B/6 = {f3(r.geo.B / 6)} ft; q<sub>max</sub> ={" "}
            {Number.isFinite(r.bearingGov.qmax) ? f0(r.bearingGov.qmax) : "∞"} psf ≤ {f0(s.qa)} psf (
            {r.bearingGov.combo.label})
          </>
        }
        pass={r.bearingGov.ratio <= 1}
      />
      <SectionHead title={`Stem — ${cmu ? "TMS 402 ASD" : "ACI 318 strength design"}, cantilever from the footing`} />
      <TR desc="Stem" expr={<>{st.callout}</>} />
      <WallDiagrams d={st.diagram} unitM="lb-in/ft" />
      <TR
        desc="Flexure"
        expr={
          <>
            {rich(cmu ? "M" : "M_u")} = {f0(Math.abs(st.flex.M))} lb-in/ft at x = {f2(st.flex.x)} ft with P ={" "}
            {f0(st.flex.P)} lb/ft ≤ {rich(cmu ? "M_c" : "φM_n")} = {f0(st.flex.Mc)} lb-in/ft ({st.flex.combo.label})
          </>
        }
        pass={st.flex.ratio <= 1}
      />
      <TR
        desc="Shear"
        expr={
          <>
            V = {f0(st.shear.V)} lb/ft ≤ {f0(st.shear.cap)} lb/ft ({st.shear.combo.label})
          </>
        }
        pass={st.shear.ratio <= 1}
      />
      <TR desc="Stem detail" expr={<>Full stem calculation: see the stem rows in the checks summary below.</>} />
      <SectionHead title="Footing (ACI 318 strength design, 1.6H)" />
      <TR
        desc="Reinforcement"
        expr={
          <>
            Bottom {f.bottom.size} @ {f0(f.bottom.spacing)} in = {f3(r.footing.AsBot)} in²/ft, d = {f2(tg.dBot)} in; top{" "}
            {f.top.size} @ {f0(f.top.spacing)} in = {f3(r.footing.AsTop)} in²/ft, d = {f2(tg.dTop)} in; both full width;
            f'<sub>c</sub> = {f0(f.fc)} psi; f<sub>y</sub> = {f0(f.fy)} psi
          </>
        }
      />
      <DataTable
        caption="Footing actions per strength combination (moments per foot; toe + = bottom tension, heel − = top tension)"
        head={[
          "Combination",
          "P_u (lb/ft)",
          "x̄ (ft)",
          "M_u toe (lb-in)",
          "V_u toe (lb)",
          "M_u heel (lb-in)",
          "V_u heel (lb)",
        ].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.footing.rows.map((x) => [
          x.combo.label,
          f0(x.Pu),
          f3(x.xbar),
          f0(x.MuToe),
          f0(x.VuToe),
          f0(x.MuHeel),
          f0(x.VuHeel),
        ])}
      />
      <SubHead title="Toe — cantilever from the front face of the stem" />
      {f.toe > 0 ? (
        <>
          <TR
            desc="Flexure"
            expr={
              <>
                M<sub>u</sub> = ∫ (q<sub>u</sub> − w<sub>u</sub>)(x<sub>f</sub> − x) dx = {f0(tg.MuPos.Mu)} lb-in/ft ≤
                φM
                <sub>n</sub> = {f0(tg.phiMnBot)} lb-in/ft (bottom bars, {tg.MuPos.combo})
              </>
            }
            pass={tg.MuPos.Mu <= tg.phiMnBot}
          />
          <TR
            desc="Shear at d"
            expr={
              <>
                V<sub>u</sub> = {f0(tg.Vu.Vu)} lb/ft ≤ φV<sub>c</sub> = {f0(tg.phiVc)} lb/ft ({tg.Vu.combo})
              </>
            }
            pass={tg.Vu.Vu <= tg.phiVc}
          />
        </>
      ) : (
        <TR desc="Toe" expr={<>No toe</>} />
      )}
      <SubHead title="Heel — cantilever from the back face of the stem" />
      <TR
        desc="Flexure"
        expr={
          <>
            M<sub>u</sub> = ∫ (w<sub>u</sub> − q<sub>u</sub>)(x − x<sub>b</sub>) dx = {f0(-hg.MuNeg.Mu)} lb-in/ft ≤ φM
            <sub>n</sub> = {f0(hg.phiMnTop)} lb-in/ft (top bars, {hg.MuNeg.combo})
          </>
        }
        pass={-hg.MuNeg.Mu <= hg.phiMnTop}
      />
      <TR
        desc="Shear at the face"
        expr={
          <>
            V<sub>u</sub> = {f0(hg.Vu.Vu)} lb/ft ≤ φV<sub>c</sub> = {f0(hg.phiVc)} lb/ft ({hg.Vu.combo})
          </>
        }
        pass={hg.Vu.Vu <= hg.phiVc}
      />
      <SubHead title="Minimum reinforcement and development" />
      <TR
        desc="A_s,min"
        expr={
          <>
            0.0018 × 12 × {f1(f.h)} = {f3(r.footing.AsMin)} in²/ft ≤ bottom {f3(r.footing.AsBot)}, top{" "}
            {f3(r.footing.AsTop)} in²/ft (7.6.1.1)
          </>
        }
        pass={r.footing.AsMin <= Math.min(r.footing.AsBot, r.footing.AsTop)}
      />
      <TR
        desc="Longitudinal"
        expr={
          <>
            ({f.longitudinal.count}) {f.longitudinal.size} = {f3(r.longitudinal.As)} in² ≥ 0.0018 × {f1(r.geo.B * 12)} ×{" "}
            {f1(f.h)} = {f3(r.longitudinal.req)} in²; spacing {f1(r.longitudinal.spacing)} in ≤{" "}
            {f1(r.longitudinal.maxSpacing)} in (24.4.3)
          </>
        }
        pass={r.longitudinal.As >= r.longitudinal.req && r.longitudinal.spacing <= r.longitudinal.maxSpacing}
      />
      <TR
        desc="Stem dowels"
        expr={
          <>
            {r.dowel.size} standard hook: ℓ<sub>dh</sub> = f<sub>y</sub> ψ<sub>e</sub> ψ<sub>r</sub> ψ<sub>o</sub> ψ
            <sub>c</sub> / (55 √f'<sub>c</sub>) d<sub>b</sub>
            <sup>1.5</sup> ≥ max(8d<sub>b</sub>, 6 in) = {f2(r.dowel.ldh)} in (ψ<sub>r</sub> {f2(r.dowel.psi.r)}, ψ
            <sub>c</sub> {f3(r.dowel.psi.c)}) ≤ h<sub>f</sub> − cover − d<sub>b,bot</sub> = {f2(r.dowel.avail)} in
            (25.4.3)
          </>
        }
        pass={r.dowel.ldh <= r.dowel.avail}
      />
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Retaining wall", r.callout],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Stability", r.stability.map((x) => `${x.label}: FS sliding ${f2(x.FSs)}, OT ${f2(x.FSo)}`).join("; ")],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          "Level backfill and a vertical back face are assumed; sloping backfill, shear keys, counterforts and hydrostatic pressure are not covered.",
          "Global (slope) stability, settlement and frost depth are geotechnical items.",
          "Backfill compaction, drainage and waterproofing are specified on the drawings.",
        ]}
      />
    </Frame>
  );
}

export function GuardPostSheet({ m, r, index, total }: SheetProps<GuardPostResult>) {
  const g = r.input;
  const fct = r.factors;
  return (
    <Frame
      m={m}
      r={r}
      title={`Deck guard post (ANSI/AWC ${m.cycle.nds}, ${m.cycle.aisc360})`}
      subtitle={
        <>
          Guard post bolted to the rim — member {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={
          <>
            ANSI/AWC {m.cycle.nds} Ch. 3, 4, 12; {m.cycle.aisc360} Ch. J3 (bolt tension, Table J3.2)
          </>
        }
        combos={<>L only, C_D = 1.0</>}
      />
      <SectionHead title="Post and attachment" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      <TR
        desc="Post"
        expr={
          <>
            {g.post.size} {g.post.species} {g.post.grade} ({r.tableLabel}): b = {f2(r.section.b)} in; d ={" "}
            {f2(r.section.d)} in; S = {f3(r.section.S)} in³; A = {f2(r.section.A)} in²
          </>
        }
      />
      <TR
        desc="Geometry"
        expr={
          <>
            Guard height {f1(g.guardHeight)} in; deck surface to the top bolt {f2(g.topBolt)} in; bolt spacing s ={" "}
            {f2(g.s)} in; H<sub>1</sub> = {f1(g.guardHeight)} + {f2(g.topBolt)} = {f2(r.H1)} in
          </>
        }
      />
      <LoadLines lines={r.loadLines} title="Guard load" />
      <SectionHead title="Forces (rotation about the lower bolt)" />
      <TR
        desc="Moment"
        expr={
          <>
            M = P H<sub>1</sub> = {f0(r.P)} × {f2(r.H1)} = {f0(r.M)} lb-in at the top bolt
          </>
        }
      />
      <TR
        desc="Top-bolt tension"
        expr={
          <>
            T = P (H<sub>1</sub> + s) / s = {f0(r.P)} × ({f2(r.H1)} + {f2(g.s)}) / {f2(g.s)} = {f0(r.T)} lb
          </>
        }
      />
      <TR
        desc="Shear"
        expr={
          <>
            V = max(P, P H<sub>1</sub> / s) = {f0(r.V)} lb
          </>
        }
      />
      <SectionHead title="Adjustment factors" />
      <TR
        desc="Factors"
        expr={
          <>
            C<sub>D</sub> = {f2(fct.CD)}; C<sub>M</sub> = {f2(fct.CMb)} (F<sub>b</sub>), {f2(fct.CMv)} (F<sub>v</sub>),{" "}
            {f2(fct.CMp)} (F<sub>c⊥</sub>); C<sub>F</sub> = {f2(fct.CF)}; C<sub>i</sub> = {f2(fct.Ci)}; C<sub>L</sub> =
            1.00; C<sub>b</sub> = {f3(fct.Cb)}
          </>
        }
      />
      <SectionHead title="Checks" />
      <TR
        desc="Bending"
        expr={
          <>
            f<sub>b</sub> = M / S = {f0(r.Fb.fb)} psi ≤ F'<sub>b</sub> = {f0(r.Fb.ref)} × C<sub>D</sub> C<sub>M</sub> C
            <sub>F</sub> C<sub>i</sub> = {f0(r.Fb.prime)} psi
          </>
        }
        pass={r.Fb.fb <= r.Fb.prime}
      />
      <TR
        desc="Shear"
        expr={
          <>
            f<sub>v</sub> = 1.5 V / A = {f0(r.Fv.fv)} psi ≤ F'<sub>v</sub> = {f0(r.Fv.prime)} psi
          </>
        }
        pass={r.Fv.fv <= r.Fv.prime}
      />
      <TR
        desc="Washer bearing"
        expr={
          <>
            {f2(g.washer)} in square plate washer, A<sub>w</sub> = {f3(r.Fp.Aw)} in²; f<sub>c⊥</sub> = T / A<sub>w</sub>{" "}
            = {f0(r.Fp.fp)} psi ≤ F'<sub>c⊥</sub> = {f0(r.Fp.ref)} × C<sub>M</sub> C<sub>b</sub> = {f0(r.Fp.prime)} psi
          </>
        }
        pass={r.Fp.fp <= r.Fp.prime}
      />
      <TR
        desc="Bolt tension"
        expr={
          <>
            R<sub>n</sub>/Ω = 0.75 F<sub>u</sub> A<sub>b</sub> / 2.00 = 0.75 × {f0(g.bolt.Fu)} × {f3(r.bolt.Ab)} / 2.00
            = {f0(r.bolt.allow)} lb ≥ T = {f0(r.T)} lb
          </>
        }
        pass={r.T <= r.bolt.allow}
      />
      <TR
        desc="Tension device"
        expr={
          <>
            {g.device.model}: {f0(g.device.capacity)} lb ({g.device.source}) ≥ T = {f0(r.T)} lb
          </>
        }
        pass={r.T <= g.device.capacity}
      />
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Guard post", r.callout],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          "The tension device connects the top bolt to a deck joist or blocking; the joist / blocking and its fasteners are part of the device installation.",
          "Rails, balusters and infill (50 lb on 1 ft², IRC Table R301.5) are not checked here.",
        ]}
      />
    </Frame>
  );
}

export function CfsWallSheet({ m, r, index, total, received, connections }: SheetProps<CfsWallResult>) {
  const w = r.input;
  const s = r.section;
  return (
    <Frame
      m={m}
      r={r}
      title={`Cold-formed steel stud wall (AISI S100, ${m.cycle.asce7} ASD)`}
      subtitle={
        <>
          Studs from the manufacturer / SSMA load table, axial + wind — member {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={<>AISI S100-16 §H1.2 (combined), AISI S240; allowable strengths from the stud load table</>}
        combos={<>{m.cycle.asce7} §2.4 (ASD)</>}
      />
      <SectionHead title="Stud" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      <TR
        desc="Section"
        expr={
          <>
            {w.designation}: web D = {f3(s.D)} in; flange B = {f3(s.B)} in; lip d = {f3(s.d)} in; design thickness t ={" "}
            {s.t.toFixed(4)} in (SSMA, {s.mils} mil); F<sub>y</sub> = {f0(w.Fy / 1000)} ksi; E = 29,500 ksi
          </>
        }
      />
      <TR
        desc="Gross properties"
        expr={
          <>
            A = {f3(s.A)} in²; I<sub>x</sub> = {f3(r.Ix)} in⁴{" "}
            {w.IxTable ? "(load table)" : "(linear method, inside radius 1.5t)"}
          </>
        }
      />
      <TR
        desc="Wall"
        expr={
          <>
            Height H = {f2(w.height)} ft; spacing s = {f0(w.spacing)} in o.c.; K = {f2(w.K)}
          </>
        }
      />
      <SectionHead title="Allowable strengths (load table)" />
      <TR
        desc="Table values"
        expr={
          <>
            P<sub>a</sub> = {f0(w.table.Pa)} lb ({w.table.source}); M<sub>a</sub> = {f0(r.Ma)} lb-in (
            {w.table.Ma ? w.table.source : "AISI S100, computed"}); V<sub>a</sub> = {f0(r.Va)} lb (
            {w.table.Va ? w.table.source : "AISI S100 G2.1, computed"})
            {w.table.Pwc ? `; web crippling ${f0(w.table.Pwc)} lb` : ""}
          </>
        }
      />
      {w.table.Ma === undefined || w.table.Va === undefined
        ? (() => {
            const c = r.computed;
            const d = c.dist;
            return (
              <>
                <SectionHead title="Section strength — AISI S100-16 (computed)" />
                <TR
                  desc="Gross"
                  expr={
                    <>
                      A = {f3(c.props.A)} in²; I<sub>x</sub> = {f3(c.props.Ix)} in⁴; S<sub>x</sub> = {f3(c.props.Sx)}{" "}
                      in³; J = {c.props.J.toExponential(3)} in⁴; C<sub>w</sub> = {f3(c.props.Cw)} in⁶; x<sub>o</sub> ={" "}
                      {f3(c.props.xo)} in
                    </>
                  }
                />
                {c.local.lines.map((t, i) => (
                  <TR key={`ew${i}`} desc={i ? "" : "Effective width (App. 1)"} expr={<>{rich(t)}</>} />
                ))}
                <TR
                  desc="Local (F2.3.1)"
                  expr={
                    <>
                      S<sub>e</sub> = {f3(c.Sxe)} in³ at f = {f2(c.local.f)} ksi; M<sub>a</sub> = S<sub>e</sub>F
                      <sub>y</sub>
                      /1.67 = {f0(c.Ma)} lb-in
                    </>
                  }
                />
                {d ? (
                  <TR
                    desc="Distortional (F4.1)"
                    expr={
                      <>
                        L<sub>cr</sub> = {f1(d.Lcr)} in, k<sub>φ</sub> = 0; F<sub>crd</sub> = {f2(d.Fcrd)} ksi; M
                        <sub>crd</sub> = S<sub>f</sub>F<sub>crd</sub> = {f2(d.Mcrd)} kip-in; λ<sub>d</sub> = {f3(d.ld)};
                        M<sub>ad</sub> = M<sub>nd</sub>/1.67 = {f0(c.Mad ?? 0)} lb-in
                      </>
                    }
                  />
                ) : null}
                <TR
                  desc="Shear (G2.1)"
                  expr={
                    <>
                      h/t = {f1(c.shear.ht)}; F<sub>v</sub> = {f2(c.shear.Fv)} ksi; V<sub>a</sub> = F<sub>v</sub> h t
                      /1.60 = {f0(c.Va)} lb; I<sub>xe</sub> = {f3(c.Ixe)} in⁴ at M<sub>a</sub>
                    </>
                  }
                />
                <VerifyRow>
                  <B>VERIFY</B>: AISI S100-16 provisions entered without the Specification text — confirm against S100
                  or the SSMA / manufacturer table before issue.
                </VerifyRow>
              </>
            );
          })()
        : null}
      <LoadPath received={received} connections={connections} />
      <LoadLines lines={r.loadLines} />
      <TR
        desc="Per stud"
        expr={
          <>
            P<sub>D</sub> = {f0(r.perStud.D)} lb; P<sub>L</sub> = {f0(r.perStud.L)} lb; P<sub>Lr</sub> ={" "}
            {f0(r.perStud.Lr)} lb; P<sub>S</sub> = {f0(r.perStud.S)} lb; w<sub>W</sub> = {f1(r.w)} plf
          </>
        }
      />
      <SectionHead title="Combinations" />
      <TR
        desc="Euler load"
        expr={
          <>
            P<sub>e</sub> = π² E I<sub>x</sub> / (K H)² = {f0(r.Pe)} lb; B<sub>1</sub> = 1 / (1 − 1.6 P / P<sub>e</sub>)
          </>
        }
      />
      <DataTable
        caption="Per ASD combination"
        head={["Combination", "P (lb)", "M (lb-in)", "V (lb)", "B_1", "P/P_a + B_1 M/M_a"].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right", "right"]}
        small
        rows={r.rows.map((x) => [x.combo.label, f0(x.P), f0(x.M), f0(x.V), f3(x.B1), f3(x.ratio)])}
      />
      <TR
        desc="Combined (H1.2)"
        expr={
          <>
            {f0(r.gov.P)} / {f0(w.table.Pa)} + {f3(r.gov.B1)} × {f0(r.gov.M)} / {f0(r.Ma)} = {f3(r.gov.ratio)} ≤ 1.00 (
            {r.gov.combo.label})
          </>
        }
        pass={r.gov.ratio <= 1}
      />
      {w.cantilever && r.cantDefl
        ? (() => {
            const c = w.cantilever;
            const ms = r.rows.reduce((a, b) => ((b.Ms ?? 0) > (a.Ms ?? 0) ? b : a));
            const rt = r.rows.reduce((a, b) => ((b.Rtop ?? 0) > (a.Rtop ?? 0) ? b : a));
            return (
              <>
                <SectionHead title="Parapet — stud cantilevered above the top support" />
                <TR
                  desc="Model"
                  expr={
                    <>
                      Simple span H = {f2(w.height)} ft from the base to the top support (bypass clip) with a cantilever
                      a = {f3(c.length)} ft; parapet pressure {f1(c.W)} psf (strength) on the cantilever; back-span
                      moment w<sub>b</sub>H²/8 with the parapet relief ignored
                    </>
                  }
                />
                <TR
                  desc="Support moment"
                  expr={
                    <>
                      M<sub>s</sub> = w<sub>p</sub> a² / 2 = {f0(ms.Ms ?? 0)} lb-in ({ms.combo.label}) ≤ M<sub>a</sub> ={" "}
                      {f0(r.Ma)} lb-in; D/C = {f3((ms.Ms ?? 0) / r.Ma)}
                    </>
                  }
                  pass={(ms.Ms ?? 0) <= r.Ma}
                />
                <TR
                  desc="Bypass clip reaction"
                  expr={
                    <>
                      R<sub>top</sub> = w<sub>b</sub>H/2 + w<sub>p</sub>a(H + a/2)/H = {f0(rt.Rtop ?? 0)} lb per stud (
                      {rt.combo.label})
                    </>
                  }
                />
                <TR
                  desc="Tip deflection"
                  expr={
                    <>
                      Δ = w a⁴/(8EI) + a M<sub>s</sub> H/(3EI) at {f2(w.deflWindFactor)}W = {f3(r.cantDefl.d)} in ≤ 2a /{" "}
                      {f0(c.deflLimit)} = {f3(r.cantDefl.allow)} in (L = 2a, IBC Table 1604.3)
                    </>
                  }
                  pass={r.cantDefl.d <= r.cantDefl.allow}
                />
              </>
            );
          })()
        : null}
      {w.top && r.top
        ? (() => {
            const tc = w.top;
            const t = r.top;
            const sc = t.screw;
            const label = {
              screwedTrack: "screwed to the track",
              deflectionTrack: "deflection track",
              slipClip: "slip clip",
            }[tc.type];
            return (
              <>
                <SectionHead title={`Stud top connection — ${label}`} />
                <TR
                  desc="Reaction"
                  expr={
                    <>
                      R = {f0(t.R)} lb per stud ({t.combo})
                      {w.cantilever ? " — bypass reaction with the parapet" : " = w H / 2"}
                    </>
                  }
                />
                {tc.type === "deflectionTrack" ? (
                  <TR
                    desc="Track legs"
                    expr={
                      tc.trackPa ? (
                        <>
                          R = {f0(t.R)} lb ≤ {f0(tc.trackPa)} lb ({tc.source ?? "manufacturer / SFIA"}); D/C ={" "}
                          {f3(t.R / tc.trackPa)}
                          {t.R > tc.trackPa ? " — track alone insufficient: slip clip required" : ""}
                        </>
                      ) : (
                        <>Track-leg allowable not entered — not checked (manufacturer table / SFIA method)</>
                      )
                    }
                    pass={tc.trackPa ? t.R <= tc.trackPa : false}
                  />
                ) : null}
                {tc.type === "slipClip" && tc.clip ? (
                  <TR
                    desc="Clip"
                    expr={
                      <>
                        {tc.clip.model}: R = {f0(t.R)} lb ≤ {f0(tc.clip.Pa)} lb ({tc.source ?? "manufacturer"}); D/C ={" "}
                        {f3(t.R / tc.clip.Pa)}
                      </>
                    }
                    pass={t.R <= tc.clip.Pa}
                  />
                ) : null}
                {sc && tc.screws ? (
                  <>
                    <TR
                      desc="Screws (J4.3.1)"
                      expr={
                        <>
                          {tc.screws.size}, d = {f3(sc.d)} in; t₁ = {tc.screws.t1.toFixed(4)} in, t₂ ={" "}
                          {tc.screws.t2.toFixed(4)} in, t₂/t₁ = {f2(sc.ratio)}; tilting 4.2√(t₂³d)F<sub>u2</sub> ={" "}
                          {f3(sc.tilt)} k; bearing 2.7t₁dF<sub>u1</sub> = {f3(sc.b1)} k, 2.7t₂dF<sub>u2</sub> ={" "}
                          {f3(sc.b2)} k
                        </>
                      }
                    />
                    <TR
                      desc="Per screw"
                      expr={
                        <>
                          P<sub>ns</sub> = {f3(sc.Pns)} k
                          {sc.ratio > 1 && sc.ratio < 2.5 ? " (interpolated, 1.0 < t₂/t₁ < 2.5)" : ""}; P<sub>a</sub> =
                          min(P
                          <sub>ns</sub>, P<sub>ss</sub>)/3.0 = {f0(sc.Pa * 1000)} lb ({sc.governs})
                        </>
                      }
                    />
                    <TR
                      desc="Group"
                      expr={
                        <>
                          R = {f0(t.R)} lb ≤ {sc.n} × {f0(sc.Pa * 1000)} = {f0(sc.n * sc.Pa * 1000)} lb; D/C ={" "}
                          {f3(t.R / (sc.n * sc.Pa * 1000))}
                        </>
                      }
                      pass={t.R <= sc.n * sc.Pa * 1000}
                    />
                  </>
                ) : null}
              </>
            );
          })()
        : null}
      {w.W ? (
        <TR
          desc="Deflection"
          expr={
            <>
              Δ = 5 ({f2(w.deflWindFactor)} w<sub>W</sub>) H⁴ / (384 E I<sub>x</sub>) = {f3(r.defl.d)} in ≤ H /{" "}
              {f0(w.deflLimit)} = {f3(r.defl.allow)} in
            </>
          }
          pass={r.defl.d <= r.defl.allow}
        />
      ) : null}
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Studs", r.callout],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          w.table.Ma === undefined || w.table.Va === undefined
            ? "M_a / V_a are computed per AISI S100-16 for a fully braced stud (no LTB) without rotational restraint from the sheathing; P_a is the load table's. HouseCalc adds the second-order amplification."
            : "The section strength (effective width, distortional and global buckling) is the load table's; HouseCalc checks the demands against it and adds the second-order amplification.",
          "Tracks, track-to-structure fasteners, bridging and headers / jambs at openings are detailed per AISI S240 and the manufacturer.",
        ]}
      />
    </Frame>
  );
}

export function PurlinSheet({ m, r, index, total, received, connections }: SheetProps<PurlinResult>) {
  const u = r.input;
  const c = r.computed;
  const p = c.props;
  const tb = u.table;
  const tf = u.roof === "throughFastened";
  const rowLabel = (x: PurlinResult["rows"][number]) => x.combo.label + (x.wind ? ` (W ${x.wind})` : "");
  return (
    <Frame
      m={m}
      r={r}
      title={`Cold-formed steel ${u.shape} purlin (AISI S100-16, ${m.cycle.asce7} ASD)`}
      subtitle={
        <>
          {u.spans.length > 1 ? "Continuous" : "Simple"} span, {tf ? "through-fastened" : "standing-seam"} roof — member{" "}
          {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={<>AISI S100-16 Ch. F (F2, F3, F4), G2, H2, I6.2.1; ASCE 7 Ch. 30 (C&C)</>}
        combos={<>{m.cycle.asce7} §2.4 (ASD)</>}
      />
      <SectionHead title="Purlin" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      <TR
        desc="Section"
        expr={
          <>
            {u.shape === "Z" ? "Lipped Z" : "Lipped C"}: D = {f3(u.D)} in; B = {f3(u.B)} in; lip d = {f3(u.d)} in at{" "}
            {f0(u.theta)}°; t = {u.t.toFixed(4)} in; R = {f3(u.R)} in; F<sub>y</sub> = {f0(u.Fy / 1000)} ksi; E = 29,500
            ksi
          </>
        }
      />
      <TR
        desc="Gross (rounded corners)"
        expr={
          <>
            A = {f3(p.A)} in²; I<sub>x</sub> = {f2(p.Ix)} in⁴; S<sub>x</sub> = {f3(p.Sx)} in³; I<sub>y</sub> ={" "}
            {f3(p.Iy)} in⁴; J = {p.J.toExponential(3)} in⁴; C<sub>w</sub> = {f2(p.Cw)} in⁶
            {tb?.Ix ? `; I_x = ${f2(tb.Ix)} in⁴ (${tb.source})` : ""}
          </>
        }
      />
      <TR
        desc="Layout"
        expr={
          <>
            Spans {u.spans.map((s) => f2(s)).join(" + ")} ft; spacing {f2(u.spacing)} ft; {u.sagRods} sag-rod line(s)
            per span{r.nested.length ? `; nested ${f2(u.lap ?? 0)} ft each side of the interior supports` : ""}
          </>
        }
      />
      <SectionHead title="Section strength — AISI S100-16" />
      {c.local.lines.map((t, i) => (
        <TR key={`ew${i}`} desc={i ? "" : "Effective width (App. 1)"} expr={<>{rich(t)}</>} />
      ))}
      <TR
        desc="Local (F3 / F2.3.1)"
        expr={
          <>
            S<sub>e</sub> = {f3(c.Sxe)} in³ at f = {f2(c.local.f)} ksi; M<sub>aℓ</sub> = S<sub>e</sub>F<sub>y</sub>/1.67
            = {f0(c.Ma)} lb-in{tb?.Ma ? `; table M_a = ${f0(tb.Ma)} lb-in used (${tb.source})` : ""}
          </>
        }
      />
      <DataTable
        caption="Flexural strength by span (ASD, lb-in, single purlin)"
        head={[
          "Span (ft)",
          "L_y (in)",
          "F_cre (ksi)",
          "F_n (ksi)",
          "M_a,LTB",
          "M_ad",
          "R",
          "Top flange comp.",
          "Bottom, gravity",
          "Bottom, uplift",
        ].map((h) => rich(h))}
        align={["right", "right", "right", "right", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.spans.map((s) => [
          f2(s.span),
          f1(s.Ly),
          f1(s.Fcre),
          f2(s.Fn),
          f0(s.MaLtb),
          f0(s.Mad),
          s.R === undefined ? "—" : f2(s.R),
          f0(s.top),
          f0(s.bottomGravity),
          f0(s.bottomUplift),
        ])}
      />
      <TR
        desc="Basis"
        expr={
          <>
            F2.1: F<sub>cre</sub> = {u.shape === "Z" ? "C_b π² E D I_yc / (2 S_f L_y²)" : "C_b r_o A √(σ_ey σ_t) / S_f"}
            , C<sub>b</sub> = {f2(u.Cb)}; M<sub>a,LTB</sub> = S<sub>e</sub>(F<sub>n</sub>) F<sub>n</sub>/1.67. F4: L =
            min(L
            <sub>cr</sub> = {f1(c.dist?.Lcr ?? 0)} in, L<sub>y</sub>), k<sub>φ</sub> = 0.{" "}
            {tf
              ? "Top flange braced by the through-fastened deck: min(local, distortional)."
              : "Standing seam without a base test: both flanges braced only at the sag rods."}
          </>
        }
      />
      {tf ? (
        <DataTable
          caption="R-factor method limits (I6.2.1)"
          head={["Limit", "Status"]}
          align={["left", "left"]}
          small
          rows={r.rLimits.map((l) => [rich(l.label), l.ok ? "OK" : "NOT MET"])}
        />
      ) : null}
      <TR
        desc="Shear (G2.1)"
        expr={
          <>
            h/t = {f1(c.shear.ht)}; F<sub>v</sub> = {f2(c.shear.Fv)} ksi; V<sub>a</sub> = F<sub>v</sub> h t /1.60 ={" "}
            {f0(c.Va)} lb{tb?.Va ? `; table V_a = ${f0(tb.Va)} lb used` : ""}
          </>
        }
      />
      <VerifyRow>
        <B>VERIFY</B>: AISI S100-16 provisions (App. 1, F2–F4, I6.2.1 R values and limits) entered without the
        Specification text — confirm against S100 or the manufacturer's table before issue.
      </VerifyRow>
      <LoadPath received={received} connections={connections} />
      <LoadLines lines={r.loadLines} />
      <TR
        desc="On the purlin"
        expr={
          <>
            w<sub>D</sub> = {f1(r.w.D)} plf; w<sub>Lr</sub> = {f1(r.w.Lr)} plf; w<sub>S</sub> = {f1(r.w.S)} plf; w
            <sub>W</sub> = −{f1(r.w.Wup)} (uplift) / +{f1(r.w.Wdown)} plf
          </>
        }
      />
      {r.nested.length ? (
        <TR
          desc="Nested zones"
          expr={
            <>
              {r.nested.map(([a, b]) => `${f2(Math.max(0, a))} to ${f2(b)} ft`).join("; ")} — M<sub>a</sub> × 2 within
              these lengths only; single-purlin strength outside
            </>
          }
        />
      ) : null}
      <SectionHead title="Analysis — continuous beam, per ASD combination" />
      <DataTable
        caption="Envelope along the purlin"
        head={["Combination", "w (plf)", "M+ (lb-in)", "M− (lb-in)", "V (lb)", "Gov. x (ft)", "M / M_a"].map((h) =>
          rich(h),
        )}
        align={["left", "right", "right", "right", "right", "right", "right"]}
        small
        rows={r.rows.map((x) => [rowLabel(x), f1(x.w), f0(x.Mpos), f0(x.Mneg), f0(x.V), f2(x.x), f3(x.ratio)])}
      />
      <TR
        desc="Governing flexure"
        expr={
          <>
            |M| = {f0(Math.abs(r.gov.M))} lb-in at x = {f2(r.gov.x)} ft ({rowLabel(r.gov)}); {rich(r.gov.basis)}; M
            <sub>a</sub> = {f0(r.gov.Ma)} lb-in; D/C = {f3(r.gov.ratio)}
          </>
        }
        pass={r.gov.ratio <= 1}
      />
      {r.interaction ? (
        <TR
          desc="Bending + shear (H2)"
          expr={
            <>
              ({f0(r.interaction.M)} / {f0(r.interaction.Ma)})² + ({f0(r.interaction.V)} / {f0(r.interaction.Va)})² ={" "}
              {f3(r.interaction.ratio)} ≤ 1.00 at x = {f2(r.interaction.x)} ft ({r.interaction.combo})
            </>
          }
          pass={r.interaction.ratio <= 1}
        />
      ) : null}
      <TR
        desc="Deflection"
        expr={
          <>
            Δ<sub>Lr/S</sub> = {f3(r.defl.live)} in; Δ<sub>{f2(u.deflWindFactor)}W</sub> = {f3(r.defl.wind)} in ≤ L /{" "}
            {f0(u.deflLimit)} = {f3(r.defl.allow)} in (span {f2(r.defl.span)} ft; I = {f2(r.Idefl)} in⁴)
          </>
        }
        pass={Math.max(r.defl.live, r.defl.wind) <= r.defl.allow}
      />
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Purlin", r.callout],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          "Uniform EI analysis: the lap stiffness is ignored (it attracts support moment); web crippling at the supports, anti-roll clips, sag-rod forces and the weak-axis load component are not checked.",
          "Distortional buckling is taken with no rotational restraint from the deck (k_φ = 0) — conservative for through-fastened roofs.",
        ]}
      />
    </Frame>
  );
}

function OpeningSpanRows({
  s,
  deflWindFactor,
  limit,
}: {
  s: OpeningSpanResult;
  deflWindFactor: number;
  limit: number;
}) {
  const st = s.strength;
  const jamb = s.role === "jamb";
  const n = s.n ?? 1;
  return (
    <>
      {st.pieces.map((p, i) => (
        <TR
          key={`pc${i}`}
          desc={i ? "" : "Pieces (AISI S100)"}
          expr={
            <>
              {p.designation}: M<sub>a</sub> = min(M<sub>nℓ</sub>, M<sub>nd</sub>)/1.67 = {f0(p.Ma)} lb-in; V
              <sub>a</sub> = {f0(p.Va)} lb; I<sub>xe</sub> = {f3(p.Ixe)} in⁴
            </>
          }
        />
      ))}
      <TR
        desc="Load"
        expr={
          jamb ? (
            <>
              Stud-side strip {f1(s.W)} psf × s/2 over H = {f2(s.span)} ft, plus the head and sill reactions at their
              heights (tributary width opening/2 + s/2 = {f3(s.trib)} ft)
            </>
          ) : (
            <>
              w = {f1(s.W)} psf × {f3(s.trib)} ft = {f1(s.w)} plf over L = {f2(s.span)} ft
            </>
          )
        }
      />
      <TR
        desc="Bending (0.6W)"
        expr={
          <>
            M = {f0(s.M)} lb-in ≤ {jamb ? `${n} × ` : ""}M<sub>a</sub> = {f0(n * st.Ma)} lb-in; D/C ={" "}
            {f3(s.M / (n * st.Ma))}
            {jamb && s.Muniform !== undefined ? ` (uniform-tributary check 0.6 w H²/8 = ${f0(s.Muniform)} lb-in)` : ""}
          </>
        }
        pass={s.M <= n * st.Ma}
      />
      <TR
        desc="Shear (0.6W)"
        expr={
          <>
            V = {f0(s.V)} lb ≤ {jamb ? `${n} × ` : ""}V<sub>a</sub> = {f0(n * st.Va)} lb; D/C = {f3(s.V / (n * st.Va))}
          </>
        }
        pass={s.V <= n * st.Va}
      />
      <TR
        desc="Deflection"
        expr={
          <>
            Δ at {f2(deflWindFactor)}W = {f3(s.d)} in ≤ L / {f0(limit)} = {f3(s.allow)} in
          </>
        }
        pass={s.d <= s.allow}
      />
      {jamb ? (
        <TR
          desc="Studs required"
          expr={
            <>
              n = max(M / M<sub>a</sub>, V / V<sub>a</sub>, Δ<sub>1</sub> / Δ<sub>allow</sub>) rounded up = {s.nReq};
              used <B>{n}</B>
            </>
          }
          pass={n >= (s.nReq ?? 1)}
        />
      ) : null}
    </>
  );
}

export function CfsOpeningSheet({ m, r, index, total, received, connections }: SheetProps<CfsOpeningResult>) {
  const u = r.input;
  return (
    <Frame
      m={m}
      r={r}
      title={`Cold-formed steel opening framing — wind (AISI S100-16, ${m.cycle.asce7} ASD)`}
      subtitle={
        <>
          Head, sill and jambs — member {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={<>AISI S100-16 F2.3, F4, G2.1; AISI S240; ASCE 7 Ch. 30 (C&C)</>}
        combos={<>0.6W (ASD); deflection {f2(u.deflWindFactor)} × C&C (IBC Table 1604.3 note f)</>}
      />
      <SectionHead title="Opening" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      <TR
        desc="Geometry"
        expr={
          <>
            Width {f2(u.width)} ft; head at {f2(u.headHeight)} ft; sill at {f2(u.sillHeight)} ft
            {u.sillHeight ? "" : " (door)"}; wall height H = {f2(u.wallHeight)} ft; studs @ {f0(u.spacing)} in o.c.; F
            <sub>y</sub> = {f0(u.Fy / 1000)} ksi
          </>
        }
      />
      <TR
        desc="Tributary"
        expr={
          <>
            Head (H − h<sub>head</sub>)/2 + (h<sub>head</sub> − h<sub>sill</sub>)/2 = {f3(r.head.trib)} ft
            {r.sill ? `; sill h_sill/2 + (h_head − h_sill)/2 = ${f3(r.sill.trib)} ft` : ""}; jamb opening/2 + s/2 ={" "}
            {f3(r.jamb.trib)} ft
          </>
        }
      />
      <LoadPath received={received} connections={connections} />
      <LoadLines lines={r.loadLines} />
      <SectionHead title={`Head — ${r.text.head}`} />
      <OpeningSpanRows s={r.head} deflWindFactor={u.deflWindFactor} limit={u.headDeflLimit} />
      {r.sill ? (
        <>
          <SectionHead title={`Sill — ${r.text.sill}`} />
          <OpeningSpanRows s={r.sill} deflWindFactor={u.deflWindFactor} limit={u.headDeflLimit} />
        </>
      ) : null}
      <SectionHead title={`Jambs — ${r.text.jamb} each side`} />
      <OpeningSpanRows s={r.jamb} deflWindFactor={u.deflWindFactor} limit={u.jambDeflLimit} />
      <VerifyRow>
        <B>VERIFY</B>: AISI S100-16 provisions entered without the Specification text — confirm against S100 or the SSMA
        / manufacturer table before issue.
      </VerifyRow>
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Head", r.text.head],
          ...(r.text.sill ? [["Sill", r.text.sill] as [string, string]] : []),
          ["Jambs", `${r.text.jamb} each side, continuous track to track`],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          "Wind (out-of-plane) only: header gravity loads and jamb axial loads are designed separately.",
          "Head / sill clips to the jambs and jamb-to-track connections are detailed for the reactions shown (not checked here).",
        ]}
      />
    </Frame>
  );
}

export function HandCalcSheet({ m, r, index, total }: SheetProps<HandCalcResult>) {
  const ref = useContext(RefsContext);
  const u = r.input;
  return (
    <Frame
      m={m}
      r={r}
      title={ref(u.title || "Hand calculation")}
      subtitle={
        <>
          {u.description ? `${ref(u.description)} — ` : ""}member {index} of {total}: {r.mark}
        </>
      }
    >
      {u.rows.map((x, i) =>
        x.type === "heading" ? (
          <SectionHead key={i} title={ref(x.text)} />
        ) : x.type === "row" ? (
          <TR
            key={i}
            desc={ref(x.label)}
            expr={
              <>
                {rich(ref(x.value))}
                {x.ratio !== undefined ? `; D/C = ${f3(x.ratio)}` : ""}
              </>
            }
            pass={x.ratio !== undefined || x.pass !== undefined ? (x.pass ?? x.ratio! <= 1 + 1e-9) : undefined}
          />
        ) : (
          <DataTable
            key={i}
            caption={x.caption ? ref(x.caption) : undefined}
            head={x.head.map((h) => rich(ref(h)))}
            small
            rows={x.rows.map((row) => row.map((c) => rich(ref(c))))}
          />
        ),
      )}
      {r.checks.length ? <ChecksSummary checks={r.checks} /> : null}
      {u.result ? <MemberResult r={r} /> : null}
    </Frame>
  );
}
