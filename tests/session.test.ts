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

describe("a file that is not text", () => {
  async function errorForFile(file: Blob, name: string): Promise<FromWorker> {
    const posts: FromWorker[] = [];
    await createSession((m) => posts.push(m))({ id: 3, type: "load", file, name, today });
    return posts.at(-1)!;
  }
  async function errorFor(bytes: number[], name: string): Promise<FromWorker> {
    const body = new Uint8Array(600).map((_, i) => (i * 37) % 251);
    body.set(bytes, 0);
    return errorForFile(new Blob([body]), name);
  }

  it("is refused with what it looks like and how to fix it, instead of being checked as garbled rows", async () => {
    expect(await errorFor([0x50, 0x4b, 0x03, 0x04], "book.xlsx")).toEqual({
      id: 3,
      type: "error",
      message: "This looks like a ZIP archive, such as an Excel workbook (.xlsx), not a text file. Save it as CSV (UTF-8) and choose that file.",
    });
    expect(await errorFor([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], "old.xls")).toMatchObject({ type: "error", message: expect.stringContaining("an older Excel workbook (.xls)") });
    expect(await errorFor([0x50, 0x41, 0x52, 0x31], "t.parquet")).toMatchObject({ type: "error", message: expect.stringContaining("a Parquet file") });
    expect(await errorFor([0x25, 0x50, 0x44, 0x46], "t.pdf")).toMatchObject({ type: "error", message: expect.stringContaining("a PDF") });
    expect(await errorFor([0x1f, 0x8b], "t.csv.gz")).toMatchObject({ type: "error", message: expect.stringContaining("a gzip-compressed file") });
  });

  it("reads a CSV whose first header is PAR1, and refuses a Parquet file by the magic number at both ends", async () => {
    const posts: FromWorker[] = [];
    await createSession((m) => posts.push(m))({ id: 5, type: "load", file: new Blob(["PAR1,value\n1,2\n"]), name: "p.csv", today });
    expect(posts.some((m) => m.type === "error")).toBe(false);
    // Parquet starts and ends with PAR1; the footer before the final magic is binary, and the pages need not hold a zero byte.
    const framed = new TextEncoder().encode("PAR1" + "x".repeat(5000) + "\u0015\u0004PAR1");
    expect(await errorForFile(new Blob([framed]), "t.parquet")).toMatchObject({ type: "error", message: expect.stringContaining("a Parquet file") });
  });

  it("names UTF-16 text, which spreadsheet programs write as Unicode text, and asks for UTF-8", async () => {
    const posts: FromWorker[] = [];
    const utf16 = new Uint8Array([0xff, 0xfe, ...[..."a,b\n1,2\n"].flatMap((c) => [c.charCodeAt(0), 0])]);
    await createSession((m) => posts.push(m))({ id: 4, type: "load", file: new Blob([utf16]), name: "u.txt", today });
    expect(posts.at(-1)).toEqual({ id: 4, type: "error", message: "This looks like text saved as UTF-16, not a text file in UTF-8. Save it as CSV (UTF-8) and choose that file." });
  });

  it("refuses other bytes with a zero byte near the start as binary, but still reads a UTF-8 file with a byte-order mark", async () => {
    expect(await errorFor([0x00, 0x01, 0x02], "blob.csv")).toMatchObject({ type: "error", message: expect.stringContaining("a binary file") });
    const posts: FromWorker[] = [];
    await createSession((m) => posts.push(m))({ id: 5, type: "load", file: new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), "a,b\n1,2\n"]), name: "bom.csv", today });
    expect(posts.at(-1)).toMatchObject({ id: 5, type: "report", header: ["a", "b"] });
  });
});
