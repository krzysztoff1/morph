// A second look at a finished board: for each block, does its query measure what its title says? The model
// reads the block's title, its cell, the SQL and first rows of each query it reads, and the traps that the
// host found in those tables. It answers with a verdict and one plain sentence that says what is measured.
import { json } from "./engine";
import type { Session } from "./agent";
import type { Ranges, Trap } from "./profile";
import { lintBoard, type Finding } from "./lint";
import { QUESTION_RULES, QUESTION_SCHEMA, toQuestion, type Question } from "./questions";

// ---------- the model call ----------
// One structured call: system text, user text and a JSON schema in, parsed JSON out. Nothing else in Morph
// needs to know which engine answers it.
export type JsonCall = { system: string; user: string; schema: object; name: string; maxTokens?: number; effort?: string };
export const callJson = <T = any>({ maxTokens = 6000, effort = "low", ...call }: JsonCall): Promise<T> => json({ ...call, maxTokens, effort });

// ---------- the audit ----------
export type Verdict = "ok" | "warn" | "wrong";
export type Alternative = { label: string; base: string; sql: string; query: string };
// The same number under two definitions, so a reader sees how much the choice matters.
// `rows` is a hash of the base rows it was measured on: when they change, the gap no longer holds.
export type Gap = { query: string; column: string; base: { label: string; value: number }; alt: { label: string; value: number }; differs: boolean; rows: string };
export type BlockAudit = {
  verdict: Verdict; definition: string; problem: string; fix: string;
  numbers: { label: string; definition: string }[];
  alternative: Alternative | null;
  gap?: Gap | null;
  // What the host's own check found in the block (no model), and a question for the person when the block's number
  // depends on a fact only they know.
  lint?: Finding[];
  question?: Question | null;
  // The cell source that was audited: a block whose cell changed is audited again.
  hash: string;
};
// `gen` orders audits: an audit that started earlier never replaces one that started later.
export type Audit = { at: string; gen?: number; blocks: Record<string, BlockAudit> };
// What the host knows about a block that the server does not: what the person sees on it.
export type BlockView = { name: string; title: string; subtitle: string; numbers: string[] };

const SYSTEM = `You check a dashboard that another model wrote from a database. For each block you get its title, the program cell that draws it, and the SQL, columns, row count and first rows of each query it reads. You also get notes on traps that the host found in the data, and rules that the person set for this data.

For each block, answer one question: does what the query measures match what the title and subtitle say? Be concrete and strict; check the SQL, not the intent.

Catch these, among others:
- a setting or switch counted as use (a flag that is on by default, "enabled" is not "used");
- a list price summed as revenue when a discounted or paid price exists;
- "rate", "share" or "%" in the title while the value is a count, or a count while the title says rate;
- numeric IDs shown as labels where a name exists;
- a filter or join that drops most rows without saying so in the title or subtitle;
- an event name trusted as a fact when the notes say it fires more than once;
- a backfilled timestamp used as a timeline; rows copied from a template counted as activity;
- two blocks that show the same percentage on different bases (of profiles here, of users there);
- rows counted where the title names things: checkout rows for "pending payments", line items for "orders", events for "users";
- "active", "paid", "signed in" or "current" with no time window or with a filter that does not match (ever signed in, a free plan as paid);
- a partial first or last period shown as a drop or a rise, a "vs last period" on unequal periods;
- a mean of a skewed measure as "typical", a mean over survivors only (finishers, current customers), a rate from a handful of cases;
- a top N chosen inside each period, so lines come and go;
- a title or subtitle that names the picked entity while the data is not filtered to it;
- test, demo, staff, cancelled or internal rows counted with real ones;
- a claim the numbers do not support: a lead under 2%, a race that is already over, a year that the data covers only in part.
The host's own check ("host checks" under a block) found facts with no model: treat each as true, and give a block with a host check that is not resolved at least warn.
The block named "board", if present, is the board's note and title: check its claim like any block.

verdict: ok when the title is a fair name for what is measured. warn when it is defensible but a reader could be misled (missing basis, unstated filter, a trap note applies but the effect is small). wrong when the number answers a different question than the title says.
definition: one plain sentence, no SQL and no words about queries, cells or "supplied data", that says exactly what is measured, with its basis and filters, e.g. "Sum of list price of paid orders, discounts not applied". Write it for every block, also ok ones. At most 20 words.
problem: for warn or wrong, one sentence on what misleads; empty for ok.
fix: for warn or wrong, one sentence on what the block should measure or say instead; empty for ok.
numbers: for a block of key numbers, one entry per number shown, with its label as given and its own definition; empty otherwise.
alternative: only for a money, count or rate block where a second plausible definition exists (list vs paid price, all rows vs rows that pass a trap note): the name of the query it replaces, base: a short label of the definition the block uses now ("list price"), label: a short label of the other definition ("paid price"), and sql: one DuckDB SELECT that returns the same columns as that query under the other definition. null otherwise. When a rule of the person sets the definition, the block must follow it: a block that does not is wrong.
question: only for a warn block whose number depends on a fact of the data that the person knows and the data does not show (what counts as a sale, whether a transfer is the person's own money, what "active" means), a question for the person; null otherwise, and null when a rule already settles it. When you give an alternative, options[0] is the definition the block uses now and options[1] the alternative. ${QUESTION_RULES}
Answer for every block you are given, with its name. English.`;

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["blocks"],
  properties: {
    blocks: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["name", "verdict", "definition", "problem", "fix", "numbers", "alternative", "question"],
        properties: {
          name: { type: "string" },
          verdict: { type: "string", enum: ["ok", "warn", "wrong"] },
          definition: { type: "string" },
          problem: { type: "string" },
          fix: { type: "string" },
          numbers: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "definition"], properties: { label: { type: "string" }, definition: { type: "string" } } } },
          question: { anyOf: [{ type: "null" }, QUESTION_SCHEMA] },
          alternative: {
            anyOf: [
              { type: "null" },
              { type: "object", additionalProperties: false, required: ["query", "base", "label", "sql"], properties: { query: { type: "string" }, base: { type: "string" }, label: { type: "string" }, sql: { type: "string" } } },
            ],
          },
        },
      },
    },
  },
};

const FIRST_ROWS = 5;
const cut = (value: unknown, length = 60) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text && text.length > length ? `${text.slice(0, length - 1)}…` : text;
};
export const hashOf = (text: string) => Bun.hash(text).toString(36);
// The tables a query reads: every known table name that appears in its SQL as a word.
export const tablesIn = (sql: string, tables: string[]) => tables.filter((table) => new RegExp(`(^|[^\\w])"?${table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"?([^\\w]|$)`, "i").test(sql));

export const auditInput = (session: Session, views: BlockView[], traps: Trap[], tables: string[], rules: string[], findings: Finding[] = []) => {
  const parts: string[] = [];
  const notes = new Set<string>();
  for (const view of views) {
    const cell = session.cells.find((item) => item.name === view.name);
    if (!cell) continue;
    const reads = [...new Set([...cell.source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)].map((match) => match[1]))].filter((name) => session.tables.has(name));
    const queries = reads.map((name) => {
      const table = session.tables.get(name)!;
      for (const used of tablesIn(table.sql, tables)) for (const trap of traps) if (trap.table === used) notes.add(`${trap.table}.${trap.column}: ${trap.note}`);
      const rows = table.rows.slice(0, FIRST_ROWS).map((row) => row.map((value) => cut(value)).join(" | "));
      return `  query ${name} ("${table.title}"), ${table.rows.length} rows\n  SQL: ${table.sql.trim()}\n  columns: ${table.columns.join(", ")}\n  first rows:\n${rows.map((row) => `    ${row}`).join("\n") || "    (none)"}`;
    });
    parts.push([
      `## block ${view.name}`,
      `title: ${view.title || "(none)"}`,
      view.subtitle ? `subtitle: ${view.subtitle}` : "",
      view.numbers.length ? `numbers shown: ${view.numbers.join("; ")}` : "",
      `cell:\n${cell.source.trim().slice(0, 2400)}`,
      findings.some((item) => item.block === view.name) ? `host checks:\n${findings.filter((item) => item.block === view.name).map((item) => `  - ${item.text}`).join("\n")}` : "",
      queries.length ? queries.join("\n\n") : "  (reads no query)",
    ].filter(Boolean).join("\n"));
  }
  const header = [
    notes.size ? `Trap notes for the tables these blocks read:\n${[...notes].map((note) => `- ${note}`).join("\n")}` : "Trap notes: none for these tables.",
    rules.length ? `Rules the person set for this data (they win over your own view):\n${rules.map((rule) => `- ${rule}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  return `${header}\n\n${parts.join("\n\n")}`;
};

const clean = (text: unknown, length = 240) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, length);
// Applies the model's answer: only blocks that were asked about, each with the hash of the cell it read.
export const applyAudit = (answer: any, session: Session, views: BlockView[], findings: Finding[] = []): Record<string, BlockAudit> => {
  const asked = new Set(views.map((view) => view.name));
  const out: Record<string, BlockAudit> = {};
  for (const item of Array.isArray(answer?.blocks) ? answer.blocks : []) {
    const name = String(item?.name ?? "");
    const cell = session.cells.find((entry) => entry.name === name);
    if (!asked.has(name) || !cell) continue;
    const lint = findings.filter((entry) => entry.block === name);
    // A host check that still holds keeps the block from "ok": the model may not wave a measured fact away.
    const said: Verdict = ["ok", "warn", "wrong"].includes(item.verdict) ? item.verdict : "ok";
    const verdict: Verdict = said === "ok" && lint.length ? "warn" : said;
    const alternative = item.alternative && session.tables.has(String(item.alternative.query)) && /^\s*(select|with)\b/i.test(String(item.alternative.sql))
      ? { query: String(item.alternative.query), base: clean(item.alternative.base, 60), label: clean(item.alternative.label, 60), sql: String(item.alternative.sql).slice(0, 4000) } : null;
    out[name] = {
      verdict, definition: clean(item.definition), problem: verdict === "ok" ? "" : clean(item.problem) || clean(lint[0]?.text), fix: verdict === "ok" ? "" : clean(item.fix),
      lint, question: verdict === "ok" ? null : (() => { const question = item.question ? toQuestion(item.question, "after") : null; return question ? { ...question, block: name } : null; })(),
      numbers: (Array.isArray(item.numbers) ? item.numbers : []).slice(0, 16).map((entry: any) => ({ label: clean(entry?.label, 80), definition: clean(entry?.definition) })),
      alternative, hash: hashOf(cell.source),
    };
  }
  return out;
};

// The audit of the blocks whose cell changed since the last audit (or all, when `fresh`). Earlier entries for
// cells that did not change are kept; entries for cells that are gone are dropped. The model reads a snapshot of
// the cells and results taken before the call; an entry whose cell changed while the model read it is dropped,
// so it is audited again next time instead of keeping an old verdict under a new cell.
export const auditBoard = async (session: Session & { audit?: Audit; auditGen?: number }, views: BlockView[], traps: Trap[], tables: string[], rules: string[], fresh = false, call = callJson, run?: Run, ranges: Ranges = {}, extra: Finding[] = []): Promise<Audit> => {
  const gen = (session.auditGen = Math.max(session.auditGen ?? 0, session.audit?.gen ?? 0) + 1);
  const snapshot: Session = { ...session, cells: [...session.cells], tables: new Map(session.tables) };
  const hashIn = (cells: Session["cells"], name: string) => { const cell = cells.find((item) => item.name === name); return cell ? hashOf(cell.source) : null; };
  const before = session.audit?.blocks ?? {};
  const todo = views.filter((view) => hashIn(snapshot.cells, view.name) && (fresh || before[view.name]?.hash !== hashIn(snapshot.cells, view.name)));
  let found: Record<string, BlockAudit> = {};
  const findings = todo.length ? [...lintBoard({ cells: snapshot.cells, tables: snapshot.tables, traps, tableNames: tables, ranges, only: todo.map((view) => view.name) }), ...extra.filter((item) => todo.some((view) => view.name === item.block))] : [];
  if (todo.length) found = applyAudit(await call({ system: SYSTEM, user: auditInput(snapshot, todo, traps, tables, rules, findings), schema: SCHEMA, name: "board_audit", maxTokens: 12000 }), snapshot, todo, findings);
  if (run) await Promise.all(Object.entries(found).map(async ([name, entry]) => { entry.gap = await measureGap(snapshot, name, entry, traps, tables, run); withNumbers(entry); }));
  // A later audit finished first: it holds the newer verdicts.
  if ((session.audit?.gen ?? 0) > gen) return currentAudit(session)!;
  const previous = session.audit?.blocks ?? {};
  const blocks: Record<string, BlockAudit> = {};
  for (const view of views) {
    const entry = found[view.name] ?? previous[view.name];
    if (entry && entry.hash === hashIn(session.cells, view.name)) blocks[view.name] = entry;
  }
  session.audit = { at: new Date().toISOString(), gen, blocks };
  return currentAudit(session)!;
};

// The audit that still holds for the board as it is: entries whose cell has not changed since, and gaps whose
// rows have not changed since. A gap between two definitions marks the block, so a reader sees both numbers.
export const currentAudit = (session: Session & { audit?: Audit }): Audit | null => {
  if (!session.audit) return null;
  const blocks = Object.fromEntries(Object.entries(session.audit.blocks).filter(([name, entry]) => {
    const cell = session.cells.find((item) => item.name === name);
    return cell && entry.hash === hashOf(cell.source);
  }).map(([name, entry]) => {
    const table = entry.gap ? session.tables.get(entry.gap.query) : null;
    return [name, entry.gap && (!table || entry.gap.rows !== rowsHash(table.rows)) ? { ...entry, gap: null } : entry];
  }));
  return withGaps({ at: session.audit.at, gen: session.audit.gen, blocks });
};

// A question about a block whose two definitions were both measured: each option says the number it gives.
const short = (value: number) => (Math.abs(value) >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : Math.abs(value) >= 1e4 ? `${Math.round(value / 100) / 10}k` : (Math.round(value * 100) / 100).toLocaleString("en-US"));
export const withNumbers = (entry: BlockAudit) => {
  const { question, gap } = entry;
  if (!question || !gap?.differs || question.options.length < 2) return;
  const [now, other] = question.options;
  const note = (option: typeof now, value: number) => { option.detail = `${option.detail ? `${option.detail} ` : ""}(${gap.column}: ${short(value)})`.trim(); };
  note(now, gap.base.value);
  note(other, gap.alt.value);
};

// ---------- sensitivity ----------
// A money or count block whose measure has a second definition is run both ways. The second definition comes
// from the audit (its alternative SQL) or, for a column with a mostly empty sibling (price and discounted price),
// from the host: the column is read as coalesce(sibling, column). Both run through the same read-only guards.
export type Run = (sql: string) => Promise<{ columns: string[]; rows: unknown[][] }>;

// The query with a measure column read as coalesce(sibling, column). Null when the query does not read the
// column, already reads the sibling, or only names it as an alias. Text in quotes ('price_cents') is left alone.
const LITERAL = /('(?:[^']|'')*')/;
export const siblingSql = (sql: string, trap: Trap) => {
  if (trap.kind !== "sibling" || !trap.sibling) return null;
  const word = (name: string) => new RegExp(`(?<![\\w."])((?:"?\\w+"?\\.)?)"?${name}"?(?![\\w"])`, "gi");
  const code = sql.split(LITERAL).filter((_, index) => index % 2 === 0).join(" ");
  if (word(trap.sibling).test(code) || !word(trap.column).test(code)) return null;
  const rewritten = sql.split(LITERAL).map((part, index) => (index % 2 ? part : part.replace(word(trap.column), (match, prefix: string, offset: number) => (/\bAS\s*$/i.test(part.slice(0, offset)) ? match : `coalesce(${prefix}"${trap.sibling}", ${prefix}"${trap.column}")`)))).join("");
  return rewritten === sql ? null : rewritten;
};

type Result = { columns: string[]; rows: unknown[][] };
// Keys and periods are never the measure: a gap on `year` or `id` means nothing.
const KEY_COLUMN = /(^|_)(id|ids|key|year|month|day|week|date|quarter|hour|rank|position|pos|round|season|number|no|code|order|sort)$/i;
const totalOf = (result: Result, index: number) => (result.rows.length && result.rows.every((row) => row[index] === null || typeof row[index] === "number") && result.rows.some((row) => typeof row[index] === "number")
  ? result.rows.reduce((sum, row) => sum + (Number(row[index]) || 0), 0) : null);
// The first measure column whose total differs between the two results; null when none differs. By name, or by
// position when the second query is a rewrite of the first (its column names can change, its order cannot).
export const compareResults = (base: Result, alt: Result, byPosition = false) => {
  if (byPosition && base.columns.length !== alt.columns.length) return null;
  for (const [index, column] of base.columns.entries()) {
    if (KEY_COLUMN.test(column)) continue;
    const other = byPosition ? index : alt.columns.indexOf(column);
    if (other < 0) continue;
    const [a, b] = [totalOf(base, index), totalOf(alt, other)];
    if (a === null || b === null) continue;
    if (Math.abs(a - b) > Math.max(Math.abs(a), 1) * 0.001) return { column, base: a, alt: b, differs: true };
  }
  return null;
};

const human = (column: string) => column.replace(/_(cents|amount|value)$/i, "").replace(/_/g, " ");
export const rowsHash = (rows: unknown[][]) => hashOf(JSON.stringify(rows));
export const measureGap = async (session: Session, name: string, entry: BlockAudit, traps: Trap[], tables: string[], run: Run): Promise<Gap | null> => {
  const cell = session.cells.find((item) => item.name === name);
  if (!cell) return null;
  const reads = [...new Set([...cell.source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)].map((match) => match[1]))].filter((query) => session.tables.has(query));
  const candidates: { query: string; sql: string; base: string; label: string; rewrite: boolean }[] = [];
  if (entry.alternative && reads.includes(entry.alternative.query)) candidates.push({ query: entry.alternative.query, sql: entry.alternative.sql, base: entry.alternative.base || "as shown", label: entry.alternative.label, rewrite: false });
  for (const query of reads) {
    const table = session.tables.get(query)!;
    for (const trap of traps.filter((item) => item.kind === "sibling" && tablesIn(table.sql, tables).includes(item.table))) {
      const sql = siblingSql(table.sql, trap);
      if (sql) candidates.push({ query, sql, base: human(trap.column), label: `${human(trap.sibling!)} where set`, rewrite: true });
    }
  }
  for (const candidate of candidates) {
    try {
      const table = session.tables.get(candidate.query)!;
      const compared = compareResults({ columns: table.columns, rows: table.rows }, await run(candidate.sql), candidate.rewrite);
      if (compared) return { query: candidate.query, column: compared.column, base: { label: candidate.base, value: compared.base }, alt: { label: candidate.label, value: compared.alt }, differs: compared.differs, rows: rowsHash(table.rows) };
    } catch { /* a second definition that does not run is no finding */ }
  }
  return null;
};

// The gaps again, on the rows the board holds now (after a new range or a new file). No model call.
export const refreshGaps = async (session: Session & { audit?: Audit }, traps: Trap[], tables: string[], run: Run) => {
  if (!session.audit) return;
  const live = currentAudit(session);
  await Promise.all(Object.keys(live?.blocks ?? {}).map(async (name) => {
    const entry = session.audit!.blocks[name];
    entry.gap = await measureGap(session, name, entry, traps, tables, run);
  }));
};

// A gap between two definitions marks the block, so a reader sees both numbers.
export const withGaps = (audit: Audit): Audit => ({
  ...audit,
  blocks: Object.fromEntries(Object.entries(audit.blocks).map(([name, entry]) => [name, entry.gap?.differs && entry.verdict === "ok" ? { ...entry, verdict: "warn" as Verdict, problem: entry.problem || `The number depends on the definition: ${entry.gap.base.label} or ${entry.gap.alt.label}.` } : entry])),
});
