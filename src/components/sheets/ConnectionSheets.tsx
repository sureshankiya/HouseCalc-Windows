/**
 * Connection sheets — WC-# bolted / lag-screwed wood connections (NDS Ch. 12) and SCN-# steel
 * shear connections (AISC 360) — in the Tedds-style layout: design basis, the calculation steps
 * the engine recorded, the connection detail as issued on the drawings, checks and summary.
 */

import { fmt } from "@/engine/core/fmt";
import type { SteelConnectionResult } from "@/engine/members/steelConnection";
import type { CalcStep, WoodConnectionResult } from "@/engine/members/woodConnection";
import { steelConnection, woodConnection } from "@/lib/details";
import { DetailFigure } from "../report/DetailFigure";
import { B, DataTable, SectionHead, TR } from "../report/primitives";
import { AssumptionRows, ChecksSummary, FinalSummary, LimitationNotes, MemberResult } from "./blocks";
import { DesignBasis, f2, f3, rich, type SheetMeta } from "./common";
import { Frame, verifyText } from "./Phase3Sheets";

function Steps({ steps }: { steps: CalcStep[] }) {
  return (
    <>
      {steps.map((s, i) =>
        "head" in s ? (
          <SectionHead key={i} title={s.head} />
        ) : (
          <TR key={i} desc={<>{rich(s.desc)}</>} expr={<>{rich(s.expr)}</>} pass={s.pass} />
        ),
      )}
    </>
  );
}

export function ConnectionSheet({
  m,
  r,
  index,
  total,
}: {
  m: SheetMeta;
  r: WoodConnectionResult | SteelConnectionResult;
  index: number;
  total: number;
}) {
  const wood = r.kind === "woodConnection";
  const c = m.cycle;
  return (
    <Frame
      m={m}
      r={r}
      title={wood ? `${r.title} (${c.nds} Ch. 11–12)` : `${r.title} (${c.aisc360})`}
      subtitle={
        <>
          Connection {index} of {total}: {r.mark}
        </>
      }
    >
      <DesignBasis
        m={m}
        material={
          wood ? (
            <>
              ANSI/AWC {c.nds} with {c.ndsSupplement}; ASD
            </>
          ) : (
            <>{c.aisc360}; AISC Manual Part 10</>
          )
        }
        combos={
          wood ? (
            <>{c.asce7} §2.4 (ASD), C_D per combination</>
          ) : (
            <>
              {c.asce7} {r.input.method === "LRFD" ? "§2.3 (LRFD)" : "§2.4 (ASD)"}
            </>
          )
        }
      />
      <SectionHead title="Connection" />
      <TR desc="Mark" expr={<B>{`${r.mark} — ${r.callout}`}</B>} />
      {r.input.description ? <TR desc="Location" expr={<>{r.input.description}</>} /> : null}
      <TR desc="Load from" expr={<>{r.input.source || "entered loads"}</>} />
      <DataTable
        caption="Load on the connection by type (unfactored)"
        head={["D", "L", "Lr", "S", "W", "E"].map((t) => `${t} (lb)`)}
        rows={[(["D", "L", "Lr", "S", "W", "E"] as const).map((t) => fmt(r.input.R[t], 0))]}
        align={["right", "right", "right", "right", "right", "right"]}
        small
      />
      <DetailFigure d={wood ? woodConnection(r) : steelConnection(r)} />
      <Steps steps={r.steps} />
      {wood ? (
        <DataTable
          caption="Fastener group by combination (ASD)"
          head={["Combination", "C_D", "P (lb)", "n_f Z' (lb)", "D/C"].map((h) => rich(h))}
          rows={r.rows.map((k) => [k.combo, f2(k.CD), fmt(k.P, 0), fmt(k.capacity, 0), f3(k.ratio)])}
          align={["left", "right", "right", "right", "right"]}
          small
        />
      ) : null}
      <ChecksSummary checks={r.checks} />
      <MemberResult r={r} />
      <FinalSummary
        rows={[
          ["Connection", r.callout],
          wood
            ? [
                "Fastener value",
                rich(`Z = ${fmt(r.Z, 0)} lb (mode ${r.mode}); C_g = ${f3(r.Cg)}; C_Δ = ${f3(r.CDelta)}`),
              ]
            : ["Reaction", rich(`${r.input.method === "LRFD" ? "R_u" : "R_a"} = ${f2(r.Ru)} kip (${r.combo})`)],
          ["Governing check", `${r.governing.name} — D/C ${f3(r.governing.ratio)}`],
          ["Field / EOR verification", verifyText(r)],
        ]}
      />
      <AssumptionRows items={r.assumptions} />
      <LimitationNotes
        notes={[
          ...r.flags,
          wood
            ? "Withdrawal and combined lateral + withdrawal loading not included; fasteners in side grain only."
            : "Support element local strength, coped-beam limit states and beam web shear are outside this connection check.",
        ]}
      />
    </Frame>
  );
}
