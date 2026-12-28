// Brings a data source into a board's DuckDB file: CSV, TSV, JSON, Parquet, SQLite, another DuckDB file or a
// Postgres URL. Its tables are added to the board (a table with the same name is replaced); the board's
// other tables stay. After the import, Morph only reads the DuckDB file.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const ident = (value: string) => `"${value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "data"}"`;

// DuckDB reads CSV only as UTF-8. Bank and Excel exports are often Windows-1250 (Polish, Czech) or
// Windows-1252 (Western). Bun has no 1250 decoder, so its upper half is here.
const CP1250 =
  "€\ufffd‚\ufffd„…†‡\ufffd‰Š‹ŚŤŽŹ\ufffd‘’“”•–—\ufffd™š›śťžź\u00a0ˇ˘Ł¤Ą¦§¨©Ş«¬\u00ad®Ż°±˛ł´µ¶·¸ąş»Ľ˝ľż" +
  "ŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙";
const decode1250 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += byte < 0x80 ? String.fromCharCode(byte) : CP1250[byte - 0x80];
  return text;
};
const central = /[ąćęłńśźżčďěňřšťůžĄĆĘŁŃŚŹŻČĎĚŇŘŠŤŮŽ]/g;
const western = /[àâæçèéêëîïôœùûüÿäößñáíóúãõÀÂÆÇÈÉÊËÎÏÔŒÙÛÜŸÄÖÑÁÍÓÚÃÕ]/g;

// Returns the path of a UTF-8 copy when the file is in another encoding, or null when it is UTF-8.
const toUtf8 = (input: string, output: string) => {
  const bytes = readFileSync(input);
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return null;
  } catch {}
  const cp1250 = decode1250(bytes);
  const cp1252 = new TextDecoder("windows-1252").decode(bytes);
  const text = (cp1250.match(central)?.length ?? 0) >= (cp1252.match(western)?.length ?? 0) ? cp1250 : cp1252;
  const path = `${output}.utf8.csv`;
  writeFileSync(path, text);
  return path;
};

export const POSTGRES = /^postgres(ql)?:\/\//i;
// A database URL as it may be shown and saved: the server and the database, never the user or the password.
export const safeUrl = (url: string) => { try { const parsed = new URL(url); return `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname}`; } catch { return "a Postgres database"; } };
// An error of the driver can quote the whole URL.
export const withoutUrl = (message: string, url: string) => {
  let password = "";
  try { password = new URL(url).password; } catch { /* no URL to take apart */ }
  let text = message.split(url).join(safeUrl(url));
  for (const secret of new Set([password, (() => { try { return decodeURIComponent(password); } catch { return password; } })()])) if (secret) text = text.split(secret).join("***");
  return text;
};

// `only`: one table of a database ("orders" or "sales.orders"); without it, all of them.
export const importFile = async (input: string, output: string, name?: string, only?: string): Promise<string[]> => {
  const made: string[] = [];
  const instance = await DuckDBInstance.create(output);
  const connection = await instance.connect();
  try {
    const kind = POSTGRES.test(input) ? "postgres" : extname(input).toLowerCase();
    const table = ident(name ?? basename(input, extname(input)));
    const database = kind === "postgres" || [".sqlite", ".sqlite3", ".db", ".duckdb"].includes(kind);
    if (database) {
      const type = kind === "postgres" ? "postgres" : kind === ".duckdb" ? "duckdb" : "sqlite";
      if (type !== "duckdb") await connection.run(`INSTALL ${type}; LOAD ${type};`);
      await connection.run(`ATTACH ${literal(input)} AS src (${type === "duckdb" ? "" : `TYPE ${type}, `}READ_ONLY)`);
      const tables = await connection.runAndReadAll("SELECT schema_name, table_name FROM duckdb_tables() WHERE database_name = 'src' AND NOT internal");
      const chosen = (tables.getRows() as string[][]).filter(([schema, name]) => !only || only === name || only === `${schema}.${name}`);
      if (!chosen.length) throw new Error(only ? `The database has no table ${only}.` : "The database has no tables.");
      for (const [schema, name] of chosen) {
        await connection.run(`CREATE OR REPLACE TABLE ${ident(name)} AS SELECT * FROM src."${schema.replace(/"/g, '""')}"."${name.replace(/"/g, '""')}"`);
        made.push(ident(name).slice(1, -1));
      }
      await connection.run("DETACH src");
    } else if ([".parquet", ".pq"].includes(kind)) {
      await connection.run(`CREATE OR REPLACE TABLE ${table} AS SELECT * FROM read_parquet(${literal(input)})`);
    } else if ([".json", ".jsonl", ".ndjson"].includes(kind)) {
      await connection.run(`CREATE OR REPLACE TABLE ${table} AS SELECT * FROM read_json_auto(${literal(input)})`);
    } else {
      const converted = toUtf8(input, output);
      try {
        await connection.run(`CREATE OR REPLACE TABLE ${table} AS SELECT * FROM read_csv_auto(${literal(converted ?? input)}, sample_size = 50000, normalize_names = true)`);
      } finally {
        if (converted) rmSync(converted, { force: true });
      }
    }
    if (!database) made.push(table.slice(1, -1));
    await connection.run("CHECKPOINT");
    return made;
  } finally {
    connection.closeSync();
    instance.closeSync?.();
  }
};
