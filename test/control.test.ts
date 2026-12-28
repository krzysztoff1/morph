import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boardView, check } from "../src/control";
import { apply } from "../src/document";
import { hashOf } from "../src/audit";
import { pushTable } from "../src/push";

const SAMPLE = await Bun.file(new URL("./sample.morph", import.meta.url)).text();
const loaded = (...names: string[]) => new Map(names.map((name) => [name, {}]));

test("a board that reads only saved queries compiles", () => {
  const cells = apply([], SAMPLE, true).cells;
  const result = check(cells, loaded("result", "pace"));
  expect(result.error).toBeUndefined();
  expect(result.code).toContain('__cell("pace"');
});

test("a board that reads a query that is not saved is refused, with the name", () => {
  const cells = apply([], SAMPLE, true).cells;
  expect(check(cells, loaded("result")).error).toContain("data.pace");
  expect(check([], loaded()).error).toContain("no blocks");
});

test("the board view lists blocks, their titles and the data they read", () => {
  const cells = apply([], SAMPLE, true).cells;
  const session: any = { source: "f1", cells, versions: [{}], tables: new Map([["pace", { title: "Pace", sql: "select 1", columns: ["lap"], rows: [[1], [2]] }]]) };
  const view = boardView("f1", session);
  expect(view.version).toBe(0);
  expect(view.blocks.find((block) => block.name === "pace")).toEqual({ name: "pace", title: "Race pace", reads: ["result", "pace"], audit: null });
  expect(view.queries.pace.rows).toBe(2);
  expect(view.program).toContain("@cell headline");
  expect(boardView("f1", null).version).toBe(-1);
});

test("the board view carries each block's audit while its cell is unchanged", () => {
  const cells = apply([], SAMPLE, true).cells;
  const pace = cells.find((cell) => cell.name === "pace")!;
  const entry = (hash: string) => ({ verdict: "warn", definition: "Lap time per lap, pit laps removed.", problem: "No unit.", fix: "Say seconds.", numbers: [], alternative: null, hash });
  const session: any = { source: "f1", cells, versions: [{}], tables: new Map(), audit: { at: "", blocks: { pace: entry(hashOf(pace.source)), headline: entry("old") } } };
  const view = boardView("f1", session);
  expect(view.blocks.find((block) => block.name === "pace")!.audit).toEqual({ verdict: "warn", definition: "Lap time per lap, pit laps removed.", problem: "No unit.", fix: "Say seconds." });
  expect(view.blocks.find((block) => block.name === "headline")!.audit).toBeNull();
});

test("pushed JSON and CSV rows become a table, and a second push replaces it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "morph-push-"));
  try {
    const path = join(dir, "pushed.duckdb");
    const first = await pushTable(path, "sales", JSON.stringify({ rows: [{ day: "2026-01-02", amount: 3.5 }, { day: "2026-01-03", amount: 4 }] }), "json");
    expect(first.rows).toBe(2);
    expect(first.columns.map((column) => column.name)).toEqual(["day", "amount"]);
    expect(first.columns[0].type).toBe("DATE");
    const second = await pushTable(path, "sales", "day,shop\n2026-01-04,A\n", "csv");
    expect(second.rows).toBe(1);
    expect(second.columns.map((column) => column.name)).toEqual(["day", "shop"]);
    await expect(pushTable(path, "Bad-Name", "[]", "json")).rejects.toThrow("Table name");
    await expect(pushTable(path, "nums", "[1, 2]", "json")).rejects.toThrow("object");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("append widens a column to keep values, and refuses rows of another kind or with other columns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "morph-append-"));
  try {
    const path = join(dir, "data.duckdb");
    await pushTable(path, "m", JSON.stringify([{ day: "2026-01-01", v: 1 }]), "json");
    const widened = await pushTable(path, "m", JSON.stringify([{ day: "2026-01-02", v: 1.7 }]), "json", "append");
    expect(widened.rows).toBe(2);
    expect(widened.columns.find((column) => column.name === "v")!.type).toBe("DOUBLE");
    const { Database } = await import("../src/db");
    const read = async () => { const db = await Database.open(path); try { return (await db.query("select v from m order by day")).rows; } finally { db.close(); } };
    expect(await read()).toEqual([[1], [1.7]]);
    await expect(pushTable(path, "m", JSON.stringify([{ day: "2026-01-03", v: "high" }]), "json", "append")).rejects.toThrow("Column v is DOUBLE");
    await expect(pushTable(path, "m", JSON.stringify([{ day: "2026-01-03" }]), "json", "append")).rejects.toThrow("missing: v");
    await expect(pushTable(path, "m", JSON.stringify([{ day: "2026-01-03", v: 2, w: 3 }]), "json", "append")).rejects.toThrow("new: w");
    expect(await read()).toEqual([[1], [1.7]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NDJSON is read one row per line, never as a wrapper object", async () => {
  const dir = mkdtempSync(join(tmpdir(), "morph-ndjson-"));
  try {
    const path = join(dir, "data.duckdb");
    const one = await pushTable(path, "n", '{"rows": [1, 2], "a": 1}\n', "ndjson");
    expect(one.rows).toBe(1);
    expect(one.columns.map((column) => column.name)).toEqual(["rows", "a"]);
    // The same text as JSON takes the one array field as the rows, as before.
    await expect(pushTable(path, "j", '{"rows": [1, 2], "a": 1}', "json")).rejects.toThrow("object");
    expect((await pushTable(path, "n", '{"a": 1}\n{"a": 2}\n', "ndjson")).rows).toBe(2);
    await expect(pushTable(path, "n", '{"a": 1}\nnot json\n', "ndjson")).rejects.toThrow("Line 2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
