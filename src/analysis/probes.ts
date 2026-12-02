// Small models trained in the worker as diagnostic instruments. Every score is out of fold.
import { sampleRows, stratifiedFolds } from "./folds.ts";
import { crossValidatedAuc, encodeColumn, type SkipReason } from "./model.ts";
import { THRESHOLDS } from "./thresholds.ts";
import type { Context, Finding } from "./types.ts";

const K = THRESHOLDS.probeFolds;

/** Model AUCs are shown to two decimals, no more. */
export const auc2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : "n/a");

/** Rows for a probe: at most probeMaxRows of the given rows, a seeded random sample when there are more. */
export function probeRows(candidates: number[]): { rows: Int32Array; sampled: boolean } {
  const pick = sampleRows(candidates.length, THRESHOLDS.probeMaxRows, THRESHOLDS.probeSeed);
  return { rows: Int32Array.from(pick, (i) => candidates[i]!), sampled: candidates.length > THRESHOLDS.probeMaxRows };
}

/** True when a binary label has enough rows in each class for k-fold scores: two per fold. */
export function enoughRows(y: Uint8Array): boolean {
  let pos = 0;
  for (const v of y) pos += v;
  return Math.min(pos, y.length - pos) >= 2 * K;
}

export function samplingSentence(used: number, total: number, sampled: boolean): string {
  return sampled
    ? `Fitted on ${used} of ${total} rows, a seeded random sample (seed ${THRESHOLDS.probeSeed}) that keeps the page responsive.`
    : `Fitted on all ${used} rows.`;
}

export const ENCODING =
  `Numbers, dates and booleans are standardised, with missing cells set to the mean and flagged by a 0/1 feature; ` +
  `text with at most ${THRESHOLDS.probeMaxOneHot} distinct values is one-hot encoded (missing is its own value); text with more values is not used.`;

export interface AdversarialResult {
  finding: Finding | null;
  /** Set when the check could not run, for the "not checked" list. */
  skipped: string | null;
}

/**
 * Adversarial validation of the file's own split: a logistic regression learns to tell test rows from training rows.
 * A cross-validated AUC near 0.5 means the two sides look alike; near 1 means test rows are easy to tell apart.
 */
export function adversarialValidation(ctx: Context): AdversarialResult {
  if (ctx.split.fromColumn === null) {
    return { finding: null, skipped: "Adversarial validation of the train and test split: the file has no split column, and the checks' own split is random, so its two sides look alike by construction." };
  }
  const n = ctx.table.rowCount;
  const { rows, sampled } = probeRows(Array.from({ length: n }, (_, i) => i));
  const y = Uint8Array.from(rows, (r) => ctx.split.isTest[r]!);
  if (!enoughRows(y)) {
    return { finding: null, skipped: `Adversarial validation of the train and test split: not enough rows to tell (it needs at least ${2 * K} training and ${2 * K} test rows).` };
  }
  const folds = stratifiedFolds(y, K, THRESHOLDS.probeSeed);
  const all: Float64Array[] = [];
  const single: { column: string; auc: number }[] = [];
  const unused: string[] = [];
  for (const p of ctx.profiles) {
    if (p.index === ctx.splitColumn || p.index === ctx.target?.index) continue;
    const { features, skipped } = encodeColumn(p, ctx.table.columns[p.index]!, rows);
    if (skipped) {
      unused.push(`"${p.name}" (${skipped satisfies Exclude<SkipReason, null>})`);
      continue;
    }
    all.push(...features.features);
    single.push({ column: p.name, auc: crossValidatedAuc(features.features, y, folds, K) });
  }
  if (all.length === 0) {
    return { finding: null, skipped: "Adversarial validation of the train and test split: no column could be used as a model input." };
  }
  const score = crossValidatedAuc(all, y, folds, K);
  single.sort((a, b) => b.auc - a.auc);
  const tests = y.reduce((a, v) => a + v, 0);
  const shifted = score >= THRESHOLDS.adversarialWarnAuc;
  return {
    skipped: null,
    finding: {
      check: "train-test-shift",
      section: "contamination",
      severity: shifted ? "warning" : "note",
      title: shifted
        ? `A classifier can tell the test rows from the training rows (AUC ${auc2(score)})`
        : `A classifier cannot reliably tell the test rows from the training rows (AUC ${auc2(score)})`,
      method:
        `Adversarial validation: a logistic regression is trained to tell test rows from training rows of the split in column "${ctx.split.fromColumn}", ` +
        `using every column except the target and the split column. ${ENCODING} ` +
        `Scored by ${K}-fold stratified cross-validation (seed ${THRESHOLDS.probeSeed}): each row is scored by a model that did not see it. ` +
        `AUC 0.5 means the two sides look alike; 1 means they are fully separable. A warning at ${THRESHOLDS.adversarialWarnAuc} or more. ` +
        samplingSentence(rows.length, n, sampled),
      value: `out-of-fold AUC ${auc2(score)} on ${rows.length} rows (${tests} test, ${rows.length - tests} training)`,
      evidence: [
        ...single.slice(0, THRESHOLDS.maxEvidence).map((s) => `"${s.column}" alone: out-of-fold AUC ${auc2(s.auc)}`),
        ...(unused.length ? [`not used as model inputs: ${unused.join(", ")}`] : []),
      ],
    },
  };
}
