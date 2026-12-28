// Alerts tell the person when a board needs a look, with no model call. An alert is one read-only SELECT that
// gives one number, and a limit: Morph runs it each time the board's data changes and sends a notice when the
// number crosses the limit, once per crossing, and once more when it is back. Two things need no alert of their
// own: a recipe that starts to fail and a data check that a block did not have before (src/lint.ts).
// One file per board: boards/<id>/alerts.json. An alert runs no command and sends nothing off this computer.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanSql } from "./views";
import type { Finding } from "./lint";

export type Alert = {
  id: string; name: string; sql: string; when: "above" | "below"; limit: number; created: string;
  // "broken": the SQL no longer runs, or gives no number.
  state: "ok" | "crossed" | "broken"; value: number | null; error: string | null; checkedAt: string | null; since: string | null;
};
export type Notice = { title: string; text: string };
type Run = (sql: string) => Promise<{ columns: string[]; rows: unknown[][] }>;

const MAX_ALERTS = 40;
const pathOf = (dir: string, board: string) => join(dir, board, "alerts.json");

export const loadAlerts = (dir: string, board: string): Alert[] => {
  try {
    const path = pathOf(dir, board);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).alerts ?? []).filter((alert: any) => alert && typeof alert.sql === "string" && Number.isFinite(alert.limit)) : [];
  } catch { return []; }
};
export const saveAlerts = (dir: string, board: string, alerts: Alert[]) => {
  const path = pathOf(dir, board);
  mkdirSync(join(dir, board), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify({ alerts }, null, 1));
  renameSync(`${path}.tmp`, path);
};

export const makeAlert = (input: any, existing: Alert[]): Alert => {
  const name = String(input?.name ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 80);
  if (!name) throw new Error("An alert needs a name.");
  const when = input?.when;
  if (when !== "above" && when !== "below") throw new Error("An alert needs a limit: above or below a number.");
  const limit = typeof input.limit === "number" || (typeof input.limit === "string" && input.limit.trim()) ? Number(input.limit) : NaN;
  if (!Number.isFinite(limit)) throw new Error("The limit must be a number.");
  const sql = cleanSql(input?.sql);
  if (!sql) throw new Error("An alert needs its SQL: one SELECT that gives one number.");
  const id = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "alert";
  if (existing.length >= MAX_ALERTS && !existing.some((alert) => alert.id === id)) throw new Error(`A board has at most ${MAX_ALERTS} alerts.`);
  return { id, name, sql, when, limit, created: new Date().toISOString(), state: "ok", value: null, error: null, checkedAt: null, since: null };
};

const show = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

// The one number of an alert's query: the first column of its only row.
export const readValue = (result: { rows: unknown[][] }) => {
  if (result.rows.length !== 1) throw new Error(`The query gives ${result.rows.length} rows; an alert needs exactly one row with one number.`);
  const value = result.rows[0][0];
  // An empty total is no number: it must not pass as 0.
  const number = typeof value === "number" || typeof value === "bigint" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new Error("The query gives no number.");
  return number;
};

// One check of an alert: the alert with its new state, and a notice only when the state changed.
export const checkAlert = async (alert: Alert, run: Run): Promise<{ alert: Alert; notice: Notice | null }> => {
  const at = new Date().toISOString();
  let next: Alert;
  try {
    const value = readValue(await run(alert.sql));
    const crossed = alert.when === "above" ? value > alert.limit : value < alert.limit;
    next = { ...alert, state: crossed ? "crossed" : "ok", value, error: null, checkedAt: at };
  } catch (error) {
    next = { ...alert, state: "broken", error: String((error as Error).message).slice(0, 300), checkedAt: at };
  }
  if (next.state === alert.state) return { alert: next, notice: null };
  next.since = at;
  const limit = `${alert.when} ${show(alert.limit)}`;
  const text = next.state === "crossed" ? `${alert.name} is ${show(next.value!)}: ${limit}.`
    : next.state === "broken" ? `${alert.name} cannot be checked: ${next.error}`
    : alert.state === "broken" ? `${alert.name} can be checked again: it is ${show(next.value!)}.`
    : `${alert.name} is ${show(next.value!)}: no longer ${limit}.`;
  return { alert: next, notice: { title: "", text } };
};

// The data checks that a block has now and did not have before. A partial last month comes back each month by
// itself, so it is no news. A check is known by its block and kind: its text holds numbers that move.
export const newFindings = (before: Finding[], after: Finding[]) => {
  const known = new Set(before.map((item) => `${item.block}:${item.code}`));
  return after.filter((item, index) => item.code !== "partial" && !known.has(`${item.block}:${item.code}`) && after.findIndex((other) => other.block === item.block && other.code === item.code) === index);
};
