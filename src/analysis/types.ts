import type { ColumnProfile } from "./profile.ts";
import type { Table } from "./table.ts";

export type Severity = "problem" | "warning" | "note";
export type Section = "leakage" | "contamination" | "basics";

export type CheckId =
  | "single-feature-leakage"
  | "target-rewording"
  | "identifier-column"
  | "exact-duplicates"
  | "conflicting-labels"
  | "near-duplicates"
  | "split-contamination"
  | "train-test-shift"
  | "missing-values"
  | "constant-column"
  | "near-constant-column"
  | "mixed-types"
  | "impossible-values"
  | "class-imbalance"
  | "date-random-split"
  | "ragged-rows"
  | "text-encoding";

export interface Finding {
  check: CheckId;
  section: Section;
  severity: Severity;
  column?: string;
  title: string;
  /** How the value was measured, in one or two sentences. */
  method: string;
  /** The measured value, as shown to the user. */
  value: string;
  /** Row numbers, example values or counts behind the value. */
  evidence: string[];
}

export interface SplitInfo {
  /** 1 marks a test row, 0 a training row. */
  isTest: Uint8Array;
  description: string;
  fromColumn: string | null;
  testRows: number;
}

export interface TargetInfo {
  index: number;
  name: string;
  /** Class code per row, -1 where the target is missing. */
  codes: Int32Array;
  labels: string[];
  binned: boolean;
  missing: number;
}

export interface Context {
  table: Table;
  profiles: ColumnProfile[];
  target: TargetInfo | null;
  split: SplitInfo;
  splitColumn: number | null;
  idLike: Set<number>;
  /** Start of the day the check runs, epoch milliseconds UTC. */
  today: number;
}

export interface LeakageScore {
  column: string;
  accuracy: number;
  baseline: number;
  gain: number;
  /** Out-of-fold AUC of the one-column logistic probe; NaN when the probe did not run on this column. */
  probeAuc: number;
  /** Out-of-fold R squared of the one-column linear probe, for a numeric target; NaN otherwise. */
  probeR2: number;
  flagged: boolean;
}

export interface ColumnSummary {
  name: string;
  kind: string;
  missing: number;
  distinct: number;
  topValue: string;
  topShare: number;
}

export interface Report {
  fileName: string;
  rows: number;
  columns: number;
  delimiter: string;
  target: string | null;
  targetClasses: { label: string; count: number }[];
  targetBinned: boolean;
  split: string;
  columnSummaries: ColumnSummary[];
  findings: Finding[];
  leakageScores: LeakageScore[];
  checksRun: string[];
  notChecked: string[];
  checkedOn: string;
}

export const fmt = (x: number, digits = 3): string => (Number.isFinite(x) ? x.toFixed(digits) : "n/a");
export const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
export const rowList = (rows: number[]): string => rows.map((r) => `row ${r}`).join(", ");

/** "1 warning", "2 warnings": how many findings of one severity a report has, in words. */
export function severityCount(r: Pick<Report, "findings">, severity: Finding["severity"]): string {
  return counted(r.findings.filter((f) => f.severity === severity).length, severity);
}

/** A count with its noun, singular for one: counted(1, "row") is "1 row", counted(2, "copy", "copies") is "2 copies". */
export function counted(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}
