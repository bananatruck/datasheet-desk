// The landing page. It shows the first rows of the bundled leaky sample, checks the whole file in the same web worker
// the app uses, and marks the columns the checks flagged. Findings are drawn with the app's own components. Every number on the page comes from those runs or from the
// thresholds the checks use; none is written into the page.
import "./theme.ts";
import "./style.css";
import "./landing.css";
import { parseCsv } from "./analysis/csv.ts";
import { toMarkdown } from "./analysis/datasheet.ts";
import { THRESHOLDS } from "./analysis/thresholds.ts";
import { severityCount, type Finding, type Report } from "./analysis/types.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { el, findingView } from "./render.ts";
import { columnFindings, datasheetStart, shiftFinding } from "./showcase.ts";
import { today } from "./today.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const LEAKY = "churn-leaky.csv";
const SHIFTED = "churn-shifted.csv";

for (const s of document.querySelectorAll<HTMLElement>("[data-threshold]")) {
  const v = THRESHOLDS[s.dataset.threshold as keyof typeof THRESHOLDS];
  s.textContent = typeof v === "number" ? v.toLocaleString("en-US") : String(v);
}

// One worker, as in the app. Requests are answered in order; each reply carries its request's id.
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const pending = new Map<number, { resolve: (r: Report) => void; reject: (e: Error) => void; progress?: (share: number) => void }>();
let lastId = 0;
worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  const p = pending.get(m.id);
  if (!p) return;
  if (m.type === "progress") return;
  pending.delete(m.id);
  if (m.type === "report") p.resolve(m.report);
  else p.reject(new Error(m.message));
};

function check(file: Blob, name: string): Promise<Report> {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type: "load", file, name, today: today() } satisfies ToWorker);
  });
}

async function sample(name: string): Promise<Blob> {
  const res = await fetch(`${import.meta.env.BASE_URL}samples/${name}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

const status = $<HTMLParagraphElement>("demo-status");
const result = $<HTMLDivElement>("demo-result");
const grid = $<HTMLTableElement>("demo-grid");
const ROWS = 8;
const message = (err: unknown) => `Could not check the sample: ${err instanceof Error ? err.message : String(err)}`;

/** The first rows of the file as a spreadsheet shows them: column letters, the header, then the cells. */
function drawGrid(rows: string[][]): void {
  const [header, ...data] = rows as [string[], ...string[][]];
  grid.replaceChildren(
    el(
      "thead",
      {},
      el("tr", { "aria-hidden": "true" }, el("th", { class: "n" }), ...header.map((h, i) => el("th", { "data-col": h }, String.fromCharCode(65 + i)))),
      el("tr", {}, el("th", { class: "n", scope: "col" }, el("span", { class: "visually-hidden" }, "Row")), ...header.map((h) => el("th", { scope: "col", "data-col": h }, el("span", {}, h)))),
    ),
    el("tbody", {}, ...data.map((row, r) => el("tr", {}, el("th", { class: "n", scope: "row" }, String(r + 1)), ...row.map((cell, i) => el("td", { "data-col": header[i]! }, cell))))),
  );
}

const cells = (column?: string) => [...grid.querySelectorAll<HTMLElement>("[data-col]")].filter((c) => column === undefined || c.dataset.col === column);

/** Shows one column's finding under the table and marks that column as the selected one. */
function select(column: string, f: Finding): void {
  for (const c of cells()) c.classList.toggle("on", c.dataset.col === column);
  for (const b of grid.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.textContent === column));
  const view = findingView(f) as HTMLDetailsElement;
  // The number is the point here; the method is one press away, and the finding keeps its height as columns change.
  view.open = false;
  result.replaceChildren(view);
}

/** Marks every flagged column, makes its name a button, and opens the first finding the app would show. */
function markColumns(r: Report): void {
  const marked = columnFindings(r);
  for (const c of cells()) c.classList.add(marked.get(c.dataset.col!)?.severity ?? (c.dataset.col === r.target ? "target" : "plain"));
  for (const th of grid.querySelectorAll<HTMLElement>("thead tr + tr th[data-col]")) {
    const column = th.dataset.col!;
    const f = marked.get(column);
    if (!f) continue;
    const b = el("button", { type: "button" }, column);
    b.addEventListener("click", () => select(column, f));
    th.replaceChildren(b);
  }
  const first = marked.entries().next().value;
  if (!first) return;
  select(...first);
  // On a narrow screen the table scrolls sideways; bring the marked column into view.
  const scroller = $("demo-scroll");
  const th = grid.querySelector<HTMLElement>("th.on")!;
  scroller.scrollLeft = th.offsetLeft - (scroller.clientWidth - th.offsetWidth) / 2;
}

async function runHero(): Promise<void> {
  try {
    const file = await sample(LEAKY);
    drawGrid(parseCsv((await file.text()).split("\n", ROWS + 1).join("\n")).rows);
    const r = await check(file, LEAKY);
    markColumns(r);
    result.dataset.state = "result";
    status.textContent = `${severityCount(r, "problem")} and ${severityCount(r, "warning")} in ${r.rows.toLocaleString("en-US")} rows. The table shows the first ${ROWS}.`;
    $("proof-sheet").textContent = datasheetStart(toMarkdown(r), 24);
  } catch (err) {
    status.textContent = message(err);
    status.classList.add("error");
  }
}
void runHero();

// The drift proof checks the shifted split sample when it comes near the screen, so the first view runs one check.
const shiftBox = $("proof-shift");
const shiftObserver = new IntersectionObserver(
  (entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    shiftObserver.disconnect();
    sample(SHIFTED)
      .then((blob) => check(blob, SHIFTED))
      .then((r) => {
        const f = shiftFinding(r);
        if (!f) throw new Error("the shifted sample showed no adversarial validation finding");
        // The finding as the app shows it, with its evidence (the columns that drive it) laid out under it.
        shiftBox.replaceChildren(
          el("div", { class: "findings" }, findingView(f)),
          el("ul", { class: "proof-evidence" }, ...f.evidence.map((e) => el("li", {}, e))),
        );
      })
      .catch((err) => shiftBox.replaceChildren(el("p", { class: "status error" }, message(err))));
  },
  { rootMargin: "400px 0px" },
);
shiftObserver.observe(shiftBox);
