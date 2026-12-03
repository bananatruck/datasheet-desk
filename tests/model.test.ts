import { describe, expect, it } from "vitest";
import { stratifiedFolds } from "../src/analysis/folds.ts";
import { crossValidatedAuc, crossValidatedR2, encodeColumn, fitLogistic, predictLogit, scaleOnTraining } from "../src/analysis/model.ts";
import { profileColumn } from "../src/analysis/profile.ts";
import { seededRandom } from "../src/analysis/stats.ts";
import { tableFromText } from "../src/analysis/table.ts";

function encoded(csv: string) {
  const t = tableFromText(csv);
  const rows = Int32Array.from({ length: t.rowCount }, (_, i) => i);
  return encodeColumn(profileColumn(t, 0), t.columns[0]!, rows);
}

describe("feature encoding", () => {
  it("keeps a number column's values, with missing cells left open and flagged", () => {
    const { features, skipped } = encoded("x\n1\n2\nNA\n5\n");
    expect(skipped).toBeNull();
    expect([...features.features[0]!]).toEqual([1, 2, NaN, 5]);
    expect([...features.features[1]!]).toEqual([0, 0, 1, 0]);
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

describe("scaling inside a fold", () => {
  it("imputes and standardises with training rows only, so held-out values change nothing but themselves", () => {
    const train = Uint8Array.from([1, 1, 1, 1, 0, 0]);
    const a = scaleOnTraining(Float64Array.from([1, 2, NaN, 5, 100, NaN]), train)!;
    const b = scaleOnTraining(Float64Array.from([1, 2, NaN, 5, -7, 3]), train)!;
    // Training mean of 1, 2, 5 is 8/3; the missing training cell takes it, then mean 0 and sd 1 over the training rows.
    const trainVals = [...a].slice(0, 4);
    const mean = trainVals.reduce((x, y) => x + y, 0) / 4;
    const sd = Math.sqrt(trainVals.reduce((x, y) => x + (y - mean) ** 2, 0) / 4);
    expect(mean).toBeCloseTo(0, 12);
    expect(sd).toBeCloseTo(1, 12);
    expect([...a].slice(0, 4)).toEqual([...b].slice(0, 4));
    expect(a[5]).toBeCloseTo(0, 12); // a missing held-out cell takes the training mean, which scales to 0
    expect(scaleOnTraining(Float64Array.from([3, 3, 3, 3, 9, 1]), train)).toBeNull();
  });

  it("standardises values whose squares overflow a double", () => {
    // (1e200)^2 is Infinity; the training spread must still come out finite.
    const train = Uint8Array.from([1, 1, 1, 1, 0]);
    expect([...scaleOnTraining(Float64Array.from([-1e200, 1e200, -1e200, 1e200, 3e200]), train)!]).toEqual([-1, 1, -1, 1, 3]);
    expect([...scaleOnTraining(Float64Array.from([-1, 1, -1, 1, 3]), train)!]).toEqual([-1, 1, -1, 1, 3]);
    expect([...scaleOnTraining(Float64Array.from([-1.7e308, 1.7e308, -1.7e308, 1.7e308, 0]), train)!]).toEqual([-1, 1, -1, 1, 0]);
    // A missing training cell takes the training mean, which must not overflow on the way either.
    expect([...scaleOnTraining(Float64Array.from([1.7e308, 1.7e308, NaN, -1.7e308, 0]), train)!].map((z) => Number.isFinite(z))).toEqual([true, true, true, true, true]);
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

  it("stops once the gradient is flat instead of always running every step", () => {
    const rnd = seededRandom(4);
    const n = 2000;
    const x = Float64Array.from({ length: n }, () => rnd() * 2 - 1);
    const y = Uint8Array.from({ length: n }, () => (rnd() < 0.5 ? 1 : 0));
    const m = fitLogistic([x], y, new Uint8Array(n).fill(1));
    expect(m.iterations).toBeLessThan(40);
    expect(Math.abs(m.weights[0]!)).toBeLessThan(0.2);
  });

  it("converges with many inputs instead of creeping along a tiny step", () => {
    const rnd = seededRandom(8);
    const n = 3000;
    const d = 60;
    const y = Uint8Array.from({ length: n }, () => (rnd() < 0.3 ? 1 : 0));
    const X = Array.from({ length: d }, (_, f) => {
      const x = Float64Array.from({ length: n }, (_, i) => rnd() * 2 - 1 + (f < 5 && y[i] ? 0.4 : 0));
      return scaleOnTraining(x, new Uint8Array(n).fill(1))!;
    });
    const m = fitLogistic(X, y, new Uint8Array(n).fill(1));
    expect(m.iterations).toBeLessThan(150);
    for (let f = 0; f < 5; f++) expect(m.weights[f]!).toBeGreaterThan(0.2);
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

describe("linear probe R squared", () => {
  it("gives the same out-of-fold R squared for a target near the largest or smallest double as for ordinary values", () => {
    // y = (1 + i / 1000) * scale against x = i: sums of y overflow near 1e308 and squares of deviations underflow
    // near 1e-300, yet R squared does not depend on the target's units.
    const n = 100;
    const x = Float64Array.from({ length: n }, (_, i) => i);
    const folds = Uint8Array.from({ length: n }, (_, i) => i % 5);
    const r2 = (scale: number) => crossValidatedR2([x], Float64Array.from({ length: n }, (_, i) => (1 + i / 1000) * scale), folds, 5);
    const ordinary = r2(1);
    expect(ordinary).toBeGreaterThan(0.99);
    for (const scale of [1e308 / 1.1, 1e200, 1e160, 1e-160, 1e-200, 1e-300]) expect(r2(scale)).toBeCloseTo(ordinary, 9);
  });
});
