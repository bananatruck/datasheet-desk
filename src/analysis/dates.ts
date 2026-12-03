import { THRESHOLDS } from "./thresholds.ts";
import { DATE } from "./values.ts";
import { fmt, pct, type Context, type Finding } from "./types.ts";

/** Total variation distance between two class-count vectors. */
export function totalVariation(a: number[], b: number[]): number {
  const sa = a.reduce((x, y) => x + y, 0);
  const sb = b.reduce((x, y) => x + y, 0);
  if (sa === 0 || sb === 0) return 0;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i]! / sa - b[i]! / sb);
  return d / 2;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Compares the target over time for every date column. A date column that could not be compared is named in skipped
 * with the reason, and compared counts the columns that were, so the report never lists a comparison that did not run.
 */
export function dateChecks(ctx: Context): { findings: Finding[]; compared: number; skipped: string[] } {
  const findings: Finding[] = [];
  const skipped: string[] = [];
  const t = ctx.target;
  if (!t || t.labels.length < 2) return { findings, compared: 0, skipped };
  const notCompared = (name: string, why: string) => skipped.push(`Dates and random splits: "${name}" was not compared, because ${why}.`);
  const n = ctx.table.rowCount;
  for (const p of ctx.profiles) {
    if (p.kind !== "date" || p.index === t.index) continue;
    const rows: number[] = [];
    for (let r = 0; r < n; r++) if (p.kinds[r] === DATE && t.codes[r]! >= 0) rows.push(r);
    if (rows.length < THRESHOLDS.minDatedRows) {
      notCompared(p.name, `only ${rows.length} ${rows.length === 1 ? "row has" : "rows have"} both a date and a target (${THRESHOLDS.minDatedRows} needed)`);
      continue;
    }
    rows.sort((a, b) => p.nums[a]! - p.nums[b]!);
    const q = Math.floor(rows.length / 4);
    const ts = (i: number) => p.nums[rows[i]!]!;
    // The earliest quarter is widened to every row sharing its last date, and the latest quarter to every row sharing
    // its first date, so rows with one timestamp never land on both sides. Without two distinct groups there is no drift
    // to measure.
    let earlyEnd = q;
    while (earlyEnd < rows.length && ts(earlyEnd) === ts(q - 1)) earlyEnd++;
    let lateStart = rows.length - q;
    while (lateStart > 0 && ts(lateStart - 1) === ts(rows.length - q)) lateStart--;
    if (earlyEnd > lateStart) {
      // Either every row has one date, or one date's rows straddle both quarter boundaries (10 / 80 / 10 over three dates).
      notCompared(
        p.name,
        ts(0) === ts(rows.length - 1)
          ? "every row with a date and a target shares one date, so the earliest and latest quarters cannot be told apart"
          : "the rows on one date reach into both the earliest and the latest quarter, so the two groups would share rows and cannot be compared",
      );
      continue;
    }
    const C = t.labels.length;
    const early = new Array<number>(C).fill(0);
    const late = new Array<number>(C).fill(0);
    for (let i = 0; i < earlyEnd; i++) early[t.codes[rows[i]!]!]!++;
    for (let i = lateStart; i < rows.length; i++) late[t.codes[rows[i]!]!]!++;
    // When every dated row has the same target, the date's presence is what matters; the leakage check covers that.
    const classes = new Set(rows.map((r) => t.codes[r]!));
    if (classes.size < 2) {
      notCompared(p.name, "every row with a date has the same target value; the leakage checks cover a date that only appears with one label");
      continue;
    }
    const tvd = totalVariation(early, late);
    let maxTrain = -Infinity;
    for (const r of rows) if (!ctx.split.isTest[r]) maxTrain = Math.max(maxTrain, p.nums[r]!);
    let testDated = 0;
    let before = 0;
    for (const r of rows) {
      if (!ctx.split.isTest[r]) continue;
      testDated++;
      if (p.nums[r]! < maxTrain) before++;
    }
    const share = testDated ? before / testDated : 0;
    const drift = tvd >= THRESHOLDS.dateDriftMinDistance;
    const show = (counts: number[]) => {
      const s = counts.reduce((a, b) => a + b, 0);
      return counts.map((c, i) => `"${t.labels[i]}" ${pct(c / Math.max(1, s))}`).join(", ");
    };
    findings.push({
      check: "date-random-split",
      section: "basics",
      severity: drift ? "warning" : "note",
      column: p.name,
      // The title names the split the checks used: a random one, or the file's own.
      title:
        ctx.split.fromColumn === null
          ? drift
            ? `"${p.name}": the target changes over time, so a random split lets the model see the future`
            : `"${p.name}" is a date column; a random split mixes past and future rows`
          : `"${p.name}"${drift ? ": the target changes over time;" : " is a date column;"} ${pct(share)} of dated test rows in the file's split come before the latest training row`,
      method:
        `Rows with a date and a target are sorted by date. Measured: the total variation distance between the target distribution in the earliest and the latest quarter of those rows (rows sharing a boundary date are kept together), ` +
        `and the share of test rows dated before the latest training row. A warning when the distance is ${THRESHOLDS.dateDriftMinDistance} or more. ` +
        `If the model will predict future rows, split by date instead.`,
      value: `distance ${fmt(tvd)}; ${pct(share)} of dated test rows are earlier than the latest training row`,
      evidence: [
        `earliest quarter (${day(ts(0))} to ${day(ts(earlyEnd - 1))}, ${earlyEnd} rows): ${show(early)}`,
        `latest quarter (${day(ts(lateStart))} to ${day(ts(rows.length - 1))}, ${rows.length - lateStart} rows): ${show(late)}`,
      ],
    });
  }
  return { findings, compared: findings.length, skipped };
}
