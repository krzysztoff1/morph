// Health check of a finished board: a block that draws nothing is a defect the model can fix itself.
// The check reads the tree (the data and the column names each visual was given), not the pixels.
import { deref } from "/assets/store.js";

// For each visual: the props that name a column it cannot work without.
const NEEDS = {
  BarChart: ["x", "y"], LineChart: ["x", "y"], AreaChart: ["x", "y"], Scatter: ["x", "y"], Donut: ["label", "value"], Heatmap: ["x", "y", "value"],
  Histogram: ["value"], Calendar: ["date", "value"], Treemap: ["label", "value"], Sankey: ["source", "target", "value"], Funnel: ["label", "value"], Leaderboard: ["label", "value"], Feed: ["title"],
  Timeline: ["row", "from", "to"], RaceReplay: ["driver", "lap", "position"], TrackMap: ["x", "y"], Globe: ["lat", "lng"], Map: ["lat", "lng"],
};
const DEFAULTS = { RaceReplay: { driver: "driver", lap: "lap", position: "position" }, TrackMap: { x: "x", y: "y" } };

const inspect = (node) => {
  const needs = NEEDS[node.t];
  if (needs) {
    const rows = deref(node.p.data ?? node.p.points);
    if (!Array.isArray(rows) || rows.length === 0) return `<${node.t}> got no rows (data is empty).`;
    const first = rows.find((row) => row && typeof row === "object") || {};
    const columns = Object.keys(first);
    for (const prop of needs) {
      const wanted = node.p[prop] ?? DEFAULTS[node.t]?.[prop];
      const names = (Array.isArray(wanted) ? wanted : [wanted]).filter((name) => typeof name === "string");
      const missing = names.filter((name) => !columns.includes(name));
      if (missing.length) return `<${node.t}> has ${prop}="${missing.join(", ")}" but its rows have the columns: ${columns.join(", ")}.`;
      // A column that exists but holds only empty values also draws nothing.
      if (names.length && ["y", "value", "from", "to", "position", "lat", "lng"].includes(prop) && rows.slice(0, 400).every((row) => names.every((name) => row?.[name] === null || row?.[name] === undefined || row?.[name] === ""))) return `<${node.t}> has ${prop}="${names.join(", ")}" and that column is empty in every row.`;
    }
    return null;
  }
  if (node.t === "TableView") return (node.p.rows || []).length === 0 ? "<Table> got no rows." : null;
  return null;
};
const walk = (node, out) => {
  if (!node || typeof node !== "object") return;
  const problem = inspect(node);
  if (problem) out.push(problem);
  for (const child of node.c || []) walk(child, out);
};
const VISUALS = new Set([...Object.keys(NEEDS), "TableView", "Stat", "Ring", "Progress", "Markdown", "Text", "Callout"]);
const hasVisual = (node) => Boolean(node && typeof node === "object" && (VISUALS.has(node.t) || (node.c || []).some(hasVisual)));

// Numbers belong together. More than one block that holds only numbers (a card with one metric, three
// of them side by side) wastes the board: they go into one key-numbers block.
const NUMBERS = new Set(["Stat", "Ring", "Progress"]);
const countOf = (node, test) => (!node || typeof node !== "object" ? 0 : (test(node) ? 1 : 0) + (node.c || []).reduce((sum, child) => sum + countOf(child, test), 0));
export const scatteredNumbers = (cells) => {
  const onlyNumbers = cells.map((cell) => ({ name: cell.p.name, numbers: countOf(cell, (node) => NUMBERS.has(node.t)), others: countOf(cell, (node) => Boolean(NEEDS[node.t]) || node.t === "TableView") })).filter((item) => item.numbers > 0 && item.others === 0);
  if (onlyNumbers.length < 2) return null;
  const home = [...onlyNumbers].sort((a, b) => b.numbers - a.numbers)[0];
  const rest = onlyNumbers.filter((item) => item !== home);
  return { names: rest.map((item) => item.name), text: `The blocks ${rest.map((item) => `"${item.name}"`).join(", ")} hold only numbers. A board has one block for numbers. Move every Stat from them into the block "${home.name}" (one <Row> of <Stat>, keep each label, value, hint and spark), remove those blocks with @remove, and update compose. Do not add new blocks.` };
};

// Returns one line per block that draws nothing, with the reason, ready to hand to the model.
export const emptyBlocks = (cells) => {
  const found = [];
  for (const cell of cells) {
    const problems = [];
    walk(cell, problems);
    if (!hasVisual(cell)) problems.push("the block holds no visual at all.");
    if (problems.length) found.push({ name: cell.p.name, text: `block "${cell.p.name}": ${problems.join(" ")}` });
  }
  return found;
};
