/// <reference lib="webworker" />
// Parses and checks the file off the main thread, so the page stays responsive on large files.
import type { FromWorker, ToWorker } from "./protocol.ts";
import { createSession } from "./session.ts";

const handle = createSession((m: FromWorker) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m));

self.onmessage = (e: MessageEvent<ToWorker>) => void handle(e.data);
