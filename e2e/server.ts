// A real Morph server for the page test: its own home and port, and a stand-in for the claude command, so no test
// calls a model. What the next turn says is a file that the test writes.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const freePort = () => { const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }); const { port } = probe; probe.stop(true); return port!; };

export const startMorph = async (root = resolve(import.meta.dir, "..")) => {
  const home = mkdtempSync(join(tmpdir(), "morph-page-"));
  const port = freePort();
  const turn = join(home, "turn.jsonl"), claude = join(home, "fake-claude");
  // A board turn asks for a stream; the small calls (goals, title checks) ask for one JSON answer and get none here.
  writeFileSync(claude, `#!/bin/sh\ncat > /dev/null\ncase "$*" in *stream-json*) ;; *) exit 1 ;; esac\nif [ -f "${turn}" ]; then cat "${turn}"; else echo "the model is away" >&2; exit 1; fi\n`);
  chmodSync(claude, 0o755);
  const env: Record<string, string> = { ...(process.env as Record<string, string>), MORPH_HOME: home, PORT: String(port), MORPH_URL: `http://127.0.0.1:${port}`, MORPH_ENGINE: "claude", MORPH_CLAUDE_BIN: claude, MORPH_NOTIFY: "off", MORPH_NO_BROWSER: "1" };
  delete env.MORPH_TOKEN;
  const server = Bun.spawn([process.execPath, join(root, "src/server.ts")], { cwd: home, env, stdout: "ignore", stderr: "ignore" });
  const morph = async (args: string[], input = "") => {
    const run = Bun.spawn([process.execPath, join(root, "cli/morph.ts"), ...args], { cwd: home, env, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (code) throw new Error(`morph ${args.join(" ")}: ${error || out}`);
    return out;
  };
  for (let tries = 0; ; tries += 1) {
    if (await fetch(env.MORPH_URL).then((response) => response.ok, () => false)) break;
    if (tries > 100) throw new Error("The server did not start.");
    await Bun.sleep(100);
  }
  return {
    url: env.MORPH_URL, home, morph,
    // The next turns answer with this program text; null: the model fails.
    says: (text: string | null) => {
      if (text === null) return rmSync(turn, { force: true });
      const lines = [{ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start" } }, { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text } } }, { type: "result", subtype: "success", is_error: false, session_id: "11111111-1111-1111-1111-111111111111", usage: {} }];
      writeFileSync(turn, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    },
    stop: async () => { server.kill(); await server.exited; rmSync(home, { recursive: true, force: true }); },
  };
};
