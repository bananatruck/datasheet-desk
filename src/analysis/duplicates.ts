import { THRESHOLDS } from "./thresholds.ts";
import { DATE, DECIMAL, INTEGER, MISSING } from "./values.ts";
import { counted, fmt, pct, rowList, type Context, type Finding } from "./types.ts";

/** One cell of a row key: its length, then its text, so no cell content can shift the boundary between cells. */
const part = (s: string): string => `${s.length}:${s}`;

/** Exact key: the raw cells, each length-prefixed, leaving out the columns in skip. */
export function exactKeys(ctx: Context, ...skip: (number | null)[]): string[] {
  const { columns, rowCount } = ctx.table;
  const keys: string[] = new Array(rowCount);
  for (let r = 0; r < rowCount; r++) {
    let k = "";
    for (let c = 0; c < columns.length; c++) if (!skip.includes(c)) k += part(columns[c]![r]!);
    keys[r] = k;
  }
  return keys;
}

function normaliseCell(raw: string, kind: number, num: number): string {
  if (kind === MISSING) return "";
  if (kind === INTEGER || kind === DECIMAL) return String(Number(num.toPrecision(THRESHOLDS.nearDuplicateSignificantFigures)));
  if (kind === DATE) return String(num);
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Near key: normalised cells, identifier-like columns and the split column left out. */
export function nearKeys(ctx: Context): string[] {
  const { columns, rowCount } = ctx.table;
  const keep = ctx.profiles.filter((p) => !ctx.idLike.has(p.index) && p.index !== ctx.splitColumn);
  const keys: string[] = new Array(rowCount);
  for (let r = 0; r < rowCount; r++) {
    let k = "";
    for (const p of keep) k += part(normaliseCell(columns[p.index]![r]!, p.kinds[r]!, p.nums[r]!));
    keys[r] = k;
  }
  return keys;
}

export function duplicateChecks(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const n = ctx.table.rowCount;
  if (n === 0) return findings;
  const exact = exactKeys(ctx, ctx.splitColumn);
  const near = nearKeys(ctx);

  // Exact duplicates: rows whose key appeared on an earlier row.
  const firstExact = new Map<string, number>();
  const exactPairs: [number, number][] = [];
  let exactExtra = 0;
  const isExactCopy = new Uint8Array(n);
  for (let r = 0; r < n; r++) {
    const first = firstExact.get(exact[r]!);
    if (first === undefined) firstExact.set(exact[r]!, r);
    else {
      exactExtra++;
      isExactCopy[r] = 1;
      if (exactPairs.length < THRESHOLDS.maxEvidence) exactPairs.push([first + 1, r + 1]);
    }
  }
  if (exactExtra > 0) {
    findings.push({
      check: "exact-duplicates",
      section: "contamination",
      severity: "warning",
      title: exactExtra === 1 ? "1 row is an exact copy of an earlier row" : `${exactExtra} rows are exact copies of an earlier row`,
      method: "Rows whose cells are identical, character for character" + (ctx.splitColumn !== null ? ", ignoring the split column." : "."),
      value: `${counted(exactExtra, "extra copy", "extra copies")} (${pct(exactExtra / n)} of rows)`,
      evidence: exactPairs.map(([a, b]) => `row ${b} repeats row ${a}`),
    });
  }

  // Near duplicates: same normalised key as an earlier row, but not an exact copy.
  const firstNear = new Map<string, number>();
  const nearPairs: [number, number][] = [];
  let nearExtra = 0;
  for (let r = 0; r < n; r++) {
    const first = firstNear.get(near[r]!);
    if (first === undefined) firstNear.set(near[r]!, r);
    else if (!isExactCopy[r]) {
      nearExtra++;
      if (nearPairs.length < THRESHOLDS.maxEvidence) nearPairs.push([first + 1, r + 1]);
    }
  }
  const ignored = ctx.profiles.filter((p) => ctx.idLike.has(p.index)).map((p) => `"${p.name}"`);
  if (nearExtra > 0) {
    findings.push({
      check: "near-duplicates",
      section: "contamination",
      severity: "warning",
      title: `${counted(nearExtra, "row")} nearly ${nearExtra === 1 ? "repeats" : "repeat"} an earlier row`,
      method:
        `Rows that match after lower-casing and trimming text, collapsing spaces and rounding numbers to ${THRESHOLDS.nearDuplicateSignificantFigures} significant figures` +
        (ignored.length ? `, ignoring identifier-like columns (${ignored.join(", ")})` : "") +
        `. Exact copies are not counted again. This is a heuristic: two different records can match by chance when the file has few columns.`,
      value: `${counted(nearExtra, "row")} (${pct(nearExtra / n)} of rows)`,
      evidence: nearPairs.map(([a, b]) => `row ${b} nearly repeats row ${a}`),
    });
  }

  // Conflicting labels: same cells apart from the target, different target values.
  const t = ctx.target;
  if (t) {
    // The split column says where a row went, not what it holds, so a copy on the other side of the split still counts.
    const noTarget = exactKeys(ctx, t.index, ctx.splitColumn);
    const seen = new Map<string, { row: number; y: number; conflict: boolean }>();
    let conflictRows = 0;
    const examples: string[] = [];
    for (let r = 0; r < n; r++) {
      const y = t.codes[r]!;
      if (y < 0) continue;
      const k = noTarget[r]!;
      const prev = seen.get(k);
      if (!prev) seen.set(k, { row: r, y, conflict: false });
      else if (prev.y !== y) {
        conflictRows++;
        if (examples.length < THRESHOLDS.maxEvidence) {
          examples.push(`row ${r + 1} matches row ${prev.row + 1} except the target ("${t.labels[y]}" vs "${t.labels[prev.y]}")`);
        }
      }
    }
    if (conflictRows > 0) {
      findings.push({
        check: "conflicting-labels",
        section: "contamination",
        severity: "problem",
        title: `${counted(conflictRows, "row")} ${conflictRows === 1 ? "repeats" : "repeat"} another row with a different target`,
        method:
          `Rows identical in every column except the target "${t.name}"` +
          (ctx.splitColumn !== null ? `, ignoring the split column,` : "") +
          ` where the target value differs from the first such row.`,
        value: counted(conflictRows, "row"),
        evidence: examples,
      });
    }
  }

  // Split contamination: test rows with an exact or near duplicate among training rows.
  const isTest = ctx.split.isTest;
  const trainExact = new Set<string>();
  const trainNear = new Set<string>();
  for (let r = 0; r < n; r++) {
    if (!isTest[r]) {
      trainExact.add(exact[r]!);
      trainNear.add(near[r]!);
    }
  }
  let leakedExact = 0;
  let leakedNear = 0;
  const leakExamples: number[] = [];
  for (let r = 0; r < n; r++) {
    if (!isTest[r]) continue;
    if (trainExact.has(exact[r]!)) leakedExact++;
    else if (trainNear.has(near[r]!)) leakedNear++;
    else continue;
    if (leakExamples.length < THRESHOLDS.maxEvidence) leakExamples.push(r + 1);
  }
  // Expected count over random splits, from the size of each near-duplicate group.
  let expected = 0;
  if (ctx.split.fromColumn === null) {
    const sizes = new Map<string, number>();
    for (const k of near) sizes.set(k, (sizes.get(k) ?? 0) + 1);
    const pt = THRESHOLDS.testFraction;
    for (const k of sizes.values()) if (k > 1) expected += k * pt * (1 - Math.pow(pt, k - 1));
  }
  const leaked = leakedExact + leakedNear;
  if (leaked > 0 || expected >= 0.5) {
    findings.push({
      check: "split-contamination",
      section: "contamination",
      // With no copy in this split, the expected count alone is a warning, and the title says so.
      severity: leaked > 0 ? "problem" : "warning",
      title:
        leaked > 0
          ? `${counted(leaked, "test row")} ${leaked === 1 ? "has" : "have"} a copy or near copy in the training rows`
          : `No test row has a copy in the training rows of this split, but about ${fmt(expected, 1)} would in a typical random split`,
      method:
        `Splits the rows with ${ctx.split.description}, then counts test rows whose exact cells, or near-duplicate key (text normalised, numbers rounded, identifier-like columns ignored), also occur among training rows.` +
        (ctx.split.fromColumn === null
          ? ` The expected count over all random splits with the same test share is the sum, over each group of k matching rows, of k x ${pt(THRESHOLDS.testFraction)} x (1 - ${pt(THRESHOLDS.testFraction)}^(k-1)).`
          : ""),
      value:
        `${leakedExact} exact and ${leakedNear} near copies among ${ctx.split.testRows} test rows (${pct(leaked / Math.max(1, ctx.split.testRows))})` +
        (ctx.split.fromColumn === null ? `; expected over random splits: ${fmt(expected, 1)}` : ""),
      evidence: leakExamples.length ? [`test rows with a training copy: ${rowList(leakExamples)}`, "split by group (for example by customer) or drop duplicates before splitting"] : [],
    });
  }
  return findings;
}

function pt(x: number): string {
  return String(x);
}
