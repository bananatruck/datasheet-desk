/**
 * The reading shown large beside a finding: the first number in the finding's measured value, cut verbatim from that
 * text, with the words that name its quantity. Nothing here computes a number; it only picks one the checks wrote.
 */
export interface Reading {
  /** The number exactly as it appears in the measured value, a trailing percent sign included. */
  number: string;
  /** The quantity the number measures: the words before it, or else the words after it up to the first clause break. */
  label: string;
  /** Where the number sits on a 0 to 1 scale, for a decimal fraction in that range; null when it is not one. */
  fraction: number | null;
}

const NUMBER = /-?\d+(?:,\d{3})*(?:\.\d+)?%?/;
// Words that start a new clause after the number, so the label stays with the number it names.
const BREAK = /\s(?:vs|on|and|among|for|from|with)\s|[(;:]|,\s/;

export function readingOf(value: string): Reading | null {
  const m = NUMBER.exec(value);
  if (!m) return null;
  const number = m[0];
  const before = value.slice(0, m.index).trim();
  let label = before;
  if (!label) {
    const after = value.slice(m.index + number.length);
    const cut = BREAK.exec(after);
    label = (cut ? after.slice(0, cut.index) : after).trim();
  }
  const isFraction = /^-?\d\.\d+$/.test(number);
  const n = Number(number);
  return { number, label, fraction: isFraction && n >= 0 && n <= 1 ? n : null };
}
