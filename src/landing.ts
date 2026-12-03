// The landing page. Its hero runs the real app on the bundled leaky sample, in the same web worker the app uses,
// and shows the result with the app's own components. Every number on the page comes from those runs or from the
// thresholds the checks use; none is written into the page.
import "./theme.ts";
import "./style.css";
import "./landing.css";
import { toMarkdown } from "./analysis/datasheet.ts";
import { THRESHOLDS } from "./analysis/thresholds.ts";
import { severityCount, type Report } from "./analysis/types.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { readingOf } from "./reading.ts";
import { el, findingView, renderCounts } from "./render.ts";
import { datasheetStart, firstShown, shiftFinding, shownOrder } from "./showcase.ts";
import { today } from "./today.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  if (m.type === "progress") p.progress?.(m.stage === "reading" && m.total ? m.bytes / m.total : 1);
  else {
    pending.delete(m.id);
    if (m.type === "report") p.resolve(m.report);
    else p.reject(new Error(m.message));
  }
};

function check(file: Blob, name: string, progress?: (share: number) => void): Promise<Report> {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    pending.set(id, { resolve, reject, progress });
    worker.postMessage({ id, type: "load", file, name, today: today() } satisfies ToWorker);
  });
}

const samples = new Map<string, Promise<Blob>>();
function sample(name: string): Promise<Blob> {
  if (!samples.has(name)) {
    samples.set(
      name,
      fetch(`${import.meta.env.BASE_URL}samples/${name}`).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      }),
    );
  }
  return samples.get(name)!;
}

// The hero: the app's walkthrough on a loop (press the sample, run the checks, show the result), checked for real on
// every pass. It runs only while it is on screen, the tab is visible and the visitor has not paused it.
const status = $<HTMLDivElement>("demo-status");
const progress = $<HTMLProgressElement>("demo-progress");
const result = $<HTMLDivElement>("demo-result");
const press = $<HTMLSpanElement>("demo-press");
const toggle = $<HTMLButtonElement>("demo-toggle");
const panel = document.querySelector<HTMLElement>(".paint-panel")!;
let paused = false;
let onScreen = true;
const active = () => !paused && onScreen && document.visibilityState === "visible";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits ms of time during which the walkthrough is running; paused time does not count. */
async function hold(ms: number): Promise<void> {
  let left = ms;
  while (left > 0 || !active()) {
    await sleep(100);
    if (active()) left -= 100;
  }
}

function showIdle(): void {
  result.replaceChildren();
  result.dataset.state = "idle";
  status.textContent = "";
  status.classList.remove("error");
  progress.hidden = true;
  press.classList.remove("pressed");
}

function showResult(r: Report): void {
  const first = firstShown(r);
  result.replaceChildren(renderCounts(r), first ? findingView(first) : el("p", { class: "none" }, "Nothing flagged by these checks."));
  result.dataset.state = "result";
  status.textContent = `Checked ${r.fileName}: ${severityCount(r, "problem")}, ${severityCount(r, "warning")}.`;
  progress.hidden = true;
}

function showError(err: unknown): void {
  status.textContent = `Could not check the sample: ${err instanceof Error ? err.message : String(err)}`;
  status.classList.add("error");
  progress.hidden = true;
}

let proofsFilled = false;
function fillProofs(r: Report): void {
  if (proofsFilled) return;
  proofsFilled = true;
  // Closed, as warnings are in the app, so the readings line up; each opens to its method and evidence.
  const leaks = shownOrder(r).filter((f) => f.section === "leakage").slice(0, 2).map(findingView) as HTMLDetailsElement[];
  for (const d of leaks) d.open = false;
  $("proof-leak").replaceChildren(el("div", { class: "findings" }, ...leaks));
  $("proof-sheet").textContent = datasheetStart(toMarkdown(r), 16);
  $("demo-note").textContent = `Sample data: a synthetic customer churn file (${r.rows.toLocaleString("en-US")} rows, ${r.columns} columns) generated by a seeded script in the repository, checked live in this tab.`;
  const first = firstShown(r);
  const reading = first ? readingOf(first.value) : null;
  if (first && reading) {
    $("story-reading").replaceChildren(
      el("span", { class: "story-num" }, reading.number),
      el("span", { class: "story-label" }, reading.label),
      el("span", { class: "story-title" }, first.title),
    );
  }
}

async function runOnce(): Promise<Report> {
  status.textContent = `Running the checks on ${LEAKY}...`;
  progress.hidden = false;
  progress.value = 0;
  const report = await check(await sample(LEAKY), LEAKY, (share) => (progress.value = share));
  fillProofs(report);
  return report;
}

async function walkthrough(): Promise<void> {
  if (reduceMotion) {
    // A still: the sample is checked once and its result stays, with nothing moving.
    press.classList.add("pressed");
    try {
      showResult(await runOnce());
    } catch (err) {
      showError(err);
    }
    return;
  }
  toggle.hidden = false;
  for (;;) {
    showIdle();
    await hold(1200);
    press.classList.add("pressed");
    await hold(450);
    try {
      const started = performance.now();
      const report = await runOnce();
      // A run on a fast machine finishes before the eye sees it start; keep the running state up briefly.
      await sleep(Math.max(0, 700 - (performance.now() - started)));
      await hold(0);
      showResult(report);
    } catch (err) {
      showError(err);
      return;
    }
    await hold(7000);
  }
}

toggle.addEventListener("click", () => {
  paused = !paused;
  toggle.textContent = paused ? "Play the walkthrough" : "Pause the walkthrough";
  toggle.classList.toggle("is-paused", paused);
});
new IntersectionObserver((entries) => {
  for (const e of entries) onScreen = e.isIntersecting;
}).observe(panel);

void walkthrough();

// The second proof checks the shifted split sample when it comes near the screen, so the first view runs one check.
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
      .catch((err) => shiftBox.replaceChildren(el("p", { class: "status error" }, `Could not check the sample: ${err instanceof Error ? err.message : String(err)}`)));
  },
  { rootMargin: "400px 0px" },
);
shiftObserver.observe(shiftBox);
