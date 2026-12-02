import { CsvParser } from "./analysis/csv.ts";
import { TableBuilder, type Table } from "./analysis/table.ts";

const SIGNATURES: [number[], string][] = [
  [[0x50, 0x4b, 0x03, 0x04], "a ZIP archive, such as an Excel workbook (.xlsx)"],
  [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], "an older Excel workbook (.xls) or another Office file"],
  [[0x50, 0x41, 0x52, 0x31], "a Parquet file"],
  [[0x25, 0x50, 0x44, 0x46], "a PDF"],
  [[0x1f, 0x8b], "a gzip-compressed file"],
  [[0x89, 0x50, 0x4e, 0x47], "a PNG image"],
];

/**
 * What a file looks like when its first bytes show it is not UTF-8 text, else null: a known file signature, a UTF-16
 * byte-order mark, or a zero byte (which UTF-8 text does not contain) within the first bytes.
 */
export function notTextKind(head: Uint8Array): string | null {
  for (const [sig, kind] of SIGNATURES) if (sig.every((b, i) => head[i] === b)) return kind;
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return "text saved as UTF-16";
  return head.includes(0) ? "a binary file" : null;
}

/** Reads a file as UTF-8 in chunks and builds the table, reporting bytes read. Refuses a file that is not text. */
export async function readTable(file: Blob, onProgress: (bytes: number) => void): Promise<Table> {
  const kind = notTextKind(new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
  if (kind) {
    const what = kind.startsWith("text") ? `${kind}, not a text file in UTF-8` : `${kind}, not a text file`;
    throw new Error(`This looks like ${what}. Save it as CSV (UTF-8) and choose that file.`);
  }
  const builder = new TableBuilder();
  const parser = new CsvParser((row) => builder.add(row));
  const decoder = new TextDecoder("utf-8");
  const reader = file.stream().getReader();
  let bytes = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    parser.feed(decoder.decode(value, { stream: true }));
    if (bytes - lastReport >= 2 * 1024 * 1024) {
      lastReport = bytes;
      onProgress(bytes);
    }
  }
  parser.feed(decoder.decode());
  parser.end();
  onProgress(bytes);
  return builder.finish(parser.detectedDelimiter ?? ",");
}
