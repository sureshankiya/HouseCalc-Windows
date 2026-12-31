/**
 * What the sample houses are drawn with: the tools of the 3D model (modelDraw), with values over the template's,
 * and the wall runs of a story with their openings, headers and shear walls.
 */

import { minKings } from "@/engine/members/wall";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { newId, newMemberSpec } from "@/engine/project/templates";
import { drawOn, type Target } from "./modelDraw";
import { levelRows, type DrawKind, type LevelRow } from "./modelEdit";

type Kind = MemberSpec["kind"];
export type Of<K extends Kind> = Extract<MemberSpec, { kind: K }>;
export type Seg = [x1: number, y1: number, x2: number, y2: number];
interface Opening {
  type: "door" | "window";
  /** left edge from the start of the wall and width, ft */
  x: number;
  w: number;
  head: number;
  sill?: number;
}
interface Shear {
  from: number;
  b: number;
  /** panel edge nailing, in o.c. */
  nail: number;
  holdown: string;
}
/** a stretch of a wall line of one story, with its openings and its shear walls */
export interface WallRun {
  name: string;
  at: Seg;
  type: "exterior bearing" | "exterior" | "interior bearing" | "interior";
  line?: string;
  openings: Opening[];
  shear: Shear[];
}

export const IN = 1 / 12;
export const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const door = (x: number, w: number, head = 6.875): Opening => ({ type: "door", x, w, head });
export const window = (x: number, w: number): Opening => ({ type: "window", x, w, head: 6.875, sill: 3 });
export const sw = (from: number, b: number, nail: number, holdown: string): Shear => ({ from, b, nail, holdown });
export const run = (
  name: string,
  at: Seg,
  type: WallRun["type"],
  line: string | undefined,
  openings: Opening[],
  shear: Shear[],
): WallRun => ({ name, at, type, line, openings, shear });

export const target = ([a, b, c, d]: Seg): Target => ({ a: [a, b], b: [c, d] });
/** a stretch of a wall, on plan */
const part = ([x1, y1, x2]: Seg, from: number, length: number): Seg =>
  x1 === x2 ? [x1, r3(y1 + from), x1, r3(y1 + from + length)] : [r3(x1 + from), y1, r3(x1 + from + length), y1];
export const sawn = (size: string, plies = 1) => ({
  kind: "sawn" as const,
  species: "DF-L" as const,
  grade: "No.2" as const,
  size,
  plies,
});
export const lvl = (plies: number, d: number) => ({
  kind: "scl" as const,
  product: "LVL 2.0E" as const,
  plies,
  plyWidth: 1.75,
  d,
});
/** #5 bars of a strip footing, top and bottom */
export const bars5 = (n: number) => ({ size: "#5", top: n, bottom: n });

export const patched = (p: Project, id: string, patch: Partial<MemberSpec>): Project => ({
  ...p,
  members: p.members.map((m) => (m.id === id ? ({ ...m, ...patch } as MemberSpec) : m)),
});

/** a project being drawn */
export class Sketch {
  levels: LevelRow[];
  constructor(public p: Project) {
    this.levels = levelRows(p);
  }

  /** draw a kind at places on a level (one mark for all of one size), with values over the template's */
  draw<K extends Kind>(
    kind: DrawKind,
    level: number,
    at: Target[],
    description: string,
    patch: Partial<Of<K>> = {},
    /** `z`: another work plane than the level's, ft (a crawl space, a yard); the walls and posts end at the same top */
    o: { offset?: number; dir?: "X" | "Y"; roof?: "hip" | "shed"; z?: number } = {},
  ): string {
    const { z: datum, height: story, id: levelId } = this.levels[level];
    const z = o.z ?? datum;
    const height = r3(datum + story - z);
    const r = drawOn(this.p, kind, at, { levelId, section: "", marks: "typical", ...o, z, height });
    const { id } = r.refs[0];
    this.p = patched(r.project, id, { description, ...patch } as Partial<MemberSpec>);
    return id;
  }

  /** a member that is not on the model: connections, diaphragms, checks of a drawn member */
  add<K extends Kind>(
    kind: Parameters<typeof newMemberSpec>[1],
    level: number,
    description: string,
    patch: Partial<Of<K>>,
  ): string {
    const { id: levelId, structureId } = this.levels[level];
    const m = {
      ...newMemberSpec(this.p, kind, structureId, levelId),
      id: newId("m"),
      description,
      ...patch,
    } as MemberSpec;
    this.p = { ...this.p, members: [...this.p.members, m] };
    return m.id;
  }

  /** a bearing wall and the headers over its openings; `plate`: its height, ft */
  wall(
    w: WallRun,
    level: number,
    story: string,
    o: {
      plate: number;
      size: string;
      header: (width: number) => Of<"beam">["material"];
      roof?: boolean;
      offset?: number;
    },
  ): string {
    const ext = w.type.startsWith("exterior");
    const id = this.draw<"wall">(
      "wall",
      level,
      [target(w.at)],
      `${w.name}, ${w.type} wall, ${story}`,
      {
        size: o.size,
        grade: "No.2",
        self: { assemblyId: ext ? "WD1" : "WD2" },
        wind: ext ? { mode: "computed", zone: 4 } : { mode: "none" },
        openings: w.openings.map((q, i) => ({
          label: `${q.type === "door" ? "D" : "W"}${i + 1}`,
          type: q.type,
          x1: q.x,
          x2: r3(q.x + q.w),
          head: q.head,
          sill: q.sill,
          kings: minKings(q.w) ?? 5,
        })),
      },
      { offset: o.offset },
    );
    for (const q of w.openings)
      this.draw<"beam">(
        "header",
        level,
        [target(part(w.at, q.x, q.w))],
        `${w.name} wall, ${q.w} ft ${q.type} header, ${story}`,
        { material: o.header(q.w), deflection: { preset: o.roof ? "roof-nonplaster" : "floor" } },
        { offset: r3((o.offset ?? 0) + o.plate - 3 * IN) },
      );
    return id;
  }

  /**
   * the shear walls in a wall; `ground`: anchored to concrete, else nailed to the floor framing (T- designed);
   * `under`: thickness of the concrete wall under the floor, in, where the holdown anchors run down into it
   */
  shear(w: WallRun, level: number, story: string, ground: boolean, under?: number): string[] {
    return w.shear.map((g) => {
      const id = this.draw<"shearWall">(
        "shearWall",
        level,
        [target(part(w.at, g.from, g.b))],
        `${w.name} shear wall on line ${w.line}, ${story}`,
        {
          sides: [{ key: "SI-15/32-8d", spacing: g.nail }],
          stud: { species: "DF-L", grade: "No.2", size: "2x6", spacing: 16 },
          // HDU11 needs a post 5-1/2 in. thick along the screws: (4) 2x6
          endPost: { size: "2x6", plies: g.holdown === "HDU11" ? 4 : 2, holeDia: 0.75 },
          sillSize: "2x6",
          sillSpecies: "DF-L",
          self: { assemblyId: w.type.startsWith("exterior") ? "WD1" : "WD2" },
          holdownId: this.hardware(g.holdown),
          holdownAnchor: under
            ? {
                d: this.p.hardware.find((h) => h.id === this.hardware(g.holdown))!.anchorDia ?? 0.625,
                steel: "ASTM F1554 Grade 105",
                hef: 24,
                edges: [under / 2, under / 2, 6, 30],
                plate: 3,
                cracked: true,
                omega: true,
                reinf: { bar: "#5", n: 2, s: 3, clrTop: 2 },
              }
            : undefined,
          sill: ground
            ? { type: "cast-in", d: 0.625, spacing: 24, embed: 7, edge: 2.75 }
            : { type: "framing", d: 0.625, spacing: 48, embed: 7, edge: 1.75 },
        },
      );
      if (!ground)
        this.add<"transfer">(
          "transfer",
          level,
          `${w.name} shear wall on line ${w.line}: sole plate to the floor framing`,
          {
            interface: "sole-plate",
            source: { kind: "wall", id },
            connector: {
              type: "nails",
              nail: "16d-common",
              ts: 1.5,
              tm: 1.5,
              species: "DF-L",
              toenail: false,
              rows: 1,
            },
            spacing: 4,
          },
        );
      return id;
    });
  }

  hardware(model: string): string {
    return this.p.hardware.find((h) => h.model.startsWith(model))!.id;
  }
}
