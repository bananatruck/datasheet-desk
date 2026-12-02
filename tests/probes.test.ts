import { describe, expect, it } from "vitest";
import { toMarkdown } from "../src/analysis/datasheet.ts";
import { aucReaches } from "../src/analysis/probes.ts";
import { analyse } from "../src/analysis/report.ts";
import { seededRandom } from "../src/analysis/stats.ts";
import { tableFromText } from "../src/analysis/table.ts";
import type { Report } from "../src/analysis/types.ts";

const today = new Date("2026-12-01T00:00:00Z");

function check(csv: string, target: string): Report {
  const t = tableFromText(csv);
  return analyse(t, t.header.indexOf(target), { fileName: "t.csv", today });
}

/** A file with its own split column; shift moves the test rows' "x" by that many standard deviations. */
function splitFile(n: number, shift: number, seed = 5): string {
  const rnd = seededRandom(seed);
  const lines = ["x,colour,noise,y,split"];
  for (let i = 0; i < n; i++) {
    const test = rnd() < 0.25;
    const x = rnd() * 3.46 + (test ? shift : 0); // uniform with standard deviation about 1
    lines.push([x.toFixed(4), ["red", "green", "blue"][Math.floor(rnd() * 3)], rnd().toFixed(4), rnd() < 0.5 ? 1 : 0, test ? "test" : "train"].join(","));
  }
  return lines.join("\n");
}

const shiftFinding = (r: Report) => r.findings.find((f) => f.check === "train-test-shift");

describe("adversarial validation of the file's own split", () => {
  it("detects a test split whose rows are shifted, and names the column responsible", () => {
    const f = shiftFinding(check(splitFile(800, 1.5), "y"))!;
    expect(f.severity).toBe("warning");
    expect(f.value).toMatch(/^out-of-fold AUC 0\.(8|9)\d on 800 rows/);
    expect(f.evidence[0]).toMatch(/^"x" alone: out-of-fold AUC 0\.(8|9)\d$/);
    expect(f.method).toMatch(/5-fold stratified cross-validation \(seed 42\)/);
    expect(f.method).toMatch(/Fitted on all 800 rows\./);
  });

  it("does not warn about a split drawn at random", () => {
    const f = shiftFinding(check(splitFile(800, 0), "y"))!;
    expect(f.severity).toBe("note");
    const auc = Number(/AUC (\d\.\d\d)/.exec(f.value)![1]);
    expect(Math.abs(auc - 0.5)).toBeLessThan(0.1);
  });

  it("states the sample when the file has more rows than the models use", () => {
    const f = shiftFinding(check(splitFile(6000, 1.5), "y"))!;
    expect(f.method).toMatch(/Fitted on 5000 of 6000 rows, a seeded random sample \(seed 42\)/);
    expect(f.value).toMatch(/on 5000 rows/);
  });

  it("says there are not enough rows to tell in a tiny file", () => {
    const r = check(splitFile(30, 1.5), "y");
    expect(shiftFinding(r)).toBeUndefined();
    expect(r.notChecked.some((s) => /not enough rows to tell/.test(s))).toBe(true);
  });

  it("is listed as not checked when the split is the tool's own random split", () => {
    const r = check("x,y\n" + Array.from({ length: 100 }, (_, i) => `${i},${i % 2}`).join("\n"), "y");
    expect(shiftFinding(r)).toBeUndefined();
    expect(r.notChecked.some((s) => s.startsWith("Adversarial validation of the train and test split: the file has no split column"))).toBe(true);
  });

  it("gives the same result on every run", () => {
    const csv = splitFile(500, 0.7);
    expect(shiftFinding(check(csv, "y"))).toEqual(shiftFinding(check(csv, "y")));
  });
});

describe("logistic leakage probes", () => {
  /** "leak" follows the label with a little noise; "noise" does not; "shuffled" is a label drawn independently. */
  function labelled(n: number): string {
    const rnd = seededRandom(17);
    const lines = ["leak,noise,shuffled,y"];
    for (let i = 0; i < n; i++) {
      const y = rnd() < 0.4 ? 1 : 0;
      lines.push([(y * 2 + rnd() * 0.5).toFixed(4), rnd().toFixed(4), rnd() < 0.4 ? "a" : "b", y].join(","));
    }
    return lines.join("\n");
  }

  it("finds a planted leaking column and states both measures in the finding", () => {
    const r = check(labelled(600), "y");
    const s = r.leakageScores.find((x) => x.column === "leak")!;
    expect(s.probeAuc).toBeGreaterThanOrEqual(0.98);
    const f = r.findings.find((x) => x.check === "single-feature-leakage")!;
    expect(f.column).toBe("leak");
    expect(f.value).toMatch(/; logistic probe out-of-fold AUC 1\.00$/);
    expect(f.method).toMatch(/Second measure: A logistic regression on this column alone, scored by 5-fold stratified cross-validation/);
  });

  it("lists the probes among the checks run only when they ran", () => {
    expect(check(labelled(600), "y").checksRun).toContain("logistic leakage probes");
    const csv = "x,y\n" + Array.from({ length: 90 }, (_, i) => `${i % 7},c${i % 25}`).join("\n");
    expect(check(csv, "y").checksRun).not.toContain("logistic leakage probes");
    expect(check(splitFile(800, 0), "y").checksRun).toContain("adversarial validation of the split");
  });

  it("gives about 0.5 for columns unrelated to the label", () => {
    const r = check(labelled(600), "y");
    for (const c of ["noise", "shuffled"]) {
      expect(Math.abs(r.leakageScores.find((x) => x.column === c)!.probeAuc - 0.5)).toBeLessThan(0.1);
    }
  });

  it("explains that the probes need a target with at most 20 classes, or a numeric one", () => {
    const csv = "x,y\n" + Array.from({ length: 90 }, (_, i) => `${i % 7},c${i % 25}`).join("\n");
    const r = check(csv, "y");
    expect(r.leakageScores.every((s) => Number.isNaN(s.probeAuc))).toBe(true);
    expect(r.notChecked.some((s) => /^Logistic leakage probes: they need a target with at most 20 classes, or a number column with more than 20 distinct values, and "y" has 25;/.test(s))).toBe(true);
  });

  it("scores a target with several classes by the mean one-vs-rest AUC, and finds a column that names the class", () => {
    const rnd = seededRandom(53);
    const lines = ["word,noise,y"];
    const names = ["red", "green", "blue", "grey"];
    for (let i = 0; i < 800; i++) {
      const c = Math.floor(rnd() * 4);
      // "word" names the class in one of two spellings (so it is not a one-to-one rewording), wrong in 1% of rows.
      const word = rnd() < 0.01 ? names[(c + 1) % 4]! : names[c]!;
      lines.push([rnd() < 0.5 ? word : word.toUpperCase(), rnd().toFixed(4), `k${c}`].join(","));
    }
    const r = check(lines.join("\n"), "y");
    const by = (c: string) => r.leakageScores.find((s) => s.column === c)!;
    expect(by("word").probeAuc).toBeGreaterThanOrEqual(0.98);
    expect(by("word").flagged).toBe(true);
    expect(Math.abs(by("noise").probeAuc - 0.5)).toBeLessThan(0.1);
    const f = r.findings.find((x) => x.check === "single-feature-leakage" && x.column === "word")!;
    expect(f.method).toMatch(/Second measure: One logistic regression per target class against the rest, on this column alone, each scored by 5-fold stratified cross-validation \(seed 42\); the probe AUC is the mean of their out-of-fold AUCs over the 4 classes with at least 10 rows/);
    expect(r.checksRun).toContain("logistic leakage probes");
  });

  it("says there are not enough rows to tell when a class is too small", () => {
    const csv = "x,y\n" + Array.from({ length: 40 }, (_, i) => `${i},${i < 5 ? 1 : 0}`).join("\n");
    const r = check(csv, "y");
    expect(r.notChecked).toContain("Logistic leakage probes: not enough rows to tell (each target value needs at least 10 rows).");
  });
});

describe("adversarial model with many inputs", () => {
  it("adds up a modest shift spread over many columns, none strong alone", () => {
    const rnd = seededRandom(23);
    const normal = () => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());
    const cols = Array.from({ length: 40 }, (_, c) => `f${c}`);
    const lines = [[...cols, "y", "split"].join(",")];
    for (let i = 0; i < 2000; i++) {
      const test = rnd() < 0.3;
      // The first 12 columns move by 0.3 standard deviations in the test rows; the other 28 do not move.
      const xs = cols.map((_, c) => (normal() + (test && c < 12 ? 0.3 : 0)).toFixed(4));
      lines.push([...xs, rnd() < 0.5 ? 1 : 0, test ? "test" : "train"].join(","));
    }
    const f = shiftFinding(check(lines.join("\n"), "y"))!;
    const single = f.evidence.filter((e) => e.includes(" alone: ")).map((e) => Number(/AUC (\d\.\d\d)/.exec(e)![1]));
    expect(Math.max(...single)).toBeLessThan(0.65);
    // Two normal clouds 0.3 x sqrt(12) = 1.04 standard deviations apart give an AUC of about 0.77 at the optimum.
    expect(Number(/AUC (\d\.\d\d)/.exec(f.value)![1])).toBeGreaterThanOrEqual(0.72);
    expect(f.severity).toBe("warning");
  });
});

describe("a leak that is not monotone", () => {
  it("is missed by the linear probe and caught by the lookup model's bins", () => {
    const rnd = seededRandom(31);
    const lines = ["x,y"];
    for (let i = 0; i < 1000; i++) {
      const x = rnd() * 100;
      lines.push(`${x.toFixed(3)},${x > 40 && x < 60 ? 1 : 0}`);
    }
    const r = check(lines.join("\n"), "y");
    const s = r.leakageScores.find((c) => c.column === "x")!;
    expect(Math.abs(s.probeAuc - 0.5)).toBeLessThan(0.1);
    expect(s.accuracy).toBeGreaterThanOrEqual(0.95);
    expect(s.flagged).toBe(true);
  });
});

describe("an AUC on the threshold", () => {
  it("is judged on the two-decimal value the finding shows, so 'AUC 0.70' is never called below a 0.7 threshold", () => {
    // Training x = 0..199, test x shifted so the out-of-fold AUC is just under 0.7 before rounding.
    const lines = ["x,y,split"];
    for (let i = 0; i < 200; i++) lines.push(`${i},${i % 2},train`);
    for (let i = 0; i < 100; i++) lines.push(`${(i * 2 + 184 * 0.25 + 0.5).toFixed(3)},${i % 2},test`);
    const f = shiftFinding(check(lines.join("\n"), "y"))!;
    expect(f.value).toMatch(/^out-of-fold AUC 0\.70 /);
    expect(f.severity).toBe("warning");
    expect(f.title).toBe("A classifier can tell the test rows from the training rows (AUC 0.70)");
  });
});

describe("aucReaches", () => {
  it("compares the shown value with the threshold, and a missing AUC never reaches it", () => {
    expect(aucReaches(0.9751, 0.98)).toBe(true);
    expect(aucReaches(0.9749, 0.98)).toBe(false);
    expect(aucReaches(NaN, 0.5)).toBe(false);
  });
});

describe("the models' method text", () => {
  it("says every input, the one-hot features included, is scaled on the training folds", () => {
    const f = shiftFinding(check(splitFile(800, 1.5), "y"))!;
    expect(f.method).toContain("Every input is standardised with the mean and spread of the training folds");
    expect(f.method).toMatch(/one-hot 0\/1 features/);
  });

  it("names the target it left out of adversarial validation, and mentions none when no target was chosen", () => {
    const csv = splitFile(800, 1.5);
    expect(shiftFinding(check(csv, "y"))!.method).toContain('using every column except the target "y" and the split column');
    const t = tableFromText(csv);
    const none = shiftFinding(analyse(t, null, { fileName: "t.csv", today }))!;
    expect(none.method).toContain("using every column except the split column");
    expect(none.evidence.some((e) => e.startsWith('"y" alone'))).toBe(true);
  });
});

describe("a number too large for a double", () => {
  it("is treated as a missing cell by the models instead of erasing the column's signal", () => {
    // "1e400" reads as a number but overflows to Infinity; one such cell used to turn every fold's scaling into NaN.
    const lines = ["x,z,y,split"];
    for (let i = 0; i < 400; i++) {
      const test = i % 4 === 0;
      const x = i === 7 ? "1e400" : (Math.sin(i) + (test ? 2 : 0)).toFixed(3);
      lines.push(`${x},${Math.cos(i * 3).toFixed(3)},${i % 2},${test ? "test" : "train"}`);
    }
    const f = shiftFinding(check(lines.join("\n"), "y"))!;
    expect(f.severity).toBe("warning");
    expect(f.evidence[0]).toMatch(/^"x" alone: out-of-fold AUC (0\.9\d|1\.00)$/);
  });

  it("still separates the split when a column's values are so large their squares overflow", () => {
    const lines = ["x,z,y,split"];
    for (let i = 0; i < 400; i++) {
      const test = i % 4 === 0;
      lines.push(`${test ? "1e200" : "-1e200"},${Math.cos(i * 3).toFixed(3)},${i % 2},${test ? "test" : "train"}`);
    }
    const f = shiftFinding(check(lines.join("\n"), "y"))!;
    expect(f.evidence[0]).toBe('"x" alone: out-of-fold AUC 1.00');
  });
});

describe("a column named like a split that is not used as one", () => {
  it("is named in the not-checked list with the values that stopped it, instead of saying the file has no split column", () => {
    const lines = ["x,y,split"];
    for (let i = 0; i < 100; i++) lines.push(`${i},${i % 2},${i === 50 ? "" : i % 4 === 0 ? "test" : "train"}`);
    lines.push("7,1,unlabelled");
    const r = check(lines.join("\n"), "y");
    expect(shiftFinding(r)).toBeUndefined();
    expect(r.notChecked).toContain(
      'Adversarial validation of the train and test split: column "split" was not used as the split, because besides train and test values it holds "" (empty) and "unlabelled"; the checks used their own random split, whose two sides look alike by construction.',
    );
  });
});

describe("linear leakage probes for a numeric target", () => {
  /** "price" is the target; "total" is price plus a cent of noise, "noise" is unrelated, "size" explains part of it. */
  function numeric(n: number): string {
    const rnd = seededRandom(41);
    const lines = ["size,noise,total,price"];
    for (let i = 0; i < n; i++) {
      const size = rnd() * 10;
      const price = 3 * size + rnd() * 40;
      lines.push([size.toFixed(3), rnd().toFixed(4), (price + (rnd() - 0.5) * 0.02).toFixed(3), price.toFixed(3)].join(","));
    }
    return lines.join("\n");
  }

  it("finds a column that restates a numeric target, by out-of-fold R squared, and leaves unrelated columns near 0", () => {
    const r = check(numeric(800), "price");
    const by = (c: string) => r.leakageScores.find((s) => s.column === c)!;
    expect(by("total").probeR2).toBeGreaterThan(0.99);
    expect(by("total").flagged).toBe(true);
    expect(Math.abs(by("noise").probeR2)).toBeLessThan(0.05);
    // size explains 3^2 x 100/12 = 75 of a variance of 75 + 1600/12 = 208.3: R squared about 0.36.
    expect(by("size").probeR2).toBeGreaterThan(0.28);
    expect(by("size").probeR2).toBeLessThan(0.44);
    expect(by("size").flagged).toBe(false);
    expect(r.leakageScores.every((s) => Number.isNaN(s.probeAuc))).toBe(true);
    const f = r.findings.find((x) => x.check === "single-feature-leakage" && x.column === "total")!;
    expect(f.value).toMatch(/; linear probe out-of-fold R² 1\.00$/);
    expect(f.method).toMatch(/Second measure: A linear regression on this column alone predicts the numeric target, scored by 5-fold cross-validation \(seed 42\) as out-of-fold R²; flagged at 0\.98 or more\./);
    expect(r.checksRun).toContain("linear leakage probes");
    expect(r.notChecked.some((s) => s.startsWith("Logistic leakage probes"))).toBe(false);
    expect(toMarkdown(r)).toContain("| Column | Held-out accuracy | Majority baseline | Normalised gain | Probe R² (5-fold) | Flagged |");
  });

  it("gives the same scores on every run", () => {
    const csv = numeric(300);
    expect(check(csv, "price").leakageScores).toEqual(check(csv, "price").leakageScores);
  });
});
