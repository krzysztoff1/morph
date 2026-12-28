// Opening a file that DuckDB cannot read, and running the reader that Claude wrote for it (transform.ts). Both can take
// long on a large file, so the server runs them in a worker (offThread), and its other requests go on. This module
// loads neither the engine nor DuckDB, so that worker starts fast.
import { inflateRawSync, gunzipSync } from "node:zlib";
import { getQuickJS, shouldInterruptAfterDeadline, type QuickJSContext } from "quickjs-emscripten";
import { decodeOld } from "./encoding";

const MB = 1024 * 1024;
const MAX_FILE = 60 * MB, MAX_OPEN = 200 * MB, MAX_ROWS = 2_000_000;
export const RUN_MS = 60_000;
const RUN_MEMORY = 1024 * MB;

export type Cell = string | number | boolean | null;
export type Sheet = { name: string; rows: Cell[][] };
export type Opened = { name: string; kind: "spreadsheet" | "archive" | "text" | "binary"; text?: string; sheets?: Sheet[]; entries?: { name: string; size: number; text: string | null }[]; bytes: Uint8Array };
export type Made = { name: string; columns: string[]; rows: Cell[][] };

// ---------- opening ----------

type Entry = { name: string; size: number; read: () => Uint8Array };
// A zip file from its central directory. Sizes are checked before anything is unpacked, so a small file cannot fill the memory.
export const unzip = (bytes: Uint8Array): Entry[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at -= 1) if (view.getUint32(at, true) === 0x06054b50) { end = at; break; }
  if (end < 0) throw new Error("The archive is damaged.");
  const entries: Entry[] = [];
  let at = view.getUint32(end + 16, true), open = 0;
  for (let index = 0; index < view.getUint16(end + 10, true) && at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50; index += 1) {
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true), nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (name.endsWith("/")) continue;
    open += size;
    if (open > MAX_OPEN) throw new Error("The archive is too large when it is unpacked.");
    entries.push({ name, size, read: () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true), body = bytes.subarray(start, start + packed);
      if (method === 0) return body;
      if (method === 8) return new Uint8Array(inflateRawSync(body, { maxOutputLength: Math.max(size, 1) }));
      throw new Error("The archive uses a compression that Morph cannot open.");
    } });
  }
  return entries;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, code: string) => (code[0] === "#" ? String.fromCodePoint(code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1))) : ENTITIES[code] ?? all));
const attribute = (tag: string, name: string) => { const found = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return found ? plain(found[1]) : null; };
const textIn = (xml: string) => plain([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((match) => match[1] ?? "").join(""));

// Excel counts days from 1899-12-30 (or from 1904). A cell is a date only by its number format.
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateFormat = (format: string) => /[ymdhs]/i.test(format.replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|_.|\*./gi, ""));
const dayOf = (serial: number, from1904: boolean) => {
  const time = Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86_400_000);
  if (!Number.isFinite(time) || Math.abs(time) > 8.64e15) return null;
  const text = new Date(time).toISOString();
  return serial < 1 ? text.slice(11, 19) : text.endsWith("T00:00:00.000Z") ? text.slice(0, 10) : text.slice(0, 19).replace("T", " ");
};
const columnOf = (reference: string) => { let column = 0; for (const letter of reference) { const code = letter.charCodeAt(0); if (code < 65 || code > 90) break; column = column * 26 + code - 64; } return column - 1; };

export const readSpreadsheet = (entries: Entry[]): Sheet[] => {
  const file = (name: string) => { const entry = entries.find((item) => item.name === name); return entry ? new TextDecoder().decode(entry.read()) : ""; };
  const workbook = file("xl/workbook.xml"), links = new Map([...file("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [attribute(tag, "Id"), attribute(tag, "Target")]));
  const shared = [...file("xl/sharedStrings.xml").matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((match) => textIn(match[1] ?? ""));
  const styles = file("xl/styles.xml"), formats = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map(([tag]) => [Number(attribute(tag, "numFmtId")), attribute(tag, "formatCode") ?? ""]));
  const dates = [...(styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? "").matchAll(/<xf\b[^>]*>/g)].map(([tag]) => { const id = Number(attribute(tag, "numFmtId")); return formats.has(id) ? isDateFormat(formats.get(id)!) : BUILT_IN_DATES.has(id); });
  const from1904 = /date1904="(1|true)"/.test(workbook);
  return [...workbook.matchAll(/<sheet\b[^>]*>/g)].flatMap(([tag]) => {
    const target = links.get(attribute(tag, "r:id")) ?? "", xml = file(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    if (!xml) return [];
    const rows: Cell[][] = [];
    for (const [, head, body] of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const at = Number(attribute(` ${head}`, "r") ?? rows.length + 1) - 1, row: Cell[] = [];
      for (const [, open, inner] of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const reference = attribute(` ${open}`, "r"), column = reference ? columnOf(reference) : row.length, type = attribute(` ${open}`, "t"), raw = inner?.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1];
        if (column < 0 || column > 16_384) continue;
        while (row.length < column) row.push(null);
        const value = raw === undefined ? null : plain(raw);
        row[column] = type === "inlineStr" ? textIn(inner ?? "") : value === null ? null : type === "s" ? shared[Number(value)] ?? null : type === "b" ? value === "1" : type === "str" ? value : type === "e" ? null : dates[Number(attribute(` ${open}`, "s") ?? 0)] ? dayOf(Number(value), from1904) : Number(value);
      }
      if (at > rows.length + 1000 && !row.some((cell) => cell !== null)) continue;
      while (rows.length < at && rows.length < MAX_ROWS) rows.push([]);
      rows[at] = row;
    }
    while (rows.length && !rows.at(-1)!.some((cell) => cell !== null && cell !== "")) rows.pop();
    return [{ name: attribute(tag, "name") ?? "Sheet", rows }];
  });
};

const asText = (bytes: Uint8Array) => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const head = bytes.subarray(0, 65_536);
  let odd = 0;
  for (const byte of head) if (byte === 0 || (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 27 && byte !== 12)) odd += 1;
  if (odd > head.length * 0.01) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return decodeOld(bytes); }
};

export const open = (input: Uint8Array, name: string): Opened => {
  if (input.length > MAX_FILE) throw new Error(`Files that Claude has to read first can hold ${MAX_FILE / MB} MB at most.`);
  if (!input.length) throw new Error("The file is empty.");
  const bytes = input[0] === 0x1f && input[1] === 0x8b ? new Uint8Array(gunzipSync(input, { maxOutputLength: MAX_OPEN })) : input;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const entries = unzip(bytes);
    if (entries.some((entry) => entry.name === "xl/workbook.xml")) return { name, kind: "spreadsheet", sheets: readSpreadsheet(entries), bytes };
    return { name, kind: "archive", entries: entries.slice(0, 500).map((entry) => ({ name: entry.name, size: entry.size, text: asText(entry.read()) })), bytes };
  }
  const text = asText(bytes);
  return text === null ? { name, kind: "binary", bytes } : { name, kind: "text", text, bytes };
};

// ---------- running the reader ----------

const slug = (value: unknown, fallback: string) => String(value ?? "").normalize("NFKD").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || fallback;
const unique = (names: string[]) => { const seen = new Map<string, number>(); return names.map((name) => { const count = (seen.get(name) ?? 0) + 1; seen.set(name, count); return count > 1 ? `${name}_${count}` : name; }); };
// What came out is only trusted as data: every name is cleaned, and every cell is a text, a number, true/false or null.
export const checkTables = (value: any): Made[] => {
  if (!Array.isArray(value?.tables) || !value.tables.length) throw new Error("The reader returned no tables.");
  let total = 0;
  const names = unique(value.tables.slice(0, 40).map((table: any, index: number) => slug(table?.name, `table_${index + 1}`)));
  const tables = value.tables.slice(0, 40).map((table: any, index: number): Made => {
    if (!Array.isArray(table?.columns) || !table.columns.length || !Array.isArray(table?.rows)) throw new Error(`The table ${names[index]} has no columns or no rows.`);
    if (table.columns.length > 400) throw new Error(`The table ${names[index]} has ${table.columns.length} columns.`);
    const columns = unique(table.columns.map((column: unknown, at: number) => slug(column, `column_${at + 1}`)));
    total += table.rows.length;
    if (total > MAX_ROWS) throw new Error("The file makes more than 2 million rows.");
    const rows = table.rows.map((row: unknown, at: number) => {
      if (!Array.isArray(row)) throw new Error(`Row ${at + 1} of ${names[index]} is not an array.`);
      if (row.length > columns.length) throw new Error(`Row ${at + 1} of ${names[index]} has ${row.length} cells for ${columns.length} columns.`);
      return columns.map((_, cell) => { const item = row[cell]; return item === undefined || item === null || item === "" || (typeof item === "number" && !Number.isFinite(item)) ? null : typeof item === "object" ? JSON.stringify(item) : item as Cell; });
    });
    return { name: names[index], columns, rows };
  }).filter((table: Made) => table.rows.length);
  // A column holds one kind of value: when texts and numbers are mixed, all are texts.
  for (const table of tables) for (let at = 0; at < table.columns.length; at += 1) {
    const kinds = new Set<string>(); for (const row of table.rows) if (row[at] !== null) kinds.add(typeof row[at]);
    if (kinds.size > 1) for (const row of table.rows) if (row[at] !== null) row[at] = String(row[at]);
  }
  if (!tables.length) throw new Error("The reader found no rows.");
  return tables;
};

export const runHere = async (code: string, file: Opened, limit = RUN_MS): Promise<Made[]> => {
  const runtime = (await getQuickJS()).newRuntime();
  runtime.setMemoryLimit(RUN_MEMORY);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limit));
  let vm: QuickJSContext | null = null;
  try {
    vm = runtime.newContext();
    const input = vm.newString(JSON.stringify({ name: file.name, kind: file.kind, text: file.text, sheets: file.sheets, entries: file.entries, ...(file.kind === "binary" ? { bytes: [...file.bytes] } : {}) }));
    vm.setProp(vm.global, "__input", input); input.dispose();
    const done = vm.evalCode(`"use strict";\n${code}\n;JSON.stringify(read(JSON.parse(__input)));`, "reader.js");
    if (done.error) {
      const error = vm.dump(done.error); done.error.dispose();
      const message = typeof error === "object" && error ? `${error.name ?? "Error"}: ${error.message ?? ""}` : String(error);
      throw new Error(/interrupted/.test(message) ? "The reader took too long." : /out of memory/i.test(message) ? "The reader needed too much memory." : message.slice(0, 400));
    }
    const text = vm.getString(done.value); done.value.dispose();
    return checkTables(JSON.parse(text));
  } finally {
    vm?.dispose();
    try { runtime.dispose(); } catch { /* a stopped run can leave objects behind; the memory goes with the engine */ }
  }
};

// ---------- in a worker ----------

export type Job = { open: { input: Uint8Array; name: string } } | { run: { code: string; file: Opened; limit: number } };
// One worker for one job. The reader's own time limit works inside it; when even that does not end the job, the worker is stopped.
const offThread = <T>(job: Job, limit: number): Promise<T> => new Promise((done, fail) => {
  const worker = new Worker(new URL("./reader-worker.ts", import.meta.url).href);
  const end = (finish: () => void) => { clearTimeout(timer); worker.terminate(); finish(); };
  const timer = setTimeout(() => end(() => fail(new Error("The reader took too long."))), limit);
  worker.onmessage = ({ data }) => end(() => (data.error === undefined ? done(data.value) : fail(new Error(data.error))));
  worker.onerror = (event) => end(() => fail(new Error(event.message || "The reader stopped.")));
  worker.postMessage(job);
});
export const openFile = (input: Uint8Array, name: string) => offThread<Opened>({ open: { input, name } }, RUN_MS);
export const runReader = (code: string, file: Opened, limit = RUN_MS) => offThread<Made[]>({ run: { code, file, limit } }, limit + 15_000);
