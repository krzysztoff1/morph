// bin/restart stops only the Morph server of its home: never another program on the port.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RESTART = new URL("../bin/restart", import.meta.url).pathname;

test("restart refuses to stop a program on the port that is not this home's Morph server", async () => {
  const home = mkdtempSync(join(tmpdir(), "morph-restart-"));
  const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ name: "morph" }) });
  try {
    // No port file, and then a port file that names another process: both are refused.
    for (const file of [null, { url: `http://127.0.0.1:${other.port}`, pid: 1, token: "x" }]) {
      if (file) writeFileSync(join(home, "server.json"), JSON.stringify(file));
      const ran = Bun.spawn([RESTART], { env: { ...process.env, PORT: String(other.port), MORPH_HOME: home }, stdout: "pipe", stderr: "pipe" });
      const [code, stderr] = await Promise.all([ran.exited, new Response(ran.stderr).text()]);
      expect(code).toBe(1);
      expect(stderr).toContain("not the Morph server");
      expect((await fetch(`http://127.0.0.1:${other.port}/`)).ok).toBe(true);
    }
  } finally {
    other.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
});
