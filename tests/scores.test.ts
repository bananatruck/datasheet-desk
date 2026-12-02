import { describe, expect, it } from "vitest";
import { probeColumnNote, scoreCells, scoreHeaders } from "../src/analysis/scores.ts";

describe("single-column score table", () => {
  it("has a probe AUC column with two decimals, and n/a where the probe did not run", () => {
    expect(scoreHeaders({ targetBinned: false })).toEqual(["Column", "Held-out accuracy", "Majority baseline", "Normalised gain", "Probe AUC (5-fold)", "Flagged"]);
    expect(scoreCells({ column: "a", accuracy: 0.9984, baseline: 0.8, gain: 0.992, probeAuc: 0.99412, probeR2: NaN, flagged: true })).toEqual(["a", "0.998", "0.800", "0.992", "0.99", "yes"]);
    expect(scoreCells({ column: "b", accuracy: 0.5, baseline: 0.5, gain: 0, probeAuc: NaN, probeR2: NaN, flagged: false })[4]).toBe("n/a");
    expect(probeColumnNote({ targetBinned: false })).toMatch(/for a target with 3 to 20 classes, the mean of one-vs-rest AUCs/);
  });

  it("shows the linear probe's R squared for a numeric target, and says so in the heading and the note", () => {
    expect(scoreHeaders({ targetBinned: true })[4]).toBe("Probe R² (5-fold)");
    expect(probeColumnNote({ targetBinned: true })).toMatch(/^Probe R² is the out-of-fold R squared of a linear regression/);
    expect(scoreCells({ column: "c", accuracy: 0.4, baseline: 0.2, gain: 0.25, probeAuc: NaN, probeR2: 0.3614, flagged: false })[4]).toBe("0.36");
    expect(scoreCells({ column: "d", accuracy: 0.2, baseline: 0.2, gain: 0, probeAuc: NaN, probeR2: -0.0012, flagged: false })[4]).toBe("0.00");
    expect(scoreCells({ column: "e", accuracy: 0.2, baseline: 0.2, gain: 0, probeAuc: NaN, probeR2: -0.031, flagged: false })[4]).toBe("-0.03");
  });
});
