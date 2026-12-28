// @edit: a small change to one cell with search/replace blocks, in place of the whole cell.
import { expect, test } from "bun:test";
import { apply } from "../src/document";

const base = [
  { name: "board", source: "<Board title=\"Money\" />\n" },
  { name: "spend", source: "```js\nconst rows = data.spend;\n```\n<Card title=\"Spending\" subtitle=\"by category\">\n  <BarChart data={rows} x=\"category\" y=\"out\" />\n</Card>\n" },
];
const edit = (cell: string, ...blocks: [string, string][]) => `@edit ${cell}\n${blocks.map(([search, replace]) => `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`).join("\n\n")}\n`;

test("an edit changes only the matched text and keeps the rest of the cell", () => {
  const done = apply(base, edit("spend", ["const rows = data.spend;", "const rows = data.spend.filter((r) => r.out > 0);"], ['subtitle="by category"', 'subtitle="refunds netted"']), true);
  expect(done.errors).toEqual([]);
  expect(done.live).toEqual(["spend"]);
  const cell = done.cells.find((item) => item.name === "spend")!.source;
  expect(cell).toContain("data.spend.filter((r) => r.out > 0)");
  expect(cell).toContain('subtitle="refunds netted"');
  expect(cell).toContain('<BarChart data={rows} x="category" y="out" />');
  expect(done.cells.find((item) => item.name === "board")!.source).toBe(base[0].source);
});

test("an edit that does not match, matches twice, or names no cell is an error and changes nothing", () => {
  const missing = apply(base, edit("spend", ["const rows = data.other;", "x"]), true);
  expect(missing.errors[0]).toContain("not in the cell");
  expect(missing.cells.find((item) => item.name === "spend")!.source).toBe(base[1].source);
  expect(apply(base, edit("spend", ["Card", "x"]), true).errors[0]).toContain("2 times");
  expect(apply(base, edit("nope", ["a", "b"]), true).errors[0]).toContain("there is no cell nope");
  expect(apply(base, "@edit spend\nno blocks here\n", true).errors[0]).toContain("no complete");
  expect(apply(base, "@edit spend\n<<<<<<< SEARCH\nconst rows\n=======\n", true).errors[0]).toContain("no >>>>>>> REPLACE");
});

test("an edit mixes with other directives, and an unfinished block waits while the model writes", () => {
  const done = apply(base, `${edit("board", ['title="Money"', 'title="Account"'])}@insert note after board\n<Card title="Note" />\n`, true);
  expect(done.errors).toEqual([]);
  expect(done.cells.map((cell) => cell.name)).toEqual(["board", "note", "spend"]);
  expect(done.cells[0].source).toContain('title="Account"');
  const writing = apply(base, '@edit board\n<<<<<<< SEARCH\ntitle="Money"\n=====', false);
  expect(writing.errors).toEqual([]);
  expect(writing.cells[0].source).toBe(base[0].source);
  // A cell saved without its last newline still matches its last line.
  const trimmed = apply([{ name: "a", source: "<Card title=\"A\" />" }], edit("a", ['<Card title="A" />', '<Card title="B" />']), true);
  expect(trimmed.errors).toEqual([]);
  expect(trimmed.cells[0].source.trim()).toBe('<Card title="B" />');
});
