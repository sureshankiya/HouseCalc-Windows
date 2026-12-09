/**
 * Diagram colours, shared by every sheet diagram (screen, PDF and Word export).
 * Minimal colour: linework black / grey, analysis results (shear, moment, deflection, axial,
 * pressures) and variable loads in one dark-blue accent, dead load grey. Red, green and orange
 * are kept for the PASS / FAIL / warning status only. Fills are light tints, so the diagrams
 * still read when printed in grayscale.
 */

import type { LoadType } from "@/engine/core/loads";

/** the one accent colour for results and variable loads */
const ACCENT = "#1f4e79";

export const DC = {
  ink: "#1a1a1a",
  member: "#37474f",
  support: "#455a64",
  dim: "#616161",
  axis: "#9e9e9e",
  shear: ACCENT,
  moment: ACCENT,
  defl: ACCENT,
  axial: ACCENT,
  tension: ACCENT,
  compression: "#37474f",
  zero: "#9e9e9e",
  concrete: "#757575",
  concreteFill: "#e0e0e0",
  soil: "#757575",
  pressure: ACCENT,
  rebar: "#1a1a1a",
  /** fill opacity of a diagram area under its outline */
  tint: 0.16,
} as const;

/** load colour by type: dead grey, the others the accent (each load is labelled with its type) */
export const LOAD_COLOR: Record<LoadType, string> = {
  D: "#546e7a",
  L: ACCENT,
  Lr: ACCENT,
  S: ACCENT,
  W: ACCENT,
  E: ACCENT,
};

export const loadColor = (t: string) => LOAD_COLOR[t as LoadType] ?? DC.ink;
