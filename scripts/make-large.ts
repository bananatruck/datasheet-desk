// Writes a large leaky sample for the browser test: node scripts/make-large.ts <path> [megabytes=50]
import { createWriteStream } from "node:fs";
import { sampleLines } from "../src/samples/generate.ts";

const [path, mbArg] = process.argv.slice(2);
if (!path) {
  console.error("usage: node scripts/make-large.ts <path> [megabytes]");
  process.exit(2);
}
const mb = Number(mbArg ?? 50);
if (!Number.isFinite(mb) || mb <= 0) {
  console.error(`size must be a positive number of megabytes, got "${mbArg}"`);
  process.exit(2);
}
const target = mb * 1024 * 1024;
const out = createWriteStream(path);
let bytes = 0;
let lines = 0;
let buf: string[] = [];
// Rows are 50 to 110 bytes; ask for more rows than needed and stop once the size is reached.
for (const line of sampleLines("leaky", Math.ceil(target / 40), 23)) {
  buf.push(line);
  bytes += line.length + 1;
  lines++;
  if (buf.length >= 5000) {
    if (!out.write(buf.join("\n") + "\n")) await new Promise<void>((r) => out.once("drain", () => r()));
    buf = [];
  }
  if (bytes >= target) break;
}
if (buf.length) out.write(buf.join("\n") + "\n");
out.end(() => console.log(`${path}: ${bytes} bytes, ${lines - 1} data rows`));
