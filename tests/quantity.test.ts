import { describe, expect, it } from "vitest";
import { parseQuantity as q, unitOf } from "@/lib/quantity";

describe("typed quantities", () => {
  it.each([
    ["12", "ft", 12],
    ["12'", "ft", 12],
    [`12'-6"`, "ft", 12.5],
    [`12' 6 1/2"`, "ft", 12 + 6.5 / 12],
    [`19'-1`, "ft", 19 + 1 / 12],
    [`6"`, "ft", 0.5],
    [`12ft 6in`, "ft", 12.5],
    [`12’–6”`, "ft", 12.5],
    ["(13.2+17.9)/2", "ft", 15.55],
    [`12'-6" + 3'`, "ft", 15.5],
    [`12'-6'`, "ft", 6],
    ["-3.5", "ft", -3.5],
    ["10*12", "ft", 120],
    ["3 1/2", "in", 3.5],
    ["10-1/2", "in", 10.5],
    ['11 7/8"', "in", 11.875],
    ["1'", "in", 12],
    ["2.5k", "lb", 2500],
    ["15*6+80", "lb", 170],
    ["6/12", "pitch", 6],
    ["4:12", "pitch", 4],
    ["1/2", undefined, 0.5],
  ] as const)("%s in %s = %d", (text, unit, v) => expect(q(text, unit)).toBeCloseTo(v, 5));
  it.each([
    ["12'-", "ft"],
    ["abc", "ft"],
    ["3+", "ft"],
    ["(3", "ft"],
    ["1/0", "ft"],
    ["2k", "ft"],
    [`6"`, undefined],
    ["", "ft"],
    ["3@12", "ft"],
    ["12 12", "ft"],
  ] as const)("%s in %s is not a value", (text, unit) => expect(q(text, unit)).toBeUndefined());
  it("reads the unit from the label", () => {
    expect(
      [
        "Height (ft)",
        "Blocking interval (ft, 0 = none)",
        "Bearing A (in)",
        "P (lb)",
        "Roof pitch (in 12)",
        "Pitch (in/12)",
        "Lower roof rise (in/ft)",
        "K_e",
      ].map(unitOf),
    ).toEqual(["ft", "ft", "in", "lb", "pitch", "pitch", undefined, undefined]);
  });
});
