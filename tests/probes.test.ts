import { describe, expect, it } from "vitest";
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
