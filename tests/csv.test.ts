import { describe, expect, it } from "vitest";
import { CsvParser, parseCsv, sniffDelimiter } from "../src/analysis/csv.ts";
import { tableFromText } from "../src/analysis/table.ts";

function chunked(text: string, size: number): string[][] {
  const rows: string[][] = [];
  const p = new CsvParser((r) => rows.push(r));
  for (let i = 0; i < text.length; i += size) p.feed(text.slice(i, i + size));
  p.end();
  return rows;
}

describe("csv parser", () => {
  it("parses plain rows", () => {
    expect(parseCsv("a,b\n1,2\n3,4\n").rows).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
  });

  it("handles a last row without a newline", () => {
    expect(parseCsv("a,b\n1,2").rows).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("handles quotes, doubled quotes, delimiters and newlines inside quotes", () => {
    const text = 'name,note\n"Smith, J","said ""hi""\nthen left"\n';
    expect(parseCsv(text).rows).toEqual([["name", "note"], ["Smith, J", 'said "hi"\nthen left']]);
  });

  it("handles CRLF and lone CR line ends", () => {
    expect(parseCsv("a,b\r\n1,2\r\n").rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\r1,2\r").rows).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("keeps empty fields, including a trailing one", () => {
    expect(parseCsv("a,b,c\n,,\n1,,3\n1,2,\n").rows).toEqual([["a", "b", "c"], ["", "", ""], ["1", "", "3"], ["1", "2", ""]]);
  });

  it("skips blank lines and strips a byte order mark", () => {
    expect(parseCsv("﻿a,b\n\n1,2\n\n").rows).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("gives the same rows for every chunk size", () => {
    const text = 'id,text,v\r\n1,"a ""q"", b",2.5\r\n2,"multi\r\nline",\r\n3,plain,7\r\n';
    const whole = parseCsv(text).rows;
    for (const size of [1, 2, 3, 5, 7, 11, 64]) expect(chunked(text, size)).toEqual(whole);
  });

  it("picks the same delimiter for every chunk size when a quoted header name holds a line break", () => {
    // Spreadsheets export a header cell typed on two lines as a quoted field with a newline inside it.
    const text = '"Monthly\nspend";plan;churned\r\n12,5;basic;0\r\n40;premium;1\r\n';
    const whole = parseCsv(text);
    expect(whole.delimiter).toBe(";");
    expect(whole.rows[0]).toEqual(["Monthly\nspend", "plan", "churned"]);
    for (const size of [1, 2, 3, 5, 8, 13]) expect(chunked(text, size)).toEqual(whole.rows);
  });

  it("sniffs tab, semicolon and pipe delimiters", () => {
    expect(sniffDelimiter("a\tb\tc\n1\t2\t3")).toBe("\t");
    expect(sniffDelimiter("a;b;c\n")).toBe(";");
    expect(sniffDelimiter("a|b\n")).toBe("|");
    expect(sniffDelimiter('"x,y";b;c\n')).toBe(";");
    expect(parseCsv("a;b\n1,5;2\n").rows).toEqual([["a", "b"], ["1,5", "2"]]);
  });

  it("keeps an unterminated quoted field at the end", () => {
    expect(parseCsv('a,b\n1,"open').rows).toEqual([["a", "b"], ["1", "open"]]);
  });
});

describe("header names", () => {
  it("gives every column a distinct name, even when a suffix it makes is already taken", () => {
    expect(tableFromText("a,a_2,a\n1,2,3\n").header).toEqual(["a", "a_2", "a_3"]);
    expect(tableFromText("a,a,a_2\n1,2,3\n").header).toEqual(["a", "a_3", "a_2"]);
    expect(tableFromText(",column_1, x \n1,2,3\n").header).toEqual(["column_1", "column_1_2", "x"]);
  });
});
