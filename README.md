# Datasheet Desk

Check a CSV file before you train a model on it.
Drop the file into a browser tab and get the checks a careful reviewer would make: label leakage, train and test contamination, and the basics that break models quietly.
Every finding states its method and the measured value, and the page writes a short datasheet for the file that you can save as Markdown.

Live site: https://bananatruck.github.io/datasheet-desk/ (deployed from `main` by `.github/workflows/pages.yml`).

## Where the AI is, and where it is not

No language model or other AI model is used anywhere in this project, and none is needed.
Every number is computed by plain TypeScript in your browser.
The AI connection is the audience: this is tooling for people who build models, aimed at the data problems that make a model look better in testing than it will be in use.

## Try it in two minutes

1. Open the live site, or run it locally (below).
2. Press **Leaky sample**. You should see 4 problems and 9 warnings, among them a column that is only filled in after a customer churns (held-out accuracy 0.998 on its own), a column that restates the target, and duplicate rows that land on both sides of a split.
3. Open any finding to read its method and evidence (row numbers and example values).
4. Press **Clean sample**. It has 0 problems and 0 warnings; the two notes describe the target's class balance and the date column.
5. Press **Save datasheet (.md)**.

Both samples are synthetic: `src/samples/generate.ts` builds them from a fixed seed, and `scripts/make-samples.ts` writes them to `public/samples/`.
No outside data is used.

## Privacy

The file is read by a web worker in the same tab.
Nothing is uploaded; the site is static files on GitHub Pages and makes no request other than loading itself and, if you press a sample button, the sample file.

## What it checks

All thresholds live in `src/analysis/thresholds.ts` and are printed in every datasheet.
The checks use one seeded random 80/20 split by row (seed 42), or the file's own split when it has a column named `split`, `set`, `fold`, `partition` or `subset` holding train and test values.

| Section | Check | Method, in short |
|---|---|---|
| Label leakage | Single-feature leakage | A lookup model that sees one column only, learned on training rows and scored on held-out rows, against always guessing the majority class. Flagged at held-out accuracy 0.95 or more and normalised gain 0.8 or more. Every column's score is shown. |
| Label leakage | Rewording of the target | Agreement of the best one-to-one pairing of a column's values with the target's values (greedy). Flagged at 0.99. |
| Label leakage | Identifier-like columns | Distinct values over non-missing values for text and integer columns (0.95), or an id-like name (0.5). |
| Contamination | Exact duplicates, near duplicates | Identical rows; rows identical after normalising text and rounding numbers to 3 significant figures, ignoring identifier columns. |
| Contamination | Conflicting labels | Rows identical except for the target, with a different target. |
| Contamination | Split contamination | Test rows with an exact or near copy among training rows, measured on the split and, for a random split, the expected count over all random splits. |
| Basics | Missing values, constant and near-constant columns, mixed types, impossible values, class imbalance, rows with the wrong number of fields | See `SPEC.md` for each rule and threshold. |
| Basics | Dates and random splits | For each date column: total variation distance between the target distribution in the earliest and latest quarter of rows, and the share of test rows dated before the latest training row. |

Each check that could not run says so in the "Not checked" list, together with what this tool never checks.

## Limits

- Every finding is a measurement or a heuristic. A genuinely strong feature (for example petal size in the Iris data) will also be flagged as single-feature leakage; the finding asks you to confirm the column is known at prediction time.
- Leakage is measured one column at a time. Leakage that needs two columns together, or a column recorded after the outcome that is not predictive on its own, is not found.
- High-cardinality numbers and dates are cut into 10 quantile bins; a bin can straddle a gap in the values, which lowers the measured accuracy. Columns with 50 or fewer distinct values keep each value.
- Numeric targets with more than 20 values are cut into 5 quantile bins for the leakage check. Targets with more than 1,000 distinct values are not checked for leakage.
- Text is read as UTF-8 only. Dates are recognised in the forms YYYY-MM-DD and YYYY/MM/DD (optional time) and MM/DD/YYYY. Numbers with currency signs or thousands separators count as text, which is how the mixed-type check finds them.
- The whole file is held in the worker's memory. A 50 MB file with 870,104 rows took 1.3 s to read and 10.2 s to check in headless Chromium on a shared 2-core machine; much larger files may run out of memory.
- The near-duplicate rule can match two different records by chance when a file has few columns.

## Run it locally

Requires Node.js 22.18 or later (the scripts are TypeScript run directly by Node).

```sh
npm ci
npm run dev        # http://localhost:5173/datasheet-desk/
npm test           # unit tests (Vitest)
npm run lint && npm run typecheck
npm run build      # static site in dist/
npm run samples    # regenerate public/samples/ from the seeded generator
```

Browser test (Python 3 and Playwright for Python):

```sh
pip install playwright==1.63.0 && python -m playwright install chromium
npm run build && python e2e/check_app.py --large-mb 50
```

It serves `dist/` under `/datasheet-desk/`, runs both samples, saves the datasheet, drops a file onto the page, checks the layout at 390 pixels wide, then generates a 50 MB file with `scripts/make-large.ts` and fails if any gap between animation frames exceeds 250 ms while it is read and checked.
Set `CHROMIUM_PATH` to use a Chromium you already have.

## How it works

- `src/analysis/csv.ts`: an incremental RFC 4180 parser (quotes, doubled quotes, newlines in quotes, CR, LF and CRLF, delimiter sniffing between comma, tab, semicolon and pipe) that accepts text in chunks of any size.
- `src/load.ts` and `src/worker.ts`: the worker streams the file through a UTF-8 decoder into the parser, builds columns, profiles each column once, and runs the checks; changing the target reruns only the checks.
- `src/analysis/`: one module per group of checks, a report type, and `datasheet.ts`, which turns a report into Markdown.
- `src/render.ts` and `src/main.ts`: the page, built with DOM calls only (cell text is never parsed as HTML).
- `.github/workflows/ci.yml` runs lint, type-check, unit tests, build and the browser test on every push.

## Third-party parts

The built site ships no third-party runtime library; it contains only this project's code and Vite's small module-preload helper.
Development tools, none of which is redistributed in source form:

| Package | Use | Licence |
|---|---|---|
| Vite 8 | build and dev server | MIT |
| Vitest 5 | unit tests | MIT |
| TypeScript 6 | type-check | Apache-2.0 |
| ESLint 10, @eslint/js, typescript-eslint, globals | lint | MIT |
| @types/node | Node type definitions | MIT |
| Playwright for Python 1.63 | browser test | Apache-2.0 |

## Status

Built from scratch on 2026-12-01 for the AI OpenBuild hackathon.
Unit tests, lint, type-check, build and the browser test pass locally; see `SPEC.md` for the specification and test plan.
How it was built, including the AI coding tools used, is stated in `submission/DEVPOST.md`.

## Licence

MIT, see `LICENSE`.
