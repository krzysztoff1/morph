import { expect, test } from "bun:test";
import { answersMessage, changesOf, CHAT_LIMIT, push, summary, titleOf, type Chat } from "../src/chat";
import { apply, sayOf } from "../src/document";
import { answersText, parseAsk, ruleOf } from "../src/questions";

test("@say is read once and never becomes part of a cell, also while it streams", () => {
  const text = "@say Added the weekly trend.\n@insert trend after a\n<Card title=\"Trend\" />\n";
  expect(sayOf(text)).toBe("Added the weekly trend.");
  expect(sayOf("@cell a\nx")).toBeNull();
  const base = [{ name: "a", source: "<Card title=\"A\" />" }];
  expect(apply(base, text, true).cells.map((cell) => cell.name)).toEqual(["a", "trend"]);
  expect(apply(base, "@say Added the weekly", false).cells).toEqual(base);
  expect(apply([], "@say Wrote it.\n@cell a\nx\n@say again\n", true).cells[0].source.trim()).toBe("x");
});

test("what a turn changed: added, changed and removed blocks with their titles; shell cells do not count", () => {
  const before = [{ name: "board", source: "<Board title=\"x\" />" }, { name: "a", source: "<Card title=\"Revenue\">1</Card>" }, { name: "b", source: "<Row><Stat /></Row>" }, { name: "c", source: "<Card title={`${pick ? pick : \"Race winners\"}`}>3</Card>" }];
  const after = [{ name: "board", source: "<Board title=\"y\" />" }, { name: "a", source: "<Card title=\"Revenue\">2</Card>" }, { name: "c", source: before[3].source }, { name: "d", source: "<Card title='Orders'>4</Card>" }, { name: "compose", source: "<Compose />" }];
  const changes = changesOf(before, after);
  expect(changes).toEqual({ added: [{ name: "d", title: "Orders" }], changed: [{ name: "a", title: "Revenue" }], removed: [{ name: "b", title: "Key numbers" }] });
  expect(summary(changes, false)).toBe("Added Orders. Changed Revenue. Removed Key numbers.");
  expect(summary(changesOf([], after), true)).toBe("Wrote the board: 3 blocks.");
  expect(titleOf(before[3])).toBe("Race winners");
});

test("the chat keeps one entry per id and at most the last entries", () => {
  const chat: Chat = [];
  const first = push(chat, { id: "m1", role: "you", text: "  Make it   weekly " });
  expect(first.text).toBe("Make it weekly");
  expect(push(chat, { id: "m1", role: "you", text: "again" })).toBe(first);
  for (let index = 0; index < CHAT_LIMIT + 5; index++) push(chat, { role: "morph", text: `${index}` });
  expect(chat.length).toBe(CHAT_LIMIT);
  expect(chat.at(-1)!.text).toBe(`${CHAT_LIMIT + 4}`);
});

test("a question about what a request means sets no rule, is asked again and goes back as the meaning", () => {
  const text = `@ask\n{"questions": [{"id": "which_block", "kind": "request", "text": "Which chart should be weekly?", "options": [{"label": "Revenue trend"}, {"label": "Orders trend"}], "recommended": 1}]}`;
  const rules = [{ id: "r", text: "x", topic: "which_block" }] as any;
  const [question] = parseAsk(text, rules);
  expect(question.kind).toBe("request");
  expect(ruleOf(question, { id: question.id, option: 0 })).toBeNull();
  expect(answersText([question], [{ id: question.id, option: 0 }])).toContain("The person meant: Revenue trend.");
  expect(answersText([question], [{ id: question.id, auto: true }])).toContain('No answer: take "Orders trend".');
  expect(answersMessage([question], [{ id: question.id, auto: true }])).toBe("Orders trend (Morph chose)");
  expect(answersMessage([question], [{ id: question.id, text: "both" }])).toBe("both");
});
