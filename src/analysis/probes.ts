// Small models trained in the worker as diagnostic instruments. Every score is out of fold.
import { rejectedSplitColumn } from "./context.ts";
import { sampleRows, seededFolds, stratifiedFolds } from "./folds.ts";
import { crossValidatedAuc, crossValidatedR2, encodeColumn, type SkipReason } from "./model.ts";
import { fitsKind } from "./profile.ts";
import { THRESHOLDS } from "./thresholds.ts";
import type { Context, Finding } from "./types.ts";

const K = THRESHOLDS.probeFolds;

/** Model AUCs and R² values are shown to two decimals, no more; a tiny negative R² shows as 0.00, not -0.00. */
export const auc2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2).replace(/^-0\.00$/, "0.00") : "n/a");

/**
 * True when an AUC reaches a threshold as shown: the decision uses the same two-decimal value the page prints,
 * so a finding that reads "AUC 0.70" is never judged to be below a threshold of 0.7. A missing AUC reaches nothing.
 */
export const aucReaches = (x: number, threshold: number): boolean => Number.isFinite(x) && Number(x.toFixed(2)) >= threshold;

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
  `Every input is standardised with the mean and spread of the training folds: numbers, dates and booleans, with missing cells (and numbers too large to hold, such as 1e400) set to the training mean and flagged by a 0/1 feature, ` +
  `and text with at most ${THRESHOLDS.probeMaxOneHot} distinct values as one-hot 0/1 features (missing is its own value); text with more values is not used.`;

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
    const rejected = rejectedSplitColumn(ctx.table);
    if (rejected) {
      const shown = rejected.others.map((v) => (v === "" ? '"" (empty)' : `"${v}"`));
      const list = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
      return {
        finding: null,
        skipped: `Adversarial validation of the train and test split: column "${rejected.name}" was not used as the split, because besides train and test values it holds ${list}; the checks used their own random split, whose two sides look alike by construction.`,
      };
    }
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
  const shifted = aucReaches(score, THRESHOLDS.adversarialWarnAuc);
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
        `using every column except ${ctx.target ? `the target "${ctx.target.name}" and ` : ""}the split column. ${ENCODING} ` +
        `Scored by ${K}-fold stratified cross-validation (seed ${THRESHOLDS.probeSeed}): each row is scored by a model, and a scaling, fitted without it. ` +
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

export interface LeakageProbes {
  /** Out-of-fold AUC per column name, for a two-class target; absent for a column that gives the model no input. */
  auc: Map<string, number>;
  /** Out-of-fold R squared per column name, for a numeric target; absent for a column that gives the model no input. */
  r2: Map<string, number>;
  /** How the probes were fitted, for the finding's method. */
  method: string;
  /** Set when the probes could not run, for the "not checked" list. */
  skipped: string | null;
}

/**
 * Leakage probes for a two-class target: for each column, a logistic regression on that column alone predicts the
 * target, scored by out-of-fold AUC. A single column that separates the classes almost perfectly is the leakage signal.
 */
export function leakageProbes(ctx: Context): LeakageProbes {
  const t = ctx.target;
  const none = (skipped: string): LeakageProbes => ({ auc: new Map(), r2: new Map(), method: "", skipped });
  if (!t) return none("Logistic leakage probes: no target column was chosen.");
  if (t.binned) return linearProbes(ctx);
  if (t.labels.length > THRESHOLDS.maxCategoricalTargetValues) {
    return none(`Logistic leakage probes: they need a target with at most ${THRESHOLDS.maxCategoricalTargetValues} classes, or a number column with more than ${THRESHOLDS.maxCategoricalTargetValues} distinct values, and "${t.name}" has ${t.labels.length}; the lookup model's accuracy against the majority baseline is the leakage measure there.`);
  }
  if (t.labels.length > 2) return oneVsRestProbes(ctx);
  const candidates: number[] = [];
  for (let r = 0; r < ctx.table.rowCount; r++) if (t.codes[r]! >= 0) candidates.push(r);
  const { rows, sampled } = probeRows(candidates);
  const y = Uint8Array.from(rows, (r) => t.codes[r]!);
  if (!enoughRows(y)) return none(`Logistic leakage probes: not enough rows to tell (each target value needs at least ${2 * K} rows).`);
  const folds = stratifiedFolds(y, K, THRESHOLDS.probeSeed);
  const auc = new Map<string, number>();
  for (const p of ctx.profiles) {
    if (p.index === t.index || p.index === ctx.splitColumn) continue;
    const { features, skipped } = encodeColumn(p, ctx.table.columns[p.index]!, rows);
    if (!skipped) auc.set(p.name, crossValidatedAuc(features.features, y, folds, K));
  }
  const method =
    `A logistic regression on this column alone, scored by ${K}-fold stratified cross-validation (seed ${THRESHOLDS.probeSeed}) as out-of-fold AUC; ` +
    `flagged at ${THRESHOLDS.probeLeakAuc} or more. ${ENCODING} ${samplingSentence(rows.length, candidates.length, sampled)}`;
  return { auc, r2: new Map(), method, skipped: null };
}

/**
 * For a target with 3 to maxCategoricalTargetValues classes: for each class with at least 2k rows (and 2k rows of the
 * other classes), a logistic regression on the column alone tells that class from the rest; the column's probe AUC is
 * the mean of those out-of-fold AUCs (one-vs-rest macro AUC).
 */
function oneVsRestProbes(ctx: Context): LeakageProbes {
  const t = ctx.target!;
  const candidates: number[] = [];
  for (let r = 0; r < ctx.table.rowCount; r++) if (t.codes[r]! >= 0) candidates.push(r);
  const { rows, sampled } = probeRows(candidates);
  const tasks: { y: Uint8Array; folds: Uint8Array }[] = [];
  for (let c = 0; c < t.labels.length; c++) {
    const y = Uint8Array.from(rows, (r) => (t.codes[r] === c ? 1 : 0));
    if (enoughRows(y)) tasks.push({ y, folds: stratifiedFolds(y, K, THRESHOLDS.probeSeed) });
  }
  if (tasks.length === 0) {
    return { auc: new Map(), r2: new Map(), method: "", skipped: `Logistic leakage probes: not enough rows to tell (no target class has ${2 * K} rows and ${2 * K} rows of other classes).` };
  }
  const auc = new Map<string, number>();
  for (const p of ctx.profiles) {
    if (p.index === t.index || p.index === ctx.splitColumn) continue;
    const { features, skipped } = encodeColumn(p, ctx.table.columns[p.index]!, rows);
    if (skipped) continue;
    let sum = 0;
    for (const task of tasks) sum += crossValidatedAuc(features.features, task.y, task.folds, K);
    auc.set(p.name, sum / tasks.length);
  }
  const left = t.labels.length - tasks.length;
  const method =
    `One logistic regression per target class against the rest, on this column alone, each scored by ${K}-fold stratified cross-validation (seed ${THRESHOLDS.probeSeed}); ` +
    `the probe AUC is the mean of their out-of-fold AUCs over the ${tasks.length} classes with at least ${2 * K} rows` +
    (left ? ` (${left} smaller ${left === 1 ? "class is" : "classes are"} left out)` : "") +
    `; flagged at ${THRESHOLDS.probeLeakAuc} or more. ${ENCODING} ${samplingSentence(rows.length, candidates.length, sampled)}`;
  return { auc, r2: new Map(), method, skipped: null };
}

/** For a numeric target: a linear regression on each column alone, scored by out-of-fold R squared. */
function linearProbes(ctx: Context): LeakageProbes {
  const t = ctx.target!;
  const p = ctx.profiles[t.index]!;
  const candidates: number[] = [];
  for (let r = 0; r < ctx.table.rowCount; r++) if (fitsKind("number", p.kinds[r]!) && Number.isFinite(p.nums[r]!)) candidates.push(r);
  const { rows, sampled } = probeRows(candidates);
  if (rows.length < 4 * K) {
    return { auc: new Map(), r2: new Map(), method: "", skipped: `Linear leakage probes: not enough rows to tell (they need at least ${4 * K} rows with a numeric target).` };
  }
  const y = Float64Array.from(rows, (r) => p.nums[r]!);
  const folds = seededFolds(rows.length, K, THRESHOLDS.probeSeed);
  const r2 = new Map<string, number>();
  for (const q of ctx.profiles) {
    if (q.index === t.index || q.index === ctx.splitColumn) continue;
    const { features, skipped } = encodeColumn(q, ctx.table.columns[q.index]!, rows);
    if (!skipped) r2.set(q.name, crossValidatedR2(features.features, y, folds, K));
  }
  const method =
    `A linear regression on this column alone predicts the numeric target, scored by ${K}-fold cross-validation (seed ${THRESHOLDS.probeSeed}) as out-of-fold R²; ` +
    `flagged at ${THRESHOLDS.probeLeakR2} or more. ${ENCODING} ${samplingSentence(rows.length, candidates.length, sampled)}`;
  return { auc: new Map(), r2, method, skipped: null };
}
