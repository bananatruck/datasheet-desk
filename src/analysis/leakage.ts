import { binOf, quantileCuts } from "./stats.ts";
import { THRESHOLDS } from "./thresholds.ts";
import { fitsKind, type ColumnProfile } from "./profile.ts";
import { MISSING } from "./values.ts";
import { auc2, aucReaches, leakageProbes } from "./probes.ts";
import { fmt, pct, type Context, type Finding, type LeakageScore } from "./types.ts";

/**
 * One key per row for a one-column lookup model. Missing is key 0. Numbers and dates with many distinct values go into
 * quantile bins learned on training rows only; every other cell keeps its trimmed text as the key.
 */
export function featureKeys(ctx: Context, p: ColumnProfile): { keys: Int32Array; count: number } {
  const n = ctx.table.rowCount;
  const col = ctx.table.columns[p.index]!;
  const keys = new Int32Array(n);
  const isTest = ctx.split.isTest;
  const binned = (p.kind === "number" || p.kind === "date") && p.distinct > THRESHOLDS.leakageMaxExactValues;
  let cuts: number[] = [];
  if (binned) {
    const vals: number[] = [];
    for (let r = 0; r < n; r++) if (!isTest[r] && fitsKind(p.kind, p.kinds[r]!)) vals.push(p.nums[r]!);
    cuts = quantileCuts(Float64Array.from(vals).sort(), THRESHOLDS.leakageBins);
  }
  const base = binned ? cuts.length + 2 : 1;
  const dict = new Map<string, number>();
  for (let r = 0; r < n; r++) {
    const k = p.kinds[r]!;
    if (k === MISSING) keys[r] = 0;
    else if (binned && fitsKind(p.kind, k)) keys[r] = 1 + binOf(cuts, p.nums[r]!);
    else {
      const v = col[r]!.trim();
      let id = dict.get(v);
      if (id === undefined) {
        id = base + dict.size;
        dict.set(v, id);
      }
      keys[r] = id;
    }
  }
  return { keys, count: base + dict.size };
}

/** Held-out accuracy of the one-column lookup model and of always predicting the training majority. */
export function singleFeatureScore(ctx: Context, p: ColumnProfile): { accuracy: number; baseline: number; tested: number } {
  const t = ctx.target!;
  const C = t.labels.length;
  const { keys, count } = featureKeys(ctx, p);
  const classTotals = new Int32Array(C);
  const n = ctx.table.rowCount;
  const isTest = ctx.split.isTest;
  // Counts per (key, class): a dense array when small, else a map of the pairs that occur.
  const dense = count * C <= 4_000_000;
  const counts = dense ? new Int32Array(count * C) : null;
  const sparse = dense ? null : new Map<number, number>();
  for (let r = 0; r < n; r++) {
    const y = t.codes[r]!;
    if (y < 0 || isTest[r]) continue;
    const cell = keys[r]! * C + y;
    if (counts) counts[cell]!++;
    else sparse!.set(cell, (sparse!.get(cell) ?? 0) + 1);
    classTotals[y]!++;
  }
  let majority = 0;
  for (let c = 1; c < C; c++) if (classTotals[c]! > classTotals[majority]!) majority = c;
  const prediction = new Int32Array(count).fill(majority);
  const bestCount = new Int32Array(count);
  const consider = (cell: number, v: number) => {
    const k = Math.floor(cell / C);
    if (v > bestCount[k]!) {
      bestCount[k] = v;
      prediction[k] = cell % C;
    }
  };
  if (counts) {
    for (let cell = 0; cell < counts.length; cell++) if (counts[cell]! > 0) consider(cell, counts[cell]!);
  } else {
    for (const [cell, v] of sparse!) consider(cell, v);
  }
  let tested = 0;
  let right = 0;
  let baseRight = 0;
  for (let r = 0; r < n; r++) {
    const y = t.codes[r]!;
    if (y < 0 || !isTest[r]) continue;
    tested++;
    if (prediction[keys[r]!] === y) right++;
    if (majority === y) baseRight++;
  }
  return { accuracy: tested ? right / tested : NaN, baseline: tested ? baseRight / tested : NaN, tested };
}

export function normalisedGain(accuracy: number, baseline: number): number {
  return baseline >= 1 ? 0 : (accuracy - baseline) / (1 - baseline);
}

/**
 * Agreement of the best one-to-one pairing between a column's values and the target's classes (greedy, by count).
 * Returns null when the column has more values than the target has classes.
 */
export function rewordingAgreement(ctx: Context, p: ColumnProfile): { agreement: number; baseline: number; pairs: [string, string][] } | null {
  const t = ctx.target!;
  const C = t.labels.length;
  const col = ctx.table.columns[p.index]!;
  const valueCount = p.distinct + (p.missing > 0 ? 1 : 0);
  if (valueCount < 2 || valueCount > C) return null;
  const dict = new Map<string, number>();
  const names: string[] = [];
  const n = ctx.table.rowCount;
  const cells: number[] = [];
  let total = 0;
  for (let r = 0; r < n; r++) {
    const y = t.codes[r]!;
    if (y < 0) continue;
    const v = p.kinds[r] === MISSING ? "(missing)" : col[r]!.trim();
    let id = dict.get(v);
    if (id === undefined) {
      id = names.length;
      dict.set(v, id);
      names.push(v);
    }
    cells.push(id * C + y);
    total++;
  }
  const table = new Map<number, number>();
  for (const c of cells) table.set(c, (table.get(c) ?? 0) + 1);
  const ranked = [...table.entries()].sort((a, b) => b[1] - a[1]);
  const usedV = new Set<number>();
  const usedY = new Set<number>();
  let matched = 0;
  const pairs: [string, string][] = [];
  for (const [cell, count] of ranked) {
    const v = Math.floor(cell / C);
    const y = cell % C;
    if (usedV.has(v) || usedY.has(y)) continue;
    usedV.add(v);
    usedY.add(y);
    matched += count;
    pairs.push([names[v]!, t.labels[y]!]);
  }
  // What a column with one value would get for free: the share of the most common target value.
  const classCounts = new Array<number>(C).fill(0);
  for (const c of cells) classCounts[c % C]!++;
  const baseline = total ? Math.max(...classCounts) / total : 0;
  return { agreement: total ? matched / total : 0, baseline, pairs };
}

const LEAK_METHOD =
  `A lookup model on this column alone, learned on the training rows and scored on the held-out rows. ` +
  `Numbers and dates with more than ${THRESHOLDS.leakageMaxExactValues} distinct values are cut into ${THRESHOLDS.leakageBins} quantile bins; every other value is its own key, and missing counts as a value. ` +
  `Flagged when held-out accuracy is at least ${THRESHOLDS.leakageMinAccuracy} and the normalised gain over always predicting the majority class is at least ${THRESHOLDS.leakageMinGain}.`;

/** The probe's score for sorting when the lookup model did not run; a probe that did not run sorts last. */
function probeScore(s: LeakageScore): number {
  const v = Number.isFinite(s.probeR2) ? s.probeR2 : s.probeAuc;
  return Number.isFinite(v) ? v : -Infinity;
}

export function leakageChecks(ctx: Context): { findings: Finding[]; scores: LeakageScore[]; probesSkipped: string | null; skipped: string | null } {
  const findings: Finding[] = [];
  const scores: LeakageScore[] = [];
  const t = ctx.target;
  if (!t || t.labels.length < 2 || t.labels.length > THRESHOLDS.maxTargetClasses || ctx.table.rowCount < THRESHOLDS.minRowsForChecks) {
    return { findings, scores, probesSkipped: null, skipped: null };
  }
  // The lookup model needs labelled rows on both sides of the split; the reason is reported rather than a NaN score.
  // Rewording and the probes use every labelled row and do not need the split, so they run either way.
  let labelledTest = 0;
  let labelledTrain = 0;
  for (let r = 0; r < ctx.table.rowCount; r++) {
    if (t.codes[r]! < 0) continue;
    if (ctx.split.isTest[r]) labelledTest++;
    else labelledTrain++;
  }
  const lookupRuns = labelledTest > 0 && labelledTrain > 0;
  const lookupGap = labelledTest > 0 ? "no training row has a target" : labelledTrain > 0 ? "no held-out row has a target" : "no row has a target";
  const skipped = lookupRuns
    ? null
    : `Single-column lookup model: no test row of the split has a value in "${t.name}" (or no training row does), so there is nothing to score held out; rewording and the probes, which do not need the split, still ran.`;
  const probes = leakageProbes(ctx);
  for (const p of ctx.profiles) {
    if (p.index === t.index || p.index === ctx.splitColumn) continue;
    const reword = t.binned ? null : rewordingAgreement(ctx, p);
    const rewordGain = reword ? normalisedGain(reword.agreement, reword.baseline) : 0;
    const isReword = reword !== null && reword.agreement >= THRESHOLDS.rewordMinAgreement && rewordGain >= THRESHOLDS.leakageMinGain;
    if (isReword) {
      findings.push({
        check: "target-rewording",
        section: "leakage",
        severity: "problem",
        column: p.name,
        title: `"${p.name}" looks like a rewording of the target "${t.name}"`,
        method:
          `Pairs each value of the column with one target value (greedy one-to-one matching by count) and measures how many rows agree with the pairing. ` +
          `Flagged at ${THRESHOLDS.rewordMinAgreement} or more, when the normalised gain over the share of the most common target value (what a one-value column gets for free) is at least ${THRESHOLDS.leakageMinGain}.`,
        value: `agreement ${fmt(reword.agreement, 4)} (${pct(reword.agreement)} of rows with a target) vs ${fmt(reword.baseline, 4)} for the most common target value alone (normalised gain ${fmt(rewordGain)})`,
        evidence: reword.pairs.slice(0, THRESHOLDS.maxEvidence).map(([v, y]) => `"${v}" pairs with target "${y}"`),
      });
    }
    const s = lookupRuns ? singleFeatureScore(ctx, p) : { accuracy: NaN, baseline: NaN, tested: 0 };
    const gain = normalisedGain(s.accuracy, s.baseline);
    const probeAuc = probes.auc.get(p.name) ?? NaN;
    const probeR2 = probes.r2.get(p.name) ?? NaN;
    const byLookup = s.accuracy >= THRESHOLDS.leakageMinAccuracy && gain >= THRESHOLDS.leakageMinGain;
    const flagged = byLookup || aucReaches(probeAuc, THRESHOLDS.probeLeakAuc) || aucReaches(probeR2, THRESHOLDS.probeLeakR2);
    scores.push({ column: p.name, accuracy: s.accuracy, baseline: s.baseline, gain, probeAuc, probeR2, flagged });
    if (flagged && !isReword) {
      findings.push({
        check: "single-feature-leakage",
        section: "leakage",
        severity: "problem",
        column: p.name,
        title: `"${p.name}" alone predicts the target suspiciously well`,
        method: lookupRuns ? LEAK_METHOD + (probes.method ? ` Second measure: ${probes.method}` : "") : probes.method,
        value:
          (lookupRuns
            ? `held-out accuracy ${fmt(s.accuracy)} vs majority baseline ${fmt(s.baseline)} (normalised gain ${fmt(gain)}) on ${s.tested} held-out rows`
            : `lookup model not scored (${lookupGap})`) +
          (Number.isFinite(probeAuc) ? `; logistic probe out-of-fold AUC ${auc2(probeAuc)}` : "") +
          (Number.isFinite(probeR2) ? `; linear probe out-of-fold R² ${auc2(probeR2)}` : ""),
        evidence: [
          p.missing > 0 ? `${p.missing} missing cells in this column; whether a value is missing can itself carry the label` : `no missing cells`,
          `ask whether this column is known at prediction time, before the outcome happens`,
        ],
      });
    }
  }
  if (lookupRuns) scores.sort((a, b) => b.gain - a.gain || b.accuracy - a.accuracy);
  else scores.sort((a, b) => probeScore(b) - probeScore(a));
  return { findings, scores, probesSkipped: probes.skipped, skipped };
}
