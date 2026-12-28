// Runs the benchmark: the same model gets the same files and the same request, once as plain Claude Code and once
// with the Morph skill. Each run has an empty folder of its own; a Morph run also has its own Morph home and server.
//
//   bun bench/run.ts --list                          the cases, with the correct and the plain value
//   bun bench/run.ts [--model sonnet] [--only a,b] [--arms plain,morph] [--repeat 1] [--jobs 4] [--out <file>]
//
// It uses your Claude Code login and its limits. Runs that are already in the output file are not done again.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CASES, type Case } from "./cases";
import { claudeBin } from "../src/engine/claude";

const ROOT = resolve(import.meta.dir, "..");
const option = (name: string, fallback: string) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : fallback; };
export type Run = { case: string; group: string; arm: "plain" | "morph"; repeat: number; model: string; truth: number; naive: number; answer: number | null; correct: boolean; seconds: number; turns: number; cost: number; message: string; denied: string[]; error?: string };

// Within half a percent: rounding is not an error.
export const isCorrect = (answer: number | null, truth: number) => answer !== null && Math.abs(answer - truth) <= Math.abs(truth) * 0.005;
// The last "HEADLINE: 1,234.50" line of the reply.
export const readHeadline = (message: string) => {
  const found = [...message.matchAll(/HEADLINE:\s*[*`$€]*\s*(-?[\d,]+(?:\.\d+)?)/g)].pop();
  return found ? Number(found[1].replace(/,/g, "")) : null;
};

const request = (item: Case, arm: Run["arm"]) => `Create ${item.ask}${arm === "morph" ? " using morph" : ""} from ${Object.keys(item.files).join(" and ")} in this folder. The first key number on it must be the ${item.metric}.

I am away, so do not ask me questions: decide, and tell me what you assumed. ${arm === "plain" ? "Write it as one HTML file. " : ""}End your last message with one line with the value the dashboard shows for the ${item.metric}, as a plain number with a decimal point:
HEADLINE: <number>`;

// Both arms may run any shell command, but only inside Claude Code's OS sandbox: it can write only
// in the run's own folder. They get no other tool that writes, so no
// permission prompt is needed. (With a list of allowed commands, harmless ones were refused at random, in both arms.)
const SANDBOX = JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowLocalBinding: true, allowedDomains: ["127.0.0.1", "localhost"] } } });
const TOOLS = "Bash,Read,Glob,Grep,Skill";
let port = 4890;

const once = async (item: Case, arm: Run["arm"], repeat: number, model: string): Promise<Run> => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bench-")));
  const work = join(dir, "work");
  mkdirSync(work);
  for (const [name, text] of Object.entries(item.files)) writeFileSync(join(work, name), text);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^(CLAUDECODE|CLAUDE_|MORPH_|T3|PORT$)/.test(key)) env[key] = value;
  const mine = String(port++);
  // The Morph arm has the skill in its project folder, as `morph setup` writes it, and `morph` on PATH.
  if (arm === "morph") {
    Object.assign(env, { MORPH_HOME: join(work, ".morph"), PORT: mine, MORPH_NO_BROWSER: "1", PATH: `${join(ROOT, "bin")}:${env.PATH}` });
    const made = Bun.spawnSync([join(ROOT, "bin", "morph"), "setup", "--dir", join(work, ".claude", "skills")], { env, cwd: work, stdout: "pipe", stderr: "pipe" });
    if (made.exitCode !== 0) throw new Error(`morph setup failed: ${made.stderr}`);
  }
  const started = performance.now();
  const base = { case: item.id, group: item.group, arm, repeat, model, truth: item.truth, naive: item.naive };
  try {
    // Only project settings load, so the person's own skills, rules and MCP servers reach neither arm.
    const child = Bun.spawn([claudeBin()!, "-p", "--output-format", "json", `--model=${model}`, "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--permission-mode", "bypassPermissions", "--max-budget-usd", "4", "--tools", TOOLS, "--settings", SANDBOX], { cwd: work, env, stdin: new Blob([request(item, arm)]), stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 15 * 60000);
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    clearTimeout(timer);
    let result: any = null;
    try { const parsed = JSON.parse(out); result = Array.isArray(parsed) ? parsed.findLast((event: any) => event.type === "result") : parsed; } catch { /* reported below */ }
    const message = String(result?.result ?? "");
    const answer = readHeadline(message);
    return { ...base, answer, correct: isCorrect(answer, item.truth), seconds: Math.round((performance.now() - started) / 1000), turns: result?.num_turns ?? 0, cost: result?.total_cost_usd ?? 0, message, denied: (result?.permission_denials ?? []).map((item: any) => String(item.tool_input?.command ?? item.tool_name).slice(0, 200)), ...(answer === null ? { error: `no headline${result?.subtype ? ` (${result.subtype})` : ""}: ${(message || err || out).slice(-300)}` } : {}) };
  } finally {
    if (arm === "morph") Bun.spawnSync([join(ROOT, "bin", "morph"), "stop"], { env, stdout: "ignore", stderr: "ignore" });
    if (process.env.BENCH_KEEP) console.log(`kept ${dir}`); else rmSync(dir, { recursive: true, force: true });
  }
};

export const summary = (runs: Run[]) => {
  const lines = ["| Data sets | Claude Code | Claude Code + Morph |", "| --- | --- | --- |"];
  const score = (list: Run[]) => (list.length ? `${list.filter((run) => run.correct).length} of ${list.length}` : "not run");
  for (const [group, label] of [["known", "With a trap that Morph looks for"], ["unknown", "With a trap that Morph has no rule for"], ["clean", "With no trap"], ["", "All"]]) {
    const of = (arm: string) => runs.filter((run) => run.arm === arm && (!group || run.group === group));
    lines.push(`| ${label} | ${score(of("plain"))} | ${score(of("morph"))} |`);
  }
  return lines.join("\n");
};

if (import.meta.main) {
  if (process.argv.includes("--list")) {
    for (const item of CASES) console.log(`${item.group.padEnd(8)} ${item.id.padEnd(16)} truth ${String(item.truth).padEnd(12)} plain ${String(item.naive).padEnd(14)} ${item.naive === item.truth ? "" : `${(((item.naive - item.truth) / item.truth) * 100).toFixed(1)}%  `}${item.trap}`);
    process.exit(0);
  }
  const model = option("model", "sonnet");
  const out = resolve(option("out", join(ROOT, "bench", "results", `${model}.json`)));
  const only = option("only", "").split(",").filter(Boolean);
  const arms = option("arms", "plain,morph").split(",") as Run["arm"][];
  const repeats = Number(option("repeat", "1"));
  mkdirSync(dirname(out), { recursive: true });
  const runs: Run[] = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [];
  const todo = Array.from({ length: repeats }, (_, repeat) => CASES.filter((item) => !only.length || only.includes(item.id)).flatMap((item) => arms.map((arm) => ({ item, arm, repeat })))).flat()
    .filter(({ item, arm, repeat }) => !runs.some((run) => run.case === item.id && run.arm === arm && run.repeat === repeat && !run.error));
  console.log(`${todo.length} runs, model ${model}`);
  const worker = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const { item, arm, repeat } = next;
      try {
        const run = await once(item, arm, repeat, model);
        const at = runs.findIndex((old) => old.case === run.case && old.arm === arm && old.repeat === repeat);
        if (at >= 0) runs[at] = run; else runs.push(run);
        writeFileSync(out, JSON.stringify(runs, null, 1));
        console.log(`${run.correct ? "ok   " : "WRONG"} ${arm} ${item.id} #${repeat}: ${run.answer} (truth ${item.truth}, plain ${item.naive}) ${run.seconds} s, ${run.turns} turns, $${run.cost.toFixed(2)}${run.denied.length ? `, ${run.denied.length} refused` : ""}${run.error ? ` ${run.error}` : ""}`);
      } catch (error) { console.log(`FAILED ${arm} ${item.id} #${repeat}: ${(error as Error).message}`); }
    }
  };
  await Promise.all(Array.from({ length: Number(option("jobs", "4")) }, worker));
  console.log(`\n${summary(runs)}\n\n$${runs.reduce((total, run) => total + run.cost, 0).toFixed(2)} in all`);
}
