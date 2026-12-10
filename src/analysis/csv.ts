// Incremental CSV parser (RFC 4180 quoting, any of four delimiters, CR, LF or CRLF line ends).
// Text arrives in chunks of any size; complete rows are handed to onRow as they finish.

export const DELIMITERS = [",", "\t", ";", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/**
 * Scans the first line, skipping quoted text, and counts each delimiter there. complete is true when a line end outside
 * quotes was reached, so the counts cover the whole first line.
 */
function scanFirstLine(sample: string): { delimiter: Delimiter; complete: boolean } {
  const counts = new Map<string, number>();
  let inQuotes = false;
  let complete = false;
  for (let i = 0; i < sample.length; i++) {
    const c = sample[i]!;
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === "\n" || c === "\r")) {
      complete = true;
      break;
    } else if (!inQuotes && (DELIMITERS as readonly string[]).includes(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best: Delimiter = ",";
  let bestCount = 0;
  for (const d of DELIMITERS) {
    const n = counts.get(d) ?? 0;
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return { delimiter: best, complete };
}

/** Picks the delimiter that appears most often outside quotes in the first line. Ties and no match give a comma. */
export function sniffDelimiter(sample: string): Delimiter {
  return scanFirstLine(sample).delimiter;
}

export class CsvParser {
  private pending = "";
  private delimiter: Delimiter | null;
  private skipLeadingLf = false;
  private started = false;
  private readonly onRow: (row: string[]) => void;

  constructor(onRow: (row: string[]) => void, delimiter?: Delimiter) {
    this.onRow = onRow;
    this.delimiter = delimiter ?? null;
  }

  get detectedDelimiter(): Delimiter | null {
    return this.delimiter;
  }

  feed(chunk: string): void {
    let text = this.pending + chunk;
    if (!this.started && text.length > 0) {
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      this.started = true;
    }
    if (this.skipLeadingLf && text.length > 0) {
      if (text[0] === "\n") text = text.slice(1);
      this.skipLeadingLf = false;
    }
    if (this.delimiter === null) {
      // Wait for a whole first line (or 64 KiB) before choosing a delimiter. A line break inside a quoted header name
      // does not end the line, so the choice never depends on where the chunks happen to be cut.
      const first = scanFirstLine(text);
      if (!first.complete && text.length < 65536) {
        this.pending = text;
        return;
      }
      this.delimiter = first.delimiter;
    }
    this.pending = this.parse(text, false);
  }

  end(): void {
    if (this.delimiter === null) this.delimiter = sniffDelimiter(this.pending);
    const rest = this.parse(this.pending, true);
    this.pending = rest;
  }

  /** Parses as many complete rows as possible and returns the unparsed tail. */
  private parse(text: string, final: boolean): string {
    const d = this.delimiter!.charCodeAt(0);
    const n = text.length;
    let rowStart = 0;
    let i = 0;
    let row: string[] = [];
    while (i < n) {
      // Start of a field.
      if (text.charCodeAt(i) === 34) {
        // Quoted field.
        let value = "";
        let j = i + 1;
        let closed = false;
        while (j < n) {
          const q = text.indexOf('"', j);
          if (q === -1) break;
          value += text.slice(j, q);
          if (q + 1 < n && text.charCodeAt(q + 1) === 34) {
            value += '"';
            j = q + 2;
            continue;
          }
          if (q + 1 >= n && !final) break; // Cannot tell yet whether the quote is doubled.
          j = q + 1;
          closed = true;
          break;
        }
        if (!closed) {
          if (!final) return text.slice(rowStart);
          // Unterminated quote at the end of the input: keep what we have.
          value += text.slice(j);
          row.push(value);
          this.onRow(row);
          return "";
        }
        // Text between the closing quote and the next delimiter is kept, as most spreadsheet tools do.
        let k = j;
        while (k < n) {
          const c = text.charCodeAt(k);
          if (c === d || c === 10 || c === 13) break;
          k++;
        }
        if (k > j) value += text.slice(j, k);
        row.push(value);
        i = k;
      } else {
        let k = i;
        while (k < n) {
          const c = text.charCodeAt(k);
          if (c === d || c === 10 || c === 13) break;
          k++;
        }
        row.push(text.slice(i, k));
        i = k;
      }
      if (i >= n) {
        if (!final) return text.slice(rowStart);
        this.onRow(row);
        return "";
      }
      const c = text.charCodeAt(i);
      if (c === d) {
        i++;
        if (i >= n) {
          if (!final) return text.slice(rowStart);
          row.push("");
          this.onRow(row);
          return "";
        }
        continue;
      }
      // Line end.
      if (c === 13) {
        if (i + 1 < n) {
          if (text.charCodeAt(i + 1) === 10) i++;
        } else if (!final) {
          this.skipLeadingLf = true;
        }
      }
      i++;
      if (!(row.length === 1 && row[0] === "")) this.onRow(row);
      row = [];
      rowStart = i;
    }
    return "";
  }
}

/** Parses a whole string. Blank lines are skipped. */
export function parseCsv(text: string, delimiter?: Delimiter): { rows: string[][]; delimiter: Delimiter } {
  const rows: string[][] = [];
  const p = new CsvParser((r) => rows.push(r), delimiter);
  p.feed(text);
  p.end();
  return { rows, delimiter: p.detectedDelimiter ?? "," };
}
