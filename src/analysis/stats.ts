/** Cut points that split sorted values into up to k bins of roughly equal size. Duplicate cut points are removed. */
export function quantileCuts(sorted: Float64Array | number[], k: number): number[] {
  const n = sorted.length;
  const cuts: number[] = [];
  if (n === 0) return cuts;
  for (let i = 1; i < k; i++) {
    const v = sorted[Math.floor((i * n) / k)]!;
    if (cuts.length === 0 || v > cuts[cuts.length - 1]!) cuts.push(v);
  }
  // A cut equal to the minimum would leave the first bin empty.
  if (cuts.length > 0 && cuts[0]! <= sorted[0]!) cuts.shift();
  return cuts;
}

/** Bin index of v: the number of cut points less than or equal to v. */
export function binOf(cuts: number[], v: number): number {
  let lo = 0;
  let hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cuts[mid]! <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Deterministic pseudo-random numbers in [0, 1) (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
