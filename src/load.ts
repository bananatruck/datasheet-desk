import { CsvParser } from "./analysis/csv.ts";
import { TableBuilder, type Table } from "./analysis/table.ts";

/** Reads a file as UTF-8 in chunks and builds the table, reporting bytes read. */
export async function readTable(file: Blob, onProgress: (bytes: number) => void): Promise<Table> {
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
