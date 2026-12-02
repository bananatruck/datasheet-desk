import { THRESHOLDS } from "./thresholds.ts";
import { scoreCells, SCORE_HEADERS } from "./scores.ts";
import { pct, type Report, type Section } from "./types.ts";

const SECTION_TITLES: Record<Section, string> = {
  leakage: "Label leakage",
  contamination: "Train and test contamination",
  basics: "Basics",
};

/** Escapes text for a Markdown table cell. */
function cell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function toMarkdown(r: Report): string {
  const L: string[] = [];
  const problems = r.findings.filter((f) => f.severity === "problem").length;
  const warnings = r.findings.filter((f) => f.severity === "warning").length;
  const notes = r.findings.filter((f) => f.severity === "note").length;

  L.push(`# Datasheet: ${r.fileName}`, "");
  L.push(`Checked on ${r.checkedOn} with Datasheet Desk, in the browser, without uploading the file.`);
  L.push("Every finding below is a measurement or a heuristic with its method stated; none of it is a certainty.", "");

  L.push("## What the file contains", "");
  L.push(`- ${r.rows} data rows and ${r.columns} columns, delimiter "${r.delimiter}".`);
  if (r.target) {
    L.push(`- Target column: "${r.target}"${r.targetBinned ? ` (numeric, cut into ${THRESHOLDS.regressionTargetBins} quantile bins for the checks)` : ""}.`);
    if (r.targetClasses.length) {
      L.push(`- Target values: ${r.targetClasses.slice(0, 10).map((c) => `"${c.label}" ${c.count}`).join(", ")}${r.targetClasses.length > 10 ? `, and ${r.targetClasses.length - 10} more` : ""}.`);
    }
  } else {
    L.push("- No target column was chosen.");
  }
  L.push("");
  L.push("| Column | Type | Missing | Distinct | Most common value |", "|---|---|---|---|---|");
  for (const c of r.columnSummaries) {
    L.push(`| ${cell(c.name)} | ${c.kind} | ${c.missing} | ${c.distinct} | ${cell(c.topValue.slice(0, 40))} (${pct(c.topShare)}) |`);
  }
  L.push("");

  L.push("## How it was checked", "");
  L.push(`- Train and test split used by the checks: ${r.split}.`);
  L.push(`- Checks run: ${r.checksRun.join(", ")}.`);
  L.push(
    `- Thresholds: leakage at held-out accuracy ${THRESHOLDS.leakageMinAccuracy} and normalised gain ${THRESHOLDS.leakageMinGain}; ` +
      `rewording at agreement ${THRESHOLDS.rewordMinAgreement}; identifier at distinct ratio ${THRESHOLDS.idMinRatio}; ` +
      `missing warning at ${pct(THRESHOLDS.missingWarnShare)}; near-constant at ${pct(THRESHOLDS.nearConstantShare)}; ` +
      `imbalance below ${pct(THRESHOLDS.imbalanceMinShare)}; date drift at distance ${THRESHOLDS.dateDriftMinDistance}; ` +
      `logistic leakage probe at out-of-fold AUC ${THRESHOLDS.probeLeakAuc}; adversarial validation warning at AUC ${THRESHOLDS.adversarialWarnAuc}.`,
  );
  L.push(
    `- Models: the leakage probes and adversarial validation are logistic regressions trained in the browser, scored by ${THRESHOLDS.probeFolds}-fold stratified cross-validation (seed ${THRESHOLDS.probeSeed}) on at most ${THRESHOLDS.probeMaxRows} rows (a seeded random sample above that). ` +
      "Every model score is out of fold. No language model is used.",
  );
  L.push("- Row numbers count data rows from 1, after the header.", "");

  L.push("## What was found", "");
  L.push(`${problems} problems, ${warnings} warnings, ${notes} notes.`, "");
  for (const section of ["leakage", "contamination", "basics"] as Section[]) {
    const fs = r.findings.filter((f) => f.section === section);
    L.push(`### ${SECTION_TITLES[section]}`, "");
    if (fs.length === 0) {
      L.push("Nothing flagged by the checks above.", "");
      continue;
    }
    for (const f of fs) {
      L.push(`- **${f.severity.toUpperCase()}**: ${f.title}.`);
      L.push(`  - Measured: ${f.value}.`);
      L.push(`  - Method: ${f.method}`);
      for (const e of f.evidence) L.push(`  - Evidence: ${e}.`);
    }
    L.push("");
  }
  if (r.leakageScores.length) {
    L.push("### Single-column scores", "");
    L.push("Held-out accuracy of a lookup model that sees one column only, highest normalised gain first.");
    L.push("A gain of 0 means the column alone never changes the majority guess; it does not mean the column is useless to a full model.");
    L.push("Probe AUC is the out-of-fold AUC of a logistic regression on the column alone (two-class targets only; n/a where it did not run).", "");
    L.push(`| ${SCORE_HEADERS.join(" | ")} |`, `|${SCORE_HEADERS.map(() => "---").join("|")}|`);
    for (const s of r.leakageScores) L.push(`| ${scoreCells(s).map(cell).join(" | ")} |`);
    L.push("");
  }

  L.push("## What was not checked", "");
  for (const n of r.notChecked) L.push(`- ${n}`);
  L.push("");
  return L.join("\n");
}
