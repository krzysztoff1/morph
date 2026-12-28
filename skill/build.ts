// Builds the Morph skill for Claude Code: SKILL.md, and reference.md generated from src/prompt.md, the
// rules that Morph's built-in model follows. The prompt stays the one source of truth for both. The
// same SKILL.md, with the bunx command in place of `morph`, is the agent guide (morph help --agent).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fill } from "../src/engine/fence";
import { QUESTION_RULES } from "../src/questions";
import { HOME } from "../src/home";
import { BUNX, ROOT, shimPath, VERSION, writeShim } from "../src/package";

const HEADER = `# Morph reference

Generated from Morph's src/prompt.md: the rules Morph's own model follows when it writes a board. Follow
them as written, with these meanings for the command line:

- "Call \`query\`" means: \`morph query <board> --name <name> --title "<label>" <<'SQL'\` … \`SQL\`.
  \`range: "board"\` is the default; \`range: "own"\` is \`--own\`. Run the queries of one step in parallel.
- The schema notes ("These tables exist") come from \`morph schema <board>\`.
- "Write the program as your final message" means: send it on stdin to \`morph board write <board>\` for
  a new board, or \`morph board patch <board>\` for a change. In chat you talk to the person as usual.
- "When the message starts with Canvas now:" means a board exists; \`morph board get <board>\` shows it.
- "Ask the person" with \`@ask\` means: ask in chat, with your question tool when you have one (2 to 4
  options, the recommended one first, and the person can type their own answer). Then save each answer as a
  rule: \`morph rule add <board> --topic <id> "<the option's rule>"\` (add \`--assumed\` when the person let you
  choose). Never send \`@ask\` to \`morph board write\`.

---

`;

const prompt = () => readFileSync(join(ROOT, "src", "prompt.md"), "utf8");

export const buildReference = (text: string) =>
  HEADER + fill(text, { schema: "(The schema notes of the board's data: run `morph schema <board>`.)", source: "the board's data", today: "the date of today", asking: QUESTION_RULES });

// SKILL.md ends with a marker: the Morph version and a hash of the text above it. The marker says the
// folder is Morph's; the hash says whether someone changed the file by hand since.
const MARKER = /\n<!-- morph (\S+)(?: ([0-9a-f]{16}))? -->\n?$/;
const digest = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 16);
export const buildSkill = (bin: string) => {
  const body = fill(readFileSync(join(ROOT, "skill", "SKILL.md"), "utf8"), { bin, version: VERSION });
  return `${body}\n<!-- morph ${VERSION} ${digest(body)} -->\n`;
};
// What is in a SKILL.md: Morph's own (with its version, and whether it was edited) or another skill.
export const readSkill = (text: string) => {
  const found = text.match(MARKER);
  // A skill from a Morph before the marker: its name and heading say so; it may be edited, so it is backed up.
  if (!found) return /^---\nname: morph\n/.test(text) && text.includes("\n# Morph boards\n") ? { morph: true as const, version: "older", edited: true } : { morph: false as const };
  return { morph: true as const, version: found[1], edited: found[2] !== digest(text.slice(0, found.index)) };
};

// The Claude Code skills folder: MORPH_SKILLS_DIR, else $CLAUDE_CONFIG_DIR/skills, else ~/.claude/skills.
export const skillsDir = () => process.env.MORPH_SKILLS_DIR || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills");

// The Morph version an installed skill was made by, or null when there is none.
export const installedVersion = (dir = skillsDir()) => {
  const file = join(resolve(dir), "morph", "SKILL.md");
  if (!existsSync(file)) return null;
  const skill = readSkill(readFileSync(file, "utf8"));
  return skill.morph ? skill.version : "not Morph's";
};

// Writes <dir>/morph/SKILL.md and reference.md, and the stable command they call (<home>/bin/morph).
// A Morph skill that someone edited is kept as SKILL.md.bak (and reference.md.bak) before the update. A
// folder that holds another tool's skill is left alone unless force is set; then it is kept as .bak too.
export const installSkill = (dir = skillsDir(), home = HOME, force = false) => {
  const target = join(resolve(dir), "morph");
  const file = join(target, "SKILL.md");
  const skill = buildSkill(shimPath(home));
  const existing = existsSync(file) ? readFileSync(file, "utf8") : null;
  const found = existing === null ? null : readSkill(existing);
  if (found && !found.morph && !force) throw new Error(`${target} holds a skill that is not Morph's. Nothing was changed. Run again with --force to replace it (the old files are kept as .bak).`);
  let status = existing === null ? "installed" : existing === skill ? "up to date" : `updated from ${found?.morph ? found.version : "another skill"}`;
  const backup = existing !== null && existing !== skill && (!found!.morph || found!.edited);
  if (backup) {
    for (const name of ["SKILL.md", "reference.md"]) if (existsSync(join(target, name))) copyFileSync(join(target, name), join(target, `${name}.bak`));
    status += `; the ${found!.morph ? "edited" : "old"} files are kept as SKILL.md.bak and reference.md.bak`;
  }
  writeShim(home);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "SKILL.md"), skill);
  writeFileSync(join(target, "reference.md"), buildReference(prompt()));
  return { target, status, bin: shimPath(home) };
};

export const reference = () => buildReference(prompt());

// The skill's steps for an agent that has no skill installed. Every `morph` is the stable command that
// setup writes (<home>/bin/morph): it runs the package that printed this guide, so the agent never depends
// on how bunx was called. Setup comes first and also installs the skill for later sessions.
export const agentGuide = (home = HOME) => {
  const cmd = shimPath(home);
  const body = buildSkill(cmd).replace(/^---[\s\S]*?\n---\n/, "").replace(MARKER, "\n").replace(/ If `morph` is not on PATH, run `[^`]+` in its place\./, "");
  const commands = body.replace("read `reference.md` next to this file", `read the reference (\`${cmd} skill reference\`)`).replace(/`morph /g, `\`${cmd} `).replace(/`morph`/g, `\`${cmd}\``);
  return `# Morph agent guide (${VERSION})

Morph makes live dashboards ("boards") from data, on a local server. Nothing needs to be installed.
First, once: run \`${BUNX} setup\` (with the same bunx command that printed this guide). It starts the
server, installs the Claude Code skill for later sessions, and writes the command \`${cmd}\`.
Then run every command below as written, with that command. Do not use \`morph\` from PATH.
For the language of the program (step 3), read the reference: \`${cmd} skill reference\`.
${commands.replace(/^# Morph boards\n/, "")}`;
};
