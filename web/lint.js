// A check of what each chart is given, on the rows it draws (not the pixels): patterns that draw a confident but
// wrong picture. "fix" goes back to the model once with the reason; "warn" marks the block and goes to the audit.
import { deref } from "/assets/store.js";

// Visuals that draw one mark per row of a key: two rows with the same key draw that thing twice.
const KEYED = { BarChart: "x", LineChart: "x", AreaChart: "x", Donut: "label", Treemap: "label", Funnel: "label", Leaderboard: "label" };
// Visuals whose marks are parts of one whole.
const PARTS = new Set(["Donut", "Treemap", "Funnel"]);
// A value that does not add up across parts: stacking it draws a total that means nothing.
const LEVEL = /(^|_)(temp|temperature|tmin|tmax|rate|ratio|pct|percent|percentage|share|avg|average|mean|median|balance|saldo|mrr|arr|score|rating|humidity|pressure|price)(_|$)/i;

const rowsOf = (node) => { const rows = deref(node.p.data); return Array.isArray(rows) ? rows.filter((row) => row && typeof row === "object") : []; };
const valueKeys = (node) => {
  if (Array.isArray(node.p.series)) return node.p.series.map((item) => (typeof item === "string" ? item : item?.key)).filter(Boolean);
  const key = node.p.y ?? node.p.value;
  return (Array.isArray(key) ? key : [key]).filter((item) => typeof item === "string");
};

const inspect = (node, add) => {
  const type = node.t;
  const rows = rowsOf(node);
  if (!rows.length) return;
  const key = KEYED[type] && typeof node.p[KEYED[type]] === "string" ? node.p[KEYED[type]] : null;
  const split = node.p.by || Array.isArray(node.p.series);
  // One row per mark: a result grouped by two columns, drawn by one of them, repeats each mark.
  if (key && !split && rows.length <= 20000) {
    const seen = new Map();
    for (const row of rows) seen.set(String(row[key]), (seen.get(String(row[key])) || 0) + 1);
    const repeated = [...seen].filter(([, count]) => count > 1);
    if (repeated.length) {
      const columns = Object.keys(rows[0]).filter((column) => column !== key && !valueKeys(node).includes(column) && rows.some((row) => typeof row[column] === "string"));
      add("fix", "one_row_per_mark", `<${type}> gets ${rows.length} rows for ${seen.size} values of ${key}, so ${repeated.slice(0, 3).map(([value, count]) => `"${value}" is drawn ${count} times`).join(", ")}${columns.length ? `; the rows also hold ${columns.slice(0, 2).join(", ")}: pass it as by, or sum it away in SQL` : ": sum the rows per value in SQL"}`);
    }
  }
  const values = valueKeys(node);
  // Parts of a whole: no negative part, and no part that is itself a rate or an average.
  if (PARTS.has(type) || (type === "AreaChart" && split) || (type === "BarChart" && node.p.stacked)) {
    for (const column of values) {
      const negative = rows.filter((row) => typeof row[column] === "number" && row[column] < 0);
      // A stacked bar chart draws a negative part below the axis (a refund in a month of spending), so it may hold one.
      if (negative.length && type !== "BarChart") add("fix", "negative_part", `<${type}> draws ${column} as parts of a whole, but ${negative.length} of ${rows.length} rows are negative (${negative.slice(0, 2).map((row) => String(row[node.p.label ?? node.p.x ?? node.p.by] ?? row[column])).join(", ")}): ${type === "AreaChart" ? "stacked areas cannot go below zero" : "a part cannot be below zero"}; use <BarChart stacked>, which draws negative parts below the axis, or net them to zero in SQL (greatest(${column}, 0)) and say so in the subtitle`);
      if (LEVEL.test(column)) add("fix", "stacked_level", `<${type}> stacks or splits ${column}, a rate, average, price or level: its parts do not add up to a whole; use lines or bars side by side`);
    }
  }
  // A flow: every link goes forward. A loop (a → b → a) cannot be drawn, and a negative link is left out.
  if (type === "Sankey") {
    const [source, target, value] = [node.p.source, node.p.target, node.p.value];
    if (typeof source === "string" && typeof target === "string" && typeof value === "string") {
      const negative = rows.filter((row) => typeof row[value] === "number" && row[value] < 0);
      if (negative.length) add("fix", "negative_part", `<Sankey> gets ${negative.length} links with a negative ${value} (${negative.slice(0, 2).map((row) => `${row[source]} → ${row[target]}`).join(", ")}): a flow cannot be negative; turn it around (swap source and target) or net it in SQL`);
      const self = rows.filter((row) => row[source] !== undefined && String(row[source]) === String(row[target]));
      if (self.length) add("warn", "sankey_self", `<Sankey> has ${self.length} links from a node to itself (${String(self[0][source])}), which it leaves out`);
      const next = new Map();
      for (const row of rows) if (String(row[source]) !== String(row[target])) next.set(String(row[source]), [...(next.get(String(row[source])) || []), String(row[target])]);
      const state = new Map();
      const loop = (name, path) => {
        if (state.get(name) === 1) return [...path.slice(path.indexOf(name)), name];
        if (state.get(name) === 2) return null;
        state.set(name, 1);
        for (const to of next.get(name) || []) { const found = loop(to, [...path, name]); if (found) return found; }
        state.set(name, 2);
        return null;
      };
      for (const name of next.keys()) {
        const found = loop(name, []);
        if (found) { add("fix", "sankey_loop", `<Sankey> has a loop (${found.join(" → ")}), so it cannot be drawn: a node that is both a source and a target must be one step of the flow; give the two uses different names (for example "Other in" and "Other out")`); break; }
      }
    }
  }
  // A funnel's steps hold fewer at each step.
  if (type === "Funnel" && values[0]) {
    const steps = rows.map((row) => row[values[0]]).filter((value) => typeof value === "number");
    const grows = steps.findIndex((value, index) => index > 0 && value > steps[index - 1] * 1.0001);
    if (grows > 0) add("warn", "funnel_grows", `<Funnel> step ${grows + 1} (${steps[grows]}) holds more than the step before (${steps[grows - 1]}): the steps do not count the same things`);
  }
  // Lines per entity that come and go: a top N chosen inside each period.
  if ((type === "LineChart" || type === "AreaChart") && typeof node.p.by === "string" && typeof node.p.x === "string") {
    const xs = new Set(rows.map((row) => String(row[node.p.x])));
    const per = new Map();
    for (const row of rows) { const name = String(row[node.p.by]); if (!per.has(name)) per.set(name, new Set()); per.get(name).add(String(row[node.p.x])); }
    const thin = [...per].filter(([, seen]) => seen.size < xs.size * 0.5);
    if (xs.size >= 6 && per.size >= 3 && thin.length >= 2) add("warn", "broken_series", `<${type}> has ${per.size} lines over ${xs.size} points, and ${thin.slice(0, 3).map(([name, seen]) => `${name} has only ${seen.size}`).join(", ")}: lines that come and go usually mean a top N chosen inside each period`);
  }
  // A histogram of a handful of values shows noise.
  if (type === "Histogram" && typeof node.p.value === "string") {
    const count = rows.filter((row) => typeof row[node.p.value] === "number").length;
    if (count > 0 && count < 12) add("warn", "few_values", `<Histogram> bins only ${count} values: too few to show a distribution; list them or count them instead`);
  }
};

const walk = (node, add) => {
  if (!node || typeof node !== "object") return;
  if (node.t) inspect(node, add);
  for (const child of node.c || []) walk(child, add);
};

// One finding per block and kind, ready for the model (fix) and for the audit (all).
export const chartChecks = (cells) => {
  const found = [];
  for (const cell of cells) {
    const seen = new Set();
    walk(cell, (level, code, text) => {
      if (seen.has(code)) return;
      seen.add(code);
      found.push({ block: cell.p.name, level, code, text });
    });
  }
  return found;
};
