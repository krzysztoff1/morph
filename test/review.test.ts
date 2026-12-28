// The review of waiting recipes (web/review.js): nothing of a command may be missing from what the person reads.
import { expect, test } from "bun:test";
import { groupRecipes, markDifference, waitingRecipes } from "../web/review.js";

const psql = (table: string, select: string, more = {}) => ({ id: table, table, cwd: "/work", approval: "unapproved", command: `ssh host 'bash -s' <<'REMOTE'\nset -euo pipefail\npsql <<'SQL'\n${select}\nSQL\nREMOTE`, ...more });
// What the dialog shows for one recipe, put back into a command.
const rebuilt = (group: any, member: any) => group.lines.map((line: string | null, index: number) => line ?? member.own.find((item: any) => item.line === index + 1).text).join("\n");

test("commands that differ in one line are one group, and each can be read back whole", () => {
  const recipes = [psql("orders", "select 1"), psql("plans", "select 2"), psql("users", "select 2")];
  const groups = groupRecipes(recipes);
  expect(groups).toHaveLength(1);
  expect(groups[0].lines[3]).toBeNull();
  expect(groups[0].members[0].own).toEqual([{ line: 4, text: "select 1" }]);
  for (const member of groups[0].members) expect(rebuilt(groups[0], member)).toBe(member.recipe.command);
});

test("another folder, another length or a mostly different command is a group of its own", () => {
  const groups = groupRecipes([psql("a", "select 1"), psql("b", "select 1", { cwd: "/other" }), psql("c", "select 1\n; drop table x"), psql("d", "select 1", { command: "1\n2\n3\n4\n5\n6" })]);
  expect(groups.map((group: any) => group.members.length)).toEqual([1, 1, 1, 1]);
  for (const group of groups) expect(rebuilt(group, group.members[0])).toBe(group.members[0].recipe.command);
});

test("two one-line commands are never merged, and approved recipes do not wait", () => {
  expect(groupRecipes([psql("a", "", { command: "curl x" }), psql("b", "", { command: "curl y" })])).toHaveLength(2);
  expect(waitingRecipes({ recipes: [psql("a", ""), psql("b", "", { approval: "approved" }), psql("c", "", { approval: "changed" })] }).map((item: any) => item.id)).toEqual(["a", "c"]);
});

test("the marked difference covers whole words, and the three parts are always the whole line", () => {
  expect(markDifference('from "orders")', ['from "users")'])).toEqual(['from "', "orders", '")']);
  expect(markDifference("aa", ["aaa"])).toEqual(["", "aa", ""]);
  for (const [text, other] of [["", "x"], ["x", ""], ["a b", "a c b"], ["same", "same"]]) expect(markDifference(text, [other]).join("")).toBe(text);
});
