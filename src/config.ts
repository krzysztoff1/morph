// Settings in <home>/config.json: engine, rights, model, effort, port, notify, start. Each one has an environment
// variable, and the variable always wins. On import, a setting that has no variable set is copied into
// process.env, so the rest of Morph reads only the environment. Import this module before any module
// that reads those variables at load time.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME } from "./home";

type Setting = { env: string; values?: string[]; check?: (value: string) => boolean; help: string };

export const SETTINGS: Record<string, Setting> = {
  engine: { env: "MORPH_ENGINE", values: ["claude", "api"], help: "claude (headless Claude Code) or api (OpenAI, needs OPENAI_API_KEY)" },
  rights: { env: "MORPH_CLAUDE_RIGHTS", values: ["tools", "full"], help: "tools: Claude may run only the morph command; full: all Claude Code tools, no prompts" },
  model: { env: "MORPH_CLAUDE_MODEL", check: (value) => /^[\w.:\[\]][\w.:\[\]-]{0,79}$/.test(value), help: "Claude model for board turns (empty: Claude Code's default)" },
  effort: { env: "MORPH_CLAUDE_EFFORT", values: ["low", "medium", "high", "xhigh", "max"], help: "Claude effort for board turns (default low)" },
  port: { env: "PORT", check: (value) => /^\d{2,5}$/.test(value) && Number(value) > 0 && Number(value) < 65536, help: "the server's port on 127.0.0.1 (default 4800)" },
  notify: { env: "MORPH_NOTIFY", values: ["on", "off"], help: "desktop notices when an alert is crossed, a recipe fails or a data check starts to fail (default on)" },
  start: { env: "MORPH_START", values: ["ask", "now"], help: "a file dropped in the page: ask (choose a goal first, the default) or now (write the board at once)" },
};

export const configFile = (home = HOME) => join(home, "config.json");

export const readConfig = (file = configFile()): Record<string, string> => {
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    const out: Record<string, string> = {};
    // A value that a setting would refuse is dropped, so a hand-edited file cannot pass a flag to claude.
    for (const key of Object.keys(SETTINGS)) {
      if (typeof value?.[key] !== "string" && typeof value?.[key] !== "number") continue;
      try {
        checkSetting(key, String(value[key]));
        out[key] = String(value[key]);
      } catch (error) {
        console.warn(`[config] ${file}: ${key} ignored: ${(error as Error).message}`);
      }
    }
    return out;
  } catch {
    console.warn(`[config] ${file} is not valid JSON; it is ignored`);
    return {};
  }
};

export const checkSetting = (key: string, value: string) => {
  const setting = SETTINGS[key];
  if (!setting) throw new Error(`unknown setting ${key}. Settings: ${Object.keys(SETTINGS).join(", ")}`);
  if (setting.values && !setting.values.includes(value)) throw new Error(`${key} must be one of: ${setting.values.join(", ")}`);
  if (setting.check && !setting.check(value)) throw new Error(`${value} is not a valid ${key}`);
};

// value null removes the setting.
export const writeSetting = (key: string, value: string | null, file = configFile()) => {
  if (value !== null) checkSetting(key, value);
  else if (!SETTINGS[key]) throw new Error(`unknown setting ${key}`);
  const config = readConfig(file);
  if (value === null) delete config[key];
  else config[key] = value;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return config;
};

// Each setting with its value and where the value comes from.
export const listSettings = (env: Record<string, string | undefined> = process.env, file = configFile()) => {
  const config = readConfig(file);
  return Object.entries(SETTINGS).map(([key, setting]) => {
    const fromEnv = env[setting.env];
    const source = fromEnv !== undefined && fromEnv !== config[key] ? "env" : config[key] !== undefined ? "config" : "default";
    return { key, env: setting.env, value: source === "env" ? fromEnv! : config[key] ?? null, source, help: setting.help };
  });
};

const ORIGINAL = { ...process.env };
// The environment from before this module copied config.json in, so list can tell the two apart.
export const originalEnv = () => ORIGINAL;

export const applyConfig = (env: Record<string, string | undefined> = process.env, file = configFile()) => {
  for (const [key, value] of Object.entries(readConfig(file))) {
    const name = SETTINGS[key].env;
    if (env[name] === undefined || env[name] === "") env[name] = value;
  }
};

applyConfig();
