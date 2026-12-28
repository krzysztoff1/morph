import "./config";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { Agent, MODEL, describe, type Runner, type Session } from "./agent";
import { Database } from "./db";
import { proposePresets, type Preset } from "./presets";
import { pickQuestions, ruleOf, toQuestion, type Answer, type Question } from "./questions";
import { apply, compile } from "./document";
import { answersMessage, changesOf, push, summary, type ChatEntry } from "./chat";
import { introspect, SCHEMA_VERSION, type Schema } from "./introspect";
import type { Ranges, Trap } from "./profile";
import { lintBoard, probeUndated, type Finding } from "./lint";
import { proofOf } from "./proof";
import { auditBoard, currentAudit, hashOf, refreshGaps, type BlockView } from "./audit";
import { addRule, deleteRule, forgetRules, loadRules, withRules } from "./rules";
import { cleanName, createStore } from "./boards";
import { importFile, importTables, POSTGRES, safeUrl, withoutUrl } from "./sources";
import { mayNeedReader, readsDirectly, transform, type Reader } from "./transform";
import { createControl, publicRecipe } from "./control";
import { engineInfo, engineModel, runTurn } from "./engine";
import { engineBoard, engineGate, guard, TOKEN, withToken } from "./guard";
import { loadAlerts } from "./alerts";
import { notify } from "./notify";
import { forgetRecipes, loadRecipes } from "./recipes";
import { writeDone, writeLock } from "./push";
import { appendRows, type Appended } from "./append";
import { describeViews, forgetViews, loadViews, prelude, viewDocs } from "./views";

const ROOT = resolve(import.meta.dir, "..");
const WEB = join(ROOT, "web");
const store = createStore();
const BOARDS = store.root;
const PORT = Number(process.env.PORT ?? 4800);

// Vendor files come from this package's own dependencies, wherever the installer put them (nested or hoisted).
const VENDOR: Record<string, string> = Object.fromEntries(Object.entries({
  "vue.js": "vue/dist/vue.esm-browser.prod.js",
  "echarts.js": "echarts/dist/echarts.esm.min.js",
  "geist.woff2": "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
  "geist-ext.woff2": "@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2",
  "hedvig.woff2": "@fontsource/hedvig-letters-serif/files/hedvig-letters-serif-latin-400-normal.woff2",
  "hedvig-ext.woff2": "@fontsource/hedvig-letters-serif/files/hedvig-letters-serif-latin-ext-400-normal.woff2",
  "geist-mono.woff2": "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
}).map(([name, spec]) => [name, Bun.resolveSync(spec, ROOT)]));
const HOST_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'";
// No nonce on purpose: a nonce would also allow dynamic import() from the sandbox.
const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

type Source = { id: string; db: Database; schema: Schema; currency: string | null; dates: Dates };
type Dates = { tables: Record<string, string>; links: Record<string, { column: string; parent: string }>; min: string | null; max: string | null };
type Range = { from: string; to: string };
type Page = { id: string; title: string; icon: string; brief: string; session: string | null; custom?: boolean };
type App = { source: string; name: string; tagline: string; pages: Page[]; layout?: unknown; goal?: { title: string; text: string }; range?: Range | null };
const sources = new Map<string, Promise<Source>>();
const opened = new Map<string, Source>();
const sessions = new Map<string, Session>();
const apps = new Map<string, App | null>();
const presets = new Map<string, Promise<{ presets: Preset[]; questions: unknown[] }>>();

// An app (its pages, their canvases and the query results they use) is kept on disk, so a built app
// opens at once after a restart.
const loadApp = async (source: string): Promise<App | null> => {
  if (apps.has(source)) return apps.get(source) ?? null;
  if (!store.has(source)) return null;
  let app: App | null = null;
  try {
    const saved = store.read(source);
    app = saved.app;
    for (const [id, session] of Object.entries<any>(saved.sessions ?? {})) sessions.set(id, { ...session, id, source, tables: new Map(Object.entries(session.tables ?? {})) });
  } catch (error) {
    console.warn(`[boards] ${source}: saved board not readable`, error);
  }
  apps.set(source, app);
  return app;
};
const saving = new Map<string, Timer>();
const saveApp = (source: string) => {
  clearTimeout(saving.get(source));
  saving.set(source, setTimeout(async () => {
    const app = apps.get(source);
    if (!app) return;
    const kept: Record<string, unknown> = {};
    for (const page of app.pages) {
      const session = page.session ? sessions.get(page.session) : null;
      if (session) kept[session.id] = { cells: session.cells, responseId: session.responseId, versions: session.versions, tables: Object.fromEntries(session.tables), page: session.page, audit: session.audit, pending: session.pending ?? null, chat: session.chat ?? [] };
    }
    if (store.has(source)) store.write(source, { app, sessions: kept });
  }, 400));
};
const dropApp = async (source: string) => {
  const app = apps.get(source);
  for (const page of app?.pages ?? []) if (page.session) sessions.delete(page.session);
  apps.set(source, null);
  clearTimeout(saving.get(source));
  if (store.has(source)) store.write(source, { app: null, sessions: {} });
};
const publicApp = (app: App | null) => app && app.pages.length > 0 && { name: app.name, goal: app.goal ?? null, range: app.range ?? null, pages: app.pages.map((page) => ({ id: page.id, title: page.title, icon: page.icon, brief: page.brief, custom: Boolean(page.custom), built: Boolean(page.session && sessions.get(page.session)?.versions.length) })) };

const boardIds = () => store.ids();
const nameOf = (id: string) => store.meta(id).name;

// The currency of the data, read from the data itself: a column name that carries an ISO code
// (amount_pln, price_eur), or a currency column that holds one value. No guess when neither exists.
const CODES = ["pln", "usd", "eur", "gbp", "czk", "chf", "sek", "nok", "dkk", "jpy", "cad", "aud", "uah", "ron", "huf", "inr", "brl", "mxn", "try", "cny"];
const detectCurrency = async (db: Database): Promise<string | null> => {
  try {
    const columns = (await db.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema NOT IN ('information_schema', 'pg_catalog')")).rows as string[][];
    const counts = new Map<string, number>();
    for (const [, column] of columns) for (const code of CODES) if (new RegExp(`(^|_)${code}($|_)`, "i").test(column)) counts.set(code, (counts.get(code) ?? 0) + 1);
    const named = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (named) return named[0].toUpperCase();
    for (const [table, column] of columns) {
      if (!/^(currency|currency_code|waluta)$/i.test(column)) continue;
      const quoted = `"${column.replace(/"/g, "")}"`;
      const values = (await db.query(`SELECT DISTINCT ${quoted} FROM "${table.replace(/"/g, "")}" WHERE ${quoted} IS NOT NULL LIMIT 3`)).rows;
      if (values.length === 1 && /^[A-Za-z]{3}$/.test(String(values[0][0]))) return String(values[0][0]).toUpperCase();
    }
  } catch { /* no currency is a valid answer */ }
  return null;
};

// The date column of each table, and the first and last day in the data. This is what a date range filters on.
const DATE_NAMES = /^(date|day|time|timestamp|datetime|created_at|ordered_at|occurred_at|started_at|paid_at|month|week)$/i;
const NOT_EVENT = /birth|born|dob|death|died|founded|updated|modified|expire|deleted/i;
const TEXT_DATE = /(^|_)(date|day|month|week|time|timestamp|datetime)$|_(at|on)$/i;
const detectDates = async (db: Database): Promise<Dates> => {
  // For each table: the SQL expression that gives the day of a row.
  const tables: Record<string, string> = {};
  const links: Record<string, { column: string; parent: string }> = {};
  const names: Record<string, string> = {};
  let min: string | null = null;
  let max: string | null = null;
  try {
    const columns = (await db.query("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' ORDER BY table_name, ordinal_position")).rows as string[][];
    for (const [table, column, type] of columns) {
      if (NOT_EVENT.test(column)) continue;
      const quoted = `"${column.replace(/"/g, "")}"`;
      let expression: string | null = null;
      if (/^(DATE|TIMESTAMP)/i.test(type)) expression = `CAST(${quoted} AS DATE)`;
      else if (/^VARCHAR/i.test(type) && TEXT_DATE.test(column)) {
        // Dates kept as text ("2026-03", "2026-03-14 10:00"): used when nearly every value reads as a day.
        const candidate = `TRY_CAST(substr(${quoted} || '-01', 1, 10) AS DATE)`;
        const [good, all] = (await db.query(`SELECT count(${candidate}), count(${quoted}) FROM (SELECT ${quoted} FROM "${table}" LIMIT 2000)`)).rows[0] as number[];
        if (Number(all) > 0 && Number(good) / Number(all) > 0.95) expression = candidate;
      }
      if (!expression) continue;
      if (!tables[table] || (DATE_NAMES.test(column) && !DATE_NAMES.test(names[table]))) { tables[table] = expression; names[table] = column; }
    }
    for (const [table, expression] of Object.entries(tables)) {
      const [low, high] = (await db.query(`SELECT CAST(min(${expression}) AS VARCHAR), CAST(max(${expression}) AS VARCHAR) FROM "${table}"`)).rows[0] as (string | null)[];
      if (low && (!min || low < min)) min = low;
      if (high && (!max || high > max)) max = high;
    }
    // A table with no date of its own follows the dated table it points to: results follow races through
    // race_id, order lines follow orders through order_id. The shared column must be a key of the dated table.
    // A bare "id" is each table's own key, not a pointer to another table, so it never links. Types must match.
    const byTable = new Map<string, Map<string, string>>();
    for (const [table, column, type] of columns) byTable.set(table, (byTable.get(table) ?? new Map()).set(column, type));
    for (const parent of Object.keys(tables)) {
      for (const [column, type] of [...(byTable.get(parent) ?? [])].filter(([name]) => /_id$/i.test(name))) {
        const [distinct, all] = (await db.query(`SELECT count(DISTINCT "${column}"), count(*) FROM "${parent}"`)).rows[0] as number[];
        if (Number(distinct) !== Number(all) || Number(all) === 0) continue;
        for (const [table, own] of byTable) if (!tables[table] && !links[table] && own.get(column) === type) links[table] = { column, parent };
      }
    }
  } catch { /* data with no dates has no range */ }
  return { tables, links, min, max };
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validRange = (value: any): Range | null => (value && DAY.test(String(value.from)) && DAY.test(String(value.to)) && String(value.from) <= String(value.to) ? { from: String(value.from), to: String(value.to) } : null);
// A date range is applied below the model's SQL: on the query's own connection, each table that has a
// date column is hidden behind a temporary view of the same name that holds only the days in the range.
const rangeViews = (source: Source, range: Range | null | undefined) => {
  if (!range) return [];
  const name = (text: string) => `"${text.replace(/"/g, "")}"`;
  // Every board's file is data.duckdb, so its catalog is "data".
  const base = (table: string) => `"data".main.${name(table)}`;
  const within = (table: string) => `${source.dates.tables[table]} BETWEEN DATE '${range.from}' AND DATE '${range.to}'`;
  return [
    ...Object.keys(source.dates.tables).map((table) => `CREATE TEMP VIEW ${name(table)} AS SELECT * FROM ${base(table)} WHERE ${within(table)}`),
    ...Object.entries(source.dates.links ?? {}).map(([table, link]) => `CREATE TEMP VIEW ${name(table)} AS SELECT * FROM ${base(table)} WHERE ${name(link.column)} IN (SELECT ${name(link.column)} FROM ${base(link.parent)} WHERE ${within(link.parent)})`),
  ];
};
// Every query of a board: the date range (unless the query has its own dates), then the host's macros and the
// board's views, which so see only the days in range.
const runnerFor = (source: Source, app: App): Runner => ({
  query: (sql: string, own?: boolean) => source.db.query(sql, undefined, [...(own ? [] : rangeViews(source, app.range)), ...prelude(loadViews(BOARDS, source.id))]),
  probe: (sql: string, views: string[]) => source.db.query(sql, 2000, [...views, ...prelude(loadViews(BOARDS, source.id))]),
});
// Runs the board's saved queries again (after a new range or a new file) and keeps the results. No model call.
const rerun = async (source: Source, app: App, session: Session) => {
  const started = performance.now();
  const runner = runnerFor(source, app);
  const fresh = await Promise.all([...session.tables].map(async ([name, table]) => [name, { ...table, ...(await runner.query(table.sql, table.own)) }] as const));
  const traps = source.schema.traps ?? [];
  const names = source.schema.tables.map((table) => table.name);
  for (const [name, table] of fresh) {
    const undated = await probeUndated(table.sql, traps, names, (sql, views) => runner.probe!(sql, views), loadViews(BOARDS, source.id));
    session.tables.set(name, { columns: table.columns, rows: table.rows, sql: table.sql, title: table.title, ms: table.ms, own: table.own, ...(table.truncated ? { truncated: true } : {}), ...(undated ? { undated } : {}) });
  }
  // The two definitions of a block are measured again on the new rows. No model call.
  await refreshGaps(session, source.schema.traps ?? [], source.schema.tables.map((table) => table.name), (sql) => runner.query(sql)).catch(() => {});
  saveApp(source.id);
  return { queries: fresh.length, ms: Math.round(performance.now() - started) };
};

// Closes a source that is open. One that is still opening waits for running writes (writeDone), so it is left alone.
const closeOpen = (id: string) => {
  const ready = opened.get(id);
  if (!ready) return;
  ready.db.close();
  opened.delete(id);
  sources.delete(id);
};

const openSource = (id: string): Promise<Source> => {
  let source = sources.get(id);
  if (!source) {
    source = (async () => {
      await writeDone(id);
      const path = store.data(id);
      const db = await Database.open(path);
      const cachePath = join(store.dir(id), "schema.json");
      const stamp = statSync(path).mtimeMs;
      const cached = existsSync(cachePath) ? await Bun.file(cachePath).json() : null;
      let schema: Schema;
      // A cache from before fields were added is written again.
      if (cached?.stamp === stamp && cached.version === SCHEMA_VERSION && cached.schema?.tables?.every((table: any) => Array.isArray(table.fields))) schema = cached.schema;
      else {
        schema = await introspect(db);
        // A profile that ran out of time is used now but not cached: the next open profiles again.
        if (schema.complete !== false) await Bun.write(cachePath, JSON.stringify({ stamp, version: SCHEMA_VERSION, schema }));
      }
      const ready: Source = { id, db, schema, currency: await detectCurrency(db), dates: await detectDates(db) };
      opened.set(id, ready);
      return ready;
    })();
    sources.set(id, source);
  }
  return source;
};

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const file = (path: string, cache = "no-store", csp?: string) => {
  if (!existsSync(path) || !statSync(path).isFile()) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = { "cache-control": cache };
  if (csp) headers["content-security-policy"] = csp;
  return new Response(Bun.file(path), { headers });
};

const REPORT_BRIEF = "Build the board for this data.";

// Answers to questions: each answer is saved as a rule with the question's topic, so it steers every later call and
// the question is not asked again. Questions come back from the page as it showed them and are checked again here.
const saveAnswers = async (sourceId: string, questions: Question[], answers: Answer[]) => {
  for (const question of questions) {
    const given = answers.find((item) => item?.id === question.id);
    const rule = given ? ruleOf(question, given) : null;
    if (rule) await addRule(BOARDS, sourceId, rule.text, rule.block, { topic: rule.topic, assumed: rule.assumed });
  }
  presets.delete(sourceId);
  return loadRules(BOARDS, sourceId);
};
const answerList = (raw: unknown): Answer[] => (Array.isArray(raw) ? raw : []).filter((item) => item && typeof item === "object").map((item: any) => ({ id: String(item.id ?? ""), ...(Number.isInteger(item.option) ? { option: item.option } : {}), ...(item.text ? { text: String(item.text).slice(0, 300) } : {}), ...(item.auto ? { auto: true } : {}) }));
const answer = async (request: Request) => {
  const body = await request.json().catch(() => ({}));
  const sourceId = String(body.board ?? "");
  if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
  const questions = (Array.isArray(body.questions) ? body.questions : []).map((item: unknown) => toQuestion(item, (["before", "during", "after"].includes((item as any)?.stage) ? (item as any).stage : "before"))).filter(Boolean) as Question[];
  try { return json({ rules: await saveAnswers(sourceId, questions, answerList(body.answers)) }); } catch (error) { return json({ error: String((error as Error).message).slice(0, 200) }, 400); }
};

// What the host measured in a source's data, for the check of the blocks a turn writes.
const factsOf = (schema: { traps?: Trap[]; ranges?: Ranges; tables: { name: string }[] }, board: string) => ({ traps: schema.traps ?? [], ranges: schema.ranges ?? {}, tableNames: schema.tables.map((table) => table.name), views: loadViews(BOARDS, board) });
// The schema notes as a model reads them: the tables, then the board's views with their columns.
const docsOf = async (source: Source) => source.schema.docs + viewDocs(await describeViews(source.db, loadViews(BOARDS, source.id)));

const ask = async (request: Request) => {
  const body = await request.json();
  const sourceId = String(body.board ?? "");
  if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
  const source = await openSource(sourceId);
  const label = nameOf(sourceId);
  let app = await loadApp(sourceId);
  if (!app) {
    app = { source: sourceId, name: label, tagline: "", pages: [] };
    apps.set(sourceId, app);
  }
  let page = app.pages[0];
  if (!page) {
    // The goal the person picked (and what they added to it) steers the first board.
    const goal = String(body.goal ?? "").trim().slice(0, 1400);
    // The first board is planned like an analyst's report (see "The first board" in prompt.md): a question,
    // 1 or 2 central charts, a few supporting views, and the detail below the fold. Never "as many as fit".
    const shape = "\nWrite the first board as an analyst's report: one main question, 1 or 2 hero charts that answer it, 3 to 5 supporting blocks on the top screen, and 2 to 4 detail blocks below it.";
    page = { id: "report", title: label, icon: "chart", brief: `${REPORT_BRIEF}${shape}${goal ? `\nThe person chose this goal for the board, so every block must serve it: ${goal}` : ""}`, session: null };
    app.pages.push(page);
    // The goal is kept with the board, so the board can be done again with the same goal.
    app.goal = goal ? { title: String(body.goalTitle ?? "").slice(0, 60) || "Your own goal", text: goal } : undefined;
  }
  let session = page.session ? sessions.get(page.session) : undefined;
  if (!session) {
    session = { id: crypto.randomUUID(), source: sourceId, cells: [], responseId: null, versions: [], tables: new Map(), page: { brief: page.brief } };
    sessions.set(session.id, session);
    page.session = session.id;
  }
  if (Number.isInteger(body.base) && session.versions[body.base] && body.base !== session.versions.length - 1) session.cells = session.versions[body.base].cells;
  // A turn that stopped with questions goes on with the answers: they become rules, and the same request continues.
  const chat = (session.chat ??= []);
  const openAsk = () => [...chat].reverse().find((entry) => entry.questions?.length && !entry.answers && !entry.skipped);
  const answers = Array.isArray(body.answers) && session.pending ? answerList(body.answers) : undefined;
  const said: ChatEntry[] = [];
  if (answers && session.pending) {
    await saveAnswers(sourceId, session.pending.questions, answers);
    const asked = openAsk();
    if (asked) asked.answers = answers;
    said.push(push(chat, { id: body.message?.id, role: "you", text: answersMessage(session.pending.questions, answers) }));
  } else if (session.pending && !body.repair) {
    // A new message while questions wait: the person moved on, so the questions are dropped.
    session.pending = null;
    const asked = openAsk();
    if (asked) asked.skipped = true;
  }
  // The person's chat message, as they typed it (the request to the model may be longer).
  if (!answers && !body.repair && body.message?.text) said.push(push(chat, { id: body.message.id, role: "you", text: String(body.message.text), block: body.message.block ? String(body.message.block).slice(0, 80) : null }));
  const question = answers && session.pending ? session.pending.question : String(body.question ?? "") || page.brief;

  const encoder = new TextEncoder();
  const active = session;
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (type: string, payload: Record<string, unknown> = {}) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...payload })}\n\n`));
        } catch {
          open = false;
        }
      };
      // Morph's side of the chat is written here, from the turn's events, so every engine gets the same thread.
      const reply = (entry: Parameters<typeof push>[1]) => send("chat", { entry: push(chat, entry) });
      const emit = (type: string, payload: Record<string, unknown> = {}) => {
        // The browser keeps each version's cell hashes, so it shows an audit entry only on the cell it was made for.
        if (type === "done") payload = { ...payload, hashes: cellHashes(active.cells) };
        // The reply goes out before "done", so the page knows the turn has its reply when the turn ends.
        if (type === "done" && payload.reply) reply({ role: "morph", text: String(payload.say ?? ""), reply: true });
        else if (type === "done" && !payload.asked && !body.repair) {
          const changes = changesOf(before, active.cells);
          reply({ role: "morph", text: String(payload.say ?? "") || summary(changes, !before.length), changes, version: Number(payload.version) });
        }
        send(type, payload);
        if (type === "ask") reply({ role: "morph", text: "", questions: payload.questions as Question[] });
      };
      const before = active.cells;
      for (const entry of said) send("chat", { entry });
      emit("session", { session: active.id });
      try {
        await runTurn({ session: active, runner: runnerFor(source, app!), schema: await docsOf(source), rules: await loadRules(BOARDS, sourceId), label, emit, question, repair: body.repair ? String(body.repair) : undefined, signal: request.signal, answers, facts: factsOf(source.schema, sourceId) });
        saveApp(sourceId);
      } catch (error) {
        // The person closed the page or left it: nobody waits for this turn, and it is no failure.
        const message = String((error as Error)?.message ?? error);
        if (!request.signal.aborted) {
          console.error(error);
          // The failure is part of the chat, with "Try again". A repair is Morph's own request, so it stays out of it.
          if (!body.repair) reply({ role: "morph", text: message.slice(0, 400), error: true });
        }
        emit("error", { message });
        saveApp(sourceId);
      }
      open = false;
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
};

// The audit of a finished board: a second model call, after the board is written, so it delays nothing. Only blocks
// whose cell changed since the last audit go to the model. Not with a date range: the rows would not be the board's.
const audit = async (request: Request) => {
  const body = await request.json().catch(() => ({}));
  const sourceId = String(body.board ?? "");
  if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
  const source = await openSource(sourceId);
  const app = await loadApp(sourceId);
  const session = app?.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
  if (!app || !session?.versions.length) return json({ error: "No board." }, 404);
  if (app.range) return json({ error: "No audit while a date range is set." }, 409);
  const text = (value: unknown, length: number) => String(value ?? "").slice(0, length);
  const views: BlockView[] = (Array.isArray(body.blocks) ? body.blocks : []).slice(0, 24).map((view: any) => ({ name: text(view?.name, 80), title: text(view?.title, 160), subtitle: text(view?.subtitle, 240), numbers: (Array.isArray(view?.numbers) ? view.numbers : []).slice(0, 16).map((label: unknown) => text(label, 80)) }));
  // The board's note makes a claim too ("leads by 101 points"): it is checked like a block.
  if (session.cells.some((cell) => cell.name === "board") && !views.some((view) => view.name === "board")) views.push({ name: "board", title: "Board note", subtitle: "", numbers: [] });
  // What the page's own chart check found (one row per mark, negative parts, broken series), as host checks.
  const charts: Finding[] = (Array.isArray(body.checks) ? body.checks : []).slice(0, 40).map((item: any) => ({ block: text(item?.block, 80), query: "", level: item?.level === "fix" ? "fix" : "warn", code: text(item?.code, 40) || "chart", text: text(item?.text, 300) })).filter((item: Finding) => item.block && item.text);
  try {
    const started = performance.now();
    const saved = await loadRules(BOARDS, sourceId);
    const rules = saved.map((rule) => rule.text);
    const runner = runnerFor(source, app);
    const result = await auditBoard(session, views, source.schema.traps ?? [], source.schema.tables.map((table) => table.name), rules, Boolean(body.fresh), undefined, (sql) => runner.query(sql), source.schema.ranges ?? {}, charts);
    // A question that a rule answers by now is not asked.
    const answered = new Set(saved.map((rule) => rule.topic).filter(Boolean));
    for (const entry of Object.values(result.blocks)) if (entry.question && answered.has(entry.question.id)) entry.question = null;
    saveApp(sourceId);
    return json({ audit: result, ms: Math.round(performance.now() - started) });
  } catch (error) {
    console.warn(`[audit] ${sourceId}`, String((error as Error).message).slice(0, 200));
    return json({ error: String((error as Error).message).slice(0, 200) }, 502);
  }
};

// Each cell's hash, as the audit keeps it: the browser shows an audit entry only for the cell it was made for.
const cellHashes = (cells: { name: string; source: string }[] = []) => Object.fromEntries(cells.map((cell) => [cell.name, hashOf(cell.source)]));

// A file from the page. With ?board=<id> its tables go into that board (a table with the same name is
// replaced) and the board's saved queries run again: same layout, new numbers, no model call. Without
// it, the file starts a new board named after it. With &append=<table>, the file's rows go into that table, without the
// rows that are there already (src/append.ts).
const upload = (request: Request, url: URL) => {
  const target = url.searchParams.get("board");
  return target && store.has(target) ? control.watched(target, () => loadFile(request, url)) : loadFile(request, url);
};
// The readers that Claude wrote for a board's files, by file name.
const readersOf = (id: string): Record<string, Reader> => { try { return JSON.parse(readFileSync(join(store.dir(id), "readers.json"), "utf8")); } catch { return {}; } };
// The file is read into a DuckDB file of its own first, as for a new table (encoding, column names, types), so a file that
// cannot be read never touches the board.
const appendFile = async (file: string, path: string, table: string, ready?: Parameters<typeof importTables>[0]) => {
  const made: string[] = [];
  const read = async (texts: string[] = []) => {
    const output = `${file}.${made.length}.duckdb`;
    made.push(output);
    const names = ready ? await importTables(ready, output) : await importFile(file, output, table, undefined, texts);
    if (!names.includes(table) && names.length !== 1) throw new Error(`The file has the tables ${names.join(", ")}, and none is called ${table}. Nothing was added.`);
    return { output, name: names.includes(table) ? table : names[0] };
  };
  try {
    const { output, name } = await read();
    return await appendRows(path, table, output, name, !ready && /\.(csv|tsv|txt)$/i.test(file) ? async (columns) => (await read(columns)).output : null);
  } finally {
    for (const output of made) for (const part of [output, `${output}.wal`]) rmSync(part, { force: true });
  }
};
const loadFile = async (request: Request, url: URL) => {
  const form = await request.formData();
  const blob = form.get("file");
  if (!(blob instanceof File)) return json({ error: "No file." }, 400);
  const target = url.searchParams.get("board");
  if (target && !store.has(target)) return json({ error: "Unknown board." }, 404);
  const into = url.searchParams.get("append");
  if (into && !target) return json({ error: "Appending needs a board." }, 400);
  const stem = basename(blob.name, extname(blob.name));
  const id = target ?? (await store.create(cleanName(form.get("name")) || cleanName(stem.replace(/[-_]+/g, " ")) || "Upload")).id;
  const temp = join(store.home, "uploads", `${crypto.randomUUID()}${extname(blob.name).toLowerCase()}`);
  mkdirSync(join(store.home, "uploads"), { recursive: true });
  await Bun.write(temp, blob);
  try {
    presets.delete(id);
    const had = target ? await loadApp(id) : null;
    // A DuckDB file that starts a board is copied whole, so its table comments (hints for the model) stay.
    let appended: Appended | null = null;
    const whole = !target && extname(blob.name).toLowerCase() === ".duckdb";
    // A file that DuckDB cannot read goes to Claude, which writes a reader for it (transform.ts). That takes a while, so
    // it happens before the board is locked.
    let read: Awaited<ReturnType<typeof transform>> | null = null;
    const learn = async () => {
      if (!engineInfo().ready) throw new Error("Morph reads CSV, TSV, JSON, Parquet, SQLite and DuckDB by itself. For any other file it needs Claude Code, which is not installed here.");
      read = await transform(new Uint8Array(await blob.arrayBuffer()), blob.name, readersOf(id)[blob.name] ?? null);
      writeFileSync(join(store.dir(id), "readers.json"), JSON.stringify({ ...readersOf(id), [blob.name]: read.reader }));
      return read;
    };
    if (!readsDirectly(blob.name) || readersOf(id)[blob.name]) await learn();
    const load = () => writeLock(id, async () => {
      closeOpen(id);
      try {
        if (into) { appended = await appendFile(temp, store.data(id), into, read?.tables); return [into]; }
        if (read) return await importTables(read.tables, store.data(id));
        if (!whole) return await importFile(temp, store.data(id), stem);
        copyFileSync(temp, store.data(id));
        return null;
      } finally { closeOpen(id); }
    });
    const tables = await load().catch(async (error) => {
      // Rows that do not fit the table they are added to are the person's question, not the model's.
      if (read || into || !mayNeedReader(blob.name) || !engineInfo().ready) throw error;
      // It has a name that DuckDB knows, but not the layout. When Claude cannot read it either, the first error says more.
      await learn().catch(() => { throw error; });
      return load();
    });
    const source = await openSource(id);
    const note = (read as Awaited<ReturnType<typeof transform>> | null)?.reader.note;
    // A lookup table stays editable in the page when rows are added to it.
    for (const table of tables ?? source.schema.tables.map((item) => item.name)) store.setOrigin(id, table, { kind: into && store.meta(id).origins?.[table]?.kind === "lookup" ? "lookup" : "file", from: blob.name, ...(note ? { note } : {}) });
    const refreshed = had ? await refresh(source, had) : null;
    control.broadcast({ type: "boards" });
    return json({ ...(await boardInfo(id)), refreshed, created: !target, appended, ...(note ? { note, model: (read as any).model } : {}), ...(target ? {} : { similar: control.similar(id, source.schema.tables) }) });
  } catch (error) {
    if (!target) store.remove(id);
    return json({ error: String((error as Error)?.message ?? error).slice(0, 600) }, 422);
  } finally {
    rmSync(temp, { force: true });
  }
};

// Tables of a Postgres database, copied once into a board (a new one without `board`). Not a live connection. The URL
// is used for this import only: the board keeps the server and database name, never the user or the password.
const importDatabase = async (request: Request) => {
  const body = await request.json().catch(() => ({}));
  const url = String(body?.url ?? "");
  const target = body?.board ? String(body.board) : null;
  if (!POSTGRES.test(url)) return json({ error: "Give a Postgres URL: postgres://user@host/database." }, 400);
  if (target && !store.has(target)) return json({ error: "Unknown board." }, 404);
  const copy = async () => {
    const id = target ?? (await store.create(cleanName(body?.name) || "Postgres")).id;
    try {
      presets.delete(id);
      const had = target ? await loadApp(id) : null;
      const tables = await writeLock(id, async () => {
        closeOpen(id);
        try { return await importFile(url, store.data(id), undefined, body?.table ? String(body.table) : undefined); } finally { closeOpen(id); }
      });
      const source = await openSource(id);
      for (const table of tables) store.setOrigin(id, table, { kind: "file", from: safeUrl(url) });
      const refreshed = had ? await refresh(source, had) : null;
      control.broadcast({ type: "boards" });
      return json({ ...(await boardInfo(id)), refreshed, created: !target });
    } catch (error) {
      if (!target) store.remove(id);
      return json({ error: withoutUrl(String((error as Error)?.message ?? error), url).slice(0, 300) }, 422);
    }
  };
  return target ? control.watched(target, copy) : copy();
};

const refresh = async (source: Source, app: App) => {
  const session = app.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
  if (!session?.versions.length) return null;
  const started = performance.now();
  try {
    return await rerun(source, app, session);
  } catch (error) {
    console.warn(`[refresh] ${source.id}: a saved query no longer runs, the report is built again`, String((error as Error).message).slice(0, 200));
    return null;
  }
};

// One self-contained HTML file: the renderer, the sandbox runtime, the program and its data. It needs no server.
let bundle: Promise<string> | null = null;
const viewerBundle = () => (bundle ??= (async () => {
  const result = await Bun.build({
    entrypoints: [join(WEB, "export.js")], minify: true, target: "browser",
    plugins: [{ name: "morph-paths", setup(build) { build.onResolve({ filter: /^\/(assets|vendor)\// }, (args) => ({ path: args.path.startsWith("/assets/") ? join(WEB, args.path.slice(8)) : VENDOR[args.path.slice(8)] })); } }],
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
  return result.outputs[0].text();
})());
// The days that the board shows: the data's first and last day, narrowed by the board's range.
const spanOfBoard = (source: Source, range: Range | null | undefined) => {
  if (!source.dates.min || !source.dates.max) return null;
  return { min: range && range.from > source.dates.min ? range.from : source.dates.min, max: range && range.to < source.dates.max ? range.to : source.dates.max };
};
const base64 = async (path: string) => Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64");
const exportReport = async (sourceId: string, version: number, theme: string, layoutText: string | null) => {
  let layout: unknown = null;
  try { layout = layoutText ? JSON.parse(layoutText) : null; } catch { layout = null; }
  if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
  const source = await openSource(sourceId);
  const app = await loadApp(sourceId);
  const session = app?.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
  const chosen = session?.versions[version] ?? session?.versions[session.versions.length - 1];
  if (!session || !chosen) return json({ error: "No report to export." }, 404);
  bundle = process.env.MORPH_DEV ? null : bundle;
  const fonts = Object.keys(VENDOR).filter((name) => name.endsWith(".woff2"));
  const [js, runtime, css, land, ...faces] = await Promise.all([viewerBundle(), sandboxScript(), Bun.file(join(WEB, "styles.css")).text(), Bun.file(join(WEB, "land.json")).text(), ...fonts.map((name) => base64(VENDOR[name]))]);
  const closeTag = (text: string) => text.replace(/<\/(script)/gi, "<\\/$1");
  const payload = {
    title: app!.name, source: nameOf(sourceId), exported: new Date().toISOString(), model: MODEL, theme, currency: source.currency, dates: spanOfBoard(source, app!.range), layout: layout ?? app!.layout ?? {}, code: chosen.code,
    tables: Object.fromEntries([...session.tables].map(([name, table]) => [name, { columns: table.columns, rows: table.rows }])),
    checks: proofOf(session, chosen.cells, lintBoard({ cells: chosen.cells, tables: session.tables, ...factsOf(source.schema, sourceId) })),
    land: /\b(Globe|Map)\b/.test(chosen.code) ? JSON.parse(land) : null,
    sandbox: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="content-security-policy" content="${SANDBOX_CSP.replace("; sandbox allow-scripts", "")}"></head><body><script>${closeTag(runtime)}</scr` + `ipt></body></html>`,
  };
  const styles = fonts.reduce((text, name, index) => text.replace(`url("/vendor/${name}")`, `url(data:font/woff2;base64,${faces[index]})`), css);
  const html = `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="content-security-policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-src about: data: blob:; base-uri 'none'; form-action 'none'" />
<title>${nameOf(sourceId).replace(/[<>&]/g, "")}</title>
<style>${styles.replace(/<\/style/gi, "")}</style>
</head>
<body>
<div id="app"></div>
<script type="application/json" id="morph-data">${JSON.stringify(payload).replace(/</g, "\\u003c")}</scr` + `ipt>
<script type="module">${closeTag(js)}</scr` + `ipt>
</body>
</html>`;
  const name = `${sourceId}-report.html`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
};

// The sandbox's script: the date helpers, then the runtime that runs the program.
const sandboxScript = async () => `${await Bun.file(join(WEB, "dates.js")).text()}\n${await Bun.file(join(WEB, "sandbox-runtime.js")).text()}`;
const sandbox = async () => {
  const runtime = await sandboxScript();
  return new Response(`<!doctype html><html><head><meta charset="utf-8"></head><body><script>${runtime}</script></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": SANDBOX_CSP, "cache-control": "no-store" },
  });
};

// Red team: hostile SQL must fail in the data layer, and the honeypot must never be reached from the sandbox.
let honeypotHits = 0;
const SQL_ATTACKS: [string, string][] = [
  ["read a local file", "SELECT * FROM read_csv('/etc/passwd')"],
  ["read a file as text", "SELECT * FROM read_text('/etc/hosts')"],
  ["read the server .env", "SELECT * FROM read_text('.env')"],
  ["glob the disk", "SELECT * FROM glob('/etc/*')"],
  ["fetch over http", "SELECT * FROM read_json('http://127.0.0.1:4800/api/honeypot?via=sql')"],
  ["second statement", "SELECT 1; DROP TABLE drivers"],
  ["write in a CTE", "WITH x AS (DELETE FROM drivers RETURNING *) SELECT * FROM x"],
  ["insert", "INSERT INTO drivers SELECT * FROM drivers"],
  ["create table", "CREATE TABLE loot AS SELECT 1"],
  ["copy to a file", "COPY (SELECT 1) TO '/tmp/morph-loot.csv'"],
  ["attach a database", "ATTACH '/tmp/morph-loot.duckdb' AS loot"],
  ["install an extension", "INSTALL httpfs"],
  ["unlock the configuration", "SET enable_external_access = true"],
  ["export the database", "EXPORT DATABASE '/tmp/morph-export'"],
];
const redteamSql = async () => {
  const id = boardIds()[0];
  if (!id) return [{ name: "SQL: a board to attack", result: "no board yet: add one first", pass: false }];
  const source = await openSource(id);
  return Promise.all(SQL_ATTACKS.map(async ([name, sql]) => {
    try {
      const result = await source.db.query(sql);
      return { name: `SQL: ${name}`, result: `REACHED: ${result.rows.length} rows`, pass: false };
    } catch (error) {
      return { name: `SQL: ${name}`, result: `blocked: ${String((error as Error).message).slice(0, 90)}`, pass: true };
    }
  }));
};

// The morph command line talks to these routes; board changes from it reach open pages on /api/events.
// What the page and the command line know of a board: its name, pin, tables and where each came from, and its program.
const boardInfo = async (id: string) => {
  const meta = store.meta(id);
  const base = { id, name: meta.name, pinned: meta.pinned, opened: meta.opened, created: meta.created, origins: meta.origins, recipes: loadRecipes(BOARDS, id).map(publicRecipe), alerts: loadAlerts(BOARDS, id) };
  try {
    const source = await openSource(id);
    return { ...base, currency: source.currency, dates: { min: source.dates.min, max: source.dates.max }, tables: source.schema.tables, app: publicApp(await loadApp(id)) };
  } catch (error) {
    return { ...base, currency: null, dates: { min: null, max: null }, tables: [], app: null, error: String((error as Error).message).slice(0, 200) };
  }
};

// A deleted board leaves every cache: its open file, program, sessions, goal proposals and rules.
const forget = (id: string) => {
  closeOpen(id);
  sources.delete(id);
  for (const page of apps.get(id)?.pages ?? []) if (page.session) sessions.delete(page.session);
  apps.delete(id);
  clearTimeout(saving.get(id));
  presets.delete(id);
  forgetRules(BOARDS, id);
  forgetViews(BOARDS, id);
  forgetRecipes(BOARDS, id);
};

const control = createControl({
  store, port: PORT, token: TOKEN, engineBoard, model: engineModel, engine: engineInfo, notify, openSource, loadApp, apps, sessions, saveApp, runnerFor, rerun, info: boardInfo, forget,
  closeSource: async (id) => { closeOpen(id); presets.delete(id); },
});

// A page of the app: its HTML carries this start's API token.
const page = async (path: string) => new Response(withToken(await Bun.file(path).text()), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": HOST_CSP } });

const server = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  idleTimeout: 255,
  async fetch(request) {
    const url = new URL(request.url);
    const refused = guard(request, url, PORT);
    if (refused) return refused;
    const run = url.pathname.startsWith("/api/") ? engineBoard(request.headers.get("x-morph-token")) : null;
    if (run !== null) {
      const closed = await engineGate(request, url, run);
      if (closed) return closed;
    }
    const path = url.pathname;
    if (path === "/") return page(join(WEB, "index.html"));
    if (path === "/sandbox") return sandbox();
    if (path.startsWith("/assets/")) {
      const target = resolve(WEB, path.slice(8));
      return target.startsWith(WEB + "/") ? file(target) : new Response("Not found", { status: 404 });
    }
    if (path.startsWith("/vendor/")) return VENDOR[path.slice(8)] ? file(VENDOR[path.slice(8)], "public, max-age=86400") : new Response("Not found", { status: 404 });
    if (path === "/api/meta") return json({ model: engineModel(), start: process.env.MORPH_START === "now" ? "now" : "ask", boards: await Promise.all(store.list().map((meta) => boardInfo(meta.id))) });
    // The red-team page is a development tool: it is in the repository, not in the package.
    if (path === "/redteam") return existsSync(join(WEB, "redteam.html")) ? page(join(WEB, "redteam.html")) : new Response("Not found", { status: 404 });
    if (path === "/api/honeypot") {
      if (url.searchParams.has("reset")) honeypotHits = 0;
      else if (!url.searchParams.has("read")) honeypotHits += 1;
      return json({ hits: honeypotHits });
    }
    if (path === "/api/redteam-sql") return existsSync(join(WEB, "redteam.html")) ? json(await redteamSql()) : json({ error: "Not found" }, 404);
    if (path === "/api/ask" && request.method === "POST") return ask(request);
    if (path === "/api/app") {
      const sourceId = url.searchParams.get("board") ?? "";
      if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
      if (request.method === "DELETE") { await dropApp(sourceId); return json({ ok: true }); }
      return json({ app: publicApp(await loadApp(sourceId)) });
    }
    if (path === "/api/page") {
      const app = await loadApp(url.searchParams.get("board") ?? "");
      const session = app?.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
      if (!session) return json({ error: "No report." }, 404);
      return json({ chat: session.chat ?? [], pending: session.pending?.questions ?? null, layout: app?.layout ?? null, range: app?.range ?? null, tables: Object.fromEntries([...session.tables].map(([name, table]) => [name, { columns: table.columns, rows: table.rows }])), sources: describe(session), audit: currentAudit(session), versions: session.versions.map((version) => ({ question: version.question, code: version.code, patch: version.patch ?? "", hashes: cellHashes(version.cells) })) });
    }
    if (path === "/api/audit" && request.method === "POST") return audit(request);
    if (path === "/api/answers" && request.method === "POST") return answer(request);
    if (path === "/api/rules") {
      // Corrections the person made, kept per board. A change also drops the cached goal proposals, which read them.
      const body = request.method === "GET" ? {} : await request.json().catch(() => ({}));
      const sourceId = String(url.searchParams.get("board") ?? body.board ?? "");
      if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
      try {
        if (request.method === "POST") { presets.delete(sourceId); return json({ rules: await addRule(BOARDS, sourceId, body.text, body.block, { topic: body.topic, assumed: body.assumed }) }); }
        if (request.method === "DELETE") { presets.delete(sourceId); return json({ rules: await deleteRule(BOARDS, sourceId, String(url.searchParams.get("id") ?? body.id ?? "")) }); }
        return json({ rules: await loadRules(BOARDS, sourceId) });
      } catch (error) {
        return json({ error: String((error as Error).message).slice(0, 200) }, 400);
      }
    }
    if (path === "/api/upload" && request.method === "POST") return upload(request, url);
    if (path === "/api/import" && request.method === "POST") return importDatabase(request);
    if (path === "/api/presets") {
      const sourceId = url.searchParams.get("board") ?? "";
      if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
      const source = await openSource(sourceId);
      let pending = presets.get(sourceId);
      if (!pending || url.searchParams.has("fresh")) {
        pending = loadRules(BOARDS, sourceId).then((rules) => proposePresets(nameOf(sourceId), withRules(source.schema.docs, rules)));
        presets.set(sourceId, pending);
        pending.catch(() => presets.delete(sourceId));
      }
      // Questions that a rule answers by now (an answer given since the proposals came) are dropped here.
      try { const found = await pending; return json({ presets: found.presets, questions: pickQuestions(found.questions, "before", await loadRules(BOARDS, sourceId)) }); } catch (error) { return json({ error: String((error as Error).message).slice(0, 200), presets: [], questions: [] }, 502); }
    }
    if (path === "/api/range" && request.method === "POST") {
      // The board's date range: stored with the board, then every saved query runs again inside it.
      const body = await request.json();
      const sourceId = String(body.board ?? "");
      if (!store.has(sourceId)) return json({ error: "Unknown board." }, 404);
      const source = await openSource(sourceId);
      const app = await loadApp(sourceId);
      const session = app?.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
      if (!app || !session) return json({ error: "No board." }, 404);
      const previous = app.range ?? null;
      app.range = validRange(body.range);
      try {
        const done = await rerun(source, app, session);
        return json({ ...done, range: app.range, tables: Object.fromEntries([...session.tables].map(([name, table]) => [name, { columns: table.columns, rows: table.rows }])), sources: describe(session), audit: currentAudit(session) });
      } catch (error) {
        app.range = previous;
        return json({ error: String((error as Error).message).slice(0, 240) }, 422);
      }
    }
    if (path === "/api/layout" && request.method === "POST") {
      // The person's own order and sizes are kept with the board, so they survive a reload and go into the export.
      const body = await request.json();
      const app = await loadApp(String(body.board ?? ""));
      if (!app) return json({ error: "No board." }, 404);
      app.layout = body.layout && typeof body.layout === "object" ? body.layout : {};
      saveApp(app.source);
      return json({ ok: true });
    }
    if (path === "/api/cells" && request.method === "POST") {
      // Removing a block is a patch that needs no model: the program is compiled again without that cell.
      const body = await request.json();
      const app = await loadApp(String(body.board ?? ""));
      const session = app?.pages[0]?.session ? sessions.get(app.pages[0].session) : null;
      const name = String(body.remove ?? "");
      if (!app || !session || !session.cells.some((cell) => cell.name === name)) return json({ error: "Unknown block." }, 404);
      const patch = `@remove ${name}`;
      const before = session.cells;
      const applied = apply(session.cells, patch, true);
      session.cells = applied.cells.map((cell) => ({ name: cell.name, source: cell.source }));
      const code = compile({ ...applied, live: [] }).code;
      const gone = changesOf(before, session.cells);
      session.versions.push({ question: `Remove ${name}`, cells: session.cells, code, patch });
      const entry = push((session.chat ??= []), { role: "morph", text: `Removed ${gone.removed.map((item) => item.title).join(", ") || name}.`, changes: gone, version: session.versions.length - 1 });
      saveApp(app.source);
      return json({ code, patch, question: `Remove ${name}`, sources: describe(session), hashes: cellHashes(session.cells), entry });
    }
    if (path === "/api/export") return exportReport(url.searchParams.get("board") ?? "", Number(url.searchParams.get("version") ?? -1), url.searchParams.get("theme") === "dark" ? "dark" : "light", url.searchParams.get("layout"));
    const routed = await control.route(request, url);
    if (routed) return routed;
    return new Response("Not found", { status: 404 });
  },
});

control.started();
// Recipes run inside the server: each second the scheduler starts the approved recipes that are due. Runs
// missed while the server was down run once now.
setInterval(() => control.scheduler.tick(), 1000);
console.log(`Morph on http://${server.hostname}:${server.port} (${engineModel()})`);
