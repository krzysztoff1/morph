// Recipes keep a board fresh with no model call. A recipe is a saved shell command whose output (JSON,
// NDJSON or CSV rows) becomes one table of the board, on a timer. Any command is allowed, so the person
// approves each recipe once: the approval holds the hash of the command, its folder and its mode, and a
// recipe where one of them changed runs again only after a new approval. Every run is logged in runs.log.
// One file per board: boards/<id>/recipes.json. One recipe per table: the recipe id is the table name.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Approver = "page" | "cli";
export type Recipe = {
  id: string; table: string; command: string; cwd: string; every: string; format: "json" | "csv" | "ndjson"; mode: "replace" | "append";
  created: string; createdBy: string;
  approvedHash: string | null; approvedBy: Approver | null; approvedAt: string | null;
  lastRun: string | null; lastOk: string | null; lastError: string | null; rows: number | null;
};
export type RecipeInput = { table: unknown; command: unknown; cwd: unknown; every: unknown; format?: unknown; mode?: unknown };

export const FORMATS = ["json", "csv", "ndjson"] as const;
const MIN_SECONDS = 2;
const LOG_BYTES = 1024 * 1024;

// What an approval covers: the command, the folder it runs in, and whether its rows replace the table or are
// added to it. A new schedule, format or table keeps the approval.
export const recipeHash = (recipe: Pick<Recipe, "command" | "cwd" | "mode">) => createHash("sha256").update(JSON.stringify([recipe.command, recipe.cwd, recipe.mode])).digest("hex").slice(0, 32);
export const isApproved = (recipe: Recipe) => recipe.approvedHash !== null && recipe.approvedHash === recipeHash(recipe);
export const approval = (recipe: Recipe) => (isApproved(recipe) ? "approved" : recipe.approvedHash ? "changed" : "unapproved");

// ---------- schedules: "30s", "15m", "2h", "1d", plain seconds, or five cron fields ----------

type Every = { seconds: number } | { cron: Set<number>[] };
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

const cronField = (text: string, [low, high]: [number, number]) => {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = part.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!match) throw new Error(`Schedule: "${part}" is not a cron field.`);
    const from = match[1] === "*" ? low : Number(match[2]);
    const to = match[1] === "*" ? high : match[3] !== undefined ? Number(match[3]) : match[4] ? high : from;
    const step = Number(match[4] ?? 1);
    if (from < low || to > high || from > to || step < 1) throw new Error(`Schedule: "${part}" is out of range ${low}-${high}.`);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
};

export const parseEvery = (text: string): Every => {
  const value = String(text ?? "").trim();
  const simple = value.match(/^(\d+)\s*([smhd]?)$/i);
  if (simple) {
    const seconds = Number(simple[1]) * UNITS[(simple[2] || "s").toLowerCase()];
    if (seconds < MIN_SECONDS) throw new Error(`Schedule: at least ${MIN_SECONDS} seconds.`);
    return { seconds };
  }
  const fields = value.split(/\s+/);
  if (fields.length !== 5) throw new Error('Schedule: use 30s, 15m, 2h, 1d, a number of seconds, or five cron fields ("*/15 * * * *").');
  return { cron: fields.map((field, index) => cronField(field, RANGES[index])) };
};

// The first time after `after` (ms) when a recipe with this schedule is due. Cron fields read local time.
export const nextRun = (every: string, after: number) => {
  const parsed = parseEvery(every);
  if ("seconds" in parsed) return after + parsed.seconds * 1000;
  const [minutes, hours, days, months, weekdays] = parsed.cron;
  const date = new Date(after);
  date.setSeconds(0, 0);
  const end = after + 366 * 86400 * 1000;
  date.setMinutes(date.getMinutes() + 1);
  while (date.getTime() <= end) {
    // A day that does not match is skipped whole.
    if (!(days.has(date.getDate()) && months.has(date.getMonth() + 1) && weekdays.has(date.getDay()))) {
      date.setHours(24, 0, 0, 0);
      continue;
    }
    if (minutes.has(date.getMinutes()) && hours.has(date.getHours())) return date.getTime();
    date.setMinutes(date.getMinutes() + 1);
  }
  return Number.POSITIVE_INFINITY;
};

// The next due time of a recipe, computed once per schedule and last run: the scheduler asks every second.
const dueCache = new Map<string, number>();
export const dueAt = (recipe: Pick<Recipe, "every" | "lastRun">) => {
  if (!recipe.lastRun) return 0;
  const key = `${recipe.every}\n${recipe.lastRun}`;
  let at = dueCache.get(key);
  if (at === undefined) {
    try { at = nextRun(recipe.every, Date.parse(recipe.lastRun)); } catch { at = Number.POSITIVE_INFINITY; }
    if (dueCache.size > 5000) dueCache.clear();
    dueCache.set(key, at);
  }
  return at;
};

// A recipe that never ran is due now. One whose last run is long past is due once: runs missed while the
// server was down are not made up one by one.
export const isDue = (recipe: Recipe, now: number) => isApproved(recipe) && dueAt(recipe) <= now;

// ---------- the file ----------

const cache = new Map<string, Recipe[]>();
const pathOf = (dir: string, board: string) => join(dir, board, "recipes.json");

export const loadRecipes = (dir: string, board: string): Recipe[] => {
  const path = pathOf(dir, board);
  if (cache.has(path)) return cache.get(path)!;
  let recipes: Recipe[] = [];
  try { if (existsSync(path)) recipes = (JSON.parse(readFileSync(path, "utf8")).recipes ?? []).filter((recipe: any) => recipe && typeof recipe.command === "string"); } catch { /* a broken file means no recipes */ }
  cache.set(path, recipes);
  return recipes;
};

export const saveRecipes = (dir: string, board: string, recipes: Recipe[]) => {
  const path = pathOf(dir, board);
  mkdirSync(join(dir, board), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify({ recipes }, null, 1));
  renameSync(`${path}.tmp`, path);
  cache.set(path, recipes);
};

// Every change to a board's recipes is one read-modify-write with no await inside, so two changes (an
// approval and a new command, a run's result and a removal) never overwrite each other.
export const updateRecipes = (dir: string, board: string, change: (recipes: Recipe[]) => Recipe[]) => {
  const next = change(loadRecipes(dir, board));
  saveRecipes(dir, board, next);
  return next;
};

export const forgetRecipes = (dir: string, board: string) => { cache.delete(pathOf(dir, board)); };

// Characters that can make the text the person approves look unlike the command that runs: control
// characters (a carriage return hides what comes before it, ESC starts terminal codes), invisible format
// characters and bidi overrides, and line or paragraph separators. Newline and tab are allowed.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const MAX_LINES = 40;
const visibleText = (text: string, what: string, max: number) => {
  const bad = [...text].find((char) => char !== "\n" && char !== "\t" && HIDDEN.test(char));
  if (bad !== undefined) throw new Error(`The ${what} holds a hidden or control character (U+${bad.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}), so what the person approves could differ from what runs. Remove it.`);
  if (text.length > max) throw new Error(`The ${what} has at most ${max} characters.`);
  if (text.split("\n").length > MAX_LINES) throw new Error(`The ${what} has at most ${MAX_LINES} lines. Put a longer command in a script and run the script.`);
  return text;
};

// A recipe as the person gave it, checked. It always starts unapproved, also when it replaces one that was approved.
export const makeRecipe = (input: RecipeInput, createdBy: string, tableName: RegExp): Recipe => {
  const table = String(input.table ?? "");
  if (!tableName.test(table)) throw new Error("Table name: lower case letters, digits and _, starting with a letter or _.");
  const command = visibleText(String(input.command ?? ""), "command", 4000);
  if (!command.trim()) throw new Error("A recipe needs a command.");
  const cwd = visibleText(String(input.cwd ?? ""), "folder", 1000);
  if (!cwd.startsWith("/") || cwd.includes("\n")) throw new Error("A recipe needs the absolute folder it runs in (cwd), on one line.");
  const every = String(input.every ?? "").trim();
  if (nextRun(every, Date.now()) === Number.POSITIVE_INFINITY) throw new Error(`Schedule: "${every}" never comes within a year.`);
  const format = String(input.format ?? "json") as Recipe["format"];
  if (!FORMATS.includes(format)) throw new Error("Format: json, csv or ndjson.");
  const mode = String(input.mode ?? "replace") as Recipe["mode"];
  if (mode !== "replace" && mode !== "append") throw new Error("Mode: replace or append.");
  return { id: table, table, command, cwd, every, format, mode, created: new Date().toISOString(), createdBy, approvedHash: null, approvedBy: null, approvedAt: null, lastRun: null, lastOk: null, lastError: null, rows: null };
};

// The command as a terminal shows it safely: anything that is not plain printable text is written as \xNN or
// \u{…}, so nothing in it can move the cursor, recolour the screen or reorder the text.
export const escapeForTerminal = (text: string) => [...text].map((char) => (char === "\n" || char === "\t" || !HIDDEN.test(char) ? char : char.codePointAt(0)! < 256 ? `\\x${char.codePointAt(0)!.toString(16).padStart(2, "0")}` : `\\u{${char.codePointAt(0)!.toString(16)}}`)).join("");

// Copies of recipes (a board made from another board's data) keep everything except the approval.
export const withoutApproval = (recipes: Recipe[]) => recipes.map((recipe) => ({ ...recipe, approvedHash: null, approvedBy: null, approvedAt: null }));

// ---------- running a command ----------

export type Ran = { ok: true; text: string; ms: number } | { ok: false; error: string; ms: number };

// The person's command runs through sh -c as written; nothing Morph adds goes into the command text.
// It runs with the person's rights in its folder, in its own process group, stopped after `timeoutMs` or
// when its output passes `maxBytes`.
// Every recipe command that runs now, by process group, with the board it belongs to. They stop with the
// server however it exits, and with their board when it is deleted.
const live = new Map<number, { board: string; stop: (why: string) => void }>();
export const stopRecipes = (board?: string, why = "Morph stopped") => {
  for (const [, child] of live) if (board === undefined || child.board === board) child.stop(why);
};
export const liveRecipes = () => [...live.keys()];
process.on("exit", () => stopRecipes());

export const runCommand = async (command: string, cwd: string, { timeoutMs = 60000, maxBytes = 16 * 1024 * 1024, board = "" } = {}): Promise<Ran> => {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { ok: false, error: `The folder ${cwd} does not exist.`, ms: ms() };
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^MORPH_TOKEN$/.test(key)) env[key] = value;
  const child = Bun.spawn(["/bin/sh", "-c", command], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true } as any);
  const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
  let stopped: string | null = null;
  const timer = setTimeout(() => { stopped = `it ran longer than ${Math.round(timeoutMs / 1000)} s`; kill(); }, timeoutMs);
  live.set(child.pid, { board, stop: (why) => { stopped ??= why; kill(); } });
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  child.exited.then(() => setTimeout(() => reader.cancel().catch(() => {}), 1000));
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
    if (done || !value) break;
    size += value.length;
    if (size > maxBytes) { stopped = `its output passed ${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB`; kill(); break; }
    chunks.push(value);
  }
  const code = await child.exited;
  clearTimeout(timer);
  kill();
  live.delete(child.pid);
  const stderr = await Promise.race([new Response(child.stderr).text(), Bun.sleep(500).then(() => "")]);
  if (stopped) return { ok: false, error: `Stopped: ${stopped}.`, ms: ms() };
  if (code !== 0) return { ok: false, error: `Exit code ${code}${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ""}`, ms: ms() };
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return { ok: false, error: "The command printed nothing.", ms: ms() };
  return { ok: true, text, ms: ms() };
};

// ---------- the run log ----------

export const logRun = (dir: string, board: string, entry: Record<string, unknown>) => {
  const path = join(dir, board, "runs.log");
  try {
    if (existsSync(path) && statSync(path).size > LOG_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch (error) {
    console.warn(`[recipes] ${board}: run not logged`, error);
  }
};

// ---------- the scheduler ----------

// The scheduler decides what is due; running is the host's job. `tick` is called once a second by the
// server (and with a fake clock by the tests). Timer runs and "run now" share one in-flight set, so a
// recipe never runs twice at once: `runNow` answers null while it runs.
export const createScheduler = <T>(boards: () => string[], recipes: (board: string) => Recipe[], run: (board: string, id: string, by: string) => Promise<T>) => {
  const running = new Set<string>();
  const start = (board: string, id: string, by: string) => {
    const key = `${board}/${id}`;
    if (running.has(key)) return null;
    running.add(key);
    return run(board, id, by).finally(() => running.delete(key));
  };
  const tick = (now = Date.now()) => {
    const started: Promise<unknown>[] = [];
    for (const board of boards()) {
      for (const recipe of recipes(board)) {
        if (running.has(`${board}/${recipe.id}`) || !isDue(recipe, now)) continue;
        started.push(start(board, recipe.id, "timer")!.catch((error) => console.warn(`[recipes] ${board}/${recipe.id}`, error)));
      }
    }
    return Promise.all(started);
  };
  return { tick, running, runNow: start };
};
