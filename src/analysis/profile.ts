import { BOOLEAN, DATE, DECIMAL, INTEGER, MISSING, TEXT, classify, type CellKind } from "./values.ts";
import type { Table } from "./table.ts";

export type ColumnKind = "number" | "date" | "boolean" | "text" | "empty";

export interface ColumnProfile {
  index: number;
  name: string;
  /** Kind of every cell, by row. */
  kinds: Uint8Array;
  /** Numeric value of every cell (dates in epoch milliseconds), NaN where there is none. */
  nums: Float64Array;
  kindCounts: Record<CellKind, number>;
  missing: number;
  nonMissing: number;
  /** Distinct trimmed values among non-missing cells. */
  distinct: number;
  /** Most common value over all rows, missing cells counted together as one value. */
  topValue: string;
  topCount: number;
  kind: ColumnKind;
}

/**
 * Profiles one column. With emptyOnlyMissing (used for a categorical target), only an empty cell is missing: tokens
 * such as "None" or "NA" are values, as they are when the target is encoded into classes.
 */
export function profileColumn(table: Table, index: number, emptyOnlyMissing = false): ColumnProfile {
  const col = table.columns[index]!;
  const n = table.rowCount;
  const kinds = new Uint8Array(n);
  const nums = new Float64Array(n);
  const kindCounts: Record<CellKind, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const counts = new Map<string, number>();
  const decimalComma = table.delimiter === ";";
  for (let r = 0; r < n; r++) {
    const raw = col[r]!;
    let [k, v] = classify(raw, decimalComma);
    if (emptyOnlyMissing && k === MISSING && raw.trim() !== "") [k, v] = [TEXT, NaN];
    kinds[r] = k;
    nums[r] = v;
    kindCounts[k]++;
    const key = k === MISSING ? "\u0000missing" : raw.trim();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let topValue = "";
  let topCount = 0;
  for (const [v, c] of counts) {
    if (c > topCount) {
      topCount = c;
      topValue = v;
    }
  }
  const missing = kindCounts[MISSING];
  const distinct = counts.size - (counts.has("\u0000missing") ? 1 : 0);
  if (topValue === "\u0000missing") topValue = "(missing)";
  const groups: [ColumnKind, number][] = [
    ["number", kindCounts[INTEGER] + kindCounts[DECIMAL]],
    ["date", kindCounts[DATE]],
    ["boolean", kindCounts[BOOLEAN]],
    ["text", kindCounts[TEXT]],
  ];
  let kind: ColumnKind = "empty";
  let best = 0;
  for (const [k, c] of groups) {
    if (c > best) {
      best = c;
      kind = k;
    }
  }
  return {
    index,
    name: table.header[index]!,
    kinds,
    nums,
    kindCounts,
    missing,
    nonMissing: n - missing,
    distinct,
    topValue,
    topCount,
    kind,
  };
}

/** True when a cell's kind fits its column's dominant kind. */
export function fitsKind(kind: ColumnKind, cell: number): boolean {
  switch (kind) {
    case "number":
      return cell === INTEGER || cell === DECIMAL;
    case "date":
      return cell === DATE;
    case "boolean":
      return cell === BOOLEAN;
    case "text":
      return true;
    case "empty":
      return cell === MISSING;
  }
}
