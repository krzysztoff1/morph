// Rows that a client pushes (JSON or CSV) become one named table in a board's DuckDB file, so SQL,
// the date range and the checks work on them as on any other table. A table with the same name is
// replaced, or (mode "append") gets the new rows added, matched by column name.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

export const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
export const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_BYTES = 64 * 1024 * 1024;
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

// JSON may be an array of objects, an object with one array field ({"rows": [...]}), or JSON lines.
// NDJSON is always one row per line, with no guess about a wrapper object.
const lineRows = (text: string) => text.split("\n").filter((line) => line.trim()).map((line, index) => {
  try { return JSON.parse(line); } catch { throw new Error(`Line ${index + 1} is not JSON.`); }
});
const jsonRows = (text: string): unknown[] => {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) throw new Error("JSON rows must be an array of objects.");
  try {
    const value = JSON.parse(trimmed);
    if (Array.isArray(value)) return value;
    const arrays = Object.values(value ?? {}).filter(Array.isArray);
    if (arrays.length === 1) return arrays[0] as unknown[];
    return [value];
  } catch {
    return trimmed.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  }
};

// The kind of a DuckDB type. Appending may widen a column within its kind (integers and decimals count as one
// kind: numbers), never move it to another kind.
const kindOf = (type: string): string => {
  if (/^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|DECIMAL|FLOAT|DOUBLE|REAL)/.test(type)) return "number";
  if (/^(DATE|TIMESTAMP|TIME)/.test(type)) return "time";
  if (/^VARCHAR/.test(type)) return "text";
  if (/^BOOLEAN/.test(type)) return "bool";
  if (/\[\]$/.test(type)) return `list:${kindOf(type.slice(0, -2))}`;
  return type.replace(/\(.*$/, "");
};
export const sameKind = (a: string, b: string) => kindOf(a) === kindOf(b);

export type PushFormat = "json" | "ndjson" | "csv";
export const pushTable = async (path: string, table: string, text: string, format: PushFormat, mode: "replace" | "append" = "replace") => {
  if (!TABLE_NAME.test(table)) throw new Error("Table name: lower case letters, digits and _, starting with a letter or _.");
  if (text.length > MAX_BYTES) throw new Error(`At most ${MAX_BYTES / 1024 / 1024} MB per push.`);
  let file = `${path}.${table}.push.${format === "csv" ? "csv" : "json"}`;
  if (format !== "csv") {
    const rows = format === "ndjson" ? lineRows(text) : jsonRows(text);
    if (!rows.length) throw new Error("No rows.");
    if (!rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) throw new Error("Each row must be an object.");
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  } else {
    if (!text.trim()) throw new Error("No rows.");
    writeFileSync(file, text);
  }
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  try {
    const read = format === "csv" ? `read_csv_auto(${literal(file)}, sample_size = 50000)` : `read_json_auto(${literal(file)}, format = 'newline_delimited')`;
    // The rows land in a scratch table first: a push with a bad column name leaves the old table as it was.
    const scratch = `__push_${table}`;
    await connection.run(`CREATE OR REPLACE TABLE "${scratch}" AS SELECT * FROM ${read}`);
    const names = (await connection.runAndReadAll(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'main' AND table_name = ${literal(scratch)}`)).getRows().map(([name]) => String(name));
    const bad = names.find((name) => CONTROL.test(name) || !name.trim());
    if (bad !== undefined) {
      await connection.run(`DROP TABLE "${scratch}"`);
      throw new Error(`Column name ${JSON.stringify(bad)} holds a newline or another control character. Rename the column.`);
    }
    const exists = (await connection.runAndReadAll(`SELECT count(*) FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ${literal(table)}`)).getRows()[0][0];
    if (mode === "append" && Number(exists) > 0) {
      try {
        const types = async (name: string) => new Map((await connection.runAndReadAll(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' AND table_name = ${literal(name)}`)).getRows() as [string, string][]);
        const [old, added] = [await types(table), await types(scratch)];
        const missing = [...old.keys()].filter((name) => !added.has(name));
        const extra = [...added.keys()].filter((name) => !old.has(name));
        if (missing.length || extra.length) throw new Error(`The new rows do not have the table's columns${missing.length ? `; missing: ${missing.join(", ")}` : ""}${extra.length ? `; new: ${extra.join(", ")}` : ""}. Appending needs the same columns.`);
        // A wider type in the new rows widens the table's column first (1 then 1.7 keeps 1.7). Types of
        // different kinds (text into a number, a number into a date) are refused, never cast.
        for (const [name, type] of added) {
          const current = old.get(name)!;
          if (type === current || type === "NULL") continue;
          if (!sameKind(current, type)) throw new Error(`Column ${name} is ${current} in the table, but ${type} in the new rows. Appending would change the values, so the rows were not added.`);
          const wider = String((await connection.runAndReadAll(`SELECT typeof(x) FROM (SELECT CAST(NULL AS ${current}) AS x UNION ALL SELECT CAST(NULL AS ${type})) LIMIT 1`)).getRows()[0][0]);
          if (wider !== current) await connection.run(`ALTER TABLE "${table}" ALTER "${name.replace(/"/g, '""')}" TYPE ${wider}`);
        }
        await connection.run(`INSERT INTO "${table}" BY NAME SELECT * FROM "${scratch}"`);
      } finally {
        await connection.run(`DROP TABLE "${scratch}"`);
      }
    } else {
      await connection.run(`DROP TABLE IF EXISTS "${table}"`);
      await connection.run(`ALTER TABLE "${scratch}" RENAME TO "${table}"`);
    }
    await connection.run("CHECKPOINT");
    const count = await connection.runAndReadAll(`SELECT count(*) FROM "${table}"`);
    const columns = await connection.runAndReadAll(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' AND table_name = ${literal(table)} ORDER BY ordinal_position`);
    return { table, rows: Number(count.getRows()[0][0]), columns: (columns.getRows() as string[][]).map(([name, type]) => ({ name, type })) };
  } finally {
    connection.closeSync();
    instance.closeSync?.();
    if (existsSync(file)) rmSync(file, { force: true });
  }
};

// Whole tables of one DuckDB file into another, all or none.
export const copyTables = async (path: string, from: string, tables: string[]) => {
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  const name = (table: string) => `"${table.replace(/"/g, '""')}"`;
  try {
    await connection.run(`ATTACH ${literal(from)} AS other (READ_ONLY)`);
    await connection.run("BEGIN");
    for (const table of tables) await connection.run(`CREATE TABLE main.${name(table)} AS SELECT * FROM other.main.${name(table)}`);
    await connection.run("COMMIT");
    await connection.run("DETACH other");
    await connection.run("CHECKPOINT");
  } finally {
    connection.closeSync();
    instance.closeSync?.();
  }
};

// Writes to one source's file run one after another: two pushes (or a push and an upload) never race,
// and a read handle is opened only after the running write is done.
const writing = new Map<string, Promise<unknown>>();
export const writeLock = <T>(id: string, write: () => Promise<T>): Promise<T> => {
  const next = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(write);
  const tail = next.catch(() => {});
  writing.set(id, tail);
  tail.then(() => { if (writing.get(id) === tail) writing.delete(id); });
  return next;
};
// Waits until no write on this source runs, including one that starts while an earlier one ends.
export const writeDone = async (id: string) => {
  while (writing.has(id)) await writing.get(id);
};
