import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentGuide, buildReference, installedVersion, installSkill } from "../skill/build";
import { BUNX, VERSION } from "../src/package";

const PROMPT = await Bun.file(new URL("../src/prompt.md", import.meta.url)).text();

test("the reference is the prompt with the command line meanings, and no placeholders left", () => {
  const reference = buildReference(PROMPT);
  expect(reference).toContain("morph query <board> --name");
  expect(reference).not.toContain("{{schema}}");
  expect(reference).not.toContain("{{source}}");
  expect(reference).not.toContain("{{today}}");
  // JSX objects in the examples stay as written.
  expect(reference).toContain("size={{");
  expect(reference.endsWith(PROMPT.slice(-200).replaceAll("{{schema}}", "").replaceAll("{{source}}", "the board's data").replaceAll("{{today}}", "the date of today"))).toBe(true);
});

test("install writes SKILL.md with a trigger and the command path, and the reference", () => {
  const dir = mkdtempSync(join(tmpdir(), "morph-skill-"));
  try {
    const home = join(dir, "home");
    expect(installedVersion(dir)).toBeNull();
    const first = installSkill(dir, home);
    expect(first.status).toBe("installed");
    const skill = readFileSync(join(first.target, "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: morph\ndescription: .*using morph/m);
    expect(skill).not.toContain("{{");
    // The skill calls the stable command in the home, which runs this package, or bunx when it is gone.
    expect(skill).toContain(join(home, "bin", "morph"));
    const shim = readFileSync(join(home, "bin", "morph"), "utf8");
    expect(shim).toContain(`MORPH_HOME='${home}'`);
    expect(shim).toContain(`x ${BUNX.slice(5)}@${VERSION}`);
    expect(installedVersion(dir)).toBe(VERSION);
    expect(readFileSync(join(first.target, "reference.md"), "utf8")).toContain("# Morph reference");
    // A second run changes nothing and says so.
    expect(installSkill(dir, home).status).toBe("up to date");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the agent guide asks for setup first, then uses the stable command in the home in place of morph", () => {
  const guide = agentGuide("/tmp/some-home");
  expect(guide).toContain(`${BUNX} setup`);
  expect(guide).toContain("`/tmp/some-home/bin/morph boards`");
  expect(guide).toContain("`/tmp/some-home/bin/morph skill reference`");
  expect(guide).toContain("`/tmp/some-home/bin/morph demo meteorites --data`");
  expect(guide).not.toMatch(/`morph /);
  expect(guide).not.toContain("{{");
  expect(guide).not.toContain("name: morph");
});

test("install keeps an edited Morph skill as .bak, and refuses another tool's skill without --force", () => {
  const dir = mkdtempSync(join(tmpdir(), "morph-skill-"));
  try {
    const home = join(dir, "home");
    const target = installSkill(dir, home).target;
    // Edited by hand: the update keeps the edited files.
    writeFileSync(join(target, "SKILL.md"), readFileSync(join(target, "SKILL.md"), "utf8").replace("# Morph boards", "# Morph boards (my notes)"));
    const edited = installSkill(dir, home);
    expect(edited.status).toContain("kept as SKILL.md.bak");
    expect(readFileSync(join(target, "SKILL.md.bak"), "utf8")).toContain("(my notes)");
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).not.toContain("(my notes)");
    expect(existsSync(join(target, "reference.md.bak"))).toBe(true);
    // A skill of another tool in the same folder: left alone unless forced.
    const foreign = "---\nname: morph\ndescription: Another tool's morph skill\n---\n\nSomething else.\n";
    writeFileSync(join(target, "SKILL.md"), foreign);
    expect(() => installSkill(dir, home)).toThrow("not Morph's");
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).toBe(foreign);
    expect(installSkill(dir, home, true).status).toContain("kept as SKILL.md.bak");
    expect(readFileSync(join(target, "SKILL.md.bak"), "utf8")).toBe(foreign);
    expect(installedVersion(dir)).toBe(VERSION);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
