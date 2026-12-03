import { probeColumnNote, scoreCells, scoreHeaders } from "./analysis/scores.ts";
import { pct, severityCount, type Finding, type Report, type Section } from "./analysis/types.ts";
import { readingOf } from "./reading.ts";

type Child = Node | string | null | undefined | false;

/** Builds an element; text is always set as text, never parsed as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

const SECTIONS: { id: Section; title: string; blurb: string }[] = [
  { id: "leakage", title: "Label leakage", blurb: "Columns that give the answer away: they predict the target too well alone, restate it, or identify rows." },
  { id: "contamination", title: "Train and test contamination", blurb: "Copies and near copies that would sit on both sides of a split and inflate test scores, and, for a file with its own split, whether a classifier can tell test rows from training rows." },
  { id: "basics", title: "The basics that break models quietly", blurb: "Missing values, constant columns, mixed types, impossible values, class balance and dates." },
];

/** The order in which the app lists the sections, and so the order of the findings on screen. */
export const SECTION_ORDER: readonly Section[] = SECTIONS.map((s) => s.id);

const LABEL: Record<Finding["severity"], string> = { problem: "Problem", warning: "Warning", note: "Note" };

/**
 * The reading beside a finding: the first number of its measured value, set large, with the quantity it measures, and
 * a 0 to 1 scale with a needle when the number is such a fraction. Both are cut from the measured text itself.
 */
function readoutView(f: Finding): HTMLElement {
  const r = readingOf(f.value);
  if (!r) return el("span", { class: "readout" }, el("span", { class: "qty" }, f.value));
  return el(
    "span",
    { class: "readout" },
    el("span", { class: "num" }, r.number),
    r.label ? el("span", { class: "qty" }, r.label) : null,
    r.fraction === null
      ? null
      : el(
          "span",
          { class: "scale", "aria-hidden": "true", style: `--at: ${r.fraction}` },
          el("span", { class: "tick", style: "--t: 0" }, "0"),
          el("span", { class: "tick", style: "--t: 0.5" }, "0.5"),
          el("span", { class: "tick", style: "--t: 1" }, "1"),
          el("span", { class: "needle" }),
        ),
  );
}

/** One finding as the app shows it: the reading first, then the severity and title, with method and evidence inside. */
export function findingView(f: Finding): HTMLElement {
  const d = el(
    "details",
    { class: `finding ${f.severity}` },
    el(
      "summary",
      {},
      readoutView(f),
      el("span", { class: "head" }, el("span", { class: `sev ${f.severity}` }, LABEL[f.severity]), " ", el("span", { class: "title" }, f.title)),
    ),
    el(
      "div",
      { class: "body" },
      el("p", {}, el("strong", {}, "Measured: "), f.value),
      el("p", {}, el("strong", {}, "Method: "), f.method),
      f.evidence.length ? el("ul", { class: "evidence" }, ...f.evidence.map((e) => el("li", {}, e))) : null,
    ),
  );
  if (f.severity === "problem") d.open = true;
  return d;
}

/** "4 problems" as a large count and its word, keeping the text "4 problems" for anyone reading it as text. */
function countView(text: string, severity: Finding["severity"]): HTMLElement {
  const space = text.indexOf(" ");
  const zero = text.slice(0, space) === "0" ? " zero" : "";
  return el("span", { class: `count ${severity}${zero}` }, el("span", { class: "n" }, text.slice(0, space)), " ", el("span", { class: "w" }, text.slice(space + 1)));
}

/** The three counts of a report, each set large. */
export function renderCounts(r: Report): HTMLElement {
  return el(
    "p",
    { class: "counts" },
    countView(severityCount(r, "problem"), "problem"),
    countView(severityCount(r, "warning"), "warning"),
    countView(severityCount(r, "note"), "note"),
  );
}

export function renderSummary(r: Report, parseMs: number, checkMs: number, bytes: number): HTMLElement {
  const mb = bytes / (1024 * 1024);
  return el(
    "div",
    {},
    renderCounts(r),
    el(
      "p",
      { class: "small" },
      `${r.fileName}: ${r.rows.toLocaleString("en-US")} rows, ${r.columns} columns, ${mb >= 0.1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`}. ` +
        `Read in ${(parseMs / 1000).toFixed(1)} s and checked in ${(checkMs / 1000).toFixed(1)} s, in this tab. ` +
        `Split used by the checks: ${r.split}. Row numbers count data rows from 1, after the header.`,
    ),
  );
}

export function renderSections(r: Report): HTMLElement {
  const root = el("div", {});
  for (const s of SECTIONS) {
    const fs = r.findings.filter((f) => f.section === s.id);
    const sec = el(
      "section",
      { class: "section", "aria-labelledby": `sec-${s.id}` },
      el("h3", { id: `sec-${s.id}` }, s.title),
      el("p", { class: "small" }, s.blurb),
      fs.length ? el("div", { class: "findings" }, ...fs.map(findingView)) : el("p", { class: "none" }, "Nothing flagged by these checks."),
    );
    if (s.id === "leakage" && r.leakageScores.length) sec.append(scoresView(r));
    root.append(sec);
  }
  root.append(columnsView(r), notCheckedView(r));
  return root;
}

function scoresView(r: Report): HTMLElement {
  return el(
    "details",
    { class: "scores" },
    el("summary", {}, `Single-column scores for all ${r.leakageScores.length} columns`),
    el(
      "p",
      { class: "small" },
      "Held-out accuracy of a lookup model that sees one column only, against always guessing the most common class. A gain of 0 means the column alone is no more accurate on held-out rows than always guessing the most common class (it is also 0 when that guess is already always right); it does not mean the column is useless to a full model. " +
        probeColumnNote(r),
    ),
    el(
      "div",
      { class: "table-scroll" },
      el(
        "table",
        {},
        el("thead", {}, el("tr", {}, ...scoreHeaders(r).map((h) => el("th", { scope: "col" }, h)))),
        el(
          "tbody",
          {},
          ...r.leakageScores.map((s) => {
            const [name, ...rest] = scoreCells(s);
            return el("tr", {}, el("th", { scope: "row" }, name!), ...rest.map((c) => el("td", {}, c)));
          }),
        ),
      ),
    ),
  );
}

function columnsView(r: Report): HTMLElement {
  return el(
    "details",
    { class: "columns" },
    el("summary", {}, `All ${r.columns} columns`),
    el(
      "div",
      { class: "table-scroll" },
      el(
        "table",
        {},
        el("thead", {}, el("tr", {}, ...["Column", "Type", "Missing", "Distinct", "Most common value"].map((h) => el("th", { scope: "col" }, h)))),
        el(
          "tbody",
          {},
          ...r.columnSummaries.map((c) =>
            el(
              "tr",
              {},
              el("th", { scope: "row" }, c.name),
              el("td", {}, c.kind),
              el("td", {}, String(c.missing)),
              el("td", {}, String(c.distinct)),
              el("td", {}, `${c.topValue.slice(0, 40)} (${pct(c.topShare)})`),
            ),
          ),
        ),
      ),
    ),
  );
}

function notCheckedView(r: Report): HTMLElement {
  return el("section", { class: "section", "aria-labelledby": "sec-not" }, el("h3", { id: "sec-not" }, "Not checked"), el("ul", {}, ...r.notChecked.map((n) => el("li", {}, n))));
}
