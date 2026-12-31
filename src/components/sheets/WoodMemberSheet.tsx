/**
 * Member sheet for NDS wood bending members: floor joists, rafters, ceiling
 * joists / rafter ties, beams, headers and ridge beams. Sequence follows the
 * plan: design basis, geometry, material and adjustment factors, assumptions,
 * loading and combinations, load path, analysis, strength, stability,
 * serviceability, summary, result, final summary, assumptions, notes.
 */

import { RafterGeometry, StairGeometry, WoodSection } from "../report/geometryDiagrams";
import { fmt, fmtFtIn, fmtInFraction } from "@/engine/core/fmt";
import type { Check, WoodBeamResult } from "@/engine/design/wood";
import type { BeamResult, CeilingJoistResult, JoistResult, RafterResult, StairResult } from "@/engine/members";
import {
  B,
  Beside,
  DataTable,
  Divider,
  Flag,
  SectionHead,
  Sheet,
  SheetTitle,
  SubHead,
  TextRow,
  TR,
  VerdictLine,
  eq,
  Status,
  useCompact,
} from "../report/primitives";
import { LoadingDiagram, ResultDiagrams, type DiagramGeometry } from "../report/diagrams";
import { DesignBasis, f0, f1, f2, f3, footers, titleFields, type SheetMeta } from "./common";
import {
  AssumptionRows,
  ChecksSummary,
  FinalSummary,
  LimitationNotes,
  LoadLines,
  MemberResult,
  ReactionTable,
  SpecificNotes,
  govDeflection,
} from "./blocks";

/** repeated point loads slid along the beam: the worst of each, with the place of the first load */
function MovingLoad({ mv }: { mv: NonNullable<BeamResult["moving"]> }) {
  const at = (x: number) => fmtFtIn(x);
  return (
    <>
      <SectionHead title={`Repeated point loads at ${f0(mv.spacing)} in. o.c. — worst place`} />
      <TR
        desc="Moving load"
        expr={
          <>
            first load moved from its start over one spacing in 1 in. steps ({mv.runs} places); the diagrams and checks
            below are at the governing place, first load at {at(mv.at)}
          </>
        }
      />
      <DataTable
        caption="Worst case of each, over every place"
        head={["Item", "Worst", "Combination", "First load at"]}
        align={["left", "right", "left", "right"]}
        small
        rows={[
          ["Moment M", `${f0(mv.M.value)} lb-ft`, mv.M.combo, at(mv.M.at)],
          ["Shear V (largest, before V at d from the support)", `${f0(mv.V.value)} lb`, mv.V.combo, at(mv.V.at)],
          ...mv.R.map((q) => [`Reaction ${q.name}`, `${f0(q.value)} lb`, q.combo, at(q.at)]),
          ...mv.checks.map((c) => [c.name, f3(c.ratio), "—", at(c.at)]),
        ]}
      />
    </>
  );
}

export type WoodMemberResult = JoistResult | RafterResult | CeilingJoistResult | BeamResult | StairResult;

const psi = (v: number, d = 1) => `${fmt(v, d)} lb/in²`;

function sheetTitle(r: WoodMemberResult, nds: string) {
  const what =
    r.kind === "joist"
      ? "Joist"
      : r.kind === "rafter"
        ? "Rafter"
        : r.kind === "ceilingJoist"
          ? r.title === "Ceiling joist"
            ? "Ceiling joist"
            : "Ceiling joist / rafter tie"
          : r.kind === "stair"
            ? "Stair stringer"
            : r.title;
  return `Structural ${what} design calculations (${nds})`;
}

function supportNames(r: WoodMemberResult, n: number): string[] {
  if (r.kind === "stair") return ["Foot", "Head"];
  if (r.kind === "rafter") {
    const under = r.reactions.slice(2);
    return ["Plate", ...under.map((_, i) => (under.length > 1 ? `Support ${i + 1}` : "Support")), "Ridge"];
  }
  return Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));
}

function GeometryRows({ r }: { r: WoodMemberResult }) {
  const d = r.design;
  const g = d.analysis.geometry;
  const names = supportNames(r, d.analysis.supports.length);
  const spacing = r.kind === "joist" || r.kind === "rafter" || r.kind === "ceilingJoist" ? r.input.spacing : undefined;
  return (
    <>
      <SectionHead title="Configuration & geometry" />
      <TR desc="Member" expr={<B>{`${r.mark} — ${r.title}`}</B>} />
      {r.input.description ? <TR desc="Description" expr={<>{r.input.description}</>} /> : null}
      {spacing !== undefined ? (
        <TR desc="On-center spacing" expr={<>s{eq(`${fmt(spacing, spacing % 1 ? 1 : 0)} in`)}</>} />
      ) : null}
      {r.kind === "rafter" ? (
        <>
          <TR desc="Roof pitch" expr={<>rise / run{eq(`${fmt(r.input.rise, 2)} in 12`)}</>} />
          <TR desc="Roof slope angle" expr={<>θ = tan⁻¹(rise / 12){eq(`${f2(r.geom.thetaDeg)}°`)}</>} />
          <TR
            desc="Horizontal run, plate to ridge"
            expr={
              <>
                L<sub>h</sub>
                {eq(`${f2(r.input.run)} ft`)}
              </>
            }
          />
          <TR
            desc="Sloped span"
            expr={
              <>
                L<sub>s</sub> = L<sub>h</sub> / cos θ{eq(`${f3(r.geom.slopedSpan)} ft`)}
              </>
            }
          />
          {r.geom.spans.length > 1 ? (
            <>
              <TR
                desc="Supports under the rafter, horizontal distance from the plate"
                expr={<B>{r.input.supports!.map((x) => fmtFtIn(x)).join(", ")}</B>}
              />
              <TR
                desc="Spans along the slope, plate to ridge"
                expr={
                  <>
                    {r.geom.spans.map((s, i) => (
                      <span key={i}>
                        {i ? " ; " : ""}L<sub>s{i + 1}</sub>
                        {eq(`${f3(s)} ft`)}
                      </span>
                    ))}
                  </>
                }
              />
            </>
          ) : null}
          {r.input.overhang > 0 ? (
            <TR
              desc="Eave overhang (horizontal / sloped)"
              expr={
                <>
                  L<sub>o</sub>
                  {eq(`${f2(r.input.overhang)} ft / ${f3(r.geom.slopedOverhang)} ft`)}
                </>
              }
            />
          ) : null}
          <TR
            desc="Ridge condition"
            expr={
              <B>
                {r.input.ridge === "beam"
                  ? "Structural ridge beam — rafter supported vertically at the ridge"
                  : "Ridge board — rafters tied at the plate (thrust resisted by ties)"}
              </B>
            }
          />
          <TR
            desc="Seat on plate (horizontal)"
            expr={
              <>
                l<sub>seat</sub>
                {eq(`${f2(r.input.plateSeat)} in`)}
              </>
            }
          />
          {r.input.seatCut > 0 ? (
            <TR
              desc="Birdsmouth seat cut (perpendicular to rafter)"
              expr={
                <>
                  d − d<sub>n</sub>
                  {eq(`${f2(r.input.seatCut)} in`)} ; d<sub>n</sub>
                  {eq(`${f2(d.mat.d - r.input.seatCut)} in`)}
                </>
              }
            />
          ) : null}
          <TR
            desc="Analysis model"
            expr={
              <>
                {r.geom.spans.length > 1
                  ? `Continuous over ${r.geom.spans.length} spans along the slope`
                  : "Simply supported along the slope"}
                {r.input.overhang > 0 ? " with eave cantilever" : ""}; loads resolved perpendicular to the rafter
              </>
            }
          />
        </>
      ) : r.kind === "stair" ? (
        <StairRows r={r} />
      ) : (
        <>
          {g.leftCantilever > 0 ? (
            <TR
              desc="Left cantilever"
              expr={
                <>
                  L<sub>c,L</sub>
                  {eq(`${f2(g.leftCantilever)} ft`)}
                </>
              }
            />
          ) : null}
          {g.spans.map((s, i) => (
            <TR
              key={i}
              desc={`Span ${i + 1}${g.spans.length > 1 ? "" : ""}`}
              expr={
                <>
                  L<sub>s{i + 1}</sub>
                  {eq(`${f3(s)} ft`)}
                </>
              }
            />
          ))}
          {g.rightCantilever > 0 ? (
            <TR
              desc="Right cantilever"
              expr={
                <>
                  L<sub>c,R</sub>
                  {eq(`${f2(g.rightCantilever)} ft`)}
                </>
              }
            />
          ) : null}
          <TR
            desc="Total length"
            expr={
              <>
                L<sub>tot</sub>
                {eq(`${f3(d.analysis.totalLength)} ft`)}
              </>
            }
          />
          <TR
            desc="Supports"
            expr={
              <>
                {g.spans.length === 1 ? "Simple span" : `${g.spans.length}-span continuous`}
                {g.leftCantilever > 0 || g.rightCantilever > 0 ? " with cantilever" : ""}
              </>
            }
          />
        </>
      )}
      {r.kind !== "rafter"
        ? d.analysis.supports.map((xs, i) => (
            <TR
              key={`b${i}`}
              desc={`Bearing length at support ${names[i]} (x = ${f2(xs)} ft)`}
              expr={
                <>
                  l<sub>b</sub>
                  {eq(
                    `${f2(d.input.bearingLengths[i] ?? d.input.bearingLengths[d.input.bearingLengths.length - 1])} in`,
                  )}
                </>
              }
            />
          ))
        : null}
      <TR
        desc="Service condition"
        expr={
          <B>
            {d.input.conditions.wetService ? "Wet" : "Dry"}
            {d.input.conditions.incised ? ", incised" : ""}
          </B>
        }
      />
    </>
  );
}

function StairRows({ r: s }: { r: StairResult }) {
  const { r, t, run, pitch, cos, notch, treads } = s.flight;
  const { input: i } = s;
  return (
    <>
      <TR desc="Rise, floor to floor or landing" expr={<>H{eq(`${fmtFtIn(i.rise)}`)}</>} />
      <TR
        desc="Riser height"
        expr={
          <>
            r = H / n = {f3(i.rise)} × 12 / {i.risers}
            {eq(`${f3(r)} in`)}
          </>
        }
      />
      <TR desc="Tread depth, nosing to nosing" expr={<>t{eq(`${f2(t)} in`)}</>} />
      <TR
        desc="Horizontal run"
        expr={
          <>
            L = (n − 1) × t = {treads} × {f2(t)} / 12
            {eq(`${f3(run)} ft`)}
          </>
        }
      />
      <TR
        desc="Slope"
        expr={
          <>
            p = √(r² + t²){eq(`${f3(pitch)} in`)} ; cos θ = t / p{eq(f3(cos))} ; θ
            {eq(`${f2((Math.acos(cos) * 180) / Math.PI)}°`)}
          </>
        }
      />
      <TR desc="Width of the stair" expr={<>B{eq(fmtFtIn(i.width))}</>} />
      <TR
        desc="Stringers"
        expr={
          <>
            <B>{`${i.stringers} ${i.cut ? "cut" : "solid"}`}</B> ; spacing c = (B − b) / ({i.stringers} − 1)
            {eq(`${f2(s.spacing * 12)} in`)}
          </>
        }
      />
      <TR
        desc="Width of stair on the stringer with the most load"
        expr={
          <>
            {i.stringers > 2 ? "c" : "B / 2"}
            {eq(`${f3(s.trib)} ft`)}
          </>
        }
      />
      {i.cut ? (
        <TR
          desc="Depth under the notches, square to the slope"
          expr={
            <>
              d<sub>n</sub> = d − r × t / p = {f2(s.depth)} − {f3(notch)}
              {eq(`${f3(s.throat)} in`)}
            </>
          }
        />
      ) : null}
      <TR
        desc="Analysis model"
        expr={<>Simple span on the horizontal run, vertical loads per foot of horizontal length</>}
      />
    </>
  );
}

/** a tread of sawn lumber laid flat between two stringers */
function TreadRows({ d }: { d: WoodBeamResult }) {
  const row = d.combos.find((c) => c.combo.label === d.bending.combo) ?? d.combos[0];
  const m = d.mat;
  const point = d.input.loads.find((l) => l.kind === "point");
  const x = d.deflection[0];
  return (
    <>
      <SectionHead title="Treads — sawn lumber laid flat, simple span between the stringers" />
      <TR desc="Tread" expr={<B>{m.label}</B>} />
      <TR
        desc="Section laid flat"
        expr={
          <>
            b × d{eq(`${f2(m.b)} in × ${f2(m.d)} in`)} ; S = b × d² / 6{eq(`${f3(m.S)} in³`)} ; I = b × d³ / 12
            {eq(`${f3(m.I)} in⁴`)}
          </>
        }
      />
      <TR
        desc="Governing live load on a span between stringers"
        expr={
          point ? (
            <>
              P{eq(`${f0(point.P ?? 0)} lb`)} at midspan ; c{eq(`${f3(d.analysis.totalLength)} ft`)}
            </>
          ) : (
            <>
              w<sub>L</sub>
              {eq(`${f1(d.input.loads[0].w1 ?? 0)} plf`)} ; c{eq(`${f3(d.analysis.totalLength)} ft`)}
            </>
          )
        }
      />
      <TR
        desc="Bending"
        expr={
          <>
            f<sub>b</sub> = M / S = {f1(row.Mpos)} × 12 / {f3(m.S)}
            {eq(psi(d.bending.demand))} ≤ F<sub>b</sub>'{eq(psi(d.bending.capacity))} (C<sub>D</sub> = {f2(row.CD)}, C
            <sub>F</sub> = {f2(d.factors.CF)}, C<sub>fu</sub> = {f2(d.factors.Cfu)}) — D/C {f3(d.bending.ratio)}
          </>
        }
        pass={d.bending.pass}
      />
      <TR
        desc="Shear"
        expr={
          <>
            f<sub>v</sub>
            {eq(psi(d.shear.demand))} ≤ F<sub>v</sub>'{eq(psi(d.shear.capacity))} — D/C {f3(d.shear.ratio)}
          </>
        }
        pass={d.shear.pass}
      />
      <TR
        desc="Deflection, live"
        expr={
          <>
            δ<sub>L</sub>
            {eq(`${f3(x.live)} in`)} ≤ c / {fmt(d.input.defl.live, 0)}
            {eq(`${f3(x.liveLimit)} in`)} — D/C {f3(x.liveRatio)}
          </>
        }
        pass={x.livePass}
      />
    </>
  );
}

function MaterialRows({ d, checks }: { d: WoodBeamResult; checks?: Check[] }) {
  const m = d.mat;
  const net = d.input.section;
  // compact: tension and column values only where a check of the member uses them
  const compact = useCompact();
  const uses = (re: RegExp) => !compact || !checks || checks.some((c) => re.test(c.name));
  const ft = uses(/tension/i);
  const fc = uses(/axial|compression parallel|combined|column/i);
  return (
    <>
      <SectionHead title="Material and section properties" />
      <Beside figure={<WoodSection m={m} />}>
        <TR desc="Member" expr={<B>{m.label}</B>} />
        <TR desc="Species / grade / product" expr={<>{m.speciesLabel}</>} />
        <TR
          desc="Reference values"
          expr={
            <>
              {m.tableLabel}
              {m.tableId.startsWith("nds2024") || m.tableId === "scl-generic" ? <Flag> — VERIFY</Flag> : null}
            </>
          }
        />
        <TR desc="Size classification" expr={<>{m.sizeClass}</>} />
        <TR
          desc="Bending parallel to grain"
          expr={
            <>
              F<sub>b</sub>
              {eq(psi(m.Fb, 0))}
              {m.kind === "glulam" ? (
                <>
                  ; F<sub>b,x−</sub>
                  {eq(psi(m.FbNeg, 0))}
                </>
              ) : null}
            </>
          }
        />
        {ft ? (
          <TR
            desc="Tension parallel to grain"
            expr={
              <>
                F<sub>t</sub>
                {eq(psi(m.Ft, 0))}
              </>
            }
          />
        ) : null}
        <TR
          desc="Shear parallel to grain"
          expr={
            <>
              F<sub>v</sub>
              {eq(psi(m.Fv, 0))}
            </>
          }
        />
        <TR
          desc="Compression perpendicular to grain"
          expr={
            <>
              F<sub>c⊥</sub>
              {eq(psi(m.Fcperp, 0))}
            </>
          }
        />
        {fc ? (
          <TR
            desc="Compression parallel to grain"
            expr={
              <>
                F<sub>c</sub>
                {eq(psi(m.Fc, 0))}
              </>
            }
          />
        ) : null}
        <TR desc="Modulus of elasticity" expr={<>E{eq(psi(m.E, 0))}</>} />
        <TR
          desc={m.kind === "glulam" ? "Modulus of elasticity, stability (E_y,min)" : "Modulus of elasticity, stability"}
          expr={
            <>
              E<sub>min</sub>
              {eq(psi(m.EminStab, 0))}
            </>
          }
        />
        <TR
          desc={net ? "Breadth / depth under the notches" : "Breadth / depth of section"}
          expr={
            <>
              b × d{net ? <sub>n</sub> : null}
              {eq(`${fmtInFraction(m.b)} in × ${net ? f3(m.d) : fmtInFraction(m.d)} in`)}
              {m.plies > 1 ? ` (${m.plies} plies × ${fmtInFraction(m.bPly)} in)` : ""}
            </>
          }
        />
        <TR
          desc="Cross-sectional area"
          expr={
            <>
              A = b × d{net ? <sub>n</sub> : null}
              {eq(`${f3(m.A)} in²`)}
            </>
          }
        />
        <TR
          desc="Section modulus"
          expr={
            <>
              S<sub>x</sub> = b × d{net ? <sub>n</sub> : null}² / 6{eq(`${f3(m.S)} in³`)}
            </>
          }
        />
        <TR
          desc="Second moment of area"
          expr={
            <>
              I<sub>x</sub> = b × d{net ? <sub>n</sub> : null}³ / 12{eq(`${f3(m.I)} in⁴`)}
            </>
          }
        />
        <TR
          desc="Member self weight"
          expr={
            <>
              w<sub>sw</sub> = ρ × A{net ? <sub>full</sub> : null}
              {eq(`${f2(m.selfWeight)} lb/ft`)}{" "}
              {d.input.includeSelfWeight ? "(included)" : "(in the assembly framing allowance)"}
            </>
          }
        />
      </Beside>
    </>
  );
}

function FactorTable({ r }: { r: WoodMemberResult }) {
  const d = r.design;
  const f = d.factors;
  const gov = d.combos.find((c) => c.combo.label === d.bending.combo) ?? d.combos[0];
  const CbMax = d.bearing.length ? Math.max(...d.bearing.map((b) => b.Cb)) : 1;
  const cp = r.kind === "rafter" && r.thrust ? r.thrust.governing.CP : undefined;
  const n = (v: number | undefined, dd = 2) => (v === undefined ? "—" : fmt(v, dd));
  const compact = useCompact();
  const rows: string[][] = [
    ["C_D  load duration (Table 2.3.2)", n(gov.CD), n(gov.CD), n(gov.CD), n(gov.CD), "—", "—", "—"],
    ["C_M  wet service", n(f.CM.Fb), n(f.CM.Ft), n(f.CM.Fv), n(f.CM.Fc), n(f.CM.Fcperp), n(f.CM.E), n(f.CM.E)],
    ["C_t  temperature (Table 2.3.3)", "1.00", "1.00", "1.00", "1.00", "1.00", "1.00", "1.00"],
    ["C_L  beam stability (3.3.3)", n(gov.CLpos, 3), "—", "—", "—", "—", "—", "—"],
    ["C_F  size / depth", d.mat.kind === "glulam" ? "—" : n(f.CF, 3), n(d.mat.CFt), "—", n(d.mat.CFc), "—", "—", "—"],
    ["C_fu flat use", n(f.Cfu), "—", "—", "—", "—", "—", "—"],
    ["C_i  incising", n(f.Ci), n(f.Ci), n(f.Ci), n(f.Ci), "1.00", n(f.CiE), n(f.CiE)],
    ["C_r  repetitive member (4.3.9)", n(f.Cr), "—", "—", "—", "—", "—", "—"],
    ["C_V  volume (glulam, 5.3.6)", n(f.CV, 3), "—", "—", "—", "—", "—", "—"],
    ["C_P  column stability (3.7.1)", "—", "—", "—", n(cp, 3), "—", "—", "—"],
    ["C_b  bearing area (3.10.4)", "—", "—", "—", "—", n(CbMax, 3), "—", "—"],
  ];
  return (
    <>
      <SectionHead
        title={`Adjustment factors — ${r.design.input.nds} Table 4.3.1 / 5.3.1 (governing bending combination ${gov.combo.label})`}
      />
      <DataTable
        head={["Factor", "Fb", "Ft", "Fv", "Fc", "Fc⊥", "E", "Emin"]}
        rows={rows.filter(
          (r, i) =>
            r.slice(1).some((c) => c !== "—") &&
            // compact: only the factors that change a value (C_D always)
            (!compact || !i || r.slice(1).some((c) => c !== "—" && Number(c) !== 1)),
        )}
        small
        align={["left", "right", "right", "right", "right", "right", "right", "right"]}
      />
      {d.input.crOverride !== undefined ? (
        <TextRow>
          <Flag>C_r set manually to {fmt(d.input.crOverride, 2)} — verify NDS 4.3.9 applicability.</Flag>
        </TextRow>
      ) : null}
      {d.input.cdOverride !== undefined ? (
        <TextRow>
          <Flag>C_D set manually to {fmt(d.input.cdOverride, 2)} for all combinations — verify the load duration.</Flag>
        </TextRow>
      ) : null}
    </>
  );
}

function ComboTable({ d }: { d: WoodBeamResult }) {
  return (
    <DataTable
      caption="ASD load combinations (ASCE 7 §2.4) — results per combination"
      head={["Combination", "C_D", "M+ (lb-ft)", "M− (lb-ft)", "V (lb)", "R max (lb)", "fb / Fb'", "fv / Fv'"]}
      align={["left", "right", "right", "right", "right", "right", "right", "right"]}
      small
      rows={d.combos.map((c) => [
        `${c.combo.label}  ${c.combo.ref}`,
        f2(c.CD),
        f0(c.Mpos),
        c.Mneg < -0.5 ? f0(c.Mneg) : "—",
        f0(c.V),
        f0(c.Rmax),
        f3(Math.max(c.fbRatio, c.Mneg < -0.5 ? c.fbRatioNeg : 0)),
        f3(c.fvRatio),
      ])}
    />
  );
}

function BendingRows({ d, neg }: { d: WoodBeamResult; neg?: boolean }) {
  const check = neg ? d.bendingNeg! : d.bending;
  const row = d.combos.find((c) => c.combo.label === check.combo) ?? d.combos[0];
  const f = d.factors;
  const m = d.mat;
  const Fb = neg ? m.FbNeg : m.Fb;
  const FbStar = Fb * row.CD * f.CM.Fb * f.Ct * m.CF * f.Ci * f.Cr;
  const CL = neg ? row.CLneg : row.CLpos;
  const M = neg ? Math.abs(row.Mneg) : row.Mpos;
  const glulam = m.kind === "glulam";
  return (
    <>
      <SubHead
        title={`${neg ? "Negative" : "Positive"} moment — governing combination ${row.combo.label} (C_D = ${f2(row.CD)})`}
      />
      {d.simpleUDL && !neg && d.wTotalUDL !== undefined ? (
        <TR
          desc="Maximum moment"
          expr={
            <>
              M<sub>max</sub> = w × L² / 8 (governing combination){eq(`${f1(M)} lb-ft`)}
            </>
          }
        />
      ) : (
        <TR
          desc={neg ? "Maximum negative moment (support)" : "Maximum positive moment"}
          expr={
            <>
              M{eq(`${f1(M)} lb-ft`)} (from analysis{d.diagrams.patterned ? ", pattern loading" : ""})
            </>
          }
        />
      )}
      <TR
        desc="Bending design value excluding C_L"
        expr={
          <>
            F<sub>b</sub>* = F<sub>b</sub> × C<sub>D</sub> × C<sub>M</sub> × C<sub>t</sub> × C<sub>F</sub> × C
            <sub>i</sub> × C<sub>r</sub> = {f0(Fb)} × {f2(row.CD)} × {f2(f.CM.Fb)} × {f2(f.Ct)} × {f3(m.CF)} ×{" "}
            {f2(f.Ci)} × {f2(f.Cr)}
            {eq(psi(FbStar))}
          </>
        }
      />
      <TR
        desc="Adjusted bending design value"
        expr={
          <>
            F<sub>b</sub>' = F<sub>b</sub>* ×{" "}
            {glulam ? (
              <>
                min(C<sub>L</sub>, C<sub>V</sub>)
              </>
            ) : (
              <>
                C<sub>L</sub>
              </>
            )}{" "}
            × C<sub>fu</sub> = {f1(FbStar)} × {f3(glulam ? Math.min(CL, f.CV ?? 1) : CL)} × {f2(f.Cfu)}
            {eq(psi(neg ? row.FbPrimeNeg : row.FbPrime))}
          </>
        }
      />
      <TR
        desc="Actual bending stress"
        expr={
          <>
            f<sub>b</sub> = M / S<sub>x</sub> = {f1(M)} × 12 / {f3(m.S)}
            {eq(psi(check.demand))}
          </>
        }
      />
      <TR
        desc="Utilization"
        expr={
          <>
            f<sub>b</sub> / F<sub>b</sub>'{eq(f3(check.ratio))}
          </>
        }
        pass={check.pass}
      />
      <VerdictLine
        pass={check.pass}
        message={
          check.pass
            ? "Design bending stress exceeds actual bending stress"
            : "Actual bending stress exceeds design bending stress"
        }
      />
    </>
  );
}

function ShearRows({ d }: { d: WoodBeamResult }) {
  const s = d.shear;
  const row = d.combos.find((c) => c.combo.label === s.combo) ?? d.combos[0];
  return (
    <>
      <SectionHead title="Shear parallel to grain — NDS 3.4" />
      <TR
        desc="Design shear (governing combination)"
        expr={
          <>
            V = <B>{`${f1(row.V)} lb`}</B> at x = {f2(s.x)} ft ({s.combo})
          </>
        }
      />
      <TR desc="Method" expr={<>{s.method}</>} />
      <TR
        desc="Actual shear stress"
        expr={
          <>
            f<sub>v</sub> = 1.5 × V / A = 1.5 × {f1(row.V)} / {f3(d.mat.A)}
            {eq(psi(s.demand))}
          </>
        }
      />
      <TR
        desc="Adjusted shear design value"
        expr={
          <>
            F<sub>v</sub>' = F<sub>v</sub> × C<sub>D</sub> × C<sub>M</sub> × C<sub>t</sub> × C<sub>i</sub> ={" "}
            {f0(d.mat.Fv)} × {f2(row.CD)} × {f2(d.factors.CM.Fv)} × 1.00 × {f2(d.factors.Ci)}
            {eq(psi(s.capacity))}
          </>
        }
      />
      <TR
        desc="Utilization"
        expr={
          <>
            f<sub>v</sub> / F<sub>v</sub>'{eq(f3(s.ratio))}
          </>
        }
        pass={s.pass}
      />
      <VerdictLine
        pass={s.pass}
        message={
          s.pass ? "Design shear stress exceeds actual shear stress" : "Actual shear stress exceeds design shear stress"
        }
      />
      {d.notch ? (
        <>
          <SubHead title="Tension-face notch at bearing — NDS 3.4.3.2(a)" />
          <TR
            desc="Remaining depth at notch"
            expr={
              <>
                d<sub>n</sub>
                {eq(`${f3(d.notch.dn)} in`)} ; d<sub>n</sub> / d{eq(f3(d.notch.dn / d.mat.d))}
              </>
            }
          />
          <TR
            desc="Adjusted shear capacity at notch"
            expr={
              <>
                V<sub>r</sub>' = (2/3) × F<sub>v</sub>'
                {d.factors.Cvr ? (
                  <>
                    {" "}
                    × C<sub>vr</sub>
                  </>
                ) : null}{" "}
                × b × d<sub>n</sub> × (d<sub>n</sub> / d)²{eq(`${f1(d.notch.capacity)} lb`)}
              </>
            }
          />
          <TR
            desc="Shear at notched support (full reaction side)"
            expr={
              <>
                V{eq(`${f1(d.notch.demand)} lb`)} ({d.notch.combo})
              </>
            }
          />
          <TR
            desc="Utilization"
            expr={
              <>
                V / V<sub>r</sub>'{eq(f3(d.notch.ratio))}
              </>
            }
            pass={d.notch.pass}
          />
          <VerdictLine
            pass={d.notch.pass}
            message={
              d.notch.pass
                ? "Notched shear capacity exceeds applied shear"
                : "Applied shear exceeds notched shear capacity"
            }
          />
        </>
      ) : null}
    </>
  );
}

const like = (b: WoodBeamResult["bearing"][number]) => [f0(b.R), b.lb, b.Cb, b.combo, f3(b.ratio)].join("|");

function BearingRows({ d, names }: { d: WoodBeamResult; names: string[] }) {
  // supports alike in reaction and bearing print once; compact: alike in bearing, worked for the larger reaction
  const compact = useCompact();
  const key = compact ? (b: WoodBeamResult["bearing"][number]) => `${b.lb}|${f3(b.Cb)}` : like;
  return (
    <>
      <SectionHead title="Bearing perpendicular to grain — NDS 3.10.2" />
      {[...new Set(d.bearing.map(key))].map((k) => {
        const same = d.bearing.filter((b) => key(b) === k);
        const top = same.reduce((a, b) => (b.ratio > a.ratio ? b : a));
        const list = same.map((b) => names[b.support]);
        const uneven = same.some((b) => like(b) !== like(top));
        return (
          <BearingOne
            key={k}
            b={top}
            name={`${list.length > 1 ? "Supports" : "Support"} ${list.join(" and ")}${uneven ? ` (${names[top.support]} governs)` : ""}`}
            d={d}
          />
        );
      })}
    </>
  );
}

function BearingOne({ b, name, d }: { b: WoodBeamResult["bearing"][number]; name: string; d: WoodBeamResult }) {
  return (
    <>
      <SubHead title={`${name} — R = ${f0(b.R)} lb (${b.combo})`} />
      <TR
        desc="Bearing area factor"
        expr={
          <>
            C<sub>b</sub> ={" "}
            {b.Cb > 1 ? (
              <>
                (l<sub>b</sub> + 0.375) / l<sub>b</sub>
              </>
            ) : (
              "1.00 (end bearing or l_b ≥ 6 in.)"
            )}
            {eq(f3(b.Cb))}
          </>
        }
      />
      <TR
        desc="Adjusted compression perpendicular to grain"
        expr={
          <>
            F<sub>c⊥</sub>' = F<sub>c⊥</sub> × C<sub>M</sub> × C<sub>t</sub> × C<sub>i</sub> × C<sub>b</sub>
            {eq(psi(b.FcperpPrime))}
          </>
        }
      />
      <TR
        desc="Applied compression perpendicular to grain"
        expr={
          <>
            f<sub>c⊥</sub> = R / (b × l<sub>b</sub>) = {f0(b.R)} / ({f3(d.mat.b)} × {f2(b.lb)}){eq(psi(b.fcperp))}
          </>
        }
      />
      <TR
        desc="Required bearing length"
        expr={
          <>
            l<sub>b,req</sub> = R / (b × F<sub>c⊥</sub>' / C<sub>b</sub>){eq(`${f3(b.lbReq)} in`)}
          </>
        }
      />
      <TR
        desc="Utilization"
        expr={
          <>
            f<sub>c⊥</sub> / F<sub>c⊥</sub>'{eq(f3(b.ratio))}
          </>
        }
        pass={b.pass}
      />
    </>
  );
}

function StabilityRows({ r }: { r: WoodMemberResult }) {
  const d = r.design;
  const f = d.factors;
  const gov = d.combos.find((c) => c.combo.label === d.bending.combo) ?? d.combos[0];
  const edges: Array<{ name: string; lu: number; le: number; RB: number; FbE: number; CL: number }> = [];
  if (f.luTop > 0)
    edges.push({
      name: "Top (compression for positive moment)",
      lu: f.luTop,
      le: f.leTop,
      RB: f.RBTop,
      FbE: f.FbE_top,
      CL: gov.CLpos,
    });
  if (f.luBottom > 0) {
    const gn = d.bendingNeg ? (d.combos.find((c) => c.combo.label === d.bendingNeg!.combo) ?? gov) : gov;
    edges.push({
      name: "Bottom (compression for negative moment)",
      lu: f.luBottom,
      le: f.leBottom,
      RB: f.RBBottom,
      FbE: f.FbE_bottom,
      CL: gn.CLneg,
    });
  }
  return (
    <>
      <SectionHead title="Lateral stability — NDS 3.3.3" />
      {f.stability === "rule-4.4.1" ? (
        <TR
          desc="Beam stability factor"
          expr={
            <>
              C<sub>L</sub> = <B>1.00</B> by NDS 4.4.1.2 — {f.rule441Text}
            </>
          }
        />
      ) : edges.length === 0 ? (
        <TR
          desc="Beam stability factor"
          expr={
            <>
              Compression edges continuously braced (l<sub>u</sub> = 0): C<sub>L</sub>
              {eq("1.00")}
            </>
          }
        />
      ) : (
        edges.map((e, i) => <StabilityEdge key={i} e={e} d={d} />)
      )}
      {r.kind === "rafter" && r.thrust ? <RafterThrustRows r={r} /> : null}
      {r.kind === "ceilingJoist" && r.tension ? <TieRows r={r} /> : null}
    </>
  );
}

function StabilityEdge({
  e,
  d,
}: {
  e: { name: string; lu: number; le: number; RB: number; FbE: number; CL: number };
  d: WoodBeamResult;
}) {
  const ratio = e.lu / d.mat.d;
  const formula = ratio < 7 ? "2.06 l_u" : ratio <= 14.3 ? "1.63 l_u + 3d" : "1.84 l_u";
  return (
    <>
      <SubHead title={`${e.name}`} />
      <TR
        desc="Unbraced length"
        expr={
          <>
            l<sub>u</sub>
            {eq(`${f2(e.lu)} in`)} ; l<sub>u</sub> / d{eq(f2(ratio))}
          </>
        }
      />
      <TR
        desc="Effective length — Table 3.3.3 (loading not specified)"
        expr={
          <>
            l<sub>e</sub> = {formula}
            {eq(`${f2(e.le)} in`)}
          </>
        }
      />
      <TR
        desc="Slenderness ratio"
        expr={
          <>
            R<sub>B</sub> = √(l<sub>e</sub> × d / b²){eq(f2(e.RB))} ≤ 50
          </>
        }
        pass={e.RB <= 50}
      />
      <TR
        desc="Critical buckling design value"
        expr={
          <>
            F<sub>bE</sub> = 1.20 × E<sub>min</sub>' / R<sub>B</sub>² = 1.20 × {f0(d.factors.EminPrime)} / {f2(e.RB)}²
            {eq(psi(e.FbE))}
          </>
        }
      />
      <TR
        desc="Beam stability factor — Eq. 3.3-6"
        expr={
          <>
            C<sub>L</sub> = (1 + F<sub>bE</sub>/F<sub>b</sub>*) / 1.9 − √[((1 + F<sub>bE</sub>/F<sub>b</sub>*) / 1.9)² −
            (F<sub>bE</sub>/F<sub>b</sub>*) / 0.95]{eq(f3(e.CL))}
          </>
        }
      />
    </>
  );
}

function RafterThrustRows({ r }: { r: RafterResult }) {
  const t = r.thrust!;
  const g = t.governing;
  const m = r.design.mat;
  const under = r.geom.spans.length > 1;
  /** not a uniform load on one span: the ridge reaction from the analysis counts too */
  const drift = r.input.gable && !!r.snow?.unbalanced.surcharge;
  return (
    <>
      <SectionHead title="Ridge-board rafter: thrust and combined axial and bending — NDS 3.6, 3.7, 3.9.2" />
      <TR
        desc="Horizontal thrust per rafter"
        expr={
          <>
            H = {under || drift ? "greater of " : ""}w<sub>v</sub> × L<sub>{under ? "t" : "h"}</sub> / (2 tan θ)
            {under || drift ? (
              <>
                {" "}
                and R<sub>⊥,ridge</sub> / sin θ
              </>
            ) : null}
            {eq(`${f0(g.H)} lb`)} ({g.combo})
            {under ? (
              <>
                {" "}
                ; L<sub>t</sub>
                {eq(`${f2(r.input.run - r.input.supports![r.input.supports!.length - 1])} ft`)}, run above the last
                support
              </>
            ) : null}
          </>
        }
      />
      <TR
        desc="Axial compression at the plate"
        expr={
          <>
            N = H cos θ +{" "}
            {under || drift ? (
              <>ΣV sin θ</>
            ) : (
              <>
                w<sub>v</sub> L<sub>h</sub> sin θ
              </>
            )}
            {eq(`${f0(g.N)} lb`)}
            {under || drift ? " ; ΣV: gravity load between the plate and the ridge" : ""}
          </>
        }
      />
      <TR desc="Tie force per tie" expr={<>T = H × (tie spacing / rafter spacing){eq(`${f0(g.T)} lb`)}</>} />
      <TR
        desc="Effective column length (strong axis; weak axis braced by sheathing)"
        expr={
          <>
            l<sub>e</sub> ={" "}
            {under ? (
              "longest span along the slope"
            ) : (
              <>
                L<sub>s</sub>
              </>
            )}
            {eq(`${f1(t.le)} in`)} ; l<sub>e</sub> / d{eq(f2(t.leOverD))} ≤ 50
          </>
        }
        pass={t.leOverD <= 50}
      />
      <TR
        desc="Critical buckling design value"
        expr={
          <>
            F<sub>cE</sub> = 0.822 × E<sub>min</sub>' / (l<sub>e</sub>/d)²{eq(psi(g.FcE))}
          </>
        }
      />
      <TR
        desc="Column stability factor — Eq. 3.7-1 (c = 0.8)"
        expr={
          <>
            C<sub>P</sub>
            {eq(f3(g.CP))} ; F<sub>c</sub>' = F<sub>c</sub>* × C<sub>P</sub>
            {eq(psi(g.FcPrime))}
          </>
        }
      />
      <TR
        desc="Actual compression stress"
        expr={
          <>
            f<sub>c</sub> = N / A = {f0(g.N)} / {f3(m.A)}
            {eq(psi(g.fc))}
          </>
        }
      />
      <TR
        desc="Combined stresses — Eq. 3.9-3"
        expr={
          <>
            (f<sub>c</sub>/F<sub>c</sub>')² + f<sub>b</sub> / [F<sub>b</sub>' (1 − f<sub>c</sub>/F<sub>cE</sub>)] = (
            {f1(g.fc)}/{f1(g.FcPrime)})² + {f1(g.fb)} / [{f1(g.FbPrime)} × (1 − {f1(g.fc)}/{f1(g.FcE)})]
            {eq(f3(g.interaction))}
          </>
        }
        pass={g.interaction <= 1}
      />
      <VerdictLine
        pass={g.interaction <= 1}
        message={
          g.interaction <= 1
            ? "Combined axial and bending interaction within limit"
            : "Combined axial and bending interaction exceeds 1.0"
        }
      />
    </>
  );
}

function TieRows({ r }: { r: CeilingJoistResult }) {
  const t = r.tension!;
  const g = t.governing;
  const m = r.design.mat;
  const nail = t.nail;
  return (
    <>
      <SectionHead
        title={`Rafter tie — tension and combined stresses (NDS 3.8, 3.9.1); thrust from ${r.input.tension?.source ?? "rafters"}`}
      />
      <DataTable
        head={[
          "Combination",
          "C_D",
          "T (lb)",
          "ft (psi)",
          "Ft' (psi)",
          "fb (psi)",
          "Fb* (psi)",
          "Eq. 3.9-1",
          "Eq. 3.9-2",
        ]}
        align={["left", "right", "right", "right", "right", "right", "right", "right", "right"]}
        small
        rows={t.rows.map((x) => [
          x.combo,
          f2(x.CD),
          f0(x.T),
          f1(x.ft),
          f1(x.FtPrime),
          f1(x.fb),
          f1(x.FbStar),
          f3(x.eq1),
          f3(x.eq2),
        ])}
      />
      <TR
        desc="Adjusted tension design value"
        expr={
          <>
            F<sub>t</sub>' = F<sub>t</sub> × C<sub>D</sub> × C<sub>M</sub> × C<sub>t</sub> × C<sub>F</sub> × C
            <sub>i</sub> = {f0(m.Ft)} × {f2(g.CD)} × 1.00 × 1.00 × {f2(m.CFt)} × 1.00{eq(psi(g.FtPrime))}
          </>
        }
      />
      <TR
        desc="Governing interaction"
        expr={
          <>
            f<sub>t</sub>/F<sub>t</sub>' + f<sub>b</sub>/F<sub>b</sub>* = {f1(g.ft)}/{f1(g.FtPrime)} + {f1(g.fb)}/
            {f1(g.FbStar)}
            {eq(f3(Math.max(g.eq1, g.eq2)))} ({g.combo})
          </>
        }
        pass={Math.max(g.eq1, g.eq2) <= 1}
      />
      {nail ? (
        <>
          <SubHead title={`Heel joint — ${nail.label}, single shear, rafter face-nailed to joist (NDS 12.3)`} />
          <TR
            desc="Dowel bearing strength (D < 1/4 in.)"
            expr={
              <>
                F<sub>e</sub> = 16,600 G<sup>1.84</sup>
                {eq(psi(nail.Fem, 0))}
              </>
            }
          />
          <TR
            desc="Nail bending yield strength / reduction term"
            expr={
              <>
                F<sub>yb</sub>
                {eq(psi(nail.Fyb, 0))} ; R<sub>d</sub> = K<sub>D</sub>
                {eq(f2(nail.Rd))}
              </>
            }
          />
          <TR
            desc="Bearing lengths"
            expr={
              <>
                l<sub>s</sub>
                {eq(`${f2(nail.ls)} in`)} ; p{eq(`${f2(nail.p)} in`)} ; l<sub>m</sub>
                {eq(`${f2(nail.lm)} in`)}
              </>
            }
          />
          <TR
            desc="Yield modes (lb)"
            expr={
              <>
                I<sub>m</sub> {f0(nail.modes.Im)} · I<sub>s</sub> {f0(nail.modes.Is)} · II {f0(nail.modes.II)} · III
                <sub>m</sub> {f0(nail.modes.IIIm)} · III<sub>s</sub> {f0(nail.modes.IIIs)} · IV {f0(nail.modes.IV)}
              </>
            }
          />
          <TR
            desc="Reference lateral design value"
            expr={
              <>
                Z = <B>{`${f1(nail.Z)} lb`}</B> (Mode {nail.mode})
              </>
            }
          />
          <TR
            desc="Nails required (governing combination)"
            expr={
              <>
                n = T / (Z × C<sub>D</sub>){eq(f2(nail.required))} ; provided {nail.provided}
              </>
            }
            pass={nail.required <= nail.provided}
          />
          <VerdictLine
            pass={nail.required <= nail.provided}
            message={
              nail.required <= nail.provided
                ? "Heel joint nailing adequate for the tie force"
                : "Provide additional heel joint nails"
            }
          />
        </>
      ) : null}
    </>
  );
}

function DeflectionRows({ r, m }: { r: WoodMemberResult; m: SheetMeta }) {
  const d = r.design;
  const g = d.analysis.geometry;
  return (
    <>
      <SectionHead title={`Deflection — NDS 3.5; limits ${m.cycle.building} Table 1604.3`} />
      <TR
        desc="Modulus of elasticity for deflection"
        expr={
          <>
            E' = E × C<sub>M</sub> × C<sub>t</sub> × C<sub>i</sub>
            {eq(psi(d.factors.Eprime, 0))}
          </>
        }
      />
      <TR
        desc="Long-term deflection factor"
        expr={
          <>
            K<sub>cr</sub>
            {eq(f2(d.input.Kcr))} {d.input.Kcr === 1 ? "(immediate D + L per IBC Table 1604.3)" : "(NDS 3.5.2 creep)"}
          </>
        }
      />
      <TR
        desc="Limits (live / total)"
        expr={
          <>
            L / {fmt(d.input.defl.live, 0)} ; L / {fmt(d.input.defl.total, 0)}
            {d.deflection.some((x) => x.kind === "cantilever") ? " (cantilevers: L = 2 × overhang)" : ""}
          </>
        }
      />
      {d.deflection.map((x) => {
        const nm =
          x.kind === "cantilever"
            ? x.segment === 0
              ? "Left cantilever"
              : "Right cantilever"
            : `Span ${x.segment + 1 - (g.leftCantilever > 0 ? 1 : 0)}`;
        return <DeflOne key={x.segment} x={x} nm={nm} simple={d.simpleUDL} slope={!!d.input.cosSlope} />;
      })}
    </>
  );
}

function DeflOne({
  x,
  nm,
  simple,
  slope,
}: {
  x: WoodBeamResult["deflection"][number];
  nm: string;
  simple: boolean;
  slope: boolean;
}) {
  return (
    <>
      <SubHead
        title={`${nm} — L = ${f3(x.length)} ft${x.kind === "cantilever" ? `, limit length ${f3(x.limitLength)} ft` : ""}`}
      />
      <TR
        desc={`Live load deflection (${x.liveSource})`}
        expr={
          <>
            δ<sub>L</sub>
            {simple ? (
              <>
                {" "}
                = 5 w<sub>L</sub> L⁴ / (384 E' I{slope ? " cos θ" : ""})
              </>
            ) : null}
            {eq(`${f3(x.live)} in`)} ≤ δ<sub>lim</sub> = {f3(x.liveLimit)} in
          </>
        }
        pass={x.livePass}
      />
      <TR
        desc="Dead load deflection"
        expr={
          <>
            δ<sub>D</sub>
            {eq(`${f3(x.dead)} in`)}
          </>
        }
      />
      <TR
        desc={`Total deflection (${x.totalSource})`}
        expr={
          <>
            δ<sub>T</sub> = K<sub>cr</sub> δ<sub>D</sub> + δ<sub>L</sub>
            {eq(`${f3(x.total)} in`)} ≤ δ<sub>lim</sub> = {f3(x.totalLimit)} in
          </>
        }
        pass={x.totalPass}
      />
      <TR
        desc="Utilization (live / total)"
        expr={
          <>
            {f3(x.liveRatio)} / {f3(x.totalRatio)}
          </>
        }
      />
    </>
  );
}

function RafterBearing({ r }: { r: RafterResult }) {
  const checks = r.checks.filter((c) => c.name.startsWith("Bearing at") || c.name.startsWith("Bending on net section"));
  return (
    <>
      <SectionHead title="Rafter bearing and birdsmouth — NDS 3.10.2, 3.1.2" />
      <TR
        desc="Vertical reaction at plate (governing)"
        expr={
          <>
            R<sub>v</sub>
            {eq(`${f0(r.reactions[0].maxDown)} lb`)} ({r.reactions[0].maxDownCombo})
          </>
        }
      />
      {checks.map((c) => (
        <TR
          key={c.name}
          desc={c.name}
          expr={
            <>
              {f1(c.demand)} lb/in² ≤ {f1(c.capacity)} lb/in² — D/C {f3(c.ratio)} ({c.combo})
            </>
          }
          pass={c.pass}
        />
      ))}
      <TextRow italic>
        Bearing stress on the horizontal seat checked against F_c⊥' (conservative for load at an angle to grain, NDS
        3.10.3).
      </TextRow>
    </>
  );
}

export function WoodMemberSheet({
  m,
  r,
  index,
  total,
  received,
  connections,
}: {
  m: SheetMeta;
  r: WoodMemberResult;
  index: number;
  total: number;
  received: string[];
  connections?: string[];
}) {
  const d = r.design;
  const names = supportNames(r, d.analysis.supports.length);
  const ft = footers(m);
  const geomD: DiagramGeometry = { total: d.analysis.totalLength, supports: d.analysis.supports, names };
  // the reactions of a rafter are plate, ridge, then the supports between them
  const along = r.kind === "rafter" ? [r.reactions[0], ...r.reactions.slice(2), r.reactions[1]] : r.reactions;
  const reactionsText = along.map((x) => `R = ${f0(x.maxDown)} lb`);
  const materialStd =
    d.mat.kind === "sawn"
      ? `ANSI/AWC ${d.input.nds} and Supplement`
      : d.mat.kind === "glulam"
        ? `ANSI/AWC ${d.input.nds}; ANSI A190.1`
        : `ANSI/AWC ${d.input.nds}; manufacturer ESR`;
  const loadsForDiagram = d.analysis.byType ? Object.values(d.analysis.byType).flatMap((c) => c.loads) : [];
  const verifyItems = r.assumptions.filter((a) => a.verify);
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id={`sheet-${r.id}`}>
      <SheetTitle
        title={sheetTitle(r, d.input.nds)}
        subtitle={
          <>
            In accordance with ANSI/AWC {d.input.nds} using the ASD method — member {index} of {total}: {r.mark}
          </>
        }
      />
      <DesignBasis
        m={m}
        material={<>{materialStd}</>}
        tables={[d.mat.tableId, "ibc-1604.3", ...("windRoof" in r.input && r.input.windRoof ? ["asce7-30.3-2"] : [])]}
      />
      <GeometryRows r={r} />
      {r.kind === "rafter" ? (
        <RafterGeometry
          run={r.input.run}
          rise={r.input.rise}
          overhang={r.input.overhang}
          thetaDeg={r.geom.thetaDeg}
          slopedSpan={r.geom.slopedSpan}
          ridge={r.input.ridge === "board" ? "ridge board" : "structural ridge"}
          supports={r.input.supports}
        />
      ) : null}
      {r.kind === "stair" ? <StairGeometry r={r} /> : null}
      <MaterialRows d={d} checks={r.checks} />
      <FactorTable r={r} />
      <LoadLines lines={r.loadLines} />
      <LoadingDiagram
        g={geomD}
        loads={loadsForDiagram}
        reactions={reactionsText}
        note={r.kind === "rafter" ? "Loads shown perpendicular to the rafter along the sloped length." : undefined}
      />
      <ComboTable d={d} />
      <SectionHead title="Load path" />
      <TR desc="Loads received from" expr={<>{received.length ? received.join("; ") : "— (area loads only)"}</>} />
      <ReactionTable reactions={along} perFoot={r.kind !== "beam"} />
      <SectionHead title="Analysis" />
      <TR
        desc="Analysis"
        expr={
          <>
            Stiffness method, Euler–Bernoulli beam;{" "}
            {[
              ...(d.analysis.patterns.L || d.analysis.patterns.Lr
                ? ["floor / roof live load pattern-loaded per ASCE 7 §4.3.3"]
                : []),
              ...(d.analysis.patterns.S ? ["snow at full and half load by span per ASCE 7 §7.5"] : []),
            ].join("; ") || (d.analysis.segments.length > 1 ? "continuous over the supports" : "single span")}
          </>
        }
      />
      <ResultDiagrams g={geomD} d={d.diagrams} />
      {r.kind === "beam" && r.moving ? <MovingLoad mv={r.moving} /> : null}
      <SectionHead title="Strength in bending — NDS 3.3" />
      <BendingRows d={d} />
      {d.bendingNeg ? <BendingRows d={d} neg /> : null}
      <ShearRows d={d} />
      {r.kind === "rafter" ? <RafterBearing r={r} /> : <BearingRows d={d} names={names} />}
      <StabilityRows r={r} />
      <DeflectionRows r={r} m={m} />
      {r.kind === "stair" ? (
        <>
          {r.tread ? <TreadRows d={r.tread} /> : null}
          <SectionHead title="Riser, tread, width and rise of the flight — residential code limits" />
          {r.checks
            .filter((c) => c.category === "detailing")
            .map((c) => (
              <TR
                key={c.name}
                desc={c.name}
                expr={
                  <>
                    {f3(c.demand)} in ≤ {f3(c.capacity)} in
                  </>
                }
                pass={c.pass}
              />
            ))}
        </>
      ) : null}
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <Divider />
      <FinalSummary
        rows={[
          ["Selected member", <b key="s">{`${r.mark}: ${r.callout}`}</b>],
          ["Material", d.mat.speciesLabel],
          ["Governing load combination", r.governing.combo],
          [
            "Governing check",
            <span key="g">
              {r.governing.name} — D/C {f3(r.governing.ratio)} <Status pass={r.pass} />
            </span>,
          ],
          ["Deflection", govDeflection(r)],
          ["Reactions (max down)", r.reactions.map((x) => `${x.name} ${f0(x.maxDown)} lb`).join("; ")],
          [
            "Connections",
            [
              ...(r.kind === "ceilingJoist" && r.tension?.nail
                ? [
                    `Heel joint: ${r.tension.nail.provided} × ${r.tension.nail.label} (≥ ${f2(r.tension.nail.required)} required)`,
                  ]
                : []),
              ...(connections ?? []),
            ].join("; ") || `Bearing per framing schedule; toe-nailing per ${m.cycle.building} Table 2304.10.2`,
          ],
          [
            "Field verification",
            verifyItems.length ? <Flag key="f">{verifyItems.map((a) => a.item).join("; ")}</Flag> : "None",
          ],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <SpecificNotes flags={r.flags} />
      <LimitationNotes
        notes={[
          "ASD per NDS; ASCE 7 §2.4 combinations with C_D from NDS Table 2.3.2 for each combination.",
          "Floor and roof live loads (ASCE 7 §4.3.3) and snow (§7.5) pattern-loaded on continuous and cantilevered members.",
          "Shear checked at a distance d from the support face (NDS 3.4.3.1) except where a point load lies within d.",
          "Wind and seismic effects on this member are included only where entered as loads on this sheet.",
        ]}
      />
    </Sheet>
  );
}
