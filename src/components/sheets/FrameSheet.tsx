/**
 * 3D frame analysis sheet: the whole placed structure solved at once (src/lib/frameModel.ts) and checked
 * against the member-by-member design — model, loads, combinations, member forces, design vs frame,
 * support reactions, and the final result for each member with the frame's forces.
 */

import { Fragment, useContext, useMemo } from "react";
import { fmt } from "@/engine/core/fmt";
import type { ProjectDesign } from "@/engine/project";
import {
  combineCases,
  lateralNotes,
  lateralTables,
  vectorOf,
  type LateralCase,
  type LateralTable,
} from "@/lib/frameLateral";
import { useFrame } from "@/lib/background";
import { analyseFrame, statics, type FrameResult, type FrameSupport, type MemberCompare } from "@/lib/frameModel";
import { castFailures, castRatios, castTables } from "@/lib/frameConcrete";
import { soilNotes, soilTables, stripWorst, type StripResult } from "@/lib/frameSoil";
import {
  AnalyticalFigure,
  AxialFigure,
  DeflectedFigure,
  deflCombo,
  Figure,
  MomentFigure,
  OverturningFigure,
  PressureFigure,
  RatioFigure,
  RatioLegend,
  ReactionFigure,
  ShearFigure,
} from "./FrameFigures";
import {
  B,
  DataTable,
  Flag,
  LiveContext,
  SectionHead,
  Sheet,
  SheetTitle,
  Status,
  TextRow,
  TR,
} from "../report/primitives";
import { Plot } from "../report/diagrams";
import { DC } from "../report/diagramColors";
import { DesignBasis, f0, f2, footers, titleFields, type SheetMeta } from "./common";

/** the wind, seismic and soil tables of the frame, with OK / FAIL */
function CheckTables({ tables }: { tables: LateralTable[] }) {
  return tables.map((t) => (
    <Fragment key={t.title}>
      <SectionHead title={t.title} />
      <DataTable
        small
        head={t.head}
        align={t.align}
        rows={t.rows.map((q) => [
          ...q.cells.map((c, i) =>
            i < 2 && c.length < 16 ? (
              <span key={i} className="whitespace-nowrap">
                {c}
              </span>
            ) : (
              c
            ),
          ),
          ...(q.pass === undefined
            ? []
            : [
                <Status key="s" pass={q.pass}>
                  {q.pass ? "OK" : "FAIL"}
                </Status>,
              ]),
        ])}
      />
    </Fragment>
  ));
}

const loc = (c: { mark: string; k: number }) => `${c.mark}${c.k ? ` (loc. ${c.k + 1})` : ""}`;
const diff = (c: MemberCompare) => (Math.abs(c.design) < 1 ? 0 : (c.frame - c.design) / Math.abs(c.design));

const ratioOf = (s: StripResult) => {
  const q = stripWorst(s)[1];
  return q.demand / q.capacity;
};

/** which frame quantity the member design's governing check scales with */
function governs(name: string): "M" | "V" | "P" | undefined {
  const n = name.toLowerCase();
  // deflection is linear in the load, like the moment
  if (n.includes("bending") || n.includes("flexur") || n.includes("moment") || n.includes("deflection")) return "M";
  // bearing at a support is the reaction: the end shear of a beam (a post has only its axial load)
  if (n.includes("shear") || n.includes("bearing at")) return "V";
  if (n.includes("compression") || n.includes("axial") || n.includes("bearing") || n.includes("buckling")) return "P";
  return undefined;
}

/** the strip nearest its limit: pressure (ASD), shear and moment (strength) along its length */
function StripDiagrams({ s }: { s: StripResult }) {
  const g = { total: s.L, supports: [], names: [] };
  return (
    <>
      <SectionHead title={`${loc(s)} — strip footing with the highest D/C, along its length`} />
      <Plot
        {...{ g, xs: s.x, hi: s.q, lo: s.qMin, color: DC.pressure, up: -1, digits: 0, unit: "psf", dashLo: true }}
        title={`Soil pressure (psf), ASD — allowable ${f0(s.pressure.capacity)} psf; dashed: least`}
      />
      <Plot
        {...{ g, xs: s.xs, hi: s.Vmax, lo: s.Vmin, color: DC.shear, up: 1, digits: 0, unit: "lb" }}
        title={`Shear force Vu (lb), strength — φVn = ${f0(s.shear.capacity)} lb`}
      />
      <Plot
        {...{ g, xs: s.xs, hi: s.Mmax, lo: s.Mmin, color: DC.moment, up: -1, digits: 0, unit: "lb-ft" }}
        title={`Bending moment Mu (lb-ft), strength — φMn where it governs = ${f0(s.bottom.capacity)} lb-ft bottom, ${f0(s.top.capacity)} lb-ft top`}
      />
      <TextRow italic>
        Envelopes of all combinations; soil pressure and sagging moment (tension at the bottom) plotted below the axis.
      </TextRow>
    </>
  );
}

export function FrameSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const p = m.project;
  const live = useContext(LiveContext);
  const later = useFrame(p, design, live);
  const run = useMemo((): { r?: FrameResult; error?: string } => {
    if (live) return { r: later.frame, error: later.error };
    try {
      return { r: analyseFrame(p, design) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [p, design, live, later.frame, later.error]);
  const r = run.r;
  const head = (
    <SheetTitle
      title="3D frame analysis"
      subtitle={
        r?.lateral ? (
          <>Structure solved as one frame under gravity, wind and seismic; member-by-member design checked against it</>
        ) : (
          <>Gravity system solved as one structure; member-by-member design checked against it</>
        )
      }
    />
  );
  if (!r)
    return (
      <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-frame">
        {head}
        <TextRow>
          {later.busy ? "Solving the 3D frame…" : <Flag>Frame analysis could not be run: {run.error}</Flag>}
        </TextRow>
      </Sheet>
    );

  const md = r.model;
  const dc = deflCombo(r);
  const size = Math.max(...md.nodes.map((n) => n.x), 1) - Math.min(...md.nodes.map((n) => n.x));
  // the largest displacement drawn at about 4% of the building plan size
  const dscale = dc && Math.abs(dc.max) > 1e-6 ? Math.max(1, Math.round((0.04 * size * 12) / Math.abs(dc.max))) : 1;
  const count = (role: string) => md.info.filter((i) => i.role === role).length;
  const objs = (role: string) => md.objs.filter((o) => o.role === role && o.els.some((e) => e >= 0));
  const translational = r.sol.auto.filter((a) => a.dof < 3);
  const added = md.supports.filter((s) => s.why !== "footing");
  const groups = new Map<string, { mark: string; why: string; on?: string; nodes: number[]; asd: number }>();
  for (const s of added) {
    const k = `${s.mark}|${s.why}|${s.on ?? ""}`;
    const g = groups.get(k) ?? { mark: s.mark, why: s.why, on: s.on, nodes: [], asd: 0 };
    g.nodes.push(s.node);
    groups.set(k, g);
  }
  for (const g of groups.values()) {
    const v = vectorOf(r.ix, (i) => g.nodes.reduce((s, n) => s + r.sol.cases[i].R[n][2], 0));
    g.asd = Math.max(...r.combos.map((c) => combineCases(v, c)));
  }

  // applied load and reactions by case (equilibrium)
  const caseRows = statics(r).map(({ id, applied, direct, R, ok }) => [
    id,
    f0(applied),
    f0(direct),
    f0(R),
    f0(Math.abs(R - applied) < 0.5 ? 0 : R - applied),
    <Status key="x" pass={ok}>
      {ok ? "OK" : "CHECK"}
    </Status>,
  ]);

  // member forces (frame, ASD envelope)
  const beamRows = objs("beam").map((o) => {
    const e = r.elements.get(o.key)!;
    const Mx = Math.max(...e.Mmax);
    const Mn = Math.min(...e.Mmin);
    const V = Math.max(...e.Vmax.map(Math.abs), ...e.Vmin.map(Math.abs));
    const d = e.defl.reduce((s, v) => (Math.abs(v) > Math.abs(s) ? v : s), 0);
    return [loc({ mark: o.inst.m.mark, k: o.inst.k }), f2(o.L), f0(Mx), Mn < -1 ? f0(Mn) : "—", f0(V), f2(d)];
  });
  const postRows = r.compare.filter((c) => c.quantity.startsWith("P axial")).map((c) => [loc(c), f0(c.frame), c.combo]);

  // final: each designed member with the frame's forces (D/C scaled from its governing check)
  // concrete cast together has its own checks with the frame moments
  const own = r.concrete ? castRatios(r.concrete) : new Map<string, number>();
  const singles = r.compare.filter((c) => c.kind !== "footing" && !own.has(c.memberId));
  const finals = [...new Set(singles.map((c) => c.memberId))].flatMap((id) => {
    const res = design.outcomes.get(id)?.result;
    if (!res) return [];
    const rows = r.compare.filter((c) => c.memberId === id);
    const g = governs(res.governing.name);
    const pick = rows.filter((c) =>
      g === "M"
        ? c.quantity.startsWith("M max")
        : g === "V"
          ? c.quantity.startsWith("|V|")
          : g === "P"
            ? c.quantity.startsWith("P")
            : true,
    );
    const worst = (pick.length ? pick : rows).reduce((a, c) => (diff(c) > diff(a) ? c : a));
    const factor = Math.abs(worst.design) < 1 ? 1 : Math.max(0, worst.frame / worst.design);
    const dc = res.governing.ratio * factor;
    return [
      {
        id,
        mark: res.mark,
        callout: res.callout,
        check: res.governing.name,
        dcDesign: res.governing.ratio,
        worst,
        factor,
        dc,
      },
    ];
  });
  const fails = finals.filter((f) => f.dc > 1);

  // node and element data (analysis input), node reactions (output)
  const supAt = new Map(md.supports.map((s) => [s.node, s]));
  const supName = (s: FrameSupport) =>
    s.why === "footing"
      ? loc({ mark: s.mark, k: s.k ?? 0 })
      : `${s.mark} (${s.why === "gap" ? "added: gap" : "covered"})`;
  const DOF = ["UX", "UY", "UZ", "RX", "RY", "RZ"];
  const nodeRows = md.nodes.map((n, i) => {
    const s = supAt.get(i);
    return [
      i + 1,
      f2(n.x),
      f2(n.y),
      f2(n.z),
      [...DOF.filter((_, q) => n.fix?.[q]), ...(n.kz ? [`UZ spring ${f0(n.kz)} lb/in`] : [])].join(" ") || "—",
      s ? s.why === "gap" ? <Flag key="s">{supName(s)}</Flag> : supName(s) : "",
    ];
  });
  const TYPE = { beam: "Beam", post: "Post", pier: "Studs", plate: "Top plate", footing: "Footing" } as const;
  const objRole = new Map(md.objs.map((o) => [o.key, o.role]));
  const masonry = new Set(md.objs.filter((o) => o.inst.m.kind === "masonryWall").map((o) => o.key));
  const elRows = md.els.map((e, k) => {
    const inf = md.info[k];
    const ri = !!e.relI?.[5];
    const rj = !!e.relJ?.[5];
    const type =
      inf.role === "post" && objRole.get(inf.key) === "wall"
        ? "Gable post"
        : masonry.has(inf.key)
          ? inf.role === "pier"
            ? "Masonry pier"
            : "Top of wall"
          : inf.role === "plate" && e.Iz > 20
            ? "Header (wall)"
            : TYPE[inf.role];
    return [
      k + 1,
      loc({ mark: inf.mark, k: Number(inf.key.slice(inf.key.lastIndexOf("#") + 1)) }),
      type,
      e.i + 1,
      e.j + 1,
      f2(r.sol.axes[k].L),
      fmt(e.A, 1),
      fmt(e.Iz, 1),
      f0(e.E / 1000),
      ri && rj ? "i, j" : ri ? "i" : rj ? "j" : "—",
    ];
  });
  const reactRows = r.reactions.map(({ support: s, v }) => {
    let best = { P: -Infinity, combo: "" };
    let least = Infinity;
    for (const c of r.combos) {
      const P = combineCases(v, c);
      if (P > best.P) best = { P, combo: c.label };
      least = Math.min(least, P);
    }
    return [
      s.node + 1,
      s.why === "gap" ? <Flag key="s">{supName(s)}</Flag> : supName(s),
      f0(v.D),
      f0(v.L),
      f0(v.Lr),
      f0(v.S),
      f0(best.P),
      best.combo,
      ...(r.lateral ? [f0(least)] : []),
    ];
  });
  // wind and seismic: the case of each direction that governs at ASD level
  const has = (c: string) => md.cases.some((q) => q.id === c);
  const total = (c: LateralCase) => md.shear.reduce((s, w) => s + (w.V[c] ?? 0), 0);
  const figures = (["X", "Y"] as const).flatMap((d): LateralCase[] => {
    const [E, W] = [`E${d}`, `W${d}`] as LateralCase[];
    return !has(E) && !has(W) ? [] : [0.7 * total(E) >= 0.6 * total(W) ? E : W];
  });
  const weak = (r.soil?.strips ?? []).filter((s) => !s.pass);
  const strip = r.soil?.strips.length ? r.soil.strips.reduce((a, b) => (ratioOf(b) > ratioOf(a) ? b : a)) : undefined;
  const lateralFigures = r.lateral ? figures.length : 0;
  const tables = r.lateral ? lateralTables(r.lateral, r.footings) : [];
  const over = [
    ...new Set(tables.flatMap((t) => t.rows.filter((q) => q.id && q.pass === false).map((q) => q.cells[0]))),
  ];
  const higher = r.compare.filter((c) => diff(c) > 0.05);
  const within = r.compare.filter((c) => Math.abs(diff(c)) <= 0.05).length;

  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-frame">
      {head}
      <DesignBasis
        m={m}
        combos={`ASCE 7 §2.4.1${r.lateral ? " and §2.4.5" : ""} ASD combinations (${r.lateral ? "gravity, wind and seismic" : "gravity"}: ${md.cases.map((c) => c.id).join(", ")})`}
      />

      <SectionHead title="Analysis method" />
      <TR
        desc="Method"
        expr="Linear-elastic 3D frame, direct stiffness method; 2-node beam-column elements, 6 DOF per node"
      />
      <TR desc="Solver" expr="Skyline LDLᵀ after reverse Cuthill-McKee ordering; one solution per load case" />
      <TR desc="Member end releases" expr="Static condensation (pinned ends: My, Mz released)" />
      <TR desc="Member loads" expr="Partial trapezoidal and point loads, exact fixed-end forces" />

      <SectionHead title="Model" />
      <TR desc="Nodes / equations" expr={`${md.nodes.length} nodes; ${r.sol.dofs} equations`} />
      <TR
        desc="Frame members"
        expr={`${count("beam")} beam elements (${objs("beam").length} beam locations), ${count("post")} posts / columns, ${count("pier")} wall piers, ${count("plate")} top-plate / header elements${md.soil ? `, ${count("footing")} strip footing elements` : ""}`}
      />
      <TR
        desc="Supports"
        expr={`${md.supports.filter((s) => s.why === "footing").length} on footings${md.soil ? `, on ${md.soil.springs.length} soil springs` : ""}; ${added.length} added by the frame (listed below)`}
      />
      <TR
        desc="Stability"
        expr={
          translational.length ? (
            <Flag>{translational.length} translation(s) without stiffness restrained — model unstable there</Flag>
          ) : (
            <>No mechanism; {r.sol.auto.length} rotations with no stiffness (pinned ends) restrained</>
          )
        }
        pass={translational.length ? false : true}
      />

      <SectionHead title="Analytical model" />
      <Figure
        n={1}
        title="3D analytical model (isometric)"
        note={`Beams and posts heavy, wall top plates / headers and stud piers light, joist / rafter / truss areas dashed with their span direction; ${md.soil ? "strip footings on soil springs gray; " : ""}▲ black: ${md.soil ? "pad on a soil spring" : "footing support"}, orange: support added by the frame (warning)`}
      >
        <AnalyticalFigure r={r} p={p} />
      </Figure>
      <SectionHead title="Design assumptions" />
      {md.notes.map((n) => (
        <TextRow key={n}>{n}</TextRow>
      ))}
      <TextRow>
        Beams continuous along their design span with pinned ends; posts and columns pinned
        {r.concrete ? " (concrete cast together: rigid joints)" : ""}; walls as stud piers at ≤ 4 ft
        {md.soil ? " (≤ 2 ft on a footing)" : ""} and at every bearing under a top-plate chain (the header over
        openings); footings {md.soil ? "on soil springs" : "as pinned supports"}. A header drawn as its own member in a
        wall bears on the jamb studs at its elevation, with cripples from the top plates down to it; the wall's own load
        over the header goes to the jambs. A ridge beam above a wall's top plate bears on a post in the gable-end
        framing. Loads are each member's own loads (the design with all links removed); the links are replaced by the
        connections found in the plan geometry.
      </TextRow>
      <TextRow>
        Section properties from the member sizes: wood E from the member design where available, else 1,600,000 psi;
        studs 1,400,000 psi; steel E = 29,000 ksi, G = 11,200 ksi. Deflections are absolute (support movement included).
      </TextRow>

      <SectionHead title="Load cases and equilibrium" />
      <DataTable
        head={[
          "Case",
          "Applied to frame (lb)",
          "Areas straight to footings (lb)",
          "Σ reactions (lb)",
          "Difference (lb)",
          "Equilibrium",
        ]}
        align={["left", "right", "right", "right", "right", "center"]}
        small
        rows={caseRows}
      />

      <SectionHead title="Load combinations" />
      <DataTable small head={["Combination", "Reference"]} rows={r.combos.map((c) => [c.label, `ASCE 7 ${c.ref}`])} />

      <SectionHead title="Beam forces — 3D frame (ASD envelope)" />
      <DataTable
        small
        head={["Beam", "Span (ft)", "M max + (lb-ft)", "M min − (lb-ft)", "|V| max (lb)", "Δ max (in)"]}
        align={["left", "right", "right", "right", "right", "right"]}
        rows={beamRows}
      />
      {postRows.length ? (
        <>
          <SectionHead title="Post and column axial loads — 3D frame" />
          <DataTable
            small
            head={["Post / column", "P max compression (lb)", "Combination"]}
            align={["left", "right", "left"]}
            rows={postRows}
          />
        </>
      ) : null}

      {dc ? (
        <Figure
          n={2}
          title={`Deflected shape — ${dc.combo.label}`}
          note={`Deflected beams and posts, undeformed model gray; displacements × ${f0(dscale)}; maximum vertical displacement ${f2(Math.abs(dc.max))} in at node ${dc.node + 1}`}
        >
          <DeflectedFigure r={r} combo={dc.combo} scale={dscale} />
        </Figure>
      ) : null}
      <Figure
        n={3}
        title="Bending moment, ASD envelope (kip-ft)"
        note="Drawn in each beam's vertical plane: sagging (+) below the beam, hogging (−) above; maximum labeled where there is room, all values in the table above"
      >
        <MomentFigure r={r} />
      </Figure>
      <Figure
        n={4}
        title="Shear force, ASD envelope (kips)"
        note="Drawn in each beam's vertical plane, positive up; maximum |V| labeled where there is room, all values in the table above"
      >
        <ShearFigure r={r} />
      </Figure>
      <Figure
        n={5}
        title="Axial compression, ASD envelope (kips)"
        note="Posts, wall piers (stud groups), jamb studs, cripples and gable posts; line weight by the force; posts and the larger forces labeled"
      >
        <AxialFigure r={r} />
      </Figure>
      <SectionHead title="Member design vs 3D frame" />
      <TextRow>
        Same gravity ASD combinations, no live-load patterning in either. Difference = (frame − design) / design.{" "}
        {within} of {r.compare.length} quantities agree within 5%; {higher.length} are higher in the frame.
      </TextRow>
      <DataTable
        small
        head={["Member", "Quantity", "Member design", "3D frame", "Difference", "Frame combination"]}
        align={["left", "left", "right", "right", "right", "left"]}
        rows={r.compare.map((c) => {
          const d = diff(c);
          const txt = Math.abs(c.design) < 1 ? "—" : `${d >= 0 ? "+" : ""}${fmt(100 * d, 1)}%`;
          return [
            loc(c),
            c.quantity,
            `${f0(c.design)} ${c.unit}`,
            `${f0(c.frame)} ${c.unit}`,
            d > 0.05 ? <Flag key="d">{txt}</Flag> : txt,
            c.combo,
          ];
        })}
      />

      <SectionHead title="Support reactions — footings" />
      <DataTable
        small
        head={[
          "Footing",
          "D (lb)",
          "L (lb)",
          "Lr (lb)",
          "S (lb)",
          r.lateral ? "Max down, gravity ASD (lb)" : "Max down ASD (lb)",
          "Combination",
          "Through links (lb)",
        ]}
        align={["left", "right", "right", "right", "right", "right", "left", "right"]}
        rows={r.footings.map((f) => [
          loc(f),
          f0(f.byType.D),
          f0(f.byType.L),
          f0(f.byType.Lr),
          f0(f.byType.S),
          f0(f.asd),
          f.combo,
          f0(f.design),
        ])}
      />
      <SectionHead title="Support reactions — by node (vertical, up +)" />
      <DataTable
        small
        head={[
          "Node",
          "Support",
          "D (lb)",
          "L (lb)",
          "Lr (lb)",
          "S (lb)",
          "Max ASD (lb)",
          "Combination",
          ...(r.lateral ? ["Min ASD (lb)"] : []),
        ]}
        align={["right", "left", "right", "right", "right", "right", "right", "left", "right"]}
        rows={reactRows}
      />
      {added.length ? (
        <>
          <SectionHead title="Supports added by the frame (not on a footing)" />
          <TextRow>
            Covered: the member below already has this load entered as its own input (tributary area, walls above, point
            loads, gravity on a shear wall), so the bearing is a support of the frame and is not connected (no double
            counting). Gap: nothing found below in the plan geometry.
          </TextRow>
          <DataTable
            small
            head={[
              "Member",
              "Reason",
              "Bears on",
              "Nodes",
              r.lateral ? "Max down, gravity ASD (lb)" : "Max down ASD (lb)",
            ]}
            align={["left", "left", "left", "left", "right"]}
            rows={[...groups.values()].map((g) => [
              g.mark,
              g.why === "gap" ? <Flag key="g">gap</Flag> : "covered",
              g.on ?? "—",
              g.nodes.map((n) => n + 1).join(", "),
              f0(g.asd),
            ])}
          />
        </>
      ) : null}

      <Figure
        n={6}
        title="Footing reactions, maximum down ASD (kips)"
        note="Arrows: frame support reactions; label: sum over the frame supports on each footing, with joist / truss loads that land on it directly"
      >
        <ReactionFigure r={r} />
      </Figure>
      <SectionHead title="Final result — members with the 3D frame forces" />
      <TextRow>
        Each member's governing check from its design, with its demand scaled by the frame / design ratio of the force
        that check depends on (moment for bending, shear for shear, axial load for posts). D/C &gt; 1.00 means the
        member must be re-designed for the frame forces.
      </TextRow>
      <DataTable
        small
        head={["Member", "Size", "Governing check", "D/C design", "Frame / design", "D/C frame", "Result"]}
        align={["left", "left", "left", "right", "right", "right", "center"]}
        rows={finals.map((f) => [
          f.mark,
          f.callout,
          f.check,
          f2(f.dcDesign),
          `${f2(f.factor)} (${loc(f.worst)} ${f.worst.quantity})`,
          f2(f.dc),
          f.dc > 1 ? (
            <Status key="f" pass={false}>
              RE-CHECK
            </Status>
          ) : (
            <Status key="f" pass>
              OK
            </Status>
          ),
        ])}
      />

      <Figure
        n={7}
        title="Members by D/C with the 3D frame forces"
        note={
          <>
            Beams and posts in the status color of their governing D/C (design check scaled to the frame forces):{" "}
            <RatioLegend />
          </>
        }
      >
        <RatioFigure r={r} dc={new Map([...finals.map((f) => [f.id, f.dc] as const), ...own])} />
      </Figure>
      {r.lateral ? (
        <>
          <SectionHead title="Wind and seismic" />
          {lateralNotes(r.lateral).map((t) => (
            <TextRow key={t}>{t}</TextRow>
          ))}
          {figures.map((id, i) => (
            <Figure
              key={id}
              n={8 + i}
              title={`Overturning of the shear walls — ${id.startsWith("E") ? "seismic" : "wind"} along ${id[1]} (kips, strength level)`}
              note="Label: force along the wall, ± chord force; arrows: up at the end that lifts, down at the end that presses, for a force along + (both ways in the combinations)"
            >
              <OverturningFigure r={r} id={id} />
            </Figure>
          ))}
          <CheckTables tables={tables} />
        </>
      ) : null}

      {r.concrete ? (
        <>
          <SectionHead title="Concrete beams and columns cast together" />
          <CheckTables tables={castTables(r.concrete)} />
        </>
      ) : null}

      {r.soil && md.soil ? (
        <>
          <SectionHead title="Footings on soil springs" />
          {soilNotes(md.soil, r.soil).map((t) => (
            <TextRow key={t}>{t}</TextRow>
          ))}
          {strip ? (
            <Figure
              n={8 + lateralFigures}
              title="Soil pressure under the strip footings, ASD envelope (psf)"
              note="Gross pressure, footing and soil weight included, drawn below each footing; maximum labeled"
            >
              <PressureFigure r={r} />
            </Figure>
          ) : null}
          <CheckTables tables={soilTables(r.soil)} />
          {strip ? <StripDiagrams s={strip} /> : null}
        </>
      ) : null}

      <SectionHead title="Conclusion" />
      <TR desc="Members checked with frame forces" expr={`${finals.length + own.size}`} />
      <TR
        desc="Members over capacity with frame forces"
        expr={
          fails.length ? (
            <Status pass={false}>{fails.map((f) => `${f.mark} (D/C ${f2(f.dc)})`).join(", ")}</Status>
          ) : (
            <B>None</B>
          )
        }
        pass={!fails.length}
      />
      {r.concrete ? (
        <TR
          desc="Concrete beams and columns cast together, over capacity"
          expr={
            castFailures(r.concrete).length ? (
              <Status pass={false}>{castFailures(r.concrete).map(loc).join(", ")}</Status>
            ) : (
              <B>None</B>
            )
          }
          pass={!castFailures(r.concrete).length}
        />
      ) : null}
      {r.lateral ? (
        <TR
          desc="Shear walls, beams, posts and pads over capacity with wind and seismic"
          expr={over.length ? <Status pass={false}>{over.join(", ")}</Status> : <B>None</B>}
          pass={!over.length}
        />
      ) : null}
      {strip ? (
        <TR
          desc="Strip footings over capacity on soil springs"
          expr={weak.length ? <Status pass={false}>{weak.map(loc).join(", ")}</Status> : <B>None</B>}
          pass={!weak.length}
        />
      ) : null}
      <TR
        desc="Quantities higher in the frame than in the member design (> 5%)"
        expr={higher.length ? <Flag>{[...new Set(higher.map((c) => loc(c)))].join(", ")}</Flag> : "None"}
        pass={higher.length ? null : true}
      />
      <TextRow italic>
        {m.project.info.issue === "check"
          ? "Where the frame is higher the load path in the member design (links) differs from the plan geometry: review the links and locations of those members before issue."
          : "Where the frame force is higher than the member design, the D/C with the frame force applies."}
      </TextRow>

      {m.project.info.report?.frameInput ? (
        <>
          <SectionHead title="Analysis input — nodes" />
          <TextRow>
            Global axes: X, Y in plan, Z up; coordinates in ft. Restraints: UX UY RZ at every node (frame braced by the
            diaphragms and shear walls); UZ added at supports.
          </TextRow>
          <DataTable
            small
            head={["Node", "X (ft)", "Y (ft)", "Z (ft)", "Restraints", "Support"]}
            align={["right", "right", "right", "right", "left", "left"]}
            rows={nodeRows}
          />
          <SectionHead title="Analysis input — elements and section properties" />
          <TextRow>
            A: area; Iz: major-axis moment of inertia (studs: the stud group over the pier tributary width); E: modulus
            of elasticity; end releases: My, Mz released (pinned) at the end listed.
          </TextRow>
          <DataTable
            small
            head={[
              "Element",
              "Member",
              "Type",
              "Node i",
              "Node j",
              "L (ft)",
              "A (in²)",
              "Iz (in⁴)",
              "E (ksi)",
              "Pinned end",
            ]}
            align={["right", "left", "left", "right", "right", "right", "right", "right", "right", "center"]}
            rows={elRows}
          />
        </>
      ) : null}
    </Sheet>
  );
}
