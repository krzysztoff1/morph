// Any other file: Claude writes a small reader for it. Morph opens the file itself (unzips it, reads the cells of a
// spreadsheet, takes samples of a text) and shows the model a sample. The model has no tools: it answers with a
// JavaScript function that turns this file into tables. The function runs in a sealed engine (QuickJS): there is no
// file system, no network and no clock to wait on in there, and its time and memory are limited. The reader is kept
// with the board and the file's header, so a newer file with the same header is read again with no model call.
import { extname } from "node:path";
import { json } from "./engine";
import { openFile, runReader, type Cell, type Made, type Opened, type Sheet } from "./reader";

const MB = 1024 * 1024;
const SAMPLE = 14_000;

// `header`: the column names of the file that the reader was written for (headerOf).
export type Reader = { code: string; note: string; shape: string; header?: string };

// ---------- what the model sees ----------

const cut = (text: string, most: number) => {
  if (text.length <= most) return text;
  const head = Math.floor(most * 0.6), middle = Math.floor(most * 0.2), centre = Math.floor(text.length / 2);
  return `${text.slice(0, head)}\n[… ${centre - head} characters left out …]\n${text.slice(centre, centre + middle)}\n[… left out …]\n${text.slice(-middle)}`;
};
const line = (row: Cell[], index: number) => `${index}: ${JSON.stringify(row.slice(0, 40).map((cell) => (typeof cell === "string" && cell.length > 80 ? `${cell.slice(0, 80)}…` : cell ?? null)))}`;
const sheetText = (sheet: Sheet) => {
  const { rows } = sheet, last = rows.length, picks = new Set<number>();
  for (let at = 0; at < Math.min(last, 24); at += 1) picks.add(at);
  for (let part = 1; part < 6; part += 1) picks.add(Math.floor((last * part) / 6));
  for (let at = Math.max(0, last - 8); at < last; at += 1) picks.add(at);
  return `sheet ${JSON.stringify(sheet.name)}: ${last} rows, up to ${rows.reduce((most, row) => Math.max(most, row.length), 0)} columns. Rows by index:\n${[...picks].filter((at) => at < last).sort((a, b) => a - b).map((at) => line(rows[at], at)).join("\n")}`;
};
export const describeFile = (file: Opened) => {
  const head = `File name: ${file.name}\nKind: ${file.kind}\nSize: ${file.bytes.length} bytes\n\n`;
  if (file.kind === "spreadsheet") return head + cut(file.sheets!.slice(0, 12).map(sheetText).join("\n\n"), SAMPLE * 2);
  if (file.kind === "archive") return `${head}Files inside:\n${file.entries!.slice(0, 60).map((entry) => `${entry.name} (${entry.size} bytes${entry.text === null ? ", not text" : ""})`).join("\n")}\n\n${file.entries!.filter((entry) => entry.text).slice(0, 4).map((entry) => `--- ${entry.name}\n${cut(entry.text!, SAMPLE / 3)}`).join("\n\n")}`;
  if (file.kind === "text") return `${head}${file.text!.split("\n").length} lines.\n\n${cut(file.text!, SAMPLE)}`;
  return `${head}First bytes: ${[...file.bytes.subarray(0, 256)].map((byte) => byte.toString(16).padStart(2, "0")).join(" ")}\n\nReadable pieces:\n${cut((new TextDecoder("latin1").decode(file.bytes.subarray(0, MB)).match(/[\x20-\x7e]{6,}/g) ?? []).join("\n"), SAMPLE / 2)}`;
};
// Two files have one shape when a reader for one can be tried on the other.
const shapeOf = (file: Opened) => `${file.kind}:${extname(file.name).toLowerCase()}`;

const SYSTEM = `A person gives a data tool a file that it cannot read by itself. You get a sample of the file. Write a JavaScript function that turns the WHOLE file into clean tables.

The function: \`function read(file) { ... return { tables: [{ name, columns: ["..."], rows: [[...], ...] }] }; }\`
\`file\` holds: file.name; file.kind; and
- kind "spreadsheet": file.sheets = [{ name, rows }], rows = arrays of cells (string, number, true/false or null). Dates are already text ("2026-03-01" or "2026-03-01 14:05:00"). A row can be shorter than the others or empty.
- kind "text": file.text, the whole text.
- kind "archive": file.entries = [{ name, size, text }], text is null for a file that is not text.
- kind "binary": file.bytes, an array of numbers.

It runs in a bare ES2020 engine: no require, import, fetch, DOM, Buffer, timers or Intl. Only the language itself.

Rules:
- Read every row of the file, not only the sample. Find headers and blocks by what they look like, not by a fixed row count, so that next month's file works too.
- One table per kind of record, one row per record, one column per fact. Leave out title rows, empty rows, repeated headers and total or subtotal rows. Merged group labels above rows become a column. Months or years across the top become rows (a period column and a value column).
- Several sheets or files with the same columns become one table with a column that names the sheet.
- Never invent, estimate or correct a value. A cell you cannot read is null.
- Numbers are numbers: take away thousands separators, currency signs and unit text (keep the unit in the column name, such as amount_eur). Mind decimal commas. Codes, phone numbers and ids with leading zeros stay text.
- Dates are text, "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS". Read the day and month order from the values.
- Names of tables and columns: short snake_case ASCII in the language of the file.
- Throw an Error with a clear sentence when the file does not have the expected layout.

Return:
- possible: false when the file holds no table-like data that you can read this way (a photo, a scanned page, an encrypted file). Then code is "" and note says why in one plain sentence.
- code: the function, plain JavaScript, no code fence.
- note: one or two short plain English sentences for the person, 220 characters at most: what became a table, and what you left out ("Left out 3 title rows and the total row."). Say it when a value could not be read. No praise, no technical words.`;
const SCHEMA = { type: "object", additionalProperties: false, required: ["possible", "code", "note"], properties: { possible: { type: "boolean" }, code: { type: "string" }, note: { type: "string" } } };

// ---------- the header ----------

// A reader can take a column by its place, so on a file whose columns moved it gives wrong numbers and no error. The
// header row says if they moved: a row of names, with at least one plain value under a name. Of the rows near the top
// that look like that, the widest is the header (the lines above a table are often "Company | Acme"). A file with no
// such row, such as a log, has the header "".
const HEAD_ROWS = 60, HEAD_TEXT = 200_000;
const YEAR = /^(19|20)\d\d$/;
const isName = (cell: unknown) => typeof cell === "string" && (/^[^\d]*\p{L}/u.test(cell) || YEAR.test(cell.trim()));
const isValue = (cell: unknown) => typeof cell === "number" || typeof cell === "boolean" || (typeof cell === "string" && /^[^\p{L}]*\d[^\p{L}]*$/u.test(cell));
const filled = (row: Cell[] = []) => row.filter((cell) => cell !== null && cell !== "");
const headerRow = (rows: Cell[][]) => {
  const near = rows.slice(0, HEAD_ROWS).filter((row) => filled(row).length);
  let best: Cell[] = [];
  for (const [at, row] of near.entries()) {
    const names = filled(row).map((cell) => (typeof cell === "number" && YEAR.test(String(cell)) ? String(cell) : cell));
    const under = near[at + 1];
    if (names.length < 2 || names.length <= filled(best).length || !names.every(isName) || !under) continue;
    if (names.some((name) => /\p{L}/u.test(String(name))) && row.some((cell, column) => cell !== null && cell !== "" && isValue(under[column]))) best = row;
  }
  return best.map((cell) => String(cell ?? "").replace(/\s+/g, " ").trim());
};
const splitLine = (text: string, mark: string) => {
  const cells: string[] = [];
  let cell = "", quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (char === mark && !quoted) { cells.push(cell.trim()); cell = ""; }
    else cell += char;
  }
  return [...cells, cell.trim()];
};
const headerOfText = (text: string) => {
  // A saved web page or an old "xls" that is HTML names its columns in <th>.
  const near = text.slice(0, HEAD_TEXT), named = [...near.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((match) => match[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
  if (named.length) return named;
  const lines = near.split(/\r?\n/).slice(0, HEAD_ROWS);
  return [";", "\t", "|", ","].map((mark) => headerRow(lines.map((item) => splitLine(item, mark)))).reduce((best, row) => (filled(row).length > filled(best).length ? row : best), []);
};
export const headerOf = (file: Opened) => {
  const parts = file.kind === "spreadsheet" ? file.sheets!.map((sheet) => headerRow(sheet.rows)) : file.kind === "text" ? [headerOfText(file.text!)] : file.kind === "archive" ? file.entries!.map((entry) => (entry.text ? headerOfText(entry.text) : [])) : [];
  // Sheets and files with the same columns (one for each month) count once, so one more month is no new header.
  const found = [...new Set(parts.filter((part) => part.length).map((part) => JSON.stringify(part)))].sort();
  return found.join("\n");
};

// ---------- the whole way ----------

export type Ask = (call: { system: string; user: string; schema: object; name: string; maxTokens?: number }) => Promise<any>;

export const transform = async (input: Uint8Array, name: string, saved: Reader | null = null, ask: Ask = json): Promise<{ tables: Made[]; reader: Reader; model: boolean }> => {
  const file = await openFile(input, name), shape = shapeOf(file), header = headerOf(file);
  // The reader of an earlier file with this name comes first, when the columns are the same ones in the same order. It
  // gives an error on another layout. In both cases the model looks again.
  if (saved?.shape === shape && saved.header === header) try { return { tables: await runReader(saved.code, file), reader: saved, model: false }; } catch { /* the layout changed */ }
  const about = describeFile(file);
  let problem = "";
  for (let round = 0; round < 2; round += 1) {
    const answer = await ask({ system: SYSTEM, user: problem ? `${about}\n\n${problem}` : about, schema: SCHEMA, name: "file_reader", maxTokens: 8000 });
    const note = String(answer?.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!answer?.possible) throw new Error(note || "Claude found no table in this file.");
    try { return { tables: await runReader(String(answer.code), file), reader: { code: String(answer.code), note, shape, header }, model: true }; }
    catch (error) { problem = `Your last reader failed on the whole file.\nError: ${(error as Error).message}\nThe reader was:\n${String(answer.code).slice(0, 12_000)}\nWrite it again so that it works.`; if (round) throw new Error(`Claude could not turn this file into a table: ${(error as Error).message}`); }
  }
  throw new Error("Claude could not turn this file into a table.");
};

// Files that DuckDB reads by itself. Everything else, and a file of these kinds that it cannot read, goes to the model.
const DIRECT = new Set([".csv", ".tsv", ".json", ".jsonl", ".ndjson", ".parquet", ".pq", ".sqlite", ".sqlite3", ".db", ".duckdb"]);
export const readsDirectly = (name: string) => DIRECT.has(extname(name).toLowerCase());
export const mayNeedReader = (name: string) => [".csv", ".tsv", ".json", ".jsonl", ".ndjson"].includes(extname(name).toLowerCase());
