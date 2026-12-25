/**
 * Building lateral analysis sheet: the 3D rigid-diaphragm model of the building
 * (engine/lateral/building.ts) with:
 *  - model data;
 *  - modal periods and mass ratios;
 *  - static ELF / wind cases with accidental torsion;
 *  - story drift, torsional irregularity and P-delta checks;
 *  - the wall-line forces of the model against the forces used in the shear wall design.
 */

import { useMemo } from "react";
import { fmt } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project";
import { analyseProjectBuilding, type ProjectBuilding } from "@/engine/project/building";
import type { CaseId } from "@/engine/lateral/building";
import { DataTable, Flag, SectionHead, Sheet, SheetTitle, Status, TextRow, TR } from "../report/primitives";
import { FinalSummary, LimitationNotes } from "./blocks";
import { DesignBasis, f0, f2, f3, footers, rich, titleFields, type SheetMeta } from "./common";

const f4 = (v: number) => fmt(v, 4);
const pct = (v: number) => `${fmt(100 * v, 1)}%`;
const CASE_TEXT: Record<CaseId, string> = {
  "EX+": "ELF, X direction, center of mass +0.05 L_y",
  "EX-": "ELF, X direction, center of mass −0.05 L_y",
  "EY+": "ELF, Y direction, center of mass +0.05 L_x",
  "EY-": "ELF, Y direction, center of mass −0.05 L_x",
  WX: "Wind (MWFRS), X direction, at the plan center",
  WY: "Wind (MWFRS), Y direction, at the plan center",
};

export function BuildingSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const p = m.project;
  const run = useMemo((): { r?: ProjectBuilding; error?: string } => {
    try {
      return { r: analyseProjectBuilding(p, design) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [p, design]);
  const c = m.cycle;
  const head = (
    <SheetTitle
      title="Building lateral analysis — 3D rigid-diaphragm model"
      subtitle={<>Modal analysis, story drift, torsion and P-delta ({c.asce7} §12.8, §12.12)</>}
    />
  );
  const r = run.r;
  if (!r)
    return (
      <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-building">
        {head}
        <TextRow>
          <Flag>Building analysis could not be run: {run.error}</Flag>
        </TextRow>
      </Sheet>
    );

  const inp = r.input;
  const name = (id: string) => r.storyNames[id] ?? id;
  let z = 0;
  const levels = inp.stories.map((s) => (z += s.h));
  const ok = (pass: boolean, a = "OK", b = "FAIL") => (
    <Status key="s" pass={pass}>
      {pass ? a : b}
    </Status>
  );
  const driftWorst = r.drift.reduce((a, d) => (d.ratio > a.ratio ? d : a));
  const pdWorst = r.pdelta.reduce((a, d) => (d.theta > a.theta ? d : a));
  const torWorst = r.torsion.reduce((a, d) => (d.ratio > a.ratio ? d : a));
  const over = r.compare.filter((l) => l.modelE > 1.01 * l.designE || l.modelW > 1.01 * l.designW);
  const windCases = r.cases.filter((x) => x.kind === "wind");

  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-building">
      {head}
      <DesignBasis
        m={m}
        combos={
          <>
            {c.asce7} §12.8 (ELF), §12.8.6–12.8.7, §12.12; wind {c.asce7} Ch. 27 / 28 (MWFRS); forces at strength level,
            ρ = 1.0 for drift (§12.3.4.1)
          </>
        }
      />

      <SectionHead title="Analytical model" />
      <TR
        desc="Diaphragms"
        expr={rich(
          "Rigid, one per level; three DOFs at the center of mass: translations U_X and U_Y, rotation R_Z (diaphragm constraint)",
        )}
      />
      <TR
        desc="Wall lines"
        expr={rich(
          "Spring along the line between the diaphragm above and the level below; k = Σ Q_E / δ_xe of the designed shear walls on the line (secant stiffness at the strength-level demand)",
        )}
      />
      <TR
        desc="Mass"
        expr={rich(
          "m = W / g at each level, g = 386.1 in/s²; polar inertia m (L_x² + L_y²) / 12 (mass uniform over the plan)",
        )}
      />
      <TR
        desc={rich("Plan; C_d; I_e; Δ_a")}
        expr={rich(
          `L_x = ${f2(inp.plan.Lx)} ft, L_y = ${f2(inp.plan.Ly)} ft${inp.stories.map((s) => (s.plan && (s.plan.Lx !== inp.plan.Lx || s.plan.Ly !== inp.plan.Ly) ? ` (${s.name}: ${f2(s.plan.Lx)} × ${f2(s.plan.Ly)} ft)` : "")).join("")}; C_d = ${fmt(inp.Cd, 1)}; I_e = ${fmt(inp.Ie, 2)}; Δ_a = ${fmt(inp.driftFactor, 3)} h_sx (Table 12.12-1)`,
        )}
      />
      <TR
        desc="P-delta gravity load"
        expr={rich(
          `P_x = seismic weight at and above level x + floor live load ${f0(r.floorLive.psf)} psf (${r.floorLive.ref}) over the plan at floor levels; load factors 1.0 (§12.8.7)`,
        )}
      />
      <DataTable
        caption="Levels"
        small
        head={[
          "Story",
          "h_sx (ft)",
          "Level (ft)",
          "W (lb)",
          "CM x, y (ft)",
          "F_x (lb)",
          "Wind X (lb)",
          "Wind Y (lb)",
          "P_x (lb)",
        ].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right", "right", "right", "right", "right"]}
        rows={inp.stories.map((s, i) => [
          s.name,
          f2(s.h),
          f2(levels[i]),
          f0(s.W),
          `${f2(s.cm.x)}, ${f2(s.cm.y)}`,
          f0(s.Fx),
          f0(s.wind.X),
          f0(s.wind.Y),
          f0(r.pdelta.find((d) => d.storyId === s.id)!.Px),
        ])}
      />
      <DataTable
        caption="Wall lines (springs)"
        small
        head={["Story", "Line", "Dir.", "Position (ft)", "k (lb/in)"]}
        align={["left", "left", "center", "right", "right"]}
        rows={inp.lines.map((l) => [
          name(l.storyId),
          l.name,
          l.skew ? `${fmt(l.skew.angle, 1)}°` : l.dir,
          l.skew ? `${f2(l.skew.at.x)}, ${f2(l.skew.at.y)}` : f2(l.pos),
          f0(l.k),
        ])}
      />
      <DataTable
        caption="Story stiffness and center of rigidity"
        small
        head={["Story", "Σk_X (lb/in)", "Σk_Y (lb/in)", "CR x, y (ft)", "e_x, e_y (ft)"].map((h) => rich(h))}
        align={["left", "right", "right", "right", "right"]}
        rows={r.rigidity.map((g) => {
          const s = inp.stories.find((x) => x.id === g.storyId)!;
          return [
            name(g.storyId),
            f0(g.kX),
            f0(g.kY),
            `${f2(g.cr.x)}, ${f2(g.cr.y)}`,
            `${f2(s.cm.x - g.cr.x)}, ${f2(s.cm.y - g.cr.y)}`,
          ];
        })}
      />
      {r.skipped.length ? (
        <TextRow>
          <Flag>Wall lines not in the model: {r.skipped.join("; ")}</Flag>
        </TextRow>
      ) : null}

      <SectionHead title="Modal analysis" />
      <TR
        desc="Eigenproblem"
        expr={rich("K φ = ω² M φ (Jacobi); T = 2π / ω; effective mass ratio = (φᵀ M r)² / (φᵀ M φ Σm)")}
      />
      <DataTable
        caption="Periods and effective modal mass"
        small
        head={["Mode", "T (s)", "f (Hz)", "Dominant", "U_X", "U_Y", "R_Z", "ΣU_X", "ΣU_Y"].map((h) => rich(h))}
        align={["center", "right", "right", "center", "right", "right", "right", "right", "right"]}
        rows={(() => {
          let sx = 0;
          let sy = 0;
          return r.modes.map((md) => {
            sx += md.mass.X;
            sy += md.mass.Y;
            return [
              md.n,
              f4(md.T),
              f2(1 / md.T),
              md.dominant,
              pct(md.mass.X),
              pct(md.mass.Y),
              pct(md.mass.RZ),
              pct(sx),
              pct(sy),
            ];
          });
        })()}
      />
      <TR desc="Approximate period" expr={rich(`T_a = C_t h_nˣ = ${f3(r.Ta)} s (Eq. 12.8-7)`)} />
      <TR desc="Upper limit" expr={rich(`C_u T_a = ${f3(r.CuTa)} s (Table 12.8-1)`)} />
      <TR
        desc="Analytical period"
        expr={rich(`T_X = ${f3(r.T.X)} s, T_Y = ${f3(r.T.Y)} s (mode of largest mass ratio)`)}
      />
      <TR
        desc="Period used for ELF"
        expr={rich(
          `T = T_a = ${f3(r.Ta)} s retained (§12.8.2 permits T ≤ C_u T_a)${Math.min(r.T.X, r.T.Y) > r.Ta ? "; the analytical period is longer, so T_a is conservative" : ""}`,
        )}
      />

      <SectionHead title="Static load cases" />
      <DataTable
        small
        head={["Case", "Description", "Eccentricity at roof (ft)", "Base shear (lb)"]}
        align={["center", "left", "right", "right"]}
        rows={r.cases.map((x) => [
          x.id,
          rich(CASE_TEXT[x.id]),
          f2(x.ecc),
          f0(inp.stories.reduce((a, s) => a + (x.kind === "seismic" ? s.Fx : s.wind[x.dir]), 0)),
        ])}
      />
      <DataTable
        caption="Story response (elastic, first order)"
        small
        head={["Case", "Story", "u CM (in)", "θ_z (rad)", "Drift CM (in)", "Drift edges (in)", "δ_max/δ_avg"].map((h) =>
          rich(h),
        )}
        align={["center", "left", "right", "right", "right", "right", "right"]}
        rows={r.cases.flatMap((x) =>
          x.stories.map((s) => [
            x.id,
            name(s.id),
            f4(s.u),
            s.rz.toExponential(2),
            f4(s.drift),
            `${f4(s.edges[0])} / ${f4(s.edges[1])}`,
            Number.isFinite(s.ratio) ? f3(s.ratio) : "—",
          ]),
        )}
      />

      <SectionHead title="Story drift (§12.8.6, §12.12.1)" />
      <TR
        desc="Design story drift"
        expr={rich(
          "Δ = C_d δ_xe / I_e (Eq. 12.8-15), δ_xe = largest story drift at the plan edges over the ELF cases (≥ the drift at the center of mass)",
        )}
      />
      <DataTable
        small
        head={["Story", "Dir.", "Case", "δ_xe (in)", "Δ (in)", "Δ_a (in)", "Δ / Δ_a", "Result"].map((h) => rich(h))}
        align={["left", "center", "center", "right", "right", "right", "right", "center"]}
        rows={r.drift.map((d) => [
          name(d.storyId),
          d.dir,
          d.case,
          f4(d.dxe),
          f3(d.delta),
          f3(d.allow),
          f3(d.ratio),
          ok(d.pass),
        ])}
      />

      <SectionHead title="Torsional irregularity (Table 12.3-1, Type 1a / 1b)" />
      <DataTable
        small
        head={["Story", "Dir.", "Case", "δ_max / δ_avg", "Irregularity"].map((h) => rich(h))}
        align={["left", "center", "center", "right", "left"]}
        rows={r.torsion.map((t) => [
          name(t.storyId),
          t.dir,
          t.case,
          Number.isFinite(t.ratio) ? f3(t.ratio) : "—",
          t.type === "none" ? (
            "None (≤ 1.2)"
          ) : (
            <Flag key="f">{t.type === "1b" ? "Type 1b, extreme (> 1.4)" : "Type 1a (> 1.2)"}</Flag>
          ),
        ])}
      />
      {torWorst.type !== "none" ? (
        <TextRow>
          <Flag>
            Torsional irregularity Type {torWorst.type} in the rigid-diaphragm model. Table 12.3-1 applies Type 1a / 1b
            only where the diaphragms are rigid or semirigid.{" "}
            {
              {
                flexible: "The shear walls are designed with the flexible-diaphragm distribution.",
                rigid: "The shear walls are designed with the accidental torsion multiplied by Aₓ (§12.8.4.3).",
                envelope:
                  "The shear walls are designed for the larger force of the flexible distribution and of the rigid distribution with Aₓ (§12.8.4.3).",
                semirigid: "The referenced sections apply (amplification Aₓ, §12.8.4.3).",
              }[p.lateral?.distribution ?? "flexible"]
            }
          </Flag>
        </TextRow>
      ) : null}

      <SectionHead title="P-delta effects (§12.8.7)" />
      <TR desc="Stability coefficient" expr={rich("θ = P_x Δ I_e / (V_x h_sx C_d) (Eq. 12.8-16)")} />
      <TR
        desc="Limit"
        expr={rich(
          `θ_max = 0.5 / (β C_d) = ${f3(pdWorst.thetaMax)} ≤ 0.25 (Eq. 12.8-17), β = 1.0 (conservative); θ ≤ 0.10: P-delta need not be considered`,
        )}
      />
      <DataTable
        small
        head={["Story", "Dir.", "P_x (lb)", "V_x (lb)", "Δ (in)", "θ", "1/(1−θ)", "(K − K_G) analysis", "Result"].map(
          (h) => rich(h),
        )}
        align={["left", "center", "right", "right", "right", "right", "right", "right", "center"]}
        rows={r.pdelta.map((d) => [
          name(d.storyId),
          d.dir,
          f0(d.Px),
          f0(d.Vx),
          f3(d.delta),
          f4(d.theta),
          f3(d.ad),
          Number.isFinite(d.analysis) ? f3(d.analysis) : "unstable",
          d.status === "ignore" ? (
            ok(true, "≤ 0.10 OK")
          ) : d.status === "amplify" ? (
            <Flag key="f">Amplify by 1/(1−θ)</Flag>
          ) : (
            ok(false, "", "θ > θ_max")
          ),
        ])}
      />

      <SectionHead title="Wall-line forces — 3D model vs shear wall design" />
      <TR
        desc="Comparison"
        expr={rich(
          `Strength-level line force: envelope of the ELF cases (Q_E, without ρ) and of the wind cases, against the force used in the design (${p.lateral?.distribution ?? "flexible"} distribution)`,
        )}
      />
      <DataTable
        small
        head={[
          "Story",
          "Line",
          "Dir.",
          "Q_E design (lb)",
          "Q_E model (lb)",
          "W design (lb)",
          "W model (lb)",
          "Result",
        ].map((h) => rich(h))}
        align={["left", "left", "center", "right", "right", "right", "right", "center"]}
        rows={r.compare.map((l) => [
          name(l.storyId),
          l.name,
          l.dir,
          f0(l.designE),
          f0(l.modelE),
          f0(l.designW),
          f0(l.modelW),
          l.modelE > 1.01 * l.designE || l.modelW > 1.01 * l.designW ? (
            <Flag key="f">Model {pct(Math.max(l.modelE / l.designE, l.modelW / l.designW) - 1)} higher</Flag>
          ) : (
            ok(true, "Design ≥ model")
          ),
        ])}
      />

      <SectionHead title="Wind story drift (information)" />
      <DataTable
        small
        head={["Story", "Case", "Drift (in)", "h_sx / drift"].map((h) => rich(h))}
        align={["left", "center", "right", "right"]}
        rows={windCases.flatMap((x) =>
          x.stories.map((s, i) => [
            name(s.id),
            x.id,
            f4(s.driftMax),
            s.driftMax > 0 ? `H/${f0((inp.stories[i].h * 12) / s.driftMax)}` : "—",
          ]),
        )}
      />

      <FinalSummary
        rows={[
          ["Model", `${inp.stories.length} level(s), ${inp.lines.length} wall lines, rigid diaphragms`],
          ["Fundamental periods", rich(`T_X = ${f3(r.T.X)} s, T_Y = ${f3(r.T.Y)} s; C_u T_a = ${f3(r.CuTa)} s`)],
          [
            "Governing story drift",
            <>
              {rich(
                `${name(driftWorst.storyId)}, ${driftWorst.dir} (${driftWorst.case}): Δ = ${f3(driftWorst.delta)} in ≤ Δ_a = ${f3(driftWorst.allow)} in, ratio ${f3(driftWorst.ratio)} — `,
              )}
              {ok(driftWorst.pass)}
            </>,
          ],
          [
            "P-delta",
            <>
              θ = {f4(pdWorst.theta)} (largest: {name(pdWorst.storyId)}, {pdWorst.dir}) —{" "}
              {pdWorst.status === "ignore"
                ? ok(true, "≤ 0.10, P-delta need not be considered")
                : pdWorst.status === "amplify"
                  ? "amplify displacements and forces by 1/(1−θ)"
                  : ok(false, "", "exceeds θ_max, potentially unstable — redesign")}
            </>,
          ],
          [
            "Torsion",
            torWorst.type === "none" ? `δ_max/δ_avg = ${f3(torWorst.ratio)} ≤ 1.2` : `Type ${torWorst.type} — see note`,
          ],
          [
            "Wall-line forces",
            over.length ? (
              <Flag key="f">
                3D model exceeds the design force on {over.map((l) => l.name).join(", ")} — EOR review
              </Flag>
            ) : (
              "Design forces envelope the 3D model on every line"
            ),
          ],
        ]}
      />
      <LimitationNotes
        notes={[
          "Wall-line stiffness is the secant stiffness of the designed shear walls at their strength-level demand, from the shear wall deflection computed in each wall design (SDPWS).",
          "The diaphragms are modeled rigid. A flexible-diaphragm design (tributary distribution) is valid where the diaphragm idealization of §12.3.1 permits it; this model then serves as a cross-check of the line forces.",
          "Wind is applied at the plan center without the torsional wind load cases; check them where the building is not exempt.",
          "Story drift is checked under the ELF forces with T = T_a. The ELF base shear governs; no response-spectrum analysis is performed.",
          "Mass is uniform over the rectangular plan at each level. P_x uses unfactored dead and floor live loads; roof snow is included only as far as it is entered in the seismic weight.",
        ]}
      />
    </Sheet>
  );
}
