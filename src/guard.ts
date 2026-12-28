// One guard in front of every request. Morph runs model turns that use its API (and, with rights full,
// a full shell), and approved recipes run shell commands, so no other web page may reach its API: not by a
// cross-site form post, not by a script, not through DNS rebinding.
// - Host must be this server (127.0.0.1 or localhost on its port): a rebound name never matches.
// - An Origin header, when present, must be this server's own origin.
// - Every /api request carries this start's random token (X-Morph-Token). The page gets it in its HTML,
//   the command line from the port file (mode 0600) or MORPH_TOKEN.
// - A request that changes something sends JSON (a file upload: multipart), so a plain form post fails.
// No route sends Access-Control-Allow-Origin, so a browser never shares an answer with another site.
import { timingSafeEqual } from "node:crypto";

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
export const TOKEN = random();

// Each headless engine run gets its own token, tied to the board of that run and dropped when the run
// ends. It opens only the read routes of that board (engineGate); the person's token opens everything.
const runs = new Map<string, string>();
export const openEngineRun = (board: string) => {
  const token = random();
  runs.set(token, board);
  return token;
};
export const closeEngineRun = (token: string) => { runs.delete(token); };
export const engineBoard = (token: string | null | undefined) => (token ? runs.get(token) ?? null : null);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const refuse = (status: number, message: string) => new Response(JSON.stringify({ error: message }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const guard = (request: Request, url: URL, port: number, token = TOKEN, engine: (given: string) => string | null = engineBoard): Response | null => {
  const host = request.headers.get("host") ?? url.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(403, "Wrong host.");
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return refuse(403, "Cross-origin requests are not allowed.");
  if (!url.pathname.startsWith("/api/")) return null;
  const given = request.headers.get("x-morph-token") ?? "";
  if (!given || !(same(given, token) || engine(given) !== null)) return refuse(401, "Missing or wrong Morph token.");
  if (request.method !== "GET" && request.method !== "HEAD") {
    const type = (request.headers.get("content-type") ?? "").toLowerCase();
    const upload = url.pathname === "/api/upload" && request.method === "POST" && type.startsWith("multipart/form-data");
    if (!upload && !type.startsWith("application/json")) return refuse(415, "Send JSON.");
  }
  return null;
};

// What an engine run may do: read its own board. Status, the list of boards (the server shows it only
// its own), the schema, read-only queries (a named one saves its result on that board, which the turn's
// program reads), and the board's program. Anything else, or another board, is refused.
const ENGINE_REFUSED = "A board turn may only read its own board: status, boards, schema, query and board get.";
export const engineGate = async (request: Request, url: URL, board: string): Promise<Response | null> => {
  const path = url.pathname;
  const method = request.method;
  if (method === "GET" && (path === "/api/status" || path === "/api/boards")) return null;
  if (method === "GET" && path === "/api/schema") return url.searchParams.get("board") === board ? null : refuse(403, ENGINE_REFUSED);
  if (method === "GET" && path === `/api/boards/${board}`) return null;
  if (method === "POST" && path === "/api/query") {
    const body = await request.clone().json().catch(() => null);
    return String(body?.board ?? "") === board ? null : refuse(403, ENGINE_REFUSED);
  }
  return refuse(403, ENGINE_REFUSED);
};

// The page learns the token from a meta tag in its own HTML.
export const withToken = (html: string, token = TOKEN) => html.replace("<head>", () => `<head>\n    <meta name="morph-token" content="${token}" />`);
