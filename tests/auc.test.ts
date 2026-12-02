import { describe, expect, it } from "vitest";
import { auc } from "../src/analysis/auc.ts";

describe("auc", () => {
  it("is 1 for a perfect ranking, 0 for a reversed one", () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1])).toBe(1);
    expect(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1])).toBe(0);
  });

  it("matches a hand-worked case: 3 of 4 pairs ordered correctly", () => {
    // Positives score 0.35 and 0.8; negatives 0.1 and 0.4. Pairs: (0.35>0.1) yes, (0.35>0.4) no, (0.8>0.1) yes, (0.8>0.4) yes.
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
  });

  it("counts a tie between a positive and a negative as one half", () => {
    // Pairs: (0.5 vs 0.5) half, (0.5 vs 0.2) yes, (0.9 vs 0.5) yes, (0.9 vs 0.2) yes: 3.5 of 4.
    expect(auc([0.5, 0.2, 0.5, 0.9], [0, 0, 1, 1])).toBe(0.875);
    expect(auc([1, 1, 1, 1], [0, 1, 0, 1])).toBe(0.5);
  });

  it("does not depend on the order of the rows", () => {
    expect(auc([0.8, 0.1, 0.35, 0.4], [1, 0, 1, 0])).toBe(0.75);
  });

  it("is NaN when one class is absent", () => {
    expect(auc([0.1, 0.2], [1, 1])).toBeNaN();
    expect(auc([], [])).toBeNaN();
  });
});
