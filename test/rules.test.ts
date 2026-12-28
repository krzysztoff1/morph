import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "../src/agent";
import { auditBoard, compareResults, siblingSql } from "../src/audit";
import type { Trap } from "../src/profile";
import { addRule, deleteRule, loadRules, withRules } from "../src/rules";

const dir = mkdtempSync(join(tmpdir(), "morph-rules-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const trap: Trap = { table: "orders", column: "price_cents", kind: "sibling", sibling: "discounted_price_cents", note: "" };

test("a rule is saved per source, goes into the model's notes, and can be deleted", async () => {
  const rules = await addRule(dir, "shop", "  Revenue uses the discounted price  ", "revenue");
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatchObject({ text: "Revenue uses the discounted price", block: "revenue" });
  expect(existsSync(join(dir, "shop", "rules.json"))).toBe(true);
  expect(await Bun.file(join(dir, "shop", "rules.json")).json()).toEqual({ rules });
  expect(withRules("orders — 10 rows", rules)).toContain("- Revenue uses the discounted price");
  expect(withRules("orders — 10 rows", [])).toBe("orders — 10 rows");
  // The same text twice is one rule.
  expect(await addRule(dir, "shop", "revenue uses the discounted price", null)).toHaveLength(1);
  const left = await deleteRule(dir, "shop", (await loadRules(dir, "shop"))[0].id);
  expect(left).toEqual([]);
  expect((await Bun.file(join(dir, "shop", "rules.json")).json()).rules).toEqual([]);
});

test("a rule is always written to disk, whatever the saving switch says", async () => {
  await addRule(dir, "memo", "Count users, not profiles", null);
  expect(existsSync(join(dir, "memo", "rules.json"))).toBe(true);
});

test("a measure with a mostly empty sibling is read as coalesce(sibling, column)", () => {
  expect(siblingSql("SELECT sum(price_cents) / 100 AS revenue FROM orders", trap)).toBe('SELECT sum(coalesce("discounted_price_cents", "price_cents")) / 100 AS revenue FROM orders');
  expect(siblingSql("SELECT sum(o.price_cents) AS price_cents FROM orders o", trap)).toBe('SELECT sum(coalesce(o."discounted_price_cents", o."price_cents")) AS price_cents FROM orders o');
  expect(siblingSql("SELECT sum(coalesce(discounted_price_cents, price_cents)) FROM orders", trap)).toBeNull();
  expect(siblingSql("SELECT count(*) FROM orders", trap)).toBeNull();
  // Text in quotes is not a column.
  expect(siblingSql("SELECT 'price_cents' AS label, sum(price_cents) FROM orders", trap)).toBe(`SELECT 'price_cents' AS label, sum(coalesce("discounted_price_cents", "price_cents")) FROM orders`);
  expect(siblingSql("SELECT count(*) FROM orders WHERE note = 'price_cents'", trap)).toBeNull();
});

test("two results are compared on the first measure column that differs", () => {
  expect(compareResults({ columns: ["plan", "n", "revenue"], rows: [["a", 2, 100], ["b", 3, 200]] }, { columns: ["plan", "n", "revenue"], rows: [["a", 2, 90], ["b", 3, 200]] })).toEqual({ column: "revenue", base: 300, alt: 290, differs: true });
  // Nothing differs: no gap.
  expect(compareResults({ columns: ["n"], rows: [[5]] }, { columns: ["n"], rows: [[5]] })).toBeNull();
  expect(compareResults({ columns: ["name"], rows: [["x"]] }, { columns: ["name"], rows: [["x"]] })).toBeNull();
  // Keys and periods are never the measure.
  expect(compareResults({ columns: ["year", "total"], rows: [[2024, 10]] }, { columns: ["year", "total"], rows: [[2025, 10]] })).toBeNull();
  expect(compareResults({ columns: ["id", "x"], rows: [[1, 5]] }, { columns: ["id", "x"], rows: [[2, 4]] })).toMatchObject({ column: "x", base: 5, alt: 4 });
});

test("an unaliased aggregate is compared by position after the rewrite", () => {
  const sql = siblingSql("SELECT year, sum(price_cents) FROM orders GROUP BY 1", trap)!;
  expect(sql).toContain("coalesce");
  const base = { columns: ["year", "sum(price_cents)"], rows: [[2026, 1000]] };
  const alt = { columns: ["year", 'sum(COALESCE(discounted_price_cents, price_cents))'], rows: [[2026, 950]] };
  expect(compareResults(base, alt)).toBeNull();
  expect(compareResults(base, alt, true)).toEqual({ column: "sum(price_cents)", base: 1000, alt: 950, differs: true });
});

test("a block whose number changes with the definition shows both numbers and is marked", async () => {
  const session: Session = {
    id: "s", source: "shop", responseId: null, versions: [],
    cells: [{ name: "revenue", source: "<Card title=\"Paid plan revenue\"><Stat value={data.revenue[0]?.total} /></Card>" }],
    tables: new Map([["revenue", { columns: ["total"], rows: [[26793]], sql: "SELECT sum(price_cents) / 100 AS total FROM orders", title: "Revenue", ms: 1 }]]),
  };
  const ran: string[] = [];
  const run = async (sql: string) => { ran.push(sql); return { columns: ["total"], rows: [[26243.5]] }; };
  const call = async () => ({ blocks: [{ name: "revenue", verdict: "ok", definition: "Sum of list price of orders", problem: "", fix: "", numbers: [], alternative: null }] }) as any;
  const audit = await auditBoard(session, [{ name: "revenue", title: "Paid plan revenue", subtitle: "", numbers: [] }], [trap], ["orders"], [], false, call, run);
  expect(ran[0]).toContain("coalesce");
  expect(audit.blocks.revenue.gap).toMatchObject({ base: { label: "price", value: 26793 }, alt: { label: "discounted price where set", value: 26243.5 }, differs: true });
  expect(audit.blocks.revenue.verdict).toBe("warn");
});
