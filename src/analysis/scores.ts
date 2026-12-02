import { THRESHOLDS } from "./thresholds.ts";
import { fmt, type LeakageScore } from "./types.ts";
import { auc2 } from "./probes.ts";

/** Column headings of the single-column score table, shared by the page and the datasheet. */
export const SCORE_HEADERS = ["Column", "Held-out accuracy", "Majority baseline", "Normalised gain", `Probe AUC (${THRESHOLDS.probeFolds}-fold)`, "Flagged"];

/** One row of the single-column score table, as text. A probe that did not run shows "n/a". */
export function scoreCells(s: LeakageScore): string[] {
  return [s.column, fmt(s.accuracy), fmt(s.baseline), fmt(s.gain), auc2(s.probeAuc), s.flagged ? "yes" : "no"];
}
