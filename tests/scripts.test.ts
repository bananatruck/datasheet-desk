import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = new URL("../scripts/make-large.ts", import.meta.url).pathname;

describe("make-large script", () => {
  it("refuses a size that is not a positive number, before creating the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "make-large-"));
    for (const size of ["50MB", "0", "-3", "Infinity"]) {
      const out = join(dir, `x-${size}.csv`);
      const run = spawnSync(process.execPath, [script, out, size], { encoding: "utf8" });
      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/size must be a positive number of megabytes/);
      expect(existsSync(out)).toBe(false);
    }
  });
});
