// The morph command run as a process: refusals that need no server.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION } from "../src/package";

const CLI = new URL("../cli/morph.ts", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "morph-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const morph = (args: string[], env: Record<string, string> = {}) => {
  const ran = Bun.spawnSync([process.execPath, CLI, ...args], { env: { PATH: process.env.PATH ?? "", HOME: dir, MORPH_HOME: join(dir, "home"), MORPH_NO_START: "1", MORPH_NO_BROWSER: "1", ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: ran.exitCode, out: ran.stdout.toString(), err: ran.stderr.toString() };
};
const ENGINE = { MORPH_ENGINE_RUN: "1", MORPH_BOARD: "f1", MORPH_TOKEN: "run-token", PORT: "4998" };

test("in a board turn every command but the read ones is refused at once, with one line", () => {
  const refused = [
    ["data", "add", "f1", "/etc/hosts"], ["data", "push", "f1", "t", "/etc/hosts"], ["board", "new", "x", "--from", "/etc/hosts"],
    ["board", "write", "f1"], ["config", "set", "rights", "full"], ["stop"], ["skill", "install", "--dir", join(dir, "x")], ["recipe", "add", "f1", "t", "--every", "1h", "--", "true"], ["setup"],
  ];
  for (const args of refused) {
    const ran = morph(args, ENGINE);
    expect([args.join(" "), ran.code]).toEqual([args.join(" "), 1]);
    expect(ran.err.trim().split("\n")).toHaveLength(1);
    expect(ran.err).toContain("not allowed in a board turn");
  }
  expect(morph(["query", "f1", "select 1", "--url", "http://127.0.0.1:9"], ENGINE).err).toContain("--url is not allowed");
  expect(morph(["schema", "other"], ENGINE).err).toContain("its own board (f1)");
  expect(existsSync(join(dir, "x"))).toBe(false);
  expect(existsSync(join(dir, "home", "config.json"))).toBe(false);
});

test("in a board turn a read command goes only to this machine's port, with the run's token", () => {
  // No server runs on 4998, so the command reports that address: not the MORPH_URL it was given.
  const ran = morph(["status"], { ...ENGINE, MORPH_URL: "http://evil.example:80" });
  expect(ran.err).toContain("http://127.0.0.1:4998");
  expect(ran.err).not.toContain("evil.example");
});

test("--version prints the version and sets nothing up", () => {
  const ran = morph(["--version"], { MORPH_HOME: join(dir, "untouched") });
  expect([ran.code, ran.out.trim()]).toEqual([0, VERSION]);
  expect(existsSync(join(dir, "untouched"))).toBe(false);
});

test("rights full needs a person at a terminal", () => {
  const ran = morph(["config", "set", "rights", "full"]);
  expect(ran.code).toBe(1);
  expect(ran.err).toContain("needs a person at a terminal");
  expect(existsSync(join(dir, "home", "config.json"))).toBe(false);
  // Other settings, and rights tools, need no terminal.
  expect(morph(["config", "set", "rights", "tools"]).code).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, "home", "config.json"), "utf8"))).toEqual({ rights: "tools" });
});
