// Writes the three committed sample files from the seeded generator: node scripts/make-samples.ts
import { writeFileSync } from "node:fs";
import { SAMPLE_FILES, generateSample, type SampleKind } from "../src/samples/generate.ts";

for (const kind of ["clean", "leaky", "shifted"] as SampleKind[]) {
  const { csv, planted } = generateSample(kind);
  const path = new URL(`../public/samples/${SAMPLE_FILES[kind]}`, import.meta.url);
  writeFileSync(path, csv);
  console.log(`${SAMPLE_FILES[kind]}: ${csv.length} bytes`, kind === "leaky" ? planted : "");
}
