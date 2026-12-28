import { expect, test } from "bun:test";
import { lintBoard, partialBuckets } from "../src/lint";
import type { Trap } from "../src/profile";

const cell = (name: string, reads: string) => ({ name, source: `<Card title="${name}">\n  <BarChart data={data.${reads}} x="a" y="b" />\n</Card>` });
const lint = (sql: string, traps: Trap[], rows: unknown[][] = [], columns: string[] = [], ranges = {}) => lintBoard({ cells: [cell("block", "q")], tables: new Map([["q", { sql, columns, rows }]]), traps, tableNames: ["t"], ranges });
const trap = (kind: Trap["kind"], column: string, extra: Partial<Trap> = {}): Trap => ({ table: "t", column, kind, note: "note", ...extra });

test("a sum of a measurement or a ratio is fixed; a snapshot only when summed over every period at once", () => {
  expect(lint("SELECT city, SUM(temp_c) FROM t GROUP BY city", [trap("level", "temp_c", { role: "measurement" })])[0]).toMatchObject({ level: "fix", code: "level_sum" });
  expect(lint("SELECT city, avg(temp_c) FROM t GROUP BY city", [trap("level", "temp_c", { role: "measurement" })])).toEqual([]);
  expect(lint("SELECT customer, sum(mrr) FROM t GROUP BY customer", [trap("level", "mrr", { role: "snapshot" })])[0].code).toBe("level_sum");
  expect(lint("SELECT month, sum(mrr) FROM t GROUP BY month", [trap("level", "mrr", { role: "snapshot" })])).toEqual([]);
  expect(lint("SELECT sum(unit_price) FROM t", [trap("level", "unit_price", { role: "unit_price" })])[0].code).toBe("unit_price");
  expect(lint("SELECT sum(qty * unit_price) FROM t", [trap("level", "unit_price", { role: "unit_price" })])).toEqual([]);
});

test("a mean across money in and out, currencies added up, labels spelled two ways", () => {
  expect(lint("SELECT avg(amount) FROM t", [trap("signed", "amount")])[0].code).toBe("signed_mean");
  expect(lint("SELECT avg(amount) FROM t WHERE amount < 0", [trap("signed", "amount")])).toEqual([]);
  expect(lint("SELECT sum(amount) FROM t", [trap("currency", "currency", { note: "3 currencies (PLN 1, USD 1, EUR 1): never add" })])[0].code).toBe("currencies");
  expect(lint("SELECT currency, sum(amount) FROM t GROUP BY currency", [trap("currency", "currency", { note: "3 currencies (PLN 1): x" })])).toEqual([]);
  expect(lint("SELECT category, count(*) FROM t GROUP BY category", [trap("variants", "category")])[0].code).toBe("variants");
  expect(lint("SELECT lower(trim(category)), count(*) FROM t GROUP BY 1", [trap("variants", "category")])).toEqual([]);
});

test("words inside quotes never match, and rows that usually do not count are flagged when the query ignores them", () => {
  expect(lint("SELECT 'sum(temp_c)' AS label FROM t", [trap("level", "temp_c", { role: "measurement" })])).toEqual([]);
  expect(lint("SELECT count(*) FROM t", [trap("exclude", "demo", { values: ["true"] })])[0].text).toContain("demo = true");
  expect(lint("SELECT count(*) FROM t WHERE NOT demo", [trap("exclude", "demo", { values: ["true"] })])).toEqual([]);
});

test("a top N inside each period, a mean of per-row ratios, totals by weekday", () => {
  expect(lint("SELECT * FROM (SELECT round, code, row_number() OVER (PARTITION BY round ORDER BY pts DESC) AS r FROM t) WHERE r <= 8", [])[0].code).toBe("top_per_period");
  expect(lint("SELECT avg(paid / total) FROM t", [])[0].code).toBe("mean_of_ratios");
  expect(lint("SELECT dayname(day) AS d, count(*) FROM t GROUP BY 1", [])[0].code).toBe("per_weekday");
  expect(lint("SELECT dayname(day) AS d, count(*) / count(DISTINCT CAST(day AS DATE)) FROM t GROUP BY 1", [])).toEqual([]);
});

test("a partial first or last bucket is found in the rows, by week, month or a day that stops early", () => {
  const weeks = { columns: ["week", "n"], rows: [["2025-12-29", 1], ["2026-01-05", 2], ["2026-01-12", 3], ["2026-03-30", 4]], sql: "" };
  expect(partialBuckets(weeks, { first: "2026-01-01", last: "2026-04-02" })?.text).toMatch(/first week \(2025-12-29\).*4 of its 7 days.*last week \(2026-03-30\).*4 of its 7 days/);
  const months = { columns: ["month", "n"], rows: [["2026-09-01", 1], ["2026-10-01", 2], ["2026-11-01", 3], ["2026-12-01", 4]], sql: "" };
  expect(partialBuckets(months, { first: "2026-09-24", last: "2026-12-16" })?.text).toContain("16 of its 31 days");
  expect(partialBuckets(months, { first: "2026-09-01", last: "2026-12-31" })).toBeNull();
  const days = { columns: ["day", "n"], rows: [["2026-03-31", 1], ["2026-04-01", 2], ["2026-04-02", 3]], sql: "" };
  expect(partialBuckets(days, { first: "2026-01-01", last: "2026-04-02", dayEnds: "2026-04-02" })?.text).toContain("stops early");
  expect(partialBuckets(days, { first: "2026-01-01", last: "2026-04-02" })).toBeNull();
  // In a block: only when the block does not say "partial" itself.
  const found = lintBoard({ cells: [cell("trend", "m")], tables: new Map([["m", { ...months, sql: "SELECT date_trunc('month', booked) AS month, count(*) AS n FROM t GROUP BY 1" }]]), traps: [], tableNames: ["t"], ranges: { "t.booked": { first: "2026-09-24", last: "2026-12-16" } } });
  expect(found[0].code).toBe("partial");
});

test("a query that reads text numbers with the cast from the schema notes is not flagged", () => {
  const cast = "CASE WHEN regexp_matches(x, ',[0-9]{1,2}$') THEN 1 END";
  const facts = [{ table: "t", column: "amount", kind: "text_number" as const, note: "numbers stored as text (5 rows use a decimal comma, the rest a dot)", cast }];
  expect(lint(`SELECT sum(${cast.replace("x", "amount")}) FROM t`, facts)).toEqual([]);
  expect(lint("SELECT sum(TRY_CAST(amount AS DOUBLE)) FROM t", facts)[0].code).toBe("text_cast");
});

test("rows with no date that the query leaves out itself raise no alarm", () => {
  const undated = trap("undated", "booked", { note: "2 of 101 rows have no booked; they are exactly the rows with kind = 'Hold'. A trend over booked leaves them out" });
  const over = (sql: string, extra: Record<string, unknown> = {}) => lintBoard({ cells: [cell("trend", "q")], tables: new Map([["q", { sql, columns: [], rows: [], ...extra }]]), traps: [undated], tableNames: ["t"] });
  const grouped = "SELECT date_trunc('week', booked) AS week, sum(amount) FROM t GROUP BY date_trunc('week', booked)";
  expect(over(grouped)[0].code).toBe("undated");
  expect(over(`${grouped.replace("GROUP", "WHERE kind <> 'Hold' GROUP")}`)).toEqual([]);
  expect(over(`${grouped.replace("GROUP", "WHERE kind NOT IN ('Hold', 'Transfer') GROUP")}`)).toEqual([]);
  expect(over(`${grouped.replace("GROUP", "WHERE booked IS NOT NULL GROUP")}`)).toEqual([]);
  // The rows the query really returns win over the SQL: here a probe found that none of the rows with no date pass.
  expect(over(grouped, { undated: { "t.booked": 0 } })).toEqual([]);
  expect(over(`${grouped.replace("GROUP", "WHERE kind <> 'Hold' GROUP")}`, { undated: { "t.booked": 1 } })[0].code).toBe("undated");
});

test("a probe runs the query on only the rows with no date", async () => {
  const { probeUndated } = await import("../src/lint");
  const undated = trap("undated", "booked");
  const seen: string[][] = [];
  const found = await probeUndated("SELECT booked FROM t WHERE kind <> 'Hold'", [undated, trap("undated", "other")], ["t"], async (_sql, views) => { seen.push(views); return { rows: [] }; });
  expect(found).toEqual({ "t.booked": 0 });
  expect(seen[0][0]).toBe('CREATE TEMP VIEW "t" AS SELECT * FROM "data".main."t" WHERE "booked" IS NULL');
});

test("a result that stopped at the row limit marks the block that reads it", () => {
  const input = (truncated?: boolean) => ({ cells: [{ name: "total", source: "<Stat value={sum(data.sales, \"amount\")} />" }], tables: new Map([["sales", { sql: "select * from sales", columns: ["amount"], rows: [[1]], truncated }]]), traps: [], tableNames: ["sales"] });
  expect(lintBoard(input(true)).map((item) => [item.block, item.level, item.code])).toEqual([["total", "warn", "cut"]]);
  expect(lintBoard(input())).toEqual([]);
});
