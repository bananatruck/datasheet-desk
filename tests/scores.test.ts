import { describe, expect, it } from "vitest";
import { scoreCells, SCORE_HEADERS } from "../src/analysis/scores.ts";

describe("single-column score table", () => {
  it("has a probe AUC column with two decimals, and n/a where the probe did not run", () => {
    expect(SCORE_HEADERS).toEqual(["Column", "Held-out accuracy", "Majority baseline", "Normalised gain", "Probe AUC (5-fold)", "Flagged"]);
    expect(scoreCells({ column: "a", accuracy: 0.9984, baseline: 0.8, gain: 0.992, probeAuc: 0.99412, flagged: true })).toEqual(["a", "0.998", "0.800", "0.992", "0.99", "yes"]);
    expect(scoreCells({ column: "b", accuracy: 0.5, baseline: 0.5, gain: 0, probeAuc: NaN, flagged: false })[4]).toBe("n/a");
  });
});
