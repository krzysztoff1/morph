// The HTTP surface that the `morph` command line (and so an open Claude Code session) talks to: list,
// make, rename, pin and delete boards, read a board's data, run a query, read and write its program, push
// rows. Every change to a board is also sent on /api/events, so an open page shows it without a reload.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BOARD_ID, cleanName, type Origin, type Store } from "./boards";
import { approval, createScheduler, stopRecipes, isApproved, loadRecipes, logRun, makeRecipe, recipeHash, runCommand, saveRecipes, updateRecipes, withoutApproval, type Recipe } from "./recipes";
import { describe, type Session } from "./agent";
import { currentAudit } from "./audit";
import { QueryError } from "./db";
import { apply, compile, serialise, type Cell } from "./document";
import { queryEvent } from "./engine/hub";
import { copyTables, pushTable, TABLE_NAME, writeLock, type PushFormat } from "./push";
import { addRule, deleteRule, loadRules, withRules } from "./rules";
import { lintBoard, probeUndated } from "./lint";
import { checkAlert, loadAlerts, makeAlert, newFindings, readValue, saveAlerts, type Notice } from "./alerts";
import { mapTables, mapViews, sameColumns } from "./like";
import { cleanSql, describeViews, loadViews, prelude, putView, saveViews, VIEW_NAME, viewDocs } from "./views";

import type { Runner } from "./agent";
export type Host = {
  store: Store;
  port: number;
  token: string;
  model: () => string;
  engine?: () => { name: string; rights: string | null; ready: boolean };
  openSource: (id: string) => Promise<any>;
  closeSource: (id: string) => Promise<void>;
  loadApp: (id: string) => Promise<any | null>;
  apps: Map<string, any>;
  sessions: Map<string, Session>;
  saveApp: (id: string) => void;
  runnerFor: (source: any, app: any) => Runner;
  rerun: (source: any, app: any, session: Session) => Promise<{ queries: number; ms: number }>;
  info: (id: string) => Promise<any>;
  forget: (id: string) => void;
  // The board of an engine run, for an engine token; null for the person's token.
  engineBoard?: (token: string | null) => string | null;
  // Shows a notice on the person's desktop. Without it, notices go only to open pages.
  notify?: (notice: Notice) => void;
  recipeLimits?: { timeoutMs?: number; maxBytes?: number };
};

const BRIEF = "Build the board for this data.";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (message: string, status = 400) => json({ error: message }, status);
const titleOf = (source: string) => source.match(/\btitle=(?:"([^"]*)"|\{`([^`]*)`\})/)?.slice(1).find((part) => part !== undefined) ?? null;
const reads = (source: string) => [...new Set([...source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)].map((match) => match[1]))];

// The parts of a board that a client needs: the program, its blocks and the queries they read.
export const boardView = (id: string, session: Session | null) => {
  const cells = session?.cells ?? [];
  const tables = session?.tables ?? new Map();
  const audit = session ? currentAudit(session as any)?.blocks ?? {} : {};
  const verdict = (name: string) => {
    const entry = audit[name];
    return entry ? { verdict: entry.verdict, definition: entry.definition, problem: entry.problem || null, fix: entry.fix || null } : null;
  };
  return {
    id,
    version: session ? session.versions.length - 1 : -1,
    blocks: cells.map((cell) => ({ name: cell.name, title: titleOf(cell.source), reads: reads(cell.source), audit: verdict(cell.name) })),
    queries: Object.fromEntries([...tables].map(([name, table]) => [name, { title: table.title, sql: table.sql, columns: table.columns, rows: table.rows.length, own: Boolean(table.own) }])),
    program: serialise(cells),
    stale: (session as any)?.stale ?? null,
  };
};

// Checks a new set of cells before it replaces the board: it must compile to a program that parses,
// and every data.<name> it reads must be loaded. Returns the compiled code or an error.
export const check = (cells: Cell[], tables: Map<string, unknown>) => {
  if (!cells.length) return { error: "The board would have no blocks." };
  const missing = [...new Set(cells.flatMap((cell) => reads(cell.source)))].filter((name) => !tables.has(name));
  if (missing.length) return { error: `The program reads ${missing.map((name) => `data.${name}`).join(", ")}, but no query with that name is saved. Run it first: morph query <board> --name <name> "<sql>". Saved: ${[...tables.keys()].map((name) => `data.${name}`).join(", ") || "nothing"}.` };
  const code = compile({ cells, live: [], streaming: null }).code;
  try {
    new Function(`"use strict";${code}`);
  } catch (error) {
    return { error: `The program does not compile: ${(error as Error).message}` };
  }
  return { code };
};

// A recipe as clients see it: everything, its approval state, and the hash an approval must name.
export const publicRecipe = (recipe: any) => ({ ...recipe, hash: recipeHash(recipe), approval: approval(recipe), stale: Boolean(recipe.lastError) });

export const createControl = (host: Host) => {
  const recipeLimits = host.recipeLimits ?? { timeoutMs: Number(process.env.MORPH_RECIPE_TIMEOUT_MS ?? 60000), maxBytes: Number(process.env.MORPH_RECIPE_MAX_BYTES ?? 16 * 1024 * 1024) };
  const encoder = new TextEncoder();
  // What an open page found when it ran a version of a board: errors and blocks that draw nothing.
  // `looked` is the window it was drawn in, or null when the page could run the program but not look at it.
  const health = new Map<string, { version: number; problems: string[]; looked: string | null }>();
  // With the source, each block also carries what the host's own check found in it (src/lint.ts): no model.
  const findingsOf = (id: string, session: Session | null, source?: any) => {
    const schema = source?.schema;
    return schema && session?.cells.length ? lintBoard({ cells: session.cells, tables: session.tables, traps: schema.traps ?? [], ranges: schema.ranges ?? {}, tableNames: (schema.tables ?? []).map((table: any) => table.name), views: loadViews(store.root, id) }) : [];
  };
  const view = (id: string, session: Session | null, source?: any) => {
    const found = health.get(id);
    const board = boardView(id, session);
    const findings = findingsOf(id, session, source);
    return { ...board, blocks: board.blocks.map((block) => ({ ...block, lint: findings.filter((item) => item.block === block.name).map(({ level, code, text }) => ({ level, code, text })) })), tabs: clients.size, checked: found && found.version === board.version ? found.problems : null, looked: found && found.version === board.version ? found.looked : null };
  };
  const clients = new Set<ReadableStreamDefaultController>();
  const broadcast = (event: Record<string, unknown>) => {
    const bytes = encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
    for (const client of clients) {
      try { client.enqueue(bytes); } catch { clients.delete(client); }
    }
  };
  // A comment line now and then keeps the stream open through the server's idle timeout.
  const ping = setInterval(() => {
    const bytes = encoder.encode(": ping\n\n");
    for (const client of clients) {
      try { client.enqueue(bytes); } catch { clients.delete(client); }
    }
  }, 20000);
  ping.unref?.();

  const events = () => {
    let self: ReadableStreamDefaultController;
    const stream = new ReadableStream({
      start(controller) {
        self = controller;
        clients.add(controller);
        controller.enqueue(encoder.encode(": connected\n\n"));
      },
      cancel() { clients.delete(self); },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
  };

  const { store } = host;
  // A board's program, made on first use when `create` is set (as the first ask does).
  const board = async (id: string, create: boolean) => {
    if (!store.has(id)) return null;
    const source = await host.openSource(id);
    let app = await host.loadApp(id);
    if (!app && !create) return { source, app: null, session: null };
    if (!app) {
      app = { source: id, name: store.meta(id).name, tagline: "", pages: [] };
      host.apps.set(id, app);
    }
    let page = app.pages[0];
    if (!page && !create) return { source, app, session: null };
    if (!page) {
      page = { id: "report", title: store.meta(id).name, icon: "chart", brief: BRIEF, session: null };
      app.pages.push(page);
    }
    let session = page.session ? host.sessions.get(page.session) ?? null : null;
    if (!session && !create) return { source, app, session: null };
    if (!session) {
      session = { id: crypto.randomUUID(), source: id, cells: [], responseId: null, versions: [], tables: new Map(), page: { brief: page.brief } };
      host.sessions.set(session.id, session);
      page.session = session.id;
    }
    return { source, app, session: session! };
  };

  const commit = (id: string, session: Session, cells: Cell[], text: string, question: string, source?: any) => {
    const checked = check(cells, session.tables);
    if ("error" in checked) return fail(checked.error!, 422);
    session.cells = cells.map(({ name, source }) => ({ name, source }));
    (session as any).stale = null;
    session.versions.push({ question, cells: session.cells, code: checked.code!, patch: text });
    host.saveApp(id);
    broadcast({ type: "board", id, version: session.versions.length - 1 });
    return json(view(id, session, source));
  };

  const write = async (id: string, request: Request, patch: boolean) => {
    const body = await request.json().catch(() => null);
    const text = String(body?.program ?? body?.patch ?? "");
    if (!text.trim()) return fail(patch ? "No patch directives." : "No program.");
    const found = await board(id, !patch);
    if (!found) return fail("Unknown board.", 404);
    if (!found.session?.cells.length && patch) return fail("This board has no program yet. Write one first: morph board write <id>.", 404);
    const session = found.session!;
    const base = patch ? session.cells : [];
    if (patch && !/^@(replace|edit|insert|remove|clear)\b/m.test(text)) return fail("A patch needs @replace, @edit, @insert, @remove or @clear directives.");
    const applied = apply(base, text, true);
    // An edit that does not apply changes nothing: the whole patch is refused, so no half of it lands.
    if (applied.errors.length) return fail(`The patch was not applied:\n${applied.errors.map((line) => `  ${line}`).join("\n")}`, 422);
    const question = String(body?.note ?? "").slice(0, 200) || (patch ? "Patched from the command line" : "Written from the command line");
    return commit(id, session, applied.cells, text, question, found.source);
  };

  // ---------- alerts and notices ----------

  // A notice goes to the desktop and to every open page.
  const tell = (id: string, text: string) => {
    const notice = { title: `Morph: ${store.meta(id).name}`, text };
    broadcast({ type: "alert", id, ...notice });
    try { host.notify?.(notice); } catch (error) { console.warn("[notify]", error); }
  };
  // An alert reads the whole data, not the date range that the page shows now.
  const alertRun = async (id: string) => {
    const source = await host.openSource(id);
    return (sql: string) => source.db.query(sql, 2, prelude(loadViews(store.root, id)));
  };
  // Every alert of a board, after its data changed. The file is read again before the write, so an alert that was
  // added or removed during the queries stays as the person left it.
  const checkAlerts = async (id: string) => {
    const alerts = loadAlerts(store.root, id);
    if (!alerts.length) return;
    const run = await alertRun(id);
    const checked = await Promise.all(alerts.map((alert) => checkAlert(alert, run)));
    if (!store.has(id)) return;
    const same = (a: { id: string; created: string }, b: { id: string; created: string }) => a.id === b.id && a.created === b.created;
    const current = loadAlerts(store.root, id);
    saveAlerts(store.root, id, current.map((alert) => checked.find((item) => same(item.alert, alert))?.alert ?? alert));
    for (const { alert, notice } of checked) if (notice && current.some((item) => same(item, alert))) tell(id, notice.text);
  };
  // Runs `change` (new rows) and then says what the change broke: alerts, and data checks that a block did not
  // have before. A notice that fails never fails the change.
  const watched = async <T>(id: string, change: () => Promise<T>): Promise<T> => {
    const now = async () => { const found = store.has(id) ? await board(id, false) : null; return found?.session?.versions.length ? findingsOf(id, found.session, found.source) : null; };
    const before = await now().catch(() => null);
    const result = await change();
    try {
      const after = before && await now();
      if (before && after) for (const item of newFindings(before, after)) tell(id, `A data check started to fail in the block "${item.block}": ${item.text}.`);
      await checkAlerts(id);
    } catch (error) { console.warn(`[alerts] ${id}`, String((error as Error).message).slice(0, 200)); }
    return result;
  };
  const alertRoute = async (id: string, alertId: string, request: Request) => {
    if (!store.has(id)) return fail("Unknown board.", 404);
    const method = request.method;
    if (!alertId && method === "GET") return json({ alerts: loadAlerts(store.root, id) });
    if (runBoard(request) !== null) return fail("A board turn cannot change the board's alerts.", 403);
    if (alertId === "test" && method === "POST") { tell(id, "This is a test notice. Alerts of this board look like this."); return json({ ok: true, desktop: Boolean(host.notify) && process.env.MORPH_NOTIFY !== "off" }); }
    if (!alertId && method === "POST") {
      const body = await request.json().catch(() => ({}));
      let alert;
      try { alert = makeAlert(body, loadAlerts(store.root, id)); } catch (error) { return fail((error as Error).message); }
      // It must run now. The first check sets the state with no notice: the person who adds it sees the answer.
      try { readValue(await (await alertRun(id))(alert.sql)); } catch (error) { return fail(`The alert's SQL does not work: ${String((error as Error).message).slice(0, 300)}`, 422); }
      alert = (await checkAlert(alert, await alertRun(id))).alert;
      saveAlerts(store.root, id, [...loadAlerts(store.root, id).filter((item) => item.id !== alert.id), alert]);
      broadcast({ type: "boards" });
      return json(alert);
    }
    if (alertId && method === "DELETE") {
      const alerts = loadAlerts(store.root, id);
      if (!alerts.some((item) => item.id === alertId)) return fail(`No alert ${alertId} on this board.`, 404);
      saveAlerts(store.root, id, alerts.filter((item) => item.id !== alertId));
      broadcast({ type: "boards" });
      return json({ ok: true, removed: alertId });
    }
    return fail("Method not allowed.", 405);
  };

  let queries = 0;
  const query = async (request: Request) => {
    const body = await request.json().catch(() => null);
    const id = String(body?.board ?? "");
    const sql = String(body?.sql ?? "");
    const name = body?.name ? String(body.name) : "";
    if (name && !/^[A-Za-z_]\w{0,62}$/.test(name)) return fail("Query name: letters, digits and _, starting with a letter or _.");
    const found = await board(id, Boolean(name));
    if (!found) return fail("Unknown board.", 404);
    const own = body?.range === "own";
    const title = String(body?.title ?? name).slice(0, 120);
    const event = { id: `q${++queries}`, name, title };
    if (name) queryEvent(id, { ...event, state: "running", sql });
    try {
      const runner = found.app ? host.runnerFor(found.source, found.app) : null;
      const result = runner ? await runner.query(sql, own) : await found.source.db.query(sql, undefined, prelude(loadViews(store.root, id)));
      if (name) {
        // What the query does with rows that have no date, measured on the data, for the data check.
        const schema = found.source.schema;
        const undated = runner?.probe && schema ? await probeUndated(sql, schema.traps ?? [], (schema.tables ?? []).map((table: any) => table.name), (text, views) => runner.probe!(text, views), loadViews(store.root, id)) : undefined;
        found.session!.tables.set(name, { columns: result.columns, rows: result.rows, sql, title, ms: result.ms, own, ...(result.truncated ? { truncated: true } : {}), ...(undated ? { undated } : {}) });
        host.saveApp(id);
        queryEvent(id, { ...event, state: "done", columns: result.columns, rows: result.rows, ms: result.ms });
      }
      const limit = Math.max(0, Math.min(Number(body?.limit ?? 40) || 0, 5000));
      return json({ columns: result.columns, rows: result.rows.slice(0, limit), row_count: result.rows.length, ms: result.ms, truncated: result.truncated, saved: name ? `data.${name}` : null });
    } catch (error) {
      if (name) queryEvent(id, { ...event, state: "error", error: String((error as Error).message) });
      if (error instanceof QueryError) return fail(error.message, 422);
      throw error;
    }
  };

  // The one way rows get into a board: from a client's push and from a recipe's run. Writes to one board run
  // one after another; the read-only handle is closed for the write and dropped again after it, so no read
  // handle from before the write stays cached. Rows for a board that does not exist make it (pushes only).
  // Then the board's saved queries run again, so the new rows show without a model call; when they no
  // longer run, the board is marked stale instead of showing old rows as current.
  const pushRows = (id: string, table: string, text: string, format: PushFormat, origin: Omit<Origin, "at">, mode: "replace" | "append" = "replace", create = true) => watched(id, () => loadRows(id, table, text, format, origin, mode, create));
  const loadRows = async (id: string, table: string, text: string, format: PushFormat, origin: Omit<Origin, "at">, mode: "replace" | "append", create: boolean) => {
    let fresh = false;
    const result = await writeLock(id, async () => {
      fresh = !store.has(id);
      if (fresh && !create) throw new Error("Unknown board.");
      if (fresh) {
        rmSync(store.dir(id), { recursive: true, force: true });
        await store.create("", id);
      }
      await host.closeSource(id);
      try {
        return await pushTable(store.data(id), table, text, format, mode);
      } catch (error) {
        if (fresh) rmSync(store.dir(id), { recursive: true, force: true });
        throw error;
      } finally {
        await host.closeSource(id);
      }
    });
    store.setOrigin(id, table, origin);
    const found = await board(id, false);
    let refreshed = null;
    if (found?.app && found.session?.versions.length) {
      const session = found.session as Session & { stale?: { at: string; error: string } | null };
      try {
        refreshed = await host.rerun(found.source, found.app, session);
        session.stale = null;
        // Only the rows changed: the page shows them, but does not send the board to a check (a model call).
        broadcast({ type: "board", id, version: session.versions.length - 1, data: true });
      } catch (error) {
        const message = String((error as Error).message).slice(0, 300);
        if (!session.stale) tell(id, `New rows came, but a saved query no longer runs, so the board shows old rows: ${message}`);
        session.stale = { at: new Date().toISOString(), error: message };
        refreshed = { error: message };
        broadcast({ type: "stale", id, error: message });
      }
    }
    broadcast({ type: "boards" });
    return { board: id, created: fresh, ...result, refreshed };
  };

  const push = async (request: Request, url: URL) => {
    const id = url.searchParams.get("board") ?? "";
    const table = url.searchParams.get("table") ?? "";
    const asked = url.searchParams.get("format");
    const format: PushFormat = asked === "csv" || asked === "ndjson" ? asked : "json";
    if (!BOARD_ID.test(id)) return fail("Board id: lower case letters, digits and -.");
    if (!TABLE_NAME.test(table)) return fail("Table name: lower case letters, digits and _, starting with a letter or _.");
    const body = await request.json().catch(() => null);
    if (typeof body?.text !== "string") return fail("Send the rows as {\"text\": \"...\"}.");
    try {
      // A lookup table stays editable in the page when its rows come again (from the page's editor or a push).
      const editable = url.searchParams.get("editable") === "1" || (store.has(id) && store.meta(id).origins?.[table]?.kind === "lookup");
      if (editable && body.text.length > 512 * 1024) return fail("An editable table is a small lookup: at most 512 KB of rows.");
      return json(await pushRows(id, table, body.text, format, editable ? { kind: "lookup", from: url.searchParams.get("from")?.slice(0, 120) || "edited in the page" } : { kind: "pushed", from: url.searchParams.get("from")?.slice(0, 120) || "pushed rows" }));
    } catch (error) {
      return fail(String((error as Error).message).slice(0, 400), 422);
    }
  };

  // ---------- recipes ----------

  // One run of a recipe. A recipe that is not approved (or whose command changed since) never runs. A failed
  // run keeps the table's old rows; the recipe keeps the error, which marks the table stale.
  const runRecipe = async (id: string, recipeId: string, by: string) => {
    const find = () => loadRecipes(store.root, id).find((item) => item.id === recipeId);
    const recipe = find();
    if (!recipe) throw new Error("Unknown recipe.");
    if (!isApproved(recipe)) throw new Error("This recipe is not approved, so it does not run. The person approves it in the page or with morph recipe approve.");
    const hash = recipeHash(recipe);
    const ran = await runCommand(recipe.command, recipe.cwd, { ...recipeLimits, board: id });
    let outcome: { ok: boolean; rows?: number; error?: string };
    if (!ran.ok) outcome = { ok: false, error: ran.error };
    else {
      try {
        const result: any = await pushRows(id, recipe.table, ran.text, recipe.format, { kind: "recipe", from: recipe.id }, recipe.mode, false);
        outcome = { ok: true, rows: result.rows };
      } catch (error) {
        outcome = { ok: false, error: `The output did not load: ${String((error as Error).message).slice(0, 300)}` };
      }
    }
    // The board or the recipe may be gone, or the recipe changed, while the command ran.
    if (store.has(id)) {
      const at = new Date().toISOString();
      updateRecipes(store.root, id, (recipes) => recipes.map((item) => (item.id === recipeId ? { ...item, lastRun: at, ...(outcome.ok ? { lastOk: at, lastError: null, rows: outcome.rows ?? null } : { lastError: outcome.error ?? "failed" }) } : item)));
      logRun(store.root, id, { recipe: recipeId, table: recipe.table, hash, by, ok: outcome.ok, ms: ran.ms, rows: outcome.rows ?? null, error: outcome.error ?? null });
      broadcast({ type: "recipe", id, recipe: recipeId, ok: outcome.ok });
      if (!outcome.ok) broadcast({ type: "boards" });
      // Only the first failure in a row is news.
      if (!outcome.ok && !recipe.lastError) tell(id, `The recipe for ${recipe.table} failed, so the board shows old rows: ${outcome.error}`);
    }
    return outcome;
  };
  const scheduler = createScheduler(() => store.ids(), (id) => loadRecipes(store.root, id), runRecipe);

  // Who sent a request: an engine run has its own token (the server lets it reach only read routes of its board).
  const runBoard = (request: Request) => host.engineBoard?.(request.headers.get("x-morph-token")) ?? null;
  const sender = (request: Request) => (runBoard(request) !== null ? "engine" : request.headers.get("x-morph-client") === "cli" ? "cli" : "page");

  // Reviews that the command line asked for: `done` turns true when the person closes the dialog, with yes or no.
  const reviews = new Map<string, { n: number; done: boolean }>();

  const recipeRoute = async (id: string, rest: string, request: Request) => {
    if (!store.has(id)) return fail("Unknown board.", 404);
    const method = request.method;
    // The body is read before any recipe is: what is checked and written below is the recipe as it is
    // after the wait, never a copy from before it.
    const body = method === "GET" ? {} : (await request.json().catch(() => ({}))) ?? {};
    const list = () => loadRecipes(store.root, id);
    if (!rest && method === "GET") return json({ recipes: list().map(publicRecipe) });
    if (!rest && method === "POST") {
      let recipe;
      try { recipe = makeRecipe(body, sender(request), TABLE_NAME); } catch (error) { return fail((error as Error).message); }
      // A recipe for a table that has one replaces it, and starts unapproved like any new recipe.
      updateRecipes(store.root, id, (recipes) => [...recipes.filter((item) => item.id !== recipe.id), recipe]);
      broadcast({ type: "boards" });
      return json(publicRecipe(recipe));
    }
    // A review only shows the dialog and waits for it. It approves nothing: each approval is its own request below.
    if (rest === "/review" && method === "GET") return json({ ...(reviews.get(id) ?? { n: 0, done: true }), recipes: list().map(publicRecipe) });
    if (rest === "/review" && method === "POST") {
      const recipes = list().map(publicRecipe);
      const waiting = recipes.filter((item) => item.approval !== "approved");
      const url = `http://127.0.0.1:${host.port}/?board=${encodeURIComponent(id)}&review`;
      const review = { n: (reviews.get(id)?.n ?? 0) + 1, done: !waiting.length };
      reviews.set(id, review);
      if (waiting.length) {
        broadcast({ type: "review", id });
        // The dialog may be in a tab that is not in front.
        try { host.notify?.({ title: `Morph: ${store.meta(id).name}`, text: waiting.length === 1 ? `The recipe for ${waiting[0].table} waits for your approval.` : `${waiting.length} recipes wait for your approval.` }); } catch (error) { console.warn("[notify]", error); }
      }
      return json({ ...review, recipes, tabs: clients.size, url });
    }
    if (rest === "/review/done" && method === "POST") {
      const review = reviews.get(id);
      if (review) review.done = true;
      broadcast({ type: "review", id, done: true });
      return json({ ok: true });
    }
    const [, recipeId, action] = rest.match(/^\/([a-z_][a-z0-9_]*)(\/approve|\/run)?$/) ?? [];
    if (!recipeId || !list().some((item) => item.id === recipeId)) return fail("Unknown recipe.", 404);
    if (!action && method === "DELETE") {
      updateRecipes(store.root, id, (recipes) => recipes.filter((item) => item.id !== recipeId));
      broadcast({ type: "boards" });
      return json({ ok: true, removed: recipeId });
    }
    if (action === "/approve" && method === "POST") {
      // The approval names the hash of the command the person saw. A hash that does not match the recipe as
      // it is now (the command changed after it was shown) approves nothing. The headless engine never approves.
      const by = sender(request);
      if (by === "engine") return fail("The headless engine cannot approve a recipe. The person approves it.", 403);
      let approved: Recipe | null = null;
      updateRecipes(store.root, id, (recipes) => recipes.map((item) => {
        if (item.id !== recipeId || String(body?.hash ?? "") !== recipeHash(item)) return item;
        approved = { ...item, approvedHash: recipeHash(item), approvedBy: by as "page" | "cli", approvedAt: new Date().toISOString() };
        return approved;
      }));
      if (!approved) return fail("The command changed since it was shown. Look at it again before you approve.", 409);
      logRun(store.root, id, { recipe: recipeId, event: "approved", by, hash: recipeHash(approved) });
      broadcast({ type: "boards" });
      scheduler.tick();
      return json(publicRecipe(approved));
    }
    if (action === "/run" && method === "POST") {
      const recipe = list().find((item) => item.id === recipeId)!;
      if (!isApproved(recipe)) return fail("This recipe is not approved, so it does not run. The person approves it in the page or with morph recipe approve.", 409);
      const run = scheduler.runNow(id, recipeId, sender(request));
      if (!run) return fail("This recipe is already running.", 409);
      try {
        const outcome = await run;
        return json({ ...outcome, recipe: publicRecipe(list().find((item) => item.id === recipeId) ?? recipe) }, outcome.ok ? 200 : 422);
      } catch (error) {
        return fail((error as Error).message, 409);
      }
    }
    return fail("Method not allowed.", 405);
  };

  // ---------- views ----------

  // The board's saved queries run again after a change of its views (or its rows): same blocks, new numbers. When
  // they no longer run, the board is marked stale instead of showing old rows as current.
  const refreshBoard = async (id: string) => {
    const found = await board(id, false);
    if (!found?.app || !found.session?.versions.length) return null;
    const session = found.session as Session & { stale?: { at: string; error: string } | null };
    try {
      const done = await host.rerun(found.source, found.app, session);
      session.stale = null;
      broadcast({ type: "board", id, version: session.versions.length - 1, data: true });
      return done;
    } catch (error) {
      const message = String((error as Error).message).slice(0, 300);
      session.stale = { at: new Date().toISOString(), error: message };
      broadcast({ type: "stale", id, error: message });
      return { error: message };
    }
  };
  const readers = (id: string, name: string, views = loadViews(store.root, id)) => {
    const uses = (sql: string) => new RegExp(`(^|[^\\w"])"?${name}"?([^\\w"]|$)`, "i").test(sql);
    const session = host.sessions.get(host.apps.get(id)?.pages?.[0]?.session ?? "");
    return [...views.filter((view) => view.name !== name && uses(view.sql)).map((view) => `view ${view.name}`), ...[...(session?.tables ?? [])].filter(([, table]) => uses(table.sql)).map(([query]) => `data.${query}`)];
  };
  const viewRoute = async (id: string, name: string, request: Request) => {
    if (!store.has(id)) return fail("Unknown board.", 404);
    const method = request.method;
    const source = await host.openSource(id);
    const views = loadViews(store.root, id);
    if (!name && method === "GET") return json({ views: await describeViews(source.db, views) });
    if (!name && method === "POST") {
      // Views are the person's (or their agent's) SQL; a headless board turn only reads them.
      if (runBoard(request) !== null) return fail("A board turn cannot change the board's views.", 403);
      const body = await request.json().catch(() => ({}));
      const viewName = String(body?.name ?? "");
      const sql = cleanSql(body?.sql);
      if (!VIEW_NAME.test(viewName)) return fail("View name: lower case letters, digits and _, starting with a letter or _.");
      if ((source.schema?.tables ?? []).some((table: any) => table.name === viewName)) return fail(`${viewName} is a table of this board. Give the view another name.`);
      if (!sql) return fail("A view needs its SQL: one SELECT.");
      let next;
      try { next = putView(views, viewName, sql); } catch (error) { return fail((error as Error).message); }
      const index = next.findIndex((view) => view.name === viewName);
      // One read-only SELECT, checked as any query is; then every view is described with the new one in place.
      try { await source.db.query(sql, 1, prelude(next.slice(0, index))); } catch (error) { return fail(`The view's SQL does not run: ${String((error as Error).message).slice(0, 400)}`, 422); }
      const described = await describeViews(source.db, next);
      // A view that was broken before stays the person's to fix; one that this change breaks refuses the change.
      const before = new Set((await describeViews(source.db, views)).filter((view) => view.error).map((view) => view.name));
      const broken = described.filter((view) => view.error && (view.name === viewName || !before.has(view.name)));
      if (broken.length) return fail(`With this view, ${broken.map((view) => `${view.name} does not run: ${view.error}`).join("; ")}`, 422);
      saveViews(store.root, id, next);
      const refreshed = await refreshBoard(id);
      broadcast({ type: "boards" });
      return json({ view: described[index], views: described, refreshed });
    }
    if (name && method === "DELETE") {
      if (runBoard(request) !== null) return fail("A board turn cannot change the board's views.", 403);
      if (!views.some((view) => view.name === name)) return fail(`No view ${name} on this board.`, 404);
      const used = readers(id, name, views);
      if (used.length) return fail(`${used.join(", ")} read${used.length === 1 ? "s" : ""} the view ${name}. Change ${used.length === 1 ? "it" : "them"} first, or keep the view.`, 409);
      saveViews(store.root, id, views.filter((view) => view.name !== name));
      broadcast({ type: "boards" });
      return json({ ok: true, removed: name });
    }
    return fail("Method not allowed.", 405);
  };

  // A board as the command line lists it: what the page knows, and its program's version and blocks.
  const summary = async (meta: { id: string }) => {
    const info = await host.info(meta.id);
    const found = await board(meta.id, false).catch(() => null);
    return { ...info, board: found?.session?.versions.length ? { version: found.session.versions.length - 1, blocks: found.session.cells.length } : null, app: undefined };
  };

  // A new board: empty, or on a copy of another board's data. A copy (not a shared file) keeps boards
  // apart: rows pushed to one, or a recipe's run, never change the other, and no lock spans two boards.
  const create = async (request: Request) => {
    const body = await request.json().catch(() => null);
    const name = cleanName(body?.name);
    if (!name) return fail("A board needs a name.");
    const from = body?.from ? String(body.from) : null;
    if (from && !store.has(from)) return fail(`No board ${from} to copy the data from.`, 404);
    const meta = await store.create(name);
    if (from) {
      await writeLock(from, async () => {
        store.copyData(from, meta.id);
        const rules = join(store.dir(from), "rules.json");
        if (existsSync(rules)) copyFileSync(rules, join(store.dir(meta.id), "rules.json"));
        const views = loadViews(store.root, from);
        if (views.length) saveViews(store.root, meta.id, views);
      });
      // The copy's recipes keep their commands, but each needs its own approval.
      const recipes = loadRecipes(store.root, from);
      if (recipes.length) saveRecipes(store.root, meta.id, withoutApproval(recipes).map((recipe) => ({ ...recipe, lastRun: null, lastOk: null, lastError: null })));
      store.setMeta(meta.id, { origins: Object.fromEntries(Object.entries(store.meta(from).origins).map(([table, origin]) => [table, { ...origin }])) });
    }
    broadcast({ type: "boards" });
    return json(await summary(meta));
  };

  // The rules, views and lookup tables of board `from` on board `id`, which has data of its own. See src/like.ts.
  const like = async (id: string, request: Request) => {
    const body = await request.json().catch(() => null);
    const from = String(body?.from ?? "");
    if (!store.has(id)) return fail("Unknown board.", 404);
    if (!store.has(from)) return fail(`No board ${from} to take the rules, views and lookup tables from.`, 404);
    if (from === id) return fail("A board is already like itself.");
    const [old, own] = [await host.openSource(from), await host.openSource(id)];
    const origins = store.meta(from).origins ?? {};
    const lookup = (name: string) => origins[name]?.kind === "lookup";
    const oldTables: any[] = old.schema.tables;
    const ownNames: string[] = own.schema.tables.map((table: any) => table.name);
    const notes: string[] = [];
    // 1. The lookup tables, with their rows.
    const lookups = oldTables.filter((table) => lookup(table.name));
    const copied = lookups.filter((table) => !ownNames.includes(table.name));
    for (const table of lookups) if (!copied.includes(table)) notes.push(`lookup table ${table.name} was not copied: the board has a table with that name`);
    if (copied.length) {
      // From a copy of the old file: the server holds the file itself open for reading.
      const temp = join(store.home, "uploads", `${crypto.randomUUID()}.duckdb`);
      mkdirSync(join(store.home, "uploads"), { recursive: true });
      try {
        await writeLock(from, async () => { copyFileSync(store.data(from), temp); if (existsSync(`${store.data(from)}.wal`)) copyFileSync(`${store.data(from)}.wal`, `${temp}.wal`); });
        await writeLock(id, async () => {
          await host.closeSource(id);
          try { await copyTables(store.data(id), temp, copied.map((table) => table.name)); } finally { await host.closeSource(id); }
        });
      } finally { for (const part of [temp, `${temp}.wal`]) rmSync(part, { force: true }); }
      for (const table of copied) store.setOrigin(id, table.name, { kind: "lookup", from: origins[table.name].from });
    }
    // 2. The views, on the tables of this board that have the same columns.
    const source = await host.openSource(id);
    const isLookup = new Set(lookups.map((table) => table.name));
    const mapped = mapTables(oldTables.filter((table) => !isLookup.has(table.name)), source.schema.tables.filter((table: any) => !isLookup.has(table.name)));
    notes.push(...mapped.notes);
    const oldViews = loadViews(store.root, from);
    const mine = loadViews(store.root, id);
    const { kept, notes: viewNotes } = await mapViews({ views: oldViews, before: await describeViews(old.db, oldViews), old: oldTables, carried: [...isLookup].filter((name) => source.schema.tables.some((table: any) => table.name === name)), map: mapped.map, taken: source.schema.tables.map((table: any) => table.name), own: mine, describe: (views) => describeViews(source.db, views) });
    notes.push(...viewNotes);
    let views = mine;
    try { for (const view of kept) views = putView(views, view.name, view.sql); } catch (error) { return fail((error as Error).message); }
    if (kept.length) saveViews(store.root, id, views);
    // 3. The rules. An answer that this board already has stays.
    const topics = new Set((await loadRules(store.root, id)).map((rule) => rule.topic).filter(Boolean));
    const renamed = new Map([...mapped.map].filter(([before, after]) => before !== after));
    let rules = 0;
    for (const rule of await loadRules(store.root, from)) {
      if (rule.topic && topics.has(rule.topic)) { notes.push(`the rule "${rule.topic}" was not copied: the board has its own answer`); continue; }
      const text = [...renamed].reduce((words, [before, after]) => words.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${before.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "giu"), after), rule.text);
      await addRule(store.root, id, text, rule.block, { topic: rule.topic, assumed: rule.assumed });
      rules += 1;
    }
    broadcast({ type: "boards" });
    return json({ id, from, rules, tables: Object.fromEntries(mapped.map), lookups: copied.map((table) => ({ name: table.name, rows: table.rows })), views: kept.map((view) => view.name), notes });
  };

  // Boards with a table that has the columns of one of these tables (a new file), and what a new board could take from
  // them. Read from the saved schema notes, so no other board is opened. Nothing is copied.
  const similar = (id: string, tables: any[]) => store.list().filter((meta) => meta.id !== id).flatMap((meta) => {
    let known: any[] = [];
    try { known = JSON.parse(readFileSync(join(store.dir(meta.id), "schema.json"), "utf8")).schema.tables; } catch { return []; }
    const twin = known.find((table) => Array.isArray(table.fields) && table.fields.length > 1 && meta.origins?.[table.name]?.kind !== "lookup" && tables.some((own) => sameColumns(own, table)));
    return twin ? [{ board: meta.id, name: meta.name, table: twin.name, views: loadViews(store.root, meta.id).length, lookups: known.filter((table) => meta.origins?.[table.name]?.kind === "lookup").length }] : [];
    // Those with something to take come first.
  }).sort((a, b) => Number(b.views + b.lookups > 0) - Number(a.views + a.lookups > 0)).slice(0, 3);

  // Rename, pin or unpin a board, or mark it opened now (the top bar lists recent boards first).
  const setMeta = async (id: string, request: Request) => {
    if (!store.has(id)) return fail("Unknown board.", 404);
    const body = await request.json().catch(() => ({}));
    const change: Record<string, unknown> = {};
    if (body?.name !== undefined) {
      const name = cleanName(body.name);
      if (!name) return fail("A board needs a name.");
      change.name = name;
    }
    if (typeof body?.pinned === "boolean") change.pinned = body.pinned;
    if (body?.opened) change.opened = new Date().toISOString();
    const meta = store.setMeta(id, change);
    const app = host.apps.get(id);
    if (app && change.name) app.name = change.name;
    if (change.name || change.pinned !== undefined) broadcast({ type: "boards" });
    return json(meta);
  };

  // Where the command line finds this server and its token when MORPH_URL is not set. It is written
  // only once the port is bound, readable by this user only, and removed at exit if it is still ours.
  const portFile = join(store.home, "server.json");
  const started = () => {
    try {
      mkdirSync(store.home, { recursive: true });
      writeFileSync(portFile, JSON.stringify({ url: `http://127.0.0.1:${host.port}`, pid: process.pid, token: host.token }), { mode: 0o600 });
      chmodSync(portFile, 0o600);
    } catch (error) {
      console.warn("[control] port file not written", error);
    }
  };
  process.on("exit", () => {
    try { if (JSON.parse(readFileSync(portFile, "utf8")).pid === process.pid) rmSync(portFile); } catch { /* gone or not ours */ }
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));

  const route = async (request: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname;
    const method = request.method;
    if (path === "/api/events") return events();
    const run = runBoard(request);
    if (path === "/api/status") return json({ ok: true, name: "morph", url: `http://127.0.0.1:${host.port}`, home: store.home, model: host.model(), engine: host.engine?.() ?? null, boards: run === null ? store.ids() : [run], tabs: clients.size });
    if (path === "/api/boards" && method === "GET") return json({ boards: await Promise.all(store.list().filter((meta) => run === null || meta.id === run).map(summary)) });
    if (path === "/api/boards" && method === "POST") return create(request);
    if (path === "/api/schema") {
      const id = url.searchParams.get("board") ?? "";
      if (!store.has(id)) return fail("Unknown board.", 404);
      const source = await host.openSource(id);
      // The same notes the built-in engine gets: schema notes with trap lines, then the person's saved rules.
      const views = await describeViews(source.db, loadViews(store.root, id));
      return json({ id, name: store.meta(id).name, docs: withRules(source.schema.docs + viewDocs(views), await loadRules(store.root, id)), tables: source.schema.tables, views, dates: { min: source.dates.min, max: source.dates.max } });
    }
    if (path === "/api/query" && method === "POST") return query(request);
    if (path === "/api/data" && method === "POST") return push(request, url);
    if (path === "/api/health" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const id = String(body?.board ?? "");
      if (!store.has(id) || !Number.isInteger(body?.version)) return fail("Unknown board.", 404);
      const looked = typeof body.looked === "string" ? body.looked.slice(0, 20) : null;
      // A second tab in the background sees less: it does not replace what a visible one found.
      const known = health.get(id);
      if (!looked && known?.looked && known.version === body.version) return json({ ok: true });
      health.set(id, { version: body.version, looked, problems: (Array.isArray(body.problems) ? body.problems : []).map((item: unknown) => String(item).slice(0, 500)).slice(0, 40) });
      return json({ ok: true });
    }
    // A JSON body is required, so a page on another site cannot stop the server with a plain form post.
    if (path === "/api/stop" && method === "POST" && request.headers.get("content-type")?.includes("application/json")) {
      stopRecipes();
      setTimeout(() => process.exit(0), 100);
      return json({ ok: true });
    }
    if (path === "/api/focus" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const id = String(body?.board ?? "");
      if (!store.has(id)) return fail("Unknown board.", 404);
      broadcast({ type: "focus", id });
      return json({ tabs: clients.size, url: `http://127.0.0.1:${host.port}/?board=${encodeURIComponent(id)}` });
    }
    // The person's rules for a board (their answers and corrections): list, add, remove. Not for an engine run.
    const ruled = path.match(/^\/api\/boards\/([a-z0-9][a-z0-9-]*)\/rules(?:\/([a-z0-9]+))?$/);
    if (ruled) {
      const [, id, ruleId] = ruled;
      if (!store.has(id)) return fail("Unknown board.", 404);
      if (method === "GET") return json({ rules: await loadRules(store.root, id) });
      if (run !== null) return fail("A board turn cannot change rules.", 403);
      if (method === "POST" && !ruleId) {
        const body = await request.json().catch(() => ({}));
        try { return json({ rules: await addRule(store.root, id, body?.text, body?.block ?? null, { topic: body?.topic, assumed: body?.assumed }) }); } catch (error) { return fail((error as Error).message); }
      }
      if (method === "DELETE" && ruleId) return json({ rules: await deleteRule(store.root, id, ruleId) });
      return fail("Method not allowed.", 405);
    }
    const alerts = path.match(/^\/api\/boards\/([a-z0-9][a-z0-9-]*)\/alerts(?:\/([a-z0-9-]+))?$/);
    if (alerts) return alertRoute(alerts[1], alerts[2] ?? "", request);
    const viewsPath = path.match(/^\/api\/boards\/([a-z0-9][a-z0-9-]*)\/views(?:\/([a-z_][a-z0-9_]*))?$/);
    if (viewsPath) return viewRoute(viewsPath[1], viewsPath[2] ?? "", request);
    const recipes = path.match(/^\/api\/boards\/([a-z0-9][a-z0-9-]*)\/recipes(\/.*)?$/);
    if (recipes) return recipeRoute(recipes[1], recipes[2] ?? "", request);
    const match = path.match(/^\/api\/boards\/([a-z0-9][a-z0-9-]*)(\/patch|\/meta|\/like)?$/);
    if (match) {
      const [, id, part] = match;
      if (part === "/patch" && method === "POST") return write(id, request, true);
      if (part === "/meta" && method === "POST") return setMeta(id, request);
      if (part === "/like" && method === "POST") return like(id, request);
      if (!part && method === "PUT") return write(id, request, false);
      if (!part && method === "DELETE") {
        if (!store.has(id)) return fail("Unknown board.", 404);
        stopRecipes(id, "its board was deleted");
        await writeLock(id, async () => { host.forget(id); store.remove(id); });
        health.delete(id);
        broadcast({ type: "boards", removed: id });
        return json({ ok: true, removed: id });
      }
      if (!part && method === "GET") {
        const found = await board(id, false);
        if (!found) return fail("Unknown board.", 404);
        return json({ ...view(id, found.session, found.source), name: store.meta(id).name, recipes: loadRecipes(store.root, id).map(publicRecipe), views: loadViews(store.root, id) });
      }
      return fail("Method not allowed.", 405);
    }
    return null;
  };

  return { route, broadcast, clients, started, scheduler, runRecipe, watched, similar };
};
