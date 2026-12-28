// Recipes that wait for approval, put together for one review. Commands that share most of their lines (the same ssh
// and psql around another select) become one group: the shared text once, then the lines of each recipe that differ.
// Nothing is left out: with a group's text and a recipe's own lines, every line of that command is on the screen.

// Two commands belong together when they run in the same folder, have as many lines, and share at least half of them.
const alike = (a, b) => {
  if (a.recipe.cwd !== b.recipe.cwd || a.lines.length !== b.lines.length || a.lines.length < 2) return false;
  return a.lines.filter((line, index) => line === b.lines[index]).length * 2 >= a.lines.length;
};

// → [{ cwd, lines: [text | null], members: [{ recipe, own: [{ line, text }] }] }]; null marks a line that differs.
export const groupRecipes = (recipes) => {
  const groups = [];
  for (const recipe of recipes) {
    const item = { recipe, lines: recipe.command.split("\n") };
    const group = groups.find((other) => other.every((member) => alike(member, item)));
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups.map((items) => {
    const lines = items[0].lines.map((line, index) => (items.every((item) => item.lines[index] === line) ? line : null));
    return { cwd: items[0].recipe.cwd, lines, members: items.map((item) => ({ recipe: item.recipe, own: lines.flatMap((line, index) => (line === null ? [{ line: index + 1, text: item.lines[index] }] : [])) })) };
  });
};

// Where a line differs from the same line of the other recipes in its group: [same, different, same]. The difference is
// widened to whole words, so "orders" and "users" are marked whole and not as "orde" and "use".
export const markDifference = (text, others) => {
  if (!others.length) return [text, "", ""];
  const shortest = Math.min(text.length, ...others.map((other) => other.length));
  let start = 0, end = 0;
  while (start < shortest && others.every((other) => other[start] === text[start])) start += 1;
  while (end < shortest - start && others.every((other) => other[other.length - 1 - end] === text[text.length - 1 - end])) end += 1;
  const word = /[\p{L}\p{N}_]/u;
  while (start > 0 && word.test(text[start - 1])) start -= 1;
  while (end > 0 && word.test(text[text.length - end])) end -= 1;
  return [text.slice(0, start), text.slice(start, text.length - end), text.slice(text.length - end)];
};

export const waitingRecipes = (source) => (source?.recipes || []).filter((recipe) => recipe.approval !== "approved");
