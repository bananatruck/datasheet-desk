import { THRESHOLDS } from "./thresholds.ts";
import { fitsKind, type ColumnProfile } from "./profile.ts";
import { DATE, DECIMAL, INTEGER, KIND_NAMES, MISSING, MISSING_TOKENS, parseDate, type CellKind } from "./values.ts";
import { counted, fmt, pct, type Context, type Finding } from "./types.ts";

/** Splits a column name into lower-case words: "monthlySpend_USD" gives ["monthly", "spend", "usd"]. */
export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

interface Rule {
  label: string;
  words: string[];
  ok: (v: number) => boolean;
}

export const RULES: Rule[] = [
  { label: "an age outside 0 to 130", words: ["age"], ok: (v) => v >= 0 && v <= 130 },
  {
    label: "a negative count, price, amount or duration",
    words: ["count", "qty", "quantity", "price", "amount", "cost", "spend", "salary", "income", "duration", "weight", "height", "calls", "visits", "tenure", "years", "months", "days"],
    ok: (v) => v >= 0,
  },
  { label: "a percentage outside 0 to 100", words: ["percent", "pct", "percentage"], ok: (v) => v >= 0 && v <= 100 },
  { label: "a probability outside 0 to 1", words: ["prob", "probability"], ok: (v) => v >= 0 && v <= 1 },
  { label: "a latitude outside -90 to 90", words: ["lat", "latitude"], ok: (v) => v >= -90 && v <= 90 },
  { label: "a longitude outside -180 to 180", words: ["lon", "lng", "longitude"], ok: (v) => v >= -180 && v <= 180 },
];

export function identifierFindings(ctx: Context): Finding[] {
  return [...ctx.idLike].map((i) => {
    const p = ctx.profiles[i]!;
    const ratio = p.distinct / Math.max(1, p.nonMissing);
    return {
      check: "identifier-column" as const,
      section: "leakage" as const,
      severity: "warning" as const,
      column: p.name,
      title: `"${p.name}" looks like an identifier`,
      method:
        `Distinct values divided by non-missing values, for text and integer columns, flagged at ${THRESHOLDS.idMinRatio} or more; ` +
        `or a name such as "id" or "uuid" with a ratio of ${THRESHOLDS.idNamedMinRatio} or more. ` +
        `A heuristic: a precise integer measurement can look the same. An identifier used as a feature lets a model memorise rows.`,
      value: `${p.distinct} distinct of ${p.nonMissing} values (ratio ${fmt(ratio)})`,
      evidence: [`examples: ${sampleValues(ctx, p, () => true).join(", ")}`],
    };
  });
}

function sampleValues(ctx: Context, p: ColumnProfile, pick: (r: number) => boolean, withRows = false): string[] {
  const col = ctx.table.columns[p.index]!;
  const out: string[] = [];
  const seen = new Set<string>();
  for (let r = 0; r < ctx.table.rowCount && out.length < THRESHOLDS.maxEvidence; r++) {
    if (!pick(r)) continue;
    const v = col[r]!;
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(withRows ? `"${v}" (row ${r + 1})` : `"${v}"`);
  }
  return out;
}

export function basicChecks(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const n = ctx.table.rowCount;
  if (n === 0) return findings;

  if (ctx.table.ragged.count > 0) {
    findings.push({
      check: "ragged-rows",
      section: "basics",
      severity: "warning",
      title: `${counted(ctx.table.ragged.count, "row")} ${ctx.table.ragged.count === 1 ? "has" : "have"} a different number of fields than the header`,
      method: `Counts data rows whose field count differs from the header's ${ctx.table.header.length}. Short rows were padded with empty cells and long rows cut, so later checks see them shifted.`,
      value: `${counted(ctx.table.ragged.count, "row")} (${pct(ctx.table.ragged.count / n)})`,
      evidence: ctx.table.ragged.examples.map((e) => `row ${e.row} has ${e.fields} fields`),
    });
  }

  const rep = ctx.table.replaced;
  if (rep.chars > 0) {
    findings.push({
      check: "text-encoding",
      section: "basics",
      severity: "warning",
      title: `${counted(rep.rows, "row")} ${rep.rows === 1 ? "holds" : "hold"} characters that could not be read as UTF-8`,
      method:
        "The file is read as UTF-8. Bytes that are not valid UTF-8 (for example a file saved as Latin-1 or Windows-1252) become the replacement character U+FFFD; this counts them in data rows. " +
        "Values with replaced characters no longer match their originals, so re-save the file as UTF-8 and check it again.",
      value: `${counted(rep.chars, "replacement character")} in ${counted(rep.rows, "row")}`,
      evidence: rep.examples.map((r) => `row ${r}`),
    });
  }

  for (const p of ctx.profiles) {
    // Missing values.
    if (p.missing > 0) {
      const share = p.missing / n;
      findings.push({
        check: "missing-values",
        section: "basics",
        severity: share >= THRESHOLDS.missingWarnShare ? "warning" : "note",
        column: p.name,
        title: `"${p.name}" is missing in ${pct(share)} of rows`,
        method: (p.index === ctx.target?.index && !ctx.target.binned
          ? `Counts empty cells only: in the target column, words such as "None" or "NA" are classes. `
          : `Counts empty cells and the tokens ${MISSING_TOKENS.filter(Boolean).map((t) => `"${t}"`).join(", ")} (any case). `) + `A warning at ${pct(THRESHOLDS.missingWarnShare)} or more, a note below that.`,
        value: `${p.missing} of ${n} rows`,
        evidence: [],
      });
    }

    // Constant and near-constant.
    const topShare = p.topCount / n;
    if (n >= 2 && p.topCount === n) {
      findings.push({
        check: "constant-column",
        section: "basics",
        severity: "warning",
        column: p.name,
        title: `"${p.name}" has the same value in every row`,
        method: "Share of rows holding the most common value (missing counts as one value).",
        value: `every row is "${p.topValue}"`,
        evidence: ["a constant column carries no information for a model"],
      });
    } else if (n >= THRESHOLDS.minRowsForChecks && topShare >= THRESHOLDS.nearConstantShare && p.index !== ctx.target?.index) {
      findings.push({
        check: "near-constant-column",
        section: "basics",
        severity: "warning",
        column: p.name,
        title: `"${p.name}" is almost constant`,
        method: `Share of rows holding the most common value (missing counts as one value), flagged at ${THRESHOLDS.nearConstantShare} or more.`,
        value: `${pct(topShare)} of rows are "${p.topValue}"`,
        evidence: [`${n - p.topCount} rows hold another value`],
      });
    }

    // Mixed types in a number or date column.
    if ((p.kind === "number" || p.kind === "date") && p.nonMissing > 0) {
      const other = p.nonMissing - (p.kind === "number" ? p.kindCounts[INTEGER] + p.kindCounts[DECIMAL] : p.kindCounts[DATE]);
      const share = other / p.nonMissing;
      if (other > 0 && share < THRESHOLDS.mixedTypeMaxShare) {
        const kinds = ([1, 2, 3, 4, 5] as CellKind[])
          .filter((k) => !fitsKind(p.kind, k) && p.kindCounts[k] > 0)
          .map((k) => `${p.kindCounts[k]} ${KIND_NAMES[k]}`);
        findings.push({
          check: "mixed-types",
          section: "basics",
          severity: "warning",
          column: p.name,
          title: `"${p.name}" is a ${p.kind} column with ${counted(other, "cell")} of another type`,
          method:
            `Each cell is classed as integer, decimal, boolean, date or text; the column's type is the most common class among non-missing cells. ` +
            `Flagged when other classes make up more than 0% and less than ${pct(THRESHOLDS.mixedTypeMaxShare)}. ` +
            (ctx.table.delimiter === ";"
              ? `Values such as "$45.10" or "1.234,5" count as text; in this semicolon-separated file "1,5" is the decimal 1.5.`
              : `Values such as "$45.10" or "1,234" count as text.`),
          value: `${other} of ${p.nonMissing} non-missing cells (${pct(share)}): ${kinds.join(", ")}`,
          evidence: sampleValues(ctx, p, (r) => p.kinds[r] !== MISSING && !fitsKind(p.kind, p.kinds[r]!), true),
        });
      }
    }

    // Numbers such as 1e400 parse, but overflow to infinity: no rule, sum or model can use them.
    if (p.kind === "number") {
      const bad = (r: number) => fitsKind("number", p.kinds[r]!) && !Number.isFinite(p.nums[r]!);
      let count = 0;
      for (let r = 0; r < n; r++) if (bad(r)) count++;
      if (count > 0) {
        findings.push({
          check: "impossible-values",
          section: "basics",
          severity: "warning",
          column: p.name,
          title: `"${p.name}" has ${counted(count, "number")} too large to store`,
          method: "Numbers beyond about 1.8e308 in size read as infinity in a 64-bit float; the model probes treat them as missing cells.",
          value: counted(count, "row"),
          evidence: sampleValues(ctx, p, bad, true),
        });
      }
    }

    // Impossible values: every rule whose word appears in the column name is applied.
    if (p.kind === "number") {
      const words = nameTokens(p.name);
      for (const rule of RULES) {
        if (!rule.words.some((w) => words.includes(w))) continue;
        const bad = (r: number) => fitsKind("number", p.kinds[r]!) && !rule.ok(p.nums[r]!);
        let count = 0;
        for (let r = 0; r < n; r++) if (bad(r)) count++;
        if (count > 0) {
          findings.push({
            check: "impossible-values",
            section: "basics",
            severity: "warning",
            column: p.name,
            title: `"${p.name}" has ${counted(count, "value")} that ${count === 1 ? "looks" : "look"} impossible`,
            method: `A rule chosen from the column name: a value is flagged when it is ${rule.label}. A heuristic: the name may not mean what the rule assumes.`,
            value: counted(count, "row"),
            evidence: sampleValues(ctx, p, bad, true),
          });
        }
      }
    }
    if (p.kind === "date") {
      const earliest = parseDate(THRESHOLDS.earliestPlausibleDate);
      const dayMs = 86400000;
      const bad = (r: number) => p.kinds[r] === DATE && (p.nums[r]! >= ctx.today + dayMs || p.nums[r]! < earliest);
      let count = 0;
      for (let r = 0; r < n; r++) if (bad(r)) count++;
      if (count > 0) {
        findings.push({
          check: "impossible-values",
          section: "basics",
          severity: "warning",
          column: p.name,
          title: `"${p.name}" has ${counted(count, "date")} that ${count === 1 ? "looks" : "look"} impossible`,
          method: `Dates after the day of the check (${new Date(ctx.today).toISOString().slice(0, 10)}) or before ${THRESHOLDS.earliestPlausibleDate}, which are often placeholders.`,
          value: counted(count, "row"),
          evidence: sampleValues(ctx, p, bad, true),
        });
      }
    }
  }

  // Class imbalance.
  const t = ctx.target;
  if (t && !t.binned && t.labels.length >= 2) {
    const counts = new Array<number>(t.labels.length).fill(0);
    for (const y of t.codes) if (y >= 0) counts[y]!++;
    const total = counts.reduce((a, b) => a + b, 0);
    let min = 0;
    for (let c = 1; c < counts.length; c++) if (counts[c]! < counts[min]!) min = c;
    const share = counts[min]! / Math.max(1, total);
    // Compared with a balanced target's share 1/k, so a balanced target with many classes is not called imbalanced.
    const k = counts.length;
    const ratio = share * k;
    const imbalanced = ratio < THRESHOLDS.imbalanceMinRatio;
    const dist = counts.map((c, i) => `"${t.labels[i]}": ${c} (${pct(c / total)})`);
    findings.push({
      check: "class-imbalance",
      section: "basics",
      severity: imbalanced ? "warning" : "note",
      column: t.name,
      title: imbalanced
        ? `The target is imbalanced: "${t.labels[min]}" is ${pct(share)} of rows`
        : `Target classes: the smallest, "${t.labels[min]}", is ${pct(share)} of rows`,
      method:
        `Share of the least common target value among rows with a target, divided by the share each of the ${k} values would have in a balanced target (1/${k}). ` +
        `A warning below ${THRESHOLDS.imbalanceMinRatio} of the balanced share (below ${pct(THRESHOLDS.imbalanceMinRatio / k)} here); accuracy alone is misleading there.`,
      value: `smallest class share ${fmt(share)}, ${ratio.toFixed(2)} of the balanced share 1/${k}`,
      evidence: dist.slice(0, 10),
    });
  }
  return findings;
}
