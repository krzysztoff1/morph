// Board views: named SQL that several saved queries share (clean names, a category for each merchant, the pay
// cycle of each row). A saved query reads one like a table: `select … from spend_base`. The data file is read-only,
// so a view is never written into it: every query of the board runs on its own connection, and the host creates
// the board's views there first, as temporary views, after the date range (so a view sees only the days in range).
// One file per board: boards/<id>/views.json. The host's own SQL macros (morph_num) come with them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { castExpression } from "./profile";

export type View = { name: string; sql: string; at: string };
export const VIEW_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_VIEWS = 24;

const pathOf = (dir: string, board: string) => join(dir, board, "views.json");
const cache = new Map<string, View[]>();

export const loadViews = (dir: string, board: string): View[] => {
  const path = pathOf(dir, board);
  if (cache.has(path)) return cache.get(path)!;
  let views: View[] = [];
  try {
    if (existsSync(path)) {
      const saved = JSON.parse(readFileSync(path, "utf8"));
      views = (Array.isArray(saved?.views) ? saved.views : []).filter((view: any) => view && VIEW_NAME.test(String(view.name)) && typeof view.sql === "string" && view.sql.trim()).map((view: any) => ({ name: String(view.name), sql: cleanSql(view.sql), at: String(view.at ?? "") }));
    }
  } catch { /* a broken file means no views, never a broken board */ }
  cache.set(path, views);
  return views;
};

export const saveViews = (dir: string, board: string, views: View[]) => {
  cache.set(pathOf(dir, board), views);
  mkdirSync(join(dir, board), { recursive: true });
  writeFileSync(pathOf(dir, board), JSON.stringify({ views }, null, 1));
};

export const forgetViews = (dir: string, board: string) => { cache.delete(pathOf(dir, board)); };

export const cleanSql = (sql: unknown) => String(sql ?? "").trim().replace(/;+\s*$/, "");

// A new view, or a new definition of one: it keeps its place, since a later view may read it.
export const putView = (views: View[], name: string, sql: string): View[] => {
  const view = { name, sql: cleanSql(sql), at: new Date().toISOString() };
  const index = views.findIndex((item) => item.name === name);
  if (index === -1 && views.length >= MAX_VIEWS) throw new Error(`A board holds at most ${MAX_VIEWS} views.`);
  return index === -1 ? [...views, view] : views.map((item, at) => (at === index ? view : item));
};

// The host's SQL macros, on every query of every board.
//   morph_num(x): a number written as text ('+100.40', '-1 299,00 zł', '1,299.00') as a DOUBLE, NULL when it is none.
export const MACROS = [
  `CREATE TEMP MACRO morph_num(x) AS (${castExpression("CAST(x AS VARCHAR)")})`,
];

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
// The statements a query of the board runs first: the macros, then the views in their order.
export const prelude = (views: View[]) => [...MACROS, ...views.map((view) => `CREATE TEMP VIEW ${quote(view.name)} AS ${view.sql}`)];

// The SQL of a query with the SQL of each board view it reads appended, so a check of the query also sees the
// tables and columns behind its views.
export const expandViews = (sql: string, views: { name: string; sql: string }[] = []) => {
  let text = sql;
  const seen = new Set<string>();
  for (let round = 0; round < 4; round += 1) {
    const found = views.filter((view) => !seen.has(view.name) && new RegExp(`(^|[^\\w"])"?${view.name}"?([^\\w"]|$)`, "i").test(text));
    if (!found.length) break;
    for (const view of found) { seen.add(view.name); text += `\n/* view ${view.name} */\n${view.sql}`; }
  }
  return text;
};

// The board views in the schema notes: each with its columns and rows, measured on the data.
export type ViewInfo = { name: string; sql: string; columns: { name: string; type: string }[]; rows: number | null; error?: string };
export const viewDocs = (views: ViewInfo[]) => views.length
  ? `\n\nBoard views (SQL saved with this board; read them like tables, e.g. \`SELECT … FROM ${views[0].name}\`; morph view list shows their SQL):\n${views.map((view) => view.error
    ? `  ${view.name}: BROKEN: ${view.error}`
    : `  ${view.name} (view, ${view.rows ?? "?"} rows): ${view.columns.map((column) => `${column.name} ${column.type.toLowerCase()}`).join(", ")}`).join("\n")}`
  : "";

type Db = { query(sql: string, maxRows?: number, before?: string[]): Promise<{ rows: unknown[][] }> };
export const describeViews = async (db: Db, views: View[]): Promise<ViewInfo[]> => {
  const out: ViewInfo[] = [];
  for (const [index, view] of views.entries()) {
    const before = prelude(views.slice(0, index + 1));
    try {
      const described = await db.query(`DESCRIBE ${quote(view.name)}`, 400, before);
      const [[count]] = (await db.query(`SELECT count(*) FROM ${quote(view.name)}`, 1, before)).rows;
      out.push({ name: view.name, sql: view.sql, columns: described.rows.map((row) => ({ name: String(row[0]), type: String(row[1]) })), rows: Number(count) });
    } catch (error) {
      out.push({ name: view.name, sql: view.sql, columns: [], rows: null, error: String((error as Error).message).split("\n")[0].slice(0, 240) });
    }
  }
  return out;
};
