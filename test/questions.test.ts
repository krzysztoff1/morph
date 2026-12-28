import { expect, test } from "bun:test";
import { answersText, isAsk, parseAsk, pickQuestions, ruleOf, toQuestion } from "../src/questions";

const raw = { id: "Own transfers!", text: "Transfers to Revolut**0000: your own account, or payments?", why: "Spending changes.", options: [{ label: "My own account", detail: "Spending 4,000 PLN", rule: "Transfers to Revolut**0000 are the person's own money moving." }, { label: "Payments", detail: "Spending 5,100 PLN", rule: "Transfers to Revolut**0000 are payments." }], recommended: 0 };

test("a question needs a text and two real options; its id is a clean topic", () => {
  expect(toQuestion(raw, "during")?.id).toBe("own_transfers");
  expect(toQuestion({ ...raw, options: [{ label: "Only one" }] }, "during")).toBeNull();
  expect(toQuestion({ ...raw, text: "" }, "during")).toBeNull();
  // A recommendation out of range falls back to the first option.
  expect(toQuestion({ ...raw, recommended: 9 }, "during")?.recommended).toBe(0);
});

test("questions that a rule answers are dropped, one per topic, at most three", () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ ...raw, id: `topic_${i}` }));
  expect(pickQuestions(many, "before", []).length).toBe(3);
  expect(pickQuestions([raw, raw], "before", []).length).toBe(1);
  expect(pickQuestions([raw], "before", [{ id: "1", text: "x", block: null, at: "", topic: "own_transfers" }])).toEqual([]);
});

test("an answer becomes a rule: an option, a typed answer, or the recommended one as an assumption", () => {
  const question = toQuestion(raw, "during")!;
  expect(ruleOf(question, { id: question.id, option: 1 })).toEqual({ text: "Transfers to Revolut**0000 are payments.", topic: "own_transfers", assumed: false, block: null });
  expect(ruleOf(question, { id: question.id, text: "Half of them are mine" })?.text).toBe(`${question.text} Answer: Half of them are mine`);
  expect(ruleOf(question, { id: question.id, auto: true })).toMatchObject({ assumed: true, text: "Transfers to Revolut**0000 are the person's own money moving." });
  expect(answersText([question], [{ id: question.id, auto: true }])).toContain("let you choose");
});

test("@ask is read from a turn's final text, with a fence or text before it; a program is never an ask", () => {
  const text = `I checked both readings.\n@ask\n\`\`\`json\n${JSON.stringify({ questions: [raw] })}\n\`\`\``;
  expect(isAsk(text)).toBe(true);
  expect(parseAsk(text, []).map((question) => question.id)).toEqual(["own_transfers"]);
  expect(isAsk("@cell a\n<Card />\n@ask\n{}")).toBe(false);
  expect(parseAsk("@ask\nnot json", [])).toEqual([]);
});
