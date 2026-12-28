import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { Database } from "../src/db";
import { profile, type Trap } from "../src/profile";
import { introspect } from "../src/introspect";

const dir = mkdtempSync(join(tmpdir(), "morph-profile-"));
const path = join(dir, "traps.duckdb");
let db: Database;
let traps: Trap[];

beforeAll(async () => {
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  for (const sql of [
    // A switch that is on by default, a rare true fact, and a setting that is mostly off.
    `CREATE TABLE profiles AS SELECT i AS id, i <> 7 AS enable_gallery, i % 30 = 0 AS pole, i = 3 AS show_tablemates,
       CASE WHEN i <= 40 THEN TIMESTAMP '2026-03-07 10:28:00' + INTERVAL (i) SECOND ELSE TIMESTAMP '2025-01-01' + INTERVAL (i) DAY END AS onboarding_completed_at
       FROM range(1, 101) t(i)`,
    // A list price with a discounted sibling filled on 10% of rows.
    `CREATE TABLE orders AS SELECT i AS id, 1000 + i AS price_cents, CASE WHEN i % 10 = 0 THEN 900 END AS discounted_price_cents FROM range(1, 101) t(i)`,
    // A discount size is not a price after a discount, and a "net" column larger than the base is no sibling.
    `CREATE TABLE refunds AS SELECT i AS id, 100 + i AS amount, CASE WHEN i % 10 = 0 THEN 15 END AS discount_amount, CASE WHEN i % 10 = 0 THEN 500 + i END AS net_amount FROM range(1, 101) t(i)`,
    // A list price and a paid price that are both always filled: a third of the rows are 30% cheaper. And one with no discounts.
    `CREATE TABLE sold AS SELECT i AS id, 100.0 AS price, CASE WHEN i % 3 = 0 THEN 70.0 ELSE 100.0 END AS discounted_price FROM range(1, 301) t(i)`,
    `CREATE TABLE sold_list AS SELECT i AS id, 100.0 AS list_price_eur, CASE WHEN i % 3 = 0 THEN 70.0 ELSE 100.0 END AS discounted_price_eur FROM range(1, 301) t(i)`,
    `CREATE TABLE sold_flat AS SELECT i AS id, 100.0 AS price, 100.0 AS paid_price FROM range(1, 301) t(i)`,
    // Tasks copied from a template of 20 titles.
    `CREATE TABLE tasks AS SELECT i AS id, 'Book the venue for the party number ' || (i % 20) AS title FROM range(1, 2001) t(i)`,
    // An event that fires on each save: 500 events for 100 completions.
    `CREATE TABLE app_events AS SELECT 'onboarding_completed' AS event, 5 AS events FROM range(100) UNION ALL SELECT 'page_open', 1`,
    // A clean table: balanced switch, unique titles, spread timestamps, one price.
    `CREATE TABLE clean AS SELECT i AS id, i % 2 = 0 AS active, 'Free text written by person ' || i AS title, 10 * i AS amount_cents,
       TIMESTAMP '2025-01-01' + INTERVAL (i * 2879 // 3000) HOUR AS created_at FROM range(1, 3001) t(i)`,
    // A bank statement: amounts as text with a sign, both signs, a few large rows, two dates, card holds with no date.
    `CREATE TABLE statement AS SELECT
       CASE WHEN i <= 2 THEN NULL ELSE DATE '2026-09-24' + INTERVAL (i % 80) DAY END AS booked_on,
       DATE '2026-09-20' + INTERVAL (i % 80) DAY AS value_on,
       CASE WHEN i <= 2 THEN 'Hold' WHEN i % 20 = 0 THEN 'Transfer in' ELSE 'Card payment' END AS kind,
       CASE WHEN i % 20 = 0 THEN '+8750.20' ELSE '-' || (10 + i % 40) || '.50' END AS amount,
       'Title: shop ' || i AS details
       FROM range(1, 101) t(i)`,
    // Expenses: decimal commas and dots, currency signs that disagree with the column, four date formats, spellings, copies.
    `CREATE TABLE expenses AS SELECT
       CASE WHEN i % 5 = 0 THEN (i * 3) || ',5 zł' ELSE '$' || (i * 3) || '.25' END AS amount,
       CASE WHEN i % 3 = 0 THEN 'PLN' WHEN i % 3 = 1 THEN 'USD' ELSE 'EUR' END AS currency,
       CASE i % 4 WHEN 0 THEN '2026-03-' || lpad(CAST(1 + i % 28 AS VARCHAR), 2, '0') WHEN 1 THEN '03/' || lpad(CAST(1 + i % 28 AS VARCHAR), 2, '0') || '/2026' WHEN 2 THEN lpad(CAST(1 + i % 28 AS VARCHAR), 2, '0') || '.03.2026' ELSE (1 + i % 28) || ' Mar 2026' END AS date,
       CASE WHEN i % 7 = 0 THEN '  Anna Nowak' ELSE 'Anna Nowak' END AS employee,
       i % 10 = 0 AS is_test,
       CASE WHEN i % 4 = 0 THEN 'cancelled' ELSE 'paid' END AS status
       FROM range(1, 201) t(i) UNION ALL SELECT '$3.25', 'USD', '2026-03-02', 'Anna Nowak', false, 'paid' FROM range(5)`,
    // Measurements and levels, a price per unit, a code for unknown, coordinates and birthdays (no notes for those).
    `CREATE TABLE readings AS SELECT i AS id, -5 + (i % 30) AS temp_c, 1000 + i AS balance, CASE WHEN i % 20 = 0 THEN -1 ELSE 20 + i % 50 END AS age,
       (i % 50) - 25.0 AS x, 25.0 - (i % 50) AS y, 1 + i % 3 AS qty, 8 + i % 9 AS unit_price, DATE '1960-01-13' + INTERVAL (i * 97) DAY AS born
       FROM range(1, 401) t(i)`,
    // A struct column: its notes show its fields, never "[object Object]".
    `CREATE TABLE plays AS SELECT i AS id, {'type': CASE WHEN i % 2 = 0 THEN 'album' ELSE 'playlist' END, 'shuffle': i % 3 = 0} AS context FROM range(1, 51) t(i)`,
  ]) await connection.run(sql);
  connection.closeSync();
  instance.closeSync();
  db = await Database.open(path);
  ({ traps } = await profile(db));
});
afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

const found = (kind: string, table: string, column: string) => traps.find((trap) => trap.kind === kind && trap.table === table && trap.column === column);

test("a switch that is on for nearly every row is a default", () => {
  expect(found("default", "profiles", "enable_gallery")?.note).toContain("99% true");
  expect(found("default", "profiles", "show_tablemates")?.note).toContain("default is off");
  expect(found("default", "profiles", "pole")).toBeUndefined();
});

test("a price with a mostly empty discounted sibling", () => {
  const trap = found("sibling", "orders", "price_cents");
  expect(trap?.sibling).toBe("discounted_price_cents");
  expect(trap?.note).toContain("coalesce(discounted_price_cents, price_cents)");
  expect(trap?.note).toContain("10%");
});

test("a minute that holds many timestamps is a backfill", () => {
  expect(found("backfill", "profiles", "onboarding_completed_at")?.note).toContain("40 of 100");
});

test("rows copied from a template", () => {
  expect(found("template", "tasks", "title")).toBeTruthy();
});

test("an event that fires far more often than the fact it names", () => {
  expect(found("event", "app_events", "event")?.note).toContain("500");
});

test("a clean table gives no trap", () => {
  expect(traps.filter((trap) => trap.table === "clean")).toEqual([]);
});

test("the traps go into the schema notes next to their column", async () => {
  const schema = await introspect(db);
  expect(schema.traps.length).toBe(traps.length);
  expect(schema.docs).toMatch(/price_cents bigint[^\n]*\n\s+⚠ price_cents: `discounted_price_cents`/);
});

test("a paid price that is always filled is a trap only when its total is lower", () => {
  expect(found("sibling", "sold", "price")).toMatchObject({ sibling: "discounted_price", note: expect.stringContaining("10% lower in total") });
  expect(found("sibling", "sold_list", "list_price_eur")?.sibling).toBe("discounted_price_eur");
  expect(found("sibling", "sold_flat", "price")).toBeUndefined();
});

test("a discount size or a larger sibling is no sibling trap", () => {
  expect(traps.filter((trap) => trap.table === "refunds")).toEqual([]);
});

test("a profile that runs out of time says so", async () => {
  const late = await profile(db, 0);
  expect(late.complete).toBe(false);
  expect((await profile(db)).complete).toBe(true);
});

const note = (kind: string, table: string, column: string) => found(kind, table, column)?.note ?? "";

test("amounts kept as text, with both signs and a few large rows", () => {
  expect(note("text_number", "statement", "amount")).toContain('morph_num("amount")');
  expect(found("text_number", "statement", "amount")?.cast).toContain("TRY_CAST");
  expect(note("signed", "statement", "amount")).toMatch(/5 rows positive \(sum \+43,751\), 95 negative/);
  expect(note("skew", "statement", "amount")).toContain("median size");
});

test("rows with no date are tied to the category that explains them", () => {
  expect(note("undated", "statement", "booked_on")).toContain("exactly the rows with kind = 'Hold'");
});

test("two dates that disagree, and partial first and last months", () => {
  expect(note("dates", "statement", "booked_on")).toContain("value_on");
  expect(note("partial", "statement", "booked_on")).toMatch(/September 2026 holds only 7 of its 30 days/);
  expect(note("partial", "statement", "booked_on")).toMatch(/December 2026 holds only/);
});

test("several fields in one text column", () => {
  expect(found("fields", "statement", "details")?.note).toContain("'Title:'");
});

test("decimal commas and dots are both read, and currency signs that disagree are found", async () => {
  const cast = found("text_number", "expenses", "amount")!;
  expect(cast.note).toContain("decimal comma");
  const [[total, lost]] = (await db.query(`SELECT sum(${cast.cast}), count(*) FILTER (WHERE ${cast.cast} IS NULL) FROM expenses`)).rows as number[][];
  expect(lost).toBe(0);
  // 40 rows of i*3 + 0.5 and 160 rows of i*3 + 0.25, plus 5 copies of 3.25.
  const expected = Array.from({ length: 200 }, (_, k) => k + 1).reduce((sum, i) => sum + i * 3 + (i % 5 === 0 ? 0.5 : 0.25), 0) + 5 * 3.25;
  expect(total).toBeCloseTo(expected, 4);
  expect(note("currency", "expenses", "amount")).toContain("disagrees with currency");
  expect(note("currency", "expenses", "currency")).toContain("3 currencies");
});

test("dates written in several ways, with the order of slash dates read from the data", () => {
  const text = note("date_format", "expenses", "date");
  expect(text).toContain("4 ways");
  expect(text).toContain("month first");
  expect(text).toContain("'%m/%d/%Y'");
});

test("labels spelled several ways, exact copies, and rows that usually do not count", () => {
  expect(note("variants", "expenses", "employee")).toContain("lower(trim(employee))");
  expect(traps.find((trap) => trap.kind === "duplicate" && trap.table === "expenses")?.note).toMatch(/^\d+ rows are exact copies/);
  expect(note("exclude", "expenses", "is_test")).toContain("is_test = true");
  expect(note("exclude", "expenses", "status")).toContain("'cancelled' 50");
});

test("levels, measurements, prices per unit and codes for unknown", () => {
  expect(note("level", "readings", "temp_c")).toContain("never SUM");
  expect(note("level", "readings", "balance")).toContain("snapshot");
  expect(note("level", "readings", "unit_price")).toContain("SUM(qty * unit_price)");
  expect(note("sentinel", "readings", "age")).toContain("-1");
  // Coordinates have both signs by nature, a temperature is a measurement: neither is a signed amount.
  expect(found("signed", "readings", "x")).toBeUndefined();
  expect(found("signed", "readings", "temp_c")).toBeUndefined();
  // A birthday is not an event, so no month of it is partial.
  expect(found("partial", "readings", "born")).toBeUndefined();
});

test("a struct column shows its values, not [object Object]", async () => {
  const schema = await introspect(db);
  expect(schema.docs).not.toContain("[object Object]");
});
