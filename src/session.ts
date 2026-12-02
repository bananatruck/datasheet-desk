// The worker's state and message handling, kept apart from the worker global so it can be tested.
import { findSplitColumn, guessTarget } from "./analysis/context.ts";
import type { ColumnProfile } from "./analysis/profile.ts";
import { analyse, profileTable } from "./analysis/report.ts";
import type { Table } from "./analysis/table.ts";
import { readTable } from "./load.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

/**
 * Returns a message handler. Messages are handled one at a time, in the order they arrive, so a load that is still
 * reading can never leave its table or profiles behind for a later file. Every reply carries the id of its request.
 */
export function createSession(post: (m: FromWorker) => void): (msg: ToWorker) => Promise<void> {
  let table: Table | null = null;
  let profiles: ColumnProfile[] | null = null;
  let fileName = "";
  let parseMs = 0;
  let bytes = 0;
  let queue: Promise<void> = Promise.resolve();

  function run(id: number, target: number | null, today: string): void {
    const t0 = performance.now();
    profiles ??= profileTable(table!);
    const report = analyse(table!, target, { fileName, today: new Date(today), profiles });
    // The split column cannot be the target; the reply names the target the checks really used.
    const used = report.target === null ? null : target;
    post({ id, type: "report", report, header: table!.header, target: used, parseMs, checkMs: performance.now() - t0, bytes });
  }

  async function handle(msg: ToWorker): Promise<void> {
    try {
      if (msg.type === "load") {
        table = null;
        profiles = null;
        fileName = msg.name;
        const total = msg.file.size;
        const t0 = performance.now();
        const read = await readTable(msg.file, (b) => post({ id: msg.id, type: "progress", stage: "reading", bytes: b, total }));
        parseMs = performance.now() - t0;
        bytes = total;
        if (read.header.length === 0) throw new Error("The file is empty.");
        table = read;
        post({ id: msg.id, type: "progress", stage: "checking", bytes: total, total });
        run(msg.id, guessTarget(table.header, findSplitColumn(table)), msg.today);
      } else if (msg.type === "analyse") {
        if (!table) throw new Error("No file is loaded.");
        run(msg.id, msg.target, msg.today);
      }
    } catch (err) {
      post({ id: msg.id, type: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  return (msg) => (queue = queue.then(() => handle(msg)));
}
