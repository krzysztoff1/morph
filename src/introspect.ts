// Reads any DuckDB database and writes the schema notes that the model gets. Nothing here knows
// the domain: tables, columns, types, row counts, value ranges and example values come from the
// data, and comments (COMMENT ON TABLE / COLUMN) come from the database itself.
import type { Database } from "./db";
import { notesFor, profile, type Ranges, type Trap } from "./profile";

// Bump when the notes change, so a cached schema from an older version is written again.
export const SCHEMA_VERSION = 6;

// fields: the column names and a coarse type, no values, so the picker can show what is being read.
export type FieldKind = "number" | "text" | "date" | "bool" | "other";
export type Schema = { docs: string; traps: Trap[]; ranges?: Ranges; complete?: boolean; tables: { name: string; rows: number; columns: number; fields: { name: string; kind: FieldKind }[] }[] };

const kindOf = (type: string): FieldKind =>
  /\[\]|STRUCT|MAP|UNION|BLOB|JSON/.test(type) ? "other"
  : /DATE|TIME|INTERVAL/.test(type) ? "date"
  : /BOOL/.test(type) ? "bool"
  : /INT|DECIMAL|DOUBLE|FLOAT|REAL|NUMERIC|HUGEINT/.test(type) ? "number"
  : /VARCHAR|ENUM|UUID|TEXT|STRING|CHAR/.test(type) ? "text"
  : "other";

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const short = (value: unknown) => {
  const text = value !== null && typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > 28 ? `${text.slice(0, 27)}…` : text;
};

export const introspect = async (db: Database): Promise<Schema> => {
  const tables = (await db.query(
    "SELECT table_name, comment FROM duckdb_tables() WHERE NOT internal AND schema_name = 'main' UNION ALL " +
      "SELECT view_name, comment FROM duckdb_views() WHERE NOT internal AND schema_name = 'main' ORDER BY 1",
  )).rows as [string, string | null][];
  const comments = new Map(
    ((await db.query("SELECT table_name, column_name, comment FROM duckdb_columns() WHERE comment IS NOT NULL")).rows as string[][]).map(
      ([table, column, comment]) => [`${table}.${column}`, comment],
    ),
  );

  const { traps, complete, ranges } = await profile(db);
  const warnings = notesFor(traps);
  const parts: string[] = [];
  const summary: Schema["tables"] = [];
  for (const [table, comment] of tables) {
    const stats = (await db.query(`SUMMARIZE ${quote(table)}`)).rows as unknown[][];
    const rows = Number(stats[0]?.[10] ?? 0);
    const lines: string[] = [];
    const fields: Schema["tables"][number]["fields"] = [];
    for (const [name, type, min, max, distinct, , , , , , , nulls] of stats as any[]) {
      const kind = String(type);
      fields.push({ name: String(name), kind: kindOf(kind.toUpperCase()) });
      const notes: string[] = [];
      // A struct or a list whose type names a varchar field is not text itself.
      const textual = /^(VARCHAR|ENUM)/i.test(kind);
      if (textual && Number(distinct) <= 14 && rows > 0) {
        const values = (await db.query(
          `SELECT ${quote(name)} AS v FROM ${quote(table)} WHERE ${quote(name)} IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 14`,
        )).rows.map((row) => `'${short(row[0])}'`);
        notes.push(`values: ${values.join(", ")}`);
      } else if (textual) {
        notes.push(`e.g. '${short(min)}', '${short(max)}'`);
      } else if (!/BOOLEAN|\[\]|STRUCT|MAP|BLOB/.test(kind) && min !== null) {
        notes.push(`${short(min)} … ${short(max)}`);
      }
      if (Number(nulls) >= 50) notes.push(`${Math.round(Number(nulls))}% null`);
      const hint = comments.get(`${table}.${name}`);
      lines.push(`  ${name} ${kind.toLowerCase()}${notes.length ? ` (${notes.join("; ")})` : ""}${hint ? ` — ${hint}` : ""}`);
      for (const warning of warnings.get(`${table}.${name}`) ?? []) lines.push(`    ⚠ ${name}: ${warning}`);
    }
    parts.push(`${table} — ${rows.toLocaleString("en-US")} rows${comment ? `. ${comment}` : ""}\n${lines.join("\n")}`);
    summary.push({ name: table, rows, columns: lines.length, fields });
  }
  return { docs: parts.join("\n\n"), traps, ranges, complete, tables: summary };
};
