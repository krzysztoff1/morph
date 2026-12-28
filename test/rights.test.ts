import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyConfig, listSettings, readConfig, writeSetting } from "../src/config";
import { writeFileSync } from "node:fs";
import { childEnv, claudeRights, DENIED, MORPH_RULES, rightsArgs, turnArgs } from "../src/engine/claude";
import { engineRefusal } from "../cli/engine";

const dir = mkdtempSync(join(tmpdir(), "morph-rights-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test("rights are tools only unless MORPH_CLAUDE_RIGHTS is full", () => {
  expect(claudeRights({})).toBe("tools");
  expect(claudeRights({ MORPH_CLAUDE_RIGHTS: "tools" })).toBe("tools");
  expect(claudeRights({ MORPH_CLAUDE_RIGHTS: "yes" })).toBe("tools");
  expect(claudeRights({ MORPH_CLAUDE_RIGHTS: "FULL" })).toBe("full");
});

test("a tools-only turn has only Bash, allows only morph commands, refuses the rest and never bypasses", () => {
  const args = turnArgs({ rights: "tools", session: "s1", effort: "low", model: "", safe: true });
  expect(after(args, "--tools")).toBe("Bash");
  // One allow rule per read command; no rule that would match morph data, board write, recipe or config.
  const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
  expect(allowed).toEqual(["Bash(morph query *)", "Bash(morph schema *)", "Bash(morph board get *)", "Bash(morph boards *)", "Bash(morph status *)"]);
  expect(allowed).toEqual(MORPH_RULES);
  expect(allowed).not.toContain("Bash(morph *)");
  const denied = args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--permission-mode"));
  expect(denied).toEqual(DENIED);
  for (const rule of ["WebFetch", "WebSearch", "Bash(curl *)", "Bash(sh *)", "Bash(bash *)", "Bash(cat *)", "Bash(env *)"]) expect(denied).toContain(rule);
  expect(after(args, "--permission-mode")).toBe("dontAsk");
  expect(args).toContain("--restricted");
  expect(args).toContain("--strict-mcp-config");
  expect(args).toContain("--safe-mode");
  expect(args.join(" ")).not.toContain("bypassPermissions");
  expect(after(args, "--session-id")).toBe("s1");
  expect(args).toContain("--effort=low");
  expect(args).not.toContain("--resume");
});

test("a full-rights turn bypasses permissions and has no tool limit; a resumed turn names its session", () => {
  const args = turnArgs({ rights: "full", resume: "abc", effort: "high", model: "opus", safe: false });
  expect(after(args, "--permission-mode")).toBe("bypassPermissions");
  expect(args).not.toContain("--tools");
  expect(args).not.toContain("--allowedTools");
  expect(args).not.toContain("--restricted");
  expect(after(args, "--resume")).toBe("abc");
  // Model and effort are one argv item each, so a value can never be read as a flag.
  expect(args).toContain("--model=opus");
  expect(args).toContain("--effort=high");
  expect(args).not.toContain("--model");
  expect(args).not.toContain("--safe-mode");
  expect(rightsArgs("full")).toEqual(["--permission-mode", "bypassPermissions"]);
});

test("config.json holds checked settings, and an environment variable wins over it", () => {
  const file = join(dir, "config.json");
  expect(readConfig(file)).toEqual({});
  writeSetting("rights", "full", file);
  writeSetting("port", "4999", file);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ rights: "full", port: "4999" });
  expect(() => writeSetting("rights", "root", file)).toThrow("tools, full");
  expect(() => writeSetting("port", "99999", file)).toThrow();
  expect(() => writeSetting("colour", "red", file)).toThrow("unknown setting");
  const env: Record<string, string | undefined> = { PORT: "4815" };
  applyConfig(env, file);
  expect(env).toEqual({ PORT: "4815", MORPH_CLAUDE_RIGHTS: "full" });
  const list = listSettings({ PORT: "4815" }, file);
  expect(list.find((item) => item.key === "port")).toMatchObject({ value: "4815", source: "env" });
  expect(list.find((item) => item.key === "rights")).toMatchObject({ value: "full", source: "config" });
  expect(list.find((item) => item.key === "engine")).toMatchObject({ value: null, source: "default" });
  writeSetting("rights", null, file);
  expect(readConfig(file)).toEqual({ port: "4999" });
});

test("config.json values are checked on read: a bad one is dropped, and a model cannot start with -", () => {
  const file = join(dir, "bad.json");
  writeFileSync(file, JSON.stringify({ model: "--dangerously-skip-permissions", effort: "huge", rights: "root", port: "4801", engine: "api" }));
  expect(readConfig(file)).toEqual({ port: "4801", engine: "api" });
  expect(() => writeSetting("model", "-x", join(dir, "c.json"))).toThrow();
  expect(writeSetting("model", "claude-opus-5-5", join(dir, "c.json")).model).toBe("claude-opus-5-5");
});

test("an engine run's child gets the run marker, its board and its token, and never the person's token", () => {
  const env = childEnv({ token: "run-token", board: "f1" }, { PATH: "/usr/bin", PORT: "4815", MORPH_TOKEN: "person", OPENAI_API_KEY: "k", CLAUDECODE: "1" });
  expect(env).toMatchObject({ MORPH_ENGINE_RUN: "1", MORPH_BOARD: "f1", MORPH_TOKEN: "run-token", MORPH_URL: "http://127.0.0.1:4815", MORPH_NO_START: "1" });
  expect(env.OPENAI_API_KEY).toBeUndefined();
  expect(env.CLAUDECODE).toBeUndefined();
  expect(childEnv(null, { MORPH_TOKEN: "person" }).MORPH_TOKEN).toBeUndefined();
});

test("in a board turn the morph command allows only its read commands on its own board, and no --url", () => {
  const env = { MORPH_ENGINE_RUN: "1", MORPH_BOARD: "f1" };
  for (const ok of [["status"], ["boards"], ["schema", "f1"], ["query", "f1", "select 1"], ["board", "get", "f1"], ["help"]]) expect(engineRefusal(ok, {}, env)).toBeNull();
  for (const no of [[], ["setup"], ["data", "add", "f1", "/etc/hosts"], ["data", "push", "f1", "t", "x.json"], ["board", "new", "x"], ["board", "write", "f1"], ["board", "patch", "f1"], ["board", "delete", "f1"], ["recipe", "add", "f1"], ["config", "set", "rights", "full"], ["stop"], ["skill", "install"], ["open", "f1"], ["demo"], ["doctor"]]) expect(engineRefusal(no, {}, env)).toContain("not allowed");
  expect(engineRefusal(["query", "f1", "select 1"], { url: "http://127.0.0.1:9" }, env)).toContain("--url");
  expect(engineRefusal(["query", "other", "select 1"], {}, env)).toContain("its own board");
  expect(engineRefusal(["board", "get", "other"], {}, env)).toContain("its own board");
  // Outside a board turn nothing is refused here.
  expect(engineRefusal(["data", "add", "f1", "/etc/hosts"], { url: "x" }, {})).toBeNull();
});
