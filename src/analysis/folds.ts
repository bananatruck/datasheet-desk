import { seededRandom } from "./stats.ts";

/**
 * A deterministic sample of up to cap row indices out of n, in ascending order.
 * Every row is kept when n is at most cap; otherwise a seeded partial Fisher-Yates shuffle picks cap distinct rows.
 */
export function sampleRows(n: number, cap: number, seed: number): Int32Array {
  if (n <= cap) return Int32Array.from({ length: n }, (_, i) => i);
  const idx = Int32Array.from({ length: n }, (_, i) => i);
  const rand = seededRandom(seed);
  for (let i = 0; i < cap; i++) {
    const j = i + Math.floor(rand() * (n - i));
    const t = idx[i]!;
    idx[i] = idx[j]!;
    idx[j] = t;
  }
  return idx.slice(0, cap).sort();
}

/** Fold numbers 0..k-1 for n rows: the rows are shuffled with a fixed seed and dealt out in turn. */
export function seededFolds(n: number, k: number, seed: number): Uint8Array {
  const rows = Array.from({ length: n }, (_, i) => i);
  const rand = seededRandom(seed);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rows[i], rows[j]] = [rows[j]!, rows[i]!];
  }
  const folds = new Uint8Array(n);
  rows.forEach((r, i) => (folds[r] = i % k));
  return folds;
}

/**
 * Stratified fold numbers 0..k-1 for rows with binary labels: each class is shuffled with a fixed seed and dealt out in
 * turn, so every fold holds nearly the same share of each class and the same file always gets the same folds.
 */
export function stratifiedFolds(labels: ArrayLike<number>, k: number, seed: number): Uint8Array {
  const folds = new Uint8Array(labels.length);
  const rand = seededRandom(seed);
  for (const cls of [0, 1]) {
    const rows: number[] = [];
    for (let i = 0; i < labels.length; i++) if (labels[i] === cls) rows.push(i);
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [rows[i], rows[j]] = [rows[j]!, rows[i]!];
    }
    rows.forEach((r, i) => (folds[r] = i % k));
  }
  return folds;
}
