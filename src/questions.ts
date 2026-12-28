// Questions to the person, when the data cannot decide a choice that changes a number: is this transfer your own
// money moving, what counts as a play, which date puts a row in a month. Three moments ask them, with one shape:
//   before: with the goal proposals, from the schema notes (no wait: the same model call);
//   during: a board turn that read the data stops with `@ask` instead of the program, and resumes with the answers;
//   after:  the audit of a finished block, when two definitions give different numbers (both measured).
// An answer becomes a rule of the board with the question's topic, so it steers every later call and the same
// question is never asked again. "You choose" takes the recommended option and keeps it as an assumption.
import type { Rule } from "./rules";

export type Stage = "before" | "during" | "after";
export type Option = { label: string; detail: string; rule: string };
// `kind`: "data" asks about a fact of the data and its answer becomes a rule; "request" asks what an unclear
// request means (which block, which reading) and its answer serves only the turn that asked.
export type Kind = "data" | "request";
export type Question = { id: string; text: string; why: string; options: Option[]; recommended: number; block: string | null; stage: Stage; kind?: Kind };
// An answer: one option, a typed text, or "auto" for the recommended option.
export type Answer = { id: string; option?: number; text?: string; auto?: boolean };

export const MAX_QUESTIONS = 3;
const clean = (text: unknown, length: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, length);
export const topicOf = (text: unknown) => clean(text, 60).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

// One question from a model's answer, or null when it is not a real choice (fewer than two options, no text).
export const toQuestion = (raw: any, stage: Stage): Question | null => {
  const text = clean(raw?.text ?? raw?.question, 240);
  const options: Option[] = (Array.isArray(raw?.options) ? raw.options : []).slice(0, 4).map((option: any) => {
    const label = clean(typeof option === "string" ? option : option?.label, 80);
    return { label, detail: clean(option?.detail, 160), rule: clean(option?.rule, 300) || `${text} ${label}.` };
  }).filter((option: Option) => option.label);
  if (!text || options.length < 2) return null;
  const recommended = Number.isInteger(raw?.recommended) && raw.recommended >= 0 && raw.recommended < options.length ? raw.recommended : 0;
  const kind: Kind = raw?.kind === "request" ? "request" : "data";
  return { id: topicOf(raw?.id || text) || topicOf(text), text, why: clean(raw?.why, 200), options, recommended, block: raw?.block ? clean(raw.block, 80) : null, stage, ...(kind === "request" ? { kind } : {}) };
};
export const isRequestQuestion = (question: Question) => question.kind === "request";

// The questions worth asking: real choices, one per topic, none that a rule already answers, at most `limit`.
export const pickQuestions = (raw: unknown, stage: Stage, rules: Rule[], limit = MAX_QUESTIONS): Question[] => {
  const answered = new Set(rules.map((rule) => rule.topic).filter(Boolean));
  const seen = new Set<string>();
  const out: Question[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const question = toQuestion(item, stage);
    // A rule settles a fact of the data for good; a question about what a request means is asked again for a new request.
    if (!question || (!isRequestQuestion(question) && answered.has(question.id)) || seen.has(question.id)) continue;
    seen.add(question.id);
    out.push(question);
    if (out.length >= limit) break;
  }
  return out;
};

// The rule that an answer sets. A typed answer is kept with its question, so it reads on its own later.
export const ruleOf = (question: Question, answer: Answer): { text: string; topic: string; assumed: boolean; block: string | null } | null => {
  if (isRequestQuestion(question)) return null;
  const typed = clean(answer.text, 300);
  if (typed) return { text: `${question.text} Answer: ${typed}`, topic: question.id, assumed: false, block: question.block };
  const index = answer.auto ? question.recommended : answer.option;
  const option = Number.isInteger(index) ? question.options[index as number] : undefined;
  if (!option) return null;
  return { text: option.rule, topic: question.id, assumed: Boolean(answer.auto), block: question.block };
};

// The short words of one answer, as the chat shows them: the option's label, the typed text, or the recommended one.
export const answerLabel = (question: Question, answer: Answer | undefined) => {
  const typed = clean(answer?.text, 300);
  if (typed) return typed;
  const index = answer && Number.isInteger(answer.option) ? answer.option! : question.recommended;
  const label = question.options[index]?.label ?? question.options[question.recommended]?.label ?? "";
  return answer && Number.isInteger(answer.option) ? label : `${label} (Morph chose)`;
};

// The answers as the model reads them when the turn goes on.
export const answersText = (questions: Question[], answers: Answer[]) => questions.map((question) => {
  const answer = answers.find((item) => item.id === question.id);
  // What the person meant: no rule, only this turn's reading of the request.
  if (isRequestQuestion(question)) {
    const label = answerLabel(question, answer).replace(/ \(Morph chose\)$/, "");
    return `- ${question.text} ${answer && !answer.auto ? `The person meant: ${label}.` : `No answer: take "${label}".`}`;
  }
  const rule = answer ? ruleOf(question, answer) : null;
  if (!rule) return `- ${question.text} No answer: use your recommended option ("${question.options[question.recommended].label}") and say it in the subtitle of the blocks it touches.`;
  return `- ${question.text} ${rule.assumed ? `The person let you choose: use "${question.options[question.recommended].label}" and say it in the subtitle of the blocks it touches.` : `Answer: ${answer?.text ? clean(answer.text, 300) : question.options[answer!.option!].label}. Rule: ${rule.text}`}`;
}).join("\n");

// ---------- `@ask` in a board turn ----------
// A turn may end with `@ask` and a JSON object in place of the program: {"questions": [{ id, text, why, options:
// [{ label, detail, rule }], recommended }]}. Text before it is ignored; a code fence around the JSON is allowed.
const ASK = /^@ask\b/m;
export const isAsk = (text: string) => ASK.test(text) && !/^@(cell|replace|edit|insert|remove|clear)\b/m.test(text.slice(0, text.search(ASK)));
export const parseAsk = (text: string, rules: Rule[]): Question[] => {
  const at = text.search(ASK);
  if (at < 0) return [];
  const body = text.slice(at).replace(/^@ask[^\n]*\n?/, "").replace(/```(?:json)?/g, "").trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return pickQuestions(parsed?.questions ?? parsed, "during", rules);
  } catch {
    return [];
  }
};

// The JSON schema of a question, for the structured calls (goal proposals, audit).
export const QUESTION_SCHEMA = {
  type: "object", additionalProperties: false, required: ["id", "text", "why", "options", "recommended"],
  properties: {
    id: { type: "string" },
    text: { type: "string" },
    why: { type: "string" },
    options: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "detail", "rule"], properties: { label: { type: "string" }, detail: { type: "string" }, rule: { type: "string" } } } },
    recommended: { type: "integer" },
  },
};

// How every model that may ask writes a question. Shared by the board prompt, the goal proposals and the audit.
export const QUESTION_RULES = `Ask only about a fact of this data that you cannot read from the data, the schema notes or the person's rules, and only when the readings give a visibly different number, ranking or trend on the board (for example: are transfers to one account the person's own money moving, which status counts as a sale, what counts as a play, which of two dates puts a row in a month, whether a column's negative values are money out). Ask about the data, not about one chart: one answer should settle many blocks. Never ask about taste (colours, chart types, layout), about something a rule already settles, or about something the data shows. Most data needs no question.
- id: a short snake_case topic, the same for the same fact ("own_transfers", "play_threshold", "sale_status").
- text: the question in plain words, at most 25 words, naming the real values from the data ("Transfers to Revolut**0000: your own account, or payments?").
- why: one short sentence on what changes on the board.
- options: 2 to 4 real readings. label: at most 6 words. detail: what the board shows under this reading, with the number when you know it ("Spending 4,000 PLN"). rule: one sentence that the host saves as a rule for every later board, exact and self-contained ("Transfers to Revolut**0000 are the person's own money moving: leave them out of income and spending.").
- recommended: the index of the option you would choose without an answer.`;
