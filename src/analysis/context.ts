import { binOf, quantileCuts, seededRandom } from "./stats.ts";
import { THRESHOLDS } from "./thresholds.ts";
import { fitsKind, type ColumnProfile } from "./profile.ts";
import { DECIMAL, INTEGER } from "./values.ts";
import type { Table } from "./table.ts";
import type { SplitInfo, TargetInfo } from "./types.ts";

const TARGET_NAMES = ["label", "target", "class", "y", "outcome"];

/** Guesses the target: a column with a target-like name, else the last column that is not the split column. */
export function guessTarget(header: string[], splitColumn: number | null = null): number | null {
  for (const want of TARGET_NAMES) {
    const i = header.findIndex((h) => h.trim().toLowerCase() === want);
    if (i >= 0) return i;
  }
  for (let i = header.length - 1; i >= 0; i--) if (i !== splitColumn) return i;
  return null;
}

const SPLIT_NAMES = ["split", "set", "fold", "partition", "subset"];
const TEST_VALUES = /^(test|testing|valid|validation|val|dev|holdout|eval)$/i;
const TRAIN_VALUES = /^(train|training)$/i;

/** Finds a column that already assigns rows to train and test. */
export function findSplitColumn(table: Table): number | null {
  for (let c = 0; c < table.header.length; c++) {
    if (!SPLIT_NAMES.includes(table.header[c]!.trim().toLowerCase())) continue;
    const values = new Set(table.columns[c]!.map((v) => v.trim()));
    const hasTrain = [...values].some((v) => TRAIN_VALUES.test(v));
    const hasTest = [...values].some((v) => TEST_VALUES.test(v));
    if (hasTrain && hasTest && [...values].every((v) => TRAIN_VALUES.test(v) || TEST_VALUES.test(v))) return c;
  }
  return null;
}

/**
 * A column with a split-like name and both train and test values that findSplitColumn still rejected, because some
 * cells hold other values; returns its name and up to three of those values in order of appearance, else null.
 */
export function rejectedSplitColumn(table: Table): { name: string; others: string[] } | null {
  if (findSplitColumn(table) !== null) return null;
  for (let c = 0; c < table.header.length; c++) {
    if (!SPLIT_NAMES.includes(table.header[c]!.trim().toLowerCase())) continue;
    const values = [...new Set(table.columns[c]!.map((v) => v.trim()))];
    if (!values.some((v) => TRAIN_VALUES.test(v)) || !values.some((v) => TEST_VALUES.test(v))) continue;
    return { name: table.header[c]!, others: values.filter((v) => !TRAIN_VALUES.test(v) && !TEST_VALUES.test(v)).slice(0, 3) };
  }
  return null;
}

export function makeSplit(table: Table, splitColumn: number | null): SplitInfo {
  const n = table.rowCount;
  const isTest = new Uint8Array(n);
  let testRows = 0;
  if (splitColumn !== null) {
    const col = table.columns[splitColumn]!;
    for (let r = 0; r < n; r++) {
      if (TEST_VALUES.test(col[r]!.trim())) {
        isTest[r] = 1;
        testRows++;
      }
    }
    const name = table.header[splitColumn]!;
    return {
      isTest,
      testRows,
      fromColumn: name,
      description: `the file's own split in column "${name}" (${testRows} test or validation rows, ${n - testRows} training rows)`,
    };
  }
  const rand = seededRandom(THRESHOLDS.splitSeed);
  for (let r = 0; r < n; r++) {
    if (rand() < THRESHOLDS.testFraction) {
      isTest[r] = 1;
      testRows++;
    }
  }
  return {
    isTest,
    testRows,
    fromColumn: null,
    description: `a seeded random split by row (seed ${THRESHOLDS.splitSeed}, about ${Math.round(THRESHOLDS.testFraction * 100)}% test): ${testRows} test rows, ${n - testRows} training rows`,
  };
}

// "id", "uuid" or "guid" as a separate word in any case (user_id, ID, UUID), or "Id"/"ID" ending a camel-case name
// after a lower-case letter or digit (customerId, userID). Words that merely end in those letters (PAID, VALID) do not count.
const ID_WORD = /(^|[_\s.-])(id|uuid|guid)$|^(id|uuid|guid)([_\s.-]|$)/i;
const ID_CAMEL = /[a-z0-9](Id|ID)$/;

export function isIdName(name: string): boolean {
  const n = name.trim();
  return ID_WORD.test(n) || ID_CAMEL.test(n);
}

/** Identifier-like columns: nearly every value distinct (text or integer columns), or an id-like name with many distinct values. */
export function idLikeColumns(profiles: ColumnProfile[], rowCount: number, exclude: (number | null)[]): Set<number> {
  const out = new Set<number>();
  if (rowCount < THRESHOLDS.minRowsForChecks) return out;
  for (const p of profiles) {
    if (exclude.includes(p.index) || p.nonMissing === 0) continue;
    const ratio = p.distinct / p.nonMissing;
    const integerOrText = p.kind === "text" || (p.kind === "number" && p.kindCounts[INTEGER] >= p.kindCounts[DECIMAL]);
    if ((integerOrText && ratio >= THRESHOLDS.idMinRatio) || (isIdName(p.name) && ratio >= THRESHOLDS.idNamedMinRatio)) {
      out.add(p.index);
    }
  }
  return out;
}

/** Encodes the target as class codes; a numeric target with many values is cut into quantile bins. */
export function encodeTarget(table: Table, p: ColumnProfile): TargetInfo {
  const n = table.rowCount;
  const codes = new Int32Array(n).fill(-1);
  const col = table.columns[p.index]!;
  let missing = 0;
  if (p.kind === "number" && p.distinct > THRESHOLDS.maxCategoricalTargetValues) {
    // A number too large to store (1e400) reads as infinity; like the linear probe, the bins leave it out as missing.
    const usable = (r: number) => fitsKind("number", p.kinds[r]!) && Number.isFinite(p.nums[r]!);
    const vals: number[] = [];
    for (let r = 0; r < n; r++) if (usable(r)) vals.push(p.nums[r]!);
    const sorted = Float64Array.from(vals).sort();
    const cuts = quantileCuts(sorted, THRESHOLDS.regressionTargetBins);
    const edges = [sorted[0] ?? 0, ...cuts, sorted[sorted.length - 1] ?? 0];
    const labels = edges.slice(0, -1).map((lo, i) => `[${lo}, ${edges[i + 1]}${i === edges.length - 2 ? "]" : ")"}`);
    for (let r = 0; r < n; r++) {
      if (usable(r)) codes[r] = binOf(cuts, p.nums[r]!);
      else missing++;
    }
    return { index: p.index, name: p.name, codes, labels, binned: true, missing };
  }
  const dict = new Map<string, number>();
  const labels: string[] = [];
  for (let r = 0; r < n; r++) {
    // Only an empty cell is a missing target: words such as "None" (no symptoms) or "NA" (North America) are classes.
    const v = col[r]!.trim();
    if (v === "") {
      missing++;
      continue;
    }
    let code = dict.get(v);
    if (code === undefined) {
      code = labels.length;
      dict.set(v, code);
      labels.push(v);
    }
    codes[r] = code;
  }
  return { index: p.index, name: p.name, codes, labels, binned: false, missing };
}

