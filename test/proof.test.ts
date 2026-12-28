// The checks an exported file carries: an audit only for the cell it was made for, and no claim beyond that.
import { expect, test } from "bun:test";
import { hashOf } from "../src/audit";
import { proofOf } from "../src/proof";

const cell = (name: string, source: string) => ({ name, source });
const entry = (source: string, verdict: string, problem = "") => ({ verdict, definition: "Sum of paid orders.", problem, fix: "", numbers: [], alternative: null, hash: hashOf(source) });
const sales = '<Card title="Sales">\n  <Table rows={data.sales} />\n</Card>';
const numbers = '<Row>\n  <Stat label="Total" value={num(data.total[0].n)} />\n</Row>';

test("each block has a verdict, and an old audit does not count for a changed cell", () => {
  const cells = [cell("board", "<Board title={data.x} />"), cell("sales", sales), cell("numbers", numbers), cell("compose", "<Compose />")];
  const session: any = { cells, tables: new Map(), audit: { at: "", blocks: { sales: entry(sales, "ok"), numbers: entry("an older cell", "wrong", "Old.") } } };
  expect(proofOf(session, cells, [])).toEqual([
    { name: "sales", title: "Sales", verdict: "ok", audited: true, text: "Sum of paid orders." },
    { name: "numbers", title: "Key numbers", verdict: "ok", audited: false, text: "" },
  ]);
});

test("a rule that still finds something keeps the block from ok", () => {
  const cells = [cell("sales", sales)];
  const finding = { block: "sales", query: "sales", level: "warn" as const, code: "exclude", text: "sales counts test rows" };
  const session: any = { cells, tables: new Map(), audit: { at: "", blocks: { sales: entry(sales, "ok") } } };
  expect(proofOf(session, cells, [finding])[0]).toMatchObject({ verdict: "warn", audited: true, text: "Sum of paid orders. sales counts test rows" });
  expect(proofOf({ ...session, audit: undefined }, cells, [finding])[0]).toMatchObject({ verdict: "warn", audited: false });
});

test("a title that follows a click gives its plain text", () => {
  const source = '<Card title={pick ? `Largest customers, ${pick}` : "Largest customers"} subtitle="Top">\n  <Table rows={data.sales} />\n</Card>';
  expect(proofOf({ cells: [], tables: new Map() } as any, [cell("customers", source)], [])[0].title).toBe("Largest customers");
});
