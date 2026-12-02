import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "/datasheet-desk/",
  build: { outDir: "dist", target: "es2022" },
  worker: { format: "es" },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
