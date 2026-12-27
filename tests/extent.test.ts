import { expect, it } from "vitest";
import { maxOf, minOf } from "@/lib/extent";

it("takes the largest of more values than one call can have as arguments (a big model's diagrams)", () => {
  const v = Array.from({ length: 400_000 }, (_, i) => i - 1000);
  expect(() => Math.max(...v)).toThrow(RangeError);
  expect([minOf(v), maxOf(v), maxOf([], 0)]).toEqual([-1000, 398_999, 0]);
});
