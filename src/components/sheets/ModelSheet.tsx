/**
 * 3D structural model sheet (full and summary reports): the building as placed on plan — the whole structure, the
 * walls of each story with their openings, bearing and shear walls marked, and the foundation under them.
 */

import type { ProjectDesign } from "@/engine/project";
import { AREAS, BEAMS, ON_GRADE, POSTS, WALLS } from "@/lib/kinds";
import { buildModel3D, type ModelMember } from "@/lib/model3d";
import { DataTable, SectionHead, Sheet, SheetTitle, TextRow } from "../report/primitives";
import { footers, titleFields, type SheetMeta } from "./common";
import { COL, Figure, PhysicalFigure } from "./FrameFigures";

const WALL = new Set<string>([...WALLS, "retainingWall"].filter((k) => k !== "shearWall"));
const FOUNDATION = new Set(["footing", "holdownFooting"]);
const FRAME = new Set<string>([...BEAMS, ...POSTS]);
const ROWS: [string, (m: ModelMember) => boolean][] = [
  ["Roof and floor framing", (m) => AREAS.has(m.kind)],
  ["Beams, headers and ledgers", (m) => BEAMS.has(m.kind) || m.kind === "ledger"],
  ["Stairs", (m) => m.kind === "stair"],
  ["Posts and columns", (m) => POSTS.has(m.kind) || m.kind === "guardPost"],
  ["Walls", (m) => WALL.has(m.kind)],
  ["Lintels and framed openings", (m) => m.kind === "lintel" || m.kind === "cfsOpening"],
  ["Shear walls", (m) => m.kind === "shearWall"],
  ["Bracing", (m) => m.kind === "angleBrace"],
  ["Slabs on grade and crawl space", (m) => ON_GRADE.has(m.kind)],
  ["Footings", (m) => m.kind === "footing"],
  ["Footings under shear walls", (m) => m.kind === "holdownFooting"],
];

const Key = ({ fill, edge, children }: { fill: string; edge: string; children: string }) => (
  <span className="inline-flex items-center gap-1">
    <span style={{ display: "inline-block", width: 14, height: 7, background: fill, border: `0.75px solid ${edge}` }} />
    {children}
  </span>
);
const WallKey = () => (
  <span className="inline-flex gap-3">
    <Key fill={COL.wall} edge={COL.wallEdge}>
      stud wall
    </Key>
    <Key fill={COL.shearWall} edge={COL.shearWallEdge}>
      shear wall
    </Key>
  </span>
);

export function ModelSheet({ m, design }: { m: SheetMeta; design: ProjectDesign }) {
  const ft = footers(m);
  const model = buildModel3D(m.project, design);
  if (!model) return null;
  const { members } = model;
  const marks = (list: ModelMember[]) => [...new Set(list.map((x) => x.label))].join(", ");
  const stories = model.memberLevels.filter((l) => members.some((x) => x.levelId === l.id && x.kind === "wall"));
  const footings = members.filter((x) => FOUNDATION.has(x.kind));
  // the strip footing and the same footing checked under the shear walls are one piece of concrete: one label
  const base = (x: ModelMember) => x.physical[0];
  const same = (a: ModelMember, b: ModelMember) =>
    [0, 1].every((i) => Math.abs(base(a).a[i] - base(b).a[i]) < 0.5 && Math.abs(base(a).b[i] - base(b).b[i]) < 0.5);
  const under = (f: ModelMember) => footings.filter((h) => h.kind === "holdownFooting" && f !== h && same(f, h));
  const footingLabel = (f: ModelMember) =>
    f.kind === "holdownFooting" && footings.some((x) => x.kind === "footing" && same(x, f))
      ? undefined
      : `${[f, ...under(f)].map((x) => x.label).join(" / ")}: ${f.tag}`;
  const walls = members.some((x) => x.kind === "wall" || x.kind === "shearWall");
  let n = 0;
  return (
    <Sheet f={titleFields(m)} footerLeft={ft.left} footerCenter={ft.center} first={m.first} id="sheet-model">
      <SheetTitle title="3D structural model" subtitle={<>Members as placed on plan and designed in this package</>} />
      <Figure
        n={++n}
        title="Structure (isometric)"
        note={walls ? <WallKey /> : "Shaded by material: lumber, engineered wood, steel and concrete"}
      >
        <PhysicalFigure model={model} height={460} />
      </Figure>
      <SectionHead title="Members in the model" />
      <DataTable
        head={["Members", ...model.memberLevels.map((l) => l.name)]}
        small
        rows={ROWS.flatMap(([name, is]) =>
          members.some(is)
            ? [
                [
                  name,
                  ...model.memberLevels.map((l) => marks(members.filter((x) => x.levelId === l.id && is(x))) || "—"),
                ],
              ]
            : [],
        )}
      />
      {stories.map((l) => (
        <Figure key={l.id} n={++n} title={`${l.name}: bearing walls, shear walls, beams and posts`} note={<WallKey />}>
          <PhysicalFigure
            model={model}
            height={365}
            show={(x) => x.levelId === l.id && (WALL.has(x.kind) || FRAME.has(x.kind) || x.kind === "shearWall")}
            label={(x) => (WALL.has(x.kind) || x.kind === "shearWall" ? x.label : undefined)}
          />
        </Figure>
      ))}
      {footings.length ? (
        <Figure
          n={++n}
          title="Foundation"
          note="Mark and size of each footing; HF: the strip footing checked under its shear walls"
        >
          <PhysicalFigure model={model} height={360} show={(x) => FOUNDATION.has(x.kind)} label={footingLabel} />
        </Figure>
      ) : null}
      <TextRow>Openings, shear wall lengths and footing widths are drawn to scale. Sizes are in the schedules.</TextRow>
    </Sheet>
  );
}
