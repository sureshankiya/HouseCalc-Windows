/** House wizard: creates the typical members of a rectangular wood-frame house from a few dimensions. */

import { useState } from "react";
import {
  DEFAULT_HOUSE,
  houseInputErrors,
  houseWizard,
  type HouseWizardInput,
  type Project,
  type WallSide,
  type WizardOpening,
} from "@/engine/project";
import { sizeStripBars } from "@/lib/autosize";
import { Collapsible, Field, Grid, Hint, NumberInput, Select, SmallButton, TextInput } from "./fields";

const SIDES: Array<[WallSide, string]> = [
  ["front", "Front"],
  ["rear", "Rear"],
  ["left", "Left gable"],
  ["right", "Right gable"],
  ["center", "Interior bearing line"],
];

/** "6.08+6.5, 23.48+6.5" → [[6.08, 6.5], [23.48, 6.5]]; undefined when a piece does not parse */
function parseOpenings(text: string): WizardOpening[] | undefined {
  const out: WizardOpening[] = [];
  for (const piece of text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)) {
    const [x, w] = piece.split("+").map((t) => Number(t.trim()));
    if (!Number.isFinite(x) || !Number.isFinite(w)) return undefined;
    out.push([x, w]);
  }
  return out;
}

type SetProject = (fn: (p: Project) => Project) => void;

export function WizardPanel({ p, set, onDone }: { p: Project; set: SetProject; onDone: (text: string) => void }) {
  const [o, setO] = useState<HouseWizardInput>(DEFAULT_HOUSE);
  const put = (patch: Partial<HouseWizardInput>) => setO((x) => ({ ...x, ...patch }));
  const num = (k: keyof HouseWizardInput, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <NumberInput value={o[k] as number} min={0} onChange={(v) => put({ [k]: v ?? 0 })} />
    </Field>
  );
  // openings typed per story and line, kept as text while editing
  const [opText, setOpText] = useState<Record<string, string>>({});
  const bad = Object.entries(opText).filter(([, t]) => t.trim() && !parseOpenings(t));
  const withOpenings: HouseWizardInput = {
    ...o,
    openings: Array.from({ length: o.stories }, (_, s) =>
      Object.fromEntries(
        SIDES.flatMap(([side]) => {
          const t = opText[`${s}-${side}`]?.trim();
          const ops = t ? parseOpenings(t) : undefined;
          return ops ? [[side, ops]] : [];
        }),
      ),
    ),
  };
  const errors = [
    ...houseInputErrors(withOpenings),
    ...(bad.length ? ["Openings: enter start+width pairs separated by commas, e.g. 6.08+6.5, 23.48+6.5."] : []),
  ];
  return (
    <Collapsible open title="House wizard (create the typical members)">
      <Hint>
        Rectangular gable-roofed house on a slab or over a crawl space, ridge along the length, one interior bearing
        line at mid-width. Creates roof framing, walls with a typical opening and header, second-floor framing, shear
        walls on the four lines of each story, diaphragms, sole-plate transfers and footings, all linked for the load
        takedown and sized until the checks pass. The bars along the footings are sized for bending and shear on soil
        springs in the 3D frame analysis, and its sheet is added to the package. Edit, add or delete members afterwards
        as usual.
      </Hint>
      <Grid>
        {num("length", "Length along ridge (ft)")}
        {num("width", "Width across ridge (ft)")}
        <Field label="Stories">
          <Select
            value={String(o.stories) as "1" | "2"}
            options={["1", "2"]}
            onChange={(v) => put({ stories: v === "2" ? 2 : 1 })}
          />
        </Field>
        {num("plate", "Plate height, first story (ft)")}
        {o.stories === 2 ? (
          <Field label="Plate height, second story (ft)">
            <NumberInput value={o.plate2 ?? o.plate} min={0} onChange={(v) => put({ plate2: v })} />
          </Field>
        ) : (
          <span />
        )}
        <Field label="Foundation">
          <Select
            value={o.foundation ?? "slab"}
            options={[
              { value: "slab", label: "Slab on grade" },
              { value: "crawl", label: "Crawl space (raised wood floor)" },
            ]}
            onChange={(v) => put({ foundation: v })}
          />
        </Field>
        <Field label="Exterior / shear wall studs">
          <Select value={o.studs ?? "2x6"} options={["2x4", "2x6"]} onChange={(v) => put({ studs: v })} />
        </Field>
        <Field label="Roof framing">
          <Select
            value={o.roof}
            options={[
              { value: "rafters", label: "Rafters + ceiling joists" },
              { value: "trusses", label: "Wood trusses" },
            ]}
            onChange={(v) => put({ roof: v })}
          />
        </Field>
        {num("pitch", "Roof pitch (in 12)")}
        {num("overhang", "Eave overhang (ft)")}
        {o.stories === 2 ? (
          <Field label="Second-floor framing">
            <Select
              value={o.floor}
              options={[
                { value: "sawn", label: "Sawn joists" },
                { value: "ijoist", label: "I-joists" },
              ]}
              onChange={(v) => put({ floor: v })}
            />
          </Field>
        ) : (
          <span />
        )}
        {num("opening", "Typical opening, eave walls (ft)", "0 = none")}
        <span />
        {num("shearEave", "Shear wall length, each eave line (ft)")}
        {num("shearGable", "Shear wall length, each gable line (ft)")}
      </Grid>
      <Hint>
        Openings by line (optional): start+width in ft, separated by commas. Front and rear lines run from the left end,
        gable lines from the front. A line with openings entered gets a header (interior line: flush beam) over each
        one, and its shear walls become the full-height pieces between them (h/b up to 3.5).
      </Hint>
      {Array.from({ length: o.stories }, (_, s) => (
        <Grid key={s}>
          {SIDES.map(([side, label]) => (
            <Field key={side} label={`Story ${s + 1}, ${label}`}>
              <TextInput
                value={opText[`${s}-${side}`] ?? ""}
                placeholder={side === "front" || side === "rear" ? "typical opening" : "none"}
                onChange={(v) => setOpText((x) => ({ ...x, [`${s}-${side}`]: v }))}
              />
            </Field>
          ))}
        </Grid>
      ))}
      {errors.length ? <p className="text-xs text-destructive">{errors.join(" ")}</p> : null}
      <SmallButton
        onClick={() => {
          if (errors.length) return;
          if (p.members.length && !window.confirm(`Replace the ${p.members.length} members of this project?`)) return;
          // the bars along the footings come from the 3D frame on soil springs: its sheet goes with them
          set((x) => ({ ...sizeStripBars(houseWizard(x, withOpenings)), frameReport: true }));
          onDone(
            "House created from the wizard, footing bars sized on soil springs in the 3D frame: review each member, then edit sizes, loads and links as needed.",
          );
        }}
      >
        Create members
      </SmallButton>
      <Hint>
        Keeps project information, criteria, assemblies, hardware and sheet settings; replaces members, levels and the
        lateral model.
      </Hint>
    </Collapsible>
  );
}
