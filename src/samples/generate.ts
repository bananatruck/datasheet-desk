// Synthetic customer-churn samples. Everything is generated from a seed; no real data is involved.
// The "clean" kind has no planted problem. The "leaky" kind plants each problem the checks look for,
// and reports how many of each it planted so the tests can compare. The "shifted" kind carries its own split column
// whose test rows come from a later period, after a price rise and a move towards the premium plan.
import { seededRandom } from "../analysis/stats.ts";

export type SampleKind = "clean" | "leaky" | "shifted";

export interface Planted {
  exactCopies: number;
  nearCopies: number;
  conflictingLabels: number;
  textSpendCells: number;
  impossibleAges: number;
}

const PLANS = ["basic", "standard", "premium"] as const;
const PLAN_PRICE = [19.99, 39.99, 69.99];
const REGIONS = ["north", "south", "east", "west"];
const DAY = 86400000;
const START = Date.UTC(2023, 0, 1);
const SPAN_DAYS = 911; // through 2025-06-30

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export const HEADERS: Record<SampleKind, string[]> = {
  clean: ["signup_date", "age", "plan", "monthly_spend", "support_calls", "tenure_months", "region", "churned"],
  shifted: ["signup_date", "age", "plan", "monthly_spend", "support_calls", "tenure_months", "region", "churned", "split"],
  leaky: [
    "customer_id",
    "signup_date",
    "age",
    "plan",
    "monthly_spend",
    "support_calls",
    "tenure_months",
    "region",
    "country",
    "cancellation_date",
    "churn_status",
    "churned",
  ],
};

/** Yields the CSV lines (header first) of a sample with n base rows; the leaky kind adds planted copies. */
export function* sampleLines(kind: SampleKind, n: number, seed: number, planted?: Planted): Generator<string> {
  const rand = seededRandom(seed);
  const normal = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const p = planted ?? { exactCopies: 0, nearCopies: 0, conflictingLabels: 0, textSpendCells: 0, impossibleAges: 0 };
  const leaky = kind === "leaky";
  yield HEADERS[kind].join(",");
  if (kind === "shifted") {
    yield* shiftedRows(n, rand, normal);
    return;
  }
  for (let i = 0; i < n; i++) {
    const dayIndex = Math.floor(rand() * SPAN_DAYS);
    const signup = START + dayIndex * DAY;
    let age = 18 + Math.floor(rand() * 63);
    const planIndex = Math.floor(rand() * 3);
    const spend = Math.max(5, PLAN_PRICE[planIndex]! + normal() * 5);
    let calls = 0;
    while (calls < 8 && rand() < 0.45) calls++;
    const tenure = 1 + Math.floor(rand() * 60);
    const region = REGIONS[Math.floor(rand() * 4)]!;
    const missingRegion = leaky && rand() < 0.25;
    // Churn depends on support calls, tenure and plan; in the leaky file it also rises with the signup date.
    let logit = -1.0 + 0.55 * calls - 0.04 * tenure + (planIndex === 0 ? 0.4 : 0);
    if (leaky) logit += 2.4 * (dayIndex / SPAN_DAYS - 0.5);
    const churned = rand() < 1 / (1 + Math.exp(-logit)) ? 1 : 0;
    const cancelGap = 30 + Math.floor(rand() * 370);

    if (!leaky) {
      yield [iso(signup), age, PLANS[planIndex], spend.toFixed(2), calls, tenure, region, churned].join(",");
      continue;
    }
    if (i === 50 || i === 900) {
      age = i === 50 ? -4 : 212;
      p.impossibleAges++;
    }
    let spendText = spend.toFixed(2);
    if (i % 97 === 5) {
      spendText = `$${spendText}`;
      p.textSpendCells++;
    }
    const id = `C${String(100000 + i)}`;
    const cells = (cid: string, plan: string, spendCell: string, y: number) =>
      [
        cid,
        iso(signup),
        age,
        plan,
        spendCell,
        calls,
        tenure,
        missingRegion ? "" : region,
        "US",
        churned ? iso(signup + cancelGap * DAY) : "",
        churned ? "Churned" : "Active",
        y,
      ].join(",");
    yield cells(id, PLANS[planIndex]!, spendText, churned);
    // A copied row repeats a text spend cell, so it counts as another one.
    const textSpend = spendText.startsWith("$") ? 1 : 0;
    if (i % 133 === 7) {
      yield cells(id, PLANS[planIndex]!, spendText, churned);
      p.exactCopies++;
      p.textSpendCells += textSpend;
    }
    if (i % 197 === 11 && !spendText.startsWith("$")) {
      // Same customer entered again: a new id from its own "D" range, so it never equals another customer's id; capitalised plan, spend off by a tenth of a cent.
      yield cells(`D${String(100000 + i)}`, PLANS[planIndex]!.toUpperCase(), (spend + 0.001).toFixed(3), churned);
      p.nearCopies++;
    }
    if (i % 661 === 13) {
      yield cells(id, PLANS[planIndex]!, spendText, 1 - churned);
      p.conflictingLabels++;
      p.textSpendCells += textSpend;
    }
  }
}

const SEEDS: Record<SampleKind, number> = { clean: 7, leaky: 11, shifted: 13 };

/** Share of the shifted sample's rows in its test split. */
export const SHIFTED_TEST_SHARE = 0.25;
/** The shifted sample's test rows sign up from this date on; its training rows sign up before it. */
export const SHIFTED_TEST_FROM = "2025-01-01";
/** Prices in the test period, after a rise of about 15%. */
const LATER_PRICE = [22.99, 45.99, 79.99];

/**
 * Rows of the shifted sample: the first rows are the training split, signed up in 2023 and 2024; the last
 * SHIFTED_TEST_SHARE of rows are the test split, signed up in the first half of 2025, when prices had risen and more
 * customers chose the premium plan. Churn follows the same rule in both periods, so only the inputs drift.
 */
function* shiftedRows(n: number, rand: () => number, normal: () => number): Generator<string> {
  const testFrom = Date.parse(SHIFTED_TEST_FROM);
  const trainDays = Math.round((testFrom - START) / DAY);
  const testRows = Math.round(n * SHIFTED_TEST_SHARE);
  for (let i = 0; i < n; i++) {
    const test = i >= n - testRows;
    const signup = test ? testFrom + Math.floor(rand() * (SPAN_DAYS - trainDays)) * DAY : START + Math.floor(rand() * trainDays) * DAY;
    const age = 18 + Math.floor(rand() * 63);
    const u = rand();
    // Training: a third on each plan. Test: 20% basic, 30% standard, 50% premium.
    const planIndex = test ? (u < 0.2 ? 0 : u < 0.5 ? 1 : 2) : Math.floor(u * 3);
    const spend = Math.max(5, (test ? LATER_PRICE : PLAN_PRICE)[planIndex]! + normal() * 5);
    let calls = 0;
    while (calls < 8 && rand() < 0.45) calls++;
    const tenure = 1 + Math.floor(rand() * 60);
    const region = REGIONS[Math.floor(rand() * 4)]!;
    const logit = -1.0 + 0.55 * calls - 0.04 * tenure + (planIndex === 0 ? 0.4 : 0);
    const churned = rand() < 1 / (1 + Math.exp(-logit)) ? 1 : 0;
    yield [iso(signup), age, PLANS[planIndex], spend.toFixed(2), calls, tenure, region, churned, test ? "test" : "train"].join(",");
  }
}

export function generateSample(kind: SampleKind, n = 2000, seed = SEEDS[kind]): { csv: string; planted: Planted } {
  const planted: Planted = { exactCopies: 0, nearCopies: 0, conflictingLabels: 0, textSpendCells: 0, impossibleAges: 0 };
  const lines = [...sampleLines(kind, n, seed, planted)];
  return { csv: lines.join("\n") + "\n", planted };
}

export const SAMPLE_FILES: Record<SampleKind, string> = {
  clean: "churn-clean.csv",
  leaky: "churn-leaky.csv",
  shifted: "churn-shifted.csv",
};
