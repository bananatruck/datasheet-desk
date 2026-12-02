# Datasheet Desk - specification

## Idea

Drop a CSV file into a browser tab and get the checks a careful reviewer would make before training a model on it, each with its method and measured value, plus a short datasheet you can save as Markdown.

## Who it is for

A student or engineer who is about to train a model on a CSV file they did not build themselves (a Kaggle download, a class dataset, an export from a colleague) and wants to know what could quietly ruin the result before spending hours on training.

## User flow

1. Open the page. Nothing is uploaded anywhere: the file is read by a web worker in the same tab.
2. Drop a CSV file on the drop zone, choose one with the file button, or press one of the three sample buttons.
3. The page shows parsing progress. Parsing runs in a web worker, so the page stays responsive on large files.
4. The app guesses the target column (a column named like `label`, `target`, `class`, `y` or `outcome`, else the last column that is not a split column) and runs every check. The user can pick another target from a list, and the checks run again.
5. Findings appear grouped by section: label leakage, train and test contamination, and the basics. Each finding has a severity word (problem, warning or note), the method used, the measured value, and evidence such as row numbers or example values.
6. A datasheet (what the file contains, how it was checked, what was found, what was not checked) is shown and can be saved as a `.md` file or copied.

## Checks

All thresholds are constants in `src/analysis/thresholds.ts` and are printed in the datasheet.
The train and test split used by the checks is a seeded random 80/20 split by row (seed 42), the same every run.

| Check | Method | Flags when |
|---|---|---|
| Single-feature leakage | For each column, a lookup model on one column alone: numbers and dates with more than 50 distinct values are cut into 10 quantile bins learned on the training rows, every other value is its own key, missing is its own value. Each bin predicts the most common target value in training. Measured: held-out accuracy and the majority-class baseline. | accuracy at least 0.95 and normalised gain over the baseline at least 0.8 |
| Logistic leakage probe | For a two-class target, or one-vs-rest for each class with at least 10 rows of a 3 to 20 class target (mean AUC): a logistic regression on one column (text with at most 10 values one-hot encoded; every input, 0/1 features included, standardised on the training folds, numbers with a missing flag), scored by 5-fold stratified cross-validated AUC (seed 42) on at most 5,000 rows, a seeded sample above that. | out-of-fold AUC at least 0.98 |
| Linear leakage probe | For a numeric target with more than 20 values: a linear regression with a small L2 penalty on one column (same encoding and scaling), solved in closed form on each fold's training rows and scored by out-of-fold R² on 5 seeded folds (seed 42), on at most 5,000 rows. | out-of-fold R² at least 0.98 |
| Rewording of the target | Agreement of the best one-to-one mapping between a column's values and the target's values, over all rows. | agreement at least 0.99, normalised gain over the share of the most common target value at least 0.8, and the column has no more distinct values than the target |
| Identifier-like column | Distinct values divided by non-missing values, and the column name. | ratio at least 0.95 with at least 20 rows, or a name like `id` or `uuid` with ratio at least 0.5 |
| Exact duplicate rows | Rows whose cells are identical. | any |
| Conflicting labels | Rows identical except for the target, with different target values. | any |
| Near-duplicate rows | Rows identical after normalising: text lower-cased and trimmed with spaces collapsed, numbers rounded to 3 significant figures, identifier-like columns ignored. Exact duplicates are not counted again. | any |
| Split contamination | For the seeded split: test rows with an exact or near duplicate in training. Also the expected count over random splits, from the size of each duplicate group. If the file has a column named `split`, `set` or `fold` with train and test values, that split is used instead. | any |
| Adversarial validation | Only when the file has its own split column: a logistic regression on every column except the split column and the target (when one is chosen) learns to tell test rows from training rows; out-of-fold AUC from 5-fold stratified cross-validation, with each column's one-column AUC as evidence. | warning at AUC 0.7 or more, note below |
| Missing values | Empty cells and the tokens `NA`, `N/A`, `NaN`, `null`, `None`, `?`, `-` (case-insensitive), per column. In the target, only empty cells are missing, so a class named `None` or `NA` is kept. | warning at 20% or more, note below that |
| Constant and near-constant | Share of the most common value. | constant: one value; near-constant: at least 0.99 |
| Mixed types | Each cell classed as integer, decimal, boolean, date or text; the dominant class is the most common. | a number or date column where 0% < other cells < 50% |
| Impossible values | Rules by column name: age outside 0 to 130, negative counts, prices, amounts or durations, percentages outside 0 to 100, probabilities outside 0 to 1, latitude outside -90 to 90, longitude outside -180 to 180, dates after the day of the check; in any number column, numbers too large to store (such as 1e400), which read as infinity. | any |
| Class imbalance | Share of the least common target value, divided by the balanced share 1/k for k target values. | below 0.2 of the balanced share (below 0.10 with two classes) |
| Dates and random splits | For each date column: share of test rows dated before the latest training row, and the total variation distance between the target distribution in the earliest and latest quarter of rows by date. | warning when the distance is at least 0.10, note otherwise |

Every finding is described as a measurement or a heuristic, never as certain.
A check that cannot run (no target chosen, fewer than 20 rows, no date column) says so in the datasheet's "not checked" section rather than reporting a pass.

## Out of scope

- No language model, no server, no upload, no account. The only models are the small logistic regressions trained in the browser as probes.
- Formats other than delimited text (CSV, TSV, semicolon-separated). No Excel, Parquet or JSON.
- Leakage that needs domain knowledge (a column recorded after the outcome but not predictive on its own), label quality, fairness, privacy and personal data, and anything about the meaning of text columns.
- Multi-column leakage (two columns that together reveal the target).
- Regression targets are binned into 5 quantile bins for the leakage check; no regression-specific metric.

## Test plan

- Unit tests (Vitest) for the CSV parser (quotes, escaped quotes, newlines in quotes, CRLF, delimiters, chunked input), type inference, every check, the datasheet text, and the sample generator.
- The sample generator is seeded and pure. Tests assert that the committed sample files equal the generator's output, that every planted problem in the leaky file is found, that the clean file has no problem and no warning, and that the shifted split sample gives exactly one warning, adversarial validation, naming the columns that drift.
- A browser test (Python Playwright, headless Chromium) loads the built site, runs the three samples, generates a CSV of at least 50 MB on disk with the same generator, drops it in, and measures how long the main thread is blocked while it is parsed. It fails if any gap between animation frames exceeds 250 ms.
- Layout checked at 1440 and 390 pixels wide.
- CI runs lint, type-check, unit tests, build and the browser test on every push.

## Demo script (under 3 minutes)

1. Open the live page. Point out that nothing is uploaded.
2. Press "Leaky sample". Show the problems: a column that predicts the target with 0.99+ held-out accuracy, a reworded target, duplicates that would land on both sides of a split, an impossible age, mixed types.
3. Open one finding and show its method and value.
4. Press "Clean sample": no problems, no warnings, and the "not checked" list.
5. Save the datasheet as Markdown and show the file.
