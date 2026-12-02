import { describe, expect, it } from "vitest";
import { stratifiedFolds } from "../src/analysis/folds.ts";
import { crossValidatedAuc, encodeColumn, fitLogistic, predictLogit } from "../src/analysis/model.ts";
import { profileColumn } from "../src/analysis/profile.ts";
import { seededRandom } from "../src/analysis/stats.ts";
import { tableFromText } from "../src/analysis/table.ts";

function encoded(csv: string) {
  const t = tableFromText(csv);
  const rows = Int32Array.from({ length: t.rowCount }, (_, i) => i);
  return encodeColumn(profileColumn(t, 0), t.columns[0]!, rows);
}

describe("feature encoding", () => {
  it("standardises a number column and adds a missing flag when cells are missing", () => {
    const { features, skipped } = encoded("x\n1\n2\nNA\n5\n");
    expect(skipped).toBeNull();
    expect(features.features).toHaveLength(2);
    const [v] = features.features;
    const mean = v!.reduce((a, b) => a + b, 0) / v!.length;
    const sd = Math.sqrt(v!.reduce((a, b) => a + (b - mean) ** 2, 0) / v!.length);
    expect(mean).toBeCloseTo(0, 12);
    expect(sd).toBeCloseTo(1, 12);
  });

  it("one-hot encodes a low-cardinality text column, missing counted as a value", () => {
    expect(encoded("c\na\nb\nc\nNA\n").features.features).toHaveLength(4);
  });

  it("gives no features for a constant column, and says why", () => {
    expect(encoded("c\nx\nx\nx\n")).toEqual({ features: { column: "c", features: [] }, skipped: "constant" });
  });

  it("does not use text with more distinct values than the one-hot limit", () => {
    const csv = "c\n" + Array.from({ length: 30 }, (_, i) => `v${i}`).join("\n");
    expect(encoded(csv).skipped).toBe("too many text values");
  });
});

describe("logistic regression", () => {
  it("learns the direction of a planted signal", () => {
    const rnd = seededRandom(3);
    const n = 400;
    const x = new Float64Array(n);
    const y = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      y[i] = rnd() < 0.5 ? 1 : 0;
      x[i] = (y[i] ? 1 : -1) + rnd() - 0.5;
    }
    const m = fitLogistic([x], y, new Uint8Array(n).fill(1));
    expect(m.weights[0]!).toBeGreaterThan(1);
    const z = predictLogit(m, [x], n);
    expect(z[x.indexOf(Math.max(...x))]!).toBeGreaterThan(0);
  });

  it("finds a planted leaking column out of fold, and gives about 0.5 for a shuffled label", () => {
    const rnd = seededRandom(9);
    const n = 1000;
    const leak = new Float64Array(n);
    const noise = new Float64Array(n);
    const y = new Uint8Array(n);
    const shuffled = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      y[i] = rnd() < 0.4 ? 1 : 0;
      leak[i] = y[i]! * 2 - 1 + (rnd() - 0.5) * 0.2;
      noise[i] = rnd() * 2 - 1;
      shuffled[i] = rnd() < 0.4 ? 1 : 0;
    }
    expect(crossValidatedAuc([leak, noise], y, stratifiedFolds(y, 5, 1), 5)).toBeGreaterThan(0.99);
    // Tolerance 0.08 is more than four standard errors of an AUC on 1,000 rows with a 40/60 split.
    expect(Math.abs(crossValidatedAuc([leak, noise], shuffled, stratifiedFolds(shuffled, 5, 1), 5) - 0.5)).toBeLessThan(0.08);
  });
});
