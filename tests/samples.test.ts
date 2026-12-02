import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guessTarget } from "../src/analysis/context.ts";
import { analyse } from "../src/analysis/report.ts";
import { tableFromText } from "../src/analysis/table.ts";
import type { CheckId, Report } from "../src/analysis/types.ts";
import { SAMPLE_FILES, generateSample, type SampleKind } from "../src/samples/generate.ts";

const today = new Date("2026-12-01T12:00:00Z");

function run(kind: SampleKind): { report: Report; planted: ReturnType<typeof generateSample>["planted"] } {
  const { csv, planted } = generateSample(kind);
  const table = tableFromText(csv);
  return { report: analyse(table, guessTarget(table.header), { fileName: SAMPLE_FILES[kind], today }), planted };
}

const find = (r: Report, check: CheckId, column?: string) =>
  r.findings.filter((f) => f.check === check && (column === undefined || f.column === column));

describe("committed sample files", () => {
  it("equal the seeded generator's output", () => {
    for (const kind of ["clean", "leaky"] as SampleKind[]) {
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

describe("sample generator bookkeeping", () => {
  it("counts every text spend cell it writes, including those in copied rows", () => {
    const { csv, planted } = generateSample("leaky", 9318);
    const table = tableFromText(csv);
    const spend = table.columns[table.header.indexOf("monthly_spend")]!;
    expect(spend.filter((v) => v.startsWith("$")).length).toBe(planted.textSpendCells);
  });

});
