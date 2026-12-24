/**
 * Shear walls at an angle to X and Y. Such a wall resists a force along a line by its projected length: with the
 * angle θ between them it takes V = F / cos θ along its own length for its share F of the line force.
 * Walls that are not parallel to X or Y make a nonparallel system (ASCE 7 Table 12.3-1, horizontal irregularity
 * Type 5): 100 % of the seismic forces of one direction act with 30 % of the other (§12.5.3.1). Wind acts in one
 * direction, or as 75 % of both together (Fig. 27.3-8, Case 3).
 */

import type { Dir } from "../lateral/analysis";
import type { MemberSpec } from "./schema";

/** the largest force from the two directions, acting apart or, in a nonparallel system, together */
export function bothWays(kind: "seismic" | "wind", x: number, y: number, nonparallel: boolean): number {
  if (!nonparallel) return Math.max(x, y);
  return kind === "seismic" ? Math.max(x + 0.3 * y, 0.3 * x + y) : Math.max(x, y, 0.75 * (x + y));
}

/** a shear wall or panel works along a wall line: its own, or the second one of a wall at an angle */
export const onLine = (m: MemberSpec, lineId: string): boolean =>
  (m.kind === "shearWall" || m.kind === "shearPanel") &&
  (m.lineId === lineId || (m.kind === "shearWall" && m.skew?.lineId === lineId));

/** the part of a wall's length and strength that works along X or Y */
export function along(m: MemberSpec, dir: Dir): number {
  if (m.kind !== "shearWall" || !m.skew) return 1;
  const a = (m.skew.angle * Math.PI) / 180;
  return Math.abs(dir === "X" ? Math.cos(a) : Math.sin(a));
}
