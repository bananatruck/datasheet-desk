// A small logistic regression, written out in full, used as a diagnostic probe. No library and no network:
// it is fitted by batch gradient descent inside the worker, on features scaled with each fold's training rows.
import { auc } from "./auc.ts";
import { THRESHOLDS } from "./thresholds.ts";
import { fitsKind, type ColumnProfile } from "./profile.ts";
import { MISSING } from "./values.ts";

/**
 * Model inputs built from one column, for the sampled rows only, before scaling: numeric values with NaN where a cell
 * is missing, 0/1 flags and 0/1 one-hot indicators. Scaling happens inside each cross-validation fold.
 */
export interface ColumnFeatures {
  column: string;
  /** features[f][i] is feature f on sampled row i. */
  features: Float64Array[];
}

/** Why a column gives the model no input, or null when it gives some. */
export type SkipReason = "constant" | "too many text values" | null;

/** True when x takes at least two different values (NaN counts as one value). */
function varies(x: Float64Array): boolean {
  for (let i = 1; i < x.length; i++) if (!Object.is(x[i], x[0]) && !(Number.isNaN(x[i]!) && Number.isNaN(x[0]!))) return true;
  return false;
}

/**
 * Encodes one column for the sampled rows. Numbers, dates and booleans give their value (NaN where a cell is missing,
 * of another type, or too large to hold as a finite number), plus a 0/1 "missing" feature when any cell is missing. Text with at most probeMaxOneHot
 * distinct values gives one 0/1 feature per value (missing is its own value). Text with more values is not used.
 * Features that do not vary on the sampled rows are dropped, so a constant column gives none.
 */
export function encodeColumn(p: ColumnProfile, raw: string[], rows: Int32Array): { features: ColumnFeatures; skipped: SkipReason } {
  const m = rows.length;
  const out: Float64Array[] = [];
  const keep = (x: Float64Array) => {
    if (varies(x)) out.push(x);
  };
  if (p.kind === "number" || p.kind === "date" || p.kind === "boolean") {
    const value = new Float64Array(m);
    const missing = new Float64Array(m);
    let present = 0;
    for (let i = 0; i < m; i++) {
      const r = rows[i]!;
      // A value such as 1e400 reads as a number but overflows to Infinity; the model treats it as missing.
      if (fitsKind(p.kind, p.kinds[r]!) && Number.isFinite(p.nums[r]!)) {
        value[i] = p.nums[r]!;
        present++;
      } else {
        value[i] = NaN;
        missing[i] = 1;
      }
    }
    if (present > 0) keep(value);
    if (present < m) keep(missing);
  } else if (p.kind === "text") {
    const index = new Map<string, number>();
    const codes = new Int32Array(m);
    for (let i = 0; i < m; i++) {
      const r = rows[i]!;
      const v = p.kinds[r] === MISSING ? "\u0000missing" : raw[r]!.trim();
      let c = index.get(v);
      if (c === undefined) {
        c = index.size;
        index.set(v, c);
      }
      codes[i] = c;
    }
    if (index.size > THRESHOLDS.probeMaxOneHot) return { features: { column: p.name, features: [] }, skipped: "too many text values" };
    for (let c = 0; c < index.size; c++) {
      const x = new Float64Array(m);
      for (let i = 0; i < m; i++) if (codes[i] === c) x[i] = 1;
      keep(x);
    }
  }
  return { features: { column: p.name, features: out }, skipped: out.length ? null : "constant" };
}

/**
 * Scales one feature for one fold using the training rows only (train[i] is 1): NaN cells take the training mean,
 * then every row is shifted and divided so the training rows have mean 0 and standard deviation 1.
 * Returns null when the feature does not vary on the training rows. Held-out rows never affect the result.
 */
export function scaleOnTraining(x: Float64Array, train: ArrayLike<number>): Float64Array | null {
  const n = x.length;
  let sum = 0;
  let present = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (!train[i]) continue;
    count++;
    if (!Number.isNaN(x[i]!)) {
      sum += x[i]!;
      present++;
    }
  }
  if (count === 0) return null;
  const fill = present ? sum / present : 0;
  const out = Float64Array.from(x, (v) => (Number.isNaN(v) ? fill : v));
  let mean = 0;
  for (let i = 0; i < n; i++) if (train[i]) mean += out[i]!;
  mean /= count;
  let v = 0;
  for (let i = 0; i < n; i++) if (train[i]) v += (out[i]! - mean) ** 2;
  const sd = Math.sqrt(v / count);
  if (!(sd > 1e-12)) return null;
  for (let i = 0; i < n; i++) out[i] = (out[i]! - mean) / sd;
  return out;
}

export interface Logistic {
  weights: Float64Array;
  bias: number;
  /** Gradient steps taken: fewer than probeIterations when the gradient fell below probeTolerance first. */
  iterations: number;
}

/**
 * Largest eigenvalue of X'X / count over the training rows, by 20 steps of power iteration from a fixed start vector.
 * It sets the gradient step; an estimate that is too low is caught by the step halving in fitLogistic.
 */
function curvature(X: Float64Array[], train: ArrayLike<number>, count: number): number {
  const d = X.length;
  const n = train.length;
  if (d === 0) return 1;
  let v = new Float64Array(d).fill(1 / Math.sqrt(d));
  let lambda = 1;
  const xv = new Float64Array(n);
  for (let it = 0; it < 20; it++) {
    xv.fill(0);
    for (let f = 0; f < d; f++) {
      const x = X[f]!;
      const vf = v[f]!;
      for (let i = 0; i < n; i++) if (train[i]) xv[i]! += vf * x[i]!;
    }
    const u = new Float64Array(d);
    let norm = 0;
    for (let f = 0; f < d; f++) {
      const x = X[f]!;
      let s = 0;
      for (let i = 0; i < n; i++) s += xv[i]! * x[i]!;
      u[f] = s / count;
      norm += u[f]! ** 2;
    }
    norm = Math.sqrt(norm);
    if (!(norm > 1e-12)) break;
    lambda = norm;
    v = u.map((x) => x / norm);
  }
  return Math.max(1, lambda);
}

/**
 * Fits a logistic regression with a small L2 penalty on the rows where train[i] is 1, by batch gradient descent.
 * The step is 4 / (largest eigenvalue of the scaled inputs' X'X / n), the inverse of the loss curvature's upper bound;
 * if a step ever raises the loss, it is undone and the step halved. It stops when no gradient component is above
 * probeTolerance, or after probeIterations steps. Every choice is fixed, so the same input always gives the same model.
 */
export function fitLogistic(X: Float64Array[], y: ArrayLike<number>, train: ArrayLike<number>): Logistic {
  const d = X.length;
  const n = y.length;
  const w = new Float64Array(d);
  let b = 0;
  let count = 0;
  for (let i = 0; i < n; i++) if (train[i]) count++;
  if (count === 0) return { weights: w, bias: 0, iterations: 0 };
  let step = 4 / curvature(X, train, count);
  const l2 = THRESHOLDS.probeL2;
  const z = new Float64Array(n);
  const g = new Float64Array(d);
  const prevW = new Float64Array(d);
  const prevG = new Float64Array(d);
  let prevB = 0;
  let prevGb = 0;
  let prevLoss = Infinity;
  for (let it = 0; it < THRESHOLDS.probeIterations; it++) {
    z.fill(b);
    for (let f = 0; f < d; f++) {
      const x = X[f]!;
      const wf = w[f]!;
      if (wf !== 0) for (let i = 0; i < n; i++) z[i]! += wf * x[i]!;
    }
    let loss = 0;
    let gb = 0;
    for (let i = 0; i < n; i++) {
      if (!train[i]) {
        z[i] = 0;
        continue;
      }
      const zi = z[i]!;
      // Log loss written so it never overflows: log(1 + e^-|z|) + max(z, 0) - y z.
      loss += Math.log1p(Math.exp(-Math.abs(zi))) + Math.max(zi, 0) - y[i]! * zi;
      const e = 1 / (1 + Math.exp(-zi)) - y[i]!;
      z[i] = e;
      gb += e;
    }
    let penalty = 0;
    for (let f = 0; f < d; f++) penalty += w[f]! ** 2;
    loss = loss / count + (l2 / 2) * penalty;
    if (loss > prevLoss) {
      // The step overshot: go back to the previous point and take half the step from there.
      step /= 2;
      for (let f = 0; f < d; f++) w[f] = prevW[f]! - step * prevG[f]!;
      b = prevB - (step * prevGb) / count;
      continue;
    }
    for (let f = 0; f < d; f++) {
      const x = X[f]!;
      let s = 0;
      for (let i = 0; i < n; i++) s += z[i]! * x[i]!;
      g[f] = s / count + l2 * w[f]!;
    }
    let largest = Math.abs(gb / count);
    for (let f = 0; f < d; f++) largest = Math.max(largest, Math.abs(g[f]!));
    if (largest < THRESHOLDS.probeTolerance) return { weights: w, bias: b, iterations: it };
    prevLoss = loss;
    prevW.set(w);
    prevG.set(g);
    prevB = b;
    prevGb = gb;
    for (let f = 0; f < d; f++) w[f]! -= step * g[f]!;
    b -= (step * gb) / count;
  }
  return { weights: w, bias: b, iterations: THRESHOLDS.probeIterations };
}

/** The model's log-odds for every row. */
export function predictLogit(model: Logistic, X: Float64Array[], n: number): Float64Array {
  const z = new Float64Array(n).fill(model.bias);
  for (let f = 0; f < X.length; f++) {
    const x = X[f]!;
    const wf = model.weights[f]!;
    for (let i = 0; i < n; i++) z[i]! += wf * x[i]!;
  }
  return z;
}

/**
 * Out-of-fold AUC: for each fold, scale the features and fit the model on the other folds, score the rows of this fold
 * only, then compute one AUC over all out-of-fold scores. No row is scored by a model, or a scaling, that saw it.
 */
export function crossValidatedAuc(X: Float64Array[], y: Uint8Array, folds: Uint8Array, k: number): number {
  const n = y.length;
  const oof = new Float64Array(n);
  const train = new Uint8Array(n);
  for (let f = 0; f < k; f++) {
    for (let i = 0; i < n; i++) train[i] = folds[i] === f ? 0 : 1;
    const scaled = X.map((x) => scaleOnTraining(x, train)).filter((x): x is Float64Array => x !== null);
    const z = predictLogit(fitLogistic(scaled, y, train), scaled, n);
    for (let i = 0; i < n; i++) if (folds[i] === f) oof[i] = z[i]!;
  }
  return auc(oof, y);
}
