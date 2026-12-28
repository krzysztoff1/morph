// The chat under a board: what the person asked, what Morph replied, the questions it stopped with and what changed.
// The server keeps it with the board's session, so the thread comes back after a reload.
import type { Cell } from "./document";
import { answerLabel, type Answer, type Question } from "./questions";

export const CHAT_LIMIT = 200;
// The cells that hold no block of their own: the shell (title, note), the layout and the ideas for new blocks.
const SHELL = new Set(["board", "compose", "next"]);

export type Touched = { name: string; title: string };
export type Changes = { added: Touched[]; changed: Touched[]; removed: Touched[] };
export type ChatEntry = {
  id: string;
  role: "you" | "morph";
  text: string;
  at: string;
  // you: the block the message points at.
  block?: string | null;
  // morph: the board version this turn made, and the blocks it touched.
  version?: number;
  changes?: Changes;
  // morph: an answer that changed nothing, or a turn that failed.
  reply?: boolean;
  error?: boolean;
  // morph: the questions the turn stopped with, and the answers once given (or `skipped` when a new message came first).
  questions?: Question[];
  answers?: Answer[];
  skipped?: boolean;
};
export type Chat = ChatEntry[];

const clean = (text: unknown, length: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, length);
export const chatId = () => crypto.randomUUID().slice(0, 12);

export const push = (chat: Chat, entry: Omit<ChatEntry, "id" | "at"> & { id?: string }) => {
  const id = clean(entry.id, 40) || chatId();
  // The page sends its own id for a message it shows at once, so the same message is never kept twice.
  const existing = chat.find((item) => item.id === id);
  if (existing) return existing;
  const full: ChatEntry = { ...entry, id, text: clean(entry.text, 2000), at: new Date().toISOString() };
  chat.push(full);
  if (chat.length > CHAT_LIMIT) chat.splice(0, chat.length - CHAT_LIMIT);
  return full;
};

// A block's title as the cell's source writes it: the Card title, or "Key numbers" for a row of Stats.
export const titleOf = (cell: Cell) => {
  const card = cell.source.match(/<Card\b[^>]*?\btitle=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\}|\{"([^"]*)"\})/);
  const raw = card ? card[1] ?? card[2] ?? card[3] ?? card[4] ?? "" : /<Stat\b/.test(cell.source) ? "Key numbers" : "";
  // A title from a template keeps its fixed words: `${pick ? … : "Race winners"}` reads as "Race winners".
  const fixed = raw.replace(/\$\{[^}]*?"([^"]+)"\s*\}/g, "$1").replace(/\$\{[^}]*\}/g, "…").trim();
  return clean(fixed, 80) || cell.name.replace(/_/g, " ");
};

// What a turn did to the blocks: new cells, cells whose source changed, cells that are gone. Shell cells do not count.
export const changesOf = (before: Cell[], after: Cell[]): Changes => {
  const old = new Map(before.map((cell) => [cell.name, cell]));
  const now = new Map(after.map((cell) => [cell.name, cell]));
  const touched = (cell: Cell) => ({ name: cell.name, title: titleOf(cell) });
  return {
    added: after.filter((cell) => !SHELL.has(cell.name) && !old.has(cell.name)).map(touched),
    changed: after.filter((cell) => !SHELL.has(cell.name) && old.has(cell.name) && old.get(cell.name)!.source.trim() !== cell.source.trim()).map(touched),
    removed: before.filter((cell) => !SHELL.has(cell.name) && !now.has(cell.name)).map(touched),
  };
};

// The reply when the model wrote no `@say` line: what changed, in words.
export const summary = (changes: Changes, first: boolean) => {
  const total = changes.added.length + changes.changed.length + changes.removed.length;
  if (first) return `Wrote the board: ${changes.added.length} ${changes.added.length === 1 ? "block" : "blocks"}.`;
  if (!total) return "Updated the board.";
  const list = (items: Touched[]) => items.map((item) => item.title).join(", ");
  return [changes.added.length && `Added ${list(changes.added)}.`, changes.changed.length && `Changed ${list(changes.changed)}.`, changes.removed.length && `Removed ${list(changes.removed)}.`].filter(Boolean).join(" ");
};

// The person's answers, as their chat message: "Own account · Paid orders only".
export const answersMessage = (questions: Question[], answers: Answer[]) => questions.map((question) => answerLabel(question, answers.find((item) => item.id === question.id))).join(" · ");
