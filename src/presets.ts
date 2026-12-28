// Before a board is written, the model proposes a few boards with different goals for this data.
// The person picks one and can refine it in a few words; that goal then steers the board.
import { json } from "./engine";
import { QUESTION_RULES, QUESTION_SCHEMA } from "./questions";

export const KINDS = ["overview", "growth", "ranking", "operations", "quality", "places", "time", "money"];
// A preset is planned like an analyst plans a report: one question, the 1 or 2 central charts that
// answer it, the views that support them on the top screen, and the detail below the fold.
// `blocks` is the same plan as one flat list, most important first.
export type Preset = { title: string; goal: string; kind: string; question: string; hero: string[]; support: string[]; detail: string[]; blocks: string[] };

const PROMPT = `A person connects a data source and wants a live board for it. Propose 4 boards with clearly different goals, so they can pick the one they need. You get notes on the tables.

Plan each board like a senior analyst plans a report for a busy reader, not like a catalogue of every chart the data allows. A board has a hierarchy:
1. ONE main question the board answers (what the reader decides with it).
2. hero: 1 central chart that answers that question, or 2 when the answer is a comparison of two things (plan against actual, this period against the last, two measures that move together). The hero is the chart the reader looks at first and longest.
3. support: 3 to 5 views on the same top screen that explain the hero: the key numbers, the main breakdown (which part drives it), the ranking, the change. Each support view must add a new fact; none repeats the hero in another form.
4. detail: 2 to 4 views below the fold, read only after the top: the full table, a breakdown per entity, the distribution, a secondary analysis.

Rules:
- The 4 goals must differ in the question they answer and in who they are for. For example: the state of the whole thing at a glance; one main entity in depth (customers, products, drivers); what changed over time and why; what needs attention (outliers, drops, quality problems). Fit them to THIS data; do not use these four by rote.
- Every board must be answerable from these tables alone.
- Fewer, stronger views. Never plan the same measure three times at three grains (daily, monthly, seasonal) or the same chart for each measure (temperature, rain, wind) as separate blocks: one view with a control (a measure picker, a grain picker) does that.
- title: 2 to 4 words, a noun phrase. goal: one sentence of at most 18 words that says what the person will see and decide with it. question: the main question in at most 12 words, ending with "?". Each view: 2 to 5 words that name what it shows ("Revenue trend vs last year", not "Line chart"). kind: the nearest of the listed kinds.
- English.

Also return questions: the facts about this data that you would need from the person before any of these boards can be right, read from the schema notes (the ⚠ lines, column names, values). 0 to 3 questions; most data needs none, and a question that the notes or the rules settle is never asked.
${QUESTION_RULES}`;

const VIEWS = { type: "array", items: { type: "string" } };
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["presets", "questions"],
  properties: {
    presets: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "goal", "kind", "question", "hero", "support", "detail"], properties: { title: { type: "string" }, goal: { type: "string" }, kind: { type: "string", enum: KINDS }, question: { type: "string" }, hero: VIEWS, support: VIEWS, detail: VIEWS } } },
    questions: { type: "array", items: QUESTION_SCHEMA },
  },
};

const views = (list: unknown, most: number) => (Array.isArray(list) ? list : []).map((view) => String(view).trim().slice(0, 44)).filter(Boolean).slice(0, most);
// The model's plan, held to the hierarchy: at most 2 heroes, 5 supporting views and 4 detail views.
// A plan with no hero takes its first supporting view as the hero, so every board has a centre.
export const shapePreset = (raw: Record<string, unknown>): Preset => {
  let hero = views(raw.hero, 2);
  let support = views(raw.support, 6);
  if (!hero.length && support.length) [hero, support] = [support.slice(0, 1), support.slice(1)];
  support = support.slice(0, 5);
  const detail = views(raw.detail, 4);
  return {
    title: String(raw.title ?? "").slice(0, 48),
    goal: String(raw.goal ?? "").slice(0, 220),
    kind: KINDS.includes(String(raw.kind)) ? String(raw.kind) : "overview",
    question: String(raw.question ?? "").slice(0, 120),
    hero, support, detail,
    blocks: [...hero, ...support, ...detail],
  };
};

// The proposals, and the questions about the data as the model wrote them (the caller drops answered ones).
export const proposePresets = async (label: string, schema: string): Promise<{ presets: Preset[]; questions: unknown[] }> => {
  const answer = await json({ system: PROMPT, user: `Data source: ${label}\n\n${schema}`, schema: SCHEMA, name: "board_presets", maxTokens: 3200 });
  return { questions: Array.isArray(answer.questions) ? answer.questions : [], presets: (Array.isArray(answer.presets) ? answer.presets : []).slice(0, 4).map((preset: unknown) => shapePreset(preset as Record<string, unknown>)) };
};
