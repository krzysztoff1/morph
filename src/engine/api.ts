// The OpenAI Responses API engine: the board turn is the Agent in ../agent.ts; this file holds the
// plain JSON call (system text, user text and a JSON schema in, parsed JSON out).
import { MODEL } from "../agent";

export const apiJson = async ({ system, user, schema, name, maxTokens = 2200, effort = "low", signal }: { system: string; user: string; schema: object; name: string; maxTokens?: number; effort?: string; signal?: AbortSignal }) => {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal,
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, reasoning: { effort }, instructions: system, input: user, max_output_tokens: maxTokens, text: { format: { type: "json_schema", name, schema, strict: true } } }),
  });
  if (!response.ok) throw new Error(`Model error ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const body: any = await response.json();
  const text = (body.output ?? []).flatMap((item: any) => item.content ?? []).map((part: any) => part.text ?? "").join("");
  return JSON.parse(text);
};
