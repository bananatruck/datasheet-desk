import { CsvParser, type Delimiter } from "./csv.ts";
import { THRESHOLDS } from "./thresholds.ts";

export interface Table {
  header: string[];
  /** columns[c][r] is the raw text of data row r (0-based) in column c. */
  columns: string[][];
  rowCount: number;
  delimiter: Delimiter;
  /** Data rows whose field count differed from the header's; they were padded or cut to fit. */
  ragged: { count: number; examples: { row: number; fields: number }[] };
  /** U+FFFD characters in data rows: what bytes that are not valid UTF-8 become when the file is read. */
  replaced: { chars: number; rows: number; examples: number[] };
}

/** Builds a column-oriented table from rows. The first row is the header. */
export class TableBuilder {
  header: string[] | null = null;
  columns: string[][] = [];
  rowCount = 0;
  ragged: Table["ragged"] = { count: 0, examples: [] };
  replaced: Table["replaced"] = { chars: 0, rows: 0, examples: [] };

  add(row: string[]): void {
    if (this.header === null) {
      // A repeated name gets the smallest suffix _2, _3, ... that is neither in the header nor already given out.
      const bases = row.map((raw, i) => raw.trim() || `column_${i + 1}`);
      const all = new Set(bases);
      const used = new Set<string>();
      this.header = bases.map((base) => {
        let name = base;
        for (let k = 2; used.has(name); k++) {
          name = `${base}_${k}`;
          if (all.has(name)) name = base;
        }
        used.add(name);
        return name;
      });
      this.columns = this.header.map(() => []);
      return;
    }
    const width = this.header.length;
    if (row.length !== width) {
      this.ragged.count++;
      if (this.ragged.examples.length < THRESHOLDS.maxEvidence) {
        this.ragged.examples.push({ row: this.rowCount + 1, fields: row.length });
      }
    }
    let replaced = 0;
    for (const cell of row) {
      if (!cell.includes("\ufffd")) continue;
      for (const ch of cell) if (ch === "\ufffd") replaced++;
    }
    if (replaced > 0) {
      this.replaced.chars += replaced;
      this.replaced.rows++;
      if (this.replaced.examples.length < THRESHOLDS.maxEvidence) this.replaced.examples.push(this.rowCount + 1);
    }
    for (let c = 0; c < width; c++) this.columns[c]!.push(row[c] ?? "");
    this.rowCount++;
  }

  finish(delimiter: Delimiter): Table {
    return {
      header: this.header ?? [],
      columns: this.columns,
      rowCount: this.rowCount,
      delimiter,
      ragged: this.ragged,
      replaced: this.replaced,
    };
  }
}

export function tableFromText(text: string): Table {
  const b = new TableBuilder();
  const p = new CsvParser((r) => b.add(r));
  p.feed(text);
  p.end();
  return b.finish(p.detectedDelimiter ?? ",");
}
