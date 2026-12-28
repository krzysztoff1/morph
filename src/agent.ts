// One turn: the model reads data through the `query` tool, then writes the canvas (or a patch to it).
// Text deltas go through the streaming compiler, and each compiled program is emitted at once.
import "./config";
import { apply, compile, hasDirective, retryMessage, sayOf, serialise, type Cell } from "./document";
import { QueryError, type Database } from "./db";
import { fill } from "./engine/fence";
import { answersText, isAsk, parseAsk, QUESTION_RULES, type Answer } from "./questions";
import type { Rule } from "./rules";
import { checkMessage, lintBoard, probeUndated, touchedCells, type Facts } from "./lint";

export const MODEL = process.env.MORPH_MODEL ?? "gpt-6-luna";
const EFFORT = process.env.MORPH_EFFORT ?? "low";
const MAX_ROUNDS = 6;
const COMPILE_INTERVAL_MS = 40;
const ROWS_FOR_MODEL = 24;
const PROMPT = await Bun.file(new URL("./prompt.md", import.meta.url)).text();

const TOOL = {
  type: "function",
  name: "query",
  strict: true,
  description: "Run one read-only SQL SELECT (DuckDB dialect). The rows become data.<name> in the canvas program.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["name", "title", "sql", "range"],
    properties: {
      name: { type: "string", description: "snake_case variable name, unique on the canvas" },
      title: { type: "string", description: "Short label of what you read, shown to the user as progress, e.g. 'Lap times, top 5 finishers'" },
      sql: { type: "string" },
      range: { type: "string", enum: ["board", "own"], description: "board: the host applies the board's date range to this query (the normal case). own: the query ignores the board's range, for a block that has its own dates in its SQL." },
    },
  },
};

export type Emit = (type: string, payload?: Record<string, unknown>) => void;
export type Version = { question: string; cells: Cell[]; code: string; patch: string };
export type Table = { columns: string[]; rows: unknown[][]; sql: string; title: string; ms: number; own?: boolean; undated?: Record<string, number>; truncated?: boolean };
// `probe` runs a query with statements of the host's own first (temporary views that narrow a table), for checks.
export type Runner = { query(sql: string, own?: boolean): Promise<{ columns: string[]; rows: unknown[][]; ms: number; truncated: boolean }>; probe?(sql: string, views: string[]): Promise<{ rows: unknown[][] }> };
export type PageBrief = { brief: string };
// `pending`: the questions a turn stopped with (`@ask`), until the person answers them and the turn goes on.
export type Pending = { questions: import("./questions").Question[]; question: string; at: string };
export type Session = { id: string; source: string; cells: Cell[]; responseId: string | null; versions: Version[]; tables: Map<string, Table>; page?: PageBrief; audit?: import("./audit").Audit; pending?: Pending | null; chat?: import("./chat").Chat };

type Call = { call_id: string; name: string; arguments: string };

export class Agent {
  private started = performance.now();
  private text = "";
  private lastCode = "";
  private emitted = 0;

  constructor(private session: Session, private db: Runner, private schema: string, private sourceLabel: string, private emit: Emit, private rules: Rule[] = [], private facts?: Facts) {}

  async answer(question: string, repair?: string, answers?: Answer[]) {
    if (repair) console.warn(`[repair] ${question}\n${repair}\n--- output that failed ---\n${(this.session as any).lastOutput ?? ""}\n---`);
    let base = this.session.cells;
    const before = this.session.cells;
    let checked = false;
    let linted = Boolean(repair) || !this.facts;
    const canvas = base.length ? `Canvas now:\n\n${serialise(base)}\n\n` : "";
    const known = this.session.tables.size ? `Data already loaded: ${[...this.session.tables].map(([name, table]) => `data.${name}(${table.columns.join(", ")})`).join("; ")}\n\n` : "";
    const page = this.session.page;
    const first = page ? page.brief : `Question: ${question}`;
    const asked = answers && this.session.pending ? this.session.pending.questions : null;
    const reply = asked ? `\n\nAnswers to your questions (saved as rules too). Now write the ${base.length ? "patch" : "program"}; do not ask again.\n${answersText(asked, answers!)}` : "";
    let input: unknown[] = [{ role: "user", content: (repair ? `${canvas}${repair}` : base.length ? `${canvas}${known}Request: ${question}` : first) + reply }];
    let refused = false;
    const usage = { input: 0, output: 0, cached: 0 };
    let final: ReturnType<typeof apply> | null = null;
    let said: string | null = null;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const result = await this.streamRound(input, base);
      usage.input += result.usage.input;
      usage.output += result.usage.output;
      usage.cached += result.usage.cached;
      this.session.responseId = result.responseId ?? this.session.responseId;
      if (!result.calls.length) {
        // The model stopped to ask: the questions wait for the person, and their answers go on from this response.
        if (isAsk(this.text) && !/^@(cell|replace|edit|insert|remove|clear)\b/m.test(this.text)) {
          const questions = repair || asked || refused ? [] : parseAsk(this.text, this.rules);
          if (questions.length) {
            this.session.pending = { questions, question, at: new Date().toISOString() };
            this.emit("ask", { questions, ms: this.ms() });
            this.emit("done", { usage, ms: this.ms(), model: MODEL, asked: true, version: this.session.versions.length - 1 });
            return;
          }
          refused = true;
          this.text = "";
          this.emit("reset");
          input = [{ role: "user", content: `Do not ask now. Choose the most likely reading yourself, say it in the subtitle of the blocks it touches, and write the ${base.length ? "patch" : "program"} now.` }];
          continue;
        }
        this.session.pending = null;
        // Only a `@say` line: an answer in the chat that changes nothing on the board.
        if (!hasDirective(this.text) && sayOf(this.text) && base.length && !repair) {
          this.emit("done", { usage, ms: this.ms(), model: MODEL, reply: true, say: sayOf(this.text), version: this.session.versions.length - 1 });
          return;
        }
        said = sayOf(this.text) ?? said;
        final = apply(base, this.text, true);
        // A program that reads a result that no query loaded would fail in the browser. The model gets
        // one more round to run that query or to patch the cells, before the page is declared final.
        const missing = checked ? [] : this.missingData(final.cells);
        const failed = checked ? [] : final.errors;
        if (missing.length || failed.length) {
          checked = true;
          this.emitProgram(final, false);
          base = final.cells.map(({ name, source }) => ({ name, source }));
          this.text = "";
          this.emit("reset");
          input = [{ role: "user", content: retryMessage(missing, failed, [...this.session.tables.keys()]) }];
          final = null;
          continue;
        }
        // The host's check of the blocks this turn wrote: misleading numbers go back once.
        const fix = linted ? [] : lintBoard({ ...this.facts!, cells: final.cells, tables: this.session.tables, only: touchedCells(before, final.cells) }).filter((item) => item.level === "fix");
        linted = true;
        if (fix.length) {
          this.emitProgram(final, false);
          base = final.cells.map(({ name, source }) => ({ name, source }));
          this.text = "";
          this.emit("reset");
          input = [{ role: "user", content: checkMessage(fix) }];
          final = null;
          continue;
        }
        this.emitProgram(final, true);
        break;
      }
      if (this.text) {
        this.text = "";
        this.emit("reset");
      }
      input = await this.runQueries(result.calls);
    }

    if (final) {
      this.session.cells = final.cells.map(({ name, source }) => ({ name, source }));
      if (!repair || !this.session.versions.length) this.session.versions.push({ question, cells: this.session.cells, code: this.lastCode, patch: this.text });
      else Object.assign(this.session.versions[this.session.versions.length - 1], { cells: this.session.cells, code: this.lastCode });
    }
    (this.session as any).lastOutput = this.text;
    this.emit("done", { usage, ms: this.ms(), model: MODEL, say: said, patch: this.text, sources: describe(this.session), source: serialise(this.session.cells), version: this.session.versions.length - 1 });
  }

  private missingData(cells: Cell[]) {
    const names = new Set<string>();
    for (const cell of cells) for (const match of cell.source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)) if (!this.session.tables.has(match[1])) names.add(match[1]);
    return [...names];
  }

  private async streamRound(input: unknown[], base: Cell[]) {
    const calls: Call[] = [];
    let responseId: string | null = null;
    const usage = { input: 0, output: 0, cached: 0 };
    let lastCompile = 0;

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        reasoning: { effort: EFFORT },
        instructions: this.instructions(),
        input,
        tools: [TOOL],
        previous_response_id: this.session.responseId ?? undefined,
        max_output_tokens: 16000,
        stream: true,
      }),
    });
    if (!response.ok || !response.body) throw new Error(`Model error ${response.status}: ${(await response.text()).slice(0, 400)}`);

    for await (const event of sse(response.body)) {
      switch (event.type) {
        case "response.output_text.delta":
          if (!this.text) this.emit("status", { phase: "writing", ms: this.ms() });
          this.text += event.delta ?? "";
          this.emit("text", { delta: event.delta ?? "" });
          if (performance.now() - lastCompile >= COMPILE_INTERVAL_MS) {
            this.emitProgram(apply(base, this.text, false), false);
            lastCompile = performance.now();
          }
          break;
        case "response.output_item.done":
          if (event.item?.type === "function_call") calls.push(event.item);
          break;
        case "response.completed":
        case "response.incomplete": {
          responseId = event.response?.id ?? null;
          const raw = event.response?.usage ?? {};
          usage.input = raw.input_tokens ?? 0;
          usage.output = raw.output_tokens ?? 0;
          usage.cached = raw.input_tokens_details?.cached_tokens ?? 0;
          break;
        }
        case "response.failed":
        case "error":
          throw new Error(event.response?.error?.message ?? event.message ?? "The model returned an error.");
      }
    }
    return { calls, responseId, usage };
  }

  private async runQueries(calls: Call[]) {
    const results = await Promise.all(calls.map((call) => this.runQuery(call)));
    const data: Record<string, unknown> = {};
    for (const result of results) if (result.table) data[result.name] = result.table;
    if (Object.keys(data).length) this.emit("data", { data });
    return results.map((result) => ({ type: "function_call_output", call_id: result.call_id, output: result.output }));
  }

  private async runQuery(call: Call) {
    let name = `q${this.session.tables.size}`;
    let title = "";
    try {
      const args = JSON.parse(call.arguments || "{}");
      name = String(args.name ?? "").replace(/[^a-zA-Z0-9_]/g, "_") || name;
      title = String(args.title ?? "");
      this.emit("query", { id: call.call_id, name, title, state: "running", sql: args.sql });
      const own = args.range === "own";
      const result = await this.db.query(args.sql, own);
      const undated = this.facts && this.db.probe ? await probeUndated(String(args.sql), this.facts.traps, this.facts.tableNames, (sql, views) => this.db.probe!(sql, views), this.facts.views) : undefined;
      this.session.tables.set(name, { columns: result.columns, rows: result.rows, sql: String(args.sql), title, ms: result.ms, own, ...(result.truncated ? { truncated: true } : {}), ...(undated ? { undated } : {}) });
      this.emit("query", { id: call.call_id, name, title, state: "done", rows: result.rows.length, ms: result.ms });
      const shown = result.rows.slice(0, ROWS_FOR_MODEL);
      const note = result.rows.length > shown.length ? `You see the first ${shown.length} rows; data.${name} holds all ${result.rows.length}.` : undefined;
      const output = { variable: `data.${name}`, columns: result.columns, row_count: result.rows.length, rows: shown, note, warning: result.truncated ? "Result cut at the row limit. Aggregate or filter." : undefined };
      return { call_id: call.call_id, name, table: { columns: result.columns, rows: result.rows }, output: JSON.stringify(output) };
    } catch (error) {
      if (!(error instanceof QueryError) && !(error instanceof SyntaxError)) throw error;
      this.emit("query", { id: call.call_id, name, title, state: "error", error: error.message });
      return { call_id: call.call_id, name, table: null, output: JSON.stringify({ error: error.message }) };
    }
  }

  private emitProgram(applied: ReturnType<typeof apply>, final: boolean) {
    const program = compile(applied);
    if (!final && program.code === this.lastCode) return;
    this.lastCode = program.code;
    this.emitted += 1;
    this.emit("program", { seq: this.emitted, code: program.code, blocks: program.blocks, cells: program.cells, live: applied.live, final, chars: this.text.length, ms: this.ms() });
  }

  private instructions() {
    return fill(PROMPT, { source: this.sourceLabel, today: new Date().toISOString().slice(0, 10), schema: this.schema, asking: QUESTION_RULES });
  }

  private ms() {
    return Math.round(performance.now() - this.started);
  }
}

// For each cell, the queries whose results it reads. This is what the "data" view of a block shows.
export const describe = (session: Session) => ({
  queries: Object.fromEntries([...session.tables].map(([name, table]) => [name, { title: table.title, sql: table.sql, rows: table.rows.length, ms: table.ms, own: Boolean(table.own), truncated: Boolean(table.truncated) }])),
  cells: Object.fromEntries(session.cells.map((cell) => [cell.name, [...new Set([...cell.source.matchAll(/\bdata\.([A-Za-z_]\w*)/g)].map((match) => match[1]))].filter((name) => session.tables.has(name))])),
});

async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body as any) {
    buffer += decoder.decode(chunk, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
      if (!data || data === "[DONE]") continue;
      try {
        yield JSON.parse(data);
      } catch {
        // A malformed event is skipped; the stream continues.
      }
    }
  }
}
