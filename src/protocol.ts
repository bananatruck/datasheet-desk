import type { Report } from "./analysis/types.ts";

export type ToWorker =
  | { type: "load"; file: Blob; name: string; today: string }
  | { type: "analyse"; target: number | null; today: string };

export type FromWorker =
  | { type: "progress"; stage: "reading" | "checking"; bytes: number; total: number }
  | { type: "report"; report: Report; header: string[]; target: number | null; parseMs: number; checkMs: number; bytes: number }
  | { type: "error"; message: string };
