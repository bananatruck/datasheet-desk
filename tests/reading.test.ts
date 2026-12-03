import { describe, expect, it } from "vitest";
import { findSplitColumn, guessTarget } from "../src/analysis/context.ts";
import { analyse } from "../src/analysis/report.ts";
import { tableFromText } from "../src/analysis/table.ts";
import { generateSample, type SampleKind } from "../src/samples/generate.ts";
import { readingOf } from "../src/reading.ts";

describe("readingOf", () => {
  it("takes the first number and the quantity named before it", () => {
    expect(readingOf("held-out accuracy 0.998 vs majority baseline 0.802 (normalised gain 0.988)")).toEqual({ number: "0.998", label: "held-out accuracy", fraction: 0.998 });
    expect(readingOf("out-of-fold AUC 1.00 on 2000 rows (500 test, 1500 training)")).toEqual({ number: "1.00", label: "out-of-fold AUC", fraction: 1 });
  });

  it("names a count by the words after it, up to the next clause", () => {
    expect(readingOf("4 rows")).toEqual({ number: "4", label: "rows", fraction: null });
    expect(readingOf("15 extra copies (0.7% of rows)")).toEqual({ number: "15", label: "extra copies", fraction: null });
    expect(readingOf("3 exact and 4 near copies among 415 test rows (1.7%)")!.label).toBe("exact");
    expect(readingOf("1,611 of 2,030 rows")).toEqual({ number: "1,611", label: "of 2,030 rows", fraction: null });
  });

  it("puts only a decimal fraction between 0 and 1 on the scale", () => {
    expect(readingOf("share 26.1%")!.fraction).toBeNull();
    expect(readingOf("R² -0.12")!.fraction).toBeNull();
    expect(readingOf("ratio 1.5")!.fraction).toBeNull();
    expect(readingOf("ratio 0.40")!.fraction).toBe(0.4);
  });

  it("returns nothing for a value without a number", () => {
    expect(readingOf('every row is "US"')).toBeNull();
  });

  it("only ever shows a number that the finding's own measured value contains", () => {
    const today = new Date("2026-12-01T12:00:00Z");
    let seen = 0;
    for (const kind of ["clean", "leaky", "shifted"] as SampleKind[]) {
      const table = tableFromText(generateSample(kind).csv);
      const report = analyse(table, guessTarget(table.header, findSplitColumn(table)), { fileName: kind, today });
      for (const f of report.findings) {
        const r = readingOf(f.value);
        if (!r) continue;
        seen++;
        expect(f.value).toContain(r.number);
        expect(f.value).toContain(r.label);
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
});
