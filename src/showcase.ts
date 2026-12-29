// Picks what the landing page shows from real reports. Nothing here computes or rounds a number: every value shown
// on the landing page is a finding, a count or a datasheet line that the checks produced on a bundled sample.
import type { Finding, Report } from "./analysis/types.ts";
import { SECTION_ORDER } from "./render.ts";

/** The findings in the order the app lists them: by section, and within a section in the order the checks wrote them. */
export function shownOrder(r: Pick<Report, "findings">): Finding[] {
  return SECTION_ORDER.flatMap((s) => r.findings.filter((f) => f.section === s));
}

/** The first finding the app shows for a report: the one the hero puts in view. */
export function firstShown(r: Pick<Report, "findings">): Finding | null {
  return shownOrder(r)[0] ?? null;
}

/** The adversarial validation finding, which says whether a classifier can tell test rows from training rows. */
export function shiftFinding(r: Pick<Report, "findings">): Finding | null {
  return r.findings.find((f) => f.check === "train-test-shift") ?? null;
}

/** The first lines of a datasheet, cut at a line break so no line is shown half. */
export function datasheetStart(markdown: string, lines: number): string {
  return markdown.split("\n").slice(0, lines).join("\n");
}

/** For each column with a problem or a warning, the first such finding in the app's order. */
export function columnFindings(r: Pick<Report, "findings">): Map<string, Finding> {
  const marked = new Map<string, Finding>();
  for (const f of shownOrder(r)) if (f.column && f.severity !== "note" && !marked.has(f.column)) marked.set(f.column, f);
  return marked;
}
