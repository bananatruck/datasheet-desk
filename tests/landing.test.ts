import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

/** The words a reader sees in the landing page's own markup, before its script fills in the live results. */
function visibleText(source: string, keepCode: boolean): string {
  let s = source.replace(/<head>[\s\S]*?<\/head>/, "").replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");
  if (!keepCode) s = s.replace(/<code>[\s\S]*?<\/code>/g, "");
  return s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("landing page copy", () => {
  it("types no number: every number shown is filled in from a live check or the thresholds the checks use", () => {
    // Commands in <code> are names a reader can run (e2e/check_app.py), and UTF-8 is the name of an encoding;
    // neither is a measurement.
    expect(visibleText(html, false).replaceAll("UTF-8", "")).not.toMatch(/\d/);
  });

  it("states that the file stays in the tab, the limits and the use of AI", () => {
    const text = visibleText(html, true);
    expect(text).toContain("Your file stays in this tab");
    expect(text).toContain("What it cannot tell you");
    expect(text).toContain("Leakage through two columns together is not found.");
    expect(text).toContain("No language model runs on this page.");
    expect(text).toContain("built by AI coding agents directed by the author");
  });

  it("labels the hero's data as a synthetic sample and the worked example as a scenario", () => {
    const text = visibleText(html, true);
    expect(text).toContain("Sample data: a synthetic customer churn file");
    expect(text).toContain("A made-up scenario");
  });

  it("links to the app in the header, the hero and the closing band", () => {
    expect(html.match(/href="app\/"/g)).toHaveLength(3);
  });
});
