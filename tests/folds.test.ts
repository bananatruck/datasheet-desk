import { describe, expect, it } from "vitest";
import { sampleRows, stratifiedFolds } from "../src/analysis/folds.ts";

describe("deterministic row sample", () => {
  it("keeps every row when the file is under the cap", () => {
    expect([...sampleRows(4, 10, 1)]).toEqual([0, 1, 2, 3]);
  });

  it("picks cap distinct rows in ascending order, the same for the same seed", () => {
    const a = sampleRows(1000, 50, 3);
    expect(a).toHaveLength(50);
    expect(new Set(a).size).toBe(50);
    expect([...a]).toEqual([...a].sort((x, y) => x - y));
    expect([...sampleRows(1000, 50, 3)]).toEqual([...a]);
    expect([...sampleRows(1000, 50, 4)]).not.toEqual([...a]);
  });
});

describe("stratified folds", () => {
  it("gives every fold the same share of each class, up to one row", () => {
    const labels = Array.from({ length: 103 }, (_, i) => (i < 23 ? 1 : 0));
    const folds = stratifiedFolds(labels, 5, 7);
    for (let f = 0; f < 5; f++) {
      const pos = labels.filter((y, i) => y === 1 && folds[i] === f).length;
      const neg = labels.filter((y, i) => y === 0 && folds[i] === f).length;
      expect(pos === 4 || pos === 5).toBe(true);
      expect(neg === 16).toBe(true);
    }
  });

  it("is stable across runs", () => {
    const labels = Array.from({ length: 40 }, (_, i) => i % 3 === 0 ? 1 : 0);
    expect([...stratifiedFolds(labels, 5, 1)]).toEqual([...stratifiedFolds(labels, 5, 1)]);
  });
});
