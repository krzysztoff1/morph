// Builds the Morph skill for Claude Code: SKILL.md, and two files generated from src/prompt.md, the rules that Morph's
// built-in model follows: reference.md (the core) and components.md (helpers, components and an example). Each fits one
// read of an agent's tools; as one file it came through cut. The prompt stays the one source of truth for all. The
// same SKILL.md, with the bunx command in place of `morph`, is the agent guide (morph help --agent).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fill } from "../src/engine/fence";
import { QUESTION_RULES } from "../src/questions";
import { HOME } from "../src/home";
import { BUNX, ROOT, shimPath, VERSION, writeShim } from "../src/package";

const HEADER = `# Morph reference: the core

Generated from Morph's src/prompt.md: the rules Morph's own model follows when it writes a board. The second
part, the helpers, every component with its props and an example, is {{components}}. Follow both as written, with
these meanings for the command line:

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
const COMPONENTS_HEADER = `# Morph reference: format of a cell, helpers, components and an example

The second part of the Morph reference, generated from Morph's src/prompt.md. The first part is {{core}}.

---

`;
// The sections of the prompt that go into components.md. All others are the core, but for the two that speak of the chat
// in Morph's own page (@say), which the command line does not have.
export const COMPONENT_SECTIONS = ["## Format inside a cell", "## The golden rule: bind, do not retype", "## Helpers", "## Components", "## Example (shape only)"];
export const PAGE_SECTIONS = ["## Say what you did", "## Requests from the chat"];
export type Part = "core" | "components";
const sectionsOf = (text: string) => text.split(/^(?=#{1,2} )/m).map((body) => ({ title: body.split("\n")[0].trim(), body }));

const prompt = () => readFileSync(join(ROOT, "src", "prompt.md"), "utf8");

// `other`: how this copy of the reference names its other part (a file next to it, or a command).
export const buildReference = (text: string, part: Part, other: string) => {
  const chosen = sectionsOf(text).filter(({ title }) => (part === "components" ? COMPONENT_SECTIONS.includes(title) : !COMPONENT_SECTIONS.includes(title) && !PAGE_SECTIONS.includes(title)));
  const header = part === "components" ? COMPONENTS_HEADER.replace("{{core}}", () => other) : HEADER.replace("{{components}}", () => other);
  return header + fill(chosen.map(({ body }) => body).join(""), { schema: "(The schema notes of the board's data: run `morph schema <board>`.)", source: "the board's data", today: "the date of today", asking: QUESTION_RULES });
};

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

// Writes <dir>/morph/SKILL.md, reference.md and components.md, and the stable command they call (<home>/bin/morph).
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
    for (const name of ["SKILL.md", "reference.md", "components.md"]) if (existsSync(join(target, name))) copyFileSync(join(target, name), join(target, `${name}.bak`));
    status += `; the ${found!.morph ? "edited" : "old"} files are kept as SKILL.md.bak and reference.md.bak`;
  }
  writeShim(home);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "SKILL.md"), skill);
  writeFileSync(join(target, "reference.md"), buildReference(prompt(), "core", "`components.md` next to this file"));
  writeFileSync(join(target, "components.md"), buildReference(prompt(), "components", "`reference.md` next to this file"));
  return { target, status, bin: shimPath(home) };
};

export const reference = (part: Part = "core", cmd = "morph") => buildReference(prompt(), part, part === "core" ? `\`${cmd} skill reference components\`` : `\`${cmd} skill reference\``);

// The skill's steps for an agent that has no skill installed. Every `morph` is the stable command that
// setup writes (<home>/bin/morph): it runs the package that printed this guide, so the agent never depends
// on how bunx was called. Setup comes first and also installs the skill for later sessions.
export const agentGuide = (home = HOME) => {
  const cmd = shimPath(home);
  const body = buildSkill(cmd).replace(/^---[\s\S]*?\n---\n/, "").replace(MARKER, "\n").replace(/ If `morph` is not on PATH, run `[^`]+` in its place\./, "");
  const commands = body.replaceAll("`reference.md`", `\`${cmd} skill reference\``).replaceAll("`components.md`", `\`${cmd} skill reference components\``).replace(" next to this file", "").replace(/`morph /g, `\`${cmd} `).replace(/`morph`/g, `\`${cmd}\``);
  return `# Morph agent guide (${VERSION})

Morph makes live dashboards ("boards") from data, on a local server. Nothing needs to be installed.
First, once: run \`${BUNX} setup\` (with the same bunx command that printed this guide). It starts the
server, installs the Claude Code skill for later sessions, and writes the command \`${cmd}\`.
Then run every command below as written, with that command. Do not use \`morph\` from PATH.
For the language of the program (step 3), read the reference in its two parts, each in a call of its own:
\`${cmd} skill reference\` and \`${cmd} skill reference components\`.
${commands.replace(/^# Morph boards\n/, "")}`;
};
