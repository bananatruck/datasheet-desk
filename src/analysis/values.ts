// Cell classification. Each cell is exactly one of these kinds.
export const MISSING = 0;
export const INTEGER = 1;
export const DECIMAL = 2;
export const BOOLEAN = 3;
export const DATE = 4;
export const TEXT = 5;
export type CellKind = 0 | 1 | 2 | 3 | 4 | 5;

export const MISSING_TOKENS = ["", "na", "n/a", "nan", "null", "none", "?", "-"];
const missingSet = new Set(MISSING_TOKENS);

// A whole part with a leading zero (00123, 007.5) is a code such as a postcode or an id, not a number, so it stays text.
const INT_RE = /^[+-]?(?:0|[1-9]\d*)$/;
const DEC_RE = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const BOOL_RE = /^(?:true|false|yes|no)$/i;
const ISO_DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const US_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

export function isMissing(raw: string): boolean {
  return missingSet.has(raw.trim().toLowerCase());
}

function utc(y: number, m: number, d: number, hh = 0, mm = 0, ss = 0): number {
  if (m < 1 || m > 12 || d < 1 || d > 31) return NaN;
  const t = Date.UTC(y, m - 1, d, hh, mm, ss);
  const check = new Date(t);
  // Reject dates that roll over, such as 2023-02-30.
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return NaN;
  return t;
}

/** Milliseconds since the epoch (UTC) for a recognised date, else NaN. Time zones in the text are ignored. */
export function parseDate(raw: string): number {
  const s = raw.trim();
  let m = ISO_DATE_RE.exec(s);
  if (m) {
    return utc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  }
  m = US_DATE_RE.exec(s);
  if (m) return utc(Number(m[3]), Number(m[1]), Number(m[2]));
  return NaN;
}

// A decimal comma, as written in semicolon-separated files from many European locales: 1,5 or -0,25.
const DEC_COMMA_RE = /^[+-]?(?:0|[1-9]\d*),\d+$/;

/**
 * Classifies one cell and returns its numeric value (dates as epoch milliseconds, booleans as 0 or 1, else NaN).
 * With decimalComma, a value such as 1,5 is the decimal 1.5; it is only set for semicolon-separated files.
 */
export function classify(raw: string, decimalComma = false): [CellKind, number] {
  const s = raw.trim();
  if (missingSet.has(s.toLowerCase())) return [MISSING, NaN];
  if (INT_RE.test(s)) return [INTEGER, Number(s)];
  if (DEC_RE.test(s)) return [DECIMAL, Number(s)];
  if (decimalComma && DEC_COMMA_RE.test(s)) return [DECIMAL, Number(s.replace(",", "."))];
  if (BOOL_RE.test(s)) {
    const l = s.toLowerCase();
    return [BOOLEAN, l === "true" || l === "yes" ? 1 : 0];
  }
  if (s.length >= 8 && s.length <= 35) {
    const t = parseDate(s);
    if (!Number.isNaN(t)) return [DATE, t];
  }
  return [TEXT, NaN];
}

export const KIND_NAMES: Record<CellKind, string> = {
  0: "missing",
  1: "integer",
  2: "decimal",
  3: "boolean",
  4: "date",
  5: "text",
};
