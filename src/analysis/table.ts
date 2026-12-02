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
}

/** Builds a column-oriented table from rows. The first row is the header. */
export class TableBuilder {
  header: string[] | null = null;
  columns: string[][] = [];
  rowCount = 0;
  ragged: Table["ragged"] = { count: 0, examples: [] };

  add(row: string[]): void {
    if (this.header === null) {
      const seen = new Map<string, number>();
      this.header = row.map((raw, i) => {
        let name = raw.trim() || `column_${i + 1}`;
        const n = seen.get(name) ?? 0;
        seen.set(name, n + 1);
        if (n > 0) name = `${name}_${n + 1}`;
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
