/**
 * Details of concrete, cold-formed and structural steel members and of the crawl space, drawn from their calculations
 * like the ones in details.ts (full size, in).
 */
import { fmt, fmtFtIn } from "@/engine/core/fmt";
import { angleShape } from "@/engine/data/steel";
import { bar, straightLd } from "@/engine/design/concrete";
import type { MemberSpec, Project } from "@/engine/project";
import { boltEnd, boltSide, brk, cut, Draw, dressed, heads, inch, type Detail, type Pt, type R } from "./detailKit";
import { footOnFraming } from "./stairs";

const oc = (b: { size: string; spacing: number }) => `${b.size} @ ${fmt(b.spacing, 0)}" o.c.`;
const psi = (f: number) => `f'c = ${fmt(f, 0)} psi`;
/** Class B tension lap, 1.3 l_d (ACI 318-19 25.5.2), rounded up to the inch */
export const lapOf = (size: string, fy: number, fc: number, top = false) =>
  Math.ceil(1.3 * straightLd(size, fy, fc, { top }).ld - 1e-6);

/** lap in grouted masonry: 0.13 d_b² f_y γ / (K √f'm) (TMS 402 development length), 48 bar diameters at least */
export function masonryLap(size: string, fy: number, fm: number, toFace: number) {
  const d = bar(size).d;
  const gamma = d <= 0.625 ? 1 : d <= 0.875 ? 1.3 : 1.5;
  const K = Math.min(toFace - d / 2, 9 * d);
  return Math.ceil(Math.max(48 * d, (0.13 * d * d * fy * gamma) / (K * Math.sqrt(fm))));
}

/** bars of one layer between the side covers, seen end-on */
function barRow(D: Draw, x1: number, x2: number, y: number, n: number, r: number) {
  for (let i = 0; i < n; i++) D.circle([n === 1 ? (x1 + x2) / 2 : x1 + r + (i * (x2 - x1 - 2 * r)) / (n - 1), y], r);
}
/** closed tie or stirrup with its 135° hooks at the corner (x + w, y + h) */
function tie(D: Draw, x: number, y: number, w: number, h: number) {
  D.rect(x, y, w, h);
  D.line([x + w, y + h - 0.5], [x + w - 2, y + h - 2.5]);
  D.line([x + w - 0.5, y + h], [x + w - 2.5, y + h - 2]);
}

/** beam over a support, with its section beside it */
export function concreteBeam(r: R<"concreteBeam">): Detail {
  const b = r.input;
  const D = new Draw();
  const [db, dt, ds] = [bar(b.bottom.size).d, bar(b.top.size).d, bar(b.stirrup.size).d];
  const c = b.support;
  const L = Math.max(66, 3 * b.h);
  // the support, the beam running off to the right and past the support
  D.conc(-c, -26, c, 26);
  brk(D, [-c, -26], [0, -26]);
  D.conc(-c - 14, 0, L + c + 14, b.h);
  brk(D, [-c - 14, 0], [-c - 14, b.h]);
  brk(D, [L, 0], [L, b.h]);
  const yb = b.cover + ds + db / 2;
  const yt = b.h - b.cover - ds - dt / 2;
  D.line([-c - 13, yt], [L - 1, yt]);
  D.line([-c - 13, yb], [L - 1, yb]);
  for (const x of [-c + 2.5, -2.5]) D.line([x, -24], [x, b.h - b.cover - 1]);
  const zone = 2 + Math.floor((r.endZone * 12) / b.stirrup.end) * b.stirrup.end;
  const spots: number[] = [];
  for (let x = 2; x < L - 3; x += x < zone ? b.stirrup.end : b.stirrup.rest) spots.push(x);
  for (const x of spots) D.line([x, b.cover], [x, b.h - b.cover]);
  D.note(`(${b.top.count}) ${b.top.size} top, continuous over supports`, [spots[1] + b.stirrup.end / 2, yt]);
  D.note(`(${b.bottom.count}) ${b.bottom.size} bottom, continuous through supports`, [
    spots[2] + b.stirrup.end / 2,
    yb,
  ]);
  const same = b.stirrup.end === b.stirrup.rest;
  D.note(
    same
      ? `${b.stirrup.size} closed stirrups @ ${fmt(b.stirrup.end, 0)}" o.c., first 2" from face of support`
      : `${b.stirrup.size} closed stirrups: first 2" from face of support, @ ${fmt(b.stirrup.end, 0)}" o.c. for ${fmtFtIn(r.endZone)} each end, @ ${fmt(b.stirrup.rest, 0)}" o.c. between`,
    [spots[spots.length - 2], b.h * 0.55],
  );
  D.note("Column or wall per plan, bars into the beam", [-c / 2, -14]);
  // section
  const x0 = L + 26;
  D.conc(x0, 0, b.b, b.h);
  tie(D, x0 + b.cover, b.cover, b.b - 2 * b.cover, b.h - 2 * b.cover);
  const [x1, x2] = [x0 + b.cover + ds, x0 + b.b - b.cover - ds];
  barRow(D, x1, x2, yt, b.top.count, dt / 2);
  barRow(D, x1, x2, yb, b.bottom.count, db / 2);
  D.note(`${inch(b.cover)} clear cover to stirrups; ${psi(b.fc)}`, [x0 + b.cover / 2, b.h * 0.4]);
  D.dim([x0, 0], [x0 + b.b, 0], -5, inch(b.b));
  D.dim([x0 + b.b, 0], [x0 + b.b, b.h], -5, inch(b.h));
  D.footnote(
    `Class B laps: top bars at midspan ${lapOf(b.top.size, b.fy, b.fc, true)}" min.; bottom bars over supports ${lapOf(b.bottom.size, b.fy, b.fc)}" min.`,
  );
  return D.done("Reinforced concrete beam", r.mark);
}

/** one-way slab over its beam or wall */
export function concreteSlab(r: R<"concreteSlab">): Detail {
  const s = r.input;
  const D = new Draw();
  const L = 60;
  const c = s.support;
  D.conc(-c / 2, -20, c, 20);
  D.conc(-L * 0.6, 0, L * 1.6, s.h);
  brk(D, [-L * 0.6, 0], [-L * 0.6, s.h]);
  brk(D, [L, 0], [L, s.h]);
  const [db, dt, dm] = [bar(s.bottom.size).d, bar(s.top.size).d, bar(s.temp.size).d];
  const yb = s.cover + db / 2;
  const yt = s.h - s.cover - dt / 2;
  D.line([-L * 0.6 + 1, yb], [L - 1, yb]);
  D.line([-L * 0.6 + 1, yt], [L - 1, yt]);
  for (let x = -L * 0.6 + 6; x < L - 3; x += s.temp.spacing) D.circle([x, yb + db / 2 + dm / 2], dm / 2);
  D.note(`${oc(s.top)} top, continuous over supports`, [14, yt]);
  D.note(`${oc(s.bottom)} bottom, continuous`, [26, yb]);
  D.note(`${oc(s.temp)} temperature & shrinkage bars, tied to the bottom bars`, [
    -L * 0.6 + 6 + 3 * s.temp.spacing,
    yb + db / 2 + dm / 2,
  ]);
  D.note(`${inch(s.h)} concrete slab, ${psi(s.fc)}, ${inch(s.cover)} clear cover`, [48, s.h]);
  D.note("Beam or grouted wall per plan, its bars hooked into the slab", [-c / 2 + 1, -12]);
  D.line([c / 2 - 2, -18], [c / 2 - 2, s.h - s.cover - dt]);
  D.line([c / 2 - 2, s.h - s.cover - dt], [c / 2 + 8, s.h - s.cover - dt]);
  D.dim([L, 0], [L, s.h], -5, inch(s.h));
  D.footnote(
    `Class B laps: top bars at midspan ${lapOf(s.top.size, s.fy, s.fc, true)}" min.; bottom bars over supports ${lapOf(s.bottom.size, s.fy, s.fc)}" min.`,
  );
  return D.done("Reinforced concrete slab over support", r.mark);
}

/** column on its footing, with its section beside it */
export function concreteColumn(r: R<"concreteColumn">): Detail {
  const c = r.input;
  const D = new Draw();
  const [d, dt] = [bar(c.bars.size).d, bar(c.ties.size).d];
  const lap = lapOf(c.bars.size, c.fy, c.fc);
  const H = lap + 22;
  D.conc(-c.b / 2 - 14, -14, c.b + 28, 14);
  D.conc(-c.b / 2, 0, c.b, H);
  brk(D, [-c.b / 2, H], [c.b / 2, H]);
  const xv = c.b / 2 - c.cover - dt - d / 2;
  for (const s of [-1, 1]) {
    D.line([s * xv, 1], [s * xv, H - 1]);
    // dowel, offset one bar, hooked on the bottom mat
    D.line([s * (xv - d), lap], [s * (xv - d), -10.5]);
    D.line([s * (xv - d), -10.5], [s * (xv - d) + s * 8, -10.5]);
  }
  for (let y = c.ties.spacing / 2; y < H - 2; y += c.ties.spacing)
    D.line([-c.b / 2 + c.cover, y], [c.b / 2 - c.cover, y]);
  const n = 2 * (c.bars.nb + c.bars.nh) - 4;
  D.note(`(${n}) ${c.bars.size} vertical`, [xv, H - 6]);
  D.note(
    `${c.ties.size} ties @ ${fmt(c.ties.spacing, 0)}" o.c., first tie ${inch(c.ties.spacing / 2)} above footing and below beam`,
    [-c.b / 2 + c.cover + 0.5, c.ties.spacing * 1.5],
  );
  D.note(`(${n}) ${c.bars.size} dowels, standard hook on the bottom mat, to match verticals`, [xv - d + 5, -10.5]);
  D.note("Footing per plan", [-c.b / 2 - 11, -7]);
  D.dim([c.b / 2, 0], [c.b / 2, lap], -8, `${lap}" lap`);
  // section
  const x0 = c.b / 2 + 40;
  const y0 = H / 2 - c.h / 2;
  D.conc(x0, y0, c.b, c.h);
  tie(D, x0 + c.cover, y0 + c.cover, c.b - 2 * c.cover, c.h - 2 * c.cover);
  const [ax, bx] = [x0 + c.cover + dt, x0 + c.b - c.cover - dt];
  const [ay, by] = [y0 + c.cover + dt + d / 2, y0 + c.h - c.cover - dt - d / 2];
  barRow(D, ax, bx, ay, c.bars.nb, d / 2);
  barRow(D, ax, bx, by, c.bars.nb, d / 2);
  for (let i = 1; i < c.bars.nh - 1; i++)
    for (const x of [ax + d / 2, bx - d / 2]) D.circle([x, ay + (i * (by - ay)) / (c.bars.nh - 1)], d / 2);
  D.note(`${inch(c.cover)} clear cover to ties; ${psi(c.fc)}`, [x0 + c.b - c.cover / 2, y0 + c.h * 0.6]);
  D.dim([x0, y0], [x0 + c.b, y0], -5, inch(c.b));
  D.dim([x0, y0], [x0, y0 + c.h], 5, inch(c.h));
  return D.done("Reinforced concrete column", r.mark);
}

export function slabOnGrade(r: R<"slabOnGrade">): Detail {
  const s = r.input;
  const D = new Draw();
  const L = 72;
  D.conc(0, 0, L, s.h);
  brk(D, [0, 0], [0, s.h]);
  brk(D, [L, 0], [L, s.h]);
  // vapor retarder, base course, subgrade
  D.line([0, -0.3], [L, -0.3], true);
  D.line([0, -4], [L, -4]);
  for (let x = 1.5; x < L; x += 3) for (const y of [-1.3, -2.8]) D.circle([x + (y < -2 ? 1.5 : 0), y], 0.55);
  D.earth(0, L, -4);
  const y = s.h / 2;
  D.line([1, y], [L - 1, y]);
  const d = bar(s.bars.size).d;
  for (let x = 9; x < L - 3; x += s.bars.spacing) D.circle([x, y + d], d / 2);
  // contraction joint, one quarter of the depth
  const xj = L * 0.62;
  D.rect(xj, s.h - s.h / 4, 0.25, s.h / 4);
  D.note(`${inch(s.h)} concrete slab, ${psi(s.fc)}`, [L * 0.12, s.h]);
  D.note(`${oc(s.bars)} each way at mid-depth, supported on chairs`, [L * 0.36, y]);
  D.note(`Sawcut or tooled contraction joint, ${inch(s.h / 4)} deep, @ ${fmtFtIn(s.joints)} max. each way, sealed`, [
    xj + 0.1,
    s.h,
  ]);
  D.note(s.vapor, [L * 0.8, -0.3]);
  D.note(`${s.base} on compacted subgrade`, [L * 0.3, -2.8]);
  D.dim([L, 0], [L, s.h], -5, inch(s.h));
  D.footnote(`Isolate the slab from walls and columns with 1/2" joint filler; ${lapOf(s.bars.size, s.fy, s.fc)}" laps`);
  return D.done("Slab on grade", r.mark);
}

export function lintel(r: R<"lintel">): Detail {
  const l = r.input;
  const D = new Draw();
  const W = Math.min(l.opening * 12, 60);
  const e = l.bearing;
  const d = bar(l.bars.size).d;
  for (const x of [-e - 14, W]) {
    D.rect(x, -24, e + 14, 24);
    for (let y = -16; y < 0; y += 8) D.line([x, y], [x + e + 14, y]);
  }
  D.conc(-e, 0, W + 2 * e, l.h);
  const y = l.cover + d / 2;
  D.line([-e + 1.5, y], [W + e - 1.5, y]);
  if (l.stirrups) for (let x = 2; x < W; x += l.h / 2) D.line([x, l.cover], [x, l.h - l.cover]);
  D.note(`(${l.bars.count}) ${l.bars.size} bottom, continuous over the opening, ${inch(l.cover)} clear`, [W * 0.35, y]);
  D.note(`${inch(l.b)} wide x ${inch(l.h)} deep lintel, ${psi(l.fc)}`, [W * 0.7, l.h]);
  D.note(`${inch(e)} min. bearing each side on grouted cells`, [W + e / 2, 0]);
  D.note(`${fmtFtIn(l.opening)} clear opening`, [W * 0.2, 0]);
  D.dim([-e, l.h], [0, l.h], 4, inch(e));
  D.dim([W + e, 0], [W + e, l.h], -18, inch(l.h));
  // section
  const x0 = W + e + 44;
  D.conc(x0, 0, l.b, l.h);
  barRow(D, x0 + l.cover, x0 + l.b - l.cover, y, l.bars.count, d / 2);
  D.dim([x0, 0], [x0 + l.b, 0], -5, inch(l.b));
  return D.done("Concrete lintel", r.mark);
}

/* ------------------------------------------------------------------ steel */

/** purlin over the steel under it, with its section beside it */
export function purlin(r: R<"purlin">): Detail {
  const u = r.input;
  const D = new Draw();
  const L = Math.max(30, (u.lap ?? 0) * 12 + 14);
  const lap = (u.lap ?? 0) * 12;
  cut(D, -L, 0, 2 * L, u.D, "lr");
  D.line([-L, u.t * 4], [L, u.t * 4]);
  D.line([-L, u.D - u.t * 4], [L, u.D - u.t * 4]);
  if (lap) for (const x of [-lap, lap]) D.line([x, 0], [x, u.D]);
  // bearing on the member under it, with a clip each side of the web
  D.rect(-2, -4, 4, 4);
  D.line([-1.75, -0.25], [1.75, -0.25], true);
  D.rect(-2, 0, 4, u.D - 1);
  for (const y of [u.D * 0.3, u.D * 0.7]) boltEnd(D, [0, y], 0.5);
  if (u.sagRods) D.circle([L * 0.72, u.D * 0.7], 0.3);
  D.note(
    `${u.shape === "Z" ? `${fmt(u.D, 0)}Z${fmt(u.B, 2)}` : `${fmt(u.D, 0)}C${fmt(u.B, 2)}`} x ${fmt(u.t * 1000, 0)} mil purlins (Fy ${fmt(u.Fy / 1000, 0)} ksi) @ ${fmtFtIn(u.spacing)} o.c.`,
    [-L * 0.6, u.D * 0.4],
  );
  D.note("Clip angle welded to the support, bolts through the purlin web per the connection schedule", [2, u.D * 0.85]);
  D.note("Truss chord or beam per plan", [2, -2.5]);
  if (u.sagRods) D.note(`Sag rods: ${u.sagRods} line${u.sagRods > 1 ? "s" : ""} per span`, [L * 0.72, u.D * 0.7]);
  if (lap) D.dim([-lap, u.D], [0, u.D], 3, `${fmtFtIn(u.lap!)} lap`);
  // section
  const x0 = L + 16;
  const t = Math.max(u.t, 0.12);
  const a = (u.theta * Math.PI) / 180;
  const [cx, cy] = [u.d * Math.cos(a), u.d * Math.sin(a)];
  const s = u.shape === "Z" ? 1 : -1;
  D.rect(x0, 0, t, u.D);
  D.rect(x0, u.D - t, u.B, t);
  D.rect(s > 0 ? x0 - u.B + t : x0, 0, u.B, t);
  D.line([x0 + u.B, u.D], [x0 + u.B + cx, u.D - cy]);
  const xb = s > 0 ? x0 - u.B + t : x0 + u.B;
  D.line([xb, 0], [xb - s * cx, cy]);
  D.dim([x0 + u.B + 1, 0], [x0 + u.B + 1, u.D], -4, inch(u.D));
  D.footnote(
    u.roof === "throughFastened"
      ? "Roof panels through-fastened to every purlin"
      : "Standing seam roof: purlins braced as designed, clips per the roof manufacturer",
  );
  return D.done("Purlin at support", r.mark);
}

/** angle brace on its gusset at the corner of the frame */
export function angleBrace(r: R<"angleBrace">): Detail {
  const b = r.input;
  const D = new Draw();
  const a = angleShape(b.shape);
  const leg = b.leg === "long" ? Math.max(a.b1, a.b2) : Math.min(a.b1, a.b2);
  const q = Math.SQRT1_2;
  /** point s along the brace from its lower end, o across it */
  const s0 = 8;
  const P = (s: number, o: number): Pt => [q * (s0 + s) - q * o, q * (s0 + s) + q * o];
  const n = b.bolts;
  const Lc = n.le + (n.n - 1) * n.s;
  // column, beam or base under it, gusset
  cut(D, -8, -10, 8, 46, "bt");
  cut(D, 0, -8, 40, 8, "r");
  const g = q * (s0 + Lc + b.gusset.le) + 4;
  D.line([0, 0], [0, g]);
  D.line([0, g], [g * 0.55, g]);
  D.line([g * 0.55, g], [g, g * 0.55]);
  D.line([g, g * 0.55], [g, 0]);
  D.line([g, 0], [0, 0]);
  const top = leg - n.g;
  const far = 34;
  D.line(P(0, -n.g), P(far, -n.g));
  D.line(P(0, -n.g + a.t), P(far, -n.g + a.t));
  D.line(P(0, top), P(far, top));
  D.line(P(0, -n.g), P(0, top));
  brk(D, P(far, -n.g), P(far, top));
  for (let i = 0; i < n.n; i++) boltEnd(D, P(n.le + i * n.s, 0), n.d);
  const w = b.gusset.weld;
  const astm = n.group === "A307" ? "ASTM A307" : `ASTM F3125 ${n.group === "A" ? "A325" : "A490"}-${n.threads}`;
  D.note(
    `(${n.n}) ${inch(n.d)} dia. ${astm} bolts @ ${inch(n.s)}, ${inch(n.le)} end distance, ${inch(n.g)} gage`,
    P(n.le + (n.n - 1) * n.s, 0),
  );
  D.note(`${b.shape} (${b.grade}) brace${b.crossing ? ", bolted at the crossing" : ""}`, P(far - 7, top));
  D.note(
    `Gusset PL ${inch(b.gusset.t)} (${b.gusset.grade.replace("-PL", "")}), ${inch(b.gusset.et)} min. edge distance`,
    [g * 0.45, g],
  );
  D.note(
    w
      ? `${inch(w.w)} fillet weld both sides of the gusset x ${inch(w.L)}, E${fmt(w.FEXX, 0)}XX`
      : "Weld gusset to column and beam / base plate, both sides, for the brace force",
    [0, g * 0.7],
  );
  D.note("Column per plan", [-4, 30]);
  D.note("Beam or base plate per plan", [32, -4]);
  D.footnote(`Brace centerline through the column / beam work point; design tension ${fmt(r.Tu, 1)} k`);
  return D.done("Brace connection", r.mark);
}

/** steel beam on a bearing plate on a concrete or masonry wall */
export function beamBearing(r: R<"beamBearing">): Detail {
  const b = r.input;
  const D = new Draw();
  const { N, B, tp, grade } = b.plate;
  const t = b.wall.t;
  const dep = Number(/W(\d+)/.exec(b.beam)?.[1] ?? 10);
  if (b.wall.material === "cmu") {
    D.rect(0, -30, t, 30);
    for (let y = -24; y < 0; y += 8) D.line([0, y], [t, y]);
  } else {
    D.conc(0, -30, t, 30);
    brk(D, [0, -30], [t, -30]);
  }
  const x0 = (t - N) / 2;
  D.rect(x0, 0, N, tp);
  cut(D, x0, tp, 40, dep, "r");
  D.line([x0, tp + 0.4], [x0 + 40, tp + 0.4]);
  D.line([x0, tp + dep - 0.4], [x0 + 40, tp + dep - 0.4]);
  D.note(`${b.beam} (${b.beamGrade}) beam`, [t + 14, tp + dep * 0.55]);
  D.note(`PL ${inch(tp)} x ${inch(B)} x ${inch(N)} (${grade.replace("-PL", "")}) on non-shrink grout`, [
    x0 + N,
    tp / 2,
  ]);
  const a = b.anchors;
  if (a) {
    const xa = a.nx > 1 ? [t / 2 - a.sx / 2, t / 2 + a.sx / 2] : [t / 2];
    for (const x of xa) D.anchor(x, tp + 1.4, -a.hef, a.d, a.type === "hooked" ? "hook" : "head");
    D.note(
      `(${a.nx * a.ny}) ${inch(a.d)} dia. ${a.type} anchor rods${a.ny > 1 ? ` @ ${inch(a.sy)} along the wall` : ""}, ${inch(a.hef)} embed.`,
      [xa[0], -a.hef * 0.7],
    );
    D.dim([t, 0], [t, -a.hef], -5, inch(a.hef));
  }
  D.note(`${inch(b.weld.w)} fillet weld, bottom flange to plate each side, E${fmt(b.weld.FEXX, 0)}XX`, [x0, tp + 0.2]);
  D.note(`${b.wall.material === "cmu" ? "Grouted CMU" : "Concrete"} wall per plan`, [t * 0.3, -22]);
  D.dim([x0, tp + dep], [x0 + N, tp + dep], 3, `${inch(N)} bearing`);
  return D.done("Steel beam on wall bearing plate", r.mark);
}

/* ------------------------------------------------------------------ cold-formed steel */

/** head, sill and jambs of an opening in a steel stud wall */
export function cfsOpening(r: R<"cfsOpening">): Detail {
  const o = r.input;
  const D = new Draw();
  const W = Math.min(o.width, 7) * 12;
  const H = o.wallHeight * 12;
  const [yh, ys] = [o.headHeight * 12, o.sillHeight * 12];
  const f = 1.625;
  const n = o.jamb.n ?? 1;
  D.rect(-26, 0, 26, 1.25);
  D.rect(W, 0, 26, 1.25);
  D.rect(-26, H - 1.25, W + 52, 1.25);
  for (const s of [-1, 1]) for (let i = 0; i < n; i++) D.rect(s < 0 ? -f * (i + 1) : W + f * i, 1.25, f, H - 2.5);
  for (const x of [-n * f - 16, W + n * f + 16 - f]) D.rect(x, 1.25, f, H - 2.5);
  D.rect(0, yh, W, 6);
  D.line([0, yh + f], [W, yh + f]);
  for (let x = 16; x < W - 4; x += 16) D.rect(x, yh + 6, f, H - 7.25 - yh);
  if (ys) {
    D.rect(0, ys - 6, W, 6);
    for (let x = 16; x < W - 4; x += 16) D.rect(x, 1.25, f, ys - 7.25);
  }
  for (const y of [yh + 1.5, yh + 4.5])
    heads(D, [
      [-f / 2, y],
      [W + f / 2, y],
    ]);
  D.note(`Head: ${r.text.head}`, [W * 0.55, yh + 3]);
  if (ys) D.note(`Sill: ${r.text.sill}`, [W * 0.55, ys - 3]);
  D.note(`Jamb studs each side: ${r.text.jamb}, full height`, [W + f / 2, H * 0.45]);
  D.note("Clip angles, head to jamb, screwed to both", [-f / 2, yh + 4.5]);
  D.note(`Infill studs and tracks to match the wall, @ ${fmt(o.spacing, 0)}" o.c.`, [16 + f / 2, (yh + 6 + H) / 2]);
  D.note("Bottom track, omitted at the door", [W + 20, 0.6]);
  D.dim([0, yh], [W, yh], -5, `${fmtFtIn(o.width)} opening`);
  D.dim([-26, 0], [-26, yh], 6, fmtFtIn(o.headHeight));
  return D.done("Opening in cold-formed steel wall", r.mark);
}

/** steel stud wall between its tracks */
export function cfsWall(r: R<"cfsWall">): Detail {
  const w = r.input;
  const D = new Draw();
  const [, dep = "600", , fl = "162", mil = "54"] = /^(\d+)([STU])(\d+)-(\d+)/.exec(w.designation) ?? [];
  const d = Number(dep) / 100;
  const f = Number(fl) / 100;
  const H = 66;
  // section on the left, elevation on the right
  D.conc(-6, -10, d + 12, 10);
  D.rect(0, 0, d, 1.25);
  D.rect(0, H - 1.25, d, 1.25);
  D.rect(0, 0.1, d, H - 0.2);
  D.anchor(d / 2, 0.8, -3, 0.375, "head");
  const x0 = d + 40;
  const W = 3 * w.spacing + f + 6;
  D.rect(x0, 0, W, 1.25);
  D.rect(x0, H - 1.25, W, 1.25);
  for (let i = 0; i < 4; i++) {
    const x = x0 + 3 + i * w.spacing;
    D.rect(x, 0.1, f, H - 0.2);
    heads(D, [
      [x + f / 2, 0.7],
      [x + f / 2, H - 0.7],
    ]);
  }
  D.rect(x0, H / 2 - 0.75, W, 1.5);
  D.note(`${w.designation} studs (Fy ${fmt(w.Fy / 1000, 0)} ksi) @ ${fmt(w.spacing, 0)}" o.c.`, [
    x0 + 3 + w.spacing + f / 2,
    H * 0.3,
  ]);
  D.note(`${dep}T125-${mil} track top and bottom, one #10 screw each flange each stud`, [
    x0 + 3 + 2 * w.spacing + f / 2,
    H - 0.7,
  ]);
  D.note("Sheathing both faces, or channel bridging clipped to every stud as required by the load table", [
    x0 + 3 + 2.5 * w.spacing,
    H / 2,
  ]);
  D.note("Track anchored to the slab / footing per plan", [d / 2, -1.5]);
  D.dim([x0 + 3, H], [x0 + 3 + w.spacing, H], 5, inch(w.spacing));
  D.dim([0, H], [d, H], 5, inch(d));
  D.footnote(
    `Stud height ${fmtFtIn(w.height)}${w.cantilever ? `, parapet ${fmtFtIn(w.cantilever.length)} above` : ""}`,
  );
  return D.done("Cold-formed steel wall", r.mark);
}

/* ------------------------------------------------------------------ foundation */

/** a sill plate on its anchor bolts */
export function sillPlate(r: R<"sillAnchor">): Detail {
  const s = r.input;
  const D = new Draw();
  const [sill, wall] = [5.5, 8];
  D.conc(0, -24, wall, 24);
  brk(D, [0, -24], [wall, -24]);
  D.earth(-14, 0, -8);
  D.wood(0, 0, sill, s.sill.t);
  // rim and joist over it
  D.rect(0, s.sill.t, 1.5, 9.25);
  cut(D, 1.5, s.sill.t, 26, 9.25, "r");
  cut(D, 0, s.sill.t + 9.25, 27.5, 0.75, "r");
  D.anchor(sill / 2, s.sill.t + 1.3, -s.bolt.embed, s.bolt.d, "hook");
  D.rect(sill / 2 - 1.5, s.sill.t, 3, 0.25);
  D.note(`${inch(s.bolt.d)} dia. anchor bolts @ ${fmt(s.bolt.spacing, 0)}" o.c., ${inch(s.bolt.embed)} embed.`, [
    sill / 2,
    -s.bolt.embed * 0.6,
  ]);
  D.note('3" x 3" x 0.229" plate washer and nut', [sill / 2 + 1.5, s.sill.t + 0.15]);
  D.note(`${inch(s.sill.t)} thick ${s.sill.species} sill plate on sill sealer`, [sill, s.sill.t / 2]);
  D.note("Floor joists, rim and sheathing per plan", [18, s.sill.t + 5]);
  D.note("Foundation wall per plan", [wall / 2, -18]);
  D.dim([0, 0], [0, -s.bolt.embed], 6, inch(s.bolt.embed));
  D.footnote(
    `Two bolts min. in each piece of sill, one within 12" and not less than ${inch(7 * s.bolt.d)} from each end`,
  );
  return D.done("Sill plate anchorage", r.mark);
}

/** crawl space at the stem wall: clearances, vent, vapor retarder */
export function crawlSpace(r: R<"crawlSpace">): Detail {
  const c = r.input;
  const D = new Draw();
  const h = c.stemAboveGrade;
  const [t, L] = [8, 62];
  D.conc(-6, -22, 20, 10);
  D.conc(0, -12, t, h + 12);
  D.earth(-18, 0, h - 14);
  D.earth(t, L, 0);
  // vapor retarder, lapped up the wall
  D.line([t + 0.4, 0.4], [L - 1, 0.4], true);
  D.line([t + 0.4, 0.4], [t + 0.4, 6], true);
  D.wood(0, h, 5.5, c.sill);
  const j = h + c.sill;
  D.rect(0, j, 1.5, 9.25);
  cut(D, 1.5, j, L - 1.5, 9.25, "r");
  cut(D, 0, j + 9.25, L, 0.75, "r");
  // girder and its post
  D.wood(L - 14, j - c.girderDepth, 3.5, c.girderDepth);
  cut(D, L - 14, 0.4, 3.5, j - c.girderDepth - 0.4, "b");
  // vent in the wall
  D.rect(0, h - 10, t, 8);
  D.line([0, h - 10], [t, h - 2]);
  D.line([0, h - 2], [t, h - 10]);
  D.note(
    `Foundation vents: (${c.vents.count}) of ${fmt(c.vents.netArea, 0)} sq. in. net each${c.vents.nearCorners ? ", one within 3' of each corner" : ""}, corrosion-resistant mesh`,
    [0, h - 6],
  );
  if (c.vaporRetarder) D.note('Class I vapor retarder on grade, joints lapped 6", up the wall and sealed', [30, 0.4]);
  D.note(
    `Access opening ${fmt(c.access.w, 0)}" x ${fmt(c.access.h, 0)}" through the ${c.access.through}${c.access.location ? `, ${c.access.location}` : ""}`,
    [18, j + 9.6],
  );
  D.note("Girder and post per plan", [L - 14, j - c.girderDepth / 2]);
  D.note(`${inch(c.sill)} PT sill plate on sill sealer`, [5.5, h + c.sill / 2]);
  D.note("Stem wall and footing per plan", [t / 2, -4]);
  D.dim([26, 0], [26, j], 0, `${inch(j)} to joists`);
  D.dim([L - 18, 0], [L - 18, j - c.girderDepth], 0, inch(j - c.girderDepth));
  D.footnote(
    `Clearance to exposed ground: joists 18" min., girders 12" min.${c.treated ? "; treated or naturally durable wood" : ""}`,
  );
  return D.done("Crawl space", r.mark);
}

/** a concrete or masonry wall on its footing: reinforcement, dowels, drainage where it retains soil, top connection */
export function masonryWall(r: R<"masonryWall">, p: Project): Detail {
  const w = r.input;
  const D = new Draw();
  const t = w.t;
  const cmu = w.material === "cmu";
  const under = p.members.find(
    (m): m is Extract<MemberSpec, { kind: "footing" }> =>
      m.kind === "footing" && m.type === "strip" && m.links.some((l) => l.sourceId === w.id),
  );
  const fh = under?.h ?? 12;
  const B = (under?.B ?? 2) * 12;
  const c = 3;
  const v = w.vertical;
  const lap = cmu ? masonryLap(v.size, w.fy, w.cmu?.fm ?? 2000, t / 2) : lapOf(v.size, w.fy, w.concrete?.fc ?? 2500);
  const H = Math.max(lap + 20, 48);
  D.conc((t - B) / 2, -fh, B, fh);
  if (cmu) {
    D.rect(0, 0, t, H);
    for (let y = 8; y < H; y += 8) D.line([0, y], [t, y]);
  } else D.conc(0, 0, t, H);
  const xs = v.layout === "each-face" ? [2, t - 2] : [v.layout === "center" ? t / 2 : (v.d ?? t - 2)];
  xs.forEach((x, k) => {
    const s = k === 0 && xs.length > 1 ? 1 : -1;
    D.line([x, 1], [x, H - 2]);
    D.line([x + s * 0.7, lap], [x + s * 0.7, -fh + c]);
    D.line([x + s * 0.7, -fh + c], [x + s * 0.7 - s * 8, -fh + c]);
  });
  const face = v.layout === "each-face" ? " each face" : cmu ? ", in grouted cells" : "";
  D.note(`${oc(v)} vertical${face}`, [xs[0], H * 0.8]);
  const sh = Math.max(8, w.horizontal.spacing);
  for (let y = sh / 2; y < H - 1; y += sh) xs.forEach((x, k) => D.circle([x + (k === 0 ? -0.6 : 0.6), y], 0.3));
  D.note(`${oc(w.horizontal)} horizontal${v.layout === "each-face" ? " each face" : cmu ? " in bond beams" : ""}`, [
    xs[0] - 0.6,
    sh / 2 + sh,
  ]);
  const nominal = cmu ? Math.round(t + 0.375) : t;
  D.note(
    cmu
      ? `${nominal}" CMU, f'm = ${fmt(w.cmu?.fm ?? 0, 0)} psi, type ${w.cmu?.mortar ?? "S"} mortar, grouted solid`
      : `${inch(t)} concrete wall, ${psi(w.concrete?.fc ?? 0)}`,
    [t, H * 0.68],
  );
  D.note(`${oc(v)} dowels, hooked in the footing, ${lap}" lap`, [xs[0] + (xs.length > 1 ? -5 : 5), -fh + c]);
  if (under?.longitudinal) {
    const L = under.longitudinal;
    const [a, b] = [(t - B) / 2 + c, (t + B) / 2 - c];
    if (L.bottom) barRow(D, a, b, -fh + c + 0.7, L.bottom, 0.3);
    if (L.top) barRow(D, a, b, -2.5, L.top, 0.3);
  }
  D.note(under ? `Footing ${fmtFtIn(under.B)} x ${inch(fh)}, bars per the footing schedule` : "Footing per plan", [
    (t - B) / 2 + 1.5,
    -fh * 0.35,
  ]);
  const soil = w.soil && w.soil.height >= 3 ? w.soil : undefined;
  if (soil) {
    // earth side on the left: waterproofing, drainage gravel with its pipe
    D.earth(-22, 0, H - 6);
    D.line([-0.4, -0.5], [-0.4, H - 6], true);
    D.circle([(t - B) / 2 - 4, -fh + 3], 2);
    for (let i = 0; i < 12; i++) D.circle([(t - B) / 2 - 8 + (i % 6) * 1.4, -fh + 6.2 + Math.floor(i / 6) * 1.5], 0.55);
    D.note("Waterproofing with protection / drainage board, full height of the soil", [-0.4, H * 0.55]);
    D.note('4" dia. perforated drain in gravel wrapped with filter fabric, to daylight or sump', [
      (t - B) / 2 - 5.4,
      -fh + 4.4,
    ]);
  }
  D.dim([0, H], [t, H], 3, inch(t));
  D.dim([(t - B) / 2, -fh], [(t + B) / 2, -fh], -5, fmtFtIn(B / 12));
  D.footnote(
    w.support === "cantilever"
      ? `Wall ${fmtFtIn(w.h)} high, free at the top`
      : `Wall height varies to the floor or slab that braces its top; do not backfill until the top is braced`,
  );
  return D.done(`${cmu ? "CMU" : "Concrete"} wall on footing`, r.mark);
}

/** holdown of an upper wall through the floor: to the post below, or into the concrete wall */
export function holdownThroughFloor(r: R<"shearWall">): Detail | undefined {
  const s = r.input;
  if (!r.holdown) return undefined;
  const D = new Draw();
  const hd = r.holdown.item;
  const [pb] = dressed(s.endPost.size);
  const pw = pb * s.endPost.plies;
  const a = s.holdownAnchor;
  const jd = 11.875;
  const sub = 0.75;
  const rod = hd.anchorDia ?? 0.625;
  const [, sd] = dressed(s.stud.size);
  // floor: sheathing, rim and blocking under the end post
  const y0 = jd + sub;
  cut(D, -10, 0, 42, jd, "r");
  D.line([-8.5, 0], [-8.5, jd]);
  cut(D, -10, jd, 42, sub, "r");
  const post = (x: number, y: number, h: number, sides: string) => {
    cut(D, x, y, pw, h, sides);
    for (let i = 1; i < s.endPost.plies; i++) D.line([x + i * pb, y], [x + i * pb, y + h]);
  };
  // wall above: sole plate, end post, holdown
  D.wood(-10, y0, 42, 1.5);
  post(-10, y0 + 1.5, 32, "t");
  const xh = -10 + pw;
  D.rect(xh, y0 + 4, 2.5, 12);
  for (let k = 0; k < 4; k++) D.circle([xh + 1.2, y0 + 6 + k * 2.6], 0.25);
  const xr = xh + 1.4;
  D.note(`${hd.manufacturer} ${hd.model} holdown${hd.fasteners ? ` w/ ${hd.fasteners}` : ""}`, [xh + 2.5, y0 + 12]);
  D.note(`(${s.endPost.plies}) ${s.endPost.size} ${s.stud.species} ${s.stud.grade} end post`, [-10 + pw / 2, y0 + 26]);
  D.note(`${s.sillSize.replace(/PT\s*/i, "")} sole plate, nailed per shear wall schedule`, [22, y0 + 0.75]);
  D.note("Solid blocking under the end post, full joist depth", [-5, jd * 0.35]);
  if (a) {
    const xw = -10;
    const depth = a.hef + 10;
    D.wood(xw, -1.5, 42, 1.5);
    D.conc(xw, -1.5 - depth, 42, depth);
    brk(D, [xw, -1.5 - depth], [32, -1.5 - depth]);
    D.anchor(xr, y0 + 6, -1.5 - a.hef, a.d, "head");
    D.note(
      `${inch(a.d)} dia. ${a.steel.replace("Grade", "Gr.")} rod, ${inch(a.hef)} embed., ${inch(a.plate)} sq. plate washer and double nut`,
      [xr, -1.5 - a.hef * 0.62],
    );
    if (a.reinf) {
      for (const k of [-1, 1]) {
        const x = xr + k * a.reinf.s;
        D.line([x, -1.5 - a.reinf.clrTop], [x, -1.5 - depth + 2]);
        D.line([x, -1.5 - a.reinf.clrTop], [x + k * 5, -1.5 - a.reinf.clrTop]);
      }
      D.note(
        `(${a.reinf.n}) ${a.reinf.bar} verticals, standard hook at top, ${inch(a.reinf.s)} each side of the rod, ${inch(a.reinf.clrTop)} clear; lap with the wall dowels`,
        [xr + a.reinf.s, -1.5 - a.hef * 0.4],
      );
    }
    D.note("Concrete wall per plan", [24, -1.5 - depth * 0.75]);
    D.dim([32, -1.5], [32, -1.5 - a.hef], -4, inch(a.hef));
    return D.done("Holdown through floor to concrete wall", r.mark);
  }
  // wall below: plates, post and the matching holdown upside down
  D.wood(-10, -1.5, 42, 1.5);
  D.wood(-10, -3, 42, 1.5);
  post(-10, -36, 33, "b");
  D.rect(xh, -19, 2.5, 12);
  for (let k = 0; k < 4; k++) D.circle([xh + 1.2, -17 + k * 2.6], 0.25);
  D.line([xr - rod / 2, y0 + 7], [xr - rod / 2, -10]);
  D.line([xr + rod / 2, y0 + 7], [xr + rod / 2, -10]);
  D.note(`${inch(rod)} dia. threaded rod through the floor, nut and washer each end`, [xr, jd * 0.7]);
  D.note(`Same holdown inverted on the post below: (${s.endPost.plies}) ${s.endPost.size} min., same line`, [
    xh + 2.5,
    -12,
  ]);
  D.note(`Double top plate; ${inch(sd)} deep wall below`, [24, -1.5]);
  return D.done("Holdown through floor to post below", r.mark);
}

/** the chords and webs of a steel truss at a panel point */
export function steelTrussJoint(r: R<"steelTruss">): Detail {
  const s = r.input.sections;
  const D = new Draw();
  const size = (shape: string) => Number(/HSS(\d+(?:\.\d+)?)/.exec(shape)?.[1] ?? 0);
  const chord = size(s.TC.shape);
  const hss = !!chord && [s.BC, s.V, s.D].every((x) => !x || size(x.shape));
  if (!hss) {
    cut(D, -30, 0, 60, 4, "lr");
    D.line([-30, 0.4], [30, 0.4]);
    for (const k of [-1, 1]) for (const o of [3, 6]) D.line([k * o, 4], [k * (o + 26 * 0.57), 4 + 26 * 0.82]);
    D.rect(-10, -0.5, 20, 13);
    for (const x of [-6, -2, 2, 6]) boltEnd(D, [x, 2], 0.375);
    D.note(r.callout, [20, 2]);
    D.note("Gusset plate, bolts and welds per the truss connection design", [8, 10]);
    D.note("Member centroids meet at the panel point", [0, 4]);
    return D.done("Steel truss joint", r.mark);
  }
  const c = size(s.BC.shape);
  const w = size((s.D ?? s.V ?? s.BC).shape);
  // bottom chord with a vertical and a diagonal welded to its face; bearing end beside it
  cut(D, -26, 0, 60, c, "lr");
  for (const y of [0.25, c - 0.25]) D.line([-26, y], [34, y], true);
  if (s.V) cut(D, -w / 2, c, w, 22, "t");
  const [dx, dy] = [0.707, 0.707];
  const x1 = w / 2 + 0.75;
  D.line([x1, c], [x1 + 24 * dx, c + 24 * dy]);
  D.line([x1 + w / dy, c], [x1 + w / dy + 24 * dx, c + 24 * dy]);
  brk(D, [x1 + 24 * dx, c + 24 * dy], [x1 + w / dy + 24 * dx, c + 24 * dy]);
  D.note(`Chord ${s.BC.shape} bottom, ${s.TC.shape} top (${s.BC.grade})`, [-18, c / 2]);
  if (s.V) D.note(`Vertical ${s.V.shape} (${s.V.grade})`, [-w / 2, c + 14]);
  if (s.D) D.note(`Diagonal ${s.D.shape} (${s.D.grade})`, [x1 + w / dy + 15 * dx, c + 15 * dy]);
  const tw = Number(
    /x(\d+)\/(\d+)$/
      .exec((s.D ?? s.BC).shape)
      ?.slice(1)
      .reduce((a, b) => String(Number(a) / Number(b))) ?? 0,
  );
  D.note(
    `Webs coped to the chord and welded all around, E70XX fillet${tw ? `, ${inch(tw)} min. (wall thickness)` : ""}`,
    [x1 + w / dy, c],
  );
  D.note('3/4" min. gap between webs', [w / 2 + 0.4, c]);
  if (s.EV) D.note(`End vertical ${s.EV.shape}; cap all open ends with 1/4" plates`, [28, c]);
  D.footnote(
    `Trusses @ ${fmtFtIn(r.input.spacing)} o.c., ${fmtFtIn(r.input.span)} span; shop drawings for review before fabrication`,
  );
  return D.done("Welded steel truss joint", r.mark);
}

/** deck or floor ledger on a concrete or masonry wall */
export function ledgerOnWall(r: R<"ledger">): Detail | undefined {
  const g = r.input;
  if (g.support.kind === "wood") return undefined;
  const D = new Draw();
  const [lb, ld] = dressed(g.ledger.size);
  const f = g.fastener;
  const cmu = g.support.kind === "cmu";
  const t = Math.max(8, g.support.embed + 2);
  if (cmu) {
    D.rect(-t, -16, t, 40);
    for (let y = -8; y < 24; y += 8) D.line([-t, y], [0, y]);
  } else {
    D.conc(-t, -16, t, 40);
    brk(D, [-t, -16], [0, -16]);
  }
  D.wood(0, 0, lb, ld);
  // joist in its hanger, decking over
  cut(D, lb, ld - 9.25, 32, 9.25, "r");
  D.line([lb, ld - 9.5], [lb + 2.5, ld - 9.5]);
  D.line([lb + 2.5, ld - 9.5], [lb + 2.5, ld - 2.5]);
  for (let x = 0; x < 32; x += 6) D.rect(x, ld, 5.5, 1);
  for (const y of [2.5, ld - 2.5]) {
    if (f.type === "bolt") {
      D.line([-g.support.embed, y - f.D / 2], [lb + 0.9, y - f.D / 2]);
      D.line([-g.support.embed, y + f.D / 2], [lb + 0.9, y + f.D / 2]);
      D.rect(-g.support.embed - f.D / 2, y - f.D, f.D / 2, 2 * f.D);
      D.rect(lb, y - 1, 0.2, 2);
      D.rect(lb + 0.2, y - f.D, 0.5, 2 * f.D);
    } else boltSide(D, -g.support.embed, lb, y, f.D);
  }
  D.line([-0.15, -1], [-0.15, ld + 4], true);
  D.note(`${g.ledger.size} ${g.ledger.species} ${g.ledger.grade} ledger, preservative treated`, [lb / 2, ld * 0.55]);
  D.note(
    `${inch(f.D)} dia. ${f.type === "bolt" ? "anchor bolts" : "lag screws"}${f.label ? ` (${f.label})` : ""} @ ${fmt(f.spacing, 0)}" o.c. staggered, ${inch(g.support.embed)} embed., nut and washer`,
    [-g.support.embed * 0.6, 2.5],
  );
  D.note("Flashing behind and over the ledger", [-0.15, ld + 3]);
  D.note("Joists in hangers per the connection schedule", [lb + 2.5, ld * 0.35]);
  D.note(cmu ? "Grouted CMU wall" : "Concrete wall per plan", [-t * 0.6, -11]);
  D.dim([-g.support.embed, -16], [0, -16], -4, inch(g.support.embed));
  D.footnote(
    `Fasteners and hangers in contact with treated wood: hot-dip galvanized or stainless steel; stagger top and bottom bolts`,
  );
  return D.done(`Ledger on ${cmu ? "CMU" : "concrete"} wall`, r.mark);
}

/** a stringer in side view from the floor up its first steps, or its last ones to the framing at the head, in */
function stringer(D: Draw, r: R<"stair">, from: number, to: number, x0: number, y0: number) {
  const s = r.input;
  const { r: R, t, cos, pitch } = r.flight;
  const slope = R / t;
  const TH = 1;
  const X = (x: number) => x + x0;
  const Y = (y: number) => y + y0;
  /** underside */
  const under = (x: number) => slope * x + R - TH - r.depth / cos;
  const line = (a: Pt, b: Pt, hidden = false) => D.line([X(a[0]), Y(a[1])], [X(b[0]), Y(b[1])], hidden);
  const lumber = s.treads && dressed(s.treads.size);
  const treadAt = (i: number) => {
    const x = (i - 1) * t;
    if (lumber) D.wood(X(x), Y(i * R - lumber[0]), Math.min(t, lumber[1]), lumber[0]);
    else D.rect(X(x - TH), Y(i * R - TH), t + TH, TH);
    if (!lumber) D.rect(X(x - TH), Y((i - 1) * R), TH, R - TH);
  };
  for (let i = from; i <= to; i++) {
    treadAt(i);
    if (s.cut) {
      line([(i - 1) * t, i === 1 ? 0 : (i - 1) * R - TH], [(i - 1) * t, i * R - TH]);
      line([(i - 1) * t, i * R - TH], [i * t, i * R - TH]);
    }
  }
  /** the end of the stringer square to its slope, at the inner corner of the notch at step i */
  const square = (i: number): [Pt, Pt] => {
    const x = i * t;
    const y = s.cut ? i * R - TH : under(x) + r.depth / cos;
    return [
      [X(x), Y(y)],
      [X(x + (r.throat * R) / pitch), Y(y - (r.throat * t) / pitch)],
    ];
  };
  return { under, line, square, slope, X, Y };
}

const stringerNote = (r: R<"stair">) =>
  `(${r.input.stringers}) ${r.design.mat.label} ${r.input.cut ? "cut" : "solid"} stringers @ ${inch(r.spacing * 12)} o.c.`;
/** what the calculation counts on under the notches, rounded down to the sixteenth */
const least = (r: R<"stair">) => `${inch(Math.floor(r.throat * 16) / 16)} min.`;
const treadsNote = (r: R<"stair">) =>
  r.input.treads
    ? `${r.input.treads.size} ${r.input.treads.species} ${r.input.treads.grade} treads on a tread angle at each stringer`
    : `${r.input.finish}; 10d nails: (3) horizontal face, (2) vertical face, each stringer`;

/** the foot of a flight on its 2x4 plate: on a thickened slab, as on the engineer's typical, or on blocked framing */
export function stairFoot(r: R<"stair">, p: Project): Detail {
  const s = r.input;
  const D = new Draw();
  const n = Math.min(3, r.flight.treads);
  const spec = p.members.find((m) => m.id === r.id);
  const framed = !!spec && spec.kind === "stair" && footOnFraming(p, spec);
  const k = stringer(D, r, 1, n, 0, 0);
  // level cut on the floor, over the plate
  const toe = Math.max(4, -k.under(0) / k.slope);
  k.line([4, 0], [toe, 0]);
  if (!s.cut) k.line([0, 0], [0, r.flight.r - 1]);
  D.wood(0.5, 0, 3.5, 1.5);
  const [a, b] = k.square(n);
  if (!s.cut) k.line([0, r.flight.r - 1], a);
  k.line([toe, 0], b);
  brk(D, a, b);
  const { r: R, t, pitch } = r.flight;
  const x1 = Math.max(b[0], 30);
  if (framed) {
    D.rect(-16, -0.75, x1 + 16, 0.75);
    cut(D, -16, -10, x1 + 16, 9.25, "lr");
    D.wood(0.75, -10, 3, 9.25);
    D.note("2x4 plate, 16d common nails at 16 in. o.c. to the blocking", [2.25, 0.75]);
    D.note("Solid 4x blocking between the joists under the plate", [2.25, -6]);
    D.note("Floor sheathing and joists per plan", [x1 * 0.7, -5]);
  } else {
    // the thickened slab under the plate
    D.conc(-8, -12, 24, 12);
    D.conc(-22, -4, 14, 4);
    D.conc(16, -4, Math.max(8, x1 - 16), 4);
    D.anchor(2.25, 2, -3.5, 0.5, "hook");
    D.line([-5, -9], [13, -9]);
    for (const x of [-4.4, 4, 12.4]) D.circle([x, -8.4], 0.25);
    D.note(
      "Cont. P.T. 2x4 plate w/ 1/2 in. dia. A307 bolts at 24 in. o.c., 3-1/2 in. embedment, nut and washer",
      [3.6, 0.75],
    );
    D.note('Thickened slab with #4 @ 9" o.c. each way, 3 in. clear; extend the full width of the stair', [9, -9]);
    D.note("Slab on grade per plan", [x1 - 4, -2]);
    D.dim([-8, -12], [16, -12], -5, "2'-0\"");
    D.dim([-8, -12], [-8, 0], 18, "12 in.");
  }
  D.note(stringerNote(r), [t * 1.5 + 2.5, k.under(t * 1.5 + 2.5) + 2]);
  D.note(treadsNote(r), [t * 1.4, 2 * R - 0.4]);
  D.note("Simpson A23 clips, (3) each stringer", [0, 3]);
  if (s.cut) {
    const e: Pt = [t + (r.throat * R) / pitch, R - 1 - (r.throat * t) / pitch];
    D.line([t, R - 1], e, true);
    D.note(`${least(r)} under the notches`, [(t + e[0]) / 2, (R - 1 + e[1]) / 2]);
  }
  D.dim([0, n * R], [t, n * R], 4, inch(t));
  D.dim([-1, 0], [-1, R], 6, inch(R));
  D.footnote("All risers of equal height, all treads of equal depth");
  return D.done(framed ? "Stair stringer at floor framing" : "Stair stringer at slab", r.mark);
}

/** the head of a flight hung on the framing of the opening */
export function stairHead(r: R<"stair">): Detail {
  const s = r.input;
  const D = new Draw();
  const { r: R, t } = r.flight;
  const N = r.flight.treads;
  const n0 = Math.max(1, N - 1);
  // the face of the header at x = 0, the floor above at y = 0
  const run = N * t;
  const rise = s.rise * 12;
  const k = stringer(D, r, n0, N, -run, -rise);
  const y = (x: number) => k.under(x) - rise;
  // plumb cut against the header
  const top = s.cut ? -R - 1 : k.under(run) + r.depth * Math.hypot(1, k.slope) - rise;
  D.line([0, y(run)], [0, top]);
  const [a, b] = k.square(n0 - 1);
  if (!s.cut) D.line(a, [0, top]);
  D.line(b, [0, y(run)]);
  brk(D, a, b);
  const low = Math.min(-11, y(run) - 2);
  D.wood(0, low, 3.5, -low - 0.75);
  cut(D, 3.5, -10, 24, 9.25, "r");
  D.rect(-1, -0.75, 28, 0.75);
  D.rect(-1, -R, 1, R - 0.75);
  slopedHanger(D, y(run), top, k.slope);
  D.note("Header or beam of the opening per plan", [1.75, low + 1.5]);
  D.note("Hanger per connection schedule, each stringer, all nail holes filled", [-2.2, y(run) + 1.2]);
  const x = b[0] / 2;
  D.note(stringerNote(r), [x, y(x + run) + 2]);
  D.note(treadsNote(r), [-t * 0.55, -R - 0.4]);
  D.note("Joists per plan or 3x blocking", [15, -6]);
  D.note(`Plumb cut ${inch(Math.floor((top - y(run)) * 16) / 16)} deep, tight to the header`, [-0.2, top - 1.5]);
  D.dim([-1, -R], [-1, 0], 6, inch(R));
  D.footnote("All risers of equal height, all treads of equal depth");
  return D.done("Stair stringer at head", r.mark);
}

/** a hanger with its seat along the underside of the stringer */
function slopedHanger(D: Draw, y0: number, y1: number, slope: number) {
  const L = 3;
  D.line([0, y0 - 0.25], [-L, y0 - L * slope - 0.25]);
  D.line([-L, y0 - L * slope - 0.25], [-L, Math.min(y1, y0 + (y1 - y0) * 0.75) - L * slope]);
  heads(
    D,
    [0.25, 0.5, 0.75].map((f): Pt => [-1.4, y0 - 1.4 * slope + (y1 - y0) * f * 0.75]),
  );
}
