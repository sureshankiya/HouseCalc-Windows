/** Member editors — one form per member kind, plus the shared load, link and support sub-editors. */

import { SCREW_D, SSMA_T } from "@/engine/design/cfs";
import { Fragment, type ReactNode } from "react";
import { LOAD_TYPES, type LoadType } from "@/engine/core/loads";
import { fmt, fmtFtIn, fmtInFraction } from "@/engine/core/fmt";
import type { ExtraLoad } from "@/engine/members/common";
import { NAILS } from "@/engine/design/dowel";
import { GLULAM, SCL } from "@/engine/data/engineered";
import { TJI_SERIES, tjiDepths } from "@/engine/data/ijoist";
import { GRADES_BY_SPECIES, TIMBER_GRADES, type Grade, type Species } from "@/engine/data/sawn";
import { DIMENSION_SIZES, GLULAM_WIDTHS, PSL_WIDTHS, SAWN_SIZES, SCL_DEPTHS } from "@/engine/data/sections";
import { DEFLECTION_PRESETS } from "@/engine/loads/deflection";
import { LIVE_LOADS } from "@/engine/loads/live";
import { MONO_WIND_AT, monoWindAt, ROOF_WIND_AT, roofWindOf, type RoofWindAt } from "@/engine/loads/wind";
import {
  supportCount,
  supportLabels,
  type BeamSpec,
  type ConnectorSpec,
  type FootingSpec,
  type LinkedLoad,
  type MemberSpec,
  type PostSpec,
  type Project,
  type ShearWallSpec,
  type ShearPanelSpec,
  type TrussSpec,
  type WallSpec,
  type SteelBeamSpec,
  type SteelColumnSpec,
  type BasePlateSpec,
  type DiaphragmSpec,
  type TransferSpec,
  type UpliftSpec,
  type LedgerSpec,
  type MasonryWallSpec,
  type HoldownFootingSpec,
  type TieInSpec,
  type WoodConnectionSpec,
  type SteelConnectionSpec,
  type WoodTrussSpec,
  type SteelTrussSpec,
  type RetainingWallSpec,
  type GuardPostSpec,
  type SillAnchorSpec,
  type LintelSpec,
  type BeamBearingSpec,
  type CrawlSpaceSpec,
  type CfsWallSpec,
  type PurlinSpec,
  type CfsOpeningSpec,
  type HandCalcSpec,
  type AngleBraceSpec,
  type ConnectionSpec,
  type ConcreteBeamSpec,
  type ConcreteColumnSpec,
  type ConcreteSlabSpec,
  type SlabOnGradeSpec,
  type StairSpec,
} from "@/engine/project";
import { ANGLE_NAMES, C_SHAPES, HSS_NAMES, ROUND_NAMES, STEEL_GRADES, W_SHAPES, steelShape } from "@/engine/data/steel";
import { buildTruss, type CustomLayout, type MemberGroup } from "@/engine/analysis/trussGeometry";
import { customLayoutError } from "@/engine/members/woodTruss";
import { minJacks, minKings } from "@/engine/members/wall";
import { STEEL_TRUSS_GROUPS, STEEL_TRUSS_PATTERNS } from "@/engine/members/steelTruss";
import { BOLT_DIAMETERS, LAG_DIAMETERS } from "@/engine/members/woodConnection";
import { DIAPHRAGM_ROWS } from "@/engine/data/diaphragm";
import { SHEATHING, edgeSpacings, panel1532Shear } from "@/engine/data/sdpws";
import { ANCHOR_STEELS } from "@/engine/design/anchors";
import { BARS } from "@/engine/design/concrete";
import { along, onLine } from "@/engine/project/skew";
import { newId } from "@/engine/project/templates";
import { flight, STAIR_LIMITS } from "@/engine/members/stair";
import { withRise } from "@/lib/stairs";
import { AREAS, BEAMS, ON_GRADE, POSTS, ROOF, STANDING } from "@/lib/kinds";
import { areaBox } from "@/lib/model3d";
import {
  AddButton,
  Check,
  Collapsible,
  Field,
  Grid,
  Hint,
  NumberInput,
  Section,
  Select,
  SmallButton,
  TextInput,
  inputCls,
} from "./fields";

type Upd<T> = (patch: Partial<T>) => void;

const SPECIES: Array<{ value: Species; label: string }> = [
  { value: "DF-L", label: "Douglas Fir-Larch" },
  { value: "HF", label: "Hem-Fir" },
  { value: "SPF", label: "Spruce-Pine-Fir" },
  { value: "SP", label: "Southern Pine" },
];
const SPACINGS = [12, 16, 19.2, 24, 32, 48];

function gradesFor(species: Species, size: string): Grade[] {
  const t = Number(size.split("x")[0]);
  return t >= 5 ? TIMBER_GRADES : GRADES_BY_SPECIES[species];
}

function SawnFields({
  species,
  grade,
  size,
  sizes,
  onChange,
}: {
  species: Species;
  grade: Grade;
  size: string;
  sizes: readonly string[];
  onChange: (p: { species?: Species; grade?: Grade; size?: string }) => void;
}) {
  const grades = gradesFor(species, size);
  return (
    <>
      <Grid>
        <Field label="Species">
          <Select
            value={species}
            options={SPECIES}
            onChange={(v) =>
              onChange({ species: v, grade: gradesFor(v, size).includes(grade) ? grade : gradesFor(v, size)[0] })
            }
          />
        </Field>
        <Field label="Grade">
          <Select
            value={grades.includes(grade) ? grade : grades[0]}
            options={grades}
            onChange={(v) => onChange({ grade: v })}
          />
        </Field>
      </Grid>
      <Field label="Nominal size">
        <Select
          value={size}
          options={sizes}
          onChange={(v) =>
            onChange({ size: v, grade: gradesFor(species, v).includes(grade) ? grade : gradesFor(species, v)[0] })
          }
        />
      </Field>
    </>
  );
}

function SpacingField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <Field label="Spacing (in. o.c.)">
      <select
        className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {SPACINGS.map((s) => (
          <option key={s} value={s}>
            {s}″
          </option>
        ))}
      </select>
    </Field>
  );
}

function SpansFields({
  spans,
  left,
  right,
  onChange,
  cantilevers = true,
}: {
  spans: number[];
  left?: number;
  right?: number;
  onChange: (p: { spans?: number[]; leftCantilever?: number; rightCantilever?: number }) => void;
  cantilevers?: boolean;
}) {
  return (
    <>
      <div className="space-y-2">
        {spans.map((s, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={`Span ${i + 1} (ft)`}>
                <NumberInput
                  value={s}
                  min={0}
                  step="0.25"
                  onChange={(v) => onChange({ spans: spans.map((x, k) => (k === i ? (v ?? x) : x)) })}
                />
              </Field>
            </div>
            {spans.length > 1 ? (
              <SmallButton
                tone="danger"
                title="Remove span"
                onClick={() => onChange({ spans: spans.filter((_, k) => k !== i) })}
              >
                ✕
              </SmallButton>
            ) : null}
          </div>
        ))}
        {spans.length < 3 ? (
          <AddButton onClick={() => onChange({ spans: [...spans, spans[spans.length - 1]] })}>
            + Add continuous span
          </AddButton>
        ) : null}
      </div>
      {cantilevers ? (
        <Grid>
          <Field label="Left cantilever (ft)">
            <NumberInput
              value={left ?? 0}
              min={0}
              step="0.25"
              onChange={(v) => onChange({ leftCantilever: v || undefined })}
            />
          </Field>
          <Field label="Right cantilever (ft)">
            <NumberInput
              value={right ?? 0}
              min={0}
              step="0.25"
              onChange={(v) => onChange({ rightCantilever: v || undefined })}
            />
          </Field>
        </Grid>
      ) : null}
    </>
  );
}

function BearingFields({
  bearing,
  n,
  names,
  onChange,
}: {
  bearing: number[];
  n: number;
  names?: string[];
  onChange: (b: number[]) => void;
}) {
  const list = Array.from({ length: n }, (_, i) => bearing[i] ?? bearing[bearing.length - 1] ?? 1.5);
  return (
    <Grid cols={n > 2 ? 3 : 2}>
      {list.map((b, i) => (
        <Field key={i} label={`Bearing ${names?.[i] ?? String.fromCharCode(65 + i)} (in)`}>
          <NumberInput
            value={b}
            min={0.5}
            step="0.25"
            onChange={(v) => onChange(list.map((x, k) => (k === i ? (v ?? x) : x)))}
          />
        </Field>
      ))}
    </Grid>
  );
}

function DeadField({
  p,
  value,
  kinds,
  onChange,
  label = "Dead load",
  roof,
}: {
  p: Project;
  value: { assemblyId?: string; psf?: number; basis?: "sloped" | "horizontal" };
  kinds?: string[];
  onChange: (v: { assemblyId?: string; psf?: number; basis?: "sloped" | "horizontal" }) => void;
  label?: string;
  /** roof context: direct psf entries default to the sloped surface */
  roof?: boolean;
}) {
  const options = p.assemblies.filter((a) => !kinds || kinds.includes(a.kind));
  const sel = value.assemblyId ?? "__psf";
  const basis = value.basis ?? (roof ? "sloped" : "horizontal");
  return (
    <>
      <Field label={label}>
        <Select
          value={sel}
          options={[
            ...options.map((a) => ({ value: a.id, label: `${a.id} — ${a.name}` })),
            { value: "__psf", label: "Enter psf directly" },
          ]}
          onChange={(v) => onChange(v === "__psf" ? { psf: value.psf ?? 10, basis } : { assemblyId: v })}
        />
      </Field>
      {sel === "__psf" ? (
        <Grid>
          <Field label="Dead load (psf)">
            <NumberInput value={value.psf ?? 0} min={0} onChange={(v) => onChange({ psf: v ?? 0, basis })} />
          </Field>
          <Field label="Per ft² of">
            <Select
              value={basis}
              options={[
                { value: "sloped", label: "Roof surface (sloped)" },
                { value: "horizontal", label: "Plan area" },
              ]}
              onChange={(b) => onChange({ psf: value.psf ?? 0, basis: b })}
            />
          </Field>
        </Grid>
      ) : null}
    </>
  );
}

function LiveField({
  value,
  onChange,
  roof,
}: {
  value: { use?: string; psf?: number };
  onChange: (v: { use?: never; psf?: number } | { use: string; psf?: number }) => void;
  roof?: boolean;
}) {
  const uses = LIVE_LOADS.filter((l) => (roof ? true : !l.roof));
  return (
    <Grid>
      <Field label="Live load use">
        <Select
          value={value.use ?? "none"}
          options={uses.map((l) => ({ value: l.use, label: l.label }))}
          onChange={(v) => onChange({ use: v })}
        />
      </Field>
      <Field label="Override (psf)" hint="Blank = code value">
        <NumberInput
          value={value.psf}
          allowEmpty
          min={0}
          onChange={(v) => onChange({ use: value.use ?? "none", psf: v })}
        />
      </Field>
    </Grid>
  );
}

function DeflField({
  value,
  onChange,
}: {
  value: { preset: string; live?: number; total?: number };
  onChange: (v: { preset: never } | Record<string, unknown>) => void;
}) {
  return (
    <>
      <Field label="Deflection limits (IBC Table 1604.3)">
        <Select
          value={value.preset}
          options={[
            ...Object.values(DEFLECTION_PRESETS).map((d) => ({
              value: d.preset,
              label: `${d.label} — L/${d.live}, L/${d.total}`,
            })),
            { value: "custom", label: "Custom" },
          ]}
          onChange={(v) => onChange({ preset: v })}
        />
      </Field>
      {value.preset === "custom" ? (
        <Grid>
          <Field label="Live L /">
            <NumberInput value={value.live ?? 360} min={60} onChange={(v) => onChange({ ...value, live: v })} />
          </Field>
          <Field label="Total L /">
            <NumberInput value={value.total ?? 240} min={60} onChange={(v) => onChange({ ...value, total: v })} />
          </Field>
        </Grid>
      ) : null}
    </>
  );
}

/** Wind on a rafter or truss: by zone from the project wind speed, or typed (the children) */
function RoofWindField({
  value: at,
  mono,
  onChange,
  children,
}: {
  value: RoofWindAt | undefined;
  /** a roof of one slope */
  mono?: boolean;
  onChange: (v: RoofWindAt | undefined) => void;
  children: ReactNode;
}) {
  const value = at && mono ? monoWindAt(at) : at;
  return (
    <>
      <Field
        label="Roof wind, uplift and downward (ASCE 7 Ch. 30)"
        hint={
          value
            ? `From the project wind speed, exposure and roof height; the sheet lists each zone${mono ? ". For an open porch or carport type the pressure (ASCE 7 open-building provisions)" : ""}`
            : undefined
        }
      >
        <Select
          value={value ?? "typed"}
          options={[
            ...Object.entries(mono ? MONO_WIND_AT : ROOF_WIND_AT).map(([value, label]) => ({ value, label })),
            { value: "typed", label: "Type the pressure" },
          ]}
          onChange={(v) => onChange(v === "typed" ? undefined : (v as RoofWindAt))}
        />
      </Field>
      {value ? null : children}
    </>
  );
}

type Extra = Omit<ExtraLoad, "source">;

const DRIFT_DEFAULT: NonNullable<Extra["drift"]> = {
  case: "step",
  luUpper: 30,
  luLower: 20,
  hr: 4,
  rise: 0,
  trib: 1.333,
  dir: "right",
};

function ExtraLoadsEditor({
  extra,
  onChange,
  drift,
  repeated,
}: {
  extra: Extra[];
  onChange: (e: Extra[]) => void;
  /** offer the snow drift load (members designed with the beam solver) */
  drift?: boolean;
  /** offer the repeated point load slid along the member (beams and headers) */
  repeated?: boolean;
}) {
  const set = (i: number, patch: Partial<Extra>) => onChange(extra.map((e, k) => (k === i ? { ...e, ...patch } : e)));
  return (
    <div className="space-y-2">
      {extra.map((e, i) => (
        <div key={i} className="space-y-2 rounded-md border border-border p-2">
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <TextInput value={e.label} onChange={(v) => set(i, { label: v })} placeholder="Label (e.g. wall above)" />
            </div>
            <SmallButton tone="danger" title="Remove load" onClick={() => onChange(extra.filter((_, k) => k !== i))}>
              ✕
            </SmallButton>
          </div>
          <Grid>
            <Select
              value={e.kind}
              options={[
                { value: "line", label: "Line (plf)" },
                { value: "point", label: "Point (lb)" },
                ...(drift || e.kind === "drift"
                  ? [{ value: "drift" as const, label: "Snow drift (ASCE 7 §7.7 / 7.8)" }]
                  : []),
                ...(repeated || e.kind === "repeated"
                  ? [{ value: "repeated" as const, label: "Repeated point load (trusses), slid to its worst place" }]
                  : []),
              ]}
              onChange={(v) =>
                set(
                  i,
                  v === "drift"
                    ? { kind: v, type: "S", drift: e.drift ?? DRIFT_DEFAULT, x: e.x ?? 0 }
                    : v === "repeated"
                      ? { kind: v, P: e.P ?? 0, spacing: e.spacing ?? 24 }
                      : { kind: v },
                )
              }
            />
            <Select
              value={e.type}
              options={LOAD_TYPES.map((t) => ({ value: t, label: t }))}
              onChange={(v) => set(i, { type: v })}
            />
          </Grid>
          {e.kind === "drift" ? (
            <DriftFields e={e} set={(patch) => set(i, patch)} />
          ) : e.kind === "repeated" ? (
            <Grid cols={2}>
              <Field label="P each (lb)">
                <NumberInput value={e.P ?? 0} onChange={(v) => set(i, { P: v ?? 0 })} />
              </Field>
              <Field label="Spacing (in.)" hint="The same for every repeated load of the member">
                <NumberInput value={e.spacing ?? 24} min={1} onChange={(v) => set(i, { spacing: v ?? 24 })} />
              </Field>
              <Field label="from x (ft)">
                <NumberInput value={e.x1} allowEmpty min={0} onChange={(v) => set(i, { x1: v })} />
              </Field>
              <Field label="to x (ft)">
                <NumberInput value={e.x2} allowEmpty min={0} onChange={(v) => set(i, { x2: v })} />
              </Field>
            </Grid>
          ) : e.kind === "line" ? (
            <Grid cols={2}>
              <Field label="w (plf)">
                <NumberInput value={e.w ?? 0} onChange={(v) => set(i, { w: v ?? 0 })} />
              </Field>
              <Field label="w at the end (blank = the same)">
                <NumberInput value={e.w2} allowEmpty onChange={(v) => set(i, { w2: v })} />
              </Field>
              <Field label="from x (ft)">
                <NumberInput value={e.x1} allowEmpty min={0} onChange={(v) => set(i, { x1: v })} />
              </Field>
              <Field label="to x (ft)">
                <NumberInput value={e.x2} allowEmpty min={0} onChange={(v) => set(i, { x2: v })} />
              </Field>
            </Grid>
          ) : (
            <Grid>
              <Field label="P (lb)">
                <NumberInput value={e.P ?? 0} onChange={(v) => set(i, { P: v ?? 0 })} />
              </Field>
              <Field label="at x (ft)">
                <NumberInput value={e.x ?? 0} min={0} onChange={(v) => set(i, { x: v ?? 0 })} />
              </Field>
            </Grid>
          )}
        </div>
      ))}
      <AddButton onClick={() => onChange([...extra, { kind: "line", type: "D", label: "Line load", w: 100 }])}>
        + Add line / point load
      </AddButton>
    </div>
  );
}

function DriftFields({ e, set }: { e: Extra; set: (patch: Partial<Extra>) => void }) {
  const d = e.drift ?? DRIFT_DEFAULT;
  const sd = (patch: Partial<typeof d>) => set({ drift: { ...d, ...patch } });
  return (
    <>
      <Grid cols={3}>
        <Field label="Case">
          <Select
            value={d.case}
            options={[
              { value: "step", label: "Roof step (§7.7)" },
              { value: "parapet", label: "Parapet / projection (§7.8)" },
            ]}
            onChange={(v) => sd({ case: v })}
          />
        </Field>
        <Field label={d.case === "step" ? "Upper roof length (ft)" : "Roof length upwind (ft)"}>
          <NumberInput value={d.luUpper} min={0} onChange={(v) => sd({ luUpper: v ?? 0 })} />
        </Field>
        {d.case === "step" ? (
          <Field label="Lower roof length (ft)">
            <NumberInput value={d.luLower} allowEmpty min={0} onChange={(v) => sd({ luLower: v })} />
          </Field>
        ) : null}
        <Field label="Step / parapet height h_r (ft)">
          <NumberInput value={d.hr} min={0} onChange={(v) => sd({ hr: v ?? 0 })} />
        </Field>
        <Field label="Lower roof rise (in/ft)">
          <NumberInput value={d.rise} min={0} onChange={(v) => sd({ rise: v ?? 0 })} />
        </Field>
        <Field label="Tributary width (ft)">
          <NumberInput value={d.trib} min={0} onChange={(v) => sd({ trib: v ?? 0 })} />
        </Field>
        <Field label="Peak at x (ft)">
          <NumberInput value={e.x ?? 0} min={0} onChange={(v) => set({ x: v ?? 0 })} />
        </Field>
        <Field label="Drift toward">
          <Select
            value={d.dir}
            options={[
              { value: "right", label: "+x (right)" },
              { value: "left", label: "−x (left)" },
            ]}
            onChange={(v) => sd({ dir: v })}
          />
        </Field>
      </Grid>
    </>
  );
}

const LINE_SOURCES = new Set<MemberSpec["kind"]>([
  "joist",
  "ijoist",
  "ceilingJoist",
  "rafter",
  "truss",
  "woodTruss",
  "steelTruss",
  "concreteSlab",
  "purlin",
  "wall",
  "cfsWall",
  "masonryWall",
  "shearWall",
  "ledger",
  "stair",
]);
const LINE_RECEIVERS = new Set<MemberSpec["kind"]>([
  "beam",
  "steelBeam",
  "concreteBeam",
  "wall",
  "cfsWall",
  "masonryWall",
  "retainingWall",
  "ledger",
  "lintel",
]);

function LinksEditor({ p, m, onChange }: { p: Project; m: MemberSpec; onChange: (links: LinkedLoad[]) => void }) {
  const sources = p.members.filter((x) => x.id !== m.id && supportCount(x) > 0);
  const set = (i: number, patch: Partial<LinkedLoad>) =>
    onChange(m.links.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-2">
      {m.links.map((l, i) => {
        const src = sources.find((s) => s.id === l.sourceId);
        const names = src ? supportLabels(src) : ["A", "B"];
        return (
          <div key={l.id} className="space-y-2 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <Select
                  value={l.sourceId}
                  options={sources.map((s) => ({
                    value: s.id,
                    label: `${s.mark} (${s.kind === "beam" ? s.role : s.kind})`,
                  }))}
                  onChange={(v) => set(i, { sourceId: v, support: 0, taper: undefined })}
                />
              </div>
              <SmallButton
                tone="danger"
                title="Remove link"
                onClick={() => onChange(m.links.filter((_, k) => k !== i))}
              >
                ✕
              </SmallButton>
            </div>
            <Grid cols={3}>
              <Field label="Support">
                <Select
                  value={String(l.support)}
                  options={names.map((label, k) => ({ value: String(k), label }))}
                  onChange={(v) => set(i, { support: Number(v) })}
                />
              </Field>
              <Field label="Applied as">
                <Select
                  value={l.kind}
                  options={[
                    { value: "line", label: "Line (per ft)" },
                    { value: "point", label: "Point" },
                  ]}
                  onChange={(v) => set(i, { kind: v })}
                />
              </Field>
              <Field label="Factor">
                <NumberInput value={l.factor} min={0.01} onChange={(v) => set(i, { factor: v ?? 1 })} />
              </Field>
            </Grid>
            {l.taper ? (
              <Grid>
                {([0, 1] as const).map((k) => (
                  <Field key={k} label={`Part of the reaction at the ${k ? "end" : "start"}`}>
                    <NumberInput
                      value={l.taper![k]}
                      min={0}
                      onChange={(v) => set(i, { taper: k ? [l.taper![0], v ?? 0] : [v ?? 0, l.taper![1]] })}
                    />
                  </Field>
                ))}
              </Grid>
            ) : null}
            {l.kind === "point" ? (
              <Field label="At x (ft)">
                <NumberInput value={l.x ?? 0} min={0} onChange={(v) => set(i, { x: v ?? 0 })} />
              </Field>
            ) : (
              <Grid>
                <Field label="From x (ft)">
                  <NumberInput value={l.x1} allowEmpty min={0} onChange={(v) => set(i, { x1: v })} />
                </Field>
                <Field label="To x (ft)">
                  <NumberInput value={l.x2} allowEmpty min={0} onChange={(v) => set(i, { x2: v })} />
                </Field>
              </Grid>
            )}
          </div>
        );
      })}
      {sources.length ? (
        <Select
          value=""
          options={[
            { value: "", label: "+ Add a member that bears on this one…" },
            ...sources.flatMap((x) =>
              supportLabels(x).flatMap((name, k) =>
                m.links.some((l) => l.sourceId === x.id && l.support === k)
                  ? []
                  : [{ value: `${x.id}|${k}`, label: `${x.mark} — ${name}` }],
              ),
            ),
          ]}
          onChange={(v) => {
            const [sourceId, k] = v.split("|");
            const src = sources.find((x) => x.id === sourceId);
            if (!src) return;
            // framing and wall bases bring a line load to a beam, wall or strip footing; the rest is a point load
            const base = LINE_SOURCES.has(src.kind) && Number(k) < (src.kind === "wall" ? 1 : 9);
            const takesLine = LINE_RECEIVERS.has(m.kind) || (m.kind === "footing" && m.type === "strip");
            onChange([
              ...m.links,
              {
                id: newId("k"),
                kind: base && takesLine ? "line" : "point",
                sourceId,
                support: Number(k),
                label: "",
                factor: 1,
              },
            ]);
          }}
        />
      ) : (
        <Hint>Add the supported members first, then link their reactions here.</Hint>
      )}
    </div>
  );
}

function CommonFields({ p, m, upd }: { p: Project; m: MemberSpec; upd: Upd<MemberSpec> }) {
  const levels = p.structures.flatMap((s) =>
    s.levels.map((l) => ({
      value: `${s.id}|${l.id}`,
      label: `${p.structures.length > 1 ? `${s.name} — ` : ""}${l.name}`,
    })),
  );
  const said = [
    m.status === "new" ? "" : m.status === "existing" ? "Existing" : "Existing — modified",
    m.description,
    m.notes ? "sheet note" : "",
  ].filter(Boolean);
  return (
    <>
      <Grid>
        <Field label="Mark">
          <TextInput value={m.mark} onChange={(v) => upd({ mark: v })} />
        </Field>
        <Field label="Level">
          <Select
            value={`${m.structureId}|${m.levelId}`}
            options={levels}
            onChange={(v) => {
              const [structureId, levelId] = v.split("|");
              upd({ structureId, levelId });
            }}
          />
        </Field>
      </Grid>
      {m.pendingInputs?.length ? (
        <div className="space-y-1 rounded-md border border-destructive/60 p-2 text-xs">
          <div className="font-semibold text-destructive">Required input — not on the drawings (prints VERIFY)</div>
          <ul className="space-y-1">
            {m.pendingInputs.map((x, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span>{x}</span>
                <button
                  type="button"
                  className="shrink-0 rounded border border-border px-2 py-0.5 hover:bg-muted"
                  onClick={() => {
                    const rest = m.pendingInputs!.filter((_, j) => j !== i);
                    upd({ pendingInputs: rest.length ? rest : undefined });
                  }}
                >
                  Entered
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <details className="rounded-md border border-border px-3 py-2">
        <summary className="cursor-pointer truncate text-xs text-muted-foreground">
          Description, status, location{said.length ? `: ${said.join(" · ")}` : ""}
        </summary>
        <div className="mt-3 space-y-3">
          <Field label="Description">
            <TextInput value={m.description} onChange={(v) => upd({ description: v })} placeholder="Location / notes" />
          </Field>
          <Field label="Sheet note (printed in a box at the result)">
            <TextInput value={m.notes ?? ""} onChange={(v) => upd({ notes: v || undefined })} />
          </Field>
          <Grid>
            <Field label="Status">
              <Select
                value={m.status}
                options={[
                  { value: "new", label: "New" },
                  { value: "existing", label: "Existing (re-check)" },
                  { value: "modified", label: "Existing — modified" },
                ]}
                onChange={(v) => upd({ status: v })}
              />
            </Field>
            {m.status !== "new" ? (
              <div>
                <Check checked={!!m.fieldVerified} onChange={(v) => upd({ fieldVerified: v })} label="Field verified" />
                <Check
                  checked={!!m.ungraded}
                  onChange={(v) => upd({ ungraded: v || undefined })}
                  label="No grade stamp (grade assumed)"
                />
              </div>
            ) : (
              <span />
            )}
          </Grid>
          {m.status !== "new" ? (
            <Field label="Existing condition note">
              <TextInput
                value={m.existingNote ?? ""}
                onChange={(v) => upd({ existingNote: v })}
                placeholder="e.g. per site visit 2026-09-30"
              />
            </Field>
          ) : null}
          <PlanLocation p={p} m={m} upd={upd} />
          <Field label="Reactions carried outside the model (printed)">
            <div className="space-y-1">
              {(m.carry ?? []).map((c, i) => (
                <div key={i} className="flex gap-1">
                  <NumberInput
                    value={c.support + 1}
                    min={1}
                    step="1"
                    onChange={(v) =>
                      upd({
                        carry: m.carry!.map((x, j) => (j === i ? { ...x, support: Math.max(0, (v ?? 1) - 1) } : x)),
                      })
                    }
                  />
                  <TextInput
                    value={c.to}
                    placeholder="where it goes, e.g. existing footing per S-1"
                    onChange={(v) => upd({ carry: m.carry!.map((x, j) => (j === i ? { ...x, to: v } : x)) })}
                  />
                  <SmallButton onClick={() => upd({ carry: m.carry!.filter((_, j) => j !== i) })}>✕</SmallButton>
                </div>
              ))}
              <AddButton onClick={() => upd({ carry: [...(m.carry ?? []), { support: 0, to: "" }] })}>
                + Reaction carried outside the model (support no.)
              </AddButton>
            </div>
          </Field>
        </div>
      </details>
    </>
  );
}

function KcrField({ value, onChange }: { value?: number; onChange: (v: number | undefined) => void }) {
  return (
    <Field label="K_cr (blank = project default)" hint="1.0 = IBC D + L; 1.5 = NDS 3.5.2 creep">
      <NumberInput value={value} allowEmpty min={0.5} onChange={onChange} />
    </Field>
  );
}

export function MemberEditor({ p, m, onChange }: { p: Project; m: MemberSpec; onChange: (m: MemberSpec) => void }) {
  const upd = (patch: Partial<MemberSpec>) => onChange({ ...m, ...patch } as MemberSpec);
  let body: ReactNode = null;
  switch (m.kind) {
    case "joist":
      body = (
        <>
          <Section title="Member">
            <CommonFields p={p} m={m} upd={upd} />
            <SawnFields
              species={m.species}
              grade={m.grade}
              size={m.size}
              sizes={DIMENSION_SIZES.filter((s) => s.startsWith("2x") || s.startsWith("3x"))}
              onChange={(x) => upd(x)}
            />
            <SpacingField value={m.spacing} onChange={(v) => upd({ spacing: v })} />
          </Section>
          <Section title="Spans and supports">
            <SpansFields spans={m.spans} left={m.leftCantilever} right={m.rightCantilever} onChange={(x) => upd(x)} />
            <BearingFields bearing={m.bearing} n={m.spans.length + 1} onChange={(b) => upd({ bearing: b })} />
            <Field
              label="Bottom-edge bracing interval (ft)"
              hint="Negative moment over supports / cantilever; 0 = continuous ceiling"
            >
              <NumberInput value={m.luBottom} min={0} onChange={(v) => upd({ luBottom: v ?? 0 })} />
            </Field>
            <Check
              checked={m.rule441}
              onChange={(v) => upd({ rule441: v })}
              label="Bracing per NDS 4.4.1.2 provided (C_L = 1.0)"
            />
          </Section>
          <Section title="Loading">
            <DeadField p={p} value={m.dead} kinds={["floor", "deck", "ceiling"]} onChange={(v) => upd({ dead: v })} />
            <LiveField value={m.live} onChange={(v) => upd({ live: v as typeof m.live })} />
            <Collapsible title={`Additional loads (${m.extra.length})`}>
              <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} drift />
            </Collapsible>
            <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
            <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
            <Grid>
              <Check checked={!!m.wetService} onChange={(v) => upd({ wetService: v })} label="Wet service" />
              <Check checked={!!m.incised} onChange={(v) => upd({ incised: v })} label="Incised" />
            </Grid>
            <Check
              checked={!!m.addSelfWeight}
              onChange={(v) => upd({ addSelfWeight: v })}
              label="Add member self weight (not in assembly)"
            />
            <Check
              checked={!!m.vibration}
              onChange={(v) => upd({ vibration: v })}
              label="Floor vibration check, f ≥ 15 Hz (Dolan et al. 1999)"
            />
            <Collapsible title={`Notches and holes (${m.openings?.length ?? 0})`} open={!!m.openings?.length}>
              <OpeningsEditor value={m.openings ?? []} onChange={(v) => upd({ openings: v.length ? v : undefined })} />
            </Collapsible>
            {m.status !== "new" ? (
              <>
                <Check
                  checked={!!m.sister}
                  onChange={(v) => upd({ sister: v ? { species: m.species, grade: "No.2", size: m.size } : undefined })}
                  label="Sister with a new joist (full length, bearing at both supports)"
                />
                {m.sister ? (
                  <>
                    <SawnFields
                      species={m.sister.species}
                      grade={m.sister.grade}
                      size={m.sister.size}
                      sizes={DIMENSION_SIZES}
                      onChange={(x) => upd({ sister: { ...m.sister!, ...x } })}
                    />
                    <PlyConnectionFields
                      value={m.sister.connection}
                      onChange={(v) => upd({ sister: { ...m.sister!, connection: v } })}
                    />
                  </>
                ) : null}
              </>
            ) : null}
          </Section>
        </>
      );
      break;
    case "rafter":
      body = (
        <>
          <Section title="Member">
            <CommonFields p={p} m={m} upd={upd} />
            <SawnFields
              species={m.species}
              grade={m.grade}
              size={m.size}
              sizes={DIMENSION_SIZES.filter((s) => s.startsWith("2x"))}
              onChange={(x) => upd(x)}
            />
            <SpacingField value={m.spacing} onChange={(v) => upd({ spacing: v })} />
          </Section>
          <Section title="Roof geometry">
            <Grid cols={3}>
              <Field label="Pitch (in 12)">
                <NumberInput
                  value={m.rise}
                  min={0.5}
                  max={24}
                  late={!!m.plan}
                  onChange={(v) => upd({ rise: v ?? m.rise })}
                />
              </Field>
              <Field label="Run (ft)">
                <NumberInput value={m.run} min={1} step="0.25" onChange={(v) => upd({ run: v ?? m.run })} />
              </Field>
              <Field label="Overhang (ft)">
                <NumberInput value={m.overhang} min={0} step="0.25" onChange={(v) => upd({ overhang: v ?? 0 })} />
              </Field>
            </Grid>
            <Field label="Ridge">
              <Select
                value={m.ridge}
                options={[
                  { value: "beam", label: "Structural ridge beam / bearing" },
                  { value: "board", label: "Ridge board — rafters tied at plate" },
                ]}
                onChange={(v) => upd({ ridge: v })}
              />
            </Field>
            {m.ridge === "board" ? (
              <Field label="Tie / ceiling joist spacing (in)">
                <NumberInput value={m.tieSpacing ?? m.spacing} min={12} onChange={(v) => upd({ tieSpacing: v })} />
              </Field>
            ) : (
              <Field label="Ridge seat length (in, 0 = hanger)">
                <NumberInput value={m.ridgeSeat} min={0} onChange={(v) => upd({ ridgeSeat: v ?? 0 })} />
              </Field>
            )}
            <Grid>
              <Field label="Plate seat (in)">
                <NumberInput value={m.plateSeat} min={1} onChange={(v) => upd({ plateSeat: v ?? m.plateSeat })} />
              </Field>
              <Field label="Birdsmouth depth (in)">
                <NumberInput value={m.seatCut} min={0} onChange={(v) => upd({ seatCut: v ?? 0 })} />
              </Field>
            </Grid>
            <Field label="Bottom-edge bracing at overhang (ft)">
              <NumberInput value={m.luBottom} min={0} onChange={(v) => upd({ luBottom: v ?? 0 })} />
            </Field>
            <Grid cols={3}>
              {[0, 1].map((i) => (
                <Field key={i} label={`Purlin or wall ${i + 1}, from the plate (ft)`}>
                  <NumberInput
                    value={m.supports?.[i]}
                    allowEmpty
                    late
                    min={0.5}
                    max={m.run - 0.5}
                    onChange={(v) => {
                      const at = [m.supports?.[0], m.supports?.[1]];
                      at[i] = v;
                      const on = at.filter((x) => x !== undefined);
                      upd({ supports: on.length ? on : undefined });
                    }}
                  />
                </Field>
              ))}
              {m.supports?.length ? (
                <Field label="Seat on it (in, empty: 1.5)">
                  <NumberInput value={m.supportSeat} allowEmpty min={0.5} onChange={(v) => upd({ supportSeat: v })} />
                </Field>
              ) : null}
            </Grid>
            <Check checked={m.gable} onChange={(v) => upd({ gable: v })} label="Hip or gable roof (unbalanced snow)" />
            <Check
              checked={m.rule441}
              onChange={(v) => upd({ rule441: v })}
              label="Bracing per NDS 4.4.1.2 provided (C_L = 1.0)"
            />
          </Section>
          <Section title="Loading">
            <DeadField p={p} value={m.dead} kinds={["roof"]} roof onChange={(v) => upd({ dead: v })} />
            <Check checked={m.roofLive} onChange={(v) => upd({ roofLive: v })} label="Roof live load" />
            <Check checked={m.snow} onChange={(v) => upd({ snow: v })} label="Snow (site p_g)" />
            <RoofWindField value={m.windRoof} mono={!m.gable} onChange={(v) => upd({ windRoof: v })}>
              <Field
                label="C&C wind pressure normal to roof (psf, − = uplift)"
                hint="Strength level; blank = not checked"
              >
                <NumberInput value={m.windPressure} allowEmpty onChange={(v) => upd({ windPressure: v })} />
              </Field>
            </RoofWindField>
            <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
            <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
          </Section>
        </>
      );
      break;
    case "ceilingJoist":
      body = (
        <>
          <Section title="Member">
            <CommonFields p={p} m={m} upd={upd} />
            <SawnFields
              species={m.species}
              grade={m.grade}
              size={m.size}
              sizes={DIMENSION_SIZES.filter((s) => s.startsWith("2x"))}
              onChange={(x) => upd(x)}
            />
            <SpacingField value={m.spacing} onChange={(v) => upd({ spacing: v })} />
          </Section>
          <Section title="Spans and supports">
            <SpansFields spans={m.spans} onChange={(x) => upd({ spans: x.spans ?? m.spans })} cantilevers={false} />
            <BearingFields bearing={m.bearing} n={m.spans.length + 1} onChange={(b) => upd({ bearing: b })} />
            <Field label="Top-edge bracing interval (ft)">
              <NumberInput value={m.luTop} min={0} onChange={(v) => upd({ luTop: v ?? 0 })} />
            </Field>
            <Check
              checked={m.rule441}
              onChange={(v) => upd({ rule441: v })}
              label="Bracing per NDS 4.4.1.2 provided (C_L = 1.0)"
            />
          </Section>
          <Section title="Loading and rafter tie">
            <DeadField p={p} value={m.dead} kinds={["ceiling", "floor"]} onChange={(v) => upd({ dead: v })} />
            <LiveField value={m.live} onChange={(v) => upd({ live: v as typeof m.live })} />
            <Field label="Acts as rafter tie for">
              <Select
                value={m.tensionFrom ?? ""}
                options={[
                  { value: "", label: "— none —" },
                  ...p.members.filter((x) => x.kind === "rafter").map((x) => ({ value: x.id, label: x.mark })),
                ]}
                onChange={(v) =>
                  upd({
                    tensionFrom: v || undefined,
                    heel: v ? (m.heel ?? { nail: "16d-common", count: 6, rafterThickness: 1.5 }) : m.heel,
                  })
                }
              />
            </Field>
            {m.tensionFrom ? (
              <Grid>
                <Field label="Heel nails">
                  <Select
                    value={m.heel?.nail ?? "16d-common"}
                    options={NAILS.map((n) => ({ value: n.key, label: n.label }))}
                    onChange={(v) => upd({ heel: { ...(m.heel ?? { count: 6, rafterThickness: 1.5 }), nail: v } })}
                  />
                </Field>
                <Field label="Number of nails">
                  <NumberInput
                    value={m.heel?.count ?? 6}
                    min={1}
                    step="1"
                    onChange={(v) =>
                      upd({
                        heel: {
                          ...(m.heel ?? { nail: "16d-common", rafterThickness: 1.5 }),
                          count: Math.max(1, Math.round(v ?? 6)),
                        },
                      })
                    }
                  />
                </Field>
              </Grid>
            ) : null}
            <Collapsible title={`Additional loads (${m.extra.length})`}>
              <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
            </Collapsible>
            <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
            <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
          </Section>
        </>
      );
      break;
    case "ijoist":
      body = (
        <>
          <Section title="Member">
            <CommonFields p={p} m={m} upd={upd} />
            <Grid>
              <Field label="Series">
                <Select
                  value={m.series}
                  options={TJI_SERIES}
                  onChange={(v) =>
                    upd({ series: v, depth: tjiDepths(v).includes(m.depth) ? m.depth : tjiDepths(v)[0] })
                  }
                />
              </Field>
              <Field label="Depth">
                <Select value={m.depth} options={tjiDepths(m.series)} onChange={(v) => upd({ depth: v })} />
              </Field>
            </Grid>
            <SpacingField value={m.spacing} onChange={(v) => upd({ spacing: v })} />
          </Section>
          <Section title="Spans and supports">
            <SpansFields spans={m.spans} left={m.leftCantilever} right={m.rightCantilever} onChange={(x) => upd(x)} />
            <BearingFields bearing={m.bearing} n={m.spans.length + 1} onChange={(b) => upd({ bearing: b })} />
          </Section>
          <Section title="Loading">
            <DeadField
              p={p}
              value={m.dead}
              kinds={["floor", "deck", "roof", "ceiling"]}
              onChange={(v) => upd({ dead: v })}
            />
            <LiveField value={m.live} onChange={(v) => upd({ live: v as typeof m.live })} roof />
            <Collapsible title={`Additional loads (${m.extra.length})`}>
              <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} drift />
            </Collapsible>
            <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
            <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
            <Check
              checked={!!m.addSelfWeight}
              onChange={(v) => upd({ addSelfWeight: v })}
              label="Add manufacturer self weight"
            />
            <Check
              checked={!!m.vibration}
              onChange={(v) => upd({ vibration: v })}
              label="Floor vibration check, f ≥ 15 Hz (Dolan et al. 1999)"
            />
          </Section>
        </>
      );
      break;
    case "beam":
      body = <BeamEditor p={p} m={m} upd={upd as Upd<BeamSpec>} />;
      break;
    case "wall":
      body = <WallEditor p={p} m={m} upd={upd as Upd<WallSpec>} />;
      break;
    case "post":
      body = <PostEditor p={p} m={m} upd={upd as Upd<PostSpec>} />;
      break;
    case "truss":
      body = <TrussEditor p={p} m={m} upd={upd as Upd<TrussSpec>} />;
      break;
    case "connector":
      body = <ConnectorEditor p={p} m={m} upd={upd as Upd<ConnectorSpec>} />;
      break;
    case "footing":
      body = <FootingEditor p={p} m={m} upd={upd as Upd<FootingSpec>} />;
      break;
    case "shearWall":
      body = <ShearWallEditor p={p} m={m} upd={upd as Upd<ShearWallSpec>} />;
      break;
    case "shearPanel":
      body = <ShearPanelEditor p={p} m={m} upd={upd as Upd<ShearPanelSpec>} />;
      break;
    case "steelBeam":
      body = <SteelBeamEditor p={p} m={m} upd={upd as Upd<SteelBeamSpec>} />;
      break;
    case "steelColumn":
      body = <SteelColumnEditor p={p} m={m} upd={upd as Upd<SteelColumnSpec>} />;
      break;
    case "basePlate":
      body = <BasePlateEditor p={p} m={m} upd={upd as Upd<BasePlateSpec>} />;
      break;
    case "diaphragm":
      body = <DiaphragmEditor p={p} m={m} upd={upd as Upd<DiaphragmSpec>} />;
      break;
    case "transfer":
      body = <TransferEditor p={p} m={m} upd={upd as Upd<TransferSpec>} />;
      break;
    case "uplift":
      body = <UpliftEditor p={p} m={m} upd={upd as Upd<UpliftSpec>} />;
      break;
    case "ledger":
      body = <LedgerEditor p={p} m={m} upd={upd as Upd<LedgerSpec>} />;
      break;
    case "masonryWall":
      body = <MasonryWallEditor p={p} m={m} upd={upd as Upd<MasonryWallSpec>} />;
      break;
    case "holdownFooting":
      body = <HoldownFootingEditor p={p} m={m} upd={upd as Upd<HoldownFootingSpec>} />;
      break;
    case "tieIn":
      body = <TieInEditor p={p} m={m} upd={upd as Upd<TieInSpec>} />;
      break;
    case "woodConnection":
      body = <WoodConnectionEditor p={p} m={m} upd={upd as Upd<WoodConnectionSpec>} />;
      break;
    case "steelConnection":
      body = <SteelConnectionEditor p={p} m={m} upd={upd as Upd<SteelConnectionSpec>} />;
      break;
    case "woodTruss":
      body = <WoodTrussEditor p={p} m={m} upd={upd as Upd<WoodTrussSpec>} />;
      break;
    case "steelTruss":
      body = <SteelTrussEditor p={p} m={m} upd={upd as Upd<SteelTrussSpec>} />;
      break;
    case "retainingWall":
      body = <RetainingWallEditor p={p} m={m} upd={upd as Upd<RetainingWallSpec>} />;
      break;
    case "guardPost":
      body = <GuardPostEditor p={p} m={m} upd={upd as Upd<GuardPostSpec>} />;
      break;
    case "cfsWall":
      body = <CfsWallEditor p={p} m={m} upd={upd as Upd<CfsWallSpec>} />;
      break;
    case "purlin":
      body = <PurlinEditor p={p} m={m} upd={upd as Upd<PurlinSpec>} />;
      break;
    case "cfsOpening":
      body = <CfsOpeningEditor p={p} m={m} upd={upd as Upd<CfsOpeningSpec>} />;
      break;
    case "handCalc":
      body = <HandCalcEditor p={p} m={m} upd={upd as Upd<HandCalcSpec>} />;
      break;
    case "sillAnchor":
      body = <SillAnchorEditor p={p} m={m} upd={upd as Upd<SillAnchorSpec>} />;
      break;
    case "lintel":
      body = <LintelEditor p={p} m={m} upd={upd as Upd<LintelSpec>} />;
      break;
    case "crawlSpace":
      body = <CrawlSpaceEditor p={p} m={m} upd={upd as Upd<CrawlSpaceSpec>} />;
      break;
    case "beamBearing":
      body = <BeamBearingEditor p={p} m={m} upd={upd as Upd<BeamBearingSpec>} />;
      break;
    case "angleBrace":
      body = <AngleBraceEditor p={p} m={m} upd={upd as Upd<AngleBraceSpec>} />;
      break;
    case "connection":
      body = <ConnectionEditor p={p} m={m} upd={upd as Upd<ConnectionSpec>} />;
      break;
    case "concreteBeam":
      body = <ConcreteBeamEditor p={p} m={m} upd={upd as Upd<ConcreteBeamSpec>} />;
      break;
    case "concreteSlab":
      body = <ConcreteSlabEditor p={p} m={m} upd={upd as Upd<ConcreteSlabSpec>} />;
      break;
    case "concreteColumn":
      body = <ConcreteColumnEditor p={p} m={m} upd={upd as Upd<ConcreteColumnSpec>} />;
      break;
    case "stair":
      body = <StairEditor p={p} m={m} upd={upd as Upd<StairSpec>} />;
      break;
    case "slabOnGrade":
      body = <SlabOnGradeEditor p={p} m={m} upd={upd as Upd<SlabOnGradeSpec>} />;
      break;
  }
  return (
    <>
      {body}
      <Collapsible
        title={`Load path — reactions carried from other members (${m.links.length})`}
        open={m.links.length > 0}
      >
        <LinksEditor p={p} m={m} onChange={(links) => upd({ links })} />
      </Collapsible>
    </>
  );
}

type WoodMaterial = BeamSpec["material"];
const BEAM_START: Record<WoodMaterial["kind"], WoodMaterial> = {
  sawn: { kind: "sawn", species: "DF-L", grade: "No.2", size: "4x10", plies: 1 },
  glulam: { kind: "glulam", combo: "24F-V4", b: 5.125, d: 12 },
  scl: { kind: "scl", product: "LVL 2.0E", plies: 2, plyWidth: 1.75, d: 11.875 },
};
function MaterialEditor({
  m,
  upd,
  start = BEAM_START,
}: {
  m: { material: WoodMaterial };
  upd: (patch: { material: WoodMaterial }) => void;
  /** the size another material starts with; only these are offered */
  start?: Partial<typeof BEAM_START>;
}) {
  const mat = m.material;
  return (
    <>
      <Field label="Material">
        <Select
          value={mat.kind}
          options={[
            { value: "sawn", label: "Sawn lumber / built-up plies" },
            { value: "glulam", label: "Glued laminated timber" },
            { value: "scl", label: "Structural composite lumber (LVL / PSL / LSL)" },
          ].filter((x) => x.value in start || x.value === mat.kind)}
          onChange={(v) => upd({ material: start[v as WoodMaterial["kind"]] ?? mat })}
        />
      </Field>
      {mat.kind === "sawn" ? (
        <>
          <SawnFields
            species={mat.species}
            grade={mat.grade}
            size={mat.size}
            sizes={SAWN_SIZES}
            onChange={(x) => upd({ material: { ...mat, ...x } })}
          />
          <Field label="Plies (built-up)">
            <Select
              value={String(mat.plies)}
              options={["1", "2", "3", "4"]}
              onChange={(v) => upd({ material: { ...mat, plies: Number(v) } })}
            />
          </Field>
        </>
      ) : mat.kind === "glulam" ? (
        <Grid cols={3}>
          <Field label="Combination">
            <Select
              value={mat.combo}
              options={Object.keys(GLULAM)}
              onChange={(v) => upd({ material: { ...mat, combo: v } })}
            />
          </Field>
          <Field label="Width (in)">
            <Select
              value={String(mat.b)}
              options={GLULAM_WIDTHS.map(String)}
              onChange={(v) => upd({ material: { ...mat, b: Number(v) } })}
            />
          </Field>
          <Field label="Depth (in)">
            <Select
              value={String(mat.d)}
              options={Array.from({ length: 13 }, (_, i) => String((i + 4) * 1.5))}
              onChange={(v) => upd({ material: { ...mat, d: Number(v) } })}
            />
          </Field>
        </Grid>
      ) : (
        <>
          <Field label="Product">
            <Select
              value={mat.product}
              options={Object.keys(SCL)}
              onChange={(v) =>
                upd({
                  material: {
                    ...mat,
                    product: v,
                    plyWidth: v.startsWith("PSL") ? 3.5 : 1.75,
                    plies: v.startsWith("PSL") ? 1 : mat.plies,
                  },
                })
              }
            />
          </Field>
          <Grid cols={3}>
            <Field label="Plies">
              <Select
                value={String(mat.plies)}
                options={["1", "2", "3", "4"]}
                onChange={(v) => upd({ material: { ...mat, plies: Number(v) } })}
              />
            </Field>
            <Field label="Ply width (in)">
              <Select
                value={String(mat.plyWidth)}
                options={(mat.product.startsWith("PSL") ? PSL_WIDTHS : [1.75, 3.5]).map(String)}
                onChange={(v) => upd({ material: { ...mat, plyWidth: Number(v) } })}
              />
            </Field>
            <Field label="Depth (in)">
              <Select
                value={String(mat.d)}
                options={SCL_DEPTHS.map(String)}
                onChange={(v) => upd({ material: { ...mat, d: Number(v) } })}
              />
            </Field>
          </Grid>
        </>
      )}
    </>
  );
}

function BeamEditor({ p, m, upd }: { p: Project; m: BeamSpec; upd: Upd<BeamSpec> }) {
  return (
    <>
      <Section title="Member">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Field label="Type">
          <Select
            value={m.role}
            options={[
              { value: "beam", label: "Beam" },
              { value: "header", label: "Header" },
              { value: "ridge", label: "Ridge beam" },
              { value: "hip", label: "Hip beam" },
              { value: "valley", label: "Valley beam" },
              { value: "purlin", label: "Purlin beam (under rafters)" },
              { value: "flush", label: "Flush beam" },
              { value: "dropped", label: "Dropped beam" },
            ]}
            onChange={(v) => upd({ role: v })}
          />
        </Field>
        <MaterialEditor m={m} upd={upd} />
      </Section>
      <Section title="Spans and supports">
        <SpansFields spans={m.spans} left={m.leftCantilever} right={m.rightCantilever} onChange={(x) => upd(x)} />
        <BearingFields bearing={m.bearing} n={m.spans.length + 1} onChange={(b) => upd({ bearing: b })} />
        <Grid>
          <Field label="Top-edge unbraced length (ft)" hint="0 = joists / sheathing brace the top">
            <NumberInput value={m.luTop} min={0} onChange={(v) => upd({ luTop: v ?? 0 })} />
          </Field>
          <Field label="Bottom-edge unbraced length (ft)">
            <NumberInput value={m.luBottom} min={0} onChange={(v) => upd({ luBottom: v ?? 0 })} />
          </Field>
          <Field label="Slope, rise in 12 (blank = level)" hint="Up from end 1 to end 2; the spans are horizontal">
            <NumberInput value={m.pitch} allowEmpty min={0} onChange={(v) => upd({ pitch: v || undefined })} />
          </Field>
        </Grid>
      </Section>
      <AreaWallsEditor p={p} area={m.area} walls={m.walls} onChange={(x) => upd(x)} />
      <Section title="Other loads and criteria">
        <Collapsible title={`Line / point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} drift repeated />
        </Collapsible>
        <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as BeamSpec["deflection"] })} />
        <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
        <Check checked={m.selfWeight} onChange={(v) => upd({ selfWeight: v })} label="Include member self weight" />
        <Grid>
          <Check checked={!!m.wetService} onChange={(v) => upd({ wetService: v })} label="Wet service" />
          <Check checked={!!m.incised} onChange={(v) => upd({ incised: v })} label="Incised" />
        </Grid>
        {m.material.kind === "sawn" && m.material.plies > 1 ? (
          <Field label="C_r override (blank = 1.00)" hint="Built-up plies: verify NDS 4.3.9 before using 1.15">
            <NumberInput value={m.crOverride} allowEmpty min={1} max={1.15} onChange={(v) => upd({ crOverride: v })} />
          </Field>
        ) : null}
        <FireFields value={m.fire} beam onChange={(v) => upd({ fire: v })} />
        {m.material.kind !== "glulam" && m.material.plies > 1 ? (
          <PlyConnectionFields value={m.plyConnection} onChange={(v) => upd({ plyConnection: v })} />
        ) : null}
        <Grid cols={2}>
          <Check
            checked={!!m.spliced}
            onChange={(v) => upd({ spliced: v ? { factor: 1.25 } : undefined })}
            label="Plies spliced over supports (design one simple span; interior reaction 2 × R × factor)"
          />
          {m.spliced ? (
            <Field label="Continuity factor">
              <NumberInput
                value={m.spliced.factor}
                min={1}
                max={1.5}
                onChange={(v) => upd({ spliced: { factor: v ?? 1.25 } })}
              />
            </Field>
          ) : null}
        </Grid>
        <Collapsible title={`Notches and holes (${m.openings?.length ?? 0})`} open={!!m.openings?.length}>
          <OpeningsEditor value={m.openings ?? []} onChange={(v) => upd({ openings: v.length ? v : undefined })} />
        </Collapsible>
      </Section>
    </>
  );
}

type OpeningSpec = NonNullable<BeamSpec["openings"]>[number];

function OpeningsEditor({ value, onChange }: { value: OpeningSpec[]; onChange: (v: OpeningSpec[]) => void }) {
  const set = (i: number, patch: Partial<OpeningSpec>) =>
    onChange(value.map((o, k) => (k === i ? { ...o, ...patch } : o)));
  return (
    <div className="space-y-2">
      {value.map((o, i) => (
        <Grid key={i} cols={4}>
          <Select
            value={o.type}
            options={[
              { value: "hole", label: "Bored hole" },
              { value: "notch-top", label: "Notch, top" },
              { value: "notch-bottom", label: "Notch, bottom" },
            ]}
            onChange={(v) => set(i, { type: v })}
          />
          <Field label="x from left end (ft)">
            <NumberInput value={o.x} min={0} onChange={(v) => set(i, { x: v ?? 0 })} />
          </Field>
          <Field label={o.type === "hole" ? "Diameter (in)" : "Notch depth (in)"}>
            <NumberInput value={o.size} min={0.125} onChange={(v) => set(i, { size: v ?? o.size })} />
          </Field>
          <div className="flex gap-1">
            <Field label={o.type === "hole" ? "Offset from mid-depth (in, + up)" : "Notch length (in)"}>
              <NumberInput value={o.offset} allowEmpty onChange={(v) => set(i, { offset: v })} />
            </Field>
            <SmallButton tone="danger" title="Remove" onClick={() => onChange(value.filter((_, k) => k !== i))}>
              ✕
            </SmallButton>
          </div>
        </Grid>
      ))}
      <AddButton onClick={() => onChange([...value, { type: "hole", x: 1, size: 1 }])}>+ Add notch / hole</AddButton>
    </div>
  );
}

type PlySpec = NonNullable<BeamSpec["plyConnection"]>;

function PlyConnectionFields({ value, onChange }: { value?: PlySpec; onChange: (v: PlySpec | undefined) => void }) {
  return (
    <>
      <Check
        checked={!!value}
        onChange={(v) =>
          onChange(v ? { fastener: "nail", nail: "16d-common", rows: 2, spacing: 12, load: "one-side" } : undefined)
        }
        label="Design the fastening between plies"
      />
      {value ? (
        <Grid cols={3}>
          <Field label="Load applied">
            <Select
              value={value.load}
              options={[
                { value: "top", label: "Top (no transfer)" },
                { value: "one-side", label: "One side face" },
                { value: "both-sides", label: "Both side faces" },
              ]}
              onChange={(v) => onChange({ ...value, load: v })}
            />
          </Field>
          <Field label="Fastener">
            <Select
              value={value.fastener}
              options={[
                { value: "nail", label: "Nails" },
                { value: "bolt", label: "Through-bolts" },
              ]}
              onChange={(v) => onChange({ ...value, fastener: v })}
            />
          </Field>
          {value.fastener === "nail" ? (
            <Field label="Nail">
              <Select
                value={value.nail ?? "16d-common"}
                options={NAILS.map((n) => ({ value: n.key, label: n.label }))}
                onChange={(v) => onChange({ ...value, nail: v })}
              />
            </Field>
          ) : (
            <Field label="Bolt diameter (in)">
              <NumberInput
                value={value.boltDia ?? 0.5}
                min={0.375}
                onChange={(v) => onChange({ ...value, boltDia: v ?? 0.5 })}
              />
            </Field>
          )}
          <Field label="Rows">
            <NumberInput
              value={value.rows}
              min={1}
              step="1"
              onChange={(v) => onChange({ ...value, rows: Math.max(1, Math.round(v ?? 2)) })}
            />
          </Field>
          <Field label="Spacing (in. o.c.)">
            <NumberInput value={value.spacing} min={1} onChange={(v) => onChange({ ...value, spacing: v ?? 12 })} />
          </Field>
        </Grid>
      ) : null}
    </>
  );
}

type FireSpec = NonNullable<BeamSpec["fire"]>;

function FireFields({
  value,
  onChange,
  beam,
}: {
  value?: FireSpec;
  onChange: (v: FireSpec | undefined) => void;
  /** beams choose 3 or 4 exposed sides; posts are exposed on 4 */
  beam?: boolean;
}) {
  return (
    <>
      <Check
        checked={!!value}
        onChange={(v) => onChange(v ? { hours: 1, sides: beam ? 3 : 4 } : undefined)}
        label="Calculated fire resistance (NDS Ch. 16, exposed member)"
      />
      {value ? (
        <Grid>
          <Field label="Fire resistance (hours)">
            <NumberInput
              value={value.hours}
              min={0.25}
              max={2}
              onChange={(v) => onChange({ ...value, hours: v ?? 1 })}
            />
          </Field>
          {beam ? (
            <Field label="Exposed faces">
              <Select
                value={String(value.sides) as "3" | "4"}
                options={[
                  { value: "3", label: "3 sides (sides and bottom)" },
                  { value: "4", label: "4 sides" },
                ]}
                onChange={(v) => onChange({ ...value, sides: v === "4" ? 4 : 3 })}
              />
            </Field>
          ) : null}
        </Grid>
      ) : null}
    </>
  );
}

type AreaList = BeamSpec["area"];
type WallList = BeamSpec["walls"];

/**
 * The strip of floor or roof a line of joists / rafters brings to its end bearing: half the span, its
 * loads. Simple spans only: continuous spans and overhangs do not share by halves (carry their reaction).
 */
function areaFrom(j: MemberSpec | undefined): AreaList[number] | undefined {
  if (!j) return undefined;
  const half = (L: number) => Math.round((L / 2) * 1000) / 1000;
  const label = (L: number) => `${j.mark}, half of ${fmt(L, 2)} ft`;
  if (j.kind === "joist" || j.kind === "ijoist") {
    if (j.spans.length > 1 || j.leftCantilever || j.rightCantilever || j.extra.length) return undefined;
    const L = j.spans[0];
    return { label: label(L), trib: half(L), dead: j.dead, live: j.live };
  }
  if (j.kind === "rafter" && !j.overhang)
    return { label: label(j.run), trib: half(j.run), dead: j.dead, roofLive: j.roofLive, snow: j.snow, rise: j.rise };
  return undefined;
}

function AreaWallsEditor({
  p,
  area,
  walls,
  onChange,
}: {
  p: Project;
  area: AreaList;
  walls: WallList;
  onChange: (x: { area?: AreaList; walls?: WallList }) => void;
}) {
  const m = { area, walls };
  const upd = onChange;
  const setArea = (i: number, patch: Partial<AreaList[number]>) =>
    upd({ area: m.area.map((a, k) => (k === i ? { ...a, ...patch } : a)) });
  const setWall = (i: number, patch: Partial<WallList[number]>) =>
    upd({ walls: m.walls.map((a, k) => (k === i ? { ...a, ...patch } : a)) });
  return (
    <>
      <Section title={`Tributary area loads (${m.area.length})`}>
        {m.area.map((a, i) => (
          <div key={i} className="space-y-2 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <TextInput value={a.label} onChange={(v) => setArea(i, { label: v })} />
              </div>
              <SmallButton tone="danger" title="Remove" onClick={() => upd({ area: m.area.filter((_, k) => k !== i) })}>
                ✕
              </SmallButton>
            </div>
            <Grid cols={3}>
              <Field label="Trib. width (ft)">
                <NumberInput value={a.trib} min={0} onChange={(v) => setArea(i, { trib: v ?? a.trib })} />
              </Field>
              <Field label="From x (ft)">
                <NumberInput value={a.x1} allowEmpty min={0} onChange={(v) => setArea(i, { x1: v })} />
              </Field>
              <Field label="To x (ft)">
                <NumberInput value={a.x2} allowEmpty min={0} onChange={(v) => setArea(i, { x2: v })} />
              </Field>
            </Grid>
            <DeadField p={p} value={a.dead ?? {}} roof={(a.rise ?? 0) > 0} onChange={(v) => setArea(i, { dead: v })} />
            <Field label="Floor live use">
              <Select
                value={a.live?.use ?? "none"}
                options={LIVE_LOADS.filter((l) => !l.roof).map((l) => ({ value: l.use, label: l.label }))}
                onChange={(v) => setArea(i, { live: v === "none" ? undefined : { use: v } })}
              />
            </Field>
            <Grid cols={3}>
              <Check checked={!!a.roofLive} onChange={(v) => setArea(i, { roofLive: v })} label="Roof live" />
              <Check checked={!!a.snow} onChange={(v) => setArea(i, { snow: v })} label="Snow" />
              <Field label="Roof pitch (in 12)">
                <NumberInput value={a.rise} allowEmpty min={0} onChange={(v) => setArea(i, { rise: v })} />
              </Field>
            </Grid>
          </div>
        ))}
        <Select
          value=""
          options={[
            { value: "", label: "+ Add from joists / rafters (half span, same loads)…" },
            ...p.members.flatMap((j) => {
              const a = areaFrom(j);
              return a ? [{ value: j.id, label: `${j.mark}: ${fmt(a.trib, 2)} ft tributary` }] : [];
            }),
          ]}
          onChange={(id) => {
            const a = areaFrom(p.members.find((j) => j.id === id));
            if (a) upd({ area: [...m.area, a] });
          }}
        />
        <AddButton
          onClick={() =>
            upd({
              area: [
                ...m.area,
                {
                  label: "Floor",
                  trib: 6,
                  dead: { assemblyId: p.assemblies.find((a) => a.kind === "floor")?.id },
                  live: { use: "living" },
                },
              ],
            })
          }
        >
          + Add tributary area load
        </AddButton>
      </Section>
      <Section title={`Walls above (${m.walls.length})`}>
        {m.walls.map((w, i) => (
          <div key={i} className="space-y-2 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <TextInput value={w.label} onChange={(v) => setWall(i, { label: v })} />
              </div>
              <SmallButton
                tone="danger"
                title="Remove"
                onClick={() => upd({ walls: m.walls.filter((_, k) => k !== i) })}
              >
                ✕
              </SmallButton>
            </div>
            <DeadField
              p={p}
              value={w.dead}
              kinds={["wall"]}
              onChange={(v) => setWall(i, { dead: v })}
              label="Wall assembly"
            />
            <Grid cols={3}>
              <Field label="Height (ft)">
                <NumberInput value={w.height} min={0} onChange={(v) => setWall(i, { height: v ?? w.height })} />
              </Field>
              <Field label="From x (ft)">
                <NumberInput value={w.x1} allowEmpty min={0} onChange={(v) => setWall(i, { x1: v })} />
              </Field>
              <Field label="To x (ft)">
                <NumberInput value={w.x2} allowEmpty min={0} onChange={(v) => setWall(i, { x2: v })} />
              </Field>
            </Grid>
          </div>
        ))}
        <AddButton
          onClick={() =>
            upd({
              walls: [
                ...m.walls,
                {
                  label: "Wall above",
                  dead: { assemblyId: p.assemblies.find((a) => a.kind === "wall")?.id },
                  height: 8,
                },
              ],
            })
          }
        >
          + Add wall above
        </AddButton>
      </Section>
    </>
  );
}

const STUD_SIZES = ["2x4", "2x6", "2x8", "3x4", "3x6"];

function WallEditor({ p, m, upd }: { p: Project; m: WallSpec; upd: Upd<WallSpec> }) {
  const setPack = (i: number, patch: Partial<WallSpec["packs"][number]>) =>
    upd({ packs: m.packs.map((k, j) => (j === i ? { ...k, ...patch } : k)) });
  const setOpening = (i: number, patch: Partial<WallSpec["openings"][number]>) =>
    upd({ openings: m.openings.map((k, j) => (j === i ? { ...k, ...patch } : k)) });
  return (
    <>
      <Section title="Wall">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <SawnFields species={m.species} grade={m.grade} size={m.size} sizes={STUD_SIZES} onChange={(x) => upd(x)} />
        <SpacingField value={m.spacing} onChange={(v) => upd({ spacing: v })} />
        <Grid cols={3}>
          <Field label="Plate height (ft)">
            <NumberInput value={m.plateHeight} min={2} onChange={(v) => upd({ plateHeight: v ?? m.plateHeight })} />
          </Field>
          <Field label="Top plates">
            <NumberInput value={m.topPlates} min={1} max={3} step="1" onChange={(v) => upd({ topPlates: v ?? 2 })} />
          </Field>
          <Field label="Bottom plates">
            <NumberInput
              value={m.bottomPlates}
              min={1}
              max={2}
              step="1"
              onChange={(v) => upd({ bottomPlates: v ?? 1 })}
            />
          </Field>
        </Grid>
        <Grid>
          <Field label="Wall length (ft)">
            <NumberInput value={m.length} min={1} onChange={(v) => upd({ length: v ?? m.length })} />
          </Field>
          <Field label="Sheathing (weak-axis bracing)">
            <Select
              value={m.sheathing}
              options={[
                { value: "both", label: "Both faces" },
                { value: "one", label: "One face" },
                { value: "none", label: "None (blocking)" },
              ]}
              onChange={(v) => upd({ sheathing: v })}
            />
          </Field>
        </Grid>
        {m.sheathing === "none" ? (
          <Field label="Blocking interval (ft, 0 = none)">
            <NumberInput value={m.blocking ?? 0} min={0} onChange={(v) => upd({ blocking: v ?? 0 })} />
          </Field>
        ) : null}
        <DeadField p={p} value={m.self} kinds={["wall"]} onChange={(v) => upd({ self: v })} label="Wall self weight" />
        <Check
          label="Non-bearing wall (partition): own weight and the 5 psf interior lateral load"
          checked={!!m.nonBearing}
          onChange={(v) =>
            upd(
              v
                ? { nonBearing: true, area: [], walls: [], extra: [], links: [], packs: [], wind: { mode: "none" } }
                : { nonBearing: undefined },
            )
          }
        />
      </Section>
      {m.nonBearing ? null : (
        <>
          <Section title="Out-of-plane wind (C&C)">
            <Grid>
              <Field label="Wind">
                <Select
                  value={m.wind.mode}
                  options={[
                    { value: "computed", label: "Computed — ASCE 7 Ch. 30" },
                    { value: "entered", label: "Enter pressure" },
                    { value: "none", label: "None (interior wall)" },
                  ]}
                  onChange={(v) => upd({ wind: { ...m.wind, mode: v } })}
                />
              </Field>
              {m.wind.mode === "computed" ? (
                <Field label="Zone">
                  <Select
                    value={String(m.wind.zone ?? 4)}
                    options={[
                      { value: "4", label: "Zone 4 (interior)" },
                      { value: "5", label: "Zone 5 (corner)" },
                    ]}
                    onChange={(v) => upd({ wind: { ...m.wind, zone: v === "5" ? 5 : 4 } })}
                  />
                </Field>
              ) : m.wind.mode === "entered" ? (
                <Field label="Pressure, strength (psf)">
                  <NumberInput
                    value={m.wind.psf ?? 0}
                    min={0}
                    onChange={(v) => upd({ wind: { ...m.wind, psf: v ?? 0 } })}
                  />
                </Field>
              ) : (
                <span />
              )}
            </Grid>
            <Field
              label="Deflection limit h /"
              hint="IBC Table 1604.3: 120 flexible, 240 brittle, 360 plaster / stucco"
            >
              <NumberInput value={m.deflN} min={60} onChange={(v) => upd({ deflN: v ?? 240 })} />
            </Field>
          </Section>
          <AreaWallsEditor p={p} area={m.area} walls={m.walls} onChange={(x) => upd(x)} />
          <Section title="Other loads">
            <Collapsible title={`Line / point loads (${m.extra.length})`} open={m.extra.length > 0}>
              <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} drift />
            </Collapsible>
          </Section>
          <Section title={`Stud packs under point loads (${m.packs.length})`}>
            {m.packs.map((k, i) => (
              <Grid key={i} cols={4}>
                <Field label="Label">
                  <TextInput value={k.label ?? ""} onChange={(v) => setPack(i, { label: v })} />
                </Field>
                <Field label="At x (ft)">
                  <NumberInput value={k.x} min={0} onChange={(v) => setPack(i, { x: v ?? 0 })} />
                </Field>
                <Field label="Studs">
                  <NumberInput
                    value={k.studs}
                    min={1}
                    max={6}
                    step="1"
                    onChange={(v) => setPack(i, { studs: v ?? 2 })}
                  />
                </Field>
                <SmallButton
                  tone="danger"
                  title="Remove"
                  onClick={() => upd({ packs: m.packs.filter((_, j) => j !== i) })}
                >
                  ✕
                </SmallButton>
              </Grid>
            ))}
            <AddButton onClick={() => upd({ packs: [...m.packs, { x: 0, studs: 2, label: "" }] })}>
              + Add stud pack
            </AddButton>
            <Hint>Each point load (header, beam, post) must have a stud pack within 1 ft.</Hint>
          </Section>
        </>
      )}
      <Section title={`Openings — doors and windows (${m.openings.length})`}>
        {m.openings.map((o, i) => {
          const Lo = o.x2 - o.x1;
          return (
            <div key={i} className="space-y-1 border-b border-border pb-2">
              <Grid cols={4}>
                <Field label="Label">
                  <TextInput value={o.label} onChange={(v) => setOpening(i, { label: v })} />
                </Field>
                <Field label="Type">
                  <Select
                    value={o.type ?? "window"}
                    options={[
                      { value: "window", label: "Window" },
                      { value: "door", label: "Door" },
                    ]}
                    onChange={(v) => setOpening(i, { type: v, sill: v === "door" ? undefined : (o.sill ?? 3) })}
                  />
                </Field>
                <Field label="From x (ft)">
                  <NumberInput value={o.x1} min={0} onChange={(v) => setOpening(i, { x1: v ?? 0 })} />
                </Field>
                <Field label="To x (ft)">
                  <NumberInput value={o.x2} min={0} onChange={(v) => setOpening(i, { x2: v ?? 0 })} />
                </Field>
              </Grid>
              <Grid cols={4}>
                <Field label="Head height (ft)">
                  <NumberInput
                    value={o.head ?? 0}
                    min={0}
                    onChange={(v) => setOpening(i, { head: v ? v : undefined })}
                  />
                </Field>
                {o.type === "door" ? (
                  <span />
                ) : (
                  <Field label="Sill height (ft)">
                    <NumberInput value={o.sill ?? 0} min={0} onChange={(v) => setOpening(i, { sill: v ?? 0 })} />
                  </Field>
                )}
                <Field label="Jack studs each side">
                  <NumberInput
                    value={o.jacks ?? 0}
                    min={0}
                    max={4}
                    step="1"
                    onChange={(v) => setOpening(i, { jacks: v ? v : undefined })}
                  />
                </Field>
                <Field label="King studs each side">
                  <NumberInput
                    value={o.kings}
                    min={1}
                    max={6}
                    step="1"
                    onChange={(v) => setOpening(i, { kings: v ?? 1 })}
                  />
                </Field>
              </Grid>
              <Grid>
                <Field label="Header">
                  <TextInput value={o.header ?? ""} onChange={(v) => setOpening(i, { header: v || undefined })} />
                </Field>
                <SmallButton
                  tone="danger"
                  title="Remove"
                  onClick={() => upd({ openings: m.openings.filter((_, j) => j !== i) })}
                >
                  ✕
                </SmallButton>
              </Grid>
              {Lo > 0 ? (
                <Hint>
                  General notes for {Lo} ft: {minJacks(Lo)} jack and {minKings(Lo) ?? "per plan"} king stud(s) each
                  side.
                  {o.jacks ? "" : " Jack studs 0: header loads not carried to the jambs (enter them as point loads)."}
                </Hint>
              ) : null}
            </div>
          );
        })}
        <AddButton
          onClick={() =>
            upd({
              openings: [
                ...m.openings,
                {
                  label: `W${m.openings.length + 1}`,
                  type: "window",
                  x1: 2,
                  x2: 5,
                  head: 6.875,
                  sill: 3,
                  jacks: minJacks(3),
                  kings: minKings(3)!,
                },
              ],
            })
          }
        >
          + Add opening
        </AddButton>
        <Hint>
          With jack studs set, the loads over the opening (line loads, wall above the head, point loads within the
          opening) go through the header to the jambs and the jack studs are checked over the head height.
        </Hint>
      </Section>
    </>
  );
}

function PostEditor({ p, m, upd }: { p: Project; m: PostSpec; upd: Upd<PostSpec> }) {
  const mat = m.material;
  return (
    <>
      <Section title="Post">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        {mat.kind === "sawn" ? (
          <>
            <SawnFields
              species={mat.species}
              grade={mat.grade}
              size={mat.size}
              sizes={["4x4", "4x6", "4x8", "6x6", "6x8", "8x8", "2x4", "2x6"]}
              onChange={(x) => upd({ material: { ...mat, ...x } })}
            />
            <Grid>
              <Field label="Plies (built-up)">
                <NumberInput
                  value={mat.plies}
                  min={1}
                  max={5}
                  step="1"
                  onChange={(v) => upd({ material: { ...mat, plies: v ?? 1 } })}
                />
              </Field>
              {mat.plies > 1 ? (
                <Field label="Built-up fastening">
                  <Select
                    value={m.builtUp ?? "nailed"}
                    options={[
                      { value: "nailed", label: "Nailed (K_f 0.6)" },
                      { value: "bolted", label: "Bolted (K_f 0.75)" },
                    ]}
                    onChange={(v) => upd({ builtUp: v })}
                  />
                </Field>
              ) : (
                <span />
              )}
            </Grid>
          </>
        ) : null}
        <Grid cols={3}>
          <Field label="Height (ft)">
            <NumberInput value={m.height} min={0.5} onChange={(v) => upd({ height: v ?? m.height })} />
          </Field>
          <Field label="K_e">
            <NumberInput value={m.Ke} min={0.5} onChange={(v) => upd({ Ke: v ?? 1 })} />
          </Field>
          <Field label="Eccentricity (in)">
            <NumberInput value={m.eccentricity} allowEmpty min={0} onChange={(v) => upd({ eccentricity: v })} />
          </Field>
        </Grid>
        <Grid>
          <Field label="Weak-axis brace interval (ft)" hint="Blank = full height">
            <NumberInput value={m.braceWeak} allowEmpty min={0} onChange={(v) => upd({ braceWeak: v })} />
          </Field>
          <Field label="Strong-axis brace interval (ft)">
            <NumberInput value={m.braceStrong} allowEmpty min={0} onChange={(v) => upd({ braceStrong: v })} />
          </Field>
        </Grid>
        <Grid>
          <Field label="Exposed wind (psf, strength)" hint="Blank = none">
            <NumberInput
              value={m.wind?.psf}
              allowEmpty
              min={0}
              onChange={(v) => upd({ wind: v === undefined ? undefined : { psf: v, width: m.wind?.width ?? 1 } })}
            />
          </Field>
          <Field label="Exposed width (ft)">
            <NumberInput
              value={m.wind?.width ?? 1}
              min={0}
              onChange={(v) => upd({ wind: m.wind ? { ...m.wind, width: v ?? 1 } : undefined })}
            />
          </Field>
        </Grid>
        <Grid>
          <Field label="Bears on">
            <Select
              value={m.bearing.on}
              options={[
                { value: "concrete", label: "Concrete (post base)" },
                { value: "wood", label: "Wood beam / plate" },
                { value: "steel", label: "Steel" },
              ]}
              onChange={(v) => upd({ bearing: { ...m.bearing, on: v } })}
            />
          </Field>
          {m.bearing.on === "wood" ? (
            <Field label="Supporting member size">
              <Select
                value={m.bearing.size ?? "2x6"}
                options={[...SAWN_SIZES]}
                onChange={(v) => upd({ bearing: { ...m.bearing, size: v } })}
              />
            </Field>
          ) : (
            <span />
          )}
        </Grid>
        <Check checked={m.selfWeight} onChange={(v) => upd({ selfWeight: v })} label="Include post self weight" />
        <FireFields value={m.fire} onChange={(v) => upd({ fire: v })} />
      </Section>
      <Section title="Other loads">
        <Collapsible title={`Point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
    </>
  );
}

function TrussEditor({ p, m, upd }: { p: Project; m: TrussSpec; upd: Upd<TrussSpec> }) {
  const setB = (i: number, patch: Partial<TrussSpec["bearings"][number]>) =>
    upd({ bearings: m.bearings.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  return (
    <>
      <Section title="Truss (manufacturer design)">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Span (ft)">
            <NumberInput value={m.span} min={1} onChange={(v) => upd({ span: v ?? m.span })} />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput value={m.spacing} min={0} onChange={(v) => upd({ spacing: v ?? 24 })} />
          </Field>
          <Field label="Plies">
            <NumberInput value={m.plies} min={1} max={4} step="1" onChange={(v) => upd({ plies: v ?? 1 })} />
          </Field>
        </Grid>
        <Check checked={m.girder} onChange={(v) => upd({ girder: v })} label="Girder truss (point reactions)" />
        <Field label="Truss design reference">
          <TextInput
            value={m.designRef}
            onChange={(v) => upd({ designRef: v })}
            placeholder="Manufacturer, job no., drawing"
          />
        </Field>
        <SawnFields
          species={m.plate.species}
          grade={m.plate.grade}
          size={m.plate.size}
          sizes={["2x4", "2x6", "2x8"]}
          onChange={(x) => upd({ plate: { ...m.plate, ...x } })}
        />
      </Section>
      <Section title="Reactions per truss (lb) — W negative = uplift">
        {m.bearings.map((b, i) => (
          <div key={i} className="space-y-2 rounded-md border border-border p-2">
            <Grid cols={3}>
              <Field label="Bearing">
                <TextInput value={b.name} onChange={(v) => setB(i, { name: v })} />
              </Field>
              <Field label="x (ft)">
                <NumberInput value={b.x} min={0} onChange={(v) => setB(i, { x: v ?? 0 })} />
              </Field>
              <Field label="Width (in)">
                <NumberInput value={b.width} min={0.5} onChange={(v) => setB(i, { width: v ?? 1.5 })} />
              </Field>
            </Grid>
            <Grid cols={4}>
              {(["D", "L", "Lr", "S", "W"] as const).map((t) => (
                <Field key={t} label={t}>
                  <NumberInput value={b[t]} onChange={(v) => setB(i, { [t]: v ?? 0 })} />
                </Field>
              ))}
            </Grid>
          </div>
        ))}
        <AddButton
          onClick={() =>
            upd({
              bearings: [
                ...m.bearings,
                { name: `B${m.bearings.length + 1}`, x: 0, D: 0, L: 0, Lr: 0, S: 0, W: 0, width: 1.5 },
              ],
            })
          }
        >
          + Add bearing
        </AddButton>
      </Section>
    </>
  );
}

function ConnectorEditor({ p, m, upd }: { p: Project; m: ConnectorSpec; upd: Upd<ConnectorSpec> }) {
  const sources = p.members.filter((x) => x.id !== m.id && supportCount(x) > 0);
  const src = sources.find((x) => x.id === m.sourceId);
  return (
    <Section title="Connector">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Field label="Hardware (project hardware list)">
        <Select
          value={m.hardwareId}
          options={p.hardware.map((h) => ({ value: h.id, label: `${h.model} — ${h.description}` }))}
          onChange={(v) => upd({ hardwareId: v })}
        />
      </Field>
      <Grid cols={3}>
        <Field label="At member">
          <Select
            value={m.sourceId}
            options={sources.map((x) => ({ value: x.id, label: x.mark }))}
            onChange={(v) => upd({ sourceId: v, support: 0 })}
          />
        </Field>
        <Field label="Support">
          <Select
            value={String(m.support)}
            options={(src ? supportLabels(src) : ["A"]).map((label, k) => ({ value: String(k), label }))}
            onChange={(v) => upd({ support: Number(v) })}
          />
        </Field>
        <Field label="Quantity">
          <NumberInput value={m.quantity} min={1} max={8} step="1" onChange={(v) => upd({ quantity: v ?? 1 })} />
        </Field>
      </Grid>
      <Field label="Lateral F1 demand (lb, optional)">
        <NumberInput value={m.lateral} allowEmpty min={0} onChange={(v) => upd({ lateral: v })} />
      </Field>
    </Section>
  );
}

function FootingEditor({ p, m, upd }: { p: Project; m: FootingSpec; upd: Upd<FootingSpec> }) {
  const strip = m.type === "strip";
  return (
    <>
      <Section title={strip ? "Continuous footing" : "Pad footing"}>
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label={strip ? "Width B (ft)" : "B (ft)"}>
            <NumberInput value={m.B} min={0.5} onChange={(v) => upd({ B: v ?? m.B })} />
          </Field>
          {!strip ? (
            <Field label="L (ft)">
              <NumberInput value={m.L ?? m.B} min={0.5} onChange={(v) => upd({ L: v })} />
            </Field>
          ) : (
            <span />
          )}
          <Field label="Thickness (in)">
            <NumberInput value={m.h} min={6} onChange={(v) => upd({ h: v ?? m.h })} />
          </Field>
        </Grid>
        <Grid cols={3}>
          <Field label="Bottom below grade (in)">
            <NumberInput value={m.depth} min={6} onChange={(v) => upd({ depth: v ?? m.depth })} />
          </Field>
          <Field label="Soil over (in)">
            <NumberInput value={m.soilOver} allowEmpty min={0} onChange={(v) => upd({ soilOver: v })} />
          </Field>
          <Field label="Stories (IBC 1809.7)">
            <NumberInput value={m.stories} min={1} max={3} step="1" onChange={(v) => upd({ stories: v ?? 1 })} />
          </Field>
        </Grid>
        <Grid>
          <Field label={strip ? "Wall / stem width (in)" : "Post base c1 (in)"}>
            <NumberInput value={m.c1} min={1} onChange={(v) => upd({ c1: v ?? m.c1 })} />
          </Field>
          {!strip ? (
            <Field label="Post base c2 (in)">
              <NumberInput value={m.c2 ?? m.c1} min={1} onChange={(v) => upd({ c2: v })} />
            </Field>
          ) : (
            <Field label="Stem height (in, blank = none)">
              <NumberInput
                value={m.stem?.height}
                allowEmpty
                min={0}
                onChange={(v) => upd({ stem: v ? { width: m.stem?.width ?? m.c1, height: v } : undefined })}
              />
            </Field>
          )}
        </Grid>
        <Field
          label="Allowable soil pressure override (psf)"
          hint={`Blank = project value ${p.criteria.soil.bearing} psf`}
        >
          <NumberInput value={m.qaOverride} allowEmpty min={500} onChange={(v) => upd({ qaOverride: v })} />
        </Field>
        {!strip ? (
          <Check
            checked={!!m.thickened}
            onChange={(v) => upd({ thickened: v || undefined })}
            label="Thickened slab-on-grade under the post (monolithic with the slab)"
          />
        ) : null}
        <Check
          checked={m.frost ?? strip}
          onChange={(v) => upd({ frost: v === strip ? undefined : v })}
          label={`Frost depth applies (${p.criteria.soil.frostDepth ?? 0} in.); off = interior footing, 12 in. minimum`}
        />
      </Section>
      {!strip ? (
        <Section title="Concrete pier on the pad (size = post base / pier dimension above)">
          <Check
            checked={!!m.pier}
            onChange={(v) =>
              upd(
                v
                  ? { pier: { height: 24 }, c1: Math.max(m.c1, 12), c2: Math.max(m.c2 ?? m.c1, 12) }
                  : { pier: undefined },
              )
            }
            label="Pier on this pad (pier weight and the loads above carried to the pad)"
          />
          {m.pier ? (
            <>
              <Grid cols={4}>
                <Num
                  label="Pier height, top of pad to top (in)"
                  value={m.pier.height}
                  fallback={24}
                  min={1}
                  onChange={(v) => upd({ pier: { ...m.pier!, height: v } })}
                />
                <Field label="Vertical bars">
                  <Select
                    value={m.pier.bars?.size ?? "plain"}
                    options={["plain", "#4", "#5", "#6"] as const}
                    onChange={(v) =>
                      upd({
                        pier: {
                          ...m.pier!,
                          bars: v === "plain" ? undefined : { size: v, count: m.pier!.bars?.count ?? 4 },
                        },
                      })
                    }
                  />
                </Field>
                {m.pier.bars ? (
                  <Num
                    label="Number of bars"
                    value={m.pier.bars.count}
                    fallback={4}
                    min={4}
                    onChange={(v) => upd({ pier: { ...m.pier!, bars: { ...m.pier!.bars!, count: Math.round(v) } } })}
                  />
                ) : null}
                {m.pier.bars ? (
                  <Field label="Ties">
                    <TextInput
                      value={m.pier.ties ?? ""}
                      onChange={(v) => upd({ pier: { ...m.pier!, ties: v || undefined } })}
                    />
                  </Field>
                ) : null}
              </Grid>
              <Check
                checked={!!m.pier.bearing}
                onChange={(v) =>
                  upd({ pier: { ...m.pier!, bearing: v ? { b: 3.5, l: 3.5, Fcperp: 565 } : undefined } })
                }
                label="Check wood bearing on the pier top"
              />
              {m.pier.bearing ? (
                <Grid cols={4}>
                  <Num
                    label="Bearing width (in)"
                    value={m.pier.bearing.b}
                    fallback={3.5}
                    min={0.5}
                    onChange={(v) => upd({ pier: { ...m.pier!, bearing: { ...m.pier!.bearing!, b: v } } })}
                  />
                  <Num
                    label="Bearing length (in)"
                    value={m.pier.bearing.l}
                    fallback={3.5}
                    min={0.5}
                    onChange={(v) => upd({ pier: { ...m.pier!, bearing: { ...m.pier!.bearing!, l: v } } })}
                  />
                  <Num
                    label="F_c⊥ (psi)"
                    value={m.pier.bearing.Fcperp}
                    fallback={565}
                    min={100}
                    onChange={(v) => upd({ pier: { ...m.pier!, bearing: { ...m.pier!.bearing!, Fcperp: v } } })}
                  />
                  <Num
                    label="C_b"
                    value={m.pier.bearing.Cb ?? 1}
                    fallback={1}
                    min={1}
                    onChange={(v) => upd({ pier: { ...m.pier!, bearing: { ...m.pier!.bearing!, Cb: v } } })}
                  />
                </Grid>
              ) : null}
            </>
          ) : null}
        </Section>
      ) : null}
      <Section title="Reinforcement">
        <Grid cols={3}>
          <Field label={strip ? "Transverse bars" : "Bars each way"}>
            <Select
              value={m.rebar?.size ?? "plain"}
              options={[
                { value: "plain", label: "None (plain)" },
                ...Object.keys(BARS).map((b) => ({ value: b, label: b })),
              ]}
              onChange={(v) =>
                upd({
                  rebar:
                    v === "plain"
                      ? undefined
                      : { size: v, spacing: m.rebar?.spacing ?? 12, count: m.rebar?.count ?? 3 },
                })
              }
            />
          </Field>
          {m.rebar ? (
            strip ? (
              <Field label="Spacing (in)">
                <NumberInput
                  value={m.rebar.spacing ?? 12}
                  min={3}
                  onChange={(v) => upd({ rebar: { ...m.rebar!, spacing: v ?? 12 } })}
                />
              </Field>
            ) : (
              <Field label="Count each way">
                <NumberInput
                  value={m.rebar.count ?? 3}
                  min={2}
                  step="1"
                  onChange={(v) => upd({ rebar: { ...m.rebar!, count: v ?? 3 } })}
                />
              </Field>
            )
          ) : (
            <span />
          )}
        </Grid>
        {strip ? (
          <Grid cols={3}>
            <Field label="Longitudinal bar">
              <Select
                value={m.longitudinal?.size ?? "none"}
                options={[{ value: "none", label: "None" }, ...Object.keys(BARS).map((b) => ({ value: b, label: b }))]}
                onChange={(v) =>
                  upd({
                    longitudinal:
                      v === "none"
                        ? undefined
                        : { size: v, top: m.longitudinal?.top ?? 1, bottom: m.longitudinal?.bottom ?? 1 },
                  })
                }
              />
            </Field>
            {m.longitudinal ? (
              <>
                <Field label="Top (no.)">
                  <NumberInput
                    value={m.longitudinal.top}
                    min={0}
                    step="1"
                    onChange={(v) => upd({ longitudinal: { ...m.longitudinal!, top: v ?? 1 } })}
                  />
                </Field>
                <Field label="Bottom (no.)">
                  <NumberInput
                    value={m.longitudinal.bottom}
                    min={0}
                    step="1"
                    onChange={(v) => upd({ longitudinal: { ...m.longitudinal!, bottom: v ?? 1 } })}
                  />
                </Field>
              </>
            ) : null}
          </Grid>
        ) : null}
      </Section>
      <Section title="Uplift">
        <Grid cols={3}>
          <Field label={strip ? "Top transverse bars" : "Top bars each way"}>
            <Select
              value={m.rebarTop?.size ?? "none"}
              options={[{ value: "none", label: "None" }, ...Object.keys(BARS).map((b) => ({ value: b, label: b }))]}
              onChange={(v) =>
                upd({
                  rebarTop:
                    v === "none"
                      ? undefined
                      : { size: v, spacing: m.rebarTop?.spacing ?? 12, count: m.rebarTop?.count ?? 3 },
                })
              }
            />
          </Field>
          {m.rebarTop ? (
            strip ? (
              <Num
                label="Spacing (in)"
                value={m.rebarTop.spacing}
                fallback={12}
                min={3}
                onChange={(v) => upd({ rebarTop: { ...m.rebarTop!, spacing: v } })}
              />
            ) : (
              <Num
                label="Count each way"
                value={m.rebarTop.count}
                fallback={3}
                min={2}
                onChange={(v) => upd({ rebarTop: { ...m.rebarTop!, count: Math.round(v) } })}
              />
            )
          ) : (
            <span />
          )}
        </Grid>
        {!strip ? (
          <Grid cols={3}>
            <Field label="Monolithic grade beam">
              <Select
                value={m.gradeBeam ? "yes" : "no"}
                options={[
                  { value: "no", label: "None" },
                  { value: "yes", label: "Counted as uplift dead load" },
                ]}
                onChange={(v) => upd({ gradeBeam: v === "yes" ? { length: 10, w: 150 } : undefined })}
              />
            </Field>
            {m.gradeBeam ? (
              <>
                <Num
                  label="Length (ft)"
                  value={m.gradeBeam.length}
                  fallback={10}
                  min={0.5}
                  onChange={(v) => upd({ gradeBeam: { ...m.gradeBeam!, length: v } })}
                />
                <Num
                  label="Weight (plf)"
                  value={m.gradeBeam.w}
                  fallback={150}
                  min={1}
                  onChange={(v) => upd({ gradeBeam: { ...m.gradeBeam!, w: v } })}
                />
              </>
            ) : null}
          </Grid>
        ) : null}
      </Section>
      <FootingSetEditor p={p} m={m} upd={upd} />
      <Section title="Other loads">
        <Collapsible title={`${strip ? "Line" : "Point"} loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
    </>
  );
}

/** footing types (F1, F2 …) and the locations they are placed at (S-1 column-load table) */
function FootingSetEditor({ p, m, upd }: { p: Project; m: FootingSpec; upd: Upd<FootingSpec> }) {
  const types = m.types ?? [];
  const locs = m.locations ?? [];
  const setType = (i: number, patch: Partial<(typeof types)[number]>) =>
    upd({ types: types.map((t, k) => (k === i ? { ...t, ...patch } : t)) });
  const setLoc = (i: number, patch: Partial<(typeof locs)[number]>) =>
    upd({ locations: locs.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  return (
    <Section title="Types and locations (footing schedule)">
      <Hint>
        With locations entered, each location is designed with its own links: the assigned type, or the smallest passing
        type. Without types, the geometry above is the only type.
      </Hint>
      <Collapsible title={`Footing types (${types.length})`} open={types.length > 0}>
        {types.map((t, i) => (
          <Grid key={i} cols={3}>
            <Field label="Type mark">
              <TextInput value={t.mark} onChange={(v) => setType(i, { mark: v })} />
            </Field>
            <Num label="B (ft)" value={t.B} fallback={m.B} min={0.5} onChange={(v) => setType(i, { B: v })} />
            <Num label="L (ft)" value={t.L ?? t.B} fallback={t.B} min={0.5} onChange={(v) => setType(i, { L: v })} />
            <Num label="Thickness (in)" value={t.h} fallback={m.h} min={4} onChange={(v) => setType(i, { h: v })} />
            <Field label="Bars each way, B & T">
              <Select
                value={t.rebar?.size ?? "plain"}
                options={[
                  { value: "plain", label: "None (plain)" },
                  ...Object.keys(BARS).map((b) => ({ value: b, label: b })),
                ]}
                onChange={(v) =>
                  setType(i, v === "plain" ? { rebar: undefined } : { rebar: { size: v, count: t.rebar?.count ?? 3 } })
                }
              />
            </Field>
            {t.rebar ? (
              <Num
                label="Count each way"
                value={t.rebar.count}
                fallback={3}
                min={2}
                onChange={(v) => setType(i, { rebar: { ...t.rebar!, count: Math.round(v) } })}
              />
            ) : (
              <span />
            )}
            <Field label="Top bars">
              <Select
                value={t.rebarTop ? "same" : "none"}
                options={[
                  { value: "none", label: "None" },
                  { value: "same", label: "Same as bottom" },
                ]}
                onChange={(v) => setType(i, { rebarTop: v === "same" && t.rebar ? { ...t.rebar } : undefined })}
              />
            </Field>
            <SmallButton
              tone="danger"
              title="Remove type"
              onClick={() => upd({ types: types.filter((_, k) => k !== i) })}
            >
              Remove
            </SmallButton>
          </Grid>
        ))}
        <AddButton
          onClick={() =>
            upd({
              types: [
                ...types,
                { mark: `F${types.length + 1}`, B: m.B, L: m.L, h: m.h, rebar: m.rebar, rebarTop: m.rebarTop },
              ],
            })
          }
        >
          + Footing type
        </AddButton>
      </Collapsible>
      <Collapsible title={`Locations (${locs.length})`} open={locs.length > 0}>
        {locs.map((x, i) => (
          <div key={i}>
            <Grid cols={3}>
              <Field label="Location">
                <TextInput value={x.label} onChange={(v) => setLoc(i, { label: v })} />
              </Field>
              <Field label="Type">
                <Select
                  value={x.type ?? ""}
                  options={[
                    { value: "", label: "Smallest passing" },
                    ...(types.length ? types : [{ mark: m.mark }]).map((t) => ({ value: t.mark, label: t.mark })),
                  ]}
                  onChange={(v) => setLoc(i, { type: v || undefined })}
                />
              </Field>
              <Field label="Trib. area (ft²)">
                <NumberInput value={x.trib} allowEmpty min={0} onChange={(v) => setLoc(i, { trib: v })} />
              </Field>
            </Grid>
            <LinksEditor p={p} m={{ ...m, links: x.links }} onChange={(links) => setLoc(i, { links })} />
            <ExtraLoadsEditor extra={x.extra} onChange={(e) => setLoc(i, { extra: e })} />
            <SmallButton
              tone="danger"
              title="Remove location"
              onClick={() => upd({ locations: locs.filter((_, k) => k !== i) })}
            >
              Remove location
            </SmallButton>
          </div>
        ))}
        <AddButton
          onClick={() => upd({ locations: [...locs, { label: `L${locs.length + 1}`, links: [], extra: [] }] })}
        >
          + Location
        </AddButton>
      </Collapsible>
    </Section>
  );
}

function ShearPanelEditor({ p, m, upd }: { p: Project; m: ShearPanelSpec; upd: Upd<ShearPanelSpec> }) {
  const lines = p.lateral?.lines ?? [];
  const panels = p.hardware.filter((h) => h.kind === "panel");
  return (
    <Section title="Portal frame / prefabricated shear panel">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Field label="Wall line">
        <Select
          value={m.lineId}
          options={[
            { value: "", label: "— select —" },
            ...lines.map((l) => ({ value: l.id, label: `${l.name} (${l.dir})` })),
          ]}
          onChange={(v) => upd({ lineId: v })}
        />
      </Field>
      <Field label="Product (hardware list)">
        <Select
          value={m.panelId}
          options={[
            { value: "", label: "— add one in the hardware list —" },
            ...panels.map((h) => ({ value: h.id, label: `${h.manufacturer} ${h.model}` })),
          ]}
          onChange={(v) => upd({ panelId: v })}
        />
      </Field>
      <Grid cols={3}>
        <Field label="Number of panels">
          <NumberInput
            value={m.count}
            min={1}
            step="1"
            onChange={(v) => upd({ count: Math.max(1, Math.round(v ?? 1)) })}
          />
        </Field>
        <Field label="Wall height (ft)">
          <NumberInput value={m.h} min={2} onChange={(v) => upd({ h: v ?? m.h })} />
        </Field>
        <Field label="Start along the line (ft)">
          <NumberInput value={m.x} allowEmpty min={0} onChange={(v) => upd({ x: v })} />
        </Field>
      </Grid>
    </Section>
  );
}

function ShearWallEditor({ p, m, upd }: { p: Project; m: ShearWallSpec; upd: Upd<ShearWallSpec> }) {
  const lines = p.lateral?.lines ?? [];
  const setSide = (i: number, patch: Partial<ShearWallSpec["sides"][number]>) =>
    upd({ sides: m.sides.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const hds = p.hardware.filter((h) => h.kind === "holdown" || h.kind === "strap");
  const auto = !!p.lateral?.fromModel && !!m.plan;
  const host = p.members.find((x) => x.id === m.topFrom?.id);
  const above = p.members.find((x) => x.id === m.upliftFrom);
  const others = p.members.filter((x) => x.kind === "shearWall" && x.id !== m.id);
  return (
    <>
      <Section title="Shear wall">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        {auto ? (
          <Hint>
            From the 3D model: {m.skew ? `at ${m.skew.angle}° to X, on ` : ""}
            {lines
              .filter((l) => onLine(m, l.id))
              .map((l) => {
                const x = (l.id === m.lineId ? m.x : m.skew?.x) ?? 0;
                return `${l.name}, ${fmtFtIn(x)} to ${fmtFtIn(x + m.b * along(m, l.dir))} from the building corner`;
              })
              .join("; ") || "no wall line"}
            {above ? `; ${above.mark} stands on it` : ""}.
          </Hint>
        ) : (
          <Field label="Wall line">
            <Select
              value={m.lineId}
              options={[
                { value: "", label: "— select —" },
                ...lines.map((l) => ({ value: l.id, label: `${l.name} (${l.dir})` })),
              ]}
              onChange={(v) => upd({ lineId: v })}
            />
          </Field>
        )}
        {!p.lateral?.enabled ? (
          <Hint>Enable the lateral analysis (Lateral panel) to give this wall its demand.</Hint>
        ) : null}
        <Grid>
          <Field label="Segment length b_s (ft)">
            <NumberInput value={m.b} min={1} onChange={(v) => upd({ b: v ?? m.b })} />
          </Field>
          <Field label="Height h (ft)">
            <NumberInput value={m.h} min={2} onChange={(v) => upd({ h: v ?? m.h })} />
          </Field>
        </Grid>
        {auto ? null : (
          <>
            <Field label="Start position along the line (ft)" hint="Optional — gives the exact collector force profile">
              <NumberInput value={m.x} allowEmpty min={0} onChange={(v) => upd({ x: v })} />
            </Field>
            <Check
              checked={!!m.skew}
              onChange={(v) => upd({ skew: v ? { angle: 15, at: { x: 0, y: 0 } } : undefined })}
              label="Wall at an angle to X and Y"
            />
            {m.skew ? (
              <Grid cols={3}>
                <Field label="Angle from X (deg)">
                  <NumberInput value={m.skew.angle} onChange={(v) => upd({ skew: { ...m.skew!, angle: v ?? 0 } })} />
                </Field>
                <Field label="Middle of wall, X (ft)">
                  <NumberInput
                    value={m.skew.at.x}
                    onChange={(v) => upd({ skew: { ...m.skew!, at: { ...m.skew!.at, x: v ?? 0 } } })}
                  />
                </Field>
                <Field label="Middle of wall, Y (ft)">
                  <NumberInput
                    value={m.skew.at.y}
                    onChange={(v) => upd({ skew: { ...m.skew!, at: { ...m.skew!.at, y: v ?? 0 } } })}
                  />
                </Field>
                <Field label="Second wall line (other direction)">
                  <Select
                    value={m.skew.lineId ?? ""}
                    options={[
                      { value: "", label: "None — the lines square to it carry its push" },
                      ...lines
                        .filter((l) => l.id !== m.lineId)
                        .map((l) => ({ value: l.id, label: `${l.name} (${l.dir})` })),
                    ]}
                    onChange={(v) => upd({ skew: { ...m.skew!, lineId: v || undefined } })}
                  />
                </Field>
              </Grid>
            ) : null}
          </>
        )}
        <Check
          checked={!!m.opening}
          onChange={(v) =>
            upd({
              perforated: v ? undefined : m.perforated,
              opening: v
                ? {
                    L1: m.b / 4,
                    Lo: m.b / 2,
                    L2: m.b / 4,
                    ha: 1.5,
                    hb: 3,
                    strapId: p.hardware.find((h) => h.kind === "strap")?.id,
                  }
                : undefined,
            })
          }
          label="Force transfer around one opening (FTAO)"
        />
        {m.opening ? (
          <>
            <Grid cols={3}>
              <Field label="Pier L1 (ft)">
                <NumberInput
                  value={m.opening.L1}
                  min={1}
                  onChange={(v) => upd({ opening: { ...m.opening!, L1: v ?? 2 } })}
                />
              </Field>
              <Field label="Opening Lo (ft)">
                <NumberInput
                  value={m.opening.Lo}
                  min={1}
                  onChange={(v) => upd({ opening: { ...m.opening!, Lo: v ?? 3 } })}
                />
              </Field>
              <Field label="Pier L2 (ft)">
                <NumberInput
                  value={m.opening.L2}
                  min={1}
                  onChange={(v) => upd({ opening: { ...m.opening!, L2: v ?? 2 } })}
                />
              </Field>
            </Grid>
            <Grid cols={3}>
              <Field label="Height above opening (ft)">
                <NumberInput
                  value={m.opening.ha}
                  min={0.5}
                  onChange={(v) => upd({ opening: { ...m.opening!, ha: v ?? 1 } })}
                />
              </Field>
              <Field label="Height below opening (ft)">
                <NumberInput
                  value={m.opening.hb}
                  min={0}
                  onChange={(v) => upd({ opening: { ...m.opening!, hb: v ?? 0 } })}
                />
              </Field>
              <Field label="Strap">
                <Select
                  value={m.opening.strapId ?? ""}
                  options={[
                    { value: "", label: "— select —" },
                    ...p.hardware.filter((h) => h.kind === "strap").map((h) => ({ value: h.id, label: h.model })),
                  ]}
                  onChange={(v) => upd({ opening: { ...m.opening!, strapId: v || undefined } })}
                />
              </Field>
            </Grid>
            <Hint>Wall length b_s must equal L1 + Lo + L2.</Hint>
          </>
        ) : null}
        <Check
          checked={!!m.perforated}
          onChange={(v) =>
            upd({
              opening: v ? undefined : m.opening,
              perforated: v
                ? { segments: [m.b / 3, m.b / 3], openings: [{ width: m.b / 3, height: Math.min(4, m.h) }] }
                : undefined,
            })
          }
          label="Perforated shear wall (SDPWS 4.3.2.3)"
        />
        {m.perforated ? (
          <>
            {m.perforated.segments.map((L, i) => {
              const pf = m.perforated!;
              const o = pf.openings[i];
              const setSeg = (v: number) =>
                upd({ perforated: { ...pf, segments: pf.segments.map((x, k) => (k === i ? v : x)) } });
              const setOp = (patch: Partial<{ width: number; height: number }>) =>
                upd({ perforated: { ...pf, openings: pf.openings.map((x, k) => (k === i ? { ...x, ...patch } : x)) } });
              return (
                <Grid key={i} cols={3}>
                  <Field label={`Segment ${i + 1} L_i (ft)`}>
                    <NumberInput value={L} min={0.5} onChange={(v) => setSeg(v ?? L)} />
                  </Field>
                  {o ? (
                    <>
                      <Field label={`Opening ${i + 1} width (ft)`}>
                        <NumberInput value={o.width} min={0.5} onChange={(v) => setOp({ width: v ?? o.width })} />
                      </Field>
                      <Field label={`Opening ${i + 1} height (ft)`}>
                        <NumberInput value={o.height} min={0.5} onChange={(v) => setOp({ height: v ?? o.height })} />
                      </Field>
                    </>
                  ) : null}
                </Grid>
              );
            })}
            <div className="flex gap-2">
              <AddButton
                onClick={() =>
                  upd({
                    perforated: {
                      segments: [...m.perforated!.segments, 2],
                      openings: [...m.perforated!.openings, { width: 3, height: 4 }],
                    },
                  })
                }
              >
                + Add opening and segment
              </AddButton>
              {m.perforated.openings.length > 1 ? (
                <SmallButton
                  tone="danger"
                  title="Remove the last opening and segment"
                  onClick={() =>
                    upd({
                      perforated: {
                        segments: m.perforated!.segments.slice(0, -1),
                        openings: m.perforated!.openings.slice(0, -1),
                      },
                    })
                  }
                >
                  ✕
                </SmallButton>
              ) : null}
            </div>
            <Hint>
              Segments and openings alternate from the left end: segment 1, opening 1, segment 2, … Wall length b_s must
              equal ΣL_i + Σ opening widths.
            </Hint>
          </>
        ) : null}
      </Section>
      <Section title="Sheathing">
        {m.sides.map((x, i) => {
          const row = SHEATHING.find((r) => r.key === x.key) ?? SHEATHING[0];
          return (
            <div key={i} className="space-y-2 rounded-md border border-border p-2">
              <Grid>
                <Field label={`Side ${i + 1}`}>
                  <Select
                    value={x.key}
                    options={SHEATHING.map((r) => ({ value: r.key, label: `${r.label}, ${r.nail}` }))}
                    onChange={(v) => {
                      const r = SHEATHING.find((y) => y.key === v)!;
                      setSide(i, {
                        key: v,
                        spacing: edgeSpacings(r).includes(x.spacing as 6) ? x.spacing : edgeSpacings(r)[0],
                      });
                    }}
                  />
                </Field>
                <Field label="Edge nailing (in)">
                  <Select
                    value={String(x.spacing)}
                    options={edgeSpacings(row).map(String)}
                    onChange={(v) => setSide(i, { spacing: Number(v) })}
                  />
                </Field>
              </Grid>
              {panel1532Shear(x.key, x.spacing) ? (
                <Check
                  checked={!!x.panel1532}
                  onChange={(v) => setSide(i, { panel1532: v || undefined })}
                  label="Use 15/32 in. shear values (SDPWS Table 4.3A note: studs ≤ 16 in. o.c. or panels across studs)"
                />
              ) : null}
              <Grid cols={3}>
                <Field label="v_s override (plf)">
                  <NumberInput
                    value={x.vsOverride}
                    allowEmpty
                    min={1}
                    onChange={(v) => setSide(i, { vsOverride: v })}
                  />
                </Field>
                <Field label="G_a override">
                  <NumberInput
                    value={x.GaOverride}
                    allowEmpty
                    min={1}
                    onChange={(v) => setSide(i, { GaOverride: v })}
                  />
                </Field>
                {m.sides.length > 1 ? (
                  <SmallButton
                    tone="danger"
                    title="Remove side"
                    onClick={() => upd({ sides: m.sides.filter((_, j) => j !== i) })}
                  >
                    ✕
                  </SmallButton>
                ) : (
                  <span />
                )}
              </Grid>
            </div>
          );
        })}
        {m.sides.length < 2 ? (
          <AddButton onClick={() => upd({ sides: [...m.sides, { key: "GWB-1/2-4", spacing: 4 }] })}>
            + Add second side
          </AddButton>
        ) : null}
      </Section>
      <Section title="Framing and gravity">
        <SawnFields
          species={m.stud.species}
          grade={m.stud.grade}
          size={m.stud.size}
          sizes={STUD_SIZES}
          onChange={(x) => upd({ stud: { ...m.stud, ...x } })}
        />
        <Grid cols={3}>
          <Field label="End post size">
            <Select
              value={m.endPost.size}
              options={["2x4", "2x6", "4x4", "4x6", "6x6"]}
              onChange={(v) => upd({ endPost: { ...m.endPost, size: v } })}
            />
          </Field>
          <Field label="End post plies">
            <NumberInput
              value={m.endPost.plies}
              min={1}
              max={5}
              step="1"
              onChange={(v) => upd({ endPost: { ...m.endPost, plies: v ?? 2 } })}
            />
          </Field>
          <Field label="Rod hole (in)">
            <NumberInput
              value={m.endPost.holeDia}
              min={0}
              onChange={(v) => upd({ endPost: { ...m.endPost, holeDia: v ?? 0 } })}
            />
          </Field>
          <Field label="Studs outside the post, each end (in)">
            <NumberInput
              value={m.endPost.outside ?? 0}
              min={0}
              onChange={(v) => upd({ endPost: { ...m.endPost, outside: v || undefined } })}
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          {(["D", "L", "Lr", "S"] as const).map((t) => (
            <Field key={t} label={`Top ${t} (plf)`}>
              <NumberInput value={m.top[t]} min={0} onChange={(v) => upd({ top: { ...m.top, [t]: v ?? 0 } })} />
            </Field>
          ))}
        </Grid>
        <Hint>
          {host
            ? `Gravity on the wall: the line loads of ${host.mark}, the bearing wall it is a part of. Entered values replace them.`
            : "Gravity on the wall: entered values plus loads carried by links (below)."}
        </Hint>
        <DeadField p={p} value={m.self} kinds={["wall"]} onChange={(v) => upd({ self: v })} label="Wall self weight" />
        <Field label="Overturning resistance">
          <Select
            value={m.overturning}
            options={[
              { value: "full", label: "Whole-segment dead load (rigid body)" },
              { value: "endpost", label: "End-post tributary dead load only (Tedds)" },
            ]}
            onChange={(v) => upd({ overturning: v })}
          />
        </Field>
      </Section>
      <Section title="Hold-downs and anchorage">
        <Grid>
          <Field label="Hold-down">
            <Select
              value={m.holdownId ?? ""}
              options={[{ value: "", label: "None" }, ...hds.map((h) => ({ value: h.id, label: h.model }))]}
              onChange={(v) => upd({ holdownId: v || undefined })}
            />
          </Field>
          {auto ? null : (
            <Field label="Shear wall above (stacked)">
              <Select
                value={m.upliftFrom ?? ""}
                options={[{ value: "", label: "None" }, ...others.map((x) => ({ value: x.id, label: x.mark }))]}
                onChange={(v) => upd({ upliftFrom: v || undefined })}
              />
            </Field>
          )}
        </Grid>
        <Check
          checked={!!m.rod}
          onChange={(v) =>
            upd({
              holdownId: v ? undefined : m.holdownId,
              rod: v
                ? { d: 0.625, steel: ANCHOR_STEELS[0].label, plate: { w: 3, l: 5.5 }, takeUp: 0.04, shrinkage: 0.05 }
                : undefined,
            })
          }
          label="Continuous rod tie-down (in place of a hold-down device)"
        />
        {m.rod ? (
          <Grid cols={3}>
            <Field label="Rod diameter (in)">
              <Select
                value={String(m.rod.d)}
                options={["0.5", "0.625", "0.75", "0.875", "1", "1.125", "1.25"]}
                onChange={(v) => upd({ rod: { ...m.rod!, d: Number(v) } })}
              />
            </Field>
            <Field label="Rod steel">
              <Select
                value={m.rod.steel}
                options={ANCHOR_STEELS.map((x) => x.label)}
                onChange={(v) => upd({ rod: { ...m.rod!, steel: v } })}
              />
            </Field>
            <Field label="Plate W × L (in)">
              <div className="flex gap-1">
                <NumberInput
                  value={m.rod.plate.w}
                  min={1}
                  onChange={(v) => upd({ rod: { ...m.rod!, plate: { ...m.rod!.plate, w: v ?? 3 } } })}
                />
                <NumberInput
                  value={m.rod.plate.l}
                  min={1}
                  onChange={(v) => upd({ rod: { ...m.rod!, plate: { ...m.rod!.plate, l: v ?? 5.5 } } })}
                />
              </div>
            </Field>
            <Field label="Take-up device deflection (in)">
              <NumberInput value={m.rod.takeUp} min={0} onChange={(v) => upd({ rod: { ...m.rod!, takeUp: v ?? 0 } })} />
            </Field>
            <Field label="Shrinkage this story (in)">
              <NumberInput
                value={m.rod.shrinkage}
                min={0}
                onChange={(v) => upd({ rod: { ...m.rod!, shrinkage: v ?? 0 } })}
              />
            </Field>
          </Grid>
        ) : null}
        <Grid cols={3}>
          <Field label="Sill anchor">
            <Select
              value={m.sill.type}
              options={[
                { value: "cast-in", label: "Cast-in bolt" },
                { value: "post-installed", label: "Post-installed (ESR)" },
                { value: "framing", label: "Sole plate on wood floor (upper story)" },
              ]}
              onChange={(v) => upd({ sill: { ...m.sill, type: v } })}
            />
          </Field>
          <Field label="Diameter (in)">
            <Select
              value={String(m.sill.d)}
              options={["0.5", "0.625", "0.75"]}
              onChange={(v) => upd({ sill: { ...m.sill, d: Number(v) } })}
            />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput
              value={m.sill.spacing}
              min={6}
              onChange={(v) => upd({ sill: { ...m.sill, spacing: v ?? 48 } })}
            />
          </Field>
        </Grid>
        <Grid cols={3}>
          <Field label="Embedment (in)">
            <NumberInput value={m.sill.embed} min={4} onChange={(v) => upd({ sill: { ...m.sill, embed: v ?? 7 } })} />
          </Field>
          <Field label="Edge distance (in)">
            <NumberInput value={m.sill.edge} min={1} onChange={(v) => upd({ sill: { ...m.sill, edge: v ?? 1.75 } })} />
          </Field>
          <Field label="Sill size">
            <Select value={m.sillSize} options={["2x4", "2x6", "3x4", "3x6"]} onChange={(v) => upd({ sillSize: v })} />
          </Field>
          <Field label="Sill plate species (bearing under the end post)">
            <Select
              value={m.sillSpecies ?? "HF"}
              options={[
                { value: "HF", label: "Hem-Fir (PT)" },
                { value: "DF-L", label: "Douglas Fir-Larch (PTDF)" },
                { value: "SP", label: "Southern Pine (PT)" },
                { value: "SPF", label: "Spruce-Pine-Fir" },
              ]}
              onChange={(v) => upd({ sillSpecies: v as Species })}
            />
          </Field>
        </Grid>
        {m.sill.type === "post-installed" ? (
          <Grid>
            <Field label="Anchor (product)">
              <TextInput value={m.sill.label ?? ""} onChange={(v) => upd({ sill: { ...m.sill, label: v } })} />
            </Field>
            <Field label="Allowable shear (lb, ESR)">
              <NumberInput
                value={m.sill.allowShear}
                allowEmpty
                min={1}
                onChange={(v) => upd({ sill: { ...m.sill, allowShear: v } })}
              />
            </Field>
          </Grid>
        ) : null}
        <Check
          checked={!!m.holdownAnchor}
          onChange={(v) =>
            upd({
              holdownAnchor: v
                ? {
                    d: 0.625,
                    steel: ANCHOR_STEELS[0].label,
                    hef: 10,
                    edges: [7.5, 7.5, 30, 30],
                    plate: 2,
                    cracked: true,
                    omega: true,
                  }
                : undefined,
            })
          }
          label="Check hold-down anchor in concrete (ACI 318 Ch. 17)"
        />
        {m.holdownAnchor ? (
          <>
            <Grid cols={3}>
              <Field label="Rod dia. (in)">
                <Select
                  value={String(m.holdownAnchor.d)}
                  options={["0.625", "0.75", "0.875", "1"]}
                  onChange={(v) => upd({ holdownAnchor: { ...m.holdownAnchor!, d: Number(v) } })}
                />
              </Field>
              <Field label="h_ef (in)">
                <NumberInput
                  value={m.holdownAnchor.hef}
                  min={3}
                  onChange={(v) => upd({ holdownAnchor: { ...m.holdownAnchor!, hef: v ?? 10 } })}
                />
              </Field>
              <Field label="Plate (in square)">
                <NumberInput
                  value={m.holdownAnchor.plate}
                  min={1}
                  onChange={(v) => upd({ holdownAnchor: { ...m.holdownAnchor!, plate: v ?? 2 } })}
                />
              </Field>
            </Grid>
            <Grid cols={4}>
              {[0, 1, 2, 3].map((k) => (
                <Field key={k} label={`Edge ${k + 1} (in)`}>
                  <NumberInput
                    value={m.holdownAnchor!.edges[k]}
                    min={1}
                    onChange={(v) => {
                      const e = [...m.holdownAnchor!.edges] as [number, number, number, number];
                      e[k] = v ?? e[k];
                      upd({ holdownAnchor: { ...m.holdownAnchor!, edges: e } });
                    }}
                  />
                </Field>
              ))}
            </Grid>
            <Grid>
              <Check
                checked={m.holdownAnchor.cracked}
                onChange={(v) => upd({ holdownAnchor: { ...m.holdownAnchor!, cracked: v } })}
                label="Cracked concrete"
              />
              <Check
                checked={m.holdownAnchor.omega}
                onChange={(v) => upd({ holdownAnchor: { ...m.holdownAnchor!, omega: v } })}
                label="Ω0 amplification (17.10.5.3d)"
              />
              {m.holdownAnchor.omega ? null : (
                <>
                  <Field label="In place of Ω0 (ACI 318-19 17.10.5.3)">
                    <Select
                      value={m.holdownAnchor.omegaAlt?.clause ?? ""}
                      options={[
                        { value: "", label: "None — NOT OK in SDC C to F" },
                        { value: "a", label: "(a) ductile steel element governs" },
                        { value: "b", label: "(b) attachment yields first" },
                        { value: "c", label: "(c) force a non-yielding attachment can transmit" },
                      ]}
                      onChange={(v) =>
                        upd({
                          holdownAnchor: {
                            ...m.holdownAnchor!,
                            omegaAlt: v
                              ? { clause: v as "a" | "b" | "c", reason: m.holdownAnchor!.omegaAlt?.reason ?? "" }
                              : undefined,
                          },
                        })
                      }
                    />
                  </Field>
                  {m.holdownAnchor.omegaAlt ? (
                    <Field label="Reason (printed)">
                      <TextInput
                        value={m.holdownAnchor.omegaAlt.reason}
                        onChange={(v) =>
                          upd({
                            holdownAnchor: {
                              ...m.holdownAnchor!,
                              omegaAlt: { ...m.holdownAnchor!.omegaAlt!, reason: v },
                            },
                          })
                        }
                      />
                    </Field>
                  ) : null}
                </>
              )}
              <Check
                checked={!!m.holdownAnchor.reinf}
                onChange={(v) =>
                  upd({
                    holdownAnchor: {
                      ...m.holdownAnchor!,
                      reinf: v ? { bar: "#5", n: 2, s: 3, clrTop: 2 } : undefined,
                    },
                  })
                }
                label="Hooked vertical bars beside the anchor (17.5.2.1)"
              />
            </Grid>
            {m.holdownAnchor.reinf ? (
              <Grid cols={4}>
                <Field label="Bars">
                  <Select
                    value={m.holdownAnchor.reinf.bar}
                    options={["#4", "#5", "#6"]}
                    onChange={(bar) =>
                      upd({ holdownAnchor: { ...m.holdownAnchor!, reinf: { ...m.holdownAnchor!.reinf!, bar } } })
                    }
                  />
                </Field>
                {(
                  [
                    ["n", "Number (both sides)"],
                    ["s", "From the anchor (in)"],
                    ["clrTop", "Cover over hooks (in)"],
                  ] as const
                ).map(([k, label]) => (
                  <Field key={k} label={label}>
                    <NumberInput
                      value={m.holdownAnchor!.reinf![k]}
                      min={0}
                      onChange={(v) => {
                        const reinf = m.holdownAnchor!.reinf!;
                        upd({ holdownAnchor: { ...m.holdownAnchor!, reinf: { ...reinf, [k]: v ?? reinf[k] } } });
                      }}
                    />
                  </Field>
                ))}
              </Grid>
            ) : null}
          </>
        ) : null}
        <Grid>
          <Field label="Wind deflection factor">
            <NumberInput
              value={m.windService.factor}
              min={0.1}
              onChange={(v) => upd({ windService: { ...m.windService, factor: v ?? 0.42 } })}
            />
          </Field>
          <Field label="Wind deflection limit h /">
            <NumberInput
              value={m.windService.limitN}
              min={100}
              onChange={(v) => upd({ windService: { ...m.windService, limitN: v ?? 600 } })}
            />
          </Field>
        </Grid>
      </Section>
    </>
  );
}

/* ============================== Phase 3 editors ============================== */

const STEEL_BEAM_SHAPES = [...W_SHAPES.map((x) => x.name), ...C_SHAPES.map((x) => x.name), ...HSS_NAMES];
const STEEL_COLUMN_SHAPES = [...HSS_NAMES, ...ROUND_NAMES, ...W_SHAPES.map((x) => x.name)];
const gradeOptions = (shape: string) => {
  let fam: string;
  try {
    fam = steelShape(shape).family;
  } catch {
    fam = "W";
  }
  return STEEL_GRADES.filter((g) => g.families !== "plate" && (g.families as string[]).includes(fam)).map((g) => ({
    value: g.id,
    label: g.label,
  }));
};
const METHODS = [
  { value: "LRFD" as const, label: "LRFD (ASCE 7 §2.3)" },
  { value: "ASD" as const, label: "ASD (ASCE 7 §2.4)" },
];

function SteelSectionFields({
  shape,
  grade,
  method,
  shapes,
  onChange,
}: {
  shape: string;
  grade: string;
  method: "LRFD" | "ASD";
  shapes: string[];
  onChange: (x: { shape?: string; grade?: string; method?: "LRFD" | "ASD" }) => void;
}) {
  return (
    <Grid cols={3}>
      <Field label="Section">
        <Select
          value={shape}
          options={shapes}
          onChange={(v) => {
            const g = gradeOptions(v);
            onChange({ shape: v, grade: g.some((x) => x.value === grade) ? grade : g[0]?.value });
          }}
        />
      </Field>
      <Field label="Steel grade">
        <Select value={grade} options={gradeOptions(shape)} onChange={(v) => onChange({ grade: v })} />
      </Field>
      <Field label="Method">
        <Select value={method} options={METHODS} onChange={(v) => onChange({ method: v })} />
      </Field>
    </Grid>
  );
}

function SteelBeamEditor({ p, m, upd }: { p: Project; m: SteelBeamSpec; upd: Upd<SteelBeamSpec> }) {
  const n = m.spans.length + 1;
  const bearing = Array.from({ length: n }, (_, i) => m.bearing[i] ?? m.bearing[m.bearing.length - 1]);
  const setB = (i: number, patch: Partial<SteelBeamSpec["bearing"][number]>) =>
    upd({ bearing: bearing.map((b, k) => (k === i ? { ...b, ...patch } : b)) });
  return (
    <>
      <Section title="Steel beam">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Field label="Type">
          <Select
            value={m.role}
            options={[
              { value: "beam", label: "Beam" },
              { value: "header", label: "Header" },
              { value: "lintel", label: "Lintel" },
              { value: "ridge", label: "Ridge beam" },
              { value: "flush", label: "Flush beam" },
              { value: "dropped", label: "Dropped beam" },
            ]}
            onChange={(v) => upd({ role: v })}
          />
        </Field>
        <SteelSectionFields
          shape={m.shape}
          grade={m.grade}
          method={m.method}
          shapes={STEEL_BEAM_SHAPES}
          onChange={(x) => upd(x)}
        />
      </Section>
      <Section title="Spans, supports and bracing">
        <SpansFields spans={m.spans} left={m.leftCantilever} right={m.rightCantilever} onChange={(x) => upd(x)} />
        <Grid>
          <Check
            checked={!!m.fixedLeft}
            onChange={(v) => upd({ fixedLeft: v || undefined })}
            label="Left end fixed (moment connection)"
          />
          <Check
            checked={!!m.fixedRight}
            onChange={(v) => upd({ fixedRight: v || undefined })}
            label="Right end fixed (moment connection)"
          />
        </Grid>
        <Grid>
          <Field label="Unbraced length L_b (ft)" hint="0 = compression flange continuously braced">
            <NumberInput value={m.Lb} min={0} onChange={(v) => upd({ Lb: v ?? 0 })} />
          </Field>
          <Field label="C_b override (blank = Eq. F1-1)">
            <NumberInput value={m.CbOverride} allowEmpty min={1} max={3} onChange={(v) => upd({ CbOverride: v })} />
          </Field>
        </Grid>
        {bearing.map((b, i) => (
          <Grid key={i} cols={4}>
            <Field label={`Bearing ${String.fromCharCode(65 + i)} l_b (in)`}>
              <NumberInput value={b.lb} min={1} onChange={(v) => setB(i, { lb: v ?? b.lb })} />
            </Field>
            <Field label="On">
              <Select
                value={b.support}
                options={[
                  { value: "post", label: "Wood post (end grain)" },
                  { value: "wood", label: "Wood plate / beam" },
                  { value: "steel", label: "Steel (connection)" },
                  { value: "concrete", label: "Concrete / CMU" },
                ]}
                onChange={(v) => setB(i, { support: v })}
              />
            </Field>
            {b.support === "wood" || b.support === "post" ? (
              <>
                <Field label="Species / grade">
                  <Select
                    value={`${b.species ?? "DF-L"}|${b.grade ?? "No.2"}`}
                    options={["DF-L|No.1", "DF-L|No.2", "HF|No.2", "SP|No.2"].map((v) => ({
                      value: v,
                      label: v.replace("|", " "),
                    }))}
                    onChange={(v) => setB(i, { species: v.split("|")[0] as Species, grade: v.split("|")[1] as Grade })}
                  />
                </Field>
                <Field label="Size">
                  <Select
                    value={b.size ?? "4x4"}
                    options={["2x4", "2x6", "4x4", "4x6", "6x6", "6x8"]}
                    onChange={(v) => setB(i, { size: v })}
                  />
                </Field>
              </>
            ) : null}
          </Grid>
        ))}
      </Section>
      <AreaWallsEditor p={p} area={m.area} walls={m.walls} onChange={(x) => upd(x)} />
      <Section title="Other loads and criteria">
        <Collapsible title={`Line / point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} drift />
        </Collapsible>
        <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as SteelBeamSpec["deflection"] })} />
        <Check checked={m.selfWeight} onChange={(v) => upd({ selfWeight: v })} label="Include member self weight" />
      </Section>
      <SteelBeamCombinedFields p={p} m={m} upd={upd} />
    </>
  );
}

/** collector / wall-top beam: axial load and weak-axis bending (AISC Ch. H) */
function SteelBeamCombinedFields({ p, m, upd }: { p: Project; m: SteelBeamSpec; upd: Upd<SteelBeamSpec> }) {
  const dias = p.members.filter((x) => x.kind === "diaphragm");
  const lines = p.lateral?.lines ?? [];
  const c = m.combined;
  const zero = { D: 0, L: 0, Lr: 0, S: 0, W: 0, E: 0 };
  return (
    <Section title="Axial load and weak-axis bending (collector / wall-top beam)">
      <Grid>
        <Field label="Girt / storefront head wind (site C&C)">
          <Select
            value={m.girt ? String(m.girt.zone) : ""}
            options={[
              { value: "", label: "None" },
              { value: "4", label: "Wall zone 4 (interior)" },
              { value: "5", label: "Wall zone 5 (corner)" },
            ]}
            onChange={(v) =>
              upd({
                girt: v
                  ? { trib: m.girt?.trib ?? 5, axis: m.girt?.axis ?? "strong", zone: Number(v) as 4 | 5 }
                  : undefined,
              })
            }
          />
        </Field>
        {m.girt ? (
          <>
            <Num
              label="Tributary height (ft)"
              value={m.girt.trib}
              fallback={5}
              min={0.5}
              onChange={(v) => upd({ girt: { ...m.girt!, trib: v } })}
            />
            <Field label="Wind bends the member about">
              <Select
                value={m.girt.axis}
                options={[
                  { value: "strong", label: "Strong axis (x)" },
                  { value: "weak", label: "Weak axis (y)" },
                ]}
                onChange={(v) => upd({ girt: { ...m.girt!, axis: v as "strong" | "weak" } })}
              />
            </Field>
          </>
        ) : null}
      </Grid>
      <Grid>
        <Field label="Collector force from diaphragm">
          <Select
            value={m.collector?.diaphragmId ?? ""}
            options={[{ value: "", label: "None" }, ...dias.map((d) => ({ value: d.id, label: d.mark }))]}
            onChange={(v) =>
              upd({ collector: v ? { diaphragmId: v, line: m.collector?.line ?? lines[0]?.name ?? "" } : undefined })
            }
          />
        </Field>
        {m.collector ? (
          <Field label="Wall line">
            <Select
              value={m.collector.line}
              options={lines.map((l) => ({ value: l.name, label: `${l.name} (${l.dir})` }))}
              onChange={(v) => upd({ collector: { ...m.collector!, line: v } })}
            />
          </Field>
        ) : null}
      </Grid>
      <Check
        checked={!!c}
        onChange={(v) => upd({ combined: v ? { P: { ...zero }, wy: { ...zero } } : undefined })}
        label="Entered axial load / weak-axis line load"
      />
      {c ? (
        <>
          <VectorFields label="P (lb, + comp.)" v={c.P} onChange={(v) => upd({ combined: { ...c, P: v } })} />
          <VectorFields label="w_y (plf)" v={c.wy} onChange={(v) => upd({ combined: { ...c, wy: v } })} />
          <Grid>
            <Field label="L_cx (ft, blank = longest span)">
              <NumberInput value={c.Lcx} allowEmpty min={0.5} onChange={(v) => upd({ combined: { ...c, Lcx: v } })} />
            </Field>
            <Field label="L_cy (ft, blank = longest span)">
              <NumberInput value={c.Lcy} allowEmpty min={0.5} onChange={(v) => upd({ combined: { ...c, Lcy: v } })} />
            </Field>
          </Grid>
        </>
      ) : null}
    </Section>
  );
}

function SteelColumnEditor({ p, m, upd }: { p: Project; m: SteelColumnSpec; upd: Upd<SteelColumnSpec> }) {
  return (
    <>
      <Section title="Steel column">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <SteelSectionFields
          shape={m.shape}
          grade={m.grade}
          method={m.method}
          shapes={STEEL_COLUMN_SHAPES}
          onChange={(x) => upd(x)}
        />
        <Grid cols={4}>
          <Field label="Height (ft)">
            <NumberInput value={m.height} min={1} onChange={(v) => upd({ height: v ?? m.height })} />
          </Field>
          <Field label="K_x">
            <NumberInput value={m.Kx} min={0.5} onChange={(v) => upd({ Kx: v ?? 1 })} />
          </Field>
          <Field label="K_y">
            <NumberInput value={m.Ky} min={0.5} onChange={(v) => upd({ Ky: v ?? 1 })} />
          </Field>
          <Field label="Weak-axis L (ft)">
            <NumberInput value={m.Ly} allowEmpty min={1} onChange={(v) => upd({ Ly: v })} />
          </Field>
        </Grid>
        <Grid>
          <Field label="Eccentricity e_x (in) → M_y">
            <NumberInput value={m.ex} min={0} onChange={(v) => upd({ ex: v ?? 0 })} />
          </Field>
          <Field label="Eccentricity e_y (in) → M_x">
            <NumberInput value={m.ey} min={0} onChange={(v) => upd({ ey: v ?? 0 })} />
          </Field>
        </Grid>
        <Check
          checked={!!m.wind}
          onChange={(v) => upd({ wind: v ? { psf: 20, width: 2 } : undefined })}
          label="Wind on the column (bending about x)"
        />
        {m.wind ? (
          <Grid>
            <Field label="Wind pressure (psf, strength)">
              <NumberInput value={m.wind.psf} min={0} onChange={(v) => upd({ wind: { ...m.wind!, psf: v ?? 0 } })} />
            </Field>
            <Field label="Tributary width (ft)">
              <NumberInput
                value={m.wind.width}
                min={0}
                onChange={(v) => upd({ wind: { ...m.wind!, width: v ?? 0 } })}
              />
            </Field>
          </Grid>
        ) : null}
        <Check
          checked={!!m.cap}
          onChange={(v) => upd({ cap: v ? { length: 6, width: 5.5, species: "DF-L", grade: "No.1" } : undefined })}
          label="Check wood beam bearing on the cap plate"
        />
        {m.cap ? (
          <Grid>
            <Field label="Cap plate length along the beam (in)">
              <NumberInput value={m.cap.length} min={1} onChange={(v) => upd({ cap: { ...m.cap!, length: v ?? 6 } })} />
            </Field>
            <Field label="Beam width (in)">
              <NumberInput value={m.cap.width} min={1} onChange={(v) => upd({ cap: { ...m.cap!, width: v ?? 5.5 } })} />
            </Field>
          </Grid>
        ) : null}
        <Check checked={m.selfWeight} onChange={(v) => upd({ selfWeight: v })} label="Include column self weight" />
        <Hint>Axial loads arrive by point links from the beams above (load path) or as entered point loads.</Hint>
        <Collapsible title={`Entered point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
    </>
  );
}

function VectorFields({
  label,
  v,
  onChange,
}: {
  label: string;
  v: Record<LoadType, number>;
  onChange: (v: Record<LoadType, number>) => void;
}) {
  return (
    <Grid cols={3}>
      {LOAD_TYPES.map((t) => (
        <Field key={t} label={`${label} ${t}`}>
          <NumberInput value={v[t]} onChange={(x) => onChange({ ...v, [t]: x ?? 0 })} />
        </Field>
      ))}
    </Grid>
  );
}

function BasePlateEditor({ p, m, upd }: { p: Project; m: BasePlateSpec; upd: Upd<BasePlateSpec> }) {
  const cols = p.members.filter((x) => x.kind === "steelColumn");
  const r = m.rod;
  const setRod = (x: Partial<BasePlateSpec["rod"]>) => upd({ rod: { ...r, ...x } });
  const pier = m.pier;
  const setPier = (x: Partial<NonNullable<BasePlateSpec["pier"]>>) => pier && upd({ pier: { ...pier, ...x } });
  const hp = m.anchorReinf?.shear;
  const setHp = (x: Partial<NonNullable<typeof hp>>) =>
    hp && upd({ anchorReinf: { tension: !!m.anchorReinf?.tension, shear: { ...hp, ...x } } });
  return (
    <>
      <Section title="Base plate">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid>
          <Field label="Column above (forces)">
            <Select
              value={m.sourceId ?? ""}
              options={[
                { value: "", label: "None — entered forces only" },
                ...cols.map((c) => ({ value: c.id, label: c.mark })),
              ]}
              onChange={(v) => upd({ sourceId: v || undefined })}
            />
          </Field>
          <Field label="Method">
            <Select value={m.method} options={METHODS} onChange={(v) => upd({ method: v })} />
          </Field>
        </Grid>
        {!m.sourceId ? (
          <Field label="Column section">
            <Select value={m.column} options={STEEL_COLUMN_SHAPES} onChange={(v) => upd({ column: v })} />
          </Field>
        ) : null}
        <Grid cols={4}>
          <Field label="N (in)">
            <NumberInput
              value={m.plate.N}
              min={4}
              onChange={(v) => upd({ plate: { ...m.plate, N: v ?? m.plate.N } })}
            />
          </Field>
          <Field label="B (in)">
            <NumberInput
              value={m.plate.B}
              min={4}
              onChange={(v) => upd({ plate: { ...m.plate, B: v ?? m.plate.B } })}
            />
          </Field>
          <Field label="t_p (in)">
            <NumberInput
              value={m.plate.tp}
              min={0.25}
              onChange={(v) => upd({ plate: { ...m.plate, tp: v ?? m.plate.tp } })}
            />
          </Field>
          <Field label="Weld (in)">
            <NumberInput
              value={m.weld.w}
              min={0.125}
              onChange={(v) => upd({ weld: { ...m.weld, w: v ?? m.weld.w } })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Anchor rods">
        <Grid cols={4}>
          <Field label="Diameter (in)">
            <Select
              value={String(r.d)}
              options={["0.5", "0.625", "0.75", "0.875", "1"]}
              onChange={(v) => setRod({ d: Number(v) })}
            />
          </Field>
          <Field label="Steel">
            <Select
              value={String(r.steel)}
              options={ANCHOR_STEELS.map((a, i) => ({ value: String(i), label: a.label }))}
              onChange={(v) => setRod({ steel: Number(v) })}
            />
          </Field>
          <Field label="n_x × n_y">
            <Select
              value={`${r.nx}x${r.ny}`}
              options={["2x1", "2x2", "2x3", "3x2", "3x3"]}
              onChange={(v) => setRod({ nx: Number(v.split("x")[0]), ny: Number(v.split("x")[1]) })}
            />
          </Field>
          <Field label="Type">
            <Select
              value={r.type}
              options={[
                { value: "headed", label: "Headed / nut" },
                { value: "hooked", label: "Hooked (J)" },
              ]}
              onChange={(v) => setRod({ type: v })}
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="s_x (in)">
            <NumberInput value={r.sx} min={0} onChange={(v) => setRod({ sx: v ?? r.sx })} />
          </Field>
          <Field label="s_y (in)">
            <NumberInput value={r.sy} min={0} onChange={(v) => setRod({ sy: v ?? r.sy })} />
          </Field>
          <Field label="Edge on plate e1 (in)">
            <NumberInput value={r.e1} min={0.75} onChange={(v) => setRod({ e1: v ?? r.e1 })} />
          </Field>
          <Field label="h_ef (in)">
            <NumberInput value={r.hef} min={3} onChange={(v) => setRod({ hef: v ?? r.hef })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          {r.type === "headed" ? (
            <Field label="A_brg (in²)">
              <NumberInput value={r.Abrg} min={0.1} onChange={(v) => setRod({ Abrg: v ?? r.Abrg })} />
            </Field>
          ) : (
            <Field label="Hook e_h (in)">
              <NumberInput value={r.eh} min={1} onChange={(v) => setRod({ eh: v ?? r.eh })} />
            </Field>
          )}
          <Field label="Rods in shear">
            <NumberInput value={r.nShear} allowEmpty min={1} step="1" onChange={(v) => setRod({ nShear: v })} />
          </Field>
          <Field label="Washer t (in)">
            <NumberInput value={r.washer} min={0} onChange={(v) => setRod({ washer: v ?? 0 })} />
          </Field>
          <Check checked={r.groutPad} onChange={(v) => setRod({ groutPad: v })} label="Built-up grout pad" />
        </Grid>
      </Section>
      <Section title="Foundation">
        <Grid cols={4}>
          {["x−", "x+", "y−", "y+"].map((lab, k) => (
            <Field key={k} label={`Edge ${lab} from center (in)`}>
              <NumberInput
                value={m.foundation.edges[k]}
                min={2}
                onChange={(v) => {
                  const e = [...m.foundation.edges] as [number, number, number, number];
                  e[k] = v ?? e[k];
                  upd({ foundation: { ...m.foundation, edges: e } });
                }}
              />
            </Field>
          ))}
        </Grid>
        <Grid cols={3}>
          <Field label="Thickness h_a (in)">
            <NumberInput
              value={m.foundation.ha}
              min={4}
              onChange={(v) => upd({ foundation: { ...m.foundation, ha: v ?? 12 } })}
            />
          </Field>
          <Field label="Condition">
            <Select
              value={m.foundation.condition}
              options={[
                { value: "B", label: "B — no supplementary reinf. (φ 0.70)" },
                { value: "A", label: "A — supplementary reinf. (φ 0.75)" },
              ]}
              onChange={(v) => upd({ foundation: { ...m.foundation, condition: v } })}
            />
          </Field>
          <Check
            checked={m.foundation.cracked}
            onChange={(v) => upd({ foundation: { ...m.foundation, cracked: v } })}
            label="Cracked concrete"
          />
        </Grid>
        <Grid cols={2}>
          <Field label="Braced bay (lateral line)">
            <Select
              value={m.brace?.lineId ?? ""}
              options={[
                { value: "", label: "None" },
                ...(p.lateral?.lines ?? []).filter((l) => l.bays).map((l) => ({ value: l.id, label: l.name })),
              ]}
              onChange={(v) => upd({ brace: v ? { lineId: v, side: m.brace?.side ?? "uplift" } : undefined })}
            />
          </Field>
          {m.brace ? (
            <Field label="Column in the bay">
              <Select
                value={m.brace.side}
                options={[
                  { value: "uplift", label: "Brace foot (uplift + shear)" },
                  { value: "compression", label: "Compression column" },
                ]}
                onChange={(v) => upd({ brace: { ...m.brace!, side: v } })}
              />
            </Field>
          ) : null}
        </Grid>
      </Section>
      <Collapsible title="Pier and anchor reinforcement (ACI 318 17.5.2.1)">
        <Check
          checked={!!pier}
          onChange={(v) =>
            upd({
              pier: v
                ? {
                    bx: 18,
                    by: 18,
                    height: 36,
                    bars: { size: "#5", n: 4 },
                    tie: { size: "#3", s: 8 },
                    clr: 2.25,
                    hookTop: true,
                    clrTop: 2,
                  }
                : undefined,
              anchorReinf: v ? m.anchorReinf : undefined,
            })
          }
          label="Concrete pier under the plate (sets the edges and h_a)"
        />
        {pier ? (
          <>
            <Grid cols={4}>
              <Field label="Pier b_x (in)">
                <NumberInput value={pier.bx} min={8} onChange={(v) => setPier({ bx: v ?? pier.bx })} />
              </Field>
              <Field label="Pier b_y (in)">
                <NumberInput value={pier.by} min={8} onChange={(v) => setPier({ by: v ?? pier.by })} />
              </Field>
              <Field label="Height (in)">
                <NumberInput value={pier.height} min={6} onChange={(v) => setPier({ height: v ?? pier.height })} />
              </Field>
              <Field label="Footing depth (in)">
                <NumberInput
                  value={pier.footingDepth}
                  allowEmpty
                  min={6}
                  onChange={(v) => setPier({ footingDepth: v })}
                />
              </Field>
            </Grid>
            <Grid cols={4}>
              <Field label="Verticals">
                <Select
                  value={pier.bars.size}
                  options={Object.keys(BARS)}
                  onChange={(v) => setPier({ bars: { ...pier.bars, size: v } })}
                />
              </Field>
              <Field label="No. of verticals">
                <NumberInput
                  value={pier.bars.n}
                  min={4}
                  step="1"
                  onChange={(v) => setPier({ bars: { ...pier.bars, n: v ?? 4 } })}
                />
              </Field>
              <Field label="Ties">
                <Select
                  value={pier.tie.size}
                  options={Object.keys(BARS)}
                  onChange={(v) => setPier({ tie: { ...pier.tie, size: v } })}
                />
              </Field>
              <Field label="Tie spacing (in)">
                <NumberInput
                  value={pier.tie.s}
                  min={2}
                  onChange={(v) => setPier({ tie: { ...pier.tie, s: v ?? 8 } })}
                />
              </Field>
            </Grid>
            <Grid cols={4}>
              <Field label="Clear cover to ties (in)">
                <NumberInput value={pier.clr} min={1.5} onChange={(v) => setPier({ clr: v ?? pier.clr })} />
              </Field>
              <Field label="Top cover over bars (in)">
                <NumberInput value={pier.clrTop} min={0} onChange={(v) => setPier({ clrTop: v ?? pier.clrTop })} />
              </Field>
              <Check checked={pier.hookTop} onChange={(v) => setPier({ hookTop: v })} label="Verticals hooked at top" />
              <Check
                checked={!!m.anchorReinf?.tension}
                onChange={(v) => upd({ anchorReinf: { ...m.anchorReinf, tension: v } })}
                label="Verticals as tension anchor reinf."
              />
            </Grid>
            <Check
              checked={!!m.anchorReinf?.shear}
              onChange={(v) =>
                upd({
                  anchorReinf: {
                    tension: !!m.anchorReinf?.tension,
                    shear: v ? { bar: "#4", nPerDir: 2, legs: 2, legLength: 15, hook: true } : undefined,
                  },
                })
              }
              label="Hairpins as shear anchor reinforcement"
            />
            {hp ? (
              <Grid cols={4}>
                <Field label="Hairpin bar">
                  <Select value={hp.bar} options={Object.keys(BARS)} onChange={(v) => setHp({ bar: v })} />
                </Field>
                <Field label="Hairpins in shear direction">
                  <NumberInput value={hp.nPerDir} min={1} step="1" onChange={(v) => setHp({ nPerDir: v ?? 1 })} />
                </Field>
                <Field label="Leg beyond anchor (in)">
                  <NumberInput value={hp.legLength} min={4} onChange={(v) => setHp({ legLength: v ?? hp.legLength })} />
                </Field>
                <Check checked={hp.hook} onChange={(v) => setHp({ hook: v })} label="Hooked leg ends" />
              </Grid>
            ) : null}
          </>
        ) : null}
      </Collapsible>
      <Collapsible title="Additional unfactored base forces (by load type)">
        <VectorFields label="P (lb)" v={m.P} onChange={(v) => upd({ P: v })} />
        <VectorFields label="M (lb-ft)" v={m.M} onChange={(v) => upd({ M: v })} />
        <VectorFields label="V (lb)" v={m.V} onChange={(v) => upd({ V: v })} />
      </Collapsible>
    </>
  );
}

function BeamBearingEditor({ p, m, upd }: { p: Project; m: BeamBearingSpec; upd: Upd<BeamBearingSpec> }) {
  const beams = p.members.filter((x) => x.kind === "steelBeam");
  const src = beams.find((b) => b.id === m.sourceId);
  const a = m.anchors;
  const setA = (x: Partial<NonNullable<BeamBearingSpec["anchors"]>>) => a && upd({ anchors: { ...a, ...x } });
  const setPlate = (x: Partial<BeamBearingSpec["plate"]>) => upd({ plate: { ...m.plate, ...x } });
  const setWall = (x: Partial<BeamBearingSpec["wall"]>) => upd({ wall: { ...m.wall, ...x } });
  return (
    <>
      <Section title="Steel beam bearing plate on wall">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Steel beam (reaction)">
            <Select
              value={m.sourceId ?? ""}
              options={[
                { value: "", label: "None — entered reaction only" },
                ...beams.map((b) => ({ value: b.id, label: b.mark })),
              ]}
              onChange={(v) => upd({ sourceId: v || undefined, support: 0 })}
            />
          </Field>
          {src ? (
            <Field label="Beam support">
              <Select
                value={String(m.support)}
                options={supportLabels(src).map((l, k) => ({ value: String(k), label: l }))}
                onChange={(v) => upd({ support: Number(v) })}
              />
            </Field>
          ) : (
            <Field label="Beam section">
              <Select
                value={m.beam}
                options={[...W_SHAPES, ...C_SHAPES].map((s) => s.name)}
                onChange={(v) => upd({ beam: v, beamGrade: v.startsWith("C") ? "A36" : "A992" })}
              />
            </Field>
          )}
          <Field label="Method">
            <Select value={m.method} options={METHODS} onChange={(v) => upd({ method: v })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="N along beam (in)">
            <NumberInput value={m.plate.N} min={3} onChange={(v) => setPlate({ N: v ?? m.plate.N })} />
          </Field>
          <Field label="B along wall (in)">
            <NumberInput value={m.plate.B} min={3} onChange={(v) => setPlate({ B: v ?? m.plate.B })} />
          </Field>
          <Field label="t_p (in)">
            <NumberInput value={m.plate.tp} min={0.25} onChange={(v) => setPlate({ tp: v ?? m.plate.tp })} />
          </Field>
          <Field label="Fillet weld (in)">
            <NumberInput
              value={m.weld.w}
              min={0.125}
              onChange={(v) => upd({ weld: { ...m.weld, w: v ?? m.weld.w } })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Wall">
        <Grid cols={4}>
          <Field label="Material">
            <Select
              value={m.wall.material}
              options={[
                { value: "concrete", label: "Concrete" },
                { value: "cmu", label: "CMU (grouted)" },
              ]}
              onChange={(v) => setWall({ material: v })}
            />
          </Field>
          <Field label="Thickness (in)">
            <NumberInput value={m.wall.t} min={4} onChange={(v) => setWall({ t: v ?? m.wall.t })} />
          </Field>
          {m.wall.material === "cmu" ? (
            <Field label="f'm (psi)">
              <NumberInput value={m.wall.fm} min={1000} onChange={(v) => setWall({ fm: v ?? m.wall.fm })} />
            </Field>
          ) : (
            <p className="text-xs">f&apos;c = {p.criteria.concrete.fc} psi (project criteria)</p>
          )}
          <Field label="Plate edge to wall end (in)">
            <NumberInput value={m.wall.endDist} allowEmpty min={0} onChange={(v) => setWall({ endDist: v })} />
          </Field>
        </Grid>
      </Section>
      <Section title="Anchors">
        <Check
          checked={!!a}
          onChange={(v) =>
            upd({
              anchors: v
                ? {
                    d: 0.625,
                    steel: 0,
                    nx: 1,
                    ny: 2,
                    sx: 0,
                    sy: Math.max(3, m.plate.B - 3),
                    hef: 6,
                    type: "headed",
                    Abrg: 0.7,
                    eh: 3,
                    ha: 48,
                    cracked: true,
                    condition: "B",
                  }
                : undefined,
            })
          }
          label="Anchors through the plate"
        />
        {a ? (
          <>
            <Grid cols={4}>
              <Field label="Diameter (in)">
                <Select
                  value={String(a.d)}
                  options={["0.5", "0.625", "0.75", "0.875", "1"]}
                  onChange={(v) => setA({ d: Number(v) })}
                />
              </Field>
              <Field label="Steel">
                <Select
                  value={String(a.steel)}
                  options={ANCHOR_STEELS.map((x, i) => ({ value: String(i), label: x.label }))}
                  onChange={(v) => setA({ steel: Number(v) })}
                />
              </Field>
              <Field label="Across × along wall">
                <Select
                  value={`${a.nx}x${a.ny}`}
                  options={["1x2", "2x1", "2x2", "1x3", "2x3"]}
                  onChange={(v) => setA({ nx: Number(v.split("x")[0]), ny: Number(v.split("x")[1]) })}
                />
              </Field>
              <Field label="Type">
                <Select
                  value={a.type}
                  options={[
                    { value: "headed", label: "Headed / nut" },
                    { value: "hooked", label: "Hooked (J)" },
                  ]}
                  onChange={(v) => setA({ type: v })}
                />
              </Field>
            </Grid>
            <Grid cols={4}>
              <Field label="s across (in)">
                <NumberInput value={a.sx} min={0} onChange={(v) => setA({ sx: v ?? a.sx })} />
              </Field>
              <Field label="s along (in)">
                <NumberInput value={a.sy} min={0} onChange={(v) => setA({ sy: v ?? a.sy })} />
              </Field>
              <Field label="h_ef (in)">
                <NumberInput value={a.hef} min={3} onChange={(v) => setA({ hef: v ?? a.hef })} />
              </Field>
              {a.type === "headed" ? (
                <Field label="A_brg (in²)">
                  <NumberInput value={a.Abrg} min={0.1} onChange={(v) => setA({ Abrg: v ?? a.Abrg })} />
                </Field>
              ) : (
                <Field label="Hook e_h (in)">
                  <NumberInput value={a.eh} min={1} onChange={(v) => setA({ eh: v ?? a.eh })} />
                </Field>
              )}
            </Grid>
            <Grid cols={3}>
              <Field label="Condition">
                <Select
                  value={a.condition}
                  options={[
                    { value: "B", label: "B — no supplementary reinf. (φ 0.70)" },
                    { value: "A", label: "A — supplementary reinf. (φ 0.75)" },
                  ]}
                  onChange={(v) => setA({ condition: v })}
                />
              </Field>
              <Check checked={a.cracked} onChange={(v) => setA({ cracked: v })} label="Cracked concrete" />
            </Grid>
          </>
        ) : null}
      </Section>
      <Collapsible title="Additional unfactored forces (by load type)">
        <VectorFields label="R down (lb, − uplift)" v={m.R} onChange={(v) => upd({ R: v })} />
        <VectorFields label="H along beam (lb)" v={m.H} onChange={(v) => upd({ H: v })} />
      </Collapsible>
    </>
  );
}

function DiaphragmEditor({ p, m, upd }: { p: Project; m: DiaphragmSpec; upd: Upd<DiaphragmSpec> }) {
  const stories = p.lateral?.stories ?? [];
  const straps = p.hardware.filter((h) => h.kind === "strap");
  return (
    <>
      <Section title="Diaphragm">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        {!p.lateral?.enabled ? <Hint>Enable the lateral analysis and give the wall lines plan positions.</Hint> : null}
        <Grid cols={3}>
          <Field label="Level">
            <Select
              value={m.level}
              options={[
                { value: "roof", label: "Roof" },
                { value: "floor", label: "Floor" },
              ]}
              onChange={(v) => upd({ level: v })}
            />
          </Field>
          <Field label="Story (diaphragm at its top)">
            <Select
              value={m.storyId}
              options={stories.map((s) => ({ value: s.id, label: s.name }))}
              onChange={(v) => upd({ storyId: v })}
            />
          </Field>
          <Field label="Load direction">
            <Select value={m.dir} options={["X", "Y"] as const} onChange={(v) => upd({ dir: v })} />
          </Field>
        </Grid>
        <Field label="Sheathing (SDPWS Table 4.2A)">
          <Select
            value={m.sheathing}
            options={DIAPHRAGM_ROWS.map((r) => ({ value: r.key, label: r.label }))}
            onChange={(v) => upd({ sheathing: v })}
          />
        </Field>
        <Grid cols={3}>
          <Check checked={m.blocked} onChange={(v) => upd({ blocked: v })} label="Blocked" />
          {m.blocked ? (
            <Field label="Edge nailing (boundary / other)">
              <Select
                value={m.edge}
                options={["6/6", "4/6", "2.5/4", "2/3"] as const}
                onChange={(v) => upd({ edge: v })}
              />
            </Field>
          ) : (
            <Field label="Unblocked load case">
              <Select
                value={String(m.unblockedCase)}
                options={[
                  { value: "1", label: "Case 1" },
                  { value: "2", label: "Cases 2–6" },
                ]}
                onChange={(v) => upd({ unblockedCase: Number(v) as 1 | 2 })}
              />
            </Field>
          )}
          <Check
            checked={m.collectorOmega}
            onChange={(v) => upd({ collectorOmega: v })}
            label="Ω0 on collectors (do not use the light-frame exception)"
          />
        </Grid>
      </Section>
      <Section title="Chord / collector (double top plate)">
        <SawnFields
          species={m.chord.species}
          grade={m.chord.grade}
          size={m.chord.size}
          sizes={["2x4", "2x6", "2x8"]}
          onChange={(x) => upd({ chord: { ...m.chord, ...x } })}
        />
        <Grid cols={3}>
          <Field label="Splice">
            <Select
              value={m.chord.splice.type}
              options={[
                { value: "nails", label: "Nailed lap" },
                { value: "strap", label: "Strap" },
              ]}
              onChange={(v) =>
                upd({
                  chord: {
                    ...m.chord,
                    splice: {
                      ...m.chord.splice,
                      type: v,
                      strapId: v === "strap" ? (straps[0]?.id ?? undefined) : undefined,
                    },
                  },
                })
              }
            />
          </Field>
          {m.chord.splice.type === "nails" ? (
            <>
              <Field label="Nail">
                <Select
                  value={m.chord.splice.nail}
                  options={NAILS.map((n) => ({ value: n.key, label: n.label }))}
                  onChange={(v) => upd({ chord: { ...m.chord, splice: { ...m.chord.splice, nail: v } } })}
                />
              </Field>
              <Field label="Nails each side">
                <NumberInput
                  value={m.chord.splice.nails}
                  min={1}
                  step="1"
                  onChange={(v) => upd({ chord: { ...m.chord, splice: { ...m.chord.splice, nails: v ?? 8 } } })}
                />
              </Field>
            </>
          ) : (
            <Field label="Strap">
              <Select
                value={m.chord.splice.strapId ?? ""}
                options={straps.map((h) => ({ value: h.id, label: h.model }))}
                onChange={(v) => upd({ chord: { ...m.chord, splice: { ...m.chord.splice, strapId: v } } })}
              />
            </Field>
          )}
        </Grid>
      </Section>
    </>
  );
}

function TransferEditor({ p, m, upd }: { p: Project; m: TransferSpec; upd: Upd<TransferSpec> }) {
  const walls = p.members.filter((x) => x.kind === "shearWall");
  const lines = p.lateral?.lines ?? [];
  const clips = p.hardware.filter((h) => h.kind === "angle" || h.kind === "tie" || h.kind === "strap");
  const src = m.source.kind === "wall" ? `w:${m.source.id}` : `l:${m.source.lineId}`;
  return (
    <Section title="Shear transfer">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Grid>
        <Field label="Interface">
          <Select
            value={m.interface}
            options={[
              { value: "diaphragm-to-wall", label: "Diaphragm / blocking to top plate" },
              { value: "sole-plate", label: "Sole plate to framing below" },
              { value: "rim-to-sill", label: "Rim / blocking to sill" },
              { value: "other", label: "Other" },
            ]}
            onChange={(v) => upd({ interface: v })}
          />
        </Field>
        <Field label="Demand from">
          <Select
            value={src}
            options={[
              ...walls.map((w) => ({ value: `w:${w.id}`, label: `Shear wall ${w.mark}` })),
              ...lines.map((l) => ({ value: `l:${l.id}`, label: `Wall line ${l.name} (full length)` })),
            ]}
            onChange={(v) =>
              upd({
                source: v.startsWith("w:") ? { kind: "wall", id: v.slice(2) } : { kind: "line", lineId: v.slice(2) },
              })
            }
          />
        </Field>
      </Grid>
      <Grid cols={3}>
        <Field label="Connector">
          <Select
            value={m.connector.type}
            options={[
              { value: "clip", label: "Clip / hardware" },
              { value: "nails", label: "Nails (NDS 12.3)" },
            ]}
            onChange={(v) =>
              upd({
                connector:
                  v === "clip"
                    ? { type: "clip", hardwareId: clips[0]?.id ?? "", direction: "F1" }
                    : { type: "nails", nail: "16d-common", ts: 1.5, tm: 1.5, species: "DF-L", toenail: false, rows: 1 },
              })
            }
          />
        </Field>
        <Field label="Spacing (in)">
          <NumberInput value={m.spacing} min={1} onChange={(v) => upd({ spacing: v ?? m.spacing })} />
        </Field>
      </Grid>
      {m.connector.type === "clip" ? (
        <Grid>
          <Field label="Hardware">
            <Select
              value={m.connector.hardwareId}
              options={clips.map((h) => ({ value: h.id, label: h.model }))}
              onChange={(v) =>
                upd({
                  connector: {
                    ...(m.connector as { type: "clip"; hardwareId: string; direction: "F1" | "F2" }),
                    hardwareId: v,
                  },
                })
              }
            />
          </Field>
          <Field label="Direction">
            <Select
              value={m.connector.direction}
              options={["F1", "F2"] as const}
              onChange={(v) =>
                upd({
                  connector: {
                    ...(m.connector as { type: "clip"; hardwareId: string; direction: "F1" | "F2" }),
                    direction: v,
                  },
                })
              }
            />
          </Field>
        </Grid>
      ) : (
        (() => {
          const c = m.connector as Extract<TransferSpec["connector"], { type: "nails" }>;
          const set = (x: Partial<typeof c>) => upd({ connector: { ...c, ...x } });
          return (
            <Grid cols={4}>
              <Field label="Nail">
                <Select
                  value={c.nail}
                  options={NAILS.map((n) => ({ value: n.key, label: n.label }))}
                  onChange={(v) => set({ nail: v })}
                />
              </Field>
              <Field label="Side member t (in)">
                <NumberInput value={c.ts} min={0.5} onChange={(v) => set({ ts: v ?? c.ts })} />
              </Field>
              <Field label="Main member t (in)">
                <NumberInput value={c.tm} min={0.5} onChange={(v) => set({ tm: v ?? c.tm })} />
              </Field>
              <Field label="Rows">
                <NumberInput value={c.rows} min={1} max={3} step="1" onChange={(v) => set({ rows: v ?? 1 })} />
              </Field>
              <Check checked={c.toenail} onChange={(v) => set({ toenail: v })} label="Toe-nailed (C_tn 0.83)" />
            </Grid>
          );
        })()
      )}
    </Section>
  );
}

function UpliftEditor({ p, m, upd }: { p: Project; m: UpliftSpec; upd: Upd<UpliftSpec> }) {
  const sources = p.members.filter((x) => ["rafter", "truss", "ceilingJoist", "joist", "ijoist"].includes(x.kind));
  const src = sources.find((x) => x.id === m.sourceId);
  const setL = (i: number, x: Partial<UpliftSpec["levels"][number]>) =>
    upd({ levels: m.levels.map((l, k) => (k === i ? { ...l, ...x } : l)) });
  const hw = p.hardware.filter((h) => h.kind !== "hanger");
  return (
    <Section title="Wind uplift load path">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Grid>
        <Field label="Roof member">
          <Select
            value={m.sourceId}
            options={sources.map((x) => ({ value: x.id, label: x.mark }))}
            onChange={(v) => upd({ sourceId: v, support: 0 })}
          />
        </Field>
        <Field label="Support">
          <Select
            value={String(m.support)}
            options={(src ? supportLabels(src) : ["A"]).map((label, k) => ({ value: String(k), label }))}
            onChange={(v) => upd({ support: Number(v) })}
          />
        </Field>
      </Grid>
      {m.levels.map((l, i) => (
        <div key={i} className="space-y-2 rounded-md border border-border p-2">
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <TextInput value={l.label} onChange={(v) => setL(i, { label: v })} />
            </div>
            {m.levels.length > 1 ? (
              <SmallButton
                tone="danger"
                title="Remove"
                onClick={() => upd({ levels: m.levels.filter((_, k) => k !== i) })}
              >
                ✕
              </SmallButton>
            ) : null}
          </div>
          <Grid cols={3}>
            <Field label="Connector">
              <Select
                value={l.connector.type === "hardware" ? l.connector.hardwareId : "__entered"}
                options={[
                  ...hw.map((h) => ({ value: h.id, label: h.model })),
                  { value: "__entered", label: "Entered capacity" },
                ]}
                onChange={(v) =>
                  setL(i, {
                    connector:
                      v === "__entered"
                        ? { type: "entered", capacity: 500, source: "entered — VERIFY", model: "Anchor" }
                        : { type: "hardware", hardwareId: v },
                  })
                }
              />
            </Field>
            <Field label="Spacing (in)">
              <NumberInput value={l.spacing} min={1} onChange={(v) => setL(i, { spacing: v ?? l.spacing })} />
            </Field>
            <Field label="Dead load added above (plf)">
              <NumberInput value={l.deadAbove} min={0} onChange={(v) => setL(i, { deadAbove: v ?? 0 })} />
            </Field>
          </Grid>
          {l.connector.type === "entered" ? (
            <Grid cols={3}>
              <Field label="Model / description">
                <TextInput
                  value={l.connector.model}
                  onChange={(v) =>
                    setL(i, {
                      connector: { ...(l.connector as Extract<typeof l.connector, { type: "entered" }>), model: v },
                    })
                  }
                />
              </Field>
              <Field label="Allowable (lb)">
                <NumberInput
                  value={l.connector.capacity}
                  min={1}
                  onChange={(v) =>
                    setL(i, {
                      connector: {
                        ...(l.connector as Extract<typeof l.connector, { type: "entered" }>),
                        capacity: v ?? 1,
                      },
                    })
                  }
                />
              </Field>
              <Field label="Source">
                <TextInput
                  value={l.connector.source}
                  onChange={(v) =>
                    setL(i, {
                      connector: { ...(l.connector as Extract<typeof l.connector, { type: "entered" }>), source: v },
                    })
                  }
                />
              </Field>
            </Grid>
          ) : null}
        </div>
      ))}
      <AddButton
        onClick={() =>
          upd({
            levels: [
              ...m.levels,
              {
                label: "Next level",
                deadAbove: 0,
                connector: { type: "hardware", hardwareId: hw[0]?.id ?? "" },
                spacing: m.levels[m.levels.length - 1]?.spacing ?? 24,
              },
            ],
          })
        }
      >
        + Add connection level
      </AddButton>
    </Section>
  );
}

function LedgerEditor({ p, m, upd }: { p: Project; m: LedgerSpec; upd: Upd<LedgerSpec> }) {
  return (
    <>
      <Section title="Ledger">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <SawnFields
          species={m.ledger.species}
          grade={m.ledger.grade}
          size={m.ledger.size}
          sizes={DIMENSION_SIZES}
          onChange={(x) => upd({ ledger: { ...m.ledger, ...x } })}
        />
        <Grid cols={4}>
          <Field label="Fastener">
            <Select
              value={m.fastener.type}
              options={[
                { value: "bolt", label: "Bolt / anchor" },
                { value: "lag", label: "Lag screw" },
              ]}
              onChange={(v) => upd({ fastener: { ...m.fastener, type: v } })}
            />
          </Field>
          <Field label="Diameter (in)">
            <Select
              value={String(m.fastener.D)}
              options={["0.375", "0.5", "0.625", "0.75"]}
              onChange={(v) => upd({ fastener: { ...m.fastener, D: Number(v) } })}
            />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput
              value={m.fastener.spacing}
              min={4}
              onChange={(v) => upd({ fastener: { ...m.fastener, spacing: v ?? 24 } })}
            />
          </Field>
          <Field label="F_yb (psi)">
            <NumberInput
              value={m.fastener.Fyb}
              min={10000}
              onChange={(v) => upd({ fastener: { ...m.fastener, Fyb: v ?? 45000 } })}
            />
          </Field>
        </Grid>
        <Grid cols={3}>
          <Field label="Into">
            <Select
              value={m.support.kind}
              options={[
                { value: "wood", label: "Wood rim" },
                { value: "concrete", label: "Concrete wall" },
                { value: "cmu", label: "Grouted CMU" },
              ]}
              onChange={(v) =>
                upd({
                  support:
                    v === "wood"
                      ? { kind: "wood", species: "DF-L", thickness: 1.5 }
                      : { kind: v, Fe: v === "cmu" ? 6000 : 7500, embed: 5 },
                })
              }
            />
          </Field>
          {m.support.kind === "wood" ? (
            <Field label="Rim thickness (in)">
              <NumberInput
                value={m.support.thickness}
                min={1}
                onChange={(v) =>
                  upd({
                    support: {
                      ...(m.support as Extract<LedgerSpec["support"], { kind: "wood" }>),
                      thickness: v ?? 1.5,
                    },
                  })
                }
              />
            </Field>
          ) : (
            <>
              <Field label="Dowel bearing F_e (psi)">
                <NumberInput
                  value={m.support.Fe}
                  min={1000}
                  onChange={(v) =>
                    upd({
                      support: {
                        ...(m.support as Extract<LedgerSpec["support"], { kind: "concrete" | "cmu" }>),
                        Fe: v ?? 7500,
                      },
                    })
                  }
                />
              </Field>
              <Field label="Embedment (in)">
                <NumberInput
                  value={m.support.embed}
                  min={1}
                  onChange={(v) =>
                    upd({
                      support: {
                        ...(m.support as Extract<LedgerSpec["support"], { kind: "concrete" | "cmu" }>),
                        embed: v ?? 5,
                      },
                    })
                  }
                />
              </Field>
            </>
          )}
        </Grid>
        <Grid cols={3}>
          <Field label="Continuity factor k_c">
            <NumberInput value={m.continuity} min={1} onChange={(v) => upd({ continuity: v ?? 1.25 })} />
          </Field>
          <Field label="Wind along ledger (plf)">
            <NumberInput value={m.lateral.W} min={0} onChange={(v) => upd({ lateral: { ...m.lateral, W: v ?? 0 } })} />
          </Field>
          <Field label="Seismic along ledger (plf)">
            <NumberInput value={m.lateral.E} min={0} onChange={(v) => upd({ lateral: { ...m.lateral, E: v ?? 0 } })} />
          </Field>
        </Grid>
        <Hint>Vertical loads arrive by line links from the joists (load path) or as entered line loads.</Hint>
        <Collapsible title={`Entered line loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
    </>
  );
}

const BAR_OPTIONS = Object.keys(BARS);

function MasonryWallEditor({ p, m, upd }: { p: Project; m: MasonryWallSpec; upd: Upd<MasonryWallSpec> }) {
  const cmu = m.material === "cmu";
  const num = (v: number | undefined, d: number) => v ?? d;
  return (
    <>
      <Section title={cmu ? "CMU wall" : "Concrete wall"}>
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Length L (ft)">
            <NumberInput value={m.L} min={1} onChange={(v) => upd({ L: num(v, 12) })} />
          </Field>
          <Field label="Height h (ft)">
            <NumberInput value={m.h} min={0.5} onChange={(v) => upd({ h: num(v, 3) })} />
          </Field>
          <Field label="Thickness t (in)">
            <NumberInput value={m.t} min={4} onChange={(v) => upd({ t: num(v, 7.625) })} />
          </Field>
          <Field label="Parapet (ft)">
            <NumberInput value={m.parapet ?? 0} min={0} onChange={(v) => upd({ parapet: v || undefined })} />
          </Field>
        </Grid>
        <Field label="Out-of-plane support">
          <Select
            value={m.support}
            options={[
              { value: "pinned-fixed", label: "Pinned top (diaphragm), fixed base" },
              { value: "pinned-pinned", label: "Pinned top and base" },
              { value: "fixed-fixed", label: "Fixed top and base" },
              { value: "cantilever", label: "Cantilever (free top, fixed base)" },
            ]}
            onChange={(v) => upd({ support: v })}
          />
        </Field>
        {cmu && m.cmu ? (
          <>
            <Grid cols={4}>
              <Field label="f'm (psi)">
                <NumberInput
                  value={m.cmu.fm}
                  min={1000}
                  onChange={(v) => upd({ cmu: { ...m.cmu!, fm: num(v, 2000) } })}
                />
              </Field>
              <Field label="Mortar">
                <Select
                  value={m.cmu.mortar}
                  options={["M", "S", "N"]}
                  onChange={(v) => upd({ cmu: { ...m.cmu!, mortar: v as "M" | "S" | "N" } })}
                />
              </Field>
              <Field label="F_b / f'm">
                <NumberInput
                  value={m.cmu.FbFactor}
                  min={0.2}
                  onChange={(v) => upd({ cmu: { ...m.cmu!, FbFactor: num(v, 0.45) } })}
                />
              </Field>
              <Field label="Unit weight (pcf)">
                <NumberInput
                  value={m.cmu.block.gammaBlock}
                  min={60}
                  onChange={(v) => upd({ cmu: { ...m.cmu!, block: { ...m.cmu!.block, gammaBlock: num(v, 115) } } })}
                />
              </Field>
            </Grid>
            <Field label="f'm basis">
              <TextInput value={m.cmu.fmSource} onChange={(v) => upd({ cmu: { ...m.cmu!, fmSource: v } })} />
            </Field>
            <Check
              checked={m.cmu.shearDeformation}
              onChange={(v) => upd({ cmu: { ...m.cmu!, shearDeformation: v } })}
              label="Include shear deformation in the panel analysis"
            />
          </>
        ) : m.concrete ? (
          <Grid cols={3}>
            <Field label="f'c (psi)">
              <NumberInput
                value={m.concrete.fc}
                min={2500}
                onChange={(v) => upd({ concrete: { ...m.concrete!, fc: num(v, 2500) } })}
              />
            </Field>
            <Field label="Cover (in)">
              <NumberInput
                value={m.concrete.cover}
                min={0.75}
                onChange={(v) => upd({ concrete: { ...m.concrete!, cover: num(v, 1.5) } })}
              />
            </Field>
            <Field label="Unit weight (pcf)">
              <NumberInput
                value={m.concrete.gamma}
                min={90}
                onChange={(v) => upd({ concrete: { ...m.concrete!, gamma: num(v, 150) } })}
              />
            </Field>
          </Grid>
        ) : null}
      </Section>
      <Section title="Reinforcement">
        <Grid cols={4}>
          <Field label="Vertical bar">
            <Select
              value={m.vertical.size}
              options={BAR_OPTIONS}
              onChange={(v) => upd({ vertical: { ...m.vertical, size: v } })}
            />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput
              value={m.vertical.spacing}
              min={4}
              onChange={(v) => upd({ vertical: { ...m.vertical, spacing: num(v, 16) } })}
            />
          </Field>
          <Field label="Layout">
            <Select
              value={m.vertical.layout}
              options={[
                { value: "center", label: "Centered" },
                { value: "offset", label: "Offset (depth d)" },
                { value: "each-face", label: "Each face" },
              ]}
              onChange={(v) => upd({ vertical: { ...m.vertical, layout: v } })}
            />
          </Field>
          {m.vertical.layout === "offset" ? (
            <Field label="d from interior face (in)">
              <NumberInput
                value={m.vertical.d ?? m.t / 2}
                min={1}
                onChange={(v) => upd({ vertical: { ...m.vertical, d: v } })}
              />
            </Field>
          ) : null}
        </Grid>
        <Grid cols={3}>
          <Field label="Horizontal bar">
            <Select
              value={m.horizontal.size}
              options={BAR_OPTIONS}
              onChange={(v) => upd({ horizontal: { ...m.horizontal, size: v } })}
            />
          </Field>
          <Field label="Bars per course / layer">
            <NumberInput
              value={m.horizontal.count}
              min={1}
              onChange={(v) => upd({ horizontal: { ...m.horizontal, count: Math.max(1, Math.round(num(v, 1))) } })}
            />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput
              value={m.horizontal.spacing}
              min={4}
              onChange={(v) => upd({ horizontal: { ...m.horizontal, spacing: num(v, 16) } })}
            />
          </Field>
        </Grid>
        <Field label="Steel f_y (psi)">
          <NumberInput value={m.fy} min={40000} onChange={(v) => upd({ fy: num(v, 60000) })} />
        </Field>
      </Section>
      <Section title="Loads">
        <Grid cols={4}>
          <Field label="Wind W (psf)">
            <NumberInput value={m.wind.W} min={0} onChange={(v) => upd({ wind: { ...m.wind, W: num(v, 0) } })} />
          </Field>
          <Field label="Parapet wind (psf)">
            <NumberInput value={m.wind.Wp} min={0} onChange={(v) => upd({ wind: { ...m.wind, Wp: num(v, 0) } })} />
          </Field>
          <Field label="Added seismic (psf)">
            <NumberInput
              value={m.seismic.Eadd}
              min={0}
              onChange={(v) => upd({ seismic: { ...m.seismic, Eadd: num(v, 0) } })}
            />
          </Field>
          <Field label="Top load eccentricity (in)">
            <NumberInput value={m.eccentricity} onChange={(v) => upd({ eccentricity: num(v, 0) })} />
          </Field>
        </Grid>
        <Check
          checked={m.seismic.include}
          onChange={(v) => upd({ seismic: { ...m.seismic, include: v } })}
          label="Seismic out-of-plane load (ASCE 7 §12.11.1)"
        />
        <Grid cols={3}>
          <Field label="Retained soil height (ft)">
            <NumberInput
              value={m.soil?.height ?? 0}
              min={0}
              onChange={(v) =>
                upd({ soil: v ? { efp: m.soil?.efp ?? 45, surcharge: m.soil?.surcharge ?? 0, height: v } : undefined })
              }
            />
          </Field>
          <Field label="Equivalent fluid (pcf)">
            <NumberInput
              value={m.soil?.efp ?? 45}
              min={0}
              onChange={(v) => m.soil && upd({ soil: { ...m.soil, efp: num(v, 45) } })}
            />
          </Field>
          <Field label="Surcharge (psf)">
            <NumberInput
              value={m.soil?.surcharge ?? 0}
              min={0}
              onChange={(v) => m.soil && upd({ soil: { ...m.soil, surcharge: num(v, 0) } })}
            />
          </Field>
        </Grid>
        <Grid cols={3}>
          <Field label="In-plane wind V (lb)">
            <NumberInput
              value={m.inPlane?.W ?? 0}
              min={0}
              onChange={(v) => upd({ inPlane: { E: m.inPlane?.E ?? 0, h: m.inPlane?.h, W: num(v, 0) } })}
            />
          </Field>
          <Field label="In-plane seismic V (lb)">
            <NumberInput
              value={m.inPlane?.E ?? 0}
              min={0}
              onChange={(v) => upd({ inPlane: { W: m.inPlane?.W ?? 0, h: m.inPlane?.h, E: num(v, 0) } })}
            />
          </Field>
        </Grid>
        <Hint>Top loads arrive by line links from the walls above (load path) or as entered line loads (plf).</Hint>
        <Collapsible title={`Entered line loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
    </>
  );
}

function HoldownFootingEditor({ p, m, upd }: { p: Project; m: HoldownFootingSpec; upd: Upd<HoldownFootingSpec> }) {
  const walls = p.members.filter((x) => x.kind === "shearWall");
  const line = walls.find((w) => w.id === m.sourceId)?.lineId;
  const others = walls.filter((w) => w.lineId === line && w.id !== m.sourceId);
  return (
    <Section title="Shear-wall / hold-down footing">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Field label="Shear wall on the footing">
        <Select
          value={m.sourceId}
          options={[
            { value: "", label: "— select —" },
            ...walls.map((w) => ({ value: w.id, label: `${w.mark} ${w.description}` })),
          ]}
          onChange={(v) => upd({ sourceId: v })}
        />
      </Field>
      {others.length ? (
        <Field label="More shear walls on this length of footing">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {others.map((w) => (
              <Check
                key={w.id}
                label={w.mark}
                checked={!!m.alsoIds?.includes(w.id)}
                onChange={(on) =>
                  upd({ alsoIds: on ? [...(m.alsoIds ?? []), w.id] : m.alsoIds?.filter((x) => x !== w.id) })
                }
              />
            ))}
          </div>
        </Field>
      ) : null}
      <Grid cols={4}>
        <Field label="Length L_f (ft)">
          <NumberInput value={m.Lf} min={1} onChange={(v) => upd({ Lf: v ?? m.Lf })} />
        </Field>
        <Field label="Width B (ft)">
          <NumberInput value={m.B} min={0.75} onChange={(v) => upd({ B: v ?? m.B })} />
        </Field>
        <Field label="Thickness (in)">
          <NumberInput value={m.h} min={6} onChange={(v) => upd({ h: v ?? m.h })} />
        </Field>
        <Field label="Bottom below grade (in)">
          <NumberInput value={m.depth} min={6} onChange={(v) => upd({ depth: v ?? m.depth })} />
        </Field>
      </Grid>
      <Grid cols={3}>
        <Field label="Longitudinal bar">
          <Select
            value={m.longitudinal?.size ?? "plain"}
            options={[{ value: "plain", label: "None (plain)" }, ...BAR_OPTIONS.map((b) => ({ value: b, label: b }))]}
            onChange={(v) =>
              upd({
                longitudinal:
                  v === "plain"
                    ? undefined
                    : { top: m.longitudinal?.top ?? 2, bottom: m.longitudinal?.bottom ?? 2, size: v },
              })
            }
          />
        </Field>
        <Field label="Top bars">
          <NumberInput
            value={m.longitudinal?.top ?? 0}
            min={0}
            onChange={(v) => m.longitudinal && upd({ longitudinal: { ...m.longitudinal, top: Math.round(v ?? 0) } })}
          />
        </Field>
        <Field label="Bottom bars">
          <NumberInput
            value={m.longitudinal?.bottom ?? 0}
            min={0}
            onChange={(v) => m.longitudinal && upd({ longitudinal: { ...m.longitudinal, bottom: Math.round(v ?? 0) } })}
          />
        </Field>
      </Grid>
      <Field
        label="Allowable soil pressure override (psf)"
        hint={`Blank = project value ${p.criteria.soil.bearing} psf`}
      >
        <NumberInput value={m.qaOverride} allowEmpty min={500} onChange={(v) => upd({ qaOverride: v })} />
      </Field>
      <Hint>
        Wall gravity and in-plane forces come from the shear-wall result; other walls on the footing enter as line
        loads.
      </Hint>
      <Collapsible title={`Entered line loads (${m.extra.length})`} open={m.extra.length > 0}>
        <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
      </Collapsible>
    </Section>
  );
}

function TieInEditor({ p, m, upd }: { p: Project; m: TieInSpec; upd: Upd<TieInSpec> }) {
  const pr = m.product;
  return (
    <>
      <Section title="Tie-in to existing concrete">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Field label="Joint">
          <TextInput value={m.joint} onChange={(v) => upd({ joint: v })} />
        </Field>
        <Grid cols={4}>
          <Field label="Anchor">
            <Select
              value={m.anchor.kind}
              options={[
                { value: "rebar", label: "Reinforcing dowel" },
                { value: "rod", label: "Threaded rod" },
              ]}
              onChange={(v) =>
                upd({
                  anchor:
                    v === "rebar"
                      ? { kind: "rebar", size: "#4", fya: 60000, futa: 90000, steelLabel: "ASTM A615 Grade 60" }
                      : { kind: "rod", size: "0.625", fya: 36000, futa: 58000, steelLabel: "ASTM F1554 Grade 36" },
                })
              }
            />
          </Field>
          <Field label="Size">
            <Select
              value={m.anchor.size}
              options={m.anchor.kind === "rebar" ? BAR_OPTIONS : ["0.5", "0.625", "0.75", "0.875", "1"]}
              onChange={(v) => upd({ anchor: { ...m.anchor, size: v } })}
            />
          </Field>
          <Field label="f_ya (psi)">
            <NumberInput
              value={m.anchor.fya}
              min={30000}
              onChange={(v) => upd({ anchor: { ...m.anchor, fya: v ?? m.anchor.fya } })}
            />
          </Field>
          <Field label="f_uta (psi)">
            <NumberInput
              value={m.anchor.futa}
              min={40000}
              onChange={(v) => upd({ anchor: { ...m.anchor, futa: v ?? m.anchor.futa } })}
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Embedment h_ef (in)">
            <NumberInput value={m.hef} min={2} onChange={(v) => upd({ hef: v ?? m.hef })} />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput value={m.spacing} min={2} onChange={(v) => upd({ spacing: v ?? m.spacing })} />
          </Field>
          <Field label="Edge distance c_a1 (in)">
            <NumberInput value={m.ca1} min={1} onChange={(v) => upd({ ca1: v ?? m.ca1 })} />
          </Field>
          <Field label="Member thickness h_a (in)">
            <NumberInput value={m.ha} min={4} onChange={(v) => upd({ ha: v ?? m.ha })} />
          </Field>
        </Grid>
        <Grid cols={3}>
          <Field label="Existing f'c (psi)">
            <NumberInput
              value={m.existing.fc}
              min={2000}
              onChange={(v) => upd({ existing: { ...m.existing, fc: v ?? 2500 } })}
            />
          </Field>
          <Field label="Shear direction">
            <Select
              value={m.shearDir}
              options={[
                { value: "toward-edge", label: "Toward the edge" },
                { value: "parallel-edge", label: "Parallel to the edge" },
              ]}
              onChange={(v) => upd({ shearDir: v })}
            />
          </Field>
          <span />
        </Grid>
        <Check
          checked={m.existing.cracked}
          onChange={(v) => upd({ existing: { ...m.existing, cracked: v } })}
          label="Cracked concrete"
        />
        <Check
          checked={m.existing.verified}
          onChange={(v) => upd({ existing: { ...m.existing, verified: v } })}
          label="Existing concrete strength verified (cores / record drawings)"
        />
      </Section>
      <Section title="Adhesive (ICC-ES report values)">
        <Grid cols={2}>
          <Field label="Product">
            <TextInput value={pr.name} onChange={(v) => upd({ product: { ...pr, name: v } })} />
          </Field>
          <Field label="Report">
            <TextInput value={pr.report} onChange={(v) => upd({ product: { ...pr, report: v } })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="τ_cr (psi)">
            <NumberInput
              value={pr.tauCr}
              min={50}
              onChange={(v) => upd({ product: { ...pr, tauCr: v ?? pr.tauCr } })}
            />
          </Field>
          <Field label="τ_uncr (psi)">
            <NumberInput
              value={pr.tauUncr}
              min={50}
              onChange={(v) => upd({ product: { ...pr, tauUncr: v ?? pr.tauUncr } })}
            />
          </Field>
          <Field label="φ bond">
            <NumberInput
              value={pr.phiBond}
              min={0.4}
              max={0.75}
              onChange={(v) => upd({ product: { ...pr, phiBond: v ?? pr.phiBond } })}
            />
          </Field>
          <Field label="φ concrete">
            <NumberInput
              value={pr.phiConcrete}
              min={0.4}
              max={0.75}
              onChange={(v) => upd({ product: { ...pr, phiConcrete: v ?? pr.phiConcrete } })}
            />
          </Field>
        </Grid>
        <Check
          checked={pr.verified}
          onChange={(v) => upd({ product: { ...pr, verified: v } })}
          label="Values checked against the current report"
        />
      </Section>
      <Section title="Demand (strength level, per ft of joint)">
        <Grid cols={3}>
          <Field label="Tension N_u (plf)">
            <NumberInput value={m.demand.Nu} min={0} onChange={(v) => upd({ demand: { ...m.demand, Nu: v ?? 0 } })} />
          </Field>
          <Field label="Shear V_u (plf)">
            <NumberInput value={m.demand.Vu} min={0} onChange={(v) => upd({ demand: { ...m.demand, Vu: v ?? 0 } })} />
          </Field>
          <Field label="Source">
            <TextInput value={m.demand.source} onChange={(v) => upd({ demand: { ...m.demand, source: v } })} />
          </Field>
        </Grid>
        <Check
          checked={!!m.shearFriction}
          onChange={(v) => upd({ shearFriction: v ? { Vu: m.demand.Vu, roughened: false, Ac: 12 * m.ha } : undefined })}
          label="Check shear friction across the joint (ACI 318 22.9)"
        />
        {m.shearFriction ? (
          <Grid cols={3}>
            <Field label="V_u along joint (plf)">
              <NumberInput
                value={m.shearFriction.Vu}
                min={0}
                onChange={(v) => upd({ shearFriction: { ...m.shearFriction!, Vu: v ?? 0 } })}
              />
            </Field>
            <Field label="Contact area A_c (in²/ft)">
              <NumberInput
                value={m.shearFriction.Ac}
                min={1}
                onChange={(v) => upd({ shearFriction: { ...m.shearFriction!, Ac: v ?? 12 } })}
              />
            </Field>
            <Check
              checked={m.shearFriction.roughened}
              onChange={(v) => upd({ shearFriction: { ...m.shearFriction!, roughened: v } })}
              label="Roughened to ¼ in. amplitude"
            />
          </Grid>
        ) : null}
      </Section>
    </>
  );
}

/** Starting layout for a custom truss: the current preset (pitched types) or a Fink at the current span / pitch. */
function layoutFrom(m: WoodTrussSpec): CustomLayout {
  const base = m.type === "parallel" || m.type === "custom" ? "fink" : m.type;
  const g = buildTruss(base, m.span, m.pitch || 4);
  return {
    nodes: g.nodes.map(({ x, y, onTopChord, onBottomChord }) => ({ x, y, top: onTopChord, bottom: onBottomChord })),
    members: g.members.map(({ a, b, group }) => ({ a, b, group })),
  };
}

/** TrussCalc custom truss builder: joint coordinates and member connections, validated before analysis. */
function CustomLayoutFields({
  layout,
  span,
  onChange,
}: {
  layout: CustomLayout;
  span: number;
  onChange: (l: CustomLayout) => void;
}) {
  const err = customLayoutError(layout, span);
  const name = (i: number) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i] ?? `N${i}`;
  const setNode = (i: number, patch: Partial<CustomLayout["nodes"][number]>) =>
    onChange({ ...layout, nodes: layout.nodes.map((n, k) => (k === i ? { ...n, ...patch } : n)) });
  const setMember = (i: number, patch: Partial<CustomLayout["members"][number]>) =>
    onChange({ ...layout, members: layout.members.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const removeNode = (i: number) =>
    onChange({
      nodes: layout.nodes.filter((_, k) => k !== i),
      members: layout.members
        .filter((x) => x.a !== i && x.b !== i)
        .map((x) => ({ ...x, a: x.a > i ? x.a - 1 : x.a, b: x.b > i ? x.b - 1 : x.b })),
    });
  const nodeOpts = layout.nodes.map((_, i) => ({ value: String(i), label: name(i) }));
  return (
    <Collapsible title={`Custom layout: ${layout.nodes.length} joints, ${layout.members.length} members`} open>
      <p className="text-[11px] text-muted-foreground">
        Origin at the left bearing (0, 0); right bearing at (span, 0). Members = 2 × joints − 3 (statically
        determinate).
      </p>
      {layout.nodes.map((n, i) => (
        <div key={`n${i}`} className="grid grid-cols-[2rem_1fr_1fr_auto_auto_auto] items-end gap-2">
          <span className="pb-2 text-xs font-bold">{name(i)}</span>
          <Field label="x (ft)">
            <NumberInput value={n.x} onChange={(v) => setNode(i, { x: v ?? 0 })} />
          </Field>
          <Field label="y (ft)">
            <NumberInput value={n.y} onChange={(v) => setNode(i, { y: v ?? 0 })} />
          </Field>
          <Check checked={n.top} onChange={(v) => setNode(i, { top: v })} label="Top chord" />
          <Check checked={n.bottom} onChange={(v) => setNode(i, { bottom: v })} label="Bottom chord" />
          <SmallButton tone="danger" title="Remove joint" onClick={() => removeNode(i)}>
            ✕
          </SmallButton>
        </div>
      ))}
      <AddButton
        onClick={() =>
          onChange({ ...layout, nodes: [...layout.nodes, { x: span / 2, y: 1, top: false, bottom: false }] })
        }
      >
        + Joint
      </AddButton>
      {layout.members.map((x, i) => (
        <div key={`m${i}`} className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2">
          <Field label={`Member ${i + 1} from`}>
            <Select value={String(x.a)} options={nodeOpts} onChange={(v) => setMember(i, { a: Number(v) })} />
          </Field>
          <Field label="to">
            <Select value={String(x.b)} options={nodeOpts} onChange={(v) => setMember(i, { b: Number(v) })} />
          </Field>
          <Field label="Group">
            <Select<MemberGroup>
              value={x.group}
              options={[
                { value: "TC", label: "Top chord" },
                { value: "BC", label: "Bottom chord" },
                { value: "WEB", label: "Web" },
                { value: "EV", label: "End vertical" },
              ]}
              onChange={(v) => setMember(i, { group: v })}
            />
          </Field>
          <SmallButton
            tone="danger"
            title="Remove member"
            onClick={() => onChange({ ...layout, members: layout.members.filter((_, k) => k !== i) })}
          >
            ✕
          </SmallButton>
        </div>
      ))}
      <AddButton onClick={() => onChange({ ...layout, members: [...layout.members, { a: 0, b: 1, group: "WEB" }] })}>
        + Member
      </AddButton>
      <p className={`text-[11px] font-medium ${err ? "text-destructive" : "text-emerald-700"}`}>
        {err ?? "Layout valid — stable and statically determinate."}
      </p>
    </Collapsible>
  );
}

const STEEL_TRUSS_SHAPES = [
  ...HSS_NAMES,
  ...ROUND_NAMES,
  ...W_SHAPES.map((x) => x.name),
  ...C_SHAPES.map((x) => x.name),
];

function SteelTrussEditor({ p, m, upd }: { p: Project; m: SteelTrussSpec; upd: Upd<SteelTrussSpec> }) {
  const req = STEEL_TRUSS_PATTERNS[m.pattern].required;
  const section = (k: keyof typeof STEEL_TRUSS_GROUPS) => {
    const s = m.sections[k];
    const optional = k !== "TC" && k !== "BC";
    return (
      <Grid cols={3} key={k}>
        <Field label={`${STEEL_TRUSS_GROUPS[k]} section`}>
          <Select
            value={s?.shape ?? "none"}
            options={[
              ...(optional && !req.includes(k) ? [{ value: "none", label: "None — omitted" }] : []),
              ...STEEL_TRUSS_SHAPES.map((x) => ({ value: x, label: x })),
            ]}
            onChange={(v) => {
              if (v === "none") return upd({ sections: { ...m.sections, [k]: undefined } });
              const g = gradeOptions(v);
              upd({
                sections: {
                  ...m.sections,
                  [k]: { shape: v, grade: s && g.some((x) => x.value === s.grade) ? s.grade : g[0]?.value },
                },
              });
            }}
          />
        </Field>
        <Field label="Grade">
          {s ? (
            <Select
              value={s.grade}
              options={gradeOptions(s.shape)}
              onChange={(v) => upd({ sections: { ...m.sections, [k]: { ...s, grade: v } } })}
            />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </Field>
        <span />
      </Grid>
    );
  };
  return (
    <>
      <Section title="Steel roof truss (STR)">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Pattern">
            <Select
              value={m.pattern}
              options={(Object.keys(STEEL_TRUSS_PATTERNS) as Array<SteelTrussSpec["pattern"]>).map((k) => ({
                value: k,
                label: STEEL_TRUSS_PATTERNS[k].label,
              }))}
              onChange={(v) => upd({ pattern: v })}
            />
          </Field>
          <Field label="Span (ft)">
            <NumberInput value={m.span} min={8} onChange={(v) => upd({ span: v ?? m.span })} />
          </Field>
          <Field label="Rise (ft)">
            <NumberInput value={m.rise} min={0.5} onChange={(v) => upd({ rise: v ?? m.rise })} />
          </Field>
          <Field label="Panels (even, 4–16)">
            <NumberInput
              value={m.panels}
              min={4}
              max={16}
              step="2"
              onChange={(v) => upd({ panels: Math.max(4, Math.min(16, Math.round((v ?? 8) / 2) * 2)) })}
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Spacing (ft o.c.)">
            <NumberInput value={m.spacing} min={1} onChange={(v) => upd({ spacing: v ?? m.spacing })} />
          </Field>
          <Field label="Overhang each side (ft)">
            <NumberInput value={m.overhang} min={0} onChange={(v) => upd({ overhang: v ?? 0 })} />
          </Field>
          {m.pattern === "pitched-parallel" ? (
            <Field label="Chord spacing (ft)">
              <NumberInput value={m.chordDepth} min={0.5} onChange={(v) => upd({ chordDepth: v ?? 4 })} />
            </Field>
          ) : (
            <span />
          )}
          <Field label="Method">
            <Select value={m.method} options={METHODS} onChange={(v) => upd({ method: v })} />
          </Field>
        </Grid>
        {(Object.keys(STEEL_TRUSS_GROUPS) as Array<keyof typeof STEEL_TRUSS_GROUPS>).map(section)}
        <Grid cols={4}>
          <Field label="Top-chord bracing (ft, 0 = panel pts)" hint="Purlin spacing along the chord">
            <NumberInput value={m.topBracing} min={0} onChange={(v) => upd({ topBracing: v ?? 0 })} />
          </Field>
          <Field label="Bottom-chord bracing (ft, 0 = panel pts)">
            <NumberInput value={m.bottomBracing} min={0} onChange={(v) => upd({ bottomBracing: v ?? 0 })} />
          </Field>
          <Field label="A_n / A_g (tension)">
            <NumberInput value={m.netArea} min={0.5} max={1} onChange={(v) => upd({ netArea: v ?? 1 })} />
          </Field>
          <Field label="Shear lag U (Table D3.1)">
            <NumberInput value={m.U} min={0.4} max={1} onChange={(v) => upd({ U: v ?? 1 })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          {(["chord", "web"] as const).map((g) => {
            const c = m.tensionConn?.[g] ?? { kind: "entered" as const };
            const set = (x: NonNullable<SteelTrussSpec["tensionConn"]>["chord"]) =>
              upd({
                tensionConn: {
                  chord: m.tensionConn?.chord ?? { kind: "entered" },
                  web: m.tensionConn?.web ?? { kind: "entered" },
                  [g]: x,
                },
              });
            return (
              <Fragment key={g}>
                <Field label={`${g === "chord" ? "Chord" : "Web"} tension end (Table D3.1)`}>
                  <Select
                    value={c.kind}
                    options={[
                      { value: "entered", label: "Entered A_n / A_g, U" },
                      { value: "welded", label: "Welded all around (case 1)" },
                      { value: "gusset", label: "Slotted concentric gusset (case 5 / 6)" },
                    ]}
                    onChange={(v) =>
                      set(v === "gusset" ? { kind: "gusset", l: 6, slot: 0.5 } : { kind: v as "welded" | "entered" })
                    }
                  />
                </Field>
                {c.kind === "gusset" ? (
                  <>
                    <Num
                      label="Weld length l (in)"
                      value={c.l}
                      fallback={6}
                      min={1}
                      onChange={(v) => set({ ...c, l: v })}
                    />
                    <Num
                      label="Slot width (in)"
                      value={c.slot}
                      fallback={0.5}
                      min={0.125}
                      onChange={(v) => set({ ...c, slot: v })}
                    />
                  </>
                ) : (
                  <>
                    <span />
                    <span />
                  </>
                )}
              </Fragment>
            );
          })}
        </Grid>
      </Section>
      <Section title="Loads">
        <DeadField
          p={p}
          value={m.roofDead}
          kinds={["roof"]}
          roof
          label="Roof dead load"
          onChange={(v) => upd({ roofDead: v })}
        />
        <DeadField
          p={p}
          value={m.ceilingDead}
          kinds={["ceiling"]}
          label="Bottom-chord dead load (ceiling / MEP)"
          onChange={(v) => upd({ ceilingDead: v })}
        />
        <RoofWindField value={m.windRoof} onChange={(v) => upd({ windRoof: v })}>
          <Grid>
            <Field label="Wind down (psf, strength)">
              <NumberInput value={m.windDown} min={0} onChange={(v) => upd({ windDown: v ?? 0 })} />
            </Field>
            <Field label="Net wind uplift (psf, strength)">
              <NumberInput value={m.windUplift} min={0} onChange={(v) => upd({ windUplift: v ?? 0 })} />
            </Field>
          </Grid>
        </RoofWindField>
        <Check checked={m.roofLive} onChange={(v) => upd({ roofLive: v })} label="Roof live load (project criteria)" />
        <Check
          checked={m.snow}
          onChange={(v) => upd({ snow: v })}
          label="Snow, balanced and unbalanced (project criteria)"
        />
        <Check checked={m.selfWeight} onChange={(v) => upd({ selfWeight: v })} label="Include truss self weight" />
        <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
      </Section>
    </>
  );
}

function WoodTrussEditor({ p, m, upd }: { p: Project; m: WoodTrussSpec; upd: Upd<WoodTrussSpec> }) {
  const parallel = m.type === "parallel";
  const lumber = (key: "tc" | "bc" | "web", title: string) => (
    <Collapsible title={`${title}: ${m[key].size} ${m[key].species} ${m[key].grade}`} open={false}>
      <SawnFields
        species={m[key].species}
        grade={m[key].grade}
        size={m[key].size}
        sizes={DIMENSION_SIZES}
        onChange={(x) => upd({ [key]: { ...m[key], ...x } } as Partial<WoodTrussSpec>)}
      />
    </Collapsible>
  );
  return (
    <>
      <Section title="Wood truss (designed in HouseCalc)">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Configuration">
            <Select
              value={m.type}
              options={[
                { value: "fink", label: "Fink (W)" },
                { value: "howe", label: "Howe" },
                { value: "king", label: "King post" },
                { value: "queen", label: "Queen post" },
                { value: "king-queen", label: "King + queen post" },
                { value: "parallel", label: "Parallel chord" },
                { value: "custom", label: "Custom (edit joints and members)" },
              ]}
              onChange={(v) =>
                upd({
                  type: v,
                  ...(v === "parallel"
                    ? { depth: m.depth ?? 2.5, panels: m.panels ?? 8, pattern: m.pattern ?? "warren" }
                    : {}),
                  ...(v === "custom" && !m.customLayout ? { customLayout: layoutFrom(m) } : {}),
                })
              }
            />
          </Field>
          <Field label="Span (ft)">
            <NumberInput value={m.span} min={4} onChange={(v) => upd({ span: v ?? m.span })} />
          </Field>
          {parallel ? (
            <>
              <Field label="Depth (ft)">
                <NumberInput value={m.depth ?? 2.5} min={0.5} onChange={(v) => upd({ depth: v ?? 2.5 })} />
              </Field>
              <Field label="Panels">
                <NumberInput
                  value={m.panels ?? 8}
                  min={2}
                  max={20}
                  step="1"
                  onChange={(v) => upd({ panels: Math.round(v ?? 8) })}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="Pitch (in/12)">
                <NumberInput value={m.pitch} min={1.5} max={16} onChange={(v) => upd({ pitch: v ?? m.pitch })} />
              </Field>
              <Field label="Overhang (ft)">
                <NumberInput value={m.overhang} min={0} onChange={(v) => upd({ overhang: v ?? 0 })} />
              </Field>
            </>
          )}
        </Grid>
        <Grid cols={4}>
          <Field label="Spacing (in)">
            <NumberInput value={m.spacing} min={12} onChange={(v) => upd({ spacing: v ?? 24 })} />
          </Field>
          <Field label="Heel bearing (in)">
            <NumberInput value={m.bearingLen} min={1.5} onChange={(v) => upd({ bearingLen: v ?? 3.5 })} />
          </Field>
          <Field label="Web bracing">
            <Select
              value={m.webBracing}
              options={[
                { value: "none", label: "None" },
                { value: "midpoint", label: "Continuous lateral brace at mid-length" },
              ]}
              onChange={(v) => upd({ webBracing: v })}
            />
          </Field>
          {parallel ? (
            <Field label="Web pattern">
              <Select
                value={m.pattern ?? "warren"}
                options={[
                  { value: "warren", label: "Warren with verticals" },
                  { value: "pratt", label: "Pratt" },
                ]}
                onChange={(v) => upd({ pattern: v })}
              />
            </Field>
          ) : (
            <span />
          )}
        </Grid>
        {m.type === "custom" ? (
          <CustomLayoutFields
            layout={m.customLayout ?? layoutFrom(m)}
            span={m.span}
            onChange={(customLayout) => upd({ customLayout })}
          />
        ) : null}
        {lumber("tc", "Top chord")}
        {lumber("bc", "Bottom chord")}
        {lumber("web", "Webs")}
      </Section>
      <Section title="Loads">
        <DeadField
          p={p}
          value={m.roofDead}
          kinds={["roof"]}
          roof
          label="Roof dead load"
          onChange={(v) => upd({ roofDead: v })}
        />
        <DeadField
          p={p}
          value={m.ceilingDead}
          kinds={["ceiling"]}
          label="Ceiling dead load (bottom chord)"
          onChange={(v) => upd({ ceilingDead: v })}
        />
        <RoofWindField value={m.windRoof} onChange={(v) => upd({ windRoof: v })}>
          <Field label="Net wind uplift (psf, strength)">
            <NumberInput value={m.windUplift} min={0} onChange={(v) => upd({ windUplift: v ?? 0 })} />
          </Field>
        </RoofWindField>
        <Grid>
          <Field label="Attic storage live (psf)">
            <NumberInput value={m.atticLive} min={0} onChange={(v) => upd({ atticLive: v ?? 0 })} />
          </Field>
          <Field label="Net section A_n / A_g">
            <NumberInput value={m.netSection} min={0.5} max={1} onChange={(v) => upd({ netSection: v ?? 0.85 })} />
          </Field>
        </Grid>
        <Check checked={m.roofLive} onChange={(v) => upd({ roofLive: v })} label="Roof live load (project criteria)" />
        <Check
          checked={m.snow}
          onChange={(v) => upd({ snow: v })}
          label="Snow, balanced and unbalanced (project criteria)"
        />
        <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as typeof m.deflection })} />
      </Section>
      <Section title="Joints">
        <Field label="Joint type">
          <Select
            value={m.joint.type}
            options={[
              { value: "plate", label: "Metal connector plates (value from the plate manufacturer)" },
              { value: "nailed", label: "Nailed plywood gussets" },
              { value: "bolted", label: "Bolted wood gussets" },
            ]}
            onChange={(v) =>
              upd({
                joint:
                  v === "plate"
                    ? { type: "plate", value: 100, zone: 12, source: "truss plate manufacturer ESR — enter the value" }
                    : v === "nailed"
                      ? { type: "nailed", nail: "8d-common", gusset: 0.5 }
                      : { type: "bolted", D: 0.5, gusset: 1.5 },
              })
            }
          />
        </Field>
        {m.joint.type === "plate" ? (
          <Grid cols={3}>
            <Field label="Plate value (psi per plate)">
              <NumberInput
                value={m.joint.value}
                min={10}
                onChange={(v) =>
                  upd({
                    joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "plate" }>), value: v ?? 100 },
                  })
                }
              />
            </Field>
            <Field label="Joint zone (in)">
              <NumberInput
                value={m.joint.zone}
                min={2}
                onChange={(v) =>
                  upd({ joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "plate" }>), zone: v ?? 12 } })
                }
              />
            </Field>
            <Field label="Source">
              <TextInput
                value={m.joint.source}
                onChange={(v) =>
                  upd({ joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "plate" }>), source: v } })
                }
              />
            </Field>
          </Grid>
        ) : m.joint.type === "nailed" ? (
          <Grid cols={2}>
            <Field label="Nail">
              <Select
                value={m.joint.nail}
                options={NAILS.map((n) => ({ value: n.key, label: n.label }))}
                onChange={(v) =>
                  upd({ joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "nailed" }>), nail: v } })
                }
              />
            </Field>
            <Field label="Gusset thickness (in)">
              <NumberInput
                value={m.joint.gusset}
                min={0.25}
                onChange={(v) =>
                  upd({
                    joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "nailed" }>), gusset: v ?? 0.5 },
                  })
                }
              />
            </Field>
          </Grid>
        ) : (
          <Grid cols={2}>
            <Field label="Bolt diameter (in)">
              <Select
                value={String(m.joint.D)}
                options={["0.5", "0.625", "0.75"]}
                onChange={(v) =>
                  upd({ joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "bolted" }>), D: Number(v) } })
                }
              />
            </Field>
            <Field label="Gusset thickness (in)">
              <NumberInput
                value={m.joint.gusset}
                min={0.75}
                onChange={(v) =>
                  upd({
                    joint: { ...(m.joint as Extract<WoodTrussSpec["joint"], { type: "bolted" }>), gusset: v ?? 1.5 },
                  })
                }
              />
            </Field>
          </Grid>
        )}
      </Section>
    </>
  );
}

function RetainingWallEditor({ p, m, upd }: { p: Project; m: RetainingWallSpec; upd: Upd<RetainingWallSpec> }) {
  const num = (v: number | undefined, d: number) => v ?? d;
  const st = m.stem;
  const f = m.footing;
  const s = m.soil;
  const setStem = (x: Partial<RetainingWallSpec["stem"]>) => upd({ stem: { ...st, ...x } });
  const setFtg = (x: Partial<RetainingWallSpec["footing"]>) => upd({ footing: { ...f, ...x } });
  const setSoil = (x: Partial<RetainingWallSpec["soil"]>) => upd({ soil: { ...s, ...x } });
  return (
    <>
      <Section title="Cantilever retaining wall">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Retained height H_r (ft)">
            <NumberInput value={m.Hr} min={0.5} onChange={(v) => upd({ Hr: num(v, 4) })} />
          </Field>
          <Field label="Stem height (ft)">
            <NumberInput value={st.height} min={0.5} onChange={(v) => setStem({ height: num(v, m.Hr) })} />
          </Field>
          <Field label="Stem thickness (in)">
            <NumberInput value={st.t} min={6} onChange={(v) => setStem({ t: num(v, 8) })} />
          </Field>
          <Field label="Stem material">
            <Select
              value={st.material}
              options={[
                { value: "concrete", label: "Concrete" },
                { value: "cmu", label: "CMU, fully grouted" },
              ]}
              onChange={(v) =>
                setStem(
                  v === "cmu"
                    ? {
                        material: "cmu",
                        t: 7.625,
                        concrete: undefined,
                        cmu: {
                          fm: 2000,
                          fmSource: "TMS 602 unit strength method — confirm with the specification",
                          mortar: "S",
                          block: {
                            hb: 7.625,
                            lb: 15.625,
                            tf: 1.25,
                            tw: 1.0,
                            te: 1.25,
                            nWeb: 1,
                            nEnd: 2,
                            gammaBlock: 115,
                            gammaGrout: 140,
                          },
                          FbFactor: 0.45,
                          shearDeformation: true,
                        },
                      }
                    : {
                        material: "concrete",
                        cmu: undefined,
                        concrete: { fc: p.criteria.concrete.fc, gamma: 150, cover: 2 },
                      },
                )
              }
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Vertical bar">
            <Select
              value={st.vertical.size}
              options={BAR_OPTIONS}
              onChange={(v) => setStem({ vertical: { ...st.vertical, size: v } })}
            />
          </Field>
          <Field label="Spacing (in)">
            <NumberInput
              value={st.vertical.spacing}
              min={4}
              onChange={(v) => setStem({ vertical: { ...st.vertical, spacing: num(v, 16) } })}
            />
          </Field>
          <Field label="Depth d to the bars (in)">
            <NumberInput
              value={st.vertical.d ?? st.t / 2}
              min={1}
              onChange={(v) => setStem({ vertical: { ...st.vertical, layout: "offset", d: v } })}
            />
          </Field>
          <Field label="Horizontal bar / spacing (in)">
            <NumberInput
              value={st.horizontal.spacing}
              min={4}
              onChange={(v) => setStem({ horizontal: { ...st.horizontal, spacing: num(v, 16) } })}
            />
          </Field>
        </Grid>
        <Hint>Bars at depth d from the exposed (front) face, on the soil side (tension face).</Hint>
      </Section>
      <Section title="Footing">
        <Grid cols={4}>
          <Field label="Toe (ft)">
            <NumberInput value={f.toe} min={0} onChange={(v) => setFtg({ toe: num(v, 1) })} />
          </Field>
          <Field label="Heel (ft)">
            <NumberInput value={f.heel} min={0.5} onChange={(v) => setFtg({ heel: num(v, 2) })} />
          </Field>
          <Field label="Thickness (in)">
            <NumberInput value={f.h} min={8} onChange={(v) => setFtg({ h: num(v, 12) })} />
          </Field>
          <Field label="Longitudinal bars (no.)">
            <NumberInput
              value={f.longitudinal.count}
              min={2}
              onChange={(v) =>
                setFtg({ longitudinal: { ...f.longitudinal, count: Math.max(2, Math.round(num(v, 4))) } })
              }
            />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Bottom bar">
            <Select
              value={f.bottom.size}
              options={BAR_OPTIONS}
              onChange={(v) => setFtg({ bottom: { ...f.bottom, size: v } })}
            />
          </Field>
          <Field label="Bottom spacing (in)">
            <NumberInput
              value={f.bottom.spacing}
              min={4}
              onChange={(v) => setFtg({ bottom: { ...f.bottom, spacing: num(v, 12) } })}
            />
          </Field>
          <Field label="Top bar">
            <Select value={f.top.size} options={BAR_OPTIONS} onChange={(v) => setFtg({ top: { ...f.top, size: v } })} />
          </Field>
          <Field label="Top spacing (in)">
            <NumberInput
              value={f.top.spacing}
              min={4}
              onChange={(v) => setFtg({ top: { ...f.top, spacing: num(v, 12) } })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Soil">
        <Grid cols={4}>
          <Field label="Equivalent fluid (pcf)">
            <NumberInput value={s.efp} min={20} onChange={(v) => setSoil({ efp: num(v, 35) })} />
          </Field>
          <Field label="Surcharge q (psf)">
            <NumberInput value={s.surcharge} min={0} onChange={(v) => setSoil({ surcharge: num(v, 0) })} />
          </Field>
          <Field label="Soil over the toe (ft)">
            <NumberInput value={s.toeCover} min={0} onChange={(v) => setSoil({ toeCover: num(v, 0) })} />
          </Field>
          <Field label="Passive ignored, top (ft)">
            <NumberInput value={s.neglectPassive} min={0} onChange={(v) => setSoil({ neglectPassive: num(v, 1) })} />
          </Field>
        </Grid>
        <Field label="Earth-pressure basis">
          <TextInput value={s.efpSource} onChange={(v) => setSoil({ efpSource: v })} />
        </Field>
        <Grid cols={4}>
          <Field label="Seismic increment k (pcf)">
            <NumberInput
              value={s.seismic?.k ?? 0}
              min={0}
              onChange={(v) => setSoil({ seismic: v ? { shape: s.seismic?.shape ?? "inverted", k: v } : undefined })}
            />
          </Field>
          <Field label="Seismic shape">
            <Select
              value={s.seismic?.shape ?? "inverted"}
              options={[
                { value: "inverted", label: "Inverted triangle" },
                { value: "uniform", label: "Uniform" },
              ]}
              onChange={(v) => setSoil({ seismic: { shape: v, k: s.seismic?.k ?? 0 } })}
            />
          </Field>
          <Field label="q_a override (psf)">
            <NumberInput value={s.qaOverride} min={500} onChange={(v) => setSoil({ qaOverride: v || undefined })} />
          </Field>
        </Grid>
        <Check
          checked={s.countToeSoil}
          onChange={(v) => setSoil({ countToeSoil: v })}
          label="Count the soil over the toe as resisting sliding and overturning"
        />
        <Grid cols={4}>
          <Field label="K_a for surcharge (blank = efp / γ)">
            <NumberInput value={s.Ka} allowEmpty min={0.1} max={1} onChange={(v) => setSoil({ Ka: v })} />
          </Field>
        </Grid>
        <Hint>
          Unit weight, bearing, friction or cohesion and lateral bearing come from the foundation criteria (soil class,
          IBC Table 1806.2; Class 5 uses cohesion). Enter the geotechnical values where a soils report exists.
        </Hint>
      </Section>
      <Section title="Stoop / short wall options">
        {m.stem.material === "concrete" ? (
          <Check
            checked={!!m.stem.plain}
            onChange={(v) => upd({ stem: { ...m.stem, plain: v || undefined } })}
            label="Also check the stem as plain concrete — no credit for bars (ACI 318-19 14.5.2, 14.5.5)"
          />
        ) : null}
        <Check
          checked={!!m.proppedTop}
          onChange={(v) => upd({ proppedTop: v || undefined })}
          label="Slab doweled into the top of the stem (prop ignored — cantilever design, conservative)"
        />
        <Check
          checked={!!m.returns}
          onChange={(v) => upd({ returns: v ? { W: 0, area: 0, L: 5 } : undefined })}
          label="Return walls resist sliding"
        />
        {m.returns ? (
          <Grid cols={3}>
            <Num
              label="Return walls + footings dead weight (lb)"
              value={m.returns.W}
              fallback={0}
              min={0}
              onChange={(v) => upd({ returns: { ...m.returns!, W: v } })}
            />
            <Num
              label="Return footing area (ft²)"
              value={m.returns.area}
              fallback={0}
              min={0}
              onChange={(v) => upd({ returns: { ...m.returns!, area: v } })}
            />
            <Num
              label="Wall length served (ft)"
              value={m.returns.L}
              fallback={5}
              min={0.5}
              onChange={(v) => upd({ returns: { ...m.returns!, L: v } })}
            />
          </Grid>
        ) : null}
      </Section>
    </>
  );
}

const STRINGER_START: Partial<typeof BEAM_START> = {
  sawn: { kind: "sawn", species: "DF-L", grade: "No.2", size: "2x12", plies: 1 },
  scl: { kind: "scl", product: "LSL 1.55E", plies: 1, plyWidth: 1.75, d: 14 },
};
function StairEditor({ p, m, upd }: { p: Project; m: StairSpec; upd: Upd<StairSpec> }) {
  const f = flight(m);
  return (
    <>
      <Section title="Stairs">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Rise (ft)" hint="Finished floor to finished floor">
            <NumberInput
              value={m.rise}
              min={0.5}
              late
              onChange={(v) => {
                const { rise, risers } = withRise(m, v ?? m.rise);
                upd({ rise, risers });
              }}
            />
          </Field>
          <Field label="Risers" hint={`${fmtInFraction(f.r)} in. each, ${STAIR_LIMITS.riser} at most`}>
            <NumberInput
              value={m.risers}
              min={2}
              max={60}
              step="1"
              late
              onChange={(v) => upd({ risers: Math.round(v ?? m.risers) })}
            />
          </Field>
          <Field label="Tread (in)" hint={`${f.treads} treads, run ${fmtFtIn(f.run)}`}>
            <NumberInput value={m.treadDepth} min={6} late onChange={(v) => upd({ treadDepth: v ?? 10 })} />
          </Field>
          <Field label="Width (ft)">
            <NumberInput value={m.width} min={1} late onChange={(v) => upd({ width: v ?? 3 })} />
          </Field>
          <Field label="Stringers">
            <NumberInput
              value={m.stringers}
              min={2}
              max={12}
              step="1"
              onChange={(v) => upd({ stringers: Math.round(v ?? 3) })}
            />
          </Field>
        </Grid>
        <MaterialEditor m={m} upd={upd} start={STRINGER_START} />
        <Check checked={m.cut} onChange={(cut) => upd({ cut })} label="Stringers cut (notched) for the treads" />
        <Check
          checked={!!m.treads}
          onChange={(v) => upd({ treads: v ? { species: "DF-L", grade: "No.2", size: "2x12" } : undefined })}
          label="Treads of sawn lumber laid flat, designed here"
        />
        {m.treads ? (
          <SawnFields
            species={m.treads.species}
            grade={m.treads.grade}
            size={m.treads.size}
            sizes={["2x8", "2x10", "2x12"]}
            onChange={(x) => upd({ treads: { ...m.treads!, ...x } })}
          />
        ) : (
          <Field label="Treads and risers">
            <TextInput value={m.finish} onChange={(finish) => upd({ finish })} />
          </Field>
        )}
      </Section>
      <Section title="Loads and criteria">
        <DeadField p={p} value={m.dead} kinds={["floor", "deck"]} onChange={(v) => upd({ dead: v })} />
        <LiveField value={m.live} onChange={(v) => upd({ live: v as typeof m.live })} />
        <Collapsible title={`Loads on each stringer (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
        <BearingFields bearing={m.bearing} n={2} names={["Foot", "Head"]} onChange={(b) => upd({ bearing: b })} />
        <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as StairSpec["deflection"] })} />
        <KcrField value={m.Kcr} onChange={(v) => upd({ Kcr: v })} />
        <Grid>
          <Check checked={!!m.wetService} onChange={(v) => upd({ wetService: v })} label="Wet service" />
          <Check checked={!!m.incised} onChange={(v) => upd({ incised: v })} label="Incised" />
        </Grid>
      </Section>
    </>
  );
}

function GuardPostEditor({ p, m, upd }: { p: Project; m: GuardPostSpec; upd: Upd<GuardPostSpec> }) {
  const num = (v: number | undefined, d: number) => v ?? d;
  return (
    <>
      <Section title="Deck guard post">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <SawnFields
          species={m.post.species}
          grade={m.post.grade}
          size={m.post.size}
          sizes={SAWN_SIZES}
          onChange={(x) => upd({ post: { ...m.post, ...x } })}
        />
        <Grid cols={4}>
          <Field label="Guard height (in)">
            <NumberInput value={m.guardHeight} min={30} onChange={(v) => upd({ guardHeight: num(v, 36) })} />
          </Field>
          <Field label="Deck to top bolt (in)">
            <NumberInput value={m.topBolt} min={0} onChange={(v) => upd({ topBolt: num(v, 2) })} />
          </Field>
          <Field label="Bolt spacing s (in)">
            <NumberInput value={m.s} min={2} onChange={(v) => upd({ s: num(v, 6) })} />
          </Field>
          <Field label="Plate washer (in sq.)">
            <NumberInput value={m.washer} min={1} onChange={(v) => upd({ washer: num(v, 2) })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Concentrated load P (lb)">
            <NumberInput value={m.P} min={0} onChange={(v) => upd({ P: num(v, 200) })} />
          </Field>
          <Field label="Rail load (plf)">
            <NumberInput value={m.rail.w} min={0} onChange={(v) => upd({ rail: { ...m.rail, w: num(v, 0) } })} />
          </Field>
          <Field label="Post spacing (ft)">
            <NumberInput
              value={m.rail.spacing}
              min={0}
              onChange={(v) => upd({ rail: { ...m.rail, spacing: num(v, 0) } })}
            />
          </Field>
          <Field label="Bolt diameter (in)">
            <NumberInput value={m.bolt.d} min={0.375} onChange={(v) => upd({ bolt: { ...m.bolt, d: num(v, 0.5) } })} />
          </Field>
        </Grid>
        <Grid cols={2}>
          <Check checked={m.wetService} onChange={(v) => upd({ wetService: v })} label="Wet service" />
          <Check checked={m.incised} onChange={(v) => upd({ incised: v })} label="Preservative treated, incised" />
          <Check
            checked={!!m.wideFaceToRim}
            onChange={(v) => upd({ wideFaceToRim: v })}
            label="Wide face against the rim (weak-axis bending)"
          />
        </Grid>
      </Section>
      <Section title="Tension device at the top bolt">
        <Grid cols={2}>
          <Field label="Model">
            <TextInput value={m.device.model} onChange={(v) => upd({ device: { ...m.device, model: v } })} />
          </Field>
          <Field label="Allowable tension (lb)">
            <NumberInput
              value={m.device.capacity}
              min={1}
              onChange={(v) => upd({ device: { ...m.device, capacity: num(v, 1500) } })}
            />
          </Field>
          <Field label="Published for C_D (e.g. 1.6)">
            <NumberInput
              value={m.device.capacityCD ?? 1}
              min={1}
              step="0.05"
              onChange={(v) => upd({ device: { ...m.device, capacityCD: num(v, 1) } })}
            />
          </Field>
        </Grid>
        <Field label="Source (catalog / ESR)">
          <TextInput value={m.device.source} onChange={(v) => upd({ device: { ...m.device, source: v } })} />
        </Field>
        <Check
          checked={m.device.verified}
          onChange={(v) => upd({ device: { ...m.device, verified: v } })}
          label="Value checked against the current catalog"
        />
      </Section>
    </>
  );
}

function CfsWallEditor({ p, m, upd }: { p: Project; m: CfsWallSpec; upd: Upd<CfsWallSpec> }) {
  const num = (v: number | undefined, d: number) => v ?? d;
  const t = m.table;
  return (
    <>
      <Section title="Cold-formed steel studs">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="SSMA designation">
            <TextInput value={m.designation} onChange={(v) => upd({ designation: v.toUpperCase() })} />
          </Field>
          <Field label="F_y (psi)">
            <Select value={String(m.Fy)} options={["33000", "50000"]} onChange={(v) => upd({ Fy: Number(v) })} />
          </Field>
          <Field label="Lip (in)">
            <NumberInput value={m.lip} min={0.1} onChange={(v) => upd({ lip: num(v, 0.5) })} />
          </Field>
          <Field label="I_x from table (in⁴)">
            <NumberInput value={m.IxTable} allowEmpty min={0.01} onChange={(v) => upd({ IxTable: v })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Height (ft)">
            <NumberInput value={m.height} min={1} onChange={(v) => upd({ height: num(v, 9) })} />
          </Field>
          <Field label="Spacing (in)">
            <Select
              value={String(m.spacing)}
              options={["12", "16", "19.2", "24"]}
              onChange={(v) => upd({ spacing: Number(v) })}
            />
          </Field>
          <Field label="Wind zone (site C&C)">
            <Select
              value={String(m.windZone ?? "entered")}
              options={[
                { value: "entered", label: "Entered psf" },
                { value: "4", label: "Zone 4 (interior)" },
                { value: "5", label: "Zone 5 (corner)" },
              ]}
              onChange={(v) => upd({ windZone: v === "entered" ? undefined : (Number(v) as 4 | 5) })}
            />
          </Field>
          {m.windZone ? null : (
            <Field label="Wind W, C&C (psf)">
              <NumberInput value={m.W} min={0} onChange={(v) => upd({ W: num(v, 0) })} />
            </Field>
          )}
          <Field label="Deflection limit H /">
            <Select
              value={String(m.deflLimit)}
              options={["240", "360", "600", "720"]}
              onChange={(v) => upd({ deflLimit: Number(v) })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Parapet (stud cantilevered above the top support)">
        <Check
          checked={!!m.cantilever}
          onChange={(v) => upd({ cantilever: v ? { length: 3, W: m.W || 30, deflLimit: 180 } : undefined })}
          label="Stud extends above the top support (bypass clip)"
        />
        {m.cantilever ? (
          <Grid cols={4}>
            <Field label="Cantilever length (ft)">
              <NumberInput
                value={m.cantilever.length}
                min={0.1}
                onChange={(v) => upd({ cantilever: { ...m.cantilever!, length: num(v, 3) } })}
              />
            </Field>
            <Field label="Parapet pressure, strength (psf)">
              <NumberInput
                value={m.cantilever.W}
                min={0}
                onChange={(v) => upd({ cantilever: { ...m.cantilever!, W: num(v, 0) } })}
              />
            </Field>
            <Field label="Tip deflection limit 2a /">
              <Select
                value={String(m.cantilever.deflLimit)}
                options={["120", "180", "240", "360"]}
                onChange={(v) => upd({ cantilever: { ...m.cantilever!, deflLimit: Number(v) } })}
              />
            </Field>
          </Grid>
        ) : null}
      </Section>
      <Section title="Stud top connection">
        <Field label="Type">
          <Select
            value={m.top?.type ?? "none"}
            options={[
              { value: "none", label: "Not checked" },
              { value: "screwedTrack", label: "Screwed to the track" },
              { value: "deflectionTrack", label: "Deflection track (slip)" },
              { value: "slipClip", label: "Slip clip at each stud" },
            ]}
            onChange={(v) => {
              if (v === "none") return upd({ top: undefined });
              const type = v as NonNullable<CfsWallSpec["top"]>["type"];
              const st = SSMA_T[Number(m.designation.split("-")[1])] ?? 0.0566;
              upd({
                top: {
                  ...m.top,
                  type,
                  clip: type === "slipClip" ? (m.top?.clip ?? { model: "Enter clip model", Pa: 500 }) : m.top?.clip,
                  screws:
                    type === "deflectionTrack"
                      ? m.top?.screws
                      : (m.top?.screws ?? { n: 2, size: "No. 10", t1: 0.0566, Fu1: 65000, t2: st, Fu2: 65000 }),
                },
              });
            }}
          />
        </Field>
        {m.top
          ? (() => {
              const tc = m.top;
              const set = (x: Partial<NonNullable<CfsWallSpec["top"]>>) => upd({ top: { ...tc, ...x } });
              const sc = tc.screws;
              const setS = (x: Partial<NonNullable<typeof sc>>) => sc && set({ screws: { ...sc, ...x } });
              return (
                <>
                  <Grid cols={4}>
                    {tc.type === "deflectionTrack" ? (
                      <Field label="Track-leg allowable per stud (lb)">
                        <NumberInput value={tc.trackPa} allowEmpty min={1} onChange={(v) => set({ trackPa: v })} />
                      </Field>
                    ) : null}
                    {tc.type === "slipClip" && tc.clip ? (
                      <>
                        <Field label="Clip model">
                          <TextInput value={tc.clip.model} onChange={(v) => set({ clip: { ...tc.clip!, model: v } })} />
                        </Field>
                        <Field label="Clip allowable (lb)">
                          <NumberInput
                            value={tc.clip.Pa}
                            min={1}
                            onChange={(v) => set({ clip: { ...tc.clip!, Pa: num(v, 500) } })}
                          />
                        </Field>
                      </>
                    ) : null}
                    <Field label="Source">
                      <TextInput value={tc.source ?? ""} onChange={(v) => set({ source: v || undefined })} />
                    </Field>
                  </Grid>
                  {sc ? (
                    <Grid cols={4}>
                      <Field label="Screws per stud">
                        <NumberInput value={sc.n} min={1} onChange={(v) => setS({ n: Math.round(num(v, 2)) })} />
                      </Field>
                      <Field label="Screw size">
                        <Select value={sc.size} options={Object.keys(SCREW_D)} onChange={(v) => setS({ size: v })} />
                      </Field>
                      <Field label="t₁ under head (in)">
                        <NumberInput value={sc.t1} min={0.01} onChange={(v) => setS({ t1: num(v, 0.0566) })} />
                      </Field>
                      <Field label="F_u1 (psi)">
                        <NumberInput value={sc.Fu1} min={1} onChange={(v) => setS({ Fu1: num(v, 65000) })} />
                      </Field>
                      <Field label="t₂ (in)">
                        <NumberInput value={sc.t2} min={0.01} onChange={(v) => setS({ t2: num(v, 0.0566) })} />
                      </Field>
                      <Field label="F_u2 (psi)">
                        <NumberInput value={sc.Fu2} min={1} onChange={(v) => setS({ Fu2: num(v, 65000) })} />
                      </Field>
                      <Field label="Screw shear P_ss (lb, manufacturer)">
                        <NumberInput value={sc.Pss} allowEmpty min={1} onChange={(v) => setS({ Pss: v })} />
                      </Field>
                    </Grid>
                  ) : null}
                </>
              );
            })()
          : null}
      </Section>
      <Section title="Allowable strengths from the stud load table (ASD)">
        <Grid cols={4}>
          <Field label="P_a (lb)">
            <NumberInput value={t.Pa} min={1} onChange={(v) => upd({ table: { ...t, Pa: num(v, 1000) } })} />
          </Field>
          <Field label="M_a (lb-in, blank = AISI S100)">
            <NumberInput value={t.Ma} allowEmpty min={1} onChange={(v) => upd({ table: { ...t, Ma: v } })} />
          </Field>
          <Field label="V_a (lb, blank = AISI S100)">
            <NumberInput value={t.Va} allowEmpty min={1} onChange={(v) => upd({ table: { ...t, Va: v } })} />
          </Field>
          <Field label="Web crippling (lb)">
            <NumberInput value={t.Pwc} allowEmpty min={1} onChange={(v) => upd({ table: { ...t, Pwc: v } })} />
          </Field>
        </Grid>
        <Field label="Table source">
          <TextInput value={t.source} onChange={(v) => upd({ table: { ...t, source: v } })} />
        </Field>
        <Check
          checked={t.verified}
          onChange={(v) => upd({ table: { ...t, verified: v } })}
          label="Values checked against the current table"
        />
      </Section>
    </>
  );
}

function PurlinEditor({ p, m, upd }: { p: Project; m: PurlinSpec; upd: Upd<PurlinSpec> }) {
  const num = (v: number | undefined, d: number) => v ?? d;
  const t = m.table;
  const setT = (x: Partial<NonNullable<PurlinSpec["table"]>>) =>
    upd({ table: { source: "manufacturer table", verified: false, ...t, ...x } });
  return (
    <>
      <Section title="Cold-formed steel purlin">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Shape">
            <Select
              value={m.shape}
              options={[
                { value: "Z", label: "Lipped Z" },
                { value: "C", label: "Lipped C" },
              ]}
              onChange={(v) => upd({ shape: v as "Z" | "C", theta: v === "Z" ? 50 : 90 })}
            />
          </Field>
          <Field label="F_y (psi)">
            <Select
              value={String(m.Fy)}
              options={["50000", "55000", "57000"]}
              onChange={(v) => upd({ Fy: Number(v) })}
            />
          </Field>
          <Field label="Depth D (in)">
            <NumberInput value={m.D} min={2} onChange={(v) => upd({ D: num(v, 8) })} />
          </Field>
          <Field label="Flange B (in)">
            <NumberInput value={m.B} min={1} onChange={(v) => upd({ B: num(v, 2.5) })} />
          </Field>
          <Field label="Lip d (in)">
            <NumberInput value={m.d} min={0.1} onChange={(v) => upd({ d: num(v, 0.91) })} />
          </Field>
          <Field label="Lip angle (°)">
            <NumberInput value={m.theta} min={30} max={90} onChange={(v) => upd({ theta: num(v, 90) })} />
          </Field>
          <Field label="Thickness t (in)">
            <NumberInput value={m.t} min={0.03} onChange={(v) => upd({ t: num(v, 0.075) })} />
          </Field>
          <Field label="Inside radius R (in)">
            <NumberInput value={m.R} min={0} onChange={(v) => upd({ R: num(v, 0.25) })} />
          </Field>
        </Grid>
      </Section>
      <Section title="Layout and roof">
        <SpansFields spans={m.spans} onChange={(x) => upd({ spans: x.spans ?? m.spans })} cantilevers={false} />
        <Grid cols={4}>
          <Field label="Spacing (ft)">
            <NumberInput value={m.spacing} min={0.5} onChange={(v) => upd({ spacing: num(v, 5) })} />
          </Field>
          <Field label="Sag-rod lines per span">
            <Select
              value={String(m.sagRods)}
              options={["0", "1", "2", "3"]}
              onChange={(v) => upd({ sagRods: Number(v) })}
            />
          </Field>
          <Field label="Roof">
            <Select
              value={m.roof}
              options={[
                { value: "throughFastened", label: "Through-fastened" },
                { value: "standingSeam", label: "Standing seam" },
              ]}
              onChange={(v) => upd({ roof: v as PurlinSpec["roof"] })}
            />
          </Field>
          {m.spans.length > 1 ? (
            <Field label="Nested lap each side (ft)">
              <NumberInput value={m.lap} allowEmpty min={0} onChange={(v) => upd({ lap: v })} />
            </Field>
          ) : null}
        </Grid>
      </Section>
      <Section title="Loads (psf on the purlin; self weight added)">
        <Grid cols={4}>
          <Field label="Dead (psf)">
            <NumberInput value={m.deadPsf} min={0} onChange={(v) => upd({ deadPsf: num(v, 3) })} />
          </Field>
          <Field label="Roof live (psf)">
            <NumberInput value={m.roofLive} min={0} onChange={(v) => upd({ roofLive: num(v, 0) })} />
          </Field>
          <Field label="Snow (psf)">
            <NumberInput value={m.snow} min={0} onChange={(v) => upd({ snow: num(v, 0) })} />
          </Field>
          <Field label="Wind zone (site C&C)">
            <Select
              value={m.windZone ?? "entered"}
              options={[
                { value: "entered", label: "Entered psf" },
                { value: "1'", label: "Zone 1'" },
                { value: "1", label: "Zone 1" },
                { value: "2", label: "Zone 2" },
                { value: "3", label: "Zone 3" },
              ]}
              onChange={(v) => upd({ windZone: v === "entered" ? undefined : (v as PurlinSpec["windZone"]) })}
            />
          </Field>
          {m.windZone ? null : (
            <>
              <Field label="Wind uplift, C&C (psf)">
                <NumberInput value={m.Wup} min={0} onChange={(v) => upd({ Wup: num(v, 0) })} />
              </Field>
              <Field label="Wind downward, C&C (psf)">
                <NumberInput value={m.Wdown} min={0} onChange={(v) => upd({ Wdown: num(v, 0) })} />
              </Field>
            </>
          )}
          <Field label="Deflection limit L /">
            <Select
              value={String(m.deflLimit)}
              options={["120", "150", "180", "240"]}
              onChange={(v) => upd({ deflLimit: Number(v) })}
            />
          </Field>
          <Field label="C_b">
            <NumberInput value={m.Cb} min={1} max={2.3} onChange={(v) => upd({ Cb: num(v, 1) })} />
          </Field>
        </Grid>
      </Section>
      <Section title="Manufacturer table (blank = AISI S100, computed)">
        <Grid cols={4}>
          <Field label="M_a fully braced (lb-in)">
            <NumberInput value={t?.Ma} allowEmpty min={1} onChange={(v) => setT({ Ma: v })} />
          </Field>
          <Field label="M_ad distortional (lb-in)">
            <NumberInput value={t?.Mad} allowEmpty min={1} onChange={(v) => setT({ Mad: v })} />
          </Field>
          <Field label="V_a (lb)">
            <NumberInput value={t?.Va} allowEmpty min={1} onChange={(v) => setT({ Va: v })} />
          </Field>
          <Field label="I_x (in⁴)">
            <NumberInput value={t?.Ix} allowEmpty min={0.01} onChange={(v) => setT({ Ix: v })} />
          </Field>
        </Grid>
        {t ? (
          <>
            <Field label="Table source">
              <TextInput value={t.source} onChange={(v) => setT({ source: v })} />
            </Field>
            <Check
              checked={t.verified}
              onChange={(v) => setT({ verified: v })}
              label="Values checked against the current table"
            />
          </>
        ) : null}
      </Section>
    </>
  );
}

function CfsOpeningEditor({ p, m, upd }: { p: Project; m: CfsOpeningSpec; upd: Upd<CfsOpeningSpec> }) {
  const num = (v: number | undefined, d: number) => v ?? d;
  const piece = (k: "head" | "sill", label: string) => {
    const x = m[k];
    const set = (y: Partial<CfsOpeningSpec["head"]>) => upd({ [k]: { ...x, ...y } } as Partial<CfsOpeningSpec>);
    return (
      <Grid cols={4}>
        <Field label={`${label} stud (SSMA)`}>
          <TextInput value={x.designation} onChange={(v) => set({ designation: v.toUpperCase() })} />
        </Field>
        <Field label={`${label} build`}>
          <Select
            value={x.build}
            options={[
              { value: "single", label: "Single" },
              { value: "backToBack", label: "Back-to-back (2)" },
              { value: "boxed", label: "Boxed (stud + track)" },
            ]}
            onChange={(v) => set({ build: v as CfsOpeningSpec["head"]["build"] })}
          />
        </Field>
        {x.build === "boxed" ? (
          <Field label="Track (SSMA)">
            <TextInput value={x.track ?? ""} onChange={(v) => set({ track: v.toUpperCase() || undefined })} />
          </Field>
        ) : null}
      </Grid>
    );
  };
  return (
    <>
      <Section title="Opening (cold-formed steel, wind)">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Opening width (ft)">
            <NumberInput value={m.width} min={0.5} onChange={(v) => upd({ width: num(v, 6) })} />
          </Field>
          <Field label="Head height (ft)">
            <NumberInput value={m.headHeight} min={1} onChange={(v) => upd({ headHeight: num(v, 7) })} />
          </Field>
          <Field label="Sill height (ft, 0 = door)">
            <NumberInput value={m.sillHeight} min={0} onChange={(v) => upd({ sillHeight: num(v, 0) })} />
          </Field>
          <Field label="Wall height (ft)">
            <NumberInput value={m.wallHeight} min={2} onChange={(v) => upd({ wallHeight: num(v, 12) })} />
          </Field>
          <Field label="Stud spacing (in)">
            <Select
              value={String(m.spacing)}
              options={["12", "16", "19.2", "24"]}
              onChange={(v) => upd({ spacing: Number(v) })}
            />
          </Field>
          <Field label="F_y (psi)">
            <Select value={String(m.Fy)} options={["33000", "50000"]} onChange={(v) => upd({ Fy: Number(v) })} />
          </Field>
          <Field label="Wind zone (site C&C)">
            <Select
              value={String(m.windZone ?? "entered")}
              options={[
                { value: "entered", label: "Entered psf" },
                { value: "4", label: "Zone 4 (interior)" },
                { value: "5", label: "Zone 5 (corner)" },
              ]}
              onChange={(v) => upd({ windZone: v === "entered" ? undefined : (Number(v) as 4 | 5) })}
            />
          </Field>
          {m.windZone ? null : (
            <Field label="Wind W, C&C (psf)">
              <NumberInput value={m.W} min={0} onChange={(v) => upd({ W: num(v, 0) })} />
            </Field>
          )}
          <Field label="Head / sill deflection L /">
            <Select
              value={String(m.headDeflLimit)}
              options={["240", "360", "600"]}
              onChange={(v) => upd({ headDeflLimit: Number(v) })}
            />
          </Field>
          <Field label="Jamb deflection H /">
            <Select
              value={String(m.jambDeflLimit)}
              options={["240", "360", "600", "720"]}
              onChange={(v) => upd({ jambDeflLimit: Number(v) })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Members">
        {piece("head", "Head")}
        {m.sillHeight > 0 ? piece("sill", "Sill") : null}
        <Grid cols={4}>
          <Field label="Jamb stud (SSMA)">
            <TextInput
              value={m.jamb.designation}
              onChange={(v) => upd({ jamb: { ...m.jamb, designation: v.toUpperCase() } })}
            />
          </Field>
          <Field label="Jamb studs each side (blank = required)">
            <NumberInput value={m.jamb.n} allowEmpty min={1} onChange={(v) => upd({ jamb: { ...m.jamb, n: v } })} />
          </Field>
        </Grid>
      </Section>
    </>
  );
}

function HandCalcEditor({ p, m, upd }: { p: Project; m: HandCalcSpec; upd: Upd<HandCalcSpec> }) {
  type Row = HandCalcSpec["rows"][number];
  const setRow = (i: number, r: Row) => upd({ rows: m.rows.map((x, j) => (j === i ? r : x)) });
  const blank: Record<Row["type"], Row> = {
    heading: { type: "heading", text: "" },
    row: { type: "row", label: "", value: "" },
    table: { type: "table", head: ["", ""], rows: [] },
  };
  const btn = "rounded border border-border px-2 py-0.5 text-xs hover:bg-muted";
  const tableText = (t: Extract<Row, { type: "table" }>) => [t.head, ...t.rows].map((r) => r.join(" | ")).join("\n");
  const parseTable = (txt: string) => {
    const lines = txt.split("\n").map((l) => l.split("|").map((c) => c.trim()));
    return { head: lines[0] ?? [], rows: lines.slice(1) };
  };
  return (
    <>
      <Section title="Hand calculation sheet">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={4}>
          <Field label="Sheet title">
            <TextInput value={m.title} onChange={(v) => upd({ title: v })} />
          </Field>
          <Field label="Sheet number (blank = sequence)">
            <TextInput value={m.sheetLabel ?? ""} onChange={(v) => upd({ sheetLabel: v || undefined })} />
          </Field>
          <Field label="Place after">
            <Select
              value={m.follows ?? ""}
              options={[
                { value: "", label: "Package order" },
                ...p.members.filter((x) => x.id !== m.id).map((x) => ({ value: x.id, label: x.mark })),
              ]}
              onChange={(v) => upd({ follows: v || undefined })}
            />
          </Field>
          <Field label="Result line (blank = none)">
            <TextInput value={m.result} onChange={(v) => upd({ result: v })} />
          </Field>
        </Grid>
        <p className="text-xs text-muted-foreground">
          Cross-references: {"{{sheet:BP1}}"} prints the sheet number, {"{{page:BP1}}"} the page (PDF export; sheet
          number in print).
        </p>
      </Section>
      <Section title="Rows">
        {m.rows.map((r, i) => (
          <div key={i} className="space-y-1 border-b border-border pb-2">
            <div className="flex items-center gap-2">
              <Select
                value={r.type}
                options={[
                  { value: "heading", label: "Heading" },
                  { value: "row", label: "Label / value" },
                  { value: "table", label: "Table" },
                ]}
                onChange={(v) => setRow(i, blank[v as Row["type"]])}
              />
              <button type="button" className={btn} onClick={() => upd({ rows: m.rows.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
            {r.type === "heading" ? (
              <TextInput value={r.text} onChange={(v) => setRow(i, { ...r, text: v })} placeholder="Heading" />
            ) : r.type === "row" ? (
              <Grid cols={4}>
                <Field label="Label">
                  <TextInput value={r.label} onChange={(v) => setRow(i, { ...r, label: v })} />
                </Field>
                <Field label="Value / equation">
                  <TextInput value={r.value} onChange={(v) => setRow(i, { ...r, value: v })} />
                </Field>
                <Field label="D/C (blank = none)">
                  <NumberInput value={r.ratio} allowEmpty min={0} onChange={(v) => setRow(i, { ...r, ratio: v })} />
                </Field>
                <Field label="Result">
                  <Select
                    value={r.pass === undefined ? "auto" : r.pass ? "pass" : "fail"}
                    options={[
                      { value: "auto", label: "From D/C / none" },
                      { value: "pass", label: "PASS" },
                      { value: "fail", label: "FAIL" },
                    ]}
                    onChange={(v) => setRow(i, { ...r, pass: v === "auto" ? undefined : v === "pass" })}
                  />
                </Field>
              </Grid>
            ) : (
              <>
                <TextInput
                  value={r.caption ?? ""}
                  onChange={(v) => setRow(i, { ...r, caption: v || undefined })}
                  placeholder="Caption"
                />
                <textarea
                  className={inputCls}
                  rows={4}
                  value={tableText(r)}
                  placeholder="Header 1 | Header 2&#10;value | value"
                  onChange={(e) => setRow(i, { ...r, ...parseTable(e.target.value) })}
                />
              </>
            )}
          </div>
        ))}
        <div className="flex gap-2">
          {(["heading", "row", "table"] as const).map((t) => (
            <button key={t} type="button" className={btn} onClick={() => upd({ rows: [...m.rows, blank[t]] })}>
              Add {t === "row" ? "label / value" : t}
            </button>
          ))}
        </div>
      </Section>
    </>
  );
}

/** Numeric field with a fallback when cleared. */
function Num({
  label,
  value,
  fallback,
  min,
  onChange,
}: {
  label: string;
  value: number | undefined;
  fallback: number;
  min?: number;
  onChange: (v: number) => void;
}) {
  return (
    <Field label={label}>
      <NumberInput value={value} min={min} onChange={(v) => onChange(v ?? fallback)} />
    </Field>
  );
}

function SillAnchorEditor({ p, m, upd }: { p: Project; m: SillAnchorSpec; upd: Upd<SillAnchorSpec> }) {
  const dir = (k: "X" | "Y", label: string) => {
    const d = m[k];
    const set = (x: Partial<SillAnchorSpec["X"]>) => upd({ [k]: { ...d, ...x } } as Partial<SillAnchorSpec>);
    return (
      <Grid cols={4}>
        <Num
          label={`${label}: face width (ft)`}
          value={d.face}
          fallback={30}
          min={1}
          onChange={(v) => set({ face: v })}
        />
        <Num
          label="Projected height above sill (ft)"
          value={d.height}
          fallback={12}
          min={1}
          onChange={(v) => set({ height: v })}
        />
        <Num
          label="Sill lines parallel to wind (ft)"
          value={d.sill}
          fallback={60}
          min={1}
          onChange={(v) => set({ sill: v })}
        />
        <Field label="Leeward Cp (blank = by L/B)">
          <NumberInput value={d.CpL} allowEmpty max={0} onChange={(v) => set({ CpL: v })} />
        </Field>
        <Field label="Seismic 0.7E (lb, blank = none)">
          <NumberInput value={d.Eh} allowEmpty min={0} onChange={(v) => set({ Eh: v })} />
        </Field>
      </Grid>
    );
  };
  return (
    <Section title="Sill anchorage — wind sill shear">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <p className="text-xs">
        Wind V = {p.criteria.wind.V} mph, Exposure {p.criteria.wind.exposure}, K_zt = {p.criteria.wind.Kzt} (project
        criteria); SDC {p.criteria.seismic.SDC}.
      </p>
      <Grid cols={4}>
        <Num label="Mean roof height h (ft)" value={m.h} fallback={15} min={1} onChange={(v) => upd({ h: v })} />
        <Num label="K_e" value={m.Ke} fallback={1} min={0.5} onChange={(v) => upd({ Ke: v })} />
        <Num label="Gust factor G" value={m.G} fallback={0.85} min={0.5} onChange={(v) => upd({ G: v })} />
        <Num label="Windward Cp" value={m.CpW} fallback={0.8} min={0} onChange={(v) => upd({ CpW: v })} />
      </Grid>
      {dir("X", "Direction X")}
      {dir("Y", "Direction Y")}
      <Grid cols={4}>
        <Num
          label="Bolt diameter (in)"
          value={m.bolt.d}
          fallback={0.5}
          min={0.375}
          onChange={(v) => upd({ bolt: { ...m.bolt, d: v } })}
        />
        <Num
          label="Bolt spacing (in)"
          value={m.bolt.spacing}
          fallback={72}
          min={6}
          onChange={(v) => upd({ bolt: { ...m.bolt, spacing: v } })}
        />
        <Num
          label="Embedment (in)"
          value={m.bolt.embed}
          fallback={7}
          min={1}
          onChange={(v) => upd({ bolt: { ...m.bolt, embed: v } })}
        />
        <Num label="Concrete F_em (psi)" value={m.Fem} fallback={7500} min={1000} onChange={(v) => upd({ Fem: v })} />
      </Grid>
      <Grid cols={4}>
        <Num
          label="Sill thickness (in)"
          value={m.sill.t}
          fallback={1.5}
          min={0.5}
          onChange={(v) => upd({ sill: { ...m.sill, t: v } })}
        />
        <Num
          label="Sill specific gravity G"
          value={m.sill.G}
          fallback={0.55}
          min={0.3}
          onChange={(v) => upd({ sill: { ...m.sill, G: v } })}
        />
        <Field label="Sill species">
          <TextInput value={m.sill.species} onChange={(v) => upd({ sill: { ...m.sill, species: v } })} />
        </Field>
        <Num label="C_D" value={m.CD} fallback={1.6} min={0.9} onChange={(v) => upd({ CD: v })} />
      </Grid>
    </Section>
  );
}

function LintelEditor({ p, m, upd }: { p: Project; m: LintelSpec; upd: Upd<LintelSpec> }) {
  return (
    <Section title="Opening lintel in a concrete foundation wall">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Grid cols={4}>
        <Num
          label="Clear opening (ft)"
          value={m.opening}
          fallback={3}
          min={0.5}
          onChange={(v) => upd({ opening: v })}
        />
        <Num
          label="Bearing each side (in)"
          value={m.bearing}
          fallback={8}
          min={2}
          onChange={(v) => upd({ bearing: v })}
        />
        <Num label="Lintel depth h (in)" value={m.h} fallback={16} min={4} onChange={(v) => upd({ h: v })} />
        <Num label="Width b (in)" value={m.b} fallback={8} min={4} onChange={(v) => upd({ b: v })} />
        <Field label="Opening height (ft)" hint="In the 3D model; blank: down to the base of the wall">
          <NumberInput
            value={m.openingHeight}
            allowEmpty
            min={0}
            onChange={(v) => upd({ openingHeight: v || undefined })}
          />
        </Field>
      </Grid>
      <Grid cols={4}>
        <Field label="Bottom bars">
          <Select
            value={m.bars.size}
            options={["#3", "#4", "#5", "#6"] as const}
            onChange={(v) => upd({ bars: { ...m.bars, size: v } })}
          />
        </Field>
        <Num
          label="Number of bars"
          value={m.bars.count}
          fallback={2}
          min={1}
          onChange={(v) => upd({ bars: { ...m.bars, count: Math.round(v) } })}
        />
        <Num label="Clear cover (in)" value={m.cover} fallback={1.5} min={0.75} onChange={(v) => upd({ cover: v })} />
        <Check checked={!!m.stirrups} onChange={(v) => upd({ stirrups: v || undefined })} label="Stirrups provided" />
      </Grid>
      <p className="text-xs">
        f&apos;c = {p.criteria.concrete.fc} psi, f_y = {p.criteria.concrete.fy} psi (project criteria). Wall, floor and
        roof loads: line loads below or links from the members above.
      </p>
      <Collapsible title={`Line loads (${m.extra.length})`} open={m.extra.length > 0}>
        <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
      </Collapsible>
    </Section>
  );
}

function CrawlSpaceEditor({ p, m, upd }: { p: Project; m: CrawlSpaceSpec; upd: Upd<CrawlSpaceSpec> }) {
  return (
    <Section title="Crawl space — ventilation, access and clearances">
      <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
      <Grid cols={4}>
        <Num
          label="Crawl area per unit (ft²)"
          value={m.area}
          fallback={1000}
          min={1}
          onChange={(v) => upd({ area: v })}
        />
        <Num
          label="Number of vents"
          value={m.vents.count}
          fallback={4}
          min={0}
          onChange={(v) => upd({ vents: { ...m.vents, count: Math.round(v) } })}
        />
        <Num
          label="Net area per vent (in²)"
          value={m.vents.netArea}
          fallback={50}
          min={0}
          onChange={(v) => upd({ vents: { ...m.vents, netArea: v } })}
        />
        <Check
          checked={m.vents.nearCorners}
          onChange={(v) => upd({ vents: { ...m.vents, nearCorners: v } })}
          label="Vent within 3 ft of each corner"
        />
      </Grid>
      <Check
        checked={m.vaporRetarder}
        onChange={(v) => upd({ vaporRetarder: v })}
        label="Class I vapor retarder on the ground (1/1,500)"
      />
      <Grid cols={4}>
        <Field label="Access through">
          <Select
            value={m.access.through}
            options={[
              { value: "wall", label: "Perimeter wall (16 × 24 min.)" },
              { value: "floor", label: "Floor (18 × 24 min.)" },
            ]}
            onChange={(v) => upd({ access: { ...m.access, through: v } })}
          />
        </Field>
        <Num
          label="Access width (in)"
          value={m.access.w}
          fallback={24}
          min={1}
          onChange={(v) => upd({ access: { ...m.access, w: v } })}
        />
        <Num
          label="Access height (in)"
          value={m.access.h}
          fallback={18}
          min={1}
          onChange={(v) => upd({ access: { ...m.access, h: v } })}
        />
        <Field label="Access location">
          <TextInput value={m.access.location} onChange={(v) => upd({ access: { ...m.access, location: v } })} />
        </Field>
      </Grid>
      <Grid cols={4}>
        <Num
          label="Top of stem above interior grade (in)"
          value={m.stemAboveGrade}
          fallback={16}
          min={0}
          onChange={(v) => upd({ stemAboveGrade: v })}
        />
        <Num label="Sill thickness (in)" value={m.sill} fallback={1.5} min={0} onChange={(v) => upd({ sill: v })} />
        <Num
          label="Girder depth (in)"
          value={m.girderDepth}
          fallback={9.25}
          min={0}
          onChange={(v) => upd({ girderDepth: v })}
        />
        <Check
          checked={m.treated}
          onChange={(v) => upd({ treated: v })}
          label="Framing within clearances treated / durable"
        />
      </Grid>
    </Section>
  );
}

type BoltFields = { d: number; group: "A" | "B" | "A307"; threads: "N" | "X" };

function BoltSpecFields<T extends BoltFields>({ b, set }: { b: T; set: (x: Partial<T>) => void }) {
  return (
    <Grid cols={3}>
      <Num
        label="Bolt diameter (in)"
        value={b.d}
        fallback={0.75}
        min={0.375}
        onChange={(v) => set({ d: v } as Partial<T>)}
      />
      <Field label="Bolt group (Table J3.2)">
        <Select
          value={b.group}
          options={[
            { value: "A", label: "Group A (A325)" },
            { value: "B", label: "Group B (A490)" },
            { value: "A307", label: "A307" },
          ]}
          onChange={(v) => set({ group: v as T["group"] } as Partial<T>)}
        />
      </Field>
      <Field label="Threads">
        <Select
          value={b.threads}
          options={[
            { value: "N", label: "N — included in shear plane" },
            { value: "X", label: "X — excluded" },
          ]}
          onChange={(v) => set({ threads: v as T["threads"] } as Partial<T>)}
        />
      </Field>
    </Grid>
  );
}

const PLATE_GRADES = STEEL_GRADES.filter((g) => g.families === "plate" || (g.families as string[]).includes("W")).map(
  (g) => ({ value: g.id, label: g.label }),
);

function AngleBraceEditor({ p, m, upd }: { p: Project; m: AngleBraceSpec; upd: Upd<AngleBraceSpec> }) {
  const lines = p.lateral?.lines ?? [];
  const setB = (x: Partial<AngleBraceSpec["bolts"]>) => upd({ bolts: { ...m.bolts, ...x } });
  const setG = (x: Partial<AngleBraceSpec["gusset"]>) => upd({ gusset: { ...m.gusset, ...x } });
  return (
    <>
      <Section title="Single-angle tension brace">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Angle">
            <Select
              value={m.shape}
              options={ANGLE_NAMES.map((n) => ({ value: n, label: n }))}
              onChange={(v) => upd({ shape: v })}
            />
          </Field>
          <Field label="Grade">
            <Select value={m.grade} options={PLATE_GRADES} onChange={(v) => upd({ grade: v })} />
          </Field>
          <Field label="Method">
            <Select
              value={m.method}
              options={[
                { value: "LRFD", label: "LRFD" },
                { value: "ASD", label: "ASD" },
              ]}
              onChange={(v) => upd({ method: v as AngleBraceSpec["method"] })}
            />
          </Field>
          <Num
            label="Work-point length (ft)"
            value={m.length}
            fallback={15}
            min={1}
            onChange={(v) => upd({ length: v })}
          />
          <Field label="Connected leg">
            <Select
              value={m.leg}
              options={[
                { value: "long", label: "Long leg" },
                { value: "short", label: "Short leg" },
              ]}
              onChange={(v) => upd({ leg: v as AngleBraceSpec["leg"] })}
            />
          </Field>
          <Field label="Braced bay (lateral line)">
            <Select
              value={m.brace?.lineId ?? ""}
              options={[
                { value: "", label: "None — entered force" },
                ...lines.map((l) => ({ value: l.id, label: l.name })),
              ]}
              onChange={(v) => upd({ brace: v ? { lineId: v } : undefined })}
            />
          </Field>
        </Grid>
        <Check
          checked={m.crossing}
          onChange={(v) => upd({ crossing: v })}
          label="X-brace bolted at the crossing (slenderness on L/2)"
        />
        <VectorFields label="T (lb)" v={m.T} onChange={(v) => upd({ T: v })} />
      </Section>
      <Section title="Bolts and gusset">
        <BoltSpecFields b={m.bolts} set={setB} />
        <Grid cols={3}>
          <Num
            label="Bolts in the line"
            value={m.bolts.n}
            fallback={2}
            min={2}
            onChange={(v) => setB({ n: Math.round(v) })}
          />
          <Num label="Spacing s (in)" value={m.bolts.s} fallback={3} min={1} onChange={(v) => setB({ s: v })} />
          <Num
            label="End distance on angle (in)"
            value={m.bolts.le}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setB({ le: v })}
          />
          <Num
            label="Gage from heel g (in)"
            value={m.bolts.g}
            fallback={1.75}
            min={0.5}
            onChange={(v) => setB({ g: v })}
          />
          <Num
            label="Gusset thickness (in)"
            value={m.gusset.t}
            fallback={0.375}
            min={0.125}
            onChange={(v) => setG({ t: v })}
          />
          <Field label="Gusset grade">
            <Select value={m.gusset.grade} options={PLATE_GRADES} onChange={(v) => setG({ grade: v })} />
          </Field>
          <Num
            label="End distance on gusset (in)"
            value={m.gusset.le}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setG({ le: v })}
          />
          <Num
            label="Bolt line to gusset edge (in)"
            value={m.gusset.et}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setG({ et: v })}
          />
        </Grid>
        <WeldFields weld={m.gusset.weld} onChange={(w) => setG({ weld: w })} label="Gusset-to-frame fillet weld" />
      </Section>
    </>
  );
}

function WeldFields({
  weld,
  onChange,
  label,
}: {
  weld?: { w: number; L: number; FEXX: number; theta: number };
  onChange: (w: { w: number; L: number; FEXX: number; theta: number } | undefined) => void;
  label: string;
}) {
  return (
    <>
      <Check
        checked={!!weld}
        onChange={(v) => onChange(v ? { w: 0.25, L: 12, FEXX: 70, theta: 0 } : undefined)}
        label={label}
      />
      {weld ? (
        <Grid cols={3}>
          <Num
            label="Fillet size w (in)"
            value={weld.w}
            fallback={0.25}
            min={0.125}
            onChange={(v) => onChange({ ...weld, w: v })}
          />
          <Num
            label="Total length L (in)"
            value={weld.L}
            fallback={12}
            min={1}
            onChange={(v) => onChange({ ...weld, L: v })}
          />
          <Num
            label="F_EXX (ksi)"
            value={weld.FEXX}
            fallback={70}
            min={60}
            onChange={(v) => onChange({ ...weld, FEXX: v })}
          />
          <Num
            label="Load angle θ (deg)"
            value={weld.theta}
            fallback={0}
            min={0}
            onChange={(v) => onChange({ ...weld, theta: v })}
          />
        </Grid>
      ) : null}
    </>
  );
}

function ConnectionEditor({ p, m, upd }: { p: Project; m: ConnectionSpec; upd: Upd<ConnectionSpec> }) {
  const setB = (x: Partial<ConnectionSpec["bolts"]>) => upd({ bolts: { ...m.bolts, ...x } });
  const setP = (x: Partial<ConnectionSpec["plate"]>) => upd({ plate: { ...m.plate, ...x } });
  const setM = (x: Partial<ConnectionSpec["member"]>) => upd({ member: { ...m.member, ...x } });
  const axial = m.type !== "shearTab";
  return (
    <>
      <Section title="Steel connection">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Type">
            <Select
              value={m.type}
              options={[
                { value: "shearTab", label: "Shear tab" },
                { value: "knifePlate", label: "Knife plate, through-bolts (HSS)" },
                { value: "gusset", label: "Brace gusset" },
                { value: "splice", label: "Truss chord splice" },
              ]}
              onChange={(v) => upd({ type: v as ConnectionSpec["type"] })}
            />
          </Field>
          <Field label="Method">
            <Select
              value={m.method}
              options={[
                { value: "LRFD", label: "LRFD" },
                { value: "ASD", label: "ASD" },
              ]}
              onChange={(v) => upd({ method: v as ConnectionSpec["method"] })}
            />
          </Field>
        </Grid>
        <Hint>
          {axial ? "Axial force, + tension" : "Shear"} by load type; reactions linked in the load path below are added.
        </Hint>
        <VectorFields label={axial ? "P (lb)" : "V (lb)"} v={m.F} onChange={(v) => upd({ F: v })} />
        <Collapsible title={`Entered point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(e) => upd({ extra: e })} />
        </Collapsible>
      </Section>
      <Section title="Bolts">
        <BoltSpecFields b={m.bolts} set={setB} />
        <Grid cols={3}>
          <Num
            label="Lines across the force"
            value={m.bolts.nLines}
            fallback={1}
            min={1}
            onChange={(v) => setB({ nLines: Math.round(v) })}
          />
          <Num
            label="Bolts per line"
            value={m.bolts.nPerLine}
            fallback={3}
            min={1}
            onChange={(v) => setB({ nPerLine: Math.round(v) })}
          />
          <Num label="Spacing s (in)" value={m.bolts.s} fallback={3} min={1} onChange={(v) => setB({ s: v })} />
          {m.bolts.nLines > 1 ? (
            <Num
              label="Gage between lines (in)"
              value={m.bolts.sg}
              fallback={3}
              min={1}
              onChange={(v) => setB({ sg: v })}
            />
          ) : null}
        </Grid>
      </Section>
      <Section title="Plate and connected member">
        <Grid cols={3}>
          <Num
            label="Plate thickness (in)"
            value={m.plate.t}
            fallback={0.375}
            min={0.125}
            onChange={(v) => setP({ t: v })}
          />
          <Field label="Plate grade">
            <Select value={m.plate.grade} options={PLATE_GRADES} onChange={(v) => setP({ grade: v })} />
          </Field>
          <Num
            label={axial ? "Plate width (in)" : "Tab depth h (in)"}
            value={m.plate.w}
            fallback={9}
            min={1}
            onChange={(v) => setP({ w: v })}
          />
          <Num
            label="End distance l_e (in)"
            value={m.plate.le}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setP({ le: v })}
          />
          <Num
            label="Edge distance (in)"
            value={m.plate.et}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setP({ et: v })}
          />
          {m.type === "splice" ? (
            <Num
              label="Splice plates"
              value={m.plate.n ?? 2}
              fallback={2}
              min={1}
              onChange={(v) => setP({ n: Math.min(2, Math.round(v)) })}
            />
          ) : null}
          {axial ? (
            <>
              <Num
                label="Unbraced length l (in)"
                value={m.plate.l ?? 0}
                fallback={0}
                min={0}
                onChange={(v) => setP({ l: v })}
              />
              <Num label="K" value={m.plate.K ?? 0.65} fallback={0.65} min={0.5} onChange={(v) => setP({ K: v })} />
            </>
          ) : null}
          <Field label="Connected member">
            <TextInput value={m.member.name} onChange={(v) => setM({ name: v })} />
          </Field>
          <Num
            label="Member ply thickness (in)"
            value={m.member.t}
            fallback={0.25}
            min={0.1}
            onChange={(v) => setM({ t: v })}
          />
          <Num
            label="Plies (HSS walls)"
            value={m.member.plies}
            fallback={1}
            min={1}
            onChange={(v) => setM({ plies: Math.min(2, Math.round(v)) })}
          />
          <Num label="Member F_u (ksi)" value={m.member.Fu} fallback={65} min={36} onChange={(v) => setM({ Fu: v })} />
          <Num
            label="Member end distance (in)"
            value={m.member.le}
            fallback={1.5}
            min={0.5}
            onChange={(v) => setM({ le: v })}
          />
        </Grid>
        <WeldFields weld={m.weld} onChange={(w) => upd({ weld: w })} label="Plate-to-support fillet weld" />
      </Section>
    </>
  );
}

const ValueField = ({
  label,
  value,
  onChange,
  hint,
  ...rest
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: string;
  min?: number;
  max?: number;
  step?: string;
}) => (
  <Field label={label} hint={hint}>
    <NumberInput value={value} {...rest} onChange={(v) => (v === undefined ? undefined : onChange(v))} />
  </Field>
);
const BarSize = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <Field label={label}>
    <Select value={value} options={Object.keys(BARS)} onChange={onChange} />
  </Field>
);
const count = (v: number, least = 2) => Math.max(least, Math.round(v));

/** what a concrete beam and a one-way slab have in common */
type ConcreteFlexure = Pick<
  ConcreteBeamSpec,
  | "spans"
  | "leftCantilever"
  | "rightCantilever"
  | "fixedLeft"
  | "fixedRight"
  | "support"
  | "extra"
  | "deflection"
  | "sustained"
  | "selfWeight"
>;

function ConcreteSpans({ m, upd }: { m: ConcreteBeamSpec | ConcreteSlabSpec; upd: Upd<ConcreteFlexure> }) {
  return (
    <Section title="Spans and supports">
      <SpansFields spans={m.spans} left={m.leftCantilever} right={m.rightCantilever} onChange={(x) => upd(x)} />
      <ValueField
        label="Support width (in)"
        value={m.support}
        min={1}
        onChange={(support) => upd({ support })}
        hint="Along the span"
      />
      <Grid>
        <Check checked={!!m.fixedLeft} onChange={(v) => upd({ fixedLeft: v || undefined })} label="Left end fixed" />
        <Check checked={!!m.fixedRight} onChange={(v) => upd({ fixedRight: v || undefined })} label="Right end fixed" />
      </Grid>
    </Section>
  );
}
function ConcreteCriteria({ m, upd }: { m: ConcreteBeamSpec | ConcreteSlabSpec; upd: Upd<ConcreteFlexure> }) {
  return (
    <Section title="Other loads and criteria">
      <Collapsible title={`Line / point loads (${m.extra.length})`} open={m.extra.length > 0}>
        <ExtraLoadsEditor extra={m.extra} onChange={(extra) => upd({ extra })} />
      </Collapsible>
      <DeflField value={m.deflection} onChange={(v) => upd({ deflection: v as ConcreteBeamSpec["deflection"] })} />
      <ValueField
        label="Live load that stays on (%)"
        value={Math.round(m.sustained * 100)}
        min={0}
        max={100}
        onChange={(v) => upd({ sustained: v / 100 })}
        hint="For the long-term deflection"
      />
      <Check checked={m.selfWeight} onChange={(selfWeight) => upd({ selfWeight })} label="Include member self weight" />
    </Section>
  );
}

function ConcreteBeamEditor({ p, m, upd }: { p: Project; m: ConcreteBeamSpec; upd: Upd<ConcreteBeamSpec> }) {
  return (
    <>
      <Section title="Concrete beam">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid>
          <ValueField label="Width b (in)" value={m.b} min={6} onChange={(b) => upd({ b })} />
          <ValueField label="Depth h (in)" value={m.h} min={8} onChange={(h) => upd({ h })} />
          <ValueField label="Concrete f'c (psi)" value={m.fc} min={2500} step="500" onChange={(fc) => upd({ fc })} />
          <ValueField label="Cover to stirrups (in)" value={m.cover} min={0.75} onChange={(cover) => upd({ cover })} />
        </Grid>
      </Section>
      <Section title="Reinforcement">
        <Grid>
          <ValueField
            label="Bottom bars"
            value={m.bottom.count}
            min={2}
            max={12}
            step="1"
            onChange={(v) => upd({ bottom: { ...m.bottom, count: count(v) } })}
          />
          <BarSize
            label="Bottom size"
            value={m.bottom.size}
            onChange={(size) => upd({ bottom: { ...m.bottom, size } })}
          />
          <ValueField
            label="Top bars"
            value={m.top.count}
            min={2}
            max={12}
            step="1"
            onChange={(v) => upd({ top: { ...m.top, count: count(v) } })}
          />
          <BarSize label="Top size" value={m.top.size} onChange={(size) => upd({ top: { ...m.top, size } })} />
        </Grid>
        <Grid cols={3}>
          <BarSize
            label="Stirrups"
            value={m.stirrup.size}
            onChange={(size) => upd({ stirrup: { ...m.stirrup, size } })}
          />
          <ValueField
            label="Ends @ (in)"
            value={m.stirrup.end}
            min={2}
            onChange={(end) => upd({ stirrup: { ...m.stirrup, end } })}
          />
          <ValueField
            label="Balance @ (in)"
            value={m.stirrup.rest}
            min={2}
            onChange={(rest) => upd({ stirrup: { ...m.stirrup, rest } })}
          />
        </Grid>
      </Section>
      <ConcreteSpans m={m} upd={upd} />
      <AreaWallsEditor p={p} area={m.area} walls={m.walls} onChange={(x) => upd(x)} />
      <ConcreteCriteria m={m} upd={upd} />
    </>
  );
}

function ConcreteSlabEditor({ p, m, upd }: { p: Project; m: ConcreteSlabSpec; upd: Upd<ConcreteSlabSpec> }) {
  const bars = (key: "bottom" | "top" | "temp", label: string) => (
    <Grid>
      <BarSize label={`${label} bars`} value={m[key].size} onChange={(size) => upd({ [key]: { ...m[key], size } })} />
      <ValueField
        label="@ (in o.c.)"
        value={m[key].spacing}
        min={2}
        onChange={(spacing) => upd({ [key]: { ...m[key], spacing } })}
      />
    </Grid>
  );
  return (
    <>
      <Section title="Concrete one-way slab">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <ValueField label="Thickness (in)" value={m.h} min={3.5} onChange={(h) => upd({ h })} />
          <ValueField label="f'c (psi)" value={m.fc} min={2500} step="500" onChange={(fc) => upd({ fc })} />
          <ValueField label="Clear cover (in)" value={m.cover} min={0.75} onChange={(cover) => upd({ cover })} />
        </Grid>
        {bars("bottom", "Bottom")}
        {bars("top", "Top")}
        {bars("temp", "Temperature")}
      </Section>
      <ConcreteSpans m={m} upd={upd} />
      <Section title="Loading">
        <DeadField p={p} value={m.dead} kinds={["floor", "deck", "roof"]} onChange={(dead) => upd({ dead })} />
        <LiveField value={m.live} onChange={(v) => upd({ live: v as ConcreteSlabSpec["live"] })} roof />
      </Section>
      <ConcreteCriteria m={m} upd={upd} />
    </>
  );
}

function ConcreteColumnEditor({ p, m, upd }: { p: Project; m: ConcreteColumnSpec; upd: Upd<ConcreteColumnSpec> }) {
  return (
    <>
      <Section title="Concrete column">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid>
          <ValueField label="Width b, along X (in)" value={m.b} min={8} onChange={(b) => upd({ b })} />
          <ValueField label="Depth h, along Y (in)" value={m.h} min={8} onChange={(h) => upd({ h })} />
          <ValueField label="Height (ft)" value={m.height} min={1} onChange={(height) => upd({ height })} />
          <ValueField
            label="Effective length K"
            value={m.K}
            min={0.5}
            max={1}
            onChange={(K) => upd({ K })}
            hint="Braced: 1.0 or less"
          />
          <ValueField label="Concrete f'c (psi)" value={m.fc} min={2500} step="500" onChange={(fc) => upd({ fc })} />
          <ValueField label="Cover to ties (in)" value={m.cover} min={0.75} onChange={(cover) => upd({ cover })} />
        </Grid>
      </Section>
      <Section title="Reinforcement">
        <Grid cols={3}>
          <BarSize label="Vertical bars" value={m.bars.size} onChange={(size) => upd({ bars: { ...m.bars, size } })} />
          <ValueField
            label="On each b face"
            value={m.bars.nb}
            min={2}
            max={8}
            step="1"
            onChange={(v) => upd({ bars: { ...m.bars, nb: count(v) } })}
          />
          <ValueField
            label="On each h face"
            value={m.bars.nh}
            min={2}
            max={8}
            step="1"
            onChange={(v) => upd({ bars: { ...m.bars, nh: count(v) } })}
          />
        </Grid>
        <Grid>
          <BarSize label="Ties" value={m.ties.size} onChange={(size) => upd({ ties: { ...m.ties, size } })} />
          <ValueField
            label="Ties @ (in)"
            value={m.ties.spacing}
            min={2}
            onChange={(spacing) => upd({ ties: { ...m.ties, spacing } })}
          />
        </Grid>
      </Section>
      <Section title="Loads at the top">
        <Grid>
          <ValueField label="Eccentricity e_x (in)" value={m.ex} min={0} onChange={(ex) => upd({ ex })} />
          <ValueField label="Eccentricity e_y (in)" value={m.ey} min={0} onChange={(ey) => upd({ ey })} />
        </Grid>
        <Collapsible title={`Point loads (${m.extra.length})`} open={m.extra.length > 0}>
          <ExtraLoadsEditor extra={m.extra} onChange={(extra) => upd({ extra })} />
        </Collapsible>
        <Check
          checked={m.selfWeight}
          onChange={(selfWeight) => upd({ selfWeight })}
          label="Include member self weight"
        />
      </Section>
    </>
  );
}

function SlabOnGradeEditor({ p, m, upd }: { p: Project; m: SlabOnGradeSpec; upd: Upd<SlabOnGradeSpec> }) {
  return (
    <>
      <Section title="Slab on grade">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid>
          <ValueField label="Thickness (in)" value={m.h} min={3.5} onChange={(h) => upd({ h })} />
          <ValueField label="Concrete f'c (psi)" value={m.fc} min={2500} step="500" onChange={(fc) => upd({ fc })} />
          <BarSize label="Bars, each way" value={m.bars.size} onChange={(size) => upd({ bars: { ...m.bars, size } })} />
          <ValueField
            label="Bars @ (in)"
            value={m.bars.spacing}
            min={2}
            onChange={(spacing) => upd({ bars: { ...m.bars, spacing } })}
          />
          <ValueField label="Control joints @ (ft)" value={m.joints} min={2} onChange={(joints) => upd({ joints })} />
          <ValueField label="Subgrade modulus k (pci)" value={m.k} min={25} onChange={(k) => upd({ k })} />
        </Grid>
        <Field label="Base course">
          <TextInput value={m.base} onChange={(base) => upd({ base })} />
        </Field>
        <Field label="Vapor retarder">
          <TextInput value={m.vapor} onChange={(vapor) => upd({ vapor })} />
        </Field>
      </Section>
      <Section title="Loading">
        <LiveField value={m.live} onChange={(v) => upd({ live: v as SlabOnGradeSpec["live"] })} />
        <Grid>
          <ValueField
            label="Wheel or point load (lb)"
            value={m.wheel?.P ?? 0}
            min={0}
            onChange={(P) => upd({ wheel: P ? { P, area: m.wheel?.area ?? 20.25 } : undefined })}
            hint="Garage: 3,000 lb on 4.5 × 4.5 in"
          />
          {m.wheel ? (
            <ValueField
              label="Contact area (in²)"
              value={m.wheel.area}
              min={1}
              onChange={(area) => upd({ wheel: { ...m.wheel!, area } })}
            />
          ) : null}
        </Grid>
      </Section>
    </>
  );
}

/** plan location for the 3D model (ft from the project origin, X east, Y north) */
function PlanLocation({ p, m, upd }: { p: Project; m: MemberSpec; upd: Upd<MemberSpec> }) {
  const pl = m.plan;
  const stair = m.kind === "stair";
  const area = AREAS.has(m.kind) || ON_GRADE.has(m.kind) || stair;
  const point = POSTS.has(m.kind) || m.kind === "guardPost" || (m.kind === "footing" && m.type === "pad");
  const set = (patch: Partial<NonNullable<MemberSpec["plan"]>>) =>
    upd({ plan: { x1: 0, y1: 0, z: 0, ...pl, ...patch } } as Partial<MemberSpec>);
  const n = (k: "x1" | "y1" | "x2" | "y2" | "z" | "rise" | "s0" | "angle", label: string) => (
    <Field label={label}>
      <NumberInput
        value={pl?.[k]}
        allowEmpty
        late={m.kind === "rafter" || stair}
        onChange={(v) => {
          // a flight goes along with its head
          const by = stair && pl && v !== undefined && (k === "x2" || k === "y2") ? v - (pl[k] ?? v) : 0;
          set({ [k]: v, ...(by ? (k === "x2" ? { x1: pl!.x1 + by } : { y1: pl!.y1 + by }) : {}) });
        }}
      />
    </Field>
  );
  /** a slope of the whole width bears on a wall or beam at its high side; two slopes meet at the ridge */
  const setRoof = (roof: "gable" | "hip" | "shed") => {
    if (m.kind !== "rafter" || !pl || pl.x2 === undefined || pl.y2 === undefined) return set({ roof });
    const { s } = areaBox(pl, [pl.x1, pl.y1], [pl.x2, pl.y2]);
    const run = Math.round((s[1] - s[0]) * (roof === "shed" ? 1000 : 500)) / 1000;
    const plan = { ...pl, roof, rise: Math.round((m.rise / 12) * run * 1000) / 1000 };
    const windRoof = m.windRoof && roofWindOf(m.rise, roof);
    upd({ plan, run, windRoof, ...(roof === "shed" ? { ridge: "beam", gable: false } : {}) } as Partial<MemberSpec>);
  };
  return (
    <details className="rounded-md border border-border p-2" open={!!pl}>
      <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">
        Plan location (3D model){pl ? "" : " — not placed"}
      </summary>
      <div className="mt-2 space-y-2">
        <Grid cols={3}>
          {stair && pl ? null : n("x1", point ? "X (ft)" : area ? "Corner 1 X (ft)" : "Start X (ft)")}
          {stair && pl ? null : n("y1", point ? "Y (ft)" : area ? "Corner 1 Y (ft)" : "Start Y (ft)")}
          {n(
            "z",
            (point && m.kind !== "guardPost") || STANDING.has(m.kind) || m.kind === "retainingWall" || stair
              ? "Base elev. (ft)"
              : m.kind === "footing"
                ? "Top elev. (ft)"
                : "Top elev. (ft)",
          )}
          {point ? null : n("x2", stair ? "Head corner X (ft)" : area ? "Corner 2 X (ft)" : "End X (ft)")}
          {point ? null : n("y2", stair ? "Head corner Y (ft)" : area ? "Corner 2 Y (ft)" : "End Y (ft)")}
          {area ? (
            <Field label={stair ? "Runs along" : "Span direction"}>
              <Select
                value={pl?.dir ?? "X"}
                options={[
                  { value: "X", label: "X (east-west)" },
                  { value: "Y", label: "Y (north-south)" },
                ]}
                onChange={(v) => set({ dir: v })}
              />
            </Field>
          ) : null}
          {area ? n("angle", stair ? "Angle on plan (°)" : "Angle of the area (°)") : null}
          {ROOF.has(m.kind) ? n("rise", "Peak rise (ft, 0 flat)") : null}
          {m.kind === "angleBrace" ? n("rise", "Height of the braced bay (ft)") : null}
          {BEAMS.has(m.kind) ? n("s0", "Design span starts at (ft along; blank = centered)") : null}
          {m.kind === "rafter" && (pl?.rise ?? 0) > 0 ? (
            <Field label="Roof form">
              <Select
                value={pl?.roof ?? "gable"}
                options={[
                  { value: "gable", label: "Gable (two slopes)" },
                  { value: "hip", label: "Hip (four slopes)" },
                  { value: "shed", label: "One slope, low at corner 1" },
                ]}
                onChange={setRoof}
              />
            </Field>
          ) : null}
          {m.kind === "rafter" && (pl?.rise ?? 0) > 0 ? (
            <Field label="Runs into roof">
              <Select
                value={pl?.into ?? ""}
                options={[
                  { value: "", label: "None" },
                  ...p.members
                    .filter((x) => x.id !== m.id && x.kind === "rafter" && (x.plan?.rise ?? 0) > 0)
                    .map((x) => ({ value: x.id, label: x.mark })),
                ]}
                onChange={(v) => set({ into: v || undefined })}
              />
            </Field>
          ) : null}
        </Grid>
        {m.kind === "retainingWall" ? (
          <p className="text-xs text-muted-foreground">
            Line from start to end with the retained soil on its left; elevation = top of footing.
          </p>
        ) : null}
        {pl ? (
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted"
            onClick={() => upd({ plan: undefined } as Partial<MemberSpec>)}
          >
            Remove from 3D model
          </button>
        ) : null}
      </div>
    </details>
  );
}

/* ------------------------------------------------------------------ connections (WC / SCN) */

const frac = (d: number) => `${fmtInFraction(d)}"`;

/** load on a connection: a member's support reaction, or entered unfactored loads by type */
function ConnectionLoadFields({
  p,
  m,
  upd,
  only,
}: {
  p: Project;
  m: WoodConnectionSpec | SteelConnectionSpec;
  upd: (patch: { sourceId?: string; support?: number; R?: WoodConnectionSpec["R"] }) => void;
  only?: MemberSpec["kind"][];
}) {
  const sources = p.members.filter((x) => x.id !== m.id && supportCount(x) > 0 && (!only || only.includes(x.kind)));
  const src = sources.find((x) => x.id === m.sourceId);
  const R = m.R ?? { D: 0, L: 0, Lr: 0, S: 0, W: 0, E: 0 };
  return (
    <>
      <Grid cols={2}>
        <Field label="Load from member reaction">
          <Select
            value={m.sourceId ?? ""}
            options={[
              { value: "", label: "— entered loads —" },
              ...sources.map((x) => ({ value: x.id, label: x.mark })),
            ]}
            onChange={(v) => upd({ sourceId: v || undefined, support: 0, R: v ? undefined : R })}
          />
        </Field>
        {src ? (
          <Field label="Support">
            <Select
              value={String(m.support)}
              options={supportLabels(src).map((label, k) => ({ value: String(k), label }))}
              onChange={(v) => upd({ support: Number(v) })}
            />
          </Field>
        ) : (
          <span />
        )}
      </Grid>
      {!src ? (
        <Grid cols={3}>
          {LOAD_TYPES.map((t) => (
            <Field key={t} label={`${t} (lb, unfactored)`}>
              <NumberInput value={R[t]} onChange={(v) => upd({ R: { ...R, [t]: v ?? 0 } })} />
            </Field>
          ))}
        </Grid>
      ) : null}
    </>
  );
}

type Piece = WoodConnectionSpec["main"];

function PieceFields({ v, onChange, label }: { v: Piece; onChange: (x: Partial<Piece>) => void; label: string }) {
  return (
    <>
      <SawnFields species={v.species} grade={v.grade} size={v.size} sizes={SAWN_SIZES} onChange={onChange} />
      <Grid cols={4}>
        <Field label="Plies">
          <NumberInput value={v.plies} min={1} max={4} step="1" onChange={(x) => onChange({ plies: x ?? 1 })} />
        </Field>
        <Field label="Load to grain">
          <Select
            value={String(v.theta) as "0" | "90"}
            options={[
              { value: "90", label: "Perpendicular (beam)" },
              { value: "0", label: "Parallel (post / tie)" },
            ]}
            onChange={(x) =>
              onChange({ theta: x === "0" ? 0 : 90, loadedEdge: x === "0" ? undefined : (v.loadedEdge ?? 3) })
            }
          />
        </Field>
        <Field label={v.theta === 90 ? "End dist. to nearest row (in)" : "End dist. to nearest fastener (in)"}>
          <NumberInput value={v.end} min={0.5} onChange={(x) => onChange({ end: x ?? v.end })} />
        </Field>
        {v.theta === 90 ? (
          <Field label="Loaded edge to nearest fastener (in)">
            <NumberInput value={v.loadedEdge} min={0.5} onChange={(x) => onChange({ loadedEdge: x ?? 3 })} />
          </Field>
        ) : (
          <span />
        )}
      </Grid>
      {v.theta === 90 ? (
        <Check
          checked={v.nearEnd !== false}
          onChange={(x) => onChange({ nearEnd: x })}
          label={`${label} connection within 5d of the member end (NDS 3.4.3.3(a): (d_e/d)² reduction)`}
        />
      ) : null}
    </>
  );
}

function WoodConnectionEditor({ p, m, upd }: { p: Project; m: WoodConnectionSpec; upd: Upd<WoodConnectionSpec> }) {
  const lag = m.fastener.type === "lag";
  const dias = lag ? LAG_DIAMETERS : BOLT_DIAMETERS;
  return (
    <>
      <Section title="Bolted / lag-screwed wood connection">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={3}>
          <Field label="Fastener">
            <Select
              value={m.fastener.type}
              options={[
                { value: "bolt", label: "Bolts (A307)" },
                { value: "lag", label: "Lag screws" },
              ]}
              onChange={(v) =>
                upd({
                  fastener: v === "lag" ? { type: "lag", D: 0.5, length: 6 } : { type: "bolt", D: 0.75 },
                  shear: v === "lag" ? "single" : m.shear,
                })
              }
            />
          </Field>
          <Field label="Diameter">
            <Select
              value={String(m.fastener.D)}
              options={dias.map((d) => ({ value: String(d), label: frac(d) }))}
              onChange={(v) => upd({ fastener: { ...m.fastener, D: Number(v) } })}
            />
          </Field>
          {lag ? (
            <Field label="Lag length under head (in)">
              <NumberInput
                value={m.fastener.length}
                min={2}
                onChange={(v) => upd({ fastener: { ...m.fastener, length: v ?? 6 } })}
              />
            </Field>
          ) : (
            <Field label="Shear">
              <Select
                value={m.shear}
                options={[
                  { value: "single", label: "Single (one side member)" },
                  { value: "double", label: "Double (side members each face)" },
                ]}
                onChange={(v) => upd({ shear: v })}
              />
            </Field>
          )}
        </Grid>
        <Check checked={m.wet} onChange={(v) => upd({ wet: v })} label="Wet service (C_M = 0.7)" />
        <ConnectionLoadFields p={p} m={m} upd={upd} />
      </Section>
      <Section title="Main member (receives the fastener threads / bolt nut side)">
        <PieceFields v={m.main} label="Main member" onChange={(x) => upd({ main: { ...m.main, ...x } })} />
      </Section>
      <Section title={m.shear === "double" ? "Side members (each face)" : "Side member"}>
        <Field label="Side member">
          <Select
            value={m.side.kind}
            options={[
              { value: "wood", label: "Wood" },
              { value: "steel", label: "Steel plate (A36)" },
            ]}
            onChange={(v) =>
              upd({
                side:
                  v === "steel"
                    ? { kind: "steel", t: 0.25, w: 5, end: 1.5, grade: "A36-PL" }
                    : { kind: "wood", species: "DF-L", grade: "No.1", size: "6x6", plies: 1, theta: 0, end: 6 },
              })
            }
          />
        </Field>
        {m.side.kind === "wood" ? (
          <PieceFields
            v={m.side}
            label="Side member"
            onChange={(x) => upd({ side: { ...(m.side as Piece & { kind: "wood" }), ...x } })}
          />
        ) : (
          <Grid cols={3}>
            <Field label="Plate thickness">
              <Select
                value={String(m.side.t)}
                options={[0.1875, 0.25, 0.3125, 0.375, 0.5, 0.625].map((t) => ({ value: String(t), label: frac(t) }))}
                onChange={(v) => upd({ side: { ...(m.side as SteelSidePlate), t: Number(v) } })}
              />
            </Field>
            <Field label="Plate width across the load (in)">
              <NumberInput
                value={m.side.w}
                min={2}
                onChange={(v) => upd({ side: { ...(m.side as SteelSidePlate), w: v ?? 5 } })}
              />
            </Field>
            <Field label="Plate end distance along the load (in)">
              <NumberInput
                value={m.side.end}
                min={0.75}
                onChange={(v) => upd({ side: { ...(m.side as SteelSidePlate), end: v ?? 1.5 } })}
              />
            </Field>
          </Grid>
        )}
      </Section>
      <Section title="Fastener pattern (rows run with the load)">
        <Grid cols={4}>
          <Field label="Fasteners per row n">
            <NumberInput value={m.n} min={1} max={12} step="1" onChange={(v) => upd({ n: v ?? 1 })} />
          </Field>
          <Field label="Spacing in a row s (in)">
            <NumberInput value={m.s} min={1} onChange={(v) => upd({ s: v ?? m.s })} />
          </Field>
          <Field label="Rows">
            <NumberInput value={m.rows} min={1} max={6} step="1" onChange={(v) => upd({ rows: v ?? 1 })} />
          </Field>
          <Field label="Row spacing g (in)">
            <NumberInput value={m.g} min={1} onChange={(v) => upd({ g: v ?? m.g })} />
          </Field>
        </Grid>
        <Field label="Members loaded parallel to grain: fasteners bear">
          <Select
            value={m.sense}
            options={[
              { value: "compression", label: "Away from the member end (compression end distance)" },
              { value: "tension", label: "Toward the member end (tension end distance, net section, tear-out)" },
            ]}
            onChange={(v) => upd({ sense: v })}
          />
        </Field>
      </Section>
    </>
  );
}

type SteelSidePlate = Extract<WoodConnectionSpec["side"], { kind: "steel" }>;

function SteelConnectionEditor({ p, m, upd }: { p: Project; m: SteelConnectionSpec; upd: Upd<SteelConnectionSpec> }) {
  const src = p.members.find((x) => x.id === m.sourceId);
  const b = m.bolt;
  const setB = (x: Partial<SteelConnectionSpec["bolt"]>) => upd({ bolt: { ...b, ...x } });
  return (
    <>
      <Section title="Steel shear connection">
        <CommonFields p={p} m={m} upd={upd as Upd<MemberSpec>} />
        <Grid cols={2}>
          <Field label="Type">
            <Select
              value={m.type}
              options={[
                { value: "shearTab", label: "Single-plate shear tab (welded to support)" },
                { value: "doubleAngle", label: "All-bolted double angle" },
              ]}
              onChange={(v) => upd({ type: v })}
            />
          </Field>
          <Field label="Method">
            <Select value={m.method} options={METHODS} onChange={(v) => upd({ method: v })} />
          </Field>
        </Grid>
        <ConnectionLoadFields p={p} m={m} upd={upd} only={["steelBeam", "beam", "joist", "truss", "steelTruss"]} />
        {src?.kind === "steelBeam" ? (
          <Hint>
            Beam section from {src.mark}: {src.shape} ({src.grade})
          </Hint>
        ) : (
          <Grid cols={2}>
            <Field label="Supported beam">
              <Select
                value={m.beam.shape}
                options={W_SHAPES.map((x) => x.name)}
                onChange={(v) => upd({ beam: { ...m.beam, shape: v } })}
              />
            </Field>
            <Field label="Beam grade">
              <Select
                value={m.beam.grade}
                options={gradeOptions(m.beam.shape)}
                onChange={(v) => upd({ beam: { ...m.beam, grade: v } })}
              />
            </Field>
          </Grid>
        )}
        <Grid cols={3}>
          <Field label="Supporting element">
            <TextInput
              value={m.supporting.label}
              onChange={(v) => upd({ supporting: { ...m.supporting, label: v } })}
            />
          </Field>
          <Field label="Its thickness (in)">
            <NumberInput
              value={m.supporting.t}
              min={0.125}
              onChange={(v) => upd({ supporting: { ...m.supporting, t: v ?? m.supporting.t } })}
            />
          </Field>
          <Field label="Its F_u (ksi)">
            <NumberInput
              value={m.supporting.Fu}
              min={36}
              onChange={(v) => upd({ supporting: { ...m.supporting, Fu: v ?? 65 } })}
            />
          </Field>
        </Grid>
      </Section>
      <Section title="Bolts">
        <Grid cols={4}>
          <Field label="Diameter">
            <Select
              value={String(b.d)}
              options={[0.625, 0.75, 0.875, 1].map((d) => ({ value: String(d), label: frac(d) }))}
              onChange={(v) => setB({ d: Number(v) })}
            />
          </Field>
          <Field label="Grade">
            <Select
              value={b.group}
              options={[
                { value: "A", label: "Group A (A325)" },
                { value: "B", label: "Group B (A490)" },
                { value: "A307", label: "A307" },
              ]}
              onChange={(v) => setB({ group: v })}
            />
          </Field>
          <Field label="Threads">
            <Select
              value={b.threads}
              options={[
                { value: "N", label: "N — included in shear plane" },
                { value: "X", label: "X — excluded" },
              ]}
              onChange={(v) => setB({ threads: v })}
            />
          </Field>
          <Field label="Number in the row">
            <NumberInput value={b.n} min={2} max={12} step="1" onChange={(v) => setB({ n: v ?? 2 })} />
          </Field>
        </Grid>
        <Grid cols={4}>
          <Field label="Spacing s (in)">
            <NumberInput value={b.s} min={1.5} onChange={(v) => setB({ s: v ?? 3 })} />
          </Field>
          <Field label="Vertical edge L_ev (in)">
            <NumberInput value={b.Lev} min={0.75} onChange={(v) => setB({ Lev: v ?? 1.5 })} />
          </Field>
          <Field label={m.type === "shearTab" ? "Plate horiz. edge L_eh (in)" : "Angle web-leg edge L_eh (in)"}>
            <NumberInput value={b.Leh} min={0.75} onChange={(v) => setB({ Leh: v ?? 1.5 })} />
          </Field>
          <Field label="Bolt line to beam end (in)">
            <NumberInput value={b.LehBeam} min={0.75} onChange={(v) => setB({ LehBeam: v ?? 1.75 })} />
          </Field>
        </Grid>
      </Section>
      {m.type === "shearTab" ? (
        <Section title="Plate and weld">
          <Grid cols={4}>
            <Field label="Plate thickness">
              <Select
                value={String(m.plate.t)}
                options={[0.25, 0.3125, 0.375, 0.5, 0.625].map((t) => ({ value: String(t), label: frac(t) }))}
                onChange={(v) => upd({ plate: { ...m.plate, t: Number(v) } })}
              />
            </Field>
            <Field label="Weld line to bolt line a (in)">
              <NumberInput value={m.plate.a} min={1.5} onChange={(v) => upd({ plate: { ...m.plate, a: v ?? 3 } })} />
            </Field>
            <Field label="Fillet weld size">
              <Select
                value={String(m.weld.w)}
                options={[0.1875, 0.25, 0.3125, 0.375].map((t) => ({ value: String(t), label: frac(t) }))}
                onChange={(v) => upd({ weld: { ...m.weld, w: Number(v) } })}
              />
            </Field>
            <Field label="F_EXX (ksi)">
              <NumberInput value={m.weld.FEXX} min={60} onChange={(v) => upd({ weld: { ...m.weld, FEXX: v ?? 70 } })} />
            </Field>
          </Grid>
        </Section>
      ) : (
        <Section title="Angles (2L, equal legs, A36)">
          <Grid cols={3}>
            <Field label="Leg (in)">
              <Select
                value={String(m.angle.leg)}
                options={["3", "3.5", "4", "5"]}
                onChange={(v) => upd({ angle: { ...m.angle, leg: Number(v) } })}
              />
            </Field>
            <Field label="Thickness">
              <Select
                value={String(m.angle.t)}
                options={[0.25, 0.3125, 0.375, 0.5].map((t) => ({ value: String(t), label: frac(t) }))}
                onChange={(v) => upd({ angle: { ...m.angle, t: Number(v) } })}
              />
            </Field>
            <Field label="Support-leg gage from heel (in)">
              <NumberInput value={m.angle.g} min={1} onChange={(v) => upd({ angle: { ...m.angle, g: v ?? 2.5 } })} />
            </Field>
          </Grid>
        </Section>
      )}
    </>
  );
}
