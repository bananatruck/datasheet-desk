import { describe, expect, it } from "vitest";
import { nameTokens } from "../src/analysis/basics.ts";
import { findSplitColumn, guessTarget, isIdName, makeSplit } from "../src/analysis/context.ts";
import { toMarkdown } from "../src/analysis/datasheet.ts";
import { totalVariation } from "../src/analysis/dates.ts";
import { normalisedGain } from "../src/analysis/leakage.ts";
import { analyse, profileTable } from "../src/analysis/report.ts";
import { binOf, quantileCuts, seededRandom } from "../src/analysis/stats.ts";
import { tableFromText } from "../src/analysis/table.ts";
import type { CheckId, Report } from "../src/analysis/types.ts";

const today = new Date("2026-12-01T00:00:00Z");

function check(csv: string, target: string | null = null): Report {
  const t = tableFromText(csv);
  const idx = target === null ? null : t.header.indexOf(target);
  return analyse(t, idx, { fileName: "t.csv", today });
}

const of = (r: Report, c: CheckId) => r.findings.filter((f) => f.check === c);

/** n rows built by a row function, with a header. */
function csvOf(header: string[], n: number, row: (i: number, rnd: () => number) => (string | number)[]): string {
  const rnd = seededRandom(99);
  const lines = [header.join(",")];
  for (let i = 0; i < n; i++) lines.push(row(i, rnd).join(","));
  return lines.join("\n");
}

describe("helpers", () => {
  it("cuts quantiles and finds bins", () => {
    const cuts = quantileCuts([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5);
    expect(cuts).toEqual([3, 5, 7, 9]);
    expect(binOf(cuts, 1)).toBe(0);
    expect(binOf(cuts, 3)).toBe(1);
    expect(binOf(cuts, 10)).toBe(4);
    expect(quantileCuts([4, 4, 4, 4], 4)).toEqual([]);
  });

  it("repeats the same random sequence for the same seed", () => {
    const a = seededRandom(5);
    const b = seededRandom(5);
    for (let i = 0; i < 5; i++) expect(a()).toBe(b());
  });

  it("computes normalised gain and total variation", () => {
    expect(normalisedGain(1, 0.5)).toBe(1);
    expect(normalisedGain(0.5, 0.5)).toBe(0);
    expect(normalisedGain(1, 1)).toBe(0);
    expect(totalVariation([5, 5], [10, 0])).toBe(0.5);
  });

  it("splits column names into words and spots id names", () => {
    expect(nameTokens("monthlySpend_USD")).toEqual(["monthly", "spend", "usd"]);
    expect(isIdName("user_id")).toBe(true);
    expect(isIdName("ID")).toBe(true);
    expect(isIdName("customerId")).toBe(true);
    expect(isIdName("idea")).toBe(false);
    expect(isIdName("valid")).toBe(false);
    expect(isIdName("VALID")).toBe(false);
    expect(isIdName("PAID")).toBe(false);
    expect(isIdName("customerID")).toBe(true);
    expect(isIdName("User_ID")).toBe(true);
    expect(isIdName("UUID")).toBe(true);
  });

  it("guesses the target by name, else the last column", () => {
    expect(guessTarget(["a", "Label", "b"])).toBe(1);
    expect(guessTarget(["a", "b"])).toBe(1);
    expect(guessTarget([])).toBeNull();
  });

  it("recognises a split column only when it holds train and test values", () => {
    expect(findSplitColumn(tableFromText("x,split\n1,train\n2,test\n"))).toBe(1);
    expect(findSplitColumn(tableFromText("x,split\n1,train\n2,other\n"))).toBeNull();
  });
});

describe("label leakage", () => {
  it("flags a column that copies the target through numbers", () => {
    const r = check(csvOf(["noise", "leak", "y"], 400, (i, rnd) => { const y = rnd() < 0.5 ? 1 : 0; return [Math.floor(rnd() * 9), y * 100 + (i % 7), y]; }), "y");
    expect(of(r, "single-feature-leakage").map((f) => f.column)).toEqual(["leak"]);
    expect(of(r, "single-feature-leakage")[0]!.value).toMatch(/held-out accuracy 1\.000 vs majority baseline/);
  });

  it("does not flag a weak but real feature", () => {
    const r = check(csvOf(["x", "y"], 600, (_i, rnd) => { const x = rnd(); return [x.toFixed(3), rnd() < 0.3 + 0.4 * x ? 1 : 0]; }), "y");
    expect(of(r, "single-feature-leakage")).toEqual([]);
  });

  it("flags a text rewording of the target and not as plain leakage", () => {
    const r = check(csvOf(["status", "y"], 100, (_i, rnd) => { const y = rnd() < 0.5 ? 1 : 0; return [y ? "yes-churn" : "stayed", y]; }), "y");
    expect(of(r, "target-rewording")).toHaveLength(1);
    expect(of(r, "single-feature-leakage")).toEqual([]);
  });

  it("does not call a near-constant column a rewording of an imbalanced target", () => {
    const r = check(csvOf(["note", "x", "label"], 3000, (i, rnd) => [rnd() < 0.998 ? "common" : "rare", i % 5, rnd() < 0.998 ? "ok" : "bad"]), "label");
    expect(of(r, "target-rewording")).toEqual([]);
  });

  it("measures the target's missing cells, distinct values and top value with the same rule, and features keep the tokens", () => {
    // 30 "None" and 10 "Mild" targets; "prior" holds the same words but is a feature.
    const t = tableFromText(csvOf(["x", "prior", "severity"], 40, (i) => [i, i < 30 ? "None" : "Mild", i < 30 ? "None" : "Mild"]).replace("\n0,None,None", "\n0,None,"));
    const profiles = profileTable(t);
    const r = analyse(t, 2, { fileName: "t.csv", today, profiles });
    const sev = r.columnSummaries.find((c) => c.name === "severity")!;
    expect([sev.missing, sev.distinct, sev.topValue]).toEqual([1, 2, "None"]);
    expect(of(r, "missing-values").map((f) => [f.column, f.value])).toEqual([
      ["prior", "30 of 40 rows"],
      ["severity", "1 of 40 rows"],
    ]);
    expect(of(r, "missing-values")[1]!.method).toMatch(/^Counts empty cells only: in the target column, words such as "None" or "NA" are classes\./);
    // The same cached profiles, with another target: "severity" is a feature again and its tokens count as missing.
    const r2 = analyse(t, 1, { fileName: "t.csv", today, profiles });
    expect(r2.columnSummaries.find((c) => c.name === "severity")!.missing).toBe(30);
    expect(r2.columnSummaries.find((c) => c.name === "prior")!.missing).toBe(0);
  });

  it("keeps target values such as None and NA as classes; only empty target cells are missing", () => {
    const r = check(csvOf(["x", "severity"], 40, (i) => [i, ["None", "Mild", "Severe", "None"][i % 4]!]), "severity");
    expect(r.targetClasses).toEqual([{ label: "None", count: 20 }, { label: "Mild", count: 10 }, { label: "Severe", count: 10 }]);
    const r2 = check("x,region\n1,NA\n2,EU\n3,\n", "region");
    expect(r2.targetClasses).toEqual([{ label: "NA", count: 1 }, { label: "EU", count: 1 }]);
  });

  it("bins a numeric target with many values and still finds a copy", () => {
    const r = check(csvOf(["copy", "noise", "price"], 500, (_i, rnd) => { const p = Math.round(rnd() * 1000); return [p * 2, Math.floor(rnd() * 5), p]; }), "price");
    expect(r.targetBinned).toBe(true);
    expect(of(r, "single-feature-leakage").map((f) => f.column)).toEqual(["copy"]);
    expect(r.notChecked.some((n) => n.startsWith("Class imbalance and rewording"))).toBe(true);
  });

  it("flags identifier-like columns but not continuous decimals", () => {
    const r = check(csvOf(["code", "amount", "y"], 100, (i, rnd) => [`K-${1000 + i}`, (rnd() * 100).toFixed(4), i % 2]), "y");
    expect(of(r, "identifier-column").map((f) => f.column)).toEqual(["code"]);
  });

  it("skips leakage for a target with more distinct values than it handles, without failing", () => {
    const r = check(csvOf(["x", "code"], 3000, (i) => [i % 7, `T${i}`]), "code");
    expect(r.leakageScores).toEqual([]);
    expect(r.notChecked[0]).toMatch(/3000 distinct values, more than the 1000/);
  });

  it("handles a header with no rows and a file with one row", () => {
    expect(check("a,b\n", "b").findings).toEqual([]);
    expect(check("a,b\n1,2\n", "b").rows).toBe(1);
  });

  it("says the lookup model was not scored when no held-out row has a target", () => {
    const rows = Array.from({ length: 22 }, (_, i) => (i < 20 ? `${i},${i % 2},train` : `${i},,test`));
    const r = check(["x,y,split", ...rows].join("\n"), "y");
    expect(r.leakageScores.every((s) => Number.isNaN(s.accuracy) && Number.isNaN(s.gain))).toBe(true);
    expect(r.checksRun).not.toContain("single-feature leakage");
    expect(r.notChecked.some((s) => s.startsWith('Single-column lookup model: no test row of the split has a value in "y"'))).toBe(true);
  });

  it("names the training side when only the training rows lack a target and a probe flags a column", () => {
    // 10 training rows with no target, then 60 labelled test rows where "x" separates the classes by size.
    const rows = Array.from({ length: 70 }, (_, i) => (i < 10 ? `${i},,train` : `${i % 2 ? 1000 + i : i},${i % 2 ? "yes" : "no"},test`));
    const r = check(["x,y,split", ...rows].join("\n"), "y");
    const [f] = of(r, "single-feature-leakage");
    expect(f!.column).toBe("x");
    expect(f!.value).toMatch(/^lookup model not scored \(no training row has a target\); logistic probe out-of-fold AUC /);
  });

  it("still checks rewording and runs the probes when only the lookup model lacks held-out labels", () => {
    // 60 labelled training rows where "plan" rewords the target, then 10 test rows with no target.
    const rows = Array.from({ length: 70 }, (_, i) =>
      i < 60 ? `${i % 2 ? "gold" : "basic"},${(i * 7) % 13},${i % 2 ? "yes" : "no"},train` : `basic,${i % 13},,test`,
    );
    const r = check(["plan,noise,y,split", ...rows].join("\n"), "y");
    expect(of(r, "target-rewording").map((f) => f.column)).toEqual(["plan"]);
    expect(r.checksRun).toContain("rewording of the target");
    expect(r.checksRun).toContain("logistic leakage probes");
    expect(r.checksRun).not.toContain("single-feature leakage");
    expect(r.notChecked).toContain('Single-column lookup model: no test row of the split has a value in "y" (or no training row does), so there is nothing to score held out; rewording and the probes, which do not need the split, still ran.');
    const plan = r.leakageScores.find((s) => s.column === "plan")!;
    expect(Number.isNaN(plan.accuracy)).toBe(true);
    expect(plan.probeAuc).toBeGreaterThanOrEqual(0.98);
    expect(plan.flagged).toBe(true);
    expect(r.leakageScores[0]!.column).toBe("plan");
  });

  it("says what it skipped when there is no target", () => {
    const r = check("a,b\n1,2\n3,4\n", null);
    expect(r.leakageScores).toEqual([]);
    expect(r.notChecked[0]).toMatch(/no target column was chosen/);
  });
});

describe("contamination", () => {
  it("counts exact copies, near copies and conflicting labels", () => {
    const csv = ["name,score,y", "Ann,10.01,a", "Bob,20,b", "Bob,20,b", "  ann ,10.02,a", "Cy,30,a", "Cy,30,b"].join("\n");
    const r = check(csv, "y");
    expect(of(r, "exact-duplicates")[0]!.value).toMatch(/^1 extra copy \(/);
    expect(of(r, "near-duplicates")[0]!.value).toMatch(/^1 row \(/);
    expect(of(r, "conflicting-labels")[0]!.value).toBe("1 row");
    expect(of(r, "conflicting-labels")[0]!.evidence[0]).toMatch(/row 6 matches row 5/);
    expect([of(r, "exact-duplicates")[0]!.title, of(r, "near-duplicates")[0]!.title, of(r, "conflicting-labels")[0]!.title]).toEqual([
      "1 row is an exact copy of an earlier row",
      "1 row nearly repeats an earlier row",
      "1 row repeats another row with a different target",
    ]);
  });

  it("uses the file's own split column when there is one", () => {
    const csv = ["x,y,split", "1,a,train", "2,b,train", "1,a,test", "3,b,test"].join("\n");
    const r = check(csv, "y");
    const [f] = of(r, "split-contamination");
    expect(f!.value).toBe("1 exact and 0 near copies among 2 test rows (50.0%)");
    expect(f!.method).toMatch(/column "split"/);
    expect(of(r, "exact-duplicates")[0]!.value).toMatch(/^1 extra/);
  });

  it("finds a row that repeats a row on the other side of the file's own split with a different target", () => {
    // Exact copies already ignore the split column; a conflicting label across the split is the case that matters most.
    const csv = ["x,z,y,split", "1,p,a,train", "2,q,b,train", "1,p,b,test", "3,r,b,test"].join("\n");
    const r = check(csv, "y");
    expect(of(r, "conflicting-labels")[0]?.value).toBe("1 row");
    expect(of(r, "conflicting-labels")[0]?.evidence[0]).toMatch(/row 3 matches row 1 except the target/);
    expect(of(r, "conflicting-labels")[0]?.method).toMatch(/ignoring the split column/);
  });

  it("does not treat rows as copies when a cell holds the character used to join cells", () => {
    const csv = ["a,b,y", "p\u001fq,r,0", "p,q\u001fr,0"].join("\n");
    const r = check(csv, "y");
    expect(of(r, "exact-duplicates")).toEqual([]);
    expect(of(r, "near-duplicates")).toEqual([]);
  });

  it("does not raise a problem titled with zero copies when only the expected count is high", () => {
    // Find rows that the seeded split puts in training, and duplicate one of them onto another training row.
    const base = csvOf(["a", "b"], 60, (i) => [i, i * 3]).split("\n");
    const t = tableFromText(base.join("\n"));
    const r0 = analyse(t, 1, { fileName: "t.csv", today });
    expect(r0.findings.filter((f) => f.check === "split-contamination")).toEqual([]);
    const split = makeSplit(t, null);
    const train = [...split.isTest.keys()].filter((r) => !split.isTest[r]);
    const lines = [...base];
    lines[train[1]! + 1] = lines[train[0]! + 1]!;
    lines[train[2]! + 1] = lines[train[0]! + 1]!;
    const [f] = of(check(lines.join("\n"), "b"), "split-contamination");
    expect(f!.severity).toBe("warning");
    expect(f!.title).toMatch(/^No test row has a copy in the training rows of this split, but about 0\.6 would in a typical random split$/);
  });

  it("reports nothing for a file without duplicates", () => {
    const r = check(csvOf(["a", "b"], 50, (i) => [i, i * 3]), "b");
    expect(of(r, "split-contamination")).toEqual([]);
    expect(of(r, "exact-duplicates")).toEqual([]);
  });
});

describe("basics", () => {
  it("grades missing values by share", () => {
    const csv = csvOf(["a", "b", "y"], 100, (i) => [i % 10 === 0 ? "NA" : i, i % 2 === 0 ? "" : i, i % 3]);
    const r = check(csv, "y");
    const m = of(r, "missing-values");
    expect(m.find((f) => f.column === "a")!.severity).toBe("note");
    expect(m.find((f) => f.column === "b")!.severity).toBe("warning");
    expect(m.find((f) => f.column === "b")!.value).toBe("50 of 100 rows");
  });

  it("finds constant and near-constant columns", () => {
    const r = check(csvOf(["c", "nc", "y"], 200, (i) => ["x", i === 0 ? "rare" : "common", i % 2]), "y");
    expect(of(r, "constant-column").map((f) => f.column)).toEqual(["c"]);
    expect(of(r, "near-constant-column").map((f) => f.column)).toEqual(["nc"]);
  });

  it("finds a few text cells in a number column, with row numbers", () => {
    const r = check(csvOf(["price", "y"], 50, (i) => [i === 3 ? '"1,234"' : i === 9 ? '"$5"' : i + 0.5, i % 2]), "y");
    const [f] = of(r, "mixed-types");
    expect(f!.value).toMatch(/^2 of 50/);
    expect(f!.evidence).toEqual(['"1,234" (row 4)', '"$5" (row 10)']);
  });

  it("states the decimal comma rule in a semicolon-separated file's mixed-type method", () => {
    const csv = "price;y\n" + Array.from({ length: 30 }, (_, i) => `${i === 2 ? "$5" : `${i},5`};${i % 2}`).join("\n");
    const [f] = of(check(csv, "y"), "mixed-types");
    expect(f!.method).toMatch(/in this semicolon-separated file "1,5" is the decimal 1\.5\.$/);
    expect(f!.evidence).toEqual(['"$5" (row 3)']);
  });

  it("applies name rules for impossible values", () => {
    const r = check(csvOf(["age", "pct_done", "lat", "y"], 30, (i) => [i === 2 ? 140 : 30, i === 5 ? 101 : 50, i === 7 ? -91 : 10, i % 2]), "y");
    expect(of(r, "impossible-values").map((f) => `${f.column}:${f.value}`)).toEqual(["age:1 row", "pct_done:1 row", "lat:1 row"]);
    expect(of(r, "impossible-values")[0]!.title).toBe('"age" has 1 value that looks impossible');
  });

  it("applies every rule whose word is in the column name", () => {
    const r = check(csvOf(["amount_pct", "y"], 30, (i) => [i === 4 ? 140 : 20, i % 2]), "y");
    expect(of(r, "impossible-values").map((f) => f.method)).toEqual([expect.stringMatching(/a percentage outside 0 to 100/)]);
  });

  it("flags dates after the day of the check and placeholder dates", () => {
    const r = check(csvOf(["when", "y"], 30, (i) => [i === 1 ? "2031-01-01" : i === 2 ? "1899-12-31" : "2024-05-05", i % 2]), "y");
    expect(of(r, "impossible-values")[0]!.value).toBe("2 rows");
  });

  it("warns about class imbalance below 10%", () => {
    const r = check(csvOf(["x", "y"], 100, (i) => [i, i < 5 ? "rare" : "common"]), "y");
    const [f] = of(r, "class-imbalance");
    expect(f!.severity).toBe("warning");
    expect(f!.title).toMatch(/"rare" is 5\.0% of rows/);
  });

  it("does not call a balanced target with many classes imbalanced", () => {
    const r = check(csvOf(["x", "y"], 240, (i) => [i % 7, `c${i % 12}`]), "y");
    const [f] = of(r, "class-imbalance");
    expect(f!.severity).toBe("note");
    expect(f!.value).toBe("smallest class share 0.083, 1.00 of the balanced share 1/12");
  });

  it("warns when the target drifts with a date column", () => {
    const r = check(csvOf(["d", "y"], 200, (i) => [`2024-${String(1 + Math.floor(i / 20)).padStart(2, "0")}-01`, i < 100 ? 0 : 1]), "y");
    const [f] = of(r, "date-random-split");
    expect(f!.severity).toBe("warning");
    expect(f!.value).toMatch(/^distance 1\.000/);
  });

  it("does not read drift into the order of rows that share one date", () => {
    const r = check(csvOf(["d", "y"], 200, (i) => ["2024-01-01", i < 100 ? 0 : 1]), "y");
    expect(of(r, "date-random-split")).toEqual([]);
  });

  it("says the quarters overlap, not that every row shares one date, when one busy date spans both quarter boundaries", () => {
    // 100 dated rows split 10 / 80 / 10 over three dates: both quarter boundaries fall on the middle date.
    const date = (i: number) => (i < 10 ? "2024-01-01" : i < 90 ? "2024-02-01" : "2024-03-01");
    const r = check(csvOf(["d", "y"], 100, (i) => [date(i), i % 2]), "y");
    expect(of(r, "date-random-split")).toEqual([]);
    expect(r.notChecked.filter((s) => s.startsWith("Dates and random splits:"))).toEqual([
      'Dates and random splits: "d" was not compared, because the rows on one date reach into both the earliest and the latest quarter, so the two groups would share rows and cannot be compared.',
    ]);
  });

  it("names every date column it could not compare and why, and lists the date check as run only when one was compared", () => {
    // "same" has one date; "few" has 30 dated rows; "flat" has one target value on its dated rows; "d" is compared.
    const csv = csvOf(["same", "few", "flat", "d", "y"], 200, (i) => [
      "2024-01-01",
      i < 30 ? `2024-02-${String(1 + (i % 28)).padStart(2, "0")}` : "",
      i % 2 === 0 ? `2024-03-${String(1 + (i % 28)).padStart(2, "0")}` : "",
      `2024-${String(1 + Math.floor(i / 20)).padStart(2, "0")}-01`,
      i % 2,
    ]);
    const r = check(csv, "y");
    expect(of(r, "date-random-split").map((f) => f.column)).toEqual(["d"]);
    expect(r.checksRun).toContain("dates and random splits");
    expect(r.notChecked.filter((s) => s.startsWith("Dates and random splits:"))).toEqual([
      'Dates and random splits: "same" was not compared, because every row with a date and a target shares one date, so the earliest and latest quarters cannot be told apart.',
      'Dates and random splits: "few" was not compared, because only 30 rows have both a date and a target (40 needed).',
      'Dates and random splits: "flat" was not compared, because every row with a date has the same target value; the leakage checks cover a date that only appears with one label.',
    ]);
    const one = check(csvOf(["same", "y"], 200, (i) => ["2024-01-01", i % 2]), "y");
    expect(one.checksRun).not.toContain("dates and random splits");
    expect(one.notChecked.some((s) => s.startsWith('Dates and random splits: "same" was not compared'))).toBe(true);
  });

  it("keeps rows that share a boundary date in the same group", () => {
    // 50 rows a day for four days; the label flips on the third day, so the earliest and latest groups differ fully.
    const r = check(csvOf(["d", "y"], 200, (i) => [`2024-01-0${1 + Math.floor(i / 50)}`, i < 100 ? 0 : 1]), "y");
    const [f] = of(r, "date-random-split");
    expect(f!.value).toMatch(/^distance 1\.000/);
    expect(f!.evidence[0]).toMatch(/^earliest quarter \(2024-01-01 to 2024-01-01, 50 rows\)/);
  });

  it("words the date finding for the file's own split rather than a random one", () => {
    const r = check(csvOf(["d", "y", "split"], 200, (i) => [`2024-${String(1 + Math.floor(i / 20)).padStart(2, "0")}-01`, i < 100 ? 0 : 1, i % 5 === 0 ? "test" : "train"]), "y");
    const [f] = of(r, "date-random-split");
    expect(f!.title).toBe('"d": the target changes over time; 90.0% of dated test rows in the file\'s split come before the latest training row');
    expect(f!.title).not.toMatch(/random/);
  });

  it("counts rows with the wrong number of fields", () => {
    const r = check("a,b,y\n1,2,0\n1,0\n1,2,3,4\n", "y");
    expect(of(r, "ragged-rows")[0]!.evidence).toEqual(["row 2 has 2 fields", "row 3 has 4 fields"]);
  });
});

describe("datasheet", () => {
  it("has every section and states what was not checked", () => {
    const r = check(csvOf(["a|b", "y"], 30, (i) => [i, i % 2]), "y");
    const md = toMarkdown(r);
    for (const h of ["# Datasheet: t.csv", "## What the file contains", "## How it was checked", "## What was found", "## What was not checked"]) {
      expect(md).toContain(h);
    }
    expect(md).toContain("| a\\|b |");
    expect(md).toContain("Whether the labels are correct.");
    expect(md).toContain("A gain of 0 means the column alone is no more accurate on held-out rows than always guessing the most common class");
    expect(md).toContain("| Column | Held-out accuracy | Majority baseline | Normalised gain | Probe AUC (5-fold) | Flagged |");
    expect(md).toMatch(/^\| a\\\|b \| [01]\.\d{3} \| [01]\.\d{3} \| -?\d\.\d{3} \| \d\.\d\d \| (yes|no) \|$/m);
    expect(md).toMatch(/- Models: the leakage probes and adversarial validation are logistic regressions trained in the browser, scored by 5-fold stratified cross-validation \(seed 42\) on at most 5000 rows/);
    expect(md).not.toMatch(/\u2014/);
  });

  it("keeps column names and values from the file inert in prose and tables", () => {
    const header = '"note\n## Injected","<img src=x onerror=alert(1)>","`code` *b* [l](u)",y';
    const rows = Array.from({ length: 30 }, (_, i) => `${i === 3 ? "NA" : i},<b>${i % 2}</b>,${i},${i % 2}`);
    const md = toMarkdown(check([header, ...rows].join("\n"), "y"));
    expect(md).not.toMatch(/^## Injected/m);
    expect(md).not.toMatch(/(^|[^\\])<(img|b)/);
    expect(md).toContain("\\<img src=x onerror=alert(1)\\>");
    expect(md).toContain("\\`code\\` \\*b\\* \\[l](u)");
    expect(md).toMatch(/"note ## Injected" is missing in/);
    // Underscores open emphasis, & opens an entity such as &copy;, and ~~ opens strikethrough in GitHub Markdown.
    const md2 = toMarkdown(check(["x,y", ...Array.from({ length: 30 }, (_, i) => `${i},${["__cat__", "&copy;", "~~gone~~"][i % 3]}`)].join("\n"), "y"));
    expect(md2).toContain('"\\_\\_cat\\_\\_" 10, "\\&copy;" 10, "\\~\\~gone\\~\\~" 10');
  });
});

describe("scale", () => {
  it("counts the classes of a target with tens of thousands of distinct values in one pass", () => {
    const csv = "x,code\n" + Array.from({ length: 60000 }, (_, i) => `${i % 7},T${i}`).join("\n");
    const t0 = performance.now();
    const r = check(csv, "code");
    expect(r.targetClasses).toHaveLength(60000);
    expect(r.targetClasses[59999]).toEqual({ label: "T59999", count: 1 });
    // One pass takes well under a second; a scan of every row per class took minutes.
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});

describe("numbers too large to store", () => {
  it("are reported with their rows, since they read as infinity in every computation", () => {
    const r = check(csvOf(["reading", "y"], 60, (i) => [i === 5 ? "1e400" : i === 9 ? "-2E999" : i * 1.5, i % 2]), "y");
    const [f] = of(r, "impossible-values");
    expect(f?.column).toBe("reading");
    expect(f?.title).toBe('"reading" has 2 numbers too large to store');
    expect(f?.value).toBe("2 rows");
    expect(f?.evidence.join(" ")).toMatch(/1e400/);
  });
});

describe("a numeric target with a number too large to store", () => {
  it("leaves that cell out of the target's bins, as the linear probe does, so no bin runs to infinity", () => {
    const r = check(csvOf(["x", "price"], 60, (i) => [i % 7, i === 5 ? "1e400" : i === 9 ? "-2E999" : i * 1.5]), "price");
    expect(r.targetBinned).toBe(true);
    expect(r.targetClasses.map((c) => c.label).join(" ")).not.toMatch(/Infinity/);
    expect(r.targetClasses.reduce((a, c) => a + c.count, 0)).toBe(58);
    expect(of(r, "impossible-values")[0]?.column).toBe("price");
  });
});
