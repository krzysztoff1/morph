// Next month's file: its rows go into a table that is there, without the rows the table already has. Exports overlap by
// some days, so a row that is already there is skipped. Two equal rows can be two real payments (two coffees on one
// day), so equal rows are counted: a row that the file holds three times and the table twice is added once.
// A row that changed between two exports (a pending payment that is booked later with other text) is another row: it is
// added, and `within` says how many new rows fall on days that the table already covered, so the reader can look.
import { DuckDBInstance } from "@duckdb/node-api";
import { sameKind } from "./push";

export type Appended = { table: string; added: number; skipped: number; rows: number; within: { column: string; from: string; to: string; rows: number } | null };

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

// `file` is a DuckDB file that holds the new rows in the table `from`. `asText` reads the file again with these columns as
// text (a reference that is all digits this month but was text before), and gives the new DuckDB file; null when it cannot.
export const appendRows = async (path: string, table: string, file: string, from: string, asText: ((columns: string[]) => Promise<string>) | null = null): Promise<Appended> => {
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  const rows = async (sql: string) => (await connection.runAndReadAll(sql)).getRows() as any[][];
  const attach = (name: string) => connection.run(`ATTACH ${literal(name)} AS fresh (READ_ONLY)`);
  const typesOf = async (database: string, name: string) => new Map((await rows(`SELECT column_name, data_type FROM duckdb_columns() WHERE database_name = ${database} AND schema_name = 'main' AND table_name = ${literal(name)}`)).map(([column, type]) => [String(column), String(type)]));
  let open = false;
  try {
    const old = await typesOf("current_database()", table);
    if (!old.size) {
      const names = (await rows("SELECT table_name FROM duckdb_tables() WHERE database_name = current_database() AND NOT internal ORDER BY 1")).map(([name]) => String(name));
      throw new Error(`The board has no table ${table} to append to. Its tables: ${names.join(", ") || "none"}.`);
    }
    await attach(file);
    let added = await typesOf("'fresh'", from);
    const missing = [...old.keys()].filter((name) => !added.has(name));
    const extra = [...added.keys()].filter((name) => !old.has(name));
    if (missing.length || extra.length) throw new Error(`The file does not have the columns of ${table}${missing.length ? `; missing: ${missing.join(", ")}` : ""}${extra.length ? `; new: ${extra.join(", ")}` : ""}. Nothing was added.`);
    const target = `main.${quote(table)}`;
    const fresh = `fresh.main.${quote(from)}`;
    const empty = async (relation: string, column: string) => Number((await rows(`SELECT count(${quote(column)}) FROM ${relation}`))[0][0]) === 0;

    const numbersAsText = [];
    for (const [name, type] of added) if (/^VARCHAR/.test(old.get(name)!) && !/^VARCHAR/.test(type) && !(await empty(fresh, name)) && !(await empty(target, name))) numbersAsText.push(name);
    if (numbersAsText.length && asText) {
      await connection.run("DETACH fresh");
      await attach(await asText(numbersAsText));
      added = await typesOf("'fresh'", from);
    }
    // A column may widen within its kind (12 then 12.5). A column with no value yet takes the type of the first values.
    const wider: [string, string][] = [];
    for (const [name, type] of added) {
      const current = old.get(name)!;
      if (type === current || (await empty(fresh, name))) continue;
      if (await empty(target, name)) { wider.push([name, type]); continue; }
      if (!sameKind(current, type)) throw new Error(`Column ${name} is ${current.toLowerCase()} in the table, but ${type.toLowerCase()} in the file. Nothing was added.`);
      const common = String((await rows(`SELECT typeof(x) FROM (SELECT CAST(NULL AS ${current}) AS x UNION ALL SELECT CAST(NULL AS ${type})) LIMIT 1`))[0][0]);
      if (common !== current) wider.push([name, common]);
    }

    // The first column with days says how the file overlaps the table.
    const types = new Map([...old, ...wider]);
    const day = [...types].find(([, type]) => /^(DATE|TIMESTAMP)/.test(type))?.[0] ?? null;
    const [low, high] = day ? (await rows(`SELECT CAST(min(CAST(${quote(day)} AS DATE)) AS VARCHAR), CAST(max(CAST(${quote(day)} AS DATE)) AS VARCHAR) FROM ${target}`))[0] : [null, null];

    // All or nothing: the new types and the new rows land together.
    await connection.run("BEGIN");
    open = true;
    for (const [name, type] of wider) await connection.run(`ALTER TABLE ${target} ALTER ${quote(name)} TYPE ${type}`);
    const columns = [...old.keys()].map(quote);
    const cast = [...old.keys()].map((name) => `CAST(${quote(name)} AS ${types.get(name)}) AS ${quote(name)}`);
    // The nth of the equal rows in the file is new when the table holds fewer than n of them.
    await connection.run(`CREATE TEMP TABLE __append AS
      WITH file_rows AS (SELECT ${cast.join(", ")}, rowid AS __at FROM ${fresh}),
        numbered AS (SELECT *, row_number() OVER (PARTITION BY ${columns.join(", ")} ORDER BY __at) AS __nth FROM file_rows),
        there AS (SELECT ${columns.join(", ")}, count(*) AS __held FROM ${target} GROUP BY ALL)
      SELECT numbered.* FROM numbered LEFT JOIN there ON ${columns.map((name) => `numbered.${name} IS NOT DISTINCT FROM there.${name}`).join(" AND ")}
      WHERE __nth > coalesce(__held, 0)`);
    const [[all]] = await rows(`SELECT count(*) FROM ${fresh}`);
    const [[count]] = await rows("SELECT count(*) FROM __append");
    await connection.run(`INSERT INTO ${target} (${columns.join(", ")}) SELECT ${columns.join(", ")} FROM __append ORDER BY __at`);
    const inside = low === null || !day ? 0 : Number((await rows(`SELECT count(*) FROM __append WHERE CAST(${quote(day)} AS DATE) BETWEEN DATE ${literal(String(low))} AND DATE ${literal(String(high))}`))[0][0]);
    const [[total]] = await rows(`SELECT count(*) FROM ${target}`);
    await connection.run("DROP TABLE __append");
    await connection.run("COMMIT");
    open = false;
    await connection.run("DETACH fresh");
    await connection.run("CHECKPOINT");
    return { table, added: Number(count), skipped: Number(all) - Number(count), rows: Number(total), within: inside ? { column: day!, from: String(low), to: String(high), rows: inside } : null };
  } catch (error) {
    if (open) await connection.run("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.closeSync();
    instance.closeSync?.();
  }
};
