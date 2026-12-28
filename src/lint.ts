// A deterministic check of each block of a board: its SQL, its result rows and the facts the host measured in the
// data (src/profile.ts). No model and no domain knowledge: each rule is a pattern that gives a confident but wrong
// number. "fix" findings go back to the model in the same turn; "warn" findings mark the block and go to the audit.
import type { Cell } from "./document";
import type { Ranges, Trap } from "./profile";
import { oneLine } from "./engine/fence";
import { expandViews } from "./views";

export type Level = "fix" | "warn";
export type Finding = { block: string; query: string; level: Level; code: string; text: string };
// `undated`: per "table.column" with rows that have no date, how many rows the query returns when that table
// holds only those rows (probeUndated). 0 means the query leaves them out itself.
type Table = { sql: string; columns: string[]; rows: unknown[][]; undated?: Record<string, number>; truncated?: boolean };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The SQL with string literals and comments taken out and in lower case, so a pattern never matches inside text.
export const codeOf = (sql: string) => sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
const word = (column: string) => `(?:[\\w"]+\\.)?"?${escape(column.toLowerCase())}"?(?![\\w"])`;
const mentions = (code: string, column: string) => new RegExp(`(?<![\\w"])${word(column)}`).test(code);
// An aggregate applied straight to a column: sum(amount), sum(t."amount"), sum(DISTINCT amount).
const aggregateOf = (code: string, fn: string, column: string) => new RegExp(`\\b${fn}\\s*\\(\\s*(?:distinct\\s+)?${word(column)}\\s*\\)`).test(code);
const tablesIn = (code: string, tables: string[]) => tables.filter((table) => new RegExp(`(^|[^\\w])"?${escape(table.toLowerCase())}"?([^\\w]|$)`).test(code));
const readsOf = (cell: Cell) => [...new Set([...cell.source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)].map((match) => match[1]))];
// A query that is about one moment or one period: it groups by a time column or filters on one.
const DRAWS_TIME = /<(LineChart|AreaChart|BarChart|Calendar|Heatmap)\b|\bspark=/;
const TIME_WORDS = /\b(date_trunc|date_part|strftime|year|month|week|quarter|day|date|time|timestamp|created_at|period|max\s*\(\s*(?:[\w"]+\.)?"?\w*(date|month|time|day|_at)"?\s*\))\b/;

// Days in a bucket: the result rows hold periods as dates; their spacing gives the grain.
const DAY = 86400000;
const toDay = (value: unknown) => {
  const text = String(value ?? "");
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(text);
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3] ?? 1)) : null;
};
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
// The grain of a column of periods: the typical step between them, and every value at the start of such a period
// (months on the 1st, weeks on one weekday). Dates of single events that happen to be a month apart are no periods.
const grainOf = (days: number[]) => {
  const steps = days.slice(1).map((day, index) => Math.round((day - days[index]) / DAY)).filter((step) => step > 0);
  if (steps.length < 2) return null;
  const typical = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 2)];
  const dates = days.map((day) => new Date(day));
  const onFirst = dates.every((date) => date.getUTCDate() === 1);
  if (typical === 1) return "day";
  if (typical === 7) return new Set(dates.map((date) => date.getUTCDay())).size === 1 ? "week" : null;
  if (typical >= 28 && typical <= 31) return onFirst ? "month" : null;
  if (typical >= 89 && typical <= 92) return onFirst && dates.every((date) => date.getUTCMonth() % 3 === 0) ? "quarter" : null;
  if (typical >= 365 && typical <= 366) return onFirst && dates.every((date) => date.getUTCMonth() === 0) ? "year" : null;
  return null;
};
const endOf = (start: number, grain: string) => {
  const date = new Date(start);
  if (grain === "day") return start;
  if (grain === "week") return start + 6 * DAY;
  const months = grain === "month" ? 1 : grain === "quarter" ? 3 : 12;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1) - DAY;
};

// The partial buckets in a result: a first bucket that starts before the data does, or a last one that ends after it.
export const partialBuckets = (table: Table, range: { first: string; last: string; dayEnds?: string }) => {
  for (const [index, column] of table.columns.entries()) {
    const days = [...new Set(table.rows.map((row) => toDay(row[index])).filter((day): day is number => day !== null))].sort((a, b) => a - b);
    if (days.length < 3 || days.length < table.rows.length / 40) continue;
    const grain = grainOf(days);
    if (!grain) continue;
    const [first, last] = [toDay(range.first)!, toDay(range.last)!];
    const out: string[] = [];
    const head = days[0];
    const tail = days[days.length - 1];
    // A day is partial only when the profile saw it stop early; then the last bucket of that day is.
    if (grain === "day") {
      if (range.dayEnds && iso(tail) === range.dayEnds) return { column, grain, text: `the last day (${range.dayEnds}) stops early in the day, so it holds only part of a day` };
      continue;
    }
    const slack = grain === "week" ? 0 : 3 * DAY;
    if (head < first - slack && head + 7 * DAY > first - 32 * DAY) out.push(`the first ${grain} (${iso(head)}) starts before the data does (${range.first}), so it holds only ${Math.round((endOf(head, grain) - first) / DAY) + 1} of its ${Math.round((endOf(head, grain) - head) / DAY) + 1} days`);
    if (endOf(tail, grain) > last + slack && tail <= last) out.push(`the last ${grain} (${iso(tail)}) runs past the end of the data (${range.last}), so it holds only ${Math.round((last - tail) / DAY) + 1} of its ${Math.round((endOf(tail, grain) - tail) / DAY) + 1} days`);
    if (out.length) return { column, grain, text: out.join("; ") };
  }
  return null;
};

// Rows with no date that the query itself leaves out are no gap between this view and its own totals. The rows the
// query really returns say it best (a probe on the data); without one, its WHERE clause: the date IS NOT NULL, or
// the value that marks exactly those rows (typ = 'Blokada') filtered out.
const leavesOutUndated = (table: Table, trap: Trap) => {
  const probed = table.undated?.[`${trap.table}.${trap.column}`];
  if (probed !== undefined) return probed === 0;
  const sql = table.sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").toLowerCase();
  if (new RegExp(`${word(trap.column)}\\s+is\\s+not\\s+null`).test(sql)) return true;
  const [, column, value] = trap.note.match(/exactly the rows with (\w+) = '((?:[^']|'')*)'/) ?? [];
  if (!column) return false;
  const literal = `'${escape(value.toLowerCase())}'`;
  return new RegExp(`${word(column)}\\s*(<>|!=)\\s*${literal}|${word(column)}\\s+not\\s+in\\s*\\([^)]*${literal}`).test(sql);
};

// For each "rows with no date" fact of the tables a query reads: how many rows the query returns when the table holds
// only the rows with no date. `run` runs the query with statements of its own first (temporary views of the same
// name, which hide the table); every board's file is data.duckdb, so its catalog is "data".
export const probeUndated = async (sql: string, traps: Trap[], tableNames: string[], run: (sql: string, views: string[]) => Promise<{ rows: unknown[][] }>, boardViews: { name: string; sql: string }[] = []) => {
  const code = codeOf(expandViews(sql, boardViews));
  const used = tablesIn(code, tableNames);
  const found: Record<string, number> = {};
  const quote = (text: string) => `"${text.replace(/"/g, '""')}"`;
  for (const trap of traps.filter((item) => item.kind === "undated" && used.includes(item.table) && mentions(code, item.column))) {
    try {
      const result = await run(sql, [`CREATE TEMP VIEW ${quote(trap.table)} AS SELECT * FROM "data".main.${quote(trap.table)} WHERE ${quote(trap.column)} IS NULL`]);
      found[`${trap.table}.${trap.column}`] = result.rows.length;
    } catch { /* no probe: the check falls back to the SQL */ }
  }
  return Object.keys(found).length ? found : undefined;
};

// `views`: the board's views; a query that reads one is checked with the SQL behind it.
export type LintInput = { cells: Cell[]; tables: Map<string, Table>; traps: Trap[]; tableNames: string[]; ranges?: Ranges; only?: string[]; views?: { name: string; sql: string }[] };

export const lintBoard = ({ cells, tables, traps, tableNames, ranges = {}, only, views = [] }: LintInput): Finding[] => {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    if (only && !only.includes(cell.name)) continue;
    const source = cell.source;
    for (const name of readsOf(cell)) {
      const saved = tables.get(name);
      if (!saved) continue;
      const table = { ...saved, sql: expandViews(saved.sql, views) };
      const code = codeOf(table.sql);
      const used = tablesIn(code, tableNames);
      const facts = traps.filter((trap) => used.includes(trap.table));
      const add = (level: Level, kind: string, text: string) => {
        const key = `${cell.name}:${kind}:${text}`;
        if (seen.has(key)) return;
        seen.add(key);
        findings.push({ block: cell.name, query: name, level, code: kind, text });
      };
      if (table.truncated) add("warn", "cut", `${name} stops at the row limit (${table.rows.length} rows), so a total or a ranking made from these rows is not complete: aggregate in the SQL`);
      const groupsByTime = TIME_WORDS.test(code.replace(/^[\s\S]*?\bfrom\b/, " "));

      for (const trap of facts) {
        const column = trap.column;
        if (!mentions(code, column)) {
          // Rows that usually do not count, and the query never looks at the column that marks them.
          if (trap.kind === "exclude" && /\b(count|sum|avg)\s*\(/.test(code)) add("warn", "exclude", `${name} counts every row of ${trap.table}, also those with ${column} = ${(trap.values ?? []).slice(0, 3).map((value) => (value === "true" || value === "false" ? value : `'${value}'`)).join(" or ")}: it never reads ${column}`);
          continue;
        }
        if (trap.kind === "level" && trap.role === "unit_price" && aggregateOf(code, "sum", column)) add("fix", "unit_price", `${name} sums ${column}, a price per unit: revenue is the sum of quantity times price`);
        else if (trap.kind === "level" && (trap.role === "measurement" || trap.role === "ratio") && aggregateOf(code, "sum", column)) add("fix", "level_sum", `${name} sums ${column}, ${trap.role === "ratio" ? "a ratio or an average" : "a measurement"}: a sum of it means nothing; use the mean, min or max${trap.role === "ratio" ? ", or recompute it from its counts" : ""}`);
        else if (trap.kind === "level" && trap.role === "snapshot" && aggregateOf(code, "sum", column) && !groupsByTime) add("fix", "level_sum", `${name} sums ${column}, a level (a snapshot), over every period at once: add it across things on one date only, or take the last value per period`);
        if (trap.kind === "level" && trap.role === "ratio" && aggregateOf(code, "avg", column)) add("warn", "mean_of_ratios", `${name} averages ${column}, which is already a ratio or an average: every row weighs the same, however large its base`);
        if (trap.kind === "signed" && /\b(avg|median|mean)\s*\(/.test(code) && !/[<>]=?\s*0\b|\babs\s*\(|\bcase\b|\bgreatest\s*\(|\bleast\s*\(/.test(code)) add("fix", "signed_mean", `${name} takes a mean over ${column}, which holds money in and money out: the mean mixes both signs`);
        if (trap.kind === "variants" && new RegExp(`group\\s+by[\\s\\S]*${word(column)}`).test(code) && !new RegExp(`(lower|trim|upper|initcap)\\s*\\(\\s*(?:(lower|trim|upper)\\s*\\(\\s*)?${word(column)}`).test(code)) add("fix", "variants", `${name} groups by ${column} as written, so one label spelled two ways makes two groups: group by lower(trim(${column}))`);
        if (trap.kind === "duplicate" && /\bcount\s*\(\s*\*\s*\)/.test(code) && !/\bdistinct\b/.test(code)) add("warn", "duplicates", `${name} counts rows of ${trap.table}, which holds exact copies of rows (${trap.note.split(" rows")[0]})`);
        if (trap.kind === "text_number" && trap.cast && /mixed|decimal comma/.test(trap.note) && !table.sql.includes(",[0-9]{1,2}$") && !/\bmorph_num\s*\(/i.test(table.sql)) add("warn", "text_cast", `${name} reads ${column} with its own cast, while the values mix decimal commas and dots: rows can turn into NULL; use morph_num(${column})`);
        if (trap.kind === "undated" && groupsByTime && !leavesOutUndated(table, trap) && new RegExp(`(date_trunc|strftime|date_part|cast|::)[^)]*${word(column)}|${word(column)}\\s*(::|as\\s+date)|group\\s+by[\\s\\S]*${word(column)}`).test(code)) add("warn", "undated", `${name} draws ${column} over time, and ${trap.note.split(".")[0].toLowerCase()}: they are missing from this view but count in totals`);
      }

      // Amounts of several currencies added up, when the query never looks at the currency.
      for (const trap of facts.filter((item) => item.kind === "currency" && / currencies \(/.test(item.note))) {
        if (/\b(sum|avg|median)\s*\(/.test(code) && !mentions(code, trap.column)) add("fix", "currencies", `${name} adds amounts of ${trap.note.split(":")[0]} and never reads ${trap.column}: split by currency or keep one`);
      }
      // A mean of per-row ratios.
      if (/\bavg\s*\(\s*[^()]*?(\([^()]*\)[^()]*?)*\/(?!\s*\d)/.test(code)) add("warn", "mean_of_ratios", `${name} averages a ratio computed per row: small rows weigh as much as large ones; sum the parts first, then divide`);
      // Top N chosen inside each period: lines that come and go.
      if (/\b(row_number|rank|dense_rank)\s*\(\s*\)\s*over\s*\(\s*partition\s+by\s+[^)]*\b(date|day|week|month|year|round|lap|period|quarter|season|time)\w*/.test(code) && /[<]=?\s*\d+/.test(code)) add("fix", "top_per_period", `${name} picks its top rows inside each period, so the set changes from period to period and lines break: choose the top over the whole period first`);
      // Totals by weekday or hour: unequal counts of each day decide the ranking.
      if (/\b(dayofweek|dayname|isodow|dow|weekday|hour)\b|strftime\s*\([^)]*'%[aawuh]/.test(code) && /\b(count|sum)\s*\(/.test(code) && !/count\s*\(\s*distinct[^)]*(date|day|cast)/.test(code) && !/\/|\bavg\s*\(/.test(code) && !/per day|a day|average|avg/i.test(source)) add("warn", "per_weekday", `${name} totals by weekday or hour without dividing by the number of such days, so a weekday that occurs more often looks busier`);
      // A partial first or last bucket, when the block does not say so.
      for (const used of tablesIn(code, tableNames)) {
        const ranged = Object.entries(ranges).filter(([key]) => key.startsWith(`${used}.`) && mentions(code, key.slice(used.length + 1)));
        for (const [key, range] of ranged.slice(0, 1)) {
          const dayEnds = traps.find((trap) => trap.kind === "partial" && `${trap.table}.${trap.column}` === key)?.dayEnds;
          const found = partialBuckets(table, { ...range, dayEnds });
          // Only a block that draws periods: a chart over time, a calendar or a spark line.
          if (found && DRAWS_TIME.test(source) && !/partial|so far|to date|incomplete|slice\(\s*1\s*,\s*-1\s*\)|slice\(\s*0\s*,\s*-1\s*\)/i.test(source)) add("warn", "partial", `${name}: ${found.text}`);
        }
      }
    }
  }
  return findings;
};

// The findings as a model reads them, one line each.
export const lintText = (findings: Finding[]) => findings.map((item) => `- block ${item.block}: ${item.text}.`).join("\n");

// What the host measured in the data, for the check of the blocks a turn writes.
export type Facts = Omit<LintInput, "cells" | "tables" | "only">;
// The cells a turn added or changed.
export const touchedCells = (before: Cell[], after: Cell[]) => after.filter((cell) => before.find((item) => item.name === cell.name)?.source !== cell.source).map((cell) => cell.name);
// The findings of the check, as the model reads them, with a request to fix only those blocks.
export const checkMessage = (fix: Finding[]) => `The host checked the blocks you wrote against the data, and these numbers mislead:\n${lintText(fix.map((item) => ({ ...item, block: oneLine(item.block), text: oneLine(item.text) })))}\n\nFix only these blocks with patch directives: change the SQL (run a new query under a new name if needed) and the cell. Keep every other block as it is. Do not ask questions now.`;
