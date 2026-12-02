/// <reference lib="webworker" />
// Parses and checks the file off the main thread, so the page stays responsive on large files.
import { guessTarget } from "./analysis/context.ts";
import type { ColumnProfile } from "./analysis/profile.ts";
import { analyse, profileTable } from "./analysis/report.ts";
import type { Table } from "./analysis/table.ts";
import { readTable } from "./load.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

let table: Table | null = null;
let profiles: ColumnProfile[] | null = null;
let fileName = "";
let parseMs = 0;
let bytes = 0;

const post = (m: FromWorker) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

function run(target: number | null, today: string): void {
  const t0 = performance.now();
  profiles ??= profileTable(table!);
  const report = analyse(table!, target, { fileName, today: new Date(today), profiles });
  post({ type: "report", report, header: table!.header, target, parseMs, checkMs: performance.now() - t0, bytes });
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  try {
    if (msg.type === "load") {
      table = null;
      profiles = null;
      fileName = msg.name;
      const total = msg.file.size;
      const t0 = performance.now();
      table = await readTable(msg.file, (b) => post({ type: "progress", stage: "reading", bytes: b, total }));
      parseMs = performance.now() - t0;
      bytes = total;
      if (table.header.length === 0) throw new Error("The file is empty.");
      post({ type: "progress", stage: "checking", bytes: total, total });
      run(guessTarget(table.header), msg.today);
    } else if (msg.type === "analyse") {
      if (!table) throw new Error("No file is loaded.");
      run(msg.target, msg.today);
    }
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
