/**
 * 3D shapes of the members beside the wood frame: reinforced concrete with its bars, cold-formed studs and
 * purlins, steel roof trusses, ledgers, lintels, guard posts, rod and angle bracing, crawl space.
 * Same conventions as buildMember in model3d.ts, which calls this first.
 */
import { angleShape, steelShape } from "@/engine/data/steel";
import { ssmaGeometry } from "@/engine/design/cfs";
import { buildSteelTruss } from "@/engine/members/steelTruss";
import type { MemberSpec } from "@/engine/project/schema";
import {
  add,
  analysisOf,
  areaBox,
  barDia,
  dressed,
  elementResult,
  emptyAnalytical,
  IN,
  MAX_PARTS,
  mul,
  type Built,
  type Mat,
  type PlanContext,
  type Stick,
  type Vec,
} from "./model3d";

import { flightOn, stairPieces, stringersOf } from "./stairs";

type Rx = { x: number; maxDown: number; maxDownCombo: string }[];

/** the solid parts of a wall len x H around its openings, as [s0, s1, z0, z1] */
export function wallParts(
  len: number,
  H: number,
  voids: { s0: number; s1: number; z0: number; z1: number }[],
): [number, number, number, number][] {
  const cuts = [...new Set([0, len, ...voids.flatMap((v) => [v.s0, v.s1])])]
    .filter((s) => s >= 0 && s <= len)
    .sort((a, b) => a - b);
  return cuts.slice(1).flatMap((s1, i) => {
    const s0 = cuts[i];
    let z = 0;
    const out: [number, number, number, number][] = [];
    for (const v of voids.filter((q) => q.s0 < s1 - 1e-6 && q.s1 > s0 + 1e-6).sort((a, b) => a.z0 - b.z0)) {
      if (v.z0 > z + 1e-6) out.push([s0, s1, z, v.z0]);
      z = Math.max(z, v.z1);
    }
    if (z < H - 1e-6) out.push([s0, s1, z, H]);
    return out;
  });
}

/** the openings of lintels and framed openings that lie in the wall from a, len ft along u, base z */
export function voidsIn(ctx: PlanContext, a: [number, number], u: [number, number], len: number, z: number, H: number) {
  return (ctx.voids ?? []).flatMap((v) => {
    const on = (p: [number, number]) => {
      const d = [p[0] - a[0], p[1] - a[1]];
      return { off: Math.abs(d[0] * u[1] - d[1] * u[0]), s: d[0] * u[0] + d[1] * u[1] };
    };
    const [p, q] = [on(v.a), on(v.b)];
    const [s0, s1] = [Math.max(0, Math.min(p.s, q.s)), Math.min(len, Math.max(p.s, q.s))];
    const [z0, z1] = [Math.max(0, (v.z0 ?? z) - z), Math.min(H, v.z1 - z)];
    return p.off < 0.75 && q.off < 0.75 && s1 - s0 > 0.1 && z1 - z0 > 0.1 && v.z1 < z + H + 0.1
      ? [{ s0, s1, z0, z1 }]
      : [];
  });
}

/** the opening a lintel or a cold-formed opening makes in its wall; z0 open: down to the base of the wall */
export function voidOf(m: MemberSpec): NonNullable<PlanContext["voids"]>[number] | undefined {
  const pl = m.plan;
  if (!pl || pl.x2 === undefined) return undefined;
  const a: [number, number] = [pl.x1, pl.y1];
  const b: [number, number] = [pl.x2, pl.y2 ?? pl.y1];
  if (m.kind === "lintel") {
    const z1 = pl.z - m.h * IN;
    return { a, b, z0: m.openingHeight ? z1 - m.openingHeight : undefined, z1 };
  }
  return m.kind === "cfsOpening" ? { a, b, z0: pl.z + m.sillHeight, z1: pl.z + m.headHeight } : undefined;
}

export function buildOther(m: MemberSpec, result: unknown, ctx: PlanContext): Built | undefined {
  const pl = m.plan!;
  const { x1, y1, z } = pl;
  const x2 = pl.x2 ?? x1;
  const y2 = pl.y2 ?? y1;
  const an = emptyAnalytical();
  const physical: Stick[] = [];
  const push = (a: Vec, b: Vec, w: number, d: number, mat: Mat, yaw?: number) => {
    if (physical.length < MAX_PARTS) physical.push({ a, b, w, d, mat, ...(yaw === undefined ? {} : { yaw }) });
  };
  const rod = (a: Vec, b: Vec, d: number, mat: Mat = "rebar", yaw?: number) => push(a, b, d, d, mat, yaw);
  const rx = (result as { reactions?: Rx } | undefined)?.reactions ?? [];
  const built = (): Built => ({ physical, analytical: an });
  const len = Math.hypot(x2 - x1, y2 - y1);
  const u: [number, number] = len > 0 ? [(x2 - x1) / len, (y2 - y1) / len] : [1, 0];
  const n: [number, number] = [-u[1], u[0]];
  const yaw = Math.atan2(u[1], u[0]);
  /** s along the line, off to its left, elevation */
  const at = (s: number, zz: number, off = 0): Vec => [x1 + u[0] * s + n[0] * off, y1 + u[1] * s + n[1] * off, zz];

  switch (m.kind) {
    case "concreteColumn": {
      const [b, h, top] = [m.b * IN, m.h * IN, z + m.height];
      push([x1, y1, z], [x1, y1, top], b, h, "concrete");
      const db = barDia(m.bars.size) * IN;
      const dt = barDia(m.ties.size) * IN;
      const [ox, oy] = [b / 2 - m.cover * IN - dt - db / 2, h / 2 - m.cover * IN - dt - db / 2];
      for (let i = 0; i < m.bars.nb; i++)
        for (let j = 0; j < m.bars.nh; j++) {
          if (i > 0 && i < m.bars.nb - 1 && j > 0 && j < m.bars.nh - 1) continue;
          const [x, y] = [x1 - ox + (2 * ox * i) / (m.bars.nb - 1), y1 - oy + (2 * oy * j) / (m.bars.nh - 1)];
          rod([x, y, z], [x, y, top], db);
        }
      const [tx, ty] = [ox + (db + dt) / 2, oy + (db + dt) / 2];
      for (let zz = z + 3 * IN; zz < top; zz += m.ties.spacing * IN)
        for (const [p, q] of [
          [
            [-tx, -ty],
            [tx, -ty],
          ],
          [
            [tx, -ty],
            [tx, ty],
          ],
          [
            [tx, ty],
            [-tx, ty],
          ],
          [
            [-tx, ty],
            [-tx, -ty],
          ],
        ])
          rod([x1 + p[0], y1 + p[1], zz], [x1 + q[0], y1 + q[1], zz], dt);
      an.lines.push([
        [x1, y1, z],
        [x1, y1, top],
      ]);
      an.supports.push({ at: [x1, y1, z], kind: "pin" });
      an.releases.push([x1, y1, top]);
      if (rx[0]) an.reactions.push({ at: [x1, y1, z], value: rx[0].maxDown, unit: "lb", combo: rx[0].maxDownCombo });
      return built();
    }
    case "concreteBeam": {
      if (len < 0.1) return undefined;
      const [b, h] = [m.b * IN, m.h * IN];
      const zc = z - h / 2;
      push(at(0, zc), at(len, zc), b, h, "concrete");
      const ds = barDia(m.stirrup.size) * IN;
      const row = (bars: { size: string; count: number }, top: boolean) => {
        const db = barDia(bars.size) * IN;
        const in_ = m.cover * IN + ds + db / 2;
        const zz = top ? z - in_ : z - h + in_;
        for (let i = 0; i < bars.count; i++)
          rod(
            at(2 * IN, zz, -(b / 2 - in_) + ((b - 2 * in_) * i) / (bars.count - 1)),
            at(len - 2 * IN, zz, -(b / 2 - in_) + ((b - 2 * in_) * i) / (bars.count - 1)),
            db,
          );
      };
      row(m.bottom, false);
      row(m.top, true);
      const total = analysisOf(result)?.analysis.totalLength ?? len;
      const s0 = pl.s0 ?? (len - total) / 2;
      const r = result as { supports?: number[]; endZone?: number } | undefined;
      const sup = (r?.supports ?? [0, total]).map((s) => s0 + s);
      const zone = (r?.endZone ?? total / 4) + (m.support / 2) * IN;
      const [w2, zt, zb] = [b / 2 - m.cover * IN - ds / 2, z - m.cover * IN - ds / 2, z - h + m.cover * IN + ds / 2];
      for (let s = 2 * IN; s < len - 1 * IN;) {
        for (const [p, q] of [
          [
            [-w2, zb],
            [w2, zb],
          ],
          [
            [w2, zb],
            [w2, zt],
          ],
          [
            [w2, zt],
            [-w2, zt],
          ],
          [
            [-w2, zt],
            [-w2, zb],
          ],
        ])
          rod(at(s, p[1], p[0]), at(s, q[1], q[0]), ds, "rebar", yaw);
        s += (sup.some((v) => Math.abs(v - s) < zone) ? m.stirrup.end : m.stirrup.rest) * IN;
      }
      lineElement(an, result, at(s0, zc), at(s0 + total, zc), [u[0], u[1], 0], rx, sup, s0);
      return built();
    }
    case "concreteSlab":
    case "slabOnGrade": {
      const box = areaBox(pl, [x1, y1], [x2, y2]);
      const [[s0, s1], [c0, c1]] = [box.s, box.c];
      const h = m.h * IN;
      const P3 = (s: number, c: number, zz: number): Vec => [...box.at(s, c), zz];
      const cm = (c0 + c1) / 2;
      push(P3(s0, cm, z - h / 2), P3(s1, cm, z - h / 2), c1 - c0, h, "concrete");
      const edge = 2 * IN;
      /** bars along the span (or across it) at height zz, over [from, to] */
      const mat = (size: string, spacing: number, zz: number, across: boolean, from: number, to: number) => {
        const d = barDia(size) * IN;
        const [lo, hi] = across ? [s0, s1] : [c0, c1];
        for (let v = lo + edge; v < hi - 0.01; v += spacing * IN)
          if (across) rod(P3(v, c0 + edge, zz), P3(v, c1 - edge, zz), d);
          else rod(P3(from, v, zz), P3(to, v, zz), d);
      };
      if (m.kind === "slabOnGrade") {
        mat(m.bars.size, m.bars.spacing, z - h / 2, false, s0 + edge, s1 - edge);
        mat(m.bars.size, m.bars.spacing, z - h / 2, true, 0, 0);
        an.surfaces.push([P3(s0, c0, z), P3(s1, c0, z), P3(s1, c1, z), P3(s0, c1, z)]);
        an.supports.push({ at: P3((s0 + s1) / 2, cm, z - h), kind: "line" });
        return built();
      }
      const zb = z - h + m.cover * IN + (barDia(m.bottom.size) * IN) / 2;
      const zt = z - m.cover * IN - (barDia(m.top.size) * IN) / 2;
      mat(m.bottom.size, m.bottom.spacing, zb, false, s0 + edge, s1 - edge);
      mat(m.temp.size, m.temp.spacing, zb + ((barDia(m.bottom.size) + barDia(m.temp.size)) * IN) / 2, true, 0, 0);
      const ana = analysisOf(result);
      const total = ana?.analysis.totalLength ?? s1 - s0;
      const a = (s0 + s1 - total) / 2;
      const spans = m.spans;
      // top bars over each support, 0.30 of the clear span each way as scheduled
      (ana?.analysis.supports ?? [0, total]).forEach((s, i) => {
        const l = 0.3 * Math.max(spans[i - 1] ?? 0, spans[i] ?? 0);
        mat(m.top.size, m.top.spacing, zt, false, Math.max(s0 + edge, a + s - l), Math.min(s1 - edge, a + s + l));
      });
      an.surfaces.push([P3(s0, c0, z), P3(s1, c0, z), P3(s1, c1, z), P3(s0, c1, z)]);
      const line = (s: number) => P3(s, cm, z - h / 2);
      lineElement(an, result, line(a), line(a + total), [...box.u, 0], rx, undefined, 0, true);
      return built();
    }
    case "cfsWall": {
      if (len < 0.1) return undefined;
      const g = section(() => ssmaGeometry(m.designation, m.lip)) ?? { D: 3.625, B: 1.625, t: 0.0566 };
      const H = m.height + (m.cantilever?.length ?? 0);
      const [D, B, t] = [g.D * IN, g.B * IN, Math.max(g.t * IN, 0.012)];
      const voids = voidsIn(ctx, [x1, y1], u, len, z, H);
      // tracks: web flat, legs on both faces
      for (const [zz, s] of [
        [z, 1],
        [z + H, -1],
      ])
        for (const [a, b] of s > 0
          ? wallParts(len, H, voids).flatMap((q) => (q[2] < 0.01 ? [[q[0], q[1]]] : []))
          : [[0, len]]) {
          push(at(a, zz + (s * t) / 2), at(b, zz + (s * t) / 2), D + 2 * t, t, "steel");
          for (const f of [1, -1])
            push(
              at(a, zz + s * 0.052, f * (D / 2 + t / 2)),
              at(b, zz + s * 0.052, f * (D / 2 + t / 2)),
              t,
              0.104,
              "steel",
            );
        }
      const stud = (s: number, za: number, zb: number, side = 1) => {
        push(at(s - (side * (B - t)) / 2, za), at(s - (side * (B - t)) / 2, zb), t, D, "steel", yaw);
        for (const f of [1, -1])
          push(at(s, za, f * (D / 2 - t / 2)), at(s, zb, f * (D / 2 - t / 2)), B, t, "steel", yaw);
      };
      const stations = new Set<number>([B / 2, len - B / 2]);
      for (let s = B / 2; s < len - B / 2; s += m.spacing * IN) stations.add(s);
      for (const v of voids) stations.add(Math.max(B / 2, v.s0 - B / 2)).add(Math.min(len - B / 2, v.s1 + B / 2));
      for (const s of [...stations].sort((a, b) => a - b))
        for (const [a, b, z0, z1] of wallParts(len, H, voids))
          if (s >= a - 1e-6 && s < b - 1e-6) stud(s, z + z0, z + z1, s > len - B ? -1 : 1);
      for (const v of voids) {
        // head and sill: a track box across the opening
        push(at(v.s0, z + v.z1 + D / 2), at(v.s1, z + v.z1 + D / 2), D, D, "steel");
        if (v.z0 > 0) push(at(v.s0, z + v.z0 - B / 2), at(v.s1, z + v.z0 - B / 2), D, B, "steel");
        (an.openings ??= []).push([at(v.s0, z + v.z0), at(v.s1, z + v.z0), at(v.s1, z + v.z1), at(v.s0, z + v.z1)]);
      }
      an.surfaces.push([at(0, z), at(len, z), at(len, z + H), at(0, z + H)]);
      an.lines.push([at(0, z + H), at(len, z + H)]);
      an.supports.push({ at: at(len / 2, z), kind: "line", dir: [u[0], u[1], 0] });
      if (rx[0])
        an.reactions.push({ at: at(len / 2, z), value: rx[0].maxDown, unit: "plf", combo: rx[0].maxDownCombo });
      return built();
    }
    case "cfsOpening": {
      // the opening is framed with the wall it is in; here its outline, picked on its header
      const g = section(() => ssmaGeometry(m.head.designation)) ?? { D: 6, B: 1.625, t: 0.0566 };
      const zc = z + m.headHeight + (g.D / 2) * IN;
      push(at(0, zc), at(len, zc), (m.head.build === "single" ? g.B : 2 * g.B) * IN, g.D * IN, "steel");
      an.lines.push([at(0, zc), at(len, zc)]);
      return built();
    }
    case "purlin": {
      const box = areaBox(pl, [x1, y1], [x2, y2]);
      const [[s0, s1], [c0, c1]] = [box.s, box.c];
      const P3 = (s: number, c: number, zz: number): Vec => [...box.at(s, c), zz];
      const [D, B, t] = [m.D * IN, m.B * IN, Math.max(m.t * IN, 0.015)];
      // shortcut: purlins of a flat or nearly flat roof, level; slope them with the roof when a pitched steel roof is drawn
      const zc = z - D / 2;
      const cs: number[] = [];
      for (let c = c0; c < c1 - 0.05; c += m.spacing) cs.push(c);
      cs.push(c1);
      for (const c of cs) {
        push(P3(s0, c, zc), P3(s1, c, zc), t, D, "steel");
        for (const [k, side] of [
          [1, 1],
          [-1, m.shape === "Z" ? -1 : 1],
        ])
          push(
            P3(s0, c + (side * B) / 2, zc + k * (D / 2 - t / 2)),
            P3(s1, c + (side * B) / 2, zc + k * (D / 2 - t / 2)),
            B,
            t,
            "steel",
          );
        an.lines.push([P3(s0, c, zc), P3(s1, c, zc)]);
      }
      const cm = (c0 + c1) / 2;
      push(P3(s0, cm, z + 0.75 * IN), P3(s1, cm, z + 0.75 * IN), c1 - c0, 1.5 * IN, "sheathing");
      const total = m.spans.reduce((a, b) => a + b, 0);
      const a = (s0 + s1 - total) / 2;
      const rep = cs[Math.floor((cs.length - 1) / 2)];
      rx.forEach((r, i) => {
        an.supports.push({ at: P3(a + r.x, rep, zc), kind: i ? "roller" : "pin", dir: [...box.u, 0] });
        an.reactions.push({ at: P3(a + r.x, rep, zc), value: r.maxDown, unit: "lb", combo: r.maxDownCombo });
      });
      return built();
    }
    case "steelTruss": {
      const box = areaBox(pl, [x1, y1], [x2, y2]);
      const [[s0, s1], [c0, c1]] = [box.s, box.c];
      const { g, groups } = buildSteelTruss(m);
      const k = (s1 - s0) / g.span;
      const size = (name: string) => {
        const sh = section(() => steelShape(name));
        return sh ? { b: sh.bf * IN, d: sh.d * IN } : { b: 3 * IN, d: 3 * IN };
      };
      // z is the bearing: the underside of the bottom chord
      const bc = size(m.sections.BC.shape);
      const count = Math.max(1, Math.round((c1 - c0) / m.spacing));
      const cs = Array.from({ length: count + 1 }, (_, i) => c0 + ((c1 - c0) * i) / count);
      const rep = cs[Math.floor(count / 2)];
      for (const c of cs) {
        const pt = (i: number): Vec => [...box.at(s0 + g.nodes[i].x * k, c), z + bc.d / 2 + g.nodes[i].y];
        g.members.forEach((q, i) => {
          const s = size((m.sections[groups[i]] ?? m.sections.BC).shape);
          push(pt(q.a), pt(q.b), s.b, s.d, "steel");
          if (c === rep || q.group !== "WEB") an.lines.push([pt(q.a), pt(q.b)]);
        });
      }
      const [l, r] = [s0, s1].map((s): Vec => [...box.at(s, rep), z]);
      an.supports.push({ at: l, kind: "pin" }, { at: r, kind: "roller" });
      rx.forEach((q, i) => an.reactions.push({ at: i ? r : l, value: q.maxDown, unit: "lb", combo: q.maxDownCombo }));
      return built();
    }
    case "ledger": {
      if (len < 0.1) return undefined;
      const s = dressed(m.ledger.size) ?? { b: 1.5, d: 9.25 };
      const [b, d] = [s.b * IN, s.d * IN];
      const zc = z - d / 2;
      // drawn on the center line of its wall: on the face to the left of the line
      const wall = ctx.walls.find((w) => {
        const [p, q] = [at(0, 0), at(len, 0)].map((v) => {
          const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1;
          return Math.abs((v[0] - w.a[0]) * (w.b[1] - w.a[1]) - (v[1] - w.a[1]) * (w.b[0] - w.a[0])) / L;
        });
        return p < 0.1 && q < 0.1 && zc > w.z && zc < (w.top ?? Infinity);
      });
      const off = wall ? (wall.t ?? 5.5 * IN) / 2 + b / 2 : 0;
      push(at(0, zc, off), at(len, zc, off), b, d, "wood");
      const D = m.fastener.D * IN;
      const through = m.support.kind === "wood" ? 3 * IN : m.support.embed * IN;
      for (let x = Math.min(0.5, len / 2), i = 0; x < len - 0.05; x += m.fastener.spacing * IN, i++) {
        const zz = zc + (i % 2 ? -1 : 1) * (d / 4);
        rod(at(x, zz, off + b / 2 + 0.04), at(x, zz, off - b / 2 - through), D, "steel");
      }
      an.lines.push([at(0, zc), at(len, zc)]);
      an.supports.push({ at: at(len / 2, zc), kind: "line", dir: [u[0], u[1], 0] });
      if (rx[0])
        an.reactions.push({ at: at(len / 2, zc), value: rx[0].maxDown, unit: "plf", combo: rx[0].maxDownCombo });
      return built();
    }
    case "lintel": {
      if (len < 0.1) return undefined;
      const [b, h, bear] = [m.b * IN, m.h * IN, m.bearing * IN];
      push(at(-bear, z - h / 2), at(len + bear, z - h / 2), b, h, "concrete");
      const db = barDia(m.bars.size) * IN;
      const in_ = m.cover * IN + db / 2;
      for (let i = 0; i < m.bars.count; i++) {
        const off = m.bars.count === 1 ? 0 : -(b / 2 - in_) + ((b - 2 * in_) * i) / (m.bars.count - 1);
        rod(at(-bear + 2 * IN, z - h + in_, off), at(len + bear - 2 * IN, z - h + in_, off), db);
      }
      an.lines.push([at(-bear / 2, z - h / 2), at(len + bear / 2, z - h / 2)]);
      an.supports.push(
        { at: at(-bear / 2, z - h / 2), kind: "pin" },
        { at: at(len + bear / 2, z - h / 2), kind: "roller" },
      );
      return built();
    }
    case "guardPost": {
      const s = dressed(m.post.size) ?? { b: 3.5, d: 3.5 };
      const low = z - (m.topBolt + m.s + 2) * IN;
      push([x1, y1, low], [x1, y1, z + m.guardHeight * IN], s.b * IN, s.d * IN, "wood");
      an.lines.push([
        [x1, y1, low],
        [x1, y1, z + m.guardHeight * IN],
      ]);
      an.supports.push({ at: [x1, y1, z - m.topBolt * IN], kind: "fixed" });
      return built();
    }
    case "angleBrace": {
      if (len < 0.1) return undefined;
      const s = section(() => angleShape(m.shape)) ?? { b1: 3, b2: 3, t: 0.25 };
      const [b1, b2, t] = [s.b1 * IN, s.b2 * IN, Math.max(s.t * IN, 0.02)];
      const rise = pl.rise ?? Math.sqrt(Math.max(0, m.length ** 2 - len ** 2));
      const diagonal = (a: Vec, b: Vec, off: number) => {
        const o: Vec = [n[0] * off, n[1] * off, 0];
        push(add(a, o), add(b, o), t, b1, "steel");
        const flat: Vec = [
          n[0] * (off + Math.sign(off || 1) * (b2 / 2)),
          n[1] * (off + Math.sign(off || 1) * (b2 / 2)),
          -b1 / 2,
        ];
        push(add(a, flat), add(b, flat), b2, t, "steel");
        an.lines.push([a, b]);
      };
      diagonal(at(0, z), at(len, z + rise), m.crossing ? 0.03 : 0);
      if (m.crossing) diagonal(at(0, z + rise), at(len, z), -0.03);
      // gusset plates at the ends
      for (const [e, zz] of m.crossing
        ? [
            [0, z],
            [len, z + rise],
            [0, z + rise],
            [len, z],
          ]
        : [
            [0, z],
            [len, z + rise],
          ])
        push(at(e - 0.35, zz), at(e + 0.35, zz), m.gusset.t * IN, 0.7, "steel");
      an.releases.push(at(0, z), at(len, z + rise));
      return built();
    }
    case "stair": {
      const k = stringersOf(m);
      const on = flightOn(pl);
      // from the floor at the first riser, along the pitch, to the framing at the head
      k.across.forEach((c, i) => {
        const [a, b] = [0, on.run].map((s): Vec => [...on.at(s, c), z + k.slope * s]);
        if (i === Math.floor(k.across.length / 2))
          lineElement(an, result, a, b, [...on.u, k.slope], rx, [0, on.run], 0);
        else an.lines.push([a, b]);
      });
      return { ...stairPieces(m, pl), analytical: an };
    }
    case "crawlSpace": {
      const box = areaBox(pl, [x1, y1], [x2, y2]);
      const cm = (box.c[0] + box.c[1]) / 2;
      push([...box.at(box.s[0], cm), z], [...box.at(box.s[1], cm), z], box.c[1] - box.c[0], 0.02, "gypsum");
      return built();
    }
    default:
      return undefined;
  }
}

/** a shape by name; an unknown one is drawn at a nominal size */
function section<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch {
    return undefined;
  }
}

/** centerline a → b with the supports, reactions and diagrams of the design, x from a */
function lineElement(
  an: Built["analytical"],
  result: unknown,
  a: Vec,
  b: Vec,
  dir: Vec,
  rx: Rx,
  sup: number[] | undefined,
  s0: number,
  typical = false,
) {
  an.lines.push([a, b]);
  const ana = analysisOf(result);
  const xs = ana?.analysis.supports ?? sup?.map((s) => s - s0) ?? [0, Math.hypot(b[0] - a[0], b[1] - a[1])];
  xs.forEach((x, i) => an.supports.push({ at: add(a, mul(dir, x)), kind: i ? "roller" : "pin", dir }));
  if (ana) an.element = elementResult(ana.analysis, ana.diagrams, a, b, typical);
  rx.forEach((r) =>
    an.reactions.push({
      at: add(a, mul(dir, r.x)),
      value: r.maxDown,
      unit: typical ? "plf" : "lb",
      combo: r.maxDownCombo,
    }),
  );
  an.releases.push(a, b);
}
