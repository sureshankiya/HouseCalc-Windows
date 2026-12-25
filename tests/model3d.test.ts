import { describe, expect, it } from "vitest";
import { exampleProject } from "@/engine/project/example";
import { designProject } from "@/engine/project/design";
import { buildModel3D } from "@/lib/model3d";

describe("3D model from the lateral model", () => {
  it("places stories, wall lines, shear walls and the roof", () => {
    const p = exampleProject();
    const m = buildModel3D(p, designProject(p))!;
    expect(m.Lx).toBe(40);
    expect(m.levels.map((l) => l.z)).toEqual([0, 9]);
    expect(m.roof).toEqual({ ridge: "X", eave: 9, rise: 4 });
    const lnb = m.lines.find((l) => l.id === "LNB")!;
    expect([lnb.x0, lnb.y0, lnb.length]).toEqual([40, 0, 24]);
    const sw = m.shearWalls.find((w) => w.label === "1SW-2")!;
    expect([sw.dir, sw.x0, sw.y0, sw.length, sw.height]).toEqual(["X", 26, 0, 14, 9]);
    expect(m.shearWalls.every((w) => w.state === "PASS" || w.state === "FAIL" || w.state === "ERR")).toBe(true);
    expect(m.unplaced).toEqual([]);
  });

  it("frames the lateral model for the physical view: shear walls, the rest of each line, roof, footing", () => {
    const p = exampleProject();
    const m = buildModel3D(p, designProject(p))!;
    const f = m.framing;
    // every shear wall on its line, framed with studs, plates, panels, hold-downs and anchor bolts
    for (const w of m.shearWalls) {
      const x = f.find((q) => q.id === w.memberId)!;
      expect(x.physical.filter((q) => q.mat === "wood").length).toBeGreaterThan(5);
      expect(x.physical.filter((q) => q.mat === "steel").length).toBeGreaterThanOrEqual(4);
    }
    // the rest of the lines as stud walls; rafters, ceiling joists and the perimeter strip footing
    expect(f.some((q) => q.kind === "wall" && !q.label)).toBe(true);
    expect(f.map((q) => q.kind)).toEqual(expect.arrayContaining(["rafter", "ceilingJoist", "footing"]));
    // nothing here is analysed
    expect(m.members).toEqual([]);
  });

  it("is undefined without a lateral model", () => {
    expect(buildModel3D({ ...exampleProject(), lateral: undefined })).toBeUndefined();
  });
});

describe("3D model from members placed on plan (215 Paden Drive)", () => {
  it("places every member and keeps the plan location through save / open", async () => {
    const { padenDriveProject } = await import("@/engine/project/padenDrive");
    const { parseProject, serializeProject } = await import("@/engine/project/storage");
    const r = parseProject(serializeProject(padenDriveProject()));
    expect(r.ok).toBe(true);
    const p = (r as { project: ReturnType<typeof padenDriveProject> }).project;
    const m = buildModel3D(p, designProject(p))!;
    expect(m.members.map((x) => x.label)).toEqual(p.members.map((x) => x.mark));
    // physical: 2x10 @ 16 in. across 27 ft = 21 joists + 2 rim boards + subfloor;
    // trusses @ 24 in. = 14 × 7 pieces (2 top chords, bottom chord, 4 webs) + 2 roof sheathing planes
    const fj = m.members.find((x) => x.label === "FJ-1")!;
    expect(fj.physical).toHaveLength(24);
    expect(m.members.find((x) => x.label === "T-1")!.physical).toHaveLength(100);
    const post = m.members.find((x) => x.label === "P-1")!.physical[0];
    expect(post.a).toEqual([0.229, 0.229, 0]);
    expect(post.b[2]).toBe(8);
    expect(m.bounds.min[2]).toBeCloseTo(-2.25, 6); // pad bottom: 1 ft pedestal + 15 in. pad
    // analytical: the typical joist is one element with two supports, its loads and reactions
    const e = fj.analytical.element!;
    expect(e.typical).toBe(true);
    expect(e.supports).toHaveLength(2);
    expect(e.Mmax.some((v) => v > 0)).toBe(true);
    expect(e.loads.D?.length).toBeGreaterThan(0);
    expect(fj.analytical.supports).toHaveLength(2);
    expect(fj.analytical.reactions.length).toBeGreaterThan(0);
    // posts, girders and pads meet at shared nodes (merged within NODE_TOL)
    const b1 = m.members.find((x) => x.label === "B-1")!;
    const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.6;
    for (const [a, b] of b1.analytical.lines) {
      expect(m.nodes.some((n) => near(n.at, a))).toBe(true);
      expect(m.nodes.some((n) => near(n.at, b))).toBe(true);
    }
    expect(m.nodes.length).toBeLessThan(m.members.reduce((s, x) => s + 2 * x.analytical.lines.length, 0));
    expect(m.roof).toBeUndefined();
  });
});

describe("3D model of a house-wizard building", () => {
  it("places a large two-story house: walls stacked on the floor, roof on the plates, no double framing", async () => {
    const { DEFAULT_HOUSE, houseWizard, newProject } = await import("@/engine/project");
    const o = { ...DEFAULT_HOUSE, length: 120, width: 48, roof: "trusses" as const, floor: "ijoist" as const };
    const p = houseWizard(newProject("W"), o);
    const m = buildModel3D(p, designProject(p))!;
    const byLabel = (l: string) => m.members.find((x) => x.label === l)!;
    // every member with geometry is placed; diaphragms, transfers, connectors and uplift paths are not drawn
    expect(
      p.members.filter((x) => !x.plan).every((x) => ["diaphragm", "transfer", "connector", "uplift"].includes(x.kind)),
    ).toBe(true);
    const ij = p.members.find((x) => x.kind === "ijoist")!;
    const upper = p.members.find((x) => x.kind === "wall" && x.levelId === "L2")!;
    // second story bears on the subfloor: plate + I-joist depth + 3/4 in.
    const depth = parseFloat((ij as { depth: string }).depth.replace("-7/8", ".875").replace("-1/2", ".5"));
    expect(upper.plan!.z).toBeCloseTo(o.plate + (depth + 0.75) / 12, 2);
    expect(ij.plan!.z).toBeCloseTo(o.plate + depth / 12, 2);
    const truss = p.members.find((x) => x.kind === "woodTruss")!;
    expect(truss.plan!.z).toBeCloseTo(upper.plan!.z + o.plate, 2);
    // a shear wall in a bearing wall: end posts and its panel only
    const front = m.members.find((x) => x.kind === "shearWall" && x.levelId === "L1")!;
    expect(front.physical.filter((q) => q.mat !== "steel").length).toBeLessThan(8);
    // with its hold-downs and sill anchor bolts
    expect(front.physical.some((q) => q.mat === "steel")).toBe(true);
    // a header member in the opening: the wall does not draw its own header as well
    const wall = byLabel(m.members.find((x) => x.kind === "wall")!.label);
    const lintels = wall.physical.filter((s) => s.a[2] === s.b[2] && s.d > 0.5 && s.mat === "wood");
    expect(lintels).toHaveLength(0);
    expect(m.memberLevels.map((l) => l.id)).toEqual(["L1", "L2", "RF"]);
    expect(m.nodes.length).toBeGreaterThan(100);
  });
});

describe("3D model: hip roof, steel, masonry, retaining wall, drawing aids, tables", async () => {
  const { DEFAULT_HOUSE, houseWizard, newProject } = await import("@/engine/project");
  const { newMemberSpec, newId } = await import("@/engine/project/templates");
  const { modelTables } = await import("@/lib/modelTables");
  type Spec = import("@/engine/project/schema").MemberSpec;
  let p = houseWizard(newProject("D"), {
    ...DEFAULT_HOUSE,
    length: 48,
    width: 32,
    stories: 1,
    roof: "rafters",
    pitch: 6,
    opening: 10,
  });
  p = {
    ...p,
    members: p.members.map((m) =>
      m.kind === "rafter" && m.plan ? { ...m, plan: { ...m.plan, roof: "hip" as const } } : m,
    ),
  };
  const add = (kind: Parameters<typeof newMemberSpec>[1], mark: string, patch: Record<string, unknown>) =>
    p.members.push({ ...newMemberSpec(p, kind, "S1", "L1"), id: newId("t"), mark, ...patch } as Spec);
  add("steelColumn", "SC-1", { shape: "HSS4x4x1/4", height: 8.3, plan: { x1: 10, y1: -12, z: 0 } });
  add("steelBeam", "SB-1", { shape: "W8x18", spans: [28], plan: { x1: 10, y1: -12, x2: 38, y2: -12, z: 9 } });
  add("retainingWall", "RW-1", { plan: { x1: -6, y1: 42, x2: 54, y2: 42, z: -1 } });
  add("cmuWall", "MW-1", { L: 20, plan: { x1: 58, y1: 0, x2: 58, y2: 20, z: 0 } });
  add("wall", "W-9", { length: 8.485, plan: { x1: 60, y1: 30, x2: 66, y2: 36, z: 0 } });
  const m = buildModel3D(p, designProject(p))!;
  const get = (l: string) => m.members.find((x) => x.label === l)!;

  it("frames a hip roof: commons, jacks, four hips, ridge and sheathing in four planes", () => {
    const r = m.members.find((x) => x.kind === "rafter")!;
    const plane = ({ pts: [a, b, c] }: (typeof r.panels)[number]) => {
      const [u, v] = [b, c].map((q) => q.map((x, i) => x - a[i]));
      const [nx, ny, nz] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      return `${(nx / nz).toFixed(3)}, ${(ny / nz).toFixed(3)}`;
    };
    expect(new Set(r.panels.map(plane)).size).toBe(4);
    const hips = r.physical.filter((s) => Math.abs(s.b[0] - s.a[0]) > 0.1 && Math.abs(s.b[1] - s.a[1]) > 0.1);
    expect(hips).toHaveLength(4);
    // ridge from 16 ft to 32 ft along the 48 ft length (half the 32 ft span in from each end)
    // the ridge: deeper than the jacks on the same line at the hip ends
    const ridge = r.physical
      .filter((s) => Math.abs(s.a[1] - 16) < 0.01 && Math.abs(s.b[1] - 16) < 0.01)
      .sort((a, b) => b.d - a.d)[0];
    expect(Math.min(ridge.a[0], ridge.b[0])).toBeCloseTo(16, 6);
    expect(Math.max(ridge.a[0], ridge.b[0])).toBeCloseTo(32, 6);
    expect(r.tag).toMatch(/@ 24" o\.c\./);
  });

  it("draws steel as plates of the section and keeps its diagram", () => {
    expect(get("SB-1").physical).toHaveLength(3); // W: two flanges + web
    expect(get("SC-1").physical).toHaveLength(4); // HSS: four walls
    expect(get("SB-1").tag).toBe("W8x18");
    // self-weight only: wL²/8 = 18 plf × 28² / 8 = 1,764 lb-ft (unfactored) — the diagram is in lb-ft, not kip-ft
    const M = Math.max(...get("SB-1").analytical.element!.Mmax.map(Math.abs));
    expect(M).toBeGreaterThan(1500);
    expect(M).toBeLessThan(3000);
  });

  it("draws the retaining wall footing toe + stem + heel wide, soil side on the left, fixed at the base", () => {
    const rw = get("RW-1");
    const spec = p.members.find((x) => x.mark === "RW-1")! as Extract<Spec, { kind: "retainingWall" }>;
    const ftg = rw.physical.find((s) => s.mat === "concrete" && s.a[2] < -1)!;
    expect(ftg.w).toBeCloseTo(spec.footing.toe + spec.stem.t / 12 + spec.footing.heel, 6);
    expect(ftg.a[1]).toBeGreaterThan(42 - 1e-9); // heel toward +Y (left of the +X line)
    expect(rw.analytical.supports[0].kind).toBe("fixed");
    expect(get("MW-1").physical[0].mat).toBe("masonry");
  });

  it("frames an angled wall along its line", () => {
    const studs = get("W-9").physical.filter((s) => s.b[2] - s.a[2] > 5);
    expect(studs.length).toBeGreaterThan(4);
    expect(studs[0].yaw).toBeCloseTo(Math.PI / 4, 6);
  });

  it("derives grids and level datums, and tabulates members, nodes and reactions", () => {
    expect(m.grids.filter((g) => /^\d+$/.test(g.name)).length).toBeGreaterThan(1);
    expect(m.grids.filter((g) => /^[A-Z]$/.test(g.name)).length).toBeGreaterThan(1);
    expect(m.datums.map(({ name, z }) => ({ name, z }))).toEqual([
      { name: "First floor", z: 0 },
      { name: "Roof", z: 9 },
    ]);
    const t = modelTables(m);
    expect(t.members.rows).toHaveLength(m.members.length);
    expect(t.nodes.rows).toHaveLength(m.nodes.length);
    expect(t.reactions.rows.length).toBe(m.members.reduce((s, x) => s + x.analytical.reactions.length, 0));
    expect(t.members.rows.find((r) => r[0] === "SB-1")![3]).toBe("W8x18");
  });

  it("draws a typical member at each further plan location, one table row, and the drawing's own grids", () => {
    const q = structuredClone(p);
    const sc = q.members.find((x) => x.mark === "SC-1")!;
    sc.plan = {
      ...sc.plan!,
      also: [
        { x1: 20, y1: -12 },
        { x1: 30, y1: -12, z: 1 },
      ],
    };
    q.grids = [
      { name: "A", x1: 0, y1: -20, x2: 0, y2: 40 },
      { name: "1", x1: -10, y1: 0, x2: 60, y2: 0 },
    ];
    const mq = buildModel3D(q, designProject(q))!;
    const cols = mq.members.filter((x) => x.label === "SC-1");
    expect(cols).toHaveLength(3);
    expect(new Set(cols.map((c) => c.id)).size).toBe(1);
    expect(cols.map((c) => Math.round(c.at[0]))).toEqual([10, 20, 30]);
    expect(Math.min(...cols[2].physical.map((st) => Math.min(st.a[2], st.b[2])))).toBeCloseTo(1, 1);
    const t = modelTables(mq);
    expect(t.members.rows.filter((r) => String(r[0]).startsWith("SC-1"))).toEqual([
      expect.arrayContaining(["SC-1 (×3)"]),
    ]);
    expect(mq.grids.map((g) => g.name)).toEqual(["A", "1"]);
  });
});
