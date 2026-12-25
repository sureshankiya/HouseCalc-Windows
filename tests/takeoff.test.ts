import { describe, expect, it } from "vitest";
import { designProject } from "@/engine/project/design";
import { buildModel3D } from "@/lib/model3d";
import { materialList, materialTable, nominalSize } from "@/lib/takeoff";
import { instances } from "@/lib/loadPath";
import { csv } from "@/lib/modelTables";
import { twoStoryHouseProject } from "@/lib/twoStoryHouse";

const p = twoStoryHouseProject();
const design = designProject(p);
const model = buildModel3D(p, design)!;
const { rows, short } = materialList(p, model, design);
const by = (item: string) => rows.filter((r) => r.item === item);
const sum = (item: string) => by(item).reduce((v, r) => v + r.qty, 0);

describe("material list from the 3D model", () => {
  it("names sawn sizes from their dressed sides", () => {
    expect(nominalSize(1.5, 5.5)).toBe("2x6");
    expect(nominalSize(9.25, 1.5)).toBe("2x10");
    expect(nominalSize(5.5, 7.5)).toBe("6x8");
    expect(nominalSize(3.5, 9.25)).toBe("4x10");
    expect(nominalSize(1.5, 7.5)).toBe("2x8"); // ridge board drawn 2 in. deeper than 2x6 rafters
  });

  it("measures rafters from the ridge to the end of the eave overhang", () => {
    const r = p.members.find((m) => m.kind === "rafter")!;
    if (r.kind !== "rafter") throw new Error();
    const run = (r.plan!.dir === "X" ? r.plan!.x2! - r.plan!.x1 : r.plan!.y2! - r.plan!.y1) / 2;
    const ft = (run + r.overhang) * Math.hypot(1, r.plan!.rise! / run);
    const row = rows.find((x) => x.item === `${r.size} ${r.species} ${r.grade}` && x.marks.includes(r.mark))!;
    expect(r.overhang).toBeGreaterThan(0);
    expect(row.feet / row.pieces).toBeCloseTo(ft, 2);
    expect(row.qty).toBeCloseTo((row.feet * 2 * 8) / 12, 1);
    // the underside at the plate stays where it was
    expect(instances(p, design).find((i) => i.m.id === r.id)!.bottom).toBeCloseTo(
      instances({ ...p, members: [{ ...r, overhang: 0 }] }, design)[0].bottom,
      6,
    );
  });

  it("counts wall panels once: shear walls take their part of the wall they stand in", () => {
    const walls = model.members.filter((m) => m.kind === "wall");
    const gross = walls.reduce((v, m) => {
      const s = m.physical.find((x) => x.mat === "sheathing");
      return v + (s ? Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) * s.d : 0);
    }, 0);
    const open = walls
      .filter((m) => m.physical.some((x) => x.mat === "sheathing"))
      .flatMap((m) => m.analytical.openings ?? [])
      .reduce((v, [a, b, c]) => v + Math.hypot(b[0] - a[0], b[1] - a[1]) * (c[2] - b[2]), 0);
    const shear = rows.filter((r) => r.item.startsWith("Shear wall:")).reduce((v, r) => v + r.qty, 0);
    expect(shear).toBeGreaterThan(0);
    expect(sum("Wall sheathing") + shear).toBeCloseTo(gross - open, 0);
  });

  it("concrete in cubic yards, a strip checked twice counted once; bars and steel by weight", () => {
    const cf = p.members.reduce((v, m) => {
      if (m.kind !== "footing" || !m.plan) return v;
      const at = [m.plan, ...(m.plan.also ?? [])];
      const one = (q: { x1: number; y1: number; x2?: number; y2?: number }) =>
        m.type === "pad"
          ? m.B * (m.L ?? m.B) * (m.h / 12) + (m.pier ? ((m.c1 * (m.c2 ?? m.c1)) / 144) * (m.pier.height / 12) : 0)
          : Math.hypot((q.x2 ?? q.x1) - q.x1, (q.y2 ?? q.y1) - q.y1) *
            (m.B * (m.h / 12) + (m.stem ? (m.stem.width * m.stem.height) / 144 : 0));
      return v + at.reduce((s, q) => s + one(q), 0);
    }, 0);
    expect(p.members.some((m) => m.kind === "holdownFooting" && m.plan)).toBe(true);
    expect(sum("Footings")).toBeCloseTo(cf / 27, 2);
    const w = by("W14x38")[0];
    expect(w.qty).toBeCloseTo(38 * w.feet, 6);
    const b = by("#5 bar")[0];
    expect(b.qty / b.feet).toBeCloseTo(1.043, 2); // ASTM A615 nominal weight
  });

  it("leaves out existing members, and exports", () => {
    const q = {
      ...p,
      members: p.members.map((m) => (m.kind === "steelBeam" ? { ...m, status: "existing" as const } : m)),
    };
    expect(materialList(q, model, design).rows.some((r) => r.group === "Structural steel")).toBe(false);
    expect(short).toEqual([]);
    const t = materialTable(rows);
    expect(csv(t.head, t.rows).split("\r\n")).toHaveLength(rows.length + 1);
  });
});
