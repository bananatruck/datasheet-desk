import { describe, expect, it } from "vitest";
import { BOOLEAN, DATE, DECIMAL, INTEGER, MISSING, TEXT, classify, isMissing, parseDate } from "../src/analysis/values.ts";

describe("cell classification", () => {
  it("recognises missing tokens case-insensitively", () => {
    for (const s of ["", " ", "NA", "n/a", "NaN", "null", "None", "?", "-"]) expect(isMissing(s)).toBe(true);
    expect(isMissing("0")).toBe(false);
  });

  it("classes numbers, booleans, dates and text", () => {
    expect(classify("42")).toEqual([INTEGER, 42]);
    expect(classify("-3")).toEqual([INTEGER, -3]);
    expect(classify("4.5")).toEqual([DECIMAL, 4.5]);
    expect(classify("1e3")).toEqual([DECIMAL, 1000]);
    expect(classify("yes")).toEqual([BOOLEAN, 1]);
    expect(classify("2024-03-01")[0]).toBe(DATE);
    expect(classify("3/1/2024")[0]).toBe(DATE);
    expect(classify("$45.10")[0]).toBe(TEXT);
    expect(classify("1,234")[0]).toBe(TEXT);
    expect(classify("NA")[0]).toBe(MISSING);
  });

  it("rejects impossible calendar dates", () => {
    expect(parseDate("2023-02-30")).toBeNaN();
    expect(parseDate("2024-02-29")).toBe(Date.UTC(2024, 1, 29));
    expect(parseDate("2024-01-05T10:30:00Z")).toBe(Date.UTC(2024, 0, 5, 10, 30));
  });
});
