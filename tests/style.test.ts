import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
// The tokens live in theme.css; the app (style.css) and the landing page (landing.css) draw with them.
const theme = read("theme.css");
const css = [theme, read("style.css"), read("landing.css")].join("\n");

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const variable = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(theme)![1]!;
const backgrounds = ["canvas", "surface", "accent-soft"];

describe("focus indicator", () => {
  it("contrasts at least 3:1 with the page and panel backgrounds it is drawn against", () => {
    const rings = [...css.matchAll(/outline: 3px solid (#[0-9a-f]{6})/g)].map((m) => m[1]!);
    expect(rings.length).toBeGreaterThan(0);
    for (const ring of rings) {
      for (const bg of [...backgrounds, "subtle"]) expect(contrast(ring, variable(bg))).toBeGreaterThanOrEqual(3);
    }
  });

  it("is white on the accent band, and contrasts at least 3:1 with it", () => {
    expect(css).toMatch(/\.band :focus-visible \{ outline-color: #ffffff; \}/);
    expect(contrast("#ffffff", variable("accent"))).toBeGreaterThanOrEqual(3);
  });
});

describe("text colours", () => {
  it("contrast at least 4.5:1 (WCAG AA) with the bench and the plate they sit on", () => {
    for (const text of ["ink", "ink-2", "ink-3", "accent-ink", "negative"]) {
      for (const bg of backgrounds) expect(contrast(variable(text), variable(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keep body and secondary text at 7:1 (AAA) on the bench and the plate", () => {
    for (const text of ["ink", "ink-2"]) for (const bg of ["canvas", "surface"]) expect(contrast(variable(text), variable(bg))).toBeGreaterThanOrEqual(7);
  });

  it("on the accent (filled buttons, the band, the AI tag) contrast at least 4.5:1 with it", () => {
    expect(contrast(variable("on-accent"), variable("accent"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(variable("on-accent"), variable("accent-deep"))).toBeGreaterThanOrEqual(4.5);
  });
});
