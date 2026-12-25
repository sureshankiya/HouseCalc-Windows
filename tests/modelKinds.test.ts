import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { newProject } from "@/engine/project/example";
import type { MemberSpec, Project } from "@/engine/project/schema";
import { analyseFrame, buildFrame } from "@/lib/frameModel";
import { drawPlan, planSheets } from "@/lib/framingPlans";

import { buildModel3D } from "@/lib/model3d";
import { checkModel } from "@/lib/modelCheck";
import { drawOn, type DrawSettings } from "@/lib/modelDraw";
import {
  DRAW_LABEL,
  DRAW_SHAPE,
  drawMember,
  lengthChecks,
  setLevelElevation,
  type DrawKind,
  type P2,
} from "@/lib/modelEdit";
import { follow, reconnect } from "@/lib/modelFollow";

const blank = (): Project => {
  const p: Project = { ...newProject(), members: [], lateral: undefined };
  return setLevelElevation(setLevelElevation(p, "L1", 0), "RF", 10);
};
const at = (levelId: string, z: number, offset = 0): DrawSettings => ({
  levelId,
  z,
  offset,
  height: 10,
  section: "",
  marks: "new",
});
const draw = (p: Project, kind: DrawKind, a: P2, b: P2 | undefined, o: DrawSettings) => {
  const r = drawOn(p, kind, [{ a, b }], o);
  return { p: follow(p, r.project).project, id: r.refs[0].id };
};
const fails = (p: Project) => {
  const d = designProject(p);
  return p.members.flatMap((m) => {
    const o = d.outcomes.get(m.id);
    return o?.error ? [`${m.mark}: ${o.error}`] : [];
  });
};

const PEN = { solid() {}, circle() {}, rect() {}, line() {}, pline() {}, text() {} };

describe("every member kind on the 3D model", () => {
  it.each(Object.keys(DRAW_LABEL) as DrawKind[])("draws a %s: shape, size tag, length and plan", (kind) => {
    const shape = DRAW_SHAPE[kind];
    const up = shape === "area" || /beam|header|ridge|ledger|guard/i.test(kind);
    const o = up ? at("RF", 10) : at("L1", 0);
    const b: P2 | undefined = shape === "point" ? undefined : shape === "line" ? [14, 3] : [14, 19];
    const { project, id } = drawMember(blank(), kind, up ? "RF" : "L1", [2, 3], b, o);
    const d = designProject(project);
    const m = buildModel3D(project, d)!.members.find((x) => x.id === id)!;
    expect(m.physical.length).toBeGreaterThan(0);
    for (const s of m.physical)
      expect([...s.a, ...s.b, s.w, s.d].every(Number.isFinite) && s.w > 0 && s.d > 0).toBe(true);
    expect(m.tag).toBeTruthy();
    // the design has the length of the drawing
    expect(lengthChecks(project)).toEqual([]);
    const sheets = planSheets(project, d).filter((s) => s.items.some((l) => l.m.id === id));
    expect(sheets.length).toBeGreaterThan(0);
    for (const s of sheets) expect(drawPlan(PEN, s, { x0: 0, y0: 0, x1: 24, y1: 18 })).toMatch(/1'-0"/);
  });

  it("carries a concrete floor slab over beams and columns down to the pads, cracked in the 3D frame", () => {
    let p = blank();
    const put = (...a: [DrawKind, P2, P2 | undefined, DrawSettings]) => {
      const r = draw(p, ...a);
      p = r.p;
      return r.id;
    };
    const slab = put("concreteSlab", [0, 0], [24, 16], { ...at("RF", 10), dir: "X" });
    const h = 6 / 12;
    const beams = [0, 12, 24].map((x) => put("concreteBeam", [x, 0], [x, 16], at("RF", 10, -h)));
    const posts = [0, 12, 24].flatMap((x) => [0, 16].map((y) => put("concreteColumn", [x, y], undefined, at("L1", 0))));
    for (const x of [0, 12, 24]) for (const y of [0, 16]) put("pad", [x, y], undefined, at("L1", 0));
    p = reconnect(p);
    expect(fails(p)).toEqual([]);
    const spec = (id: string) => p.members.find((m) => m.id === id)!;
    expect((spec(slab) as Extract<MemberSpec, { kind: "concreteSlab" }>).spans).toEqual([12, 12]);
    for (const b of beams) expect(spec(b).links.map((l) => l.sourceId)).toEqual([slab]);
    for (const c of posts) expect(spec(c).links).toHaveLength(1);
    const d = designProject(p);
    const f = analyseFrame(p, d);
    const mid = f.model.info.findIndex((i) => i.memberId === beams[1]);
    const c = f.model.info.findIndex((i) => i.memberId === posts[0]);
    const m = spec(beams[1]) as Extract<MemberSpec, { kind: "concreteBeam" }>;
    const k = spec(posts[0]) as Extract<MemberSpec, { kind: "concreteColumn" }>;
    expect(f.model.els[mid].Iz).toBeCloseTo((0.35 * m.b * m.h ** 3) / 12, 3);
    expect(f.model.els[c].Iz).toBeCloseTo((0.7 * k.b * k.h ** 3) / 12, 3);
    // everything the frame takes is what the members were designed for
    for (const r of f.compare.filter((x) => x.kind === "footing")) expect(r.frame / r.design).toBeCloseTo(1, 1);
  });

  it("hangs joists on a ledger on a CMU wall, and gives a lintel what the wall over it carries", () => {
    let p = blank();
    const put = (...a: [DrawKind, P2, P2 | undefined, DrawSettings]) => {
      const r = draw(p, ...a);
      p = r.p;
      return r.id;
    };
    const far = put("wall", [0, 12], [20, 12], at("L1", 0));
    const wall = put("cmuWall", [0, 0], [20, 0], at("L1", 0));
    const lintel = put("lintel", [6, 0], [10, 0], at("L1", 0));
    const ledger = put("ledger", [0, 0], [20, 0], at("RF", 9.5));
    const joists = put("joist", [0, 0], [20, 12], { ...at("RF", 9.5), dir: "Y" });
    p = reconnect(p);
    const links = (id: string) => p.members.find((m) => m.id === id)!.links;
    expect(links(ledger).map((l) => l.sourceId)).toEqual([joists]);
    expect(links(far).map((l) => l.sourceId)).toEqual([joists]);
    expect(links(wall).map((l) => l.sourceId)).toEqual([ledger]);
    const [l] = links(lintel);
    // over its whole length
    expect([l.sourceId, l.kind, l.x1, l.x2]).toEqual([ledger, "line", undefined, undefined]);
    // the wall is drawn around the opening
    const m = buildModel3D(p)!.members.find((x) => x.id === wall)!;
    expect(m.physical.filter((s) => s.mat === "masonry")).toHaveLength(3);
    expect(m.analytical.openings).toHaveLength(1);
  });

  it("puts nothing on a partition: what is over it bears on the walls, and it has its own check", () => {
    let p = blank();
    const put = (...a: [DrawKind, P2, P2 | undefined, DrawSettings]) => {
      const r = draw(p, ...a);
      p = r.p;
      return r.id;
    };
    const joists = put("joist", [0, 0], [20, 14], { ...at("RF", 10), dir: "Y" });
    put("slabOnGrade", [0, 0], [20, 14], at("L1", 0));
    const walls = [0, 14].map((y) => put("wall", [0, y], [20, y], at("L1", 0)));
    const part = put("partition", [0, 6], [20, 6], at("L1", 0));
    p = reconnect(p);
    const spec = (id: string) => p.members.find((m) => m.id === id)!;
    expect(spec(part).links).toEqual([]);
    expect((spec(joists) as Extract<MemberSpec, { kind: "joist" }>).spans).toEqual([14]);
    for (const w of walls) expect(spec(w).links).toHaveLength(1);
    const d = designProject(p);
    const r = d.outcomes.get(part)!.result!;
    expect(r.title).toBe("Non-bearing stud wall");
    // 5 psf on a stud at 16 in. o.c.: w l^2 / 8
    const w = r as Extract<typeof r, { kind: "wall" }>;
    const l = w.studLength;
    expect(w.typical.windPlf).toBeCloseTo((5 * 16) / 12, 6);
    const S = (1.5 * 3.5 ** 2) / 6;
    expect(w.typical.col.governing.fb).toBeCloseTo((((5 * 16) / 12) * l ** 2 * 12) / 8 / S, 1);
    expect(w.deflection.limit).toBeCloseTo((l * 12) / 240, 6);
    expect(buildFrame(p, d).objs.length).toBe(2);
    expect(checkModel(p, d).filter((f) => f.refs.some((q) => q.id === part) && f.kind === "Not supported")).toEqual([]);
  });
});
