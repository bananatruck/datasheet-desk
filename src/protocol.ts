import type { Report } from "./analysis/types.ts";

// Every request has an id, and every reply carries the id of the request it answers,
// so the page can ignore replies to a request that a newer one has replaced.
export type ToWorker =
  | { id: number; type: "load"; file: Blob; name: string; today: string }
  | { id: number; type: "analyse"; target: number | null; today: string };

export type FromWorker =
  | { id: number; type: "progress"; stage: "reading" | "checking"; bytes: number; total: number }
  | { id: number; type: "report"; report: Report; header: string[]; target: number | null; parseMs: number; checkMs: number; bytes: number }
  | { id: number; type: "error"; message: string };
