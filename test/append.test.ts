// Next month's file into an existing table (src/append.ts), on synthetic bank rows.
import { afterAll, expect, test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRows } from "../src/append";
import { importFile } from "../src/sources";

const dir = mkdtempSync(join(tmpdir(), "morph-append-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const HEAD = "paid_on,booked,shop,amount\n";
const board = async (csv: string) => { const path = join(dir, `board${++files}.duckdb`); const file = join(dir, `old${files}.csv`); writeFileSync(file, csv); await importFile(file, path, "bank"); return path; };
const append = async (path: string, csv: string) => {
  const file = join(dir, `new${++files}.csv`);
  writeFileSync(file, csv);
  const read = async (texts: string[] = []) => { const out = join(dir, `new${++files}.duckdb`); await importFile(file, out, "bank", undefined, texts); return out; };
  return appendRows(path, "bank", await read(), "bank", read);
};
const query = async (path: string, sql: string) => {
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  try { return (await connection.runAndReadAll(sql)).getRowsJson(); } finally { connection.closeSync(); instance.closeSync(); }
};
const all = (path: string) => query(path, "SELECT * FROM bank ORDER BY ALL");

const COFFEE = "2026-09-14,2026-09-15,Coffee,-12.00\n";
const OLD = `${HEAD}2026-09-01,2026-09-02,Rent,-1400.00\n${COFFEE}${COFFEE}2026-09-30,,HOLD Grocer,-44.10\n`;

test("rows that are there are skipped, equal rows are counted, and the same file again adds nothing", async () => {
  const path = await board(OLD);
  // The overlap holds the two coffees and a third equal one, which is a real payment.
  const file = `${HEAD}2026-10-01,2026-10-02,Rent,-1400.00\n${COFFEE}${COFFEE}${COFFEE}`;
  expect(await append(path, file)).toMatchObject({ added: 2, skipped: 2, rows: 6, within: { column: "paid_on", from: "2026-09-01", to: "2026-09-30", rows: 1 } });
  expect(await query(path, "SELECT count(*)::INT FROM bank WHERE shop = 'Coffee'")).toEqual([[3]]);
  expect(await append(path, file)).toMatchObject({ added: 0, skipped: 4, rows: 6, within: null });
  // One coffee only, as the export starts in the middle of the day: the three stay.
  expect(await append(path, `${HEAD}${COFFEE}`)).toMatchObject({ added: 0, skipped: 1, rows: 6 });
});

test("a pending row that comes back booked is added next to the old one, and the overlap says so", async () => {
  const path = await board(OLD);
  const done = await append(path, `${HEAD}2026-09-30,2026-10-02,Grocer Main Street,-44.10\n2026-10-03,2026-10-04,Books,-20.00\n`);
  expect(done).toMatchObject({ added: 2, skipped: 0, within: { rows: 1 } });
  expect(await query(path, "SELECT count(*)::INT FROM bank WHERE amount = -44.10")).toEqual([[2]]);
});

test("empty values are equal to each other, the order of the columns does not matter, and a pending row is found again", async () => {
  const path = await board(OLD);
  expect(await append(path, "amount,shop,booked,paid_on\n-44.10,HOLD Grocer,,2026-09-30\n-12.00,Coffee,2026-09-15,2026-09-14\n")).toMatchObject({ added: 0, skipped: 2, rows: 4 });
});

test("a file with other columns or another kind of values is refused, and nothing changes", async () => {
  const path = await board(OLD);
  const before = await all(path);
  await expect(append(path, "paid_on,shop,amount,city\n2026-10-01,Rent,-1,Oslo\n")).rejects.toThrow("missing: booked; new: city");
  await expect(append(path, `${HEAD}2026-10-01,2026-10-02,Rent,a lot\n`)).rejects.toThrow("Column amount is double in the table, but varchar in the file");
  await expect(appendRows(path, "nope", path, "bank")).rejects.toThrow("no table nope to append to. Its tables: bank");
  expect(await all(path)).toEqual(before);
});

test("a failure in the middle leaves no row and no changed type", async () => {
  const path = await board(OLD);
  // The table takes whole numbers under 1000; the file has a fine row first, then one that breaks the rule.
  await query(path, "CREATE OR REPLACE TABLE bank (paid_on DATE, booked DATE, shop VARCHAR, amount BIGINT CHECK (amount < 1000))");
  await query(path, "INSERT INTO bank VALUES ('2026-09-01', NULL, 'Rent', -1400)");
  await expect(append(path, `${HEAD}2026-10-01,2026-10-02,Fine,-5\n2026-10-02,2026-10-02,Breaks,5000\n`)).rejects.toThrow();
  expect(await query(path, "SELECT count(*)::INT FROM bank")).toEqual([[1]]);
  expect(await query(path, "SELECT data_type FROM duckdb_columns() WHERE table_name = 'bank' AND column_name = 'amount'")).toEqual([["BIGINT"]]);
  // The board opens and takes a good file after that.
  expect(await append(path, `${HEAD}2026-10-01,2026-10-02,Fine,-5\n`)).toMatchObject({ added: 1 });
});

test("types: whole numbers widen, an empty column gets its first values, and a code of digits stays text", async () => {
  const path = await board("paid_on,booked,code_ref,amount\n2026-09-01,,A17,5\n");
  expect(await append(path, "paid_on,booked,code_ref,amount\n2026-10-01,2026-10-02,007,5.25\n2026-09-01,,A17,5\n")).toMatchObject({ added: 1, skipped: 1 });
  expect(await query(path, "SELECT CAST(booked AS VARCHAR), code_ref, amount FROM bank ORDER BY paid_on")).toEqual([[null, "A17", 5], ["2026-10-02", "007", 5.25]]);
  // The other file alone holds only digits: read as a number, 007 would come in as 7.
  expect(await append(path, "paid_on,booked,code_ref,amount\n2026-11-01,2026-11-02,007,1\n2026-10-01,2026-10-02,007,5.25\n")).toMatchObject({ added: 1, skipped: 1 });
  expect(await query(path, "SELECT code_ref FROM bank ORDER BY paid_on")).toEqual([["A17"], ["007"], ["007"]]);
});
