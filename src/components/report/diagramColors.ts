/**
 * Diagram colours, shared by every sheet diagram, the 3D view and the exports: one colour per analysis
 * quantity (shear blue, moment orange, deflection teal, axial purple) and per load type. The sets are
 * checked for colour-blind separation; every curve and load is labelled as well, so a grayscale print
 * still reads. Green, amber and red stay reserved for PASS / warning / FAIL.
 */

import type { LoadType } from "@/engine/core/loads";

export const DC = {
  ink: "#1a1a1a",
  member: "#37474f",
  support: "#455a64",
  dim: "#616161",
  axis: "#9e9e9e",
  shear: "#2563eb",
  moment: "#d9480f",
  defl: "#0d9488",
  axial: "#a21caf",
  tension: "#2563eb",
  compression: "#d9480f",
  zero: "#9e9e9e",
  concrete: "#757575",
  concreteFill: "#e0e0e0",
  soil: "#757575",
  pressure: "#2563eb",
  rebar: "#7f1d1d",
  /** fill opacity of a diagram area under its outline */
  tint: 0.16,
} as const;

export const LOAD_NAME: Record<LoadType, string> = {
  D: "Dead",
  L: "Live",
  Lr: "Roof live",
  S: "Snow",
  W: "Wind",
  E: "Seismic",
};
/** load colour by type (each load is labelled with its type) */
export const LOAD_COLOR: Record<LoadType, string> = {
  D: "#5b6b7f",
  L: "#2563eb",
  Lr: "#d9480f",
  S: "#0d9488",
  W: "#a21caf",
  E: "#a16207",
};

export const loadColor = (t: string) => LOAD_COLOR[t as LoadType] ?? DC.ink;
