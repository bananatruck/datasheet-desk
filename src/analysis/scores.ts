import { THRESHOLDS } from "./thresholds.ts";
import { fmt, type LeakageScore, type Report } from "./types.ts";
import { auc2 } from "./probes.ts";

/**
 * Column headings of the single-column score table, shared by the page and the datasheet. The probe column holds the
 * logistic probe's AUC, or for a numeric (binned) target the linear probe's R squared.
 */
export function scoreHeaders(r: Pick<Report, "targetBinned">): string[] {
  return ["Column", "Held-out accuracy", "Majority baseline", "Normalised gain", `Probe ${r.targetBinned ? "R²" : "AUC"} (${THRESHOLDS.probeFolds}-fold)`, "Flagged"];
}

/** The sentence under the table that says what the probe column holds. */
export function probeColumnNote(r: Pick<Report, "targetBinned">): string {
  return r.targetBinned
    ? "Probe R² is the out-of-fold R squared of a linear regression on the column alone (n/a where it did not run); 0 means no better than predicting the mean."
    : "Probe AUC is the out-of-fold AUC of a logistic regression on the column alone; for a target with 3 to 20 classes, the mean of one-vs-rest AUCs (n/a where it did not run).";
}

/** One row of the single-column score table, as text. A probe that did not run shows "n/a". */
export function scoreCells(s: LeakageScore): string[] {
  return [s.column, fmt(s.accuracy), fmt(s.baseline), fmt(s.gain), auc2(Number.isFinite(s.probeR2) ? s.probeR2 : s.probeAuc), s.flagged ? "yes" : "no"];
}
