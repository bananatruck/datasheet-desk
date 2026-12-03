import "./style.css";
import { toMarkdown } from "./analysis/datasheet.ts";
import { severityCount, type Report } from "./analysis/types.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { el, renderSections, renderSummary } from "./render.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $<HTMLDivElement>("status");
const progress = $<HTMLProgressElement>("progress");
const results = $<HTMLElement>("results");
const targetSelect = $<HTMLSelectElement>("target");
const datasheet = $<HTMLPreElement>("datasheet");
const fileInput = $<HTMLInputElement>("file");
const drop = $<HTMLDivElement>("drop");

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
// The id of the latest request. Replies to older requests, and sample fetches started before it, are ignored.
let latest = 0;
type Request = ToWorker extends infer T ? (T extends unknown ? Omit<T, "id"> : never) : never;
const send = (m: Request) => worker.postMessage({ ...m, id: ++latest } as ToWorker);
// The user's local calendar day, so "dates after today" and the datasheet date match their clock.
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
let markdown = "";
let currentName = "";

function setBusy(text: string, value: number | null, error = false): void {
  status.textContent = text;
  status.classList.toggle("error", error);
  progress.hidden = value === null;
  if (value !== null) progress.value = value;
  document.body.classList.toggle("busy", value !== null);
}

/** Hides the previous file's results, and its copy message, so they are never shown under the new file's name. */
function clearResults(): void {
  results.hidden = true;
  markdown = "";
  $("copied").textContent = "";
}

function load(file: Blob, name: string): void {
  clearResults();
  currentName = name;
  setBusy(`Reading ${name}...`, 0);
  send({ type: "load", file, name, today: today() });
}

function showReport(report: Report, header: string[], target: number | null, parseMs: number, checkMs: number, bytes: number): void {
  targetSelect.replaceChildren(el("option", { value: "" }, "(none)"), ...header.map((h, i) => el("option", { value: String(i) }, h)));
  targetSelect.value = target === null ? "" : String(target);
  $("summary").replaceChildren(renderSummary(report, parseMs, checkMs, bytes));
  $("sections").replaceChildren(renderSections(report));
  markdown = toMarkdown(report);
  datasheet.textContent = markdown;
  // A "Copied." message describes the datasheet that was copied, not this one.
  $("copied").textContent = "";
  const wasHidden = results.hidden;
  results.hidden = false;
  // On a small screen the results start below the fold; bring a new file's results into view so the reading is seen.
  if (wasHidden && results.getBoundingClientRect().top > window.innerHeight * 0.6) {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    status.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }
  setBusy(`Checked ${report.fileName}: ${severityCount(report, "problem")}, ${severityCount(report, "warning")}.`, null);
}

worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  if (m.id !== latest) return;
  if (m.type === "progress") {
    if (m.stage === "reading") {
      const mb = (b: number) => (b / (1024 * 1024)).toFixed(1);
      setBusy(`Reading ${currentName}: ${mb(m.bytes)} of ${mb(m.total)} MB`, m.total ? m.bytes / m.total : 0);
    } else setBusy(`Running the checks on ${currentName}...`, 1);
  } else if (m.type === "report") {
    showReport(m.report, m.header, m.target, m.parseMs, m.checkMs, m.bytes);
  } else {
    setBusy(`Could not check the file: ${m.message}`, null, true);
  }
};
worker.onerror = (e) => setBusy(`The checker stopped: ${e.message}`, null, true);

fileInput.addEventListener("change", () => {
  const f = fileInput.files?.[0];
  if (f) load(f, f.name);
  fileInput.value = "";
});

// A file dropped anywhere on the page is checked, rather than opened by the browser.
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) drop.classList.remove("over");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  const f = e.dataTransfer?.files[0];
  if (f) load(f, f.name);
});

for (const b of document.querySelectorAll<HTMLButtonElement>("button[data-sample]")) {
  b.addEventListener("click", async () => {
    const name = b.dataset.sample!;
    clearResults();
    setBusy(`Loading ${name}...`, 0);
    // Claim a request id now, so a file chosen while the sample downloads wins over the sample.
    const mine = ++latest;
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (mine === latest) load(blob, name);
    } catch (err) {
      if (mine === latest) setBusy(`Could not load the sample: ${err instanceof Error ? err.message : String(err)}`, null, true);
    }
  });
}

targetSelect.addEventListener("change", () => {
  setBusy("Running the checks again with the new target...", 1);
  send({ type: "analyse", target: targetSelect.value === "" ? null : Number(targetSelect.value), today: today() });
});

$("save").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
  const a = el("a", { href: url, download: `${currentName.replace(/\.[^.]+$/, "") || "file"}.datasheet.md` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(markdown);
    $("copied").textContent = "Copied.";
  } catch {
    $("copied").textContent = "Copying was blocked; select the text below instead.";
  }
});
