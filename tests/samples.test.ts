import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findSplitColumn, guessTarget } from "../src/analysis/context.ts";
import { toMarkdown } from "../src/analysis/datasheet.ts";
import { analyse } from "../src/analysis/report.ts";
import { tableFromText } from "../src/analysis/table.ts";
import type { CheckId, Report } from "../src/analysis/types.ts";
import { SAMPLE_FILES, SHIFTED_TEST_FROM, generateSample, sampleLines, type SampleKind } from "../src/samples/generate.ts";

const today = new Date("2026-12-01T12:00:00Z");

function run(kind: SampleKind): { report: Report; planted: ReturnType<typeof generateSample>["planted"] } {
  const { csv, planted } = generateSample(kind);
  const table = tableFromText(csv);
  return { report: analyse(table, guessTarget(table.header, findSplitColumn(table)), { fileName: SAMPLE_FILES[kind], today }), planted };
}

const find = (r: Report, check: CheckId, column?: string) =>
  r.findings.filter((f) => f.check === check && (column === undefined || f.column === column));

describe("committed sample files", () => {
  it("equal the seeded generator's output", () => {
    for (const kind of ["clean", "leaky", "shifted"] as SampleKind[]) {
      const committed = readFileSync(new URL(`../public/samples/${SAMPLE_FILES[kind]}`, import.meta.url), "utf8");
      expect(committed).toBe(generateSample(kind).csv);
    }
  });
});

describe("clean sample", () => {
  const { report } = run("clean");

  it("has no problem and no warning", () => {
    const flagged = report.findings.filter((f) => f.severity !== "note");
    expect(flagged).toEqual([]);
  });

  it("still ran the leakage check on every feature", () => {
    expect(report.target).toBe("churned");
    expect(report.leakageScores).toHaveLength(report.columns - 1);
    expect(report.leakageScores.every((s) => !s.flagged)).toBe(true);
  });
});

describe("leaky sample: every planted problem is found", () => {
  const { report, planted } = run("leaky");

  it("plants at least one of each problem", () => {
    for (const v of Object.values(planted)) expect(v).toBeGreaterThan(0);
  });

  it("finds the column that is only filled in after churn", () => {
    const [f] = find(report, "single-feature-leakage", "cancellation_date");
    expect(f?.severity).toBe("problem");
    const s = report.leakageScores.find((x) => x.column === "cancellation_date")!;
    expect(s.accuracy).toBeGreaterThanOrEqual(0.95);
    expect(s.flagged).toBe(true);
  });

  it("finds the reworded target", () => {
    expect(find(report, "target-rewording", "churn_status")).toHaveLength(1);
  });

  it("flags the identifier column", () => {
    expect(find(report, "identifier-column").map((f) => f.column)).toEqual(["customer_id"]);
  });

  it("counts the planted exact copies, near copies and conflicting labels exactly", () => {
    expect(find(report, "exact-duplicates")[0]?.value).toMatch(new RegExp(`^${planted.exactCopies} extra copies`));
    expect(find(report, "near-duplicates")[0]?.value).toMatch(new RegExp(`^${planted.nearCopies} rows`));
    expect(find(report, "conflicting-labels")[0]?.value).toBe(`${planted.conflictingLabels} rows`);
  });

  it("reports test rows with a copy in training", () => {
    const [f] = find(report, "split-contamination");
    expect(f?.severity).toBe("problem");
    expect(f?.value).toMatch(/expected over random splits/);
  });

  it("finds mixed types, impossible ages, the constant column and heavy missingness", () => {
    expect(find(report, "mixed-types", "monthly_spend")[0]?.value).toMatch(new RegExp(`^${planted.textSpendCells} of`));
    expect(find(report, "impossible-values", "age")[0]?.value).toBe(`${planted.impossibleAges} rows`);
    expect(find(report, "constant-column", "country")).toHaveLength(1);
    expect(find(report, "missing-values", "region")[0]?.severity).toBe("warning");
  });

  it("warns that the target drifts with the signup date", () => {
    expect(find(report, "date-random-split", "signup_date")[0]?.severity).toBe("warning");
  });

  it("does not flag the honest features", () => {
    for (const c of ["age", "plan", "monthly_spend", "support_calls", "tenure_months", "region"]) {
      expect(find(report, "single-feature-leakage", c)).toEqual([]);
    }
  });
});

describe("shifted-split sample", () => {
  const { report } = run("shifted");

  it("uses its own split column and guesses the target before it", () => {
    expect(report.target).toBe("churned");
    expect(report.split).toBe(`the file's own split in column "split" (500 test or validation rows, 1500 training rows)`);
  });

  it("has exactly one warning, adversarial validation, and no problem", () => {
    expect(report.findings.map((f) => [f.severity, f.check])).toEqual([
      ["warning", "train-test-shift"],
      ["note", "class-imbalance"],
      ["note", "date-random-split"],
    ]);
  });

  it("names the columns that drift: the signup period, then the prices, then the plan mix", () => {
    const [f] = find(report, "train-test-shift");
    expect(f?.title).toBe("A classifier can tell the test rows from the training rows (AUC 1.00)");
    expect(f?.value).toBe("out-of-fold AUC 1.00 on 2000 rows (500 test, 1500 training)");
    expect(f?.evidence.slice(0, 3)).toEqual([
      '"signup_date" alone: out-of-fold AUC 1.00',
      '"monthly_spend" alone: out-of-fold AUC 0.72',
      '"plan" alone: out-of-fold AUC 0.60',
    ]);
  });

  it("counts one warning in the singular in its datasheet", () => {
    expect(toMarkdown(report)).toContain("\n0 problems, 1 warning, 2 notes.\n");
  });

  it("dates every test row after every training row", () => {
    const { csv } = generateSample("shifted");
    const rows = csv.trim().split("\n").slice(1).map((l) => l.split(","));
    const latestTrain = rows.filter((r) => r[8] === "train").map((r) => r[0]!).sort().at(-1)!;
    const earliestTest = rows.filter((r) => r[8] === "test").map((r) => r[0]!).sort()[0]!;
    expect(latestTrain < SHIFTED_TEST_FROM && SHIFTED_TEST_FROM <= earliestTest).toBe(true);
  });
});

describe("sample generator bookkeeping", () => {
  it("counts every text spend cell it writes, including those in copied rows", () => {
    const { csv, planted } = generateSample("leaky", 9318);
    const table = tableFromText(csv);
    const spend = table.columns[table.header.indexOf("monthly_spend")]!;
    expect(spend.filter((v) => v.startsWith("$")).length).toBe(planted.textSpendCells);
  });

  it("never gives a near copy the id of another customer", () => {
    // Rows of one customer share signup date, age, support calls and tenure; one id must always mean one customer.
    const ids = new Map<string, string>();
    let collisions = 0;
    let first = true;
    for (const line of sampleLines("leaky", 800020, 11)) {
      if (first) {
        first = false;
        continue;
      }
      const c = line.split(",");
      const who = [c[1], c[2], c[5], c[6]].join(",");
      const prev = ids.get(c[0]!);
      if (prev !== undefined && prev !== who) collisions++;
      ids.set(c[0]!, who);
    }
    expect(collisions).toBe(0);
  }, 60000);
});
