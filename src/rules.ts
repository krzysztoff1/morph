// Corrections the person made once, kept per board: "revenue uses the discounted price". Every later
// version, edit, goal proposal and audit of that board gets them. One file per board: boards/<id>/rules.json.
// Rules are the person's own corrections: they are always written to disk, whatever the saving switch says.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// `topic` names the question that the rule answers, so that question is never asked again. `assumed` marks a rule
// that the person let Morph choose ("You choose"): it is followed like any rule and shown as an assumption.
export type Rule = { id: string; text: string; block: string | null; at: string; topic?: string; assumed?: boolean };

const MAX_RULES = 40;
const cache = new Map<string, Rule[]>();
const pathOf = (dir: string, board: string) => join(dir, board, "rules.json");
const clean = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 400);

export const loadRules = async (dir: string, source: string): Promise<Rule[]> => {
  const path = pathOf(dir, source);
  if (cache.has(path)) return cache.get(path)!;
  let rules: Rule[] = [];
  try {
    if (existsSync(pathOf(dir, source))) {
      const saved = await Bun.file(pathOf(dir, source)).json();
      rules = (Array.isArray(saved?.rules) ? saved.rules : []).filter((rule: any) => rule && typeof rule.text === "string" && rule.text.trim()).map((rule: any) => ({ id: String(rule.id), text: clean(rule.text), block: rule.block ? String(rule.block) : null, at: String(rule.at ?? ""), ...(rule.topic ? { topic: String(rule.topic).slice(0, 40) } : {}), ...(rule.assumed ? { assumed: true } : {}) }));
    }
  } catch { /* a broken file means no rules, never a broken source */ }
  cache.set(path, rules);
  return rules;
};

const store = async (dir: string, source: string, rules: Rule[]) => {
  cache.set(pathOf(dir, source), rules);
  mkdirSync(join(dir, source), { recursive: true });
  await Bun.write(pathOf(dir, source), JSON.stringify({ rules }, null, 1));
};

export const addRule = async (dir: string, source: string, text: unknown, block: unknown, extra: { topic?: unknown; assumed?: unknown } = {}): Promise<Rule[]> => {
  const topic = String(extra.topic ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
  const rule: Rule = { id: crypto.randomUUID().slice(0, 8), text: clean(text), block: block ? String(block).slice(0, 80) : null, at: new Date().toISOString(), ...(topic ? { topic } : {}), ...(extra.assumed ? { assumed: true } : {}) };
  if (!rule.text) throw new Error("A rule needs a text.");
  // A new answer to the same question replaces the old one.
  const rules = [...(await loadRules(dir, source)).filter((item) => item.text.toLowerCase() !== rule.text.toLowerCase() && !(topic && item.topic === topic)), rule].slice(-MAX_RULES);
  await store(dir, source, rules);
  return rules;
};

export const deleteRule = async (dir: string, source: string, id: string): Promise<Rule[]> => {
  const rules = (await loadRules(dir, source)).filter((rule) => rule.id !== id);
  await store(dir, source, rules);
  return rules;
};

// A deleted board's rules leave the cache, so a new board with the same id starts with none.
export const forgetRules = (dir: string, board: string) => { cache.delete(pathOf(dir, board)); };

// The rules as the model reads them, after the schema notes.
export const withRules = (docs: string, rules: Rule[]) => (rules.length
  ? `${docs}\n\nRules the person set for this data. They are corrections of earlier mistakes: always follow them, and name the definition they set in the subtitle of a block that uses it.\n${rules.map((rule) => `- ${rule.text}`).join("\n")}`
  : docs);
