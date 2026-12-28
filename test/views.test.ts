// Board views: shared SQL that saved queries read like tables, made on each query's own connection.
import { afterAll, expect, test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/db";
import { lintBoard } from "../src/lint";
import { describeViews, expandViews, loadViews, prelude, putView, saveViews, viewDocs } from "../src/views";

const dir = mkdtempSync(join(tmpdir(), "morph-views-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const makeDb = async () => {
  const path = join(dir, "data.duckdb");
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  await connection.run("CREATE TABLE tx AS SELECT * FROM (VALUES ('2026-10-01'::DATE, 'LIDL KATOWICE', '-120.50'), ('2026-10-02'::DATE, 'Jawornik', '-30,00'), ('2026-10-10'::DATE, 'SALARY', '+8 750,20 zł'), (NULL, 'HOLD', '-5.00')) AS t(day, raw, kwota)");
  connection.closeSync();
  instance.closeSync();
  return Database.open(path);
};

test("a query reads a view like a table, a view reads an earlier one, and morph_num reads text amounts", async () => {
  const db = await makeDb();
  let views = putView([], "clean", "SELECT day, upper(raw) AS merchant, morph_num(kwota) AS amount FROM tx WHERE day IS NOT NULL;");
  views = putView(views, "spend", "SELECT merchant, -amount AS out FROM clean WHERE amount < 0");
  expect(views[0].sql.endsWith(";")).toBe(false);
  const result = await db.query("SELECT merchant, out FROM spend ORDER BY out DESC", undefined, prelude(views));
  expect(result.rows).toEqual([["LIDL KATOWICE", 120.5], ["JAWORNIK", 30]]);
  expect((await db.query("SELECT sum(amount) FROM clean", undefined, prelude(views))).rows[0][0]).toBeCloseTo(8599.7);
  // A new definition keeps its place, so a later view still reads it.
  views = putView(views, "clean", "SELECT day, lower(raw) AS merchant, morph_num(kwota) AS amount FROM tx");
  expect(views.map((view) => view.name)).toEqual(["clean", "spend"]);
  const described = await describeViews(db, views);
  expect(described[0]).toMatchObject({ name: "clean", rows: 4 });
  expect(described[1].columns.map((column) => column.name)).toEqual(["merchant", "out"]);
  expect(viewDocs(described)).toContain("spend (view, 3 rows): merchant varchar, out double");
  const broken = await describeViews(db, putView(views, "clean", "SELECT 1 AS x"));
  expect(broken[1].error).toBeTruthy();
  db.close();
});

test("views are kept per board, and a check of a query sees the tables and columns behind its view", () => {
  saveViews(dir, "b1", putView([], "base", "SELECT * FROM t"));
  expect(loadViews(dir, "b1").map((view) => view.name)).toEqual(["base"]);
  expect(loadViews(dir, "b2")).toEqual([]);
  const views = [{ name: "base", sql: "SELECT city, temp_c FROM t" }];
  expect(expandViews("SELECT * FROM base", views)).toContain("temp_c FROM t");
  expect(expandViews("SELECT * FROM database_x", views)).toBe("SELECT * FROM database_x");
  const cell = { name: "b", source: '<Card title="b">\n  <BarChart data={data.q} x="city" y="s" />\n</Card>' };
  const tables = new Map([["q", { sql: "SELECT city, SUM(temp_c) AS s FROM base GROUP BY city", columns: [], rows: [] }]]);
  const traps = [{ table: "t", column: "temp_c", kind: "level" as const, role: "measurement" as const, note: "note" }];
  expect(lintBoard({ cells: [cell], tables, traps, tableNames: ["t"] })).toEqual([]);
  expect(lintBoard({ cells: [cell], tables, traps, tableNames: ["t"], views })[0].code).toBe("level_sum");
});
