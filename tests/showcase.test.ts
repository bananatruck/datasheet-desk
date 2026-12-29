import { describe, expect, it } from "vitest";
import { findSplitColumn, guessTarget } from "../src/analysis/context.ts";
import { toMarkdown } from "../src/analysis/datasheet.ts";
import { analyse } from "../src/analysis/report.ts";
import { tableFromText } from "../src/analysis/table.ts";
import type { Finding } from "../src/analysis/types.ts";
import { readingOf } from "../src/reading.ts";
import { SAMPLE_FILES, generateSample, type SampleKind } from "../src/samples/generate.ts";
import { columnFindings, datasheetStart, firstShown, shiftFinding, shownOrder } from "../src/showcase.ts";

function report(kind: SampleKind) {
  const table = tableFromText(generateSample(kind).csv);
  return analyse(table, guessTarget(table.header, findSplitColumn(table)), { fileName: SAMPLE_FILES[kind], today: new Date("2026-12-01T12:00:00Z") });
}

const f = (section: Finding["section"], title: string): Finding => ({ check: "missing-values", section, severity: "note", title, method: "", value: "", evidence: [] });

describe("shownOrder", () => {
  it("lists findings by the app's section order and keeps the checks' order inside a section", () => {
    const r = { findings: [f("basics", "b1"), f("contamination", "c1"), f("leakage", "l1"), f("basics", "b2"), f("leakage", "l2")] };
    expect(shownOrder(r).map((x) => x.title)).toEqual(["l1", "l2", "c1", "b1", "b2"]);
  });

  it("keeps every finding of a real report", () => {
    const r = report("leaky");
    expect(shownOrder(r)).toHaveLength(r.findings.length);
  });
});

describe("the landing page's hero reading", () => {
  it("is the leaky sample's first finding: the leaking column, with a fraction on the 0 to 1 scale", () => {
    const hero = firstShown(report("leaky"))!;
    expect(hero.check).toBe("single-feature-leakage");
    expect(hero.column).toBe("cancellation_date");
    expect(hero.severity).toBe("problem");
    const reading = readingOf(hero.value)!;
    expect(reading.fraction).not.toBeNull();
    expect(hero.value).toContain(reading.number);
  });

  it("is absent for a report with no findings", () => {
    expect(firstShown({ findings: [] })).toBeNull();
  });
});

describe("the landing page's drift proof", () => {
  it("is the shifted sample's adversarial validation warning, naming the drifting column", () => {
    const shift = shiftFinding(report("shifted"))!;
    expect(shift.severity).toBe("warning");
    expect(shift.evidence.join(" ")).toContain('"signup_date" alone');
  });

  it("is absent for the leaky sample, which has no split column of its own", () => {
    expect(shiftFinding(report("leaky"))).toBeNull();
  });
});

describe("datasheetStart", () => {
  it("returns whole lines from the start of the datasheet", () => {
    const md = toMarkdown(report("leaky"));
    const start = datasheetStart(md, 6);
    expect(md.startsWith(start)).toBe(true);
    expect(start.split("\n")).toHaveLength(6);
    expect(start.startsWith("# Datasheet: churn-leaky.csv")).toBe(true);
  });
});

describe("the columns marked in the landing page's table", () => {
  it("are the ones with a problem or warning, each with its first finding in the app's order", () => {
    const marked = columnFindings(report("leaky"));
    expect(marked.get("cancellation_date")?.check).toBe("single-feature-leakage");
    expect(marked.get("churn_status")?.check).toBe("target-rewording");
    expect(marked.get("country")?.check).toBe("constant-column");
    expect(marked.has("plan")).toBe(false);
    expect([...marked.values()].some((x) => x.severity === "note")).toBe(false);
  });
});
