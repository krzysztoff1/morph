#!/usr/bin/env bun
// The morph command line. It talks to a running Morph server over HTTP only. The server is found by
// MORPH_URL, then by the port file the server writes (~/.morph/server.json), then at the default port.
// When no server answers on this machine, it starts one in the background (morph stop ends it).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { configFile, listSettings, originalEnv, SETTINGS, writeSetting } from "../src/config";
import { agentGuide, installedVersion, installSkill, reference, skillsDir } from "../skill/build";
import { HOME } from "../src/home";
import { BUNX, ROOT, shimPath, VERSION } from "../src/package";
import { escapeForTerminal } from "../src/recipes";
import { engineRefusal } from "./engine";
import { findBrowser, noBrowser, takeShots } from "./shot";

const HELP = `morph ${VERSION}: create and change Morph boards from a shell. A board has a name and its own data.

  morph setup [--dir <dir>] [--force]       first run (also: morph with no command): make the home, install
                                            the Claude Code skill, start the server, print the next steps
  morph doctor                              check Bun, Claude Code, the engine, the port and the skill
  morph demo [saas|meteorites] [--no-ai] [--data]  a sample board, opened in the browser: a software company whose data
                                            has traps in it (saas, the default), or the meteorites of the film. With a model
                                            ready, the page asks for a goal; --no-ai writes a ready-made board with
                                            no model; --data only makes the board with its data (for an agent)
  morph --version                           the version of this command
  morph help --agent                        a short guide for an AI agent that has no Morph skill
  morph status                              is the server up, which boards it has
  morph boards                              boards, their tables and programs (pinned first)
  morph board new <name> [--from <x>]       a new board: empty, from a data file, or on a copy of board <x>'s data
        --like <board>                      with a file: also take the rules, views and editable lookup tables of
                                            <board> (last month's), not its data. Says what does not fit
  morph board like <board> <other>          the same for a board that is there: take them from <other>
  morph board rename <board> <name>         rename a board (its id stays)
  morph board pin|unpin <board>             pin a board to the front of the list
  morph board delete <board>                delete a board (moved to ~/.morph/trash)
  morph board get <board>                   the program, its blocks and saved queries
  morph board write <board> [file]          replace the whole program (from file or stdin)
  morph board patch <board> [file]          apply @replace / @edit / @insert / @remove directives
        --note <text>                       a short label for this version
  morph schema <board>                      schema notes: tables, columns, ranges, examples
  morph query <board> "<sql>"               run one read-only DuckDB SELECT on the board's data
        --name <name> [--title <text>]      save the result on the board as data.<name>
        --own                               ignore the board's date range for this query
        --limit <n>                         rows to print (default 40, or 5 with --name)
  morph view add <board> <name> [file]      save SQL (stdin or file) as a board view: saved queries read it
                                            like a table (select … from <name>); the board's queries run again
  morph view list <board>                   the board's views: columns, rows and SQL
  morph view remove <board> <name>          remove a view that no saved query or view reads
  morph data add <board> <file> [table]     add a data file's tables (CSV, TSV, JSON, Parquet, SQLite, DuckDB)
                                            or copy tables from Postgres, once and read-only: <file> is a URL
                                            (postgres://user@host/db), [table] picks one table
        --append                            add the file's rows to <table> (the next month of an export) and skip the
                                            rows it already has. The columns must be the same. Prints how many
                                            rows were added and skipped
  morph data push <board> <table> <file>    load rows (.json array or .csv) as a table; makes the board if needed
        --editable                          a small lookup table (merchant → category, pattern → label) that
                                            the person can edit in the page (Data → the table → Edit)
  morph rule add <board> "<text>" [--topic <id>] [--assumed]  save a rule: an answer or a correction that every
                                            later board, change and check of this board follows
  morph rule list <board>                   the board's rules (answers to questions, corrections)
  morph rule remove <board> <rule>          remove a rule
  morph open <board>                        show the board in the browser
        --print                             only print the URL (also when MORPH_NO_BROWSER is set)
  morph shot <board> [--block <name>]       save pictures of the board (PNG): the top section and the detail section, or
                                            one block. Prints their paths and what does not show (cut labels, bars with
                                            no name). Uses an installed Chrome, Chromium, Edge or Brave, headless
        --width <px>                        width of the window (default 1440, at least 800)
        --out <dir>                         folder for the files (default <home>/shots/<board>)
  morph recipe add <board> <table> --every <when> [--format json|csv|ndjson] [--mode replace|append] [--cwd <dir>] -- <command…>
                                            a saved command whose output becomes <table>, run on a timer
                                            (<when>: 30s, 15m, 2h, 1d or cron "*/15 * * * *"). It runs only
                                            after the person approves it: in the page, or recipe approve.
  morph recipe list <board>                 recipes, schedules, approval and last runs
  morph recipe run <board> <recipe>         run an approved recipe now
  morph recipe remove <board> <recipe>      remove a recipe (the table stays)
  morph recipe review <board>               show every recipe that waits in one dialog in the page, and wait until the
                                            person answers there. Exit code 0: all approved, 2: not all, 5: no answer yet
        --wait <seconds>                    how long to wait (default 100)
  morph recipe approve <board> <recipe>     show the command and approve it (the person types yes; needs a terminal)
  morph alert add <board> "<name>" --above <n> | --below <n> "<sql>"
                                            a desktop notice when one number crosses a limit. The SQL gives one
                                            row with one number; it runs each time the board's data changes.
                                            Failed recipes and new data check problems give a notice by themselves.
  morph alert list <board>                  alerts, their values and states
  morph alert remove <board> <alert>        remove an alert
  morph alert test <board>                  send a test notice
  morph stop                                stop the server
  morph config list                         settings, their values and where each comes from
  morph config get <key>                    one setting
  morph config set <key> <value>            save a setting in <home>/config.json (restart the server to use it)
  morph config unset <key>                  remove a saved setting
                                            keys: engine (claude|api), rights (tools|full), model, effort, port,
                                            notify (on|off: desktop notices). An environment variable
                                            (MORPH_ENGINE, MORPH_CLAUDE_RIGHTS, MORPH_CLAUDE_MODEL,
                                            MORPH_CLAUDE_EFFORT, PORT, MORPH_NOTIFY) wins over the file.
  morph skill install [--dir <dir>] [--force]  install the Claude Code skill (default ~/.claude/skills); --force
                                            replaces another tool's morph skill (kept as .bak)
  morph skill reference [components]        print the skill's reference (generated from src/prompt.md): the core, or the
                                            helpers and components

  --json                                    print the server's JSON answer

Home: MORPH_HOME, else ~/.morph. Server: MORPH_URL, else <home>/server.json, else http://127.0.0.1:<port> (4800).
A local server that does not answer is started in the background (log: <home>/server.log).
Without an install, run any command as: ${BUNX} <command>`;

const argv = process.argv.slice(2);
const flags: Record<string, string | true> = {};
const args: string[] = [];
for (let index = 0; index < argv.length; index++) {
  const arg = argv[index];
  if (arg === "--") { args.push(...argv.slice(index + 1)); break; }
  if (/^--[a-z-]+$/.test(arg)) {
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (["name", "title", "limit", "note", "url", "dir", "from", "every", "format", "mode", "cwd", "topic", "block", "above", "below", "width", "out", "like", "wait"].includes(key) && next !== undefined) { flags[key] = next; index++; }
    else flags[key] = true;
  } else if (arg === "-h") flags.help = true;
  else args.push(arg);
}

const die: (message: string, code?: number) => never = (message, code = 1) => {
  console.error(`morph: ${message}`);
  process.exit(code);
};

if (flags.version) { console.log(VERSION); process.exit(0); }

const PORT_FILE = join(HOME, "server.json");
const LOCK_FILE = join(HOME, "server.lock");
const LOG_FILE = join(HOME, "server.log");
const portFile = () => { try { return JSON.parse(readFileSync(PORT_FILE, "utf8")); } catch { return null; } };
const clean = (url: string) => url.replace(/\/+$/, "");
// Inside a headless board turn (the server sets MORPH_ENGINE_RUN) only the read commands of the run's
// board work, only against this machine's server, and only with the run's own token.
const ENGINE_RUN = process.env.MORPH_ENGINE_RUN === "1";
{
  const refused = engineRefusal(args, flags, process.env);
  if (refused) die(refused);
}
const OWN = `http://127.0.0.1:${process.env.PORT || 4800}`;
const BASE = ENGINE_RUN
  ? (process.env.MORPH_URL && /^http:\/\/127\.0\.0\.1:\d+$/.test(clean(process.env.MORPH_URL)) && clean(process.env.MORPH_URL) === OWN ? clean(process.env.MORPH_URL) : OWN)
  : typeof flags.url === "string" ? clean(flags.url) : process.env.MORPH_URL ? clean(process.env.MORPH_URL) : portFile()?.url ? clean(String(portFile().url)) : OWN;
// The token of the server at BASE: MORPH_TOKEN, else the port file when it names the same server.
// It is read again after a start, since a new server has a new token.
const token = () => (ENGINE_RUN ? process.env.MORPH_TOKEN ?? "" : process.env.MORPH_TOKEN || (portFile() && clean(String(portFile().url)) === BASE ? String(portFile().token ?? "") : ""));

// What answers at BASE: "morph" (with the right token), "other" (something else), or "none".
const probe = async (): Promise<"morph" | "token" | "other" | "none"> => {
  try {
    const response = await fetch(`${BASE}/api/status`, { headers: { "x-morph-token": token() } });
    if (response.status === 401) return "token";
    const body: any = await response.json().catch(() => null);
    return response.ok && body?.name === "morph" ? "morph" : "other";
  } catch {
    return "none";
  }
};

const waitFor = async (seconds: number) => {
  for (let tries = 0; tries < seconds * 4; tries++) {
    if ((await probe()) === "morph") return true;
    await Bun.sleep(250);
  }
  return false;
};

// Starts the server from this checkout as a detached process that outlives this command. A lock file
// makes parallel commands start one server: the others wait for it.
const startServer = async () => {
  const url = new URL(BASE);
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) return false;
  mkdirSync(HOME, { recursive: true });
  let lock: number | null = null;
  try {
    lock = openSync(LOCK_FILE, "wx");
  } catch {
    // Another command is starting it; a lock older than a minute is left over from a crash.
    if (Date.now() - statSync(LOCK_FILE).mtimeMs < 60000) return (await waitFor(40)) || die(`the Morph server did not start at ${BASE}.`);
    rmSync(LOCK_FILE, { force: true });
    lock = openSync(LOCK_FILE, "wx");
  }
  try {
    const log = openSync(LOG_FILE, "a");
    const child = spawn(process.execPath, [join(ROOT, "src", "server.ts")], { cwd: ROOT, env: { ...process.env, PORT: url.port || "80" }, detached: true, stdio: ["ignore", log, log] });
    child.unref();
    if (!(await waitFor(30))) return die(`the Morph server did not start at ${BASE}. See ${LOG_FILE}.`);
    console.error(`morph: started a Morph server at ${BASE} (log: ${LOG_FILE}, stop: morph stop)`);
    return true;
  } finally {
    closeSync(lock!);
    rmSync(LOCK_FILE, { force: true });
  }
};

// Before the first request: make sure Morph answers at BASE, with this token. Starts a local one if none does.
let ready = false;
const ensure = async (start: boolean) => {
  if (ready) return;
  const found = await probe();
  if (found === "token") die(`the Morph server at ${BASE} refused the token. Set MORPH_TOKEN, or use the port file of that server.`);
  if (found === "other") die(`${BASE} answers, but it is not a Morph server.`);
  if (found === "none" && !(start && !process.env.MORPH_NO_START && (await startServer()))) die(`no Morph server at ${BASE}. Start it (bun src/server.ts) or set MORPH_URL.`);
  ready = true;
};

const call = async (method: string, path: string, body?: unknown, form?: FormData): Promise<any> => {
  await ensure(path !== "/api/stop");
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: { "x-morph-token": token(), "x-morph-client": "cli", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    return die(`the Morph server at ${BASE} stopped answering.`);
  }
  const text = await response.text();
  let value: any;
  try { value = JSON.parse(text); } catch { value = { error: text.slice(0, 300) }; }
  if (!response.ok) return die(value?.error ?? `server error ${response.status}`, response.status === 404 ? 3 : 2);
  return value;
};

const readInput = async (file?: string) => {
  if (file && file !== "-") {
    if (!existsSync(file)) die(`no file ${file}`);
    return readFileSync(file, "utf8");
  }
  if (process.stdin.isTTY) die("give a file, or pipe the text on stdin");
  return await Bun.stdin.text();
};

// Sends a data file: into board `id`, or (no id) as a new board with this name.
const upload = (file: string, id: string, name: string, table?: string, append = false) => {
  if (!existsSync(file)) die(`no file ${file}`);
  const form = new FormData();
  const fileName = table && !append ? `${table.toLowerCase().replace(/[^a-z0-9]+/g, "_")}${extname(file)}` : basename(file);
  form.append("file", new File([readFileSync(file)], fileName));
  if (name) form.append("name", name);
  if (!readsDirectly(fileName)) console.log("Claude reads this kind of file first: it writes a small reader for it. This can take a minute.");
  const show = (body: any) => { if (body?.note) console.log(`read by Claude: ${body.note}`); return body; };
  return call("POST", `/api/upload${id ? `?board=${encodeURIComponent(id)}${append ? `&append=${encodeURIComponent(table!)}` : ""}` : ""}`, undefined, form).then(show);
};

// The same list as in src/transform.ts, which this command does not load: it brings the whole engine with it.
const readsDirectly = (name: string) => /\.(csv|tsv|json|jsonl|ndjson|parquet|pq|sqlite3?|db|duckdb)$/i.test(name);

const isPostgres = (text: string) => /^postgres(ql)?:\/\//i.test(text);

const cell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
};
const table = (columns: string[], rows: unknown[][]) => {
  const lines = [columns, ...rows.map((row) => row.map(cell))];
  const widths = columns.map((_, index) => Math.max(...lines.map((line) => String(line[index] ?? "").length)));
  return lines.map((line) => line.map((value, index) => String(value ?? "").padEnd(widths[index])).join("  ").trimEnd()).join("\n");
};

// What the host's own check found in the blocks: numbers that mislead, measured against the data. "fix" lines must be
// fixed with a patch before the board is done; "check" lines need a look, or a subtitle that says the choice.
const printChecks = (board: any) => {
  const found = (board.blocks ?? []).flatMap((block: any) => (block.lint ?? []).map((item: any) => `  ${item.level === "fix" ? "FIX  " : "check"} ${block.name}: ${item.text}`));
  if (found.length) console.log(`\ndata check (numbers that can mislead; fix the FIX lines with a patch):\n${found.join("\n")}`);
};
const printLike = (taken: any) => {
  const renamed = Object.entries<string>(taken.tables).map(([before, after]) => (before === after ? after : `${before} → ${after}`));
  console.log(`from ${taken.from}, without its data: ${taken.rules} rules, ${taken.views.length} views${taken.views.length ? ` (${taken.views.join(", ")})` : ""}, ${taken.lookups.length} lookup tables${taken.lookups.length ? ` (${taken.lookups.map((item: any) => `${item.name}, ${item.rows} rows`).join("; ")})` : ""}`);
  if (renamed.length) console.log(`tables with the same columns: ${renamed.join(", ")}`);
  if (taken.notes.length) console.log(`look at these:\n${taken.notes.map((note: string) => `  ${note}`).join("\n")}`);
  console.log("Not taken: the program, its saved queries, recipes and alerts.");
};
// What an open page found: errors, blocks that draw nothing, and (when it could look at the drawn board) what a reader
// cannot see: cut labels, bars with no name, hidden captions.
const pageReport = (checked: string[], looked: string | null, id: string) => {
  const seen = looked ? `looked at it in a ${looked} window` : `could not look at how it is drawn (it is in the background, on a small screen, or shows a filter): morph shot ${id} does`;
  return checked.length ? `the page ran it and ${seen}. It found:\n${checked.map((line) => `  ${line}`).join("\n")}` : `the page ran it: no problems. It ${seen}.`;
};
const printBoard = (board: any) => {
  if (board.version < 0) {
    console.log(`board ${board.id}: no program yet. Write one with: morph board write ${board.id}`);
    if (board.recipes?.length) console.log(`\nrecipes:\n${board.recipes.map(recipeLine).join("\n")}`);
    return;
  }
  console.log(`board ${board.id} · version ${board.version} · ${board.blocks.length} blocks`);
  if (board.stale) console.log(`\nSTALE: the data changed and the board's saved queries no longer run (${board.stale.error}). It shows the rows from before.`);
  if (board.checked?.length) console.log(`\n${pageReport(board.checked, board.looked, board.id)}`);
  console.log("\nblocks:");
  for (const block of board.blocks) console.log(`  ${block.name}${block.title ? `  "${block.title}"` : ""}${block.reads.length ? `  reads ${block.reads.map((name: string) => `data.${name}`).join(", ")}` : ""}${block.audit ? `  [${block.audit.verdict}]` : ""}`);
  printChecks(board);
  const audited = board.blocks.filter((block: any) => block.audit);
  if (audited.length) {
    console.log("\naudit (does each query measure what its title says):");
    for (const block of audited) console.log(`  ${block.name} [${block.audit.verdict}]: ${block.audit.definition}${block.audit.problem ? `\n    problem: ${block.audit.problem}` : ""}${block.audit.fix ? `\n    fix: ${block.audit.fix}` : ""}`);
  }
  if (board.recipes?.length) {
    console.log("\nrecipes (saved commands that refresh a table):");
    for (const recipe of board.recipes) console.log(recipeLine(recipe));
  }
  if (board.views?.length) {
    console.log("\nviews (shared SQL that saved queries read like tables; morph view list shows the SQL):");
    for (const item of board.views) console.log(`  ${item.name}  (${item.sql.split("\n").length} lines of SQL)`);
  }
  const queries = Object.entries<any>(board.queries);
  if (queries.length) {
    console.log("\nsaved queries:");
    for (const [name, query] of queries) console.log(`  data.${name}  ${query.rows} rows  (${query.columns.join(", ")})${query.own ? "  own range" : ""}`);
  }
  console.log(`\nprogram:\n${board.program}`);
};

const recipeLine = (recipe: any) => {
  const state = recipe.approval === "approved" ? `approved by ${recipe.approvedBy} ${recipe.approvedAt?.slice(0, 16).replace("T", " ")}` : recipe.approval === "changed" ? "NOT APPROVED (the command changed since its approval)" : "NOT APPROVED";
  const last = recipe.lastRun ? recipe.lastError ? `last run ${recipe.lastRun.slice(0, 19).replace("T", " ")} FAILED: ${recipe.lastError} (table ${recipe.table} is stale: it keeps its old rows)` : `last run ${recipe.lastRun.slice(0, 19).replace("T", " ")}, ${recipe.rows} rows` : "never ran";
  return `  ${recipe.id} → table ${recipe.table} · every ${recipe.every} · ${recipe.format}, ${recipe.mode} · ${state}\n${escapeForTerminal(recipe.command).split("\n").map((line) => `    | ${line}`).join("\n")}\n    in ${escapeForTerminal(recipe.cwd)} · ${escapeForTerminal(last)}`;
};

const output = (value: unknown, print: () => void) => (flags.json ? console.log(JSON.stringify(value, null, 2)) : print());

const [command, sub, ...rest] = args;
// A board can also be given as a link copied from the page (http://127.0.0.1:4800/?board=f1&block=...).
const boardFromLink = (value: string) => { try { return new URL(value).searchParams.get("board") || value; } catch { return value; } };
const need = (value: string | undefined, what: string) => (value ? (what.startsWith("board") && /^https?:\/\//.test(value) ? boardFromLink(value) : value) : die(`missing ${what}. See morph --help.`));

// The demo boards: from the shipped sample, then either the goal picker in the
// browser (an engine writes the board) or the ready-made program with its views and saved queries.
const DEMOS: Record<string, { name: string; file: string; about: string; ask: string }> = {
  saas: { name: "SaaS demo", file: "saas-demo", about: "an invented software company with traps in its data: test accounts, void invoices, rows loaded twice, discounts", ask: "add churn per month" },
  meteorites: { name: "Meteorites demo", file: "meteorites-demo", about: "32,036 meteorites up to 2013, from The Meteoritical Society by way of NASA", ask: "add the meteorites from Mars and the Moon" },
};
const demoParts = (file: string) => readFileSync(join(ROOT, "sample", `${file}.sql`), "utf8").split(/^-- (?=(?:name|view): )/m).slice(1).map((part) => {
  const [head, ...sql] = part.split("\n");
  const [, kind, name, title] = head.match(/^(name|view): (\w+)(?: \| (.*))?$/)!;
  return { kind, name, title: title?.trim() ?? name, sql: sql.join("\n").trim() };
});
const demo = async () => {
  const key = sub ?? "saas";
  const sample = DEMOS[key] ?? die(`no demo ${key}. Demos: ${Object.keys(DEMOS).join(", ")}.`);
  const file = join(ROOT, "sample", `${sample.file}.duckdb`);
  const { boards } = await call("GET", "/api/boards");
  const name = sample.name;
  let board = boards.find((item: any) => item.name === name && !item.error);
  if (board) console.log(`board ${board.id} "${board.name}" exists; using it.`);
  else {
    board = await upload(file, "", name);
    console.log(`board ${board.id} "${board.name}": ${board.tables.length} tables (${sample.about})`);
  }
  if (flags.data) {
    console.log(`next: ${typed()} schema ${board.id}, then write the program with ${typed()} board write ${board.id}`);
    return;
  }
  const status = await call("GET", "/api/status");
  const handMade = flags["no-ai"] || !status.engine?.ready;
  const base = `/api/boards/${encodeURIComponent(board.id)}`;
  const written = (await call("GET", base)).version >= 0;
  if (handMade && !written) {
    if (!flags["no-ai"]) console.log(`no model is ready (engine ${status.engine?.name ?? "unknown"}: see morph doctor), so Morph writes its ready-made board.`);
    for (const part of demoParts(sample.file)) {
      if (part.kind === "view") await call("POST", `${base}/views`, { name: part.name, sql: part.sql });
      else await call("POST", "/api/query", { board: board.id, sql: part.sql, name: part.name, title: part.title, range: "own", limit: 0 });
    }
    const made = await call("PUT", base, { program: readFileSync(join(ROOT, "sample", `${sample.file}.morph`), "utf8"), note: "Ready-made demo board" });
    console.log(`wrote the ready-made board: version ${made.version}, ${made.blocks.length} blocks.`);
  }
  const focus = await call("POST", "/api/focus", { board: board.id });
  if (!flags.print && !process.env.MORPH_NO_BROWSER && focus.tabs === 0) openUrl(focus.url);
  console.log(`\n${focus.url}`);
  if (!handMade && !written) console.log(`In the page, pick a goal for the board and Morph writes it. Or ask Claude Code: "Create a dashboard using morph on the board ${board.id}".`);
  else console.log(`Change it: point at a block in the page, or ask Claude Code: "Using morph, ${sample.ask} to the board ${board.id}".`);
};

// The command the person (or an agent) can type: morph when it is on PATH, else the bunx form. bunx puts
// its own temporary bin folder on PATH for this run only, so a morph found there does not count.
const typed = () => {
  const found = Bun.which("morph");
  return found && !/[\\/]bunx-[^\\/]*[\\/]/.test(found) ? "morph" : BUNX;
};

const openUrl = (url: string) => {
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  try { Bun.spawn([opener, url], { stdout: "ignore", stderr: "ignore" }); } catch { /* no browser here: the URL is printed */ }
};

// First run: safe to run again. It says what it wrote.
const setup = async () => {
  mkdirSync(HOME, { recursive: true });
  console.log(`Morph ${VERSION} · home ${HOME}`);
  const dir = typeof flags.dir === "string" ? flags.dir : skillsDir();
  let skill: ReturnType<typeof installSkill>;
  try { skill = installSkill(dir, undefined, Boolean(flags.force)); } catch (error) { return die((error as Error).message); }
  console.log(`skill: ${skill.status} in ${skill.target} (SKILL.md, reference.md, components.md)`);
  console.log(`command for the skill: ${skill.bin}`);
  await ensure(true);
  const status = await call("GET", "/api/status");
  const engine = status.engine;
  console.log(`server: ${status.url} · engine ${engine?.name ?? "?"}${engine?.rights ? ` (rights: ${engine.rights === "full" ? "full Claude Code" : "Morph tools only"})` : ""}${engine && !engine.ready ? " · NOT READY: run morph doctor" : ""}`);
  const cmd = typed();
  console.log(`
Next:
  1. Try the demo:      ${cmd} demo          (or: ${cmd} demo --no-ai, no model needed)
  2. In Claude Code:    "Create a dashboard using morph for <your CSV, Parquet, SQLite or DuckDB file>"
  3. If something is off: ${cmd} doctor`);
};

type Check = { state: "ok" | "warn" | "fail"; name: string; detail: string; fix?: string };
const doctor = async () => {
  const checks: Check[] = [];
  const add = (state: Check["state"], name: string, detail: string, fix?: string) => checks.push({ state, name, detail, fix });
  const bun = process.versions.bun ?? "";
  const [major, minor] = bun.split(".").map(Number);
  add(major > 1 || (major === 1 && minor >= 2) ? "ok" : "fail", "bun", bun || "not Bun", "Install or update Bun 1.2 or newer: https://bun.sh");
  const { claudeBin, claudeRights } = await import("../src/engine/claude");
  const { chooseEngine } = await import("../src/engine");
  const bin = claudeBin();
  const engine = chooseEngine(process.env, Boolean(bin));
  if (bin) {
    const run = (args: string[]) => { const out = Bun.spawnSync([bin, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, CLAUDECODE: "" } }); return out.exitCode === 0 ? out.stdout.toString() : ""; };
    const version = run(["--version"]).trim();
    const restricted = run(["--help"]).includes("--restricted");
    add(restricted || claudeRights() === "full" ? "ok" : "fail", "claude", `${bin} · ${version || "version unknown"}`, restricted ? undefined : "This Claude Code has no --restricted flag, which Morph's tools-only mode needs. Update it: claude update");
    // Only the login state is read; the account's name, email and organisation are not shown.
    let auth: any = null;
    try { auth = JSON.parse(run(["auth", "status"])); } catch { auth = null; }
    add(auth?.loggedIn ? "ok" : engine === "claude" ? "fail" : "warn", "login", auth ? (auth.loggedIn ? `logged in (${auth.authMethod ?? "unknown method"})` : "not logged in") : "unknown (claude auth status gave no answer)", auth?.loggedIn ? undefined : "Run claude, then /login (or: claude auth login)");
  } else add(engine === "claude" ? "fail" : "warn", "claude", "no claude command found", "Install Claude Code: https://claude.com/claude-code, or use OpenAI: morph config set engine api and set OPENAI_API_KEY");
  if (engine === "api") add(process.env.OPENAI_API_KEY ? "ok" : "fail", "engine", "api (OpenAI)", process.env.OPENAI_API_KEY ? undefined : "Set OPENAI_API_KEY in the environment of the server");
  else add(bin ? "ok" : "fail", "engine", `claude · rights: ${claudeRights() === "full" ? "full (all Claude Code tools, no prompts)" : "Morph tools only"}`, bin ? undefined : "Install Claude Code, or switch the engine to api");
  if (claudeRights() === "full" && engine === "claude") add("warn", "rights", "full: a board turn can run any command with your rights", "Back to the default: morph config unset rights");
  const found = await probe();
  if (found === "morph") add("ok", "server", `Morph answers at ${BASE}`);
  else if (found === "none") {
    let free = true;
    try { const server = Bun.listen({ hostname: "127.0.0.1", port: Number(new URL(BASE).port || 80), socket: { data() {} } }); server.stop(true); } catch { free = false; }
    add(free ? "ok" : "fail", "port", free ? `${BASE} is free; the next morph command starts the server there` : `${BASE} is in use by another program`, free ? undefined : "Pick another port: morph config set port 4801");
  } else add("fail", "server", found === "token" ? `the Morph server at ${BASE} refused the token` : `${BASE} answers, but it is not Morph`, found === "token" ? `Stop that server (morph stop with its MORPH_HOME), or set MORPH_TOKEN` : "Pick another port: morph config set port 4801");
  const dir = typeof flags.dir === "string" ? flags.dir : skillsDir();
  const skill = installedVersion(dir);
  const shim = existsSync(shimPath());
  add(skill === VERSION && shim ? "ok" : "warn", "skill", skill === null ? `not installed in ${dir}` : `${skill} in ${dir}${skill === VERSION ? "" : ` (this package is ${VERSION})`}${shim ? "" : `; ${shimPath()} is missing`}`, skill === VERSION && shim ? undefined : `${BUNX} setup`);
  output(checks, () => {
    for (const check of checks) console.log(`${check.state === "ok" ? "ok  " : check.state === "warn" ? "warn" : "FAIL"}  ${check.name.padEnd(7)} ${check.detail}${check.fix && check.state !== "ok" ? `\n               fix: ${check.fix}` : ""}`);
  });
  if (checks.some((check) => check.state === "fail")) process.exit(1);
};

if (!command || command === "setup") {
  if (flags.help) console.log(HELP);
  else await setup();
} else if (flags.help || command === "help") {
  console.log(flags.agent ? agentGuide() : HELP);
} else if (command === "doctor") {
  await doctor();
} else if (command === "demo") {
  await demo();
} else if (command === "status") {
  const status = await call("GET", "/api/status");
  output(status, () => console.log(`Morph at ${status.url} · home ${status.home} · model ${status.model} · ${status.boards.length} boards (${status.boards.join(", ")}) · ${status.tabs} open tabs`));
} else if (command === "boards" || command === "sources") {
  const { boards } = await call("GET", "/api/boards");
  output(boards, () => {
    if (!boards.length) console.log("no boards yet. Make one: morph board new <name> --from <file>");
    for (const item of boards) {
      if (item.error) { console.log(`${item.id}  "${item.name}": ${item.error}`); continue; }
      const rows = item.tables.reduce((sum: number, table: any) => sum + table.rows, 0);
      console.log(`${item.pinned ? "* " : ""}${item.id}  "${item.name}"  ${item.tables.length} tables, ${rows} rows${item.dates.min ? `, ${item.dates.min} to ${item.dates.max}` : ""}${item.board ? `  · v${item.board.version}, ${item.board.blocks} blocks` : "  · no program"}`);
      if (item.tables.length) console.log(`  ${item.tables.map((table: any) => `${table.name}(${table.rows}${item.origins?.[table.name] ? `, ${item.origins[table.name].kind}` : ""})`).join(", ")}`);
    }
  });
} else if (command === "schema") {
  const id = need(sub, "board");
  const schema = await call("GET", `/api/schema?board=${encodeURIComponent(id)}`);
  output(schema, () => console.log(`${schema.name}${schema.dates.min ? ` · dates ${schema.dates.min} to ${schema.dates.max}` : ""}\n\n${schema.docs}`));
} else if (command === "query") {
  const id = need(sub, "board");
  const sql = rest.length ? rest.join(" ") : await readInput("-");
  // A saved query needs a look at its shape only. Inside a board turn the model reads the rows here, so it gets them.
  const result = await call("POST", "/api/query", { board: id, sql, name: flags.name || undefined, title: flags.title || undefined, range: flags.own ? "own" : "board", limit: flags.limit !== undefined ? Number(flags.limit) : flags.name && !ENGINE_RUN ? 5 : 40 });
  output(result, () => {
    console.log(table(result.columns, result.rows));
    const shown = result.rows.length < result.row_count ? `${result.rows.length} of ${result.row_count} rows` : `${result.row_count} rows`;
    console.log(`\n${shown} · ${result.ms} ms${result.truncated ? " · cut at the row limit, aggregate or filter" : ""}${result.saved ? ` · saved as ${result.saved}` : ""}`);
  });
} else if (command === "board" && sub === "new") {
  const name = need(rest.join(" ").trim(), "board name");
  const from = typeof flags.from === "string" ? flags.from : null;
  const model = typeof flags.like === "string" ? boardFromLink(flags.like) : null;
  if (flags.like && (!model || !from || !(isPostgres(from) || existsSync(from)))) die("--like takes a board, and needs a data file: morph board new <name> --from <file> --like <board>. (--from <board> copies a board with its data.)");
  // Asked before the board is made, so a wrong id leaves nothing behind.
  if (model) await call("GET", `/api/boards/${encodeURIComponent(model)}`);
  const made = from && isPostgres(from) ? await call("POST", "/api/import", { name, url: from }) : from && existsSync(from) ? await upload(from, "", name) : await call("POST", "/api/boards", { name, from: from || undefined });
  const taken = model ? await call("POST", `/api/boards/${encodeURIComponent(made.id)}/like`, { from: model }) : null;
  output(taken ? { ...made, like: taken } : made, () => {
    console.log(`board ${made.id} "${made.name}"${made.tables?.length ? `: ${made.tables.map((item: any) => `${item.name}(${item.rows})`).join(", ")}` : ": no data yet. Add some with morph data add or morph data push"}`);
    if (taken) printLike(taken);
    // Only said, never done: the person may want a board that starts from nothing.
    else if (made.similar?.length) {
      const [first] = made.similar;
      const has = (item: any) => [item.views && `${item.views} views`, item.lookups && `${item.lookups} lookup tables`].filter(Boolean).join(", ");
      console.log(`The file has the same columns as ${made.similar.map((item: any) => `${item.table} on the board ${item.board} ("${item.name}"${has(item) ? `, ${has(item)}` : ""})`).join("; ")}. Nothing was copied.
  its rules, views and lookup tables for this board: morph board like ${made.id} ${first.board}   (next time: board new … --like ${first.board})
  or these rows on that board: morph data add ${first.board} <file> ${first.table} --append`);
    }
  });
} else if (command === "board" && sub === "like") {
  const id = need(rest[0], "board id");
  const taken = await call("POST", `/api/boards/${encodeURIComponent(id)}/like`, { from: need(rest[1], "board to take the rules, views and lookup tables from") });
  output(taken, () => printLike(taken));
} else if (command === "board" && ["rename", "pin", "unpin"].includes(sub ?? "")) {
  const id = need(rest[0], "board id");
  const body = sub === "rename" ? { name: need(rest.slice(1).join(" ").trim(), "new name") } : { pinned: sub === "pin" };
  const meta = await call("POST", `/api/boards/${encodeURIComponent(id)}/meta`, body);
  output(meta, () => console.log(`board ${meta.id} "${meta.name}"${meta.pinned ? " · pinned" : ""}`));
} else if (command === "board" && sub === "delete") {
  const id = need(rest[0], "board id");
  const done = await call("DELETE", `/api/boards/${encodeURIComponent(id)}`, {});
  output(done, () => console.log(`deleted board ${id} (its folder is in ${join(HOME, "trash")})`));
} else if (command === "board") {
  const id = need(rest[0], "board id");
  if (sub === "get") {
    const board = await call("GET", `/api/boards/${encodeURIComponent(id)}`);
    output(board, () => printBoard(board));
  } else if (sub === "write" || sub === "patch") {
    const text = await readInput(rest[1]);
    const board = sub === "write"
      ? await call("PUT", `/api/boards/${encodeURIComponent(id)}`, { program: text, note: flags.note || undefined })
      : await call("POST", `/api/boards/${encodeURIComponent(id)}/patch`, { patch: text, note: flags.note || undefined });
    // An open page runs the new version and reports what it found; wait a moment for that.
    // It answers after its charts have drawn, so it can also say what does not show.
    let { checked, looked } = board;
    for (let tries = 0; checked === null && board.tabs > 0 && tries < 45; tries++) {
      await Bun.sleep(200);
      ({ checked, looked } = await call("GET", `/api/boards/${encodeURIComponent(id)}`));
    }
    output({ ...board, checked, looked }, () => {
      console.log(`board ${board.id} · version ${board.version} · ${board.blocks.length} blocks: ${board.blocks.map((block: any) => block.name).join(", ")}`);
      console.log(checked === null ? `no open page shows board ${board.id}, so its blocks were not run yet. morph open ${board.id} shows it.` : pageReport(checked, looked, board.id));
      printChecks(board);
    });
  } else die(`unknown board command ${sub ?? ""}. Use new, like, get, write, patch, rename, pin, unpin or delete.`);
} else if (command === "rule" || command === "rules") {
  // The person's rules for a board: their answers to questions and their corrections. Every later board turn,
  // check and goal proposal of that board follows them.
  const listing = !sub || !["add", "remove", "list"].includes(sub);
  const id = need(listing && sub !== "list" ? sub : rest[0], "board id");
  if (sub === "add") {
    const text = rest.slice(1).join(" ").trim() || (await readInput(undefined)).trim();
    const done = await call("POST", `/api/boards/${encodeURIComponent(id)}/rules`, { text: need(text, "rule text"), topic: flags.topic || undefined, block: flags.block || undefined, assumed: Boolean(flags.assumed) });
    output(done, () => console.log(`board ${id}: ${done.rules.length} rules. Added: ${text}`));
  } else if (sub === "remove") {
    const done = await call("DELETE", `/api/boards/${encodeURIComponent(id)}/rules/${encodeURIComponent(need(rest[1], "rule id"))}`, {});
    output(done, () => console.log(`board ${id}: ${done.rules.length} rules left`));
  } else if (listing || sub === "list") {
    const done = await call("GET", `/api/boards/${encodeURIComponent(id)}/rules`);
    output(done, () => console.log(done.rules.length ? done.rules.map((rule: any) => `${rule.id}  ${rule.topic ? `[${rule.topic}] ` : ""}${rule.assumed ? "(assumed) " : ""}${rule.text}`).join("\n") : `board ${id} has no rules`));
  } else die(`unknown rule command ${sub}. Use add, list or remove.`);
} else if (command === "view") {
  const id = need(rest[0], "board");
  const base = `/api/boards/${encodeURIComponent(id)}/views`;
  const viewLine = (item: any) => item.error ? `  ${item.name}: BROKEN: ${item.error}` : `  ${item.name}  ${item.rows} rows  (${item.columns.map((column: any) => column.name).join(", ")})`;
  if (sub === "add") {
    const name = need(rest[1], "view name");
    const sql = await readInput(rest[2]);
    const result = await call("POST", base, { name, sql });
    output(result, () => {
      console.log(`view ${result.view.name} on board ${id}: ${result.view.rows} rows (${result.view.columns.map((column: any) => `${column.name} ${column.type.toLowerCase()}`).join(", ")})`);
      if (result.refreshed?.error) console.log(`the board's saved queries no longer run, so it is marked stale: ${result.refreshed.error}`);
      else if (result.refreshed) console.log(`the board's queries ran again (${result.refreshed.queries})`);
    });
  } else if (sub === "list") {
    const { views } = await call("GET", base);
    output(views, () => {
      if (!views.length) console.log(`board ${id} has no views. Add one: morph view add ${id} <name> <<'SQL' … SQL`);
      for (const item of views) console.log(`${viewLine(item)}\n${item.sql.split("\n").map((line: string) => `    | ${line}`).join("\n")}`);
    });
  } else if (sub === "remove") {
    const name = need(rest[1], "view name");
    const result = await call("DELETE", `${base}/${encodeURIComponent(name)}`, {});
    output(result, () => console.log(`removed view ${name} from board ${id}`));
  } else die("use: morph view add <board> <name> [file], morph view list <board>, or morph view remove <board> <name>");
} else if (command === "data" && sub === "add") {
  const [id, file] = [need(rest[0], "board"), need(rest[1], "file")];
  if (flags.append) {
    if (isPostgres(file)) die("--append takes a data file. For a database, use a recipe that replaces the table.");
    const target = need(rest[2], "table to append to: morph data add <board> <file> <table> --append");
    const result = await upload(file, id, "", target, true);
    const { added, skipped, rows, within } = result.appended;
    output(result, () => {
      console.log(`board ${result.id} · table ${target}: added ${added} rows, skipped ${skipped} that were there already, ${rows} rows now${result.refreshed ? ` · the board's queries ran again (${result.refreshed.queries})` : ""}`);
      if (within) console.log(`check: ${within.rows} of the added rows ${within.rows === 1 ? "falls" : "fall"} on days that the table already covered (${within.column} ${within.from} to ${within.to})${skipped ? "" : ", and no row was the same, so the two files may write the same rows in another way"}. A pending row that was booked later with other text is such a row: then both are in the table now. Look at them before you trust the totals.`);
    });
  } else {
    const result = isPostgres(file) ? await call("POST", "/api/import", { board: id, url: file, table: rest[2] }) : await upload(file, id, "", rest[2]);
    output(result, () => console.log(`board ${result.id} "${result.name}": ${result.tables.map((item: any) => `${item.name}(${item.rows})`).join(", ")}${result.refreshed ? ` · the board's queries ran again (${result.refreshed.queries})` : ""}`));
  }
} else if (command === "data") {
  if (sub !== "push") die("use: morph data add <board> <file> [table], or morph data push <board> <table> <file.json|file.csv>");
  const [id, name, file] = [need(rest[0], "board"), need(rest[1], "table"), rest[2]];
  const ext = file ? extname(file).toLowerCase() : "";
  const format = ext === ".csv" || flags.csv ? "csv" : [".ndjson", ".jsonl"].includes(ext) ? "ndjson" : "json";
  const text = await readInput(file);
  const result = await call("POST", `/api/data?board=${encodeURIComponent(id)}&table=${encodeURIComponent(name)}&format=${format}${file && file !== "-" ? `&from=${encodeURIComponent(basename(file))}` : ""}${flags.editable ? "&editable=1" : ""}`, { text });
  output(result, () => console.log(`${result.created ? "new board" : "board"} ${result.board} · ${flags.editable ? "editable " : ""}table ${result.table}: ${result.rows} rows (${result.columns.map((column: any) => `${column.name} ${column.type}`).join(", ")})${result.refreshed?.queries !== undefined ? ` · board queries ran again (${result.refreshed.queries})` : ""}`));
  if (result.refreshed?.error) die(`the rows are loaded, but the board's saved queries no longer run, so the board is marked stale: ${result.refreshed.error}`, 2);
} else if (command === "recipe") {
  const id = need(rest[0], "board");
  const base = `/api/boards/${encodeURIComponent(id)}/recipes`;
  if (sub === "add") {
    const tableName = need(rest[1], "table");
    const words = rest.slice(2);
    if (!words.length) die("give the command after --, for example: morph recipe add <board> <table> --every 15m -- curl -s https://example.com/rows.json");
    // One word after -- is a whole shell command as typed; several words are quoted back into one.
    const quote = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);
    const commandText = words.length === 1 ? words[0] : words.map(quote).join(" ");
    const recipe = await call("POST", base, { table: tableName, command: commandText, cwd: resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd()), every: flags.every || need(undefined, "--every"), format: flags.format || "json", mode: flags.mode || "replace" });
    output(recipe, () => console.log(`recipe ${recipe.id} on board ${id}: ${escapeForTerminal(recipe.command)}\n  every ${recipe.every} · ${recipe.format} · ${recipe.mode} · in ${recipe.cwd}\n  NOT APPROVED: it does not run until the person approves it in the page. Ask for all that wait at once: morph recipe review ${id}`));
  } else if (sub === "list") {
    const { recipes } = await call("GET", base);
    output(recipes, () => {
      if (!recipes.length) console.log(`board ${id} has no recipes.`);
      for (const recipe of recipes) console.log(recipeLine(recipe));
    });
  } else if (sub === "run") {
    const recipeId = need(rest[1], "recipe");
    const result = await call("POST", `${base}/${encodeURIComponent(recipeId)}/run`, {});
    output(result, () => console.log(`recipe ${recipeId}: ${result.rows} rows loaded`));
  } else if (sub === "remove") {
    const recipeId = need(rest[1], "recipe");
    const result = await call("DELETE", `${base}/${encodeURIComponent(recipeId)}`, {});
    output(result, () => console.log(`removed recipe ${recipeId}; table ${recipeId} keeps its last rows`));
  } else if (sub === "review") {
    // Only the page approves: this command opens its dialog, waits, and says what the person decided.
    const seconds = flags.wait === undefined ? 100 : Number(flags.wait);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) die("--wait is a number of seconds from 0 to 3600.");
    const waits = (list: any[]) => list.filter((item) => item.approval !== "approved");
    const asked = await call("POST", `${base}/review`, {});
    const names = waits(asked.recipes).map((item) => item.id);
    const report = (status: string, list: any[], code: number, text: string) => {
      const left = waits(list).map((item) => item.id);
      output({ status, approved: names.filter((name) => list.some((item) => item.id === name) && !left.includes(name)), waiting: left, url: asked.url }, () => console.log(text));
      process.exit(code);
    };
    if (!names.length) report("approved", asked.recipes, 0, `no recipe on board ${id} waits for approval.`);
    if (!asked.tabs && !process.env.MORPH_NO_BROWSER) openUrl(asked.url);
    if (!flags.json) console.log(`${names.length === 1 ? "1 recipe waits" : `${names.length} recipes wait`} for the person (${names.join(", ")}): ${asked.url}`);
    const end = Date.now() + seconds * 1000;
    let now = asked;
    // Another review of this board answers for this one too: its dialog holds every recipe that waits.
    while (waits(now.recipes).length && !now.done && Date.now() < end) {
      await Bun.sleep(Math.min(700, Math.max(0, end - Date.now())));
      now = await call("GET", `${base}/review`);
    }
    const left = waits(now.recipes).map((item) => item.id);
    const approved = names.filter((name) => !left.includes(name) && now.recipes.some((item: any) => item.id === name));
    if (!left.length) report("approved", now.recipes, 0, `approved: ${approved.join(", ") || "none"}. The first run has started; morph recipe list ${id} shows how it went.`);
    else if (now.done) report("declined", now.recipes, 2, `the person closed the dialog. Approved: ${approved.join(", ") || "none"}. Not approved: ${left.join(", ")}.`);
    else report("waiting", now.recipes, 5, `no answer yet. Not approved: ${left.join(", ")}. The dialog stays open in the page; run the command again to wait longer.`);
  } else if (sub === "approve") {
    const recipeId = need(rest[1], "recipe");
    // Only a person at a terminal approves: a script, a pipe or an agent's shell has no terminal on stdin.
    if (!process.stdin.isTTY) die(`approving a recipe needs a person at a terminal (stdin is not a TTY). To show it to the person in the page: morph recipe review ${id}`);
    const { recipes } = await call("GET", base);
    const recipe = recipes.find((item: any) => item.id === recipeId) ?? die(`no recipe ${recipeId} on board ${id}`, 3);
    // Shown escaped, so nothing in the text can hide part of it on this terminal.
    const lines = escapeForTerminal(recipe.command).split("\n");
    console.log(`Board ${id}, recipe ${recipe.id}. This command (${lines.length} ${lines.length === 1 ? "line" : "lines"}, ${recipe.command.length} characters) will run every ${recipe.every} with your rights:\n\n${lines.map((line) => `  | ${line}`).join("\n")}\n\n  folder: ${escapeForTerminal(recipe.cwd)}\n  output: ${recipe.format}, ${recipe.mode === "append" ? "added to" : "replaces"} table ${recipe.table}\n`);
    process.stdout.write('Type "yes" to approve: ');
    const answer = await new Promise<string>((done) => process.stdin.once("data", (chunk) => done(String(chunk).trim())));
    process.stdin.pause();
    if (answer !== "yes") die("not approved.");
    const approved = await call("POST", `${base}/${encodeURIComponent(recipeId)}/approve`, { hash: recipe.hash });
    console.log(`approved: recipe ${approved.id} runs every ${approved.every}.`);
  } else die("use: morph recipe add|list|run|remove|review|approve <board> …");
} else if (command === "alert") {
  const id = need(rest[0], "board");
  const base = `/api/boards/${encodeURIComponent(id)}/alerts`;
  const line = (alert: any) => `${alert.id}  ${alert.state === "broken" ? `BROKEN: ${alert.error}` : `${alert.state === "crossed" ? "CROSSED" : "ok"}: ${alert.value}`}  (notice when ${alert.when} ${alert.limit})  "${alert.name}"\n    | ${alert.sql.split("\n").join("\n    | ")}`;
  if (sub === "add") {
    const name = need(rest[1], "alert name");
    if ((flags.above === undefined) === (flags.below === undefined)) die("give one limit: --above <number> or --below <number>.");
    const when = flags.above !== undefined ? "above" : "below";
    const sql = rest.length > 2 ? rest.slice(2).join(" ") : await readInput("-");
    const alert = await call("POST", base, { name, when, limit: flags[when] === true ? undefined : flags[when], sql });
    output(alert, () => console.log(`alert on board ${id}: ${line(alert)}\n${alert.state === "crossed" ? "It is over the limit now, so the first notice comes when it is back and crosses again." : "A notice comes when it crosses the limit."}`));
  } else if (sub === "list") {
    const { alerts } = await call("GET", base);
    output(alerts, () => console.log(alerts.length ? alerts.map(line).join("\n") : `board ${id} has no alerts.`));
  } else if (sub === "remove") {
    const alertId = need(rest[1], "alert");
    const result = await call("DELETE", `${base}/${encodeURIComponent(alertId)}`, {});
    output(result, () => console.log(`removed alert ${alertId}`));
  } else if (sub === "test") {
    const result = await call("POST", `${base}/test`, {});
    output(result, () => console.log(result.desktop ? "sent. If no notice shows, allow notifications for Script Editor (macOS: System Settings → Notifications), or install notify-send (Linux)." : "desktop notices are off (morph config set notify on). Open pages show it."));
  } else die('use: morph alert add <board> "<name>" --above <n> "<sql>", or morph alert list|remove|test <board> …');
} else if (command === "open") {
  const id = need(sub, "board");
  const focus = await call("POST", "/api/focus", { board: id });
  if (flags.print || process.env.MORPH_NO_BROWSER) console.log(focus.url);
  else if (focus.tabs > 0) console.log(`shown in ${focus.tabs} open tab${focus.tabs === 1 ? "" : "s"}: ${focus.url}`);
  else {
    openUrl(focus.url);
    console.log(`opened ${focus.url}`);
  }
} else if (command === "shot") {
  const id = need(sub, "board");
  const width = flags.width === undefined ? 1440 : Number(flags.width);
  if (!Number.isInteger(width) || width < 800 || width > 3840) die("--width is a number of pixels from 800 to 3840.");
  const board = await call("GET", `/api/boards/${encodeURIComponent(id)}`);
  if (board.version < 0) die(`board ${id} has no program yet, so there is nothing to show.`);
  const block = typeof flags.block === "string" ? flags.block : null;
  if (flags.block !== undefined && !board.blocks.some((item: any) => item.name === block)) die(`no block ${block ?? ""} on board ${id}. Blocks: ${board.blocks.map((item: any) => item.name).join(", ")}`, 3);
  const browser = findBrowser();
  const url = `${BASE}/?board=${encodeURIComponent(id)}`;
  if (!browser) die(noBrowser(process.env, url), 4);
  let taken: Awaited<ReturnType<typeof takeShots>>;
  try {
    taken = await takeShots(browser!, { url: `${url}&shot`, out: resolve(typeof flags.out === "string" ? flags.out : join(HOME, "shots", id)), width, height: Math.round(Math.min(Math.max(width * 0.6, 720), 1200)), block });
  } catch (error) { die(`no picture of board ${id}: ${(error as Error).message}. The board itself is at ${url}`); }
  const { look, shots } = taken!;
  if (!shots.length) die(`the cell ${block} of board ${id} draws nothing by itself.`, 3);
  const problems = look.problems!.filter((line) => !block || line.startsWith(`block ${block}:`) || line.startsWith(`block "${block}":`));
  output({ board: id, version: board.version, width, shots, problems }, () => {
    console.log(`board ${id} · version ${board.version} · ${width} px wide${look.settled ? "" : " · it still moved when the picture was taken"}`);
    for (const shot of shots) console.log(`  ${shot.name.padEnd(8)} ${shot.path}`);
    console.log(problems.length ? `what does not show as it should:\n${problems.map((line) => `  ${line}`).join("\n")}` : "no problems found on it.");
    console.log("Look at the pictures before you say that the board is done.");
  });
} else if (command === "stop") {
  process.env.MORPH_NO_START = "1";
  await call("POST", "/api/stop", {});
  console.log(`stopped the Morph server at ${BASE}`);
} else if (command === "config") {
  const env = originalEnv();
  if (sub === "list" || !sub) {
    const list = listSettings(env);
    output(list, () => {
      for (const item of list) console.log(`${item.key.padEnd(7)} ${String(item.value ?? "(default)").padEnd(12)} ${item.source === "env" ? `from ${item.env}` : item.source === "config" ? "from config.json" : ""}`.trimEnd());
      console.log(`\nfile: ${configFile()}`);
    });
  } else if (sub === "get") {
    const key = need(rest[0], "setting");
    if (!SETTINGS[key]) die(`unknown setting ${key}. Settings: ${Object.keys(SETTINGS).join(", ")}`);
    const item = listSettings(env).find((entry) => entry.key === key)!;
    output(item, () => console.log(item.value ?? ""));
  } else if (sub === "set" || sub === "unset") {
    const key = need(rest[0], "setting");
    // Full rights let a board turn run any command with the person's rights, so only a person at a
    // terminal turns them on (or the MORPH_CLAUDE_RIGHTS variable, which they set themselves).
    if (sub === "set" && key === "rights" && rest[1] === "full") {
      if (!process.stdin.isTTY) die("rights full needs a person at a terminal (stdin is not a TTY). Type the command yourself, or set MORPH_CLAUDE_RIGHTS=full.");
      console.log("With rights full, a board turn runs Claude Code with all its tools and no prompts: it can run any command,\nread and change any file and use the network, with your rights. The default (tools) allows only reading the board.");
      process.stdout.write('Type "yes" to turn on full rights: ');
      const answer = await new Promise<string>((done) => process.stdin.once("data", (chunk) => done(String(chunk).trim())));
      process.stdin.pause();
      if (answer !== "yes") die("not changed.");
    }
    let saved: Record<string, string> = {};
    try { saved = writeSetting(key, sub === "set" ? need(rest[1], "value") : null); } catch (error: any) { die(error.message); }
    const shadow = env[SETTINGS[key].env];
    output(saved, () => {
      console.log(sub === "set" ? `${key} = ${saved[key]} (saved in ${configFile()})` : `${key} removed from ${configFile()}`);
      if (shadow !== undefined && shadow !== "") console.log(`note: ${SETTINGS[key].env}=${shadow} is set in this environment and wins over the file.`);
      if (portFile()) console.log("restart the server to use it: morph stop, then any morph command starts it again.");
    });
  } else die("use: morph config list | get <key> | set <key> <value> | unset <key>");
} else if (command === "skill") {
  if (sub === "install") {
    let skill: ReturnType<typeof installSkill>;
    try { skill = installSkill(typeof flags.dir === "string" ? flags.dir : undefined, undefined, Boolean(flags.force)); } catch (error) { die((error as Error).message); }
    console.log(`skill: ${skill.status} in ${skill.target}; it runs ${skill.bin}`);
  }
  else if (sub === "reference" && (!rest.length || ["core", "components"].includes(rest[0]))) console.log(reference(rest[0] === "components" ? "components" : "core"));
  else die("use: morph skill install [--dir <skills dir>], or morph skill reference [components]");
} else {
  die(`unknown command ${command}. See morph --help.`);
}
