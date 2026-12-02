import { basicChecks, identifierFindings } from "./basics.ts";
import { encodeTarget, findSplitColumn, idLikeColumns, makeSplit } from "./context.ts";
import { dateChecks } from "./dates.ts";
import { duplicateChecks } from "./duplicates.ts";
import { leakageChecks } from "./leakage.ts";
import { adversarialValidation } from "./probes.ts";
import { profileColumn, type ColumnProfile } from "./profile.ts";
import type { Table } from "./table.ts";
import { THRESHOLDS } from "./thresholds.ts";
import type { Context, Finding, Report, Severity } from "./types.ts";

/** Profiles every column once; profiles do not depend on the target. */
export function profileTable(table: Table): ColumnProfile[] {
  return table.header.map((_, i) => profileColumn(table, i));
}

const ORDER: Record<Severity, number> = { problem: 0, warning: 1, note: 2 };

export const ALWAYS_NOT_CHECKED = [
  "Leakage that needs domain knowledge: a column recorded after the outcome that does not predict it on its own.",
  "Leakage through two or more columns together; every leakage score here uses one column at a time.",
  "Whether the labels are correct.",
  "Fairness, bias against groups of people, and how the rows were sampled.",
  "Personal or sensitive data in the file.",
  "The meaning of free-text columns.",
  "The same entity (for example one customer) appearing in several rows that are not near-duplicates; a group split would need a column that names the group.",
  "Whether this file looks like the data the model will see in use.",
];

export function analyse(table: Table, targetIndex: number | null, opts: { fileName: string; today: Date; profiles?: ColumnProfile[] }): Report {
  let profiles = opts.profiles ?? profileTable(table);
  const today = Date.UTC(opts.today.getUTCFullYear(), opts.today.getUTCMonth(), opts.today.getUTCDate());
  const splitColumn = findSplitColumn(table);
  const target = targetIndex === null || targetIndex === splitColumn ? null : encodeTarget(table, profiles[targetIndex]!);
  if (target && !target.binned) {
    // A class target's only missing cells are empty ones, so every measurement of it uses that rule; the cached
    // profiles stay as they are, so the column counts tokens as missing again when it is a feature.
    profiles = profiles.map((p) => (p.index === target.index ? profileColumn(table, p.index, true) : p));
  }
  const split = makeSplit(table, splitColumn);
  const idLike = idLikeColumns(profiles, table.rowCount, [targetIndex, splitColumn]);
  const ctx: Context = { table, profiles, target, split, splitColumn, idLike, today };

  const { findings: leak, scores, probesSkipped, skipped: leakSkipped } = leakageChecks(ctx);
  const shift = adversarialValidation(ctx);
  const dates = dateChecks(ctx);
  const findings: Finding[] = [...leak, ...identifierFindings(ctx), ...duplicateChecks(ctx), ...(shift.finding ? [shift.finding] : []), ...basicChecks(ctx), ...dates.findings];
  findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);

  const notChecked: string[] = [];
  const tooFew = table.rowCount < THRESHOLDS.minRowsForChecks;
  if (!target) notChecked.push("Label leakage, rewording, conflicting labels, class imbalance and date drift: no target column was chosen.");
  else if (target.labels.length < 2) notChecked.push(`Label leakage and class balance: the target "${target.name}" has fewer than two values.`);
  else if (target.labels.length > THRESHOLDS.maxTargetClasses) notChecked.push(`Label leakage and rewording: the target "${target.name}" has ${target.labels.length} distinct values, more than the ${THRESHOLDS.maxTargetClasses} these checks handle; it may be an identifier rather than a label.`);
  else if (tooFew) notChecked.push(`Label leakage and identifier columns: the file has fewer than ${THRESHOLDS.minRowsForChecks} rows.`);
  if (target?.binned) notChecked.push("Class imbalance and rewording of the target: the target is numeric and was binned, so there are no classes to compare.");
  if (leakSkipped) notChecked.push(leakSkipped);
  if (probesSkipped) notChecked.push(probesSkipped);
  if (shift.skipped) notChecked.push(shift.skipped);
  notChecked.push(...dates.skipped);
  if (!profiles.some((p) => p.kind === "date")) notChecked.push("Dates and random splits: no column was recognised as a date (formats read: YYYY-MM-DD, YYYY/MM/DD with optional time, and MM/DD/YYYY).");
  notChecked.push(...ALWAYS_NOT_CHECKED);

  const checksRun = [
    scores.length > 0 && !leakSkipped ? "single-feature leakage" : null,
    scores.length > 0 && !target?.binned ? "rewording of the target" : null,
    scores.some((s) => Number.isFinite(s.probeAuc)) ? "logistic leakage probes" : null,
    scores.some((s) => Number.isFinite(s.probeR2)) ? "linear leakage probes" : null,
    !tooFew ? "identifier-like columns" : null,
    "exact duplicates",
    "near duplicates",
    target ? "conflicting labels" : null,
    "split contamination",
    shift.finding ? "adversarial validation of the split" : null,
    "missing values",
    "constant and near-constant columns",
    "mixed types",
    "impossible values",
    target && !target.binned ? "class imbalance" : null,
    dates.compared > 0 ? "dates and random splits" : null,
    "rows with the wrong number of fields",
  ].filter((x): x is string => x !== null);

  // One pass over the rows: a scan per class would take minutes for a target with tens of thousands of values.
  const classCounts = new Array<number>(target?.labels.length ?? 0).fill(0);
  if (target) for (const y of target.codes) if (y >= 0) classCounts[y]!++;
  const targetClasses = target ? target.labels.map((label, i) => ({ label, count: classCounts[i]! })) : [];

  return {
    fileName: opts.fileName,
    rows: table.rowCount,
    columns: table.header.length,
    delimiter: table.delimiter === "\t" ? "tab" : table.delimiter,
    target: target?.name ?? null,
    targetClasses,
    targetBinned: target?.binned ?? false,
    split: split.description,
    columnSummaries: profiles.map((p) => ({
      name: p.name,
      kind: p.kind,
      missing: p.missing,
      distinct: p.distinct,
      topValue: p.topValue,
      topShare: table.rowCount ? p.topCount / table.rowCount : 0,
    })),
    findings,
    leakageScores: scores,
    checksRun,
    notChecked,
    checkedOn: new Date(today).toISOString().slice(0, 10),
  };
}
