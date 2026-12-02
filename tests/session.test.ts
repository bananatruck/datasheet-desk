import { describe, expect, it } from "vitest";
import type { FromWorker } from "../src/protocol.ts";
import { createSession } from "../src/session.ts";

const today = "2026-12-01";

describe("worker session", () => {
  it("never mixes two files when a second load arrives while the first is still reading", async () => {
    const posts: FromWorker[] = [];
    const handle = createSession((m) => posts.push(m));
    const big = "a,b,y\n" + Array.from({ length: 50000 }, (_, i) => `${i},${i % 3},${i % 2}`).join("\n");
    const small = "p,q\n1,x\n2,y\n3,z\n";
    const first = handle({ id: 1, type: "load", file: new Blob([big]), name: "big.csv", today });
    const second = handle({ id: 2, type: "load", file: new Blob([small]), name: "small.csv", today });
    await Promise.all([first, second]);
    const reports = posts.filter((m) => m.type === "report");
    expect(reports.map((m) => [m.id, m.report.fileName, m.report.rows, m.header])).toEqual([
      [1, "big.csv", 50000, ["a", "b", "y"]],
      [2, "small.csv", 3, ["p", "q"]],
    ]);
    expect(posts.filter((m) => m.type === "error")).toEqual([]);
  });

  it("answers a new target with the id of that request", async () => {
    const posts: FromWorker[] = [];
    const handle = createSession((m) => posts.push(m));
    await handle({ id: 1, type: "load", file: new Blob(["a,b\n1,2\n"]), name: "t.csv", today });
    await handle({ id: 2, type: "analyse", target: null, today });
    expect(posts.at(-1)).toMatchObject({ id: 2, type: "report", target: null });
  });

  it("reports an empty file as an error for that request", async () => {
    const posts: FromWorker[] = [];
    await createSession((m) => posts.push(m))({ id: 7, type: "load", file: new Blob([""]), name: "e.csv", today });
    expect(posts.at(-1)).toEqual({ id: 7, type: "error", message: "The file is empty." });
  });
});

describe("target selection", () => {
  it("replies with the target the checks actually used, not the split column the user picked", async () => {
    const posts: FromWorker[] = [];
    const handle = createSession((m) => posts.push(m));
    await handle({ id: 1, type: "load", file: new Blob(["x,y,split\n1,a,train\n2,b,test\n"]), name: "s.csv", today });
    await handle({ id: 2, type: "analyse", target: 2, today });
    expect(posts.at(-1)).toMatchObject({ id: 2, type: "report", target: null });
  });
});

describe("target guess", () => {
  it("does not guess the split column when it is the last column", async () => {
    const posts: FromWorker[] = [];
    const rows = Array.from({ length: 30 }, (_, i) => `${i},${i % 3},${i < 24 ? "train" : "test"}`);
    await createSession((m) => posts.push(m))({ id: 1, type: "load", file: new Blob([["x,z,split", ...rows].join("\n")]), name: "s.csv", today });
    expect(posts.at(-1)).toMatchObject({ type: "report", target: 1 });
  });
});

describe("text that is not UTF-8", () => {
  it("is reported as a warning naming the rows with replaced characters", async () => {
    const posts: FromWorker[] = [];
    // "café" in Latin-1: the byte 0xE9 is not valid UTF-8 on its own.
    const bytes = new Uint8Array([...new TextEncoder().encode("name,y\nok,1\ncaf"), 0xe9, ...new TextEncoder().encode(",0\n")]);
    await createSession((m) => posts.push(m))({ id: 1, type: "load", file: new Blob([bytes]), name: "l.csv", today });
    const last = posts.at(-1)!;
    if (last.type !== "report") throw new Error("no report");
    const f = last.report.findings.find((x) => x.check === "text-encoding")!;
    expect(f.severity).toBe("warning");
    expect(f.value).toBe("1 replacement character in 1 row");
    expect(f.title).toBe("1 row holds characters that could not be read as UTF-8");
    expect(f.evidence).toEqual(["row 2"]);
  });
});
