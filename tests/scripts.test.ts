import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// fileURLToPath decodes %20 and other escapes, so the test also runs from a checkout whose path has a space.
const script = fileURLToPath(new URL("../scripts/make-large.ts", import.meta.url));

describe("make-large script", () => {
  it("refuses a size that is not a positive number, before creating the file", () => {
    expect(existsSync(script)).toBe(true);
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
