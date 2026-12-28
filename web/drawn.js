// A look at the finished page: what the program asked for but the reader cannot see. The other checks read the tree
// (health.js, lint.js); this one reads what was drawn, so it runs after the blocks, the fonts and the charts settled.
//
// Two levels. "fix": a mark or a number that nobody can read on the screen (a bar with no name, a cut number, a caption
// that is gone). "warn" (printed as "check"): a text that is shortened with "…" but still says what it is about. What is
// shortened on purpose is no finding: long table cells, thinned dates and numbers of an axis, names in a cloud of dots.
import { liveCharts } from "/assets/charts.js";
import { formatsWaiting } from "/assets/formats.js";

const short = (text) => { const line = String(text).replace(/\s+/g, " ").trim(); return line.length > 48 ? `${line.slice(0, 47)}…` : line; };
const list = (names) => `${names.slice(0, 3).map((name) => `"${short(name)}"`).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

// ---------- charts ----------

// Every text of a chart, also the hidden ones, with the box it takes.
const textsOf = (chart) => {
  const found = [];
  const walk = (element, hidden) => {
    const off = hidden || Boolean(element.ignore || element.invisible);
    if (element.type === "text") {
      const box = element.getBoundingRect().clone();
      const transform = element.getComputedTransform?.();
      if (transform) box.applyTransform(transform);
      found.push({ text: String(element.style?.text ?? "").replace(/\{\w+\|([^}]*)\}/g, "$1").replace(/\s+/g, " ").trim(), axis: /^label_/.test(String(element.anid ?? "")), hidden: off || element.style?.opacity === 0, box });
      return;
    }
    for (const child of element.childrenRef?.() || []) walk(child, off);
    const label = element.getTextContent?.();
    if (label) walk(label, off);
  };
  for (const root of chart.getZr().storage.getRoots()) walk(root, false);
  return found.filter((item) => item.text);
};

// Categories with an order of their own (dates, hours, months, weekdays, steps) read well with some labels left out.
const ORDERED = /^\s*[\d<>≥≤+−-]|^(q|w|wk|week|day|month|year|h|hour|round|lap|step)\.?\s*\d|^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun)([a-z]*)\b/i;
const namesOf = (axis) => {
  if (axis?.type !== "category" || !Array.isArray(axis.data) || !axis.data.length) return [];
  const labels = axis.data.map((item) => { const value = item && typeof item === "object" ? item.value : item; const write = axis.axisLabel?.formatter; return String(typeof write === "function" ? write(value, 0) : value); }).filter((label) => label.trim());
  return labels.filter((label) => ORDERED.test(label)).length > labels.length * 0.8 ? [] : [...new Set(labels)];
};
const startsLike = (shown, name) => shown === name || (/(…|\.\.\.)$/.test(shown) && name.startsWith(shown.replace(/(…|\.\.\.)$/, "").trimEnd()));

export const chartFindings = (kind, chart) => {
  const out = [];
  const add = (level, code, text) => out.push({ level, code, text });
  const [width, height] = [chart.getWidth(), chart.getHeight()];
  if (!width || !height) return out;
  const texts = textsOf(chart);
  const seen = texts.filter((item) => !item.hidden);
  if (["BarChart", "Heatmap"].includes(kind)) {
    const option = chart.getOption();
    const shown = seen.filter((item) => item.axis).map((item) => item.text);
    for (const [side, axis] of [["x", option.xAxis?.[0]], ["y", option.yAxis?.[0]]]) {
      const names = namesOf(axis);
      const missing = names.filter((name) => !shown.some((text) => startsLike(text, name.replace(/\s+/g, " ").trim())));
      if (!missing.length) continue;
      const upright = kind === "BarChart" && side === "x";
      add("fix", "axis_names", `<${kind}> shows ${names.length - missing.length} of ${names.length} names on its ${side} axis (missing ${list(missing)}), so nobody can tell what ${kind === "BarChart" ? "those bars" : `those ${side === "x" ? "columns" : "rows"}`} are: ${upright ? "add horizontal, which has room for every name" : "show fewer of them, or give the block a larger size in compose"}`);
    }
  }
  if (kind === "Sankey") {
    const unnamed = texts.filter((item) => item.hidden).map((item) => item.text);
    if (unnamed.length) add("fix", "node_names", `<Sankey> has ${count(unnamed.length, "node")} with no label (${list(unnamed)}): join the small ones in SQL, or give the block a larger size in compose`);
    const cut = seen.filter((item) => item.text.includes("…")).map((item) => item.text);
    if (cut.length) add("warn", "node_names_short", `<Sankey> shortens ${count(cut.length, "name")} (${list(cut)}): use shorter names in SQL, or a wider block`);
  }
  // A text that leaves the canvas is cut with no sign that it goes on.
  const past = seen.filter(({ box }) => box.x < -3 || box.y < -3 || box.x + box.width > width + 3 || box.y + box.height > height + 3).map((item) => item.text);
  if (past.length) add(kind === "Scatter" ? "warn" : "fix", "label_cut", `<${kind}> cuts ${count(past.length, "label")} at its edge (${list(past)}): use shorter labels, or a wider block`);
  return out;
};

// ---------- text in the blocks ----------

const cut = (element) => element.scrollWidth > element.clientWidth + 1;
const cutTexts = (root, selector) => [...root.querySelectorAll(selector)].filter((element) => element.clientWidth > 0 && cut(element)).map((element) => element.textContent);
const blockFindings = (tile) => {
  const out = [];
  const add = (level, code, text) => out.push({ level, code, text });
  const numbers = cutTexts(tile, ".ui-stat__value");
  if (numbers.length) add("fix", "number_cut", `${count(numbers.length, "number")} of the key numbers ${numbers.length === 1 ? "is" : "are"} cut off (${list(numbers)}): write ${numbers.length === 1 ? "it" : "them"} shorter with compact() or no decimals, or use fewer <Stat>s`);
  const feet = [...tile.querySelectorAll(".ui-stat__foot")];
  const gone = feet.filter((element) => !element.offsetHeight).map((element) => element.textContent);
  if (gone.length) add("fix", "hint_gone", `${gone.length} of ${count(feet.length, "caption")} under the key numbers ${gone.length === 1 ? "is" : "are"} hidden, because the block is only ${tile.clientHeight} px high (${list(gone)}): give it the size "banner" in compose, use fewer <Stat>s, or put what the reader must know in the label`);
  const captions = cutTexts(tile, ".ui-stat__label, .ui-stat__hint");
  if (captions.length) add("warn", "caption_short", `${count(captions.length, "label or caption", "labels or captions")} of the key numbers ${captions.length === 1 ? "is" : "are"} shortened (${list(captions)}): use fewer words`);
  for (const [selector, what] of [[".ui-card__title", "title"], [".ui-card__subtitle", "subtitle"]]) {
    const texts = cutTexts(tile, selector);
    if (texts.length) add("warn", `${what}_short`, `its ${what} is shortened (${list(texts)}): use fewer words`);
  }
  const rows = cutTexts(tile, ".ui-leader__label, .ui-feed__title");
  if (rows.length) add("warn", "row_short", `${count(rows.length, "name")} in its list ${rows.length === 1 ? "is" : "are"} shortened (${list(rows)}): use shorter names in SQL, or a wider block`);
  // The legend shows two lines; a series past them has a colour that nothing explains. The side list of a donut scrolls.
  for (const legend of tile.querySelectorAll(".ui-legend")) {
    if (["auto", "scroll"].includes(getComputedStyle(legend).overflowY)) continue;
    const bottom = legend.getBoundingClientRect().bottom + 2;
    const items = [...legend.querySelectorAll(".ui-legend__item")];
    const below = items.filter((item) => item.getBoundingClientRect().top + item.offsetHeight / 2 > bottom).map((item) => item.textContent);
    if (below.length) add("fix", "legend_cut", `its legend has no room for ${below.length} of ${items.length} entries (${list(below)}), so their colours mean nothing: draw fewer series, or a wider block`);
  }
  // A card cuts what does not fit; a table or a list inside it scrolls by itself, so it never counts here.
  const card = tile.querySelector(".ui-card");
  const over = card ? card.scrollHeight - card.clientHeight : 0;
  if (over > 6) add("fix", "content_cut", `its content is ${over} px taller than the block, so the end is cut off: use one visual and fewer controls, or a larger size in compose`);
  return out;
};

// ---------- the whole board ----------

// On a window smaller than a laptop's the findings are about the window, so none of them must be fixed.
const LAPTOP = [1200, 700];
export const drawnFindings = (board) => {
  const small = window.innerWidth < LAPTOP[0] || window.innerHeight < LAPTOP[1];
  return [...board.querySelectorAll(".tile[data-cell]")].flatMap((tile) => {
    const charts = [...liveCharts].filter(([element]) => tile.contains(element)).flatMap(([, live]) => chartFindings(live.kind, live.chart));
    const codes = new Set();
    return [...blockFindings(tile), ...charts].filter((item) => !codes.has(item.code) && codes.add(item.code)).map((item) => ({ block: tile.dataset.cell, ...item, level: small ? "warn" : item.level }));
  });
};

const moving = (board) => board.getAnimations({ subtree: true }).some((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().endTime !== Infinity);
// Waits until nothing on the board moves or loads: the blocks are in their slots, the charts have drawn, their texts came.
// False when that takes too long (a page in the background draws nothing).
export const settled = async (most = 7000) => {
  await document.fonts?.ready;
  const started = performance.now();
  let calm = 0;
  while (performance.now() - started < most) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const board = document.querySelector(".board");
    const quiet = board && !document.hidden && !formatsWaiting() && ![...liveCharts.values()].some((live) => !live.idle) && !moving(board);
    calm = quiet ? calm + 1 : 0;
    // The board moves its blocks up to 0.3 s after a program arrives, so the first moment of rest is not the end.
    if (calm >= 4 && performance.now() - started > 900) return true;
  }
  return false;
};
