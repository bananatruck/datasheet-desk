import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const file = (p: string) => new URL(`../${p}`, import.meta.url);
const read = (p: string) => readFileSync(file(p), "utf8");
const SITE = "https://bananatruck.github.io/datasheet-desk/";
const PAGES: [string, string][] = [
  ["index.html", ""],
  ["app/index.html", "app/"],
  ["privacy/index.html", "privacy/"],
];

describe("search and sharing tags", () => {
  it.each(PAGES)("%s names its own address and has one h1, a title and a description", (path, address) => {
    const html = read(path);
    expect(html).toContain(`<link rel="canonical" href="${SITE}${address}" />`);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(/<title>(.+)<\/title>/.exec(html)![1]!.length).toBeLessThanOrEqual(65);
    expect(/name="description" content="([^"]+)"/.exec(html)![1]!.length).toBeLessThanOrEqual(165);
  });

  it("the share picture exists at the size the page states", () => {
    expect(read("index.html")).toContain(`property="og:image" content="${SITE}og.png"`);
    const png = readFileSync(file("public/og.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });

  it("the structured data is valid JSON and claims no rating", () => {
    const data = JSON.parse(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/.exec(read("index.html"))![1]!);
    expect(data["@type"]).toBe("WebApplication");
    expect(data.aggregateRating).toBeUndefined();
  });

  it("the sitemap lists every page", () => {
    const urls = [...read("public/sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(urls).toEqual(PAGES.map(([, a]) => SITE + a));
  });
});

describe("privacy page", () => {
  it("is linked from both other pages and says what is stored and who sees the visit", () => {
    expect(read("index.html")).toContain('href="privacy/"');
    expect(read("app/index.html")).toContain('href="../privacy/"');
    expect(existsSync(file("privacy/index.html"))).toBe(true);
    const text = read("privacy/index.html").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("This site sets no cookies");
    expect(text).toContain("GitHub Pages");
  });
});
