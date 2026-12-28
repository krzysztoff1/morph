// The canvas is a list of named cells. The model writes a new canvas as `@cell` sections and changes
// an existing canvas with patch directives, so a follow-up rewrites only the part that must change.
import { Compiler, type Compiled } from "./compiler";

export type Cell = { name: string; source: string; prev?: string };
// `errors`: @edit blocks that did not apply (no match, more than one match, an unknown cell).
export type Applied = { cells: Cell[]; live: string[]; streaming: string | null; errors: string[] };

const DIRECTIVE = /^@(cell|replace|edit|insert|remove|clear)\b[ \t]*(.*)$/;
const clean = (name: string) => name.trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
// `@say <sentence>`: the model's one-line reply in the chat. It is never part of a cell.
const SAY = /^@say\b[ \t]*(.*)$/m;
export const sayOf = (text: string) => {
  const said = text.replace(/\r\n/g, "\n").match(SAY)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  return said ? said.slice(0, 400) : null;
};
// True when the text holds a directive that changes the board, so a turn with only `@say` changes nothing.
export const hasDirective = (text: string) => /^@(cell|replace|edit|insert|remove|clear)\b/m.test(text);

// Applies the (possibly unfinished) model output to the committed cells.
export const apply = (base: Cell[], text: string, final: boolean): Applied => {
  let cells: Cell[] = base.map((cell) => ({ name: cell.name, source: cell.source }));
  const live = new Set<string>();
  let current: Cell | null = null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (!final && lines.length && /^@[a-z]*[ \t\w-]*$/.test(lines[lines.length - 1])) lines.pop();

  const find = (name: string) => cells.find((cell) => cell.name === name);
  const open = (name: string, place?: (cell: Cell) => void) => {
    const existing = find(name);
    if (existing) {
      existing.prev = existing.prev ?? existing.source;
      existing.source = "";
      current = existing;
    } else {
      current = { name, source: "" };
      if (place) place(current);
      else cells.push(current);
    }
    live.add(name);
  };

  const errors: string[] = [];
  // `@edit <cell>` collects its search/replace blocks until the next directive, then applies them to that cell.
  let editing: { name: string; lines: string[] } | null = null;
  const finishEdit = (end: boolean) => {
    if (!editing) return;
    const { name, lines: body } = editing;
    editing = null;
    const cell = find(name);
    const blocks = editBlocks(body, final || !end);
    if (!cell) {
      if (final) errors.push(`@edit ${name}: there is no cell ${name}. Cells: ${cells.map((item) => item.name).join(", ") || "none"}.`);
      return;
    }
    if (final && !blocks.length) errors.push(`@edit ${name}: no complete <<<<<<< SEARCH / ======= / >>>>>>> REPLACE block.`);
    if (!cell.source.endsWith("\n")) cell.source += "\n";
    for (const block of blocks) {
      if ("error" in block) { if (final) errors.push(`@edit ${name}: ${block.error}`); continue; }
      const count = block.search ? cell.source.split(block.search).length - 1 : 0;
      if (count !== 1) {
        if (final) errors.push(`@edit ${name}: ${!block.search ? "a SEARCH block is empty" : count === 0 ? `this SEARCH text is not in the cell (it must match exactly, with spaces): ${JSON.stringify(block.search.slice(0, 160))}` : `this SEARCH text is in the cell ${count} times; add lines around it so it is unique: ${JSON.stringify(block.search.slice(0, 160))}`}.`);
        continue;
      }
      cell.prev = cell.prev ?? cell.source;
      cell.source = cell.source.replace(block.search, () => block.replace);
      live.add(name);
    }
  };

  for (const line of lines) {
    if (/^@say\b/.test(line)) continue;
    const directive = line.match(DIRECTIVE);
    if (editing && !directive) {
      (editing as { lines: string[] }).lines.push(line);
      continue;
    }
    finishEdit(false);
    if (!directive) {
      if (!current) {
        if (line.trim() === "") continue;
        open(find("main") ? `main_${cells.length}` : "main");
      }
      current!.source += line + "\n";
      continue;
    }
    const [, verb, rest] = directive;
    const words = rest.trim().split(/\s+/).filter(Boolean);
    const name = clean(words[0] ?? "");
    if (verb === "edit") {
      current = null;
      if (name) editing = { name, lines: [] };
    } else if (verb === "clear") {
      cells = [];
      current = null;
    } else if (verb === "remove") {
      cells = cells.filter((cell) => cell.name !== name);
      live.delete(name);
      current = null;
    } else if (!name) {
      current = null;
    } else if (verb === "insert" && !find(name)) {
      const anchor = clean(words[2] ?? "");
      const index = cells.findIndex((cell) => cell.name === anchor);
      open(name, (cell) => {
        if (index === -1) words[1] === "first" ? cells.unshift(cell) : cells.push(cell);
        else cells.splice(words[1] === "before" ? index : index + 1, 0, cell);
      });
    } else {
      open(name);
    }
  }
  finishEdit(true);
  const streaming = !final && current ? (current as Cell).name : null;
  if (final) cells = cells.filter((cell) => cell.source.trim() !== "");
  return { cells, live: [...live], streaming, errors };
};

// The search/replace blocks of an @edit, in the usual form:
//   <<<<<<< SEARCH
//   exact text of the cell
//   =======
//   new text
//   >>>>>>> REPLACE
// With `complete` false (the model is still writing) an unfinished last block is left out.
const editBlocks = (lines: string[], complete: boolean) => {
  const blocks: ({ search: string; replace: string } | { error: string })[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!/^<{5,}\s*SEARCH\s*$/.test(lines[index])) { index += 1; continue; }
    const middle = lines.findIndex((line, at) => at > index && /^={5,}\s*$/.test(line));
    const end = middle === -1 ? -1 : lines.findIndex((line, at) => at > middle && /^>{5,}\s*REPLACE\s*$/.test(line));
    if (end === -1) {
      if (complete) blocks.push({ error: "a SEARCH block has no ======= line or no >>>>>>> REPLACE line" });
      break;
    }
    // The text between the markers, without the last line break: it may be part of a line or several lines.
    const piece = (from: number, to: number) => lines.slice(from, to).join("\n");
    blocks.push({ search: piece(index + 1, middle), replace: piece(middle + 1, end) });
    index = end + 1;
  }
  return blocks;
};

const cache = new Map<string, Compiled>();
const compileCell = (name: string, source: string, final: boolean): Compiled => {
  const key = `${final ? 1 : 0}\u0000${name}\u0000${source}`;
  let compiled = cache.get(key);
  if (!compiled) {
    compiled = Compiler.compile(source, final, `${name}:`);
    if (final) {
      if (cache.size > 400) cache.clear();
      cache.set(key, compiled);
    }
  }
  return compiled;
};

export type Program = { code: string; blocks: number; cells: string[] };

export const compile = (applied: Omit<Applied, "errors">): Program => {
  const js: string[] = [];
  const body: string[] = [];
  let blocks = 0;
  for (const cell of applied.cells) {
    const streaming = cell.name === applied.streaming;
    let compiled = compileCell(cell.name, cell.source, !streaming);
    // A cell that is being rewritten keeps its old content until the new content has a first block.
    if (streaming && compiled.out.length === 0 && cell.prev) compiled = compileCell(cell.name, cell.prev, true);
    if (compiled.out.length === 0 && compiled.js.length === 0) continue;
    js.push(...compiled.js);
    blocks += compiled.out.length;
    body.push(`{const __o=[];\n${compiled.out.join("\n")}\n__cells.push(__cell(${JSON.stringify(cell.name)},${applied.live.includes(cell.name) ? (streaming ? 2 : 1) : 0},__o));}`);
  }
  return { code: `const __cells=[];\n${js.join("\n")}\n${body.join("\n")}\nreturn __cells;`, blocks, cells: applied.cells.map((cell) => cell.name) };
};

export const serialise = (cells: Cell[]) => cells.map((cell) => `@cell ${cell.name}\n${cell.source.trim()}\n`).join("\n");

// What goes back to the model when its output reads data no query loaded, or an @edit did not apply.
export const retryMessage = (missing: string[], errors: string[], loaded: string[]) => [
  missing.length ? `Your program reads ${missing.map((name) => `data.${name}`).join(", ")}, but no query with that name has run. Loaded: ${loaded.map((name) => `data.${name}`).join(", ") || "nothing"}. Run the missing query now with exactly that name, or patch the cells to use loaded data. Write patch directives only if a cell must change.` : "",
  errors.length ? `These @edit directives did not apply, so those cells are unchanged:\n${errors.map((line) => `- ${line}`).join("\n")}\nSend them again with SEARCH text copied exactly from the cell, or use @replace with the whole cell.` : "",
].filter(Boolean).join("\n\n");
