// One switch for every model call in Morph: MORPH_ENGINE=claude (headless Claude Code, the default when
// the claude command exists) or MORPH_ENGINE=api (the OpenAI Responses API, needs OPENAI_API_KEY).
// Board turns (first board, block actions, typed changes, self-fix) go through runTurn; small JSON
// calls (goal presets, checks) go through json.
import "../config";
import { Agent, MODEL, type Emit, type Runner, type Session } from "../agent";
import { apiJson } from "./api";
import { withRules, type Rule } from "../rules";
import { claudeBin, claudeJson, claudeModel, claudeRights, ClaudeTurn } from "./claude";
import type { Facts } from "../lint";
import { fencedUser } from "./fence";
import type { Answer } from "../questions";

export type EngineName = "claude" | "api";

export const chooseEngine = (env: Record<string, string | undefined>, hasClaude: boolean): EngineName => {
  const asked = String(env.MORPH_ENGINE ?? "").toLowerCase();
  if (asked === "api" || asked === "openai") return "api";
  if (asked === "claude") return "claude";
  if (hasClaude) return "claude";
  return env.OPENAI_API_KEY ? "api" : "claude";
};

export const ENGINE: EngineName = chooseEngine(process.env, Boolean(claudeBin()));
if (ENGINE === "api" && !process.env.OPENAI_API_KEY) console.warn("[engine] MORPH_ENGINE=api, but OPENAI_API_KEY is not set");
if (ENGINE === "claude" && !claudeBin()) console.warn("[engine] no claude command found; install Claude Code or set MORPH_ENGINE=api");

export const engineModel = () => (ENGINE === "api" ? MODEL : `claude ${claudeModel()}`);
export const engineInfo = () => ({ name: ENGINE, rights: ENGINE === "claude" ? claudeRights() : null, ready: ENGINE === "claude" ? Boolean(claudeBin()) : Boolean(process.env.OPENAI_API_KEY) });

export type Turn = { session: Session; runner: Runner; schema: string; rules?: Rule[]; label: string; emit: Emit; question: string; repair?: string; signal?: AbortSignal; answers?: Answer[]; facts?: Facts };

export const runTurn = async (turn: Turn) => {
  if (ENGINE === "claude") return new ClaudeTurn(turn).answer();
  // A board that Claude Code wrote keeps its Claude session id here; the API starts its own conversation.
  if (turn.session.responseId?.startsWith("claude:")) turn.session.responseId = null;
  return new Agent(turn.session, turn.runner, withRules(turn.schema, turn.rules ?? []), turn.label, turn.emit, turn.rules ?? [], turn.facts).answer(turn.question, turn.repair, turn.answers);
};

export type JsonCall = { system: string; user: string; schema: object; name: string; maxTokens?: number; effort?: string; signal?: AbortSignal };
// The user text of a JSON call is data (schema notes, queries, rows, titles), so it is fenced.
export const json = (call: JsonCall): Promise<any> => {
  const fenced = { ...call, user: fencedUser(call.user) };
  return ENGINE === "claude" ? claudeJson(fenced) : apiJson(fenced);
};
