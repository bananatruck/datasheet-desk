# Datasheet Desk

Check a CSV file before you train a model on it.
Drop the file into a browser tab and get the checks a careful reviewer would make: label leakage, train and test contamination, and the basics that break models quietly.
Every finding states its method and the measured value, and the page writes a short datasheet for the file that you can save as Markdown.

Live site: https://bananatruck.github.io/datasheet-desk/ (deployed from `main` by `.github/workflows/pages.yml`).
The site opens on a landing page whose hero runs the app on the leaky sample; the app itself is at https://bananatruck.github.io/datasheet-desk/app/.

![The landing page: the headline "Find the leak in your data before you train on it" above the app run on the synthetic leaky sample, showing 4 problems, 9 warnings and 2 notes, and a cancellation_date column that alone reaches 0.998 held-out accuracy](docs/screenshots/landing-1440.jpg)

The screenshot is the landing page from a local production build, 1440 pixels wide in Chromium with reduced motion on, so the hero shows the finished run.

## Where the AI is

Small machine-learning models are trained in your browser, inside the page's web worker, as diagnostic instruments:

- Leakage probes: for a two-class target, a logistic regression on each column alone predicts the target, scored by out-of-fold AUC from 5-fold stratified cross-validation. A single column that separates the classes almost perfectly is the leakage signal. For a target with 3 to 20 classes, one such regression per class against the rest gives the mean (one-vs-rest) out-of-fold AUC. For a numeric target (a number column with more than 20 values), the probe is a linear regression on each column alone, scored by out-of-fold R squared on 5 seeded folds.
- Adversarial validation: when the file has its own split column, a logistic regression learns to tell test rows from training rows. A cross-validated AUC near 0.5 means the two sides look alike; a high AUC means the test rows are distinguishable, and the finding names the columns that drive it, each with the out-of-fold AUC of a model on that column alone.

The models are written from scratch in TypeScript (`src/analysis/model.ts`), with no library, and are fitted on the file you drop in; nothing leaves the tab.
No language model is used anywhere.
The rest of the checks are plain computations: counts, a one-column lookup model, duplicate keys and distances.

## Try it in two minutes

1. Open the app at https://bananatruck.github.io/datasheet-desk/app/ (or press **Open the app** on the live site), or run it locally (below).
2. Press **Leaky sample**. You should see 4 problems and 9 warnings, among them a column that is only filled in after a customer churns (held-out accuracy 0.998 on its own), a column that restates the target, and duplicate rows that land on both sides of a split.
3. Open any finding to read its method and evidence (row numbers and example values).
4. Press **Clean sample**. It has 0 problems and 0 warnings; the two notes describe the target's class balance and the date column.
5. Press **Shifted split sample**. This file carries its own `split` column: its training rows signed up in 2023 and 2024, and its test rows in the first half of 2025, after a price rise of about 15% and a move towards the premium plan. It has 0 problems and 1 warning: adversarial validation tells the test rows from the training rows (out-of-fold AUC 1.00) and names the columns that drive it, `signup_date` (1.00), `monthly_spend` (0.72) and `plan` (0.60).
6. Press **Save datasheet (.md)**.

All three samples are synthetic: `src/samples/generate.ts` builds them from fixed seeds, and `scripts/make-samples.ts` writes them to `public/samples/`.
No outside data is used.

## Privacy

The file is read by a web worker in the same tab.
Nothing is uploaded; the site is static files on GitHub Pages and makes no request other than loading itself (its fonts included) and the bundled sample files.
The landing page fetches and checks the leaky and shifted split samples to show the app at work; in the app, a sample is fetched only when you press its button.

## What it checks

All thresholds live in `src/analysis/thresholds.ts` and are printed in every datasheet.
The checks use one seeded random 80/20 split by row (seed 42), or the file's own split when it has a column named `split`, `set`, `fold`, `partition` or `subset` holding only train and test values. A column with such a name and other values as well, empty cells included, is not used, and the "Not checked" list names it and the values that stopped it.

| Section | Check | Method, in short |
|---|---|---|
| Label leakage | Single-feature leakage | A lookup model that sees one column only, learned on training rows and scored on held-out rows, against always guessing the majority class. Flagged at held-out accuracy 0.95 or more and normalised gain 0.8 or more. Every column's score is shown. |
| Label leakage | Logistic leakage probe | For a two-class target: a logistic regression on one column, scored by 5-fold stratified cross-validated AUC. For 3 to 20 classes: the mean of one-vs-rest AUCs over classes with at least 10 rows. Flagged at out-of-fold AUC 0.98. Shown as "Probe AUC" for every column. |
| Label leakage | Linear leakage probe | For a numeric target with more than 20 values: a linear regression (least squares with a small L2 penalty) on one column, scored by out-of-fold R² on 5 seeded folds. Flagged at R² 0.98. Shown as "Probe R²" for every column. |
| Label leakage | Rewording of the target | Agreement of the best one-to-one pairing of a column's values with the target's values (greedy). Flagged at 0.99 when the normalised gain over the most common target value alone is at least 0.8. |
| Label leakage | Identifier-like columns | Distinct values over non-missing values for text and integer columns (0.95), or an id-like name (0.5). |
| Contamination | Exact duplicates, near duplicates | Identical rows; rows identical after normalising text and rounding numbers to 3 significant figures, ignoring identifier columns. |
| Contamination | Conflicting labels | Rows identical except for the target, with a different target. |
| Contamination | Adversarial validation | Only for a file with its own split column: a logistic regression on every column except the split column and the target (when one is chosen), trained to tell test rows from training rows. Out-of-fold AUC from 5-fold stratified cross-validation, with the one-column AUC of the columns that drive it. A warning at 0.7. |
| Contamination | Split contamination | Test rows with an exact or near copy among training rows, measured on the split and, for a random split, the expected count over all random splits. |
| Basics | Missing values, constant and near-constant columns, mixed types, impossible values, class imbalance, rows with the wrong number of fields | See `SPEC.md` for each rule and threshold. |
| Basics | Dates and random splits | For each date column: total variation distance between the target distribution in the earliest and latest quarter of rows, and the share of test rows dated before the latest training row. |

Each check that could not run says so in the "Not checked" list, together with what this tool never checks.

## Limits

- Every finding is a measurement or a heuristic. A genuinely strong feature (for example petal size in the Iris data) will also be flagged as single-feature leakage; the finding asks you to confirm the column is known at prediction time.
- Leakage is measured one column at a time. Leakage that needs two columns together, or a column recorded after the outcome that is not predictive on its own, is not found.
- High-cardinality numbers and dates are cut into 10 quantile bins; a bin can straddle a gap in the values, which lowers the measured accuracy. Columns with 50 or fewer distinct values keep each value.
- Numeric targets with more than 20 values are cut into 5 quantile bins for the leakage check. Targets with more than 1,000 distinct values are not checked for leakage.
- Text is read as UTF-8 only; bytes that are not valid UTF-8 are counted and reported as a warning with their row numbers. A file that is plainly not UTF-8 text (an Excel workbook, Parquet, PDF, gzip, an image, UTF-16 text, or any file with a zero byte in its first 4 KB) is refused with a message saying what it looks like and asking for a CSV saved as UTF-8. Dates are recognised in the forms YYYY-MM-DD and YYYY/MM/DD (optional time) and MM/DD/YYYY. Numbers with currency signs or thousands separators count as text, which is how the mixed-type check finds them. Numbers written with a leading zero (00123) also count as text, since they are usually codes. In a semicolon-separated file a comma is read as the decimal separator (1,5 is 1.5). Numbers too large for a 64-bit float, such as 1e400, read as infinity; they are reported as impossible values, and the models treat them as missing.
- The whole file is held in the worker's memory. A 50 MB file with 870,168 rows took 1.4 s to read and 12.4 s to check (model probes included) in headless Chromium on a shared 2-core machine; much larger files may run out of memory.
- The near-duplicate rule can match two different records by chance when a file has few columns.

## Limitations of the models

- The probes are simple linear models: a logistic regression with a small L2 penalty, fitted by gradient descent that stops when no gradient component is above 0.0001, or after 150 steps. They only see a relationship that rises or falls steadily with a column's value: a numeric column whose target is 1 only inside a middle range scores near AUC 0.5 on the probe, and only the lookup model's bins catch it (a test pins this).
- The models are fitted on at most 5,000 rows. Larger files use a seeded random sample, and the finding says how many rows of how many were used.
- Numbers, dates and booleans are standardised with the mean and spread of the training folds, with missing cells (and numbers too large to hold, such as 1e400) set to the training mean and flagged by a 0/1 feature, so a held-out row affects neither its model nor its scaling. Text with at most 10 distinct values is one-hot encoded (the list of values is read from all sampled rows, which uses no label), and the 0/1 inputs are scaled on the training folds in the same way; text with more values, and constant columns, are not used.
- The logistic leakage probes need a target with at most 20 classes and at least 10 rows in a class (classes with fewer are left out of the one-vs-rest mean, and the method says how many); the linear probes need a number column with more than 20 values and at least 20 rows. Targets with more classes rely on the lookup model alone. One-vs-rest probes cost one model per class: a 20-class target with 11 columns and 6,000 rows took about 12 s under Node, in the worker. A linear probe cannot single out a middle class of a numeric column, so an ordinal column that encodes the class scores below 1 there; the lookup model still catches it.
- Adversarial validation runs only when the file has its own split column, and needs at least 10 training and 10 test rows. The tool's own split is random, so its two sides look alike by construction.
- A high adversarial AUC says the test rows differ from the training rows; it does not say which side is right, or that the difference matters for the model.
- AUCs and R² values are shown to two decimals, and the thresholds are applied to that shown value. With a few hundred rows, an AUC within about 0.1 of 0.5 can arise by chance.

## Run it locally

Requires Node.js 22.18 or later (the scripts are TypeScript run directly by Node).

```sh
npm ci
npm run dev        # http://localhost:5173/datasheet-desk/ (the app is at /datasheet-desk/app/)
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

It serves `dist/` under `/datasheet-desk/`, checks the landing page (its hero runs the leaky sample, pauses and resumes, matches the app's first reading, and is a still under reduced motion; its proofs fill in; its button opens the app), then in the app at `/app/` runs the three samples (checking that the shifted split sample shows the adversarial validation warning and its columns), saves the datasheet, drops a file onto the page, drops a file whose own split has shifted test rows and checks that adversarial validation names the column, checks the layout at 390 pixels wide (including a 150-letter file name), then generates a 50 MB file with `scripts/make-large.ts` and fails if any gap between animation frames exceeds 250 ms while it is read and checked.
Set `CHROMIUM_PATH` to use a Chromium you already have.

## How it works

- `src/analysis/csv.ts`: an incremental RFC 4180 parser (quotes, doubled quotes, newlines in quotes, CR, LF and CRLF, delimiter sniffing between comma, tab, semicolon and pipe) that accepts text in chunks of any size.
- `src/load.ts` and `src/worker.ts`: the worker streams the file through a UTF-8 decoder into the parser, builds columns, profiles each column once, and runs the checks; changing the target reruns only the checks.
- `src/analysis/`: one module per group of checks, a report type, and `datasheet.ts`, which turns a report into Markdown.
- `src/analysis/auc.ts`, `folds.ts`, `model.ts` and `probes.ts`: the rank-based AUC, the seeded row sample and stratified folds, the logistic regression with its column encoding, and the two model checks.
- `app/index.html`, `src/render.ts` and `src/main.ts`: the app, built with DOM calls only (cell text is never parsed as HTML).
- `index.html`, `src/landing.ts` and `src/showcase.ts`: the landing page. Its hero runs the app's own worker and components on the bundled leaky sample, so every number on the page comes from that run, the shifted split sample's run, or `thresholds.ts`; `tests/landing.test.ts` fails if a number is typed into the page.
- `src/theme.ts` and `src/theme.css`: the shared tokens and the three self-hosted typefaces.
- `src/reading.ts`: picks the number shown large beside each finding, cut verbatim from the finding's measured value, and places a 0 to 1 fraction on its scale.
- `.github/workflows/ci.yml` runs lint, type-check, unit tests, build and the browser test on every push.

## Design

The landing page and the app share one set of tokens (`src/theme.css`): warm neutral surfaces, Space Grotesk for headlines and readings, DM Sans for text and JetBrains Mono for file contents.
The accent is violet `#7656fd`, adjusted from `#7c5cff` because white text on `#7c5cff` measures 4.35:1, below WCAG AA; on `#7656fd` it measures 4.65:1.
Text links and readings use the darker `#5b3fd9` (5.6:1 on the page background); `tests/style.test.ts` checks every text and focus colour.
The hero shows the real app, not a recording: it runs the bundled leaky sample in the page's web worker on a loop, with a control to pause it, and under reduced motion it checks the sample once and holds the result still.
The painted panel behind it is an inline SVG (blurred bands of violet displaced by `feTurbulence` noise), with no image file.

## Third-party parts

The built site ships no third-party runtime library; it contains this project's code, Vite's small module-preload helper, and three typefaces.

Typefaces bundled into the site and served from it (no font CDN), Latin subset only, each under the SIL Open Font License 1.1; their full licences are in `public/third-party-notices.txt`, linked from the landing page's footer:

| Typeface | Package | Weights | Licence |
|---|---|---|---|
| Space Grotesk | @fontsource/space-grotesk | 500 | OFL-1.1 |
| DM Sans | @fontsource/dm-sans | 400, 600 | OFL-1.1 |
| JetBrains Mono | @fontsource/jetbrains-mono | 400 | OFL-1.1 |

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
It was built by AI coding agents directed by the author, all during the event window, with no pre-existing code; `submission/DEVPOST.md` says how, and how the models were tested.

## Licence

MIT, see `LICENSE`.
