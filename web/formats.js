// Formats of charts and lists. A named one (money, time) is written here, by format.js. One that the program wrote itself,
// such as (v) => money(Math.round(v)), stays in the sandbox: the host sends it the numbers that a chart shows and gets
// texts back, so model code never runs in the page. Until the texts arrive (a few milliseconds) a plain number shows.
import { ref } from "/vendor/vue.js";
import { FORMAT_NAMES, num, resolveFormat as named } from "/assets/format.js";

// Values kept per format. A chart shows far fewer; beyond that the oldest go, and are asked again when they show.
const MOST = 2000;
const FORMAT = /format[xy]?$/i;
// In place of the numbers: this format only writes a tooltip over a cloud of points. Its texts do not draw the chart
// again, since that would close the tooltip; the next move of the pointer shows them.
export const HOVER = "hover";
const formats = new Map();
const senders = new Map();
// Per board: format names that do not exist (format="currency"), which would show plain numbers.
const unknown = new Map();
const version = ref(0);

// How to reach the sandbox of a board.
export const bindFormats = (scope, send) => { senders.set(scope, send); };
export const dropFormats = (scope) => { senders.delete(scope); unknown.delete(scope); for (const [key, format] of formats) if (format.scope === scope) formats.delete(key); };

const ask = (key, part) => {
  const format = formats.get(key);
  const list = format?.[part];
  if (!list || list.waiting) return;
  list.waiting = true;
  // One message for everything that one drawing asks for.
  queueMicrotask(() => {
    list.waiting = false;
    if (!list.values.size) return;
    list.open += 1;
    senders.get(format.scope)?.({ type: "format", key, part, render: format.render, id: format.id, values: [...list.values] });
  });
};

// Names the written formats of a fresh tree by their place in it, so their texts stay on screen while a new drawing of
// the same board asks for them again (the function can depend on state that changed).
export const trackFormats = (scope, tree, render) => {
  const seen = new Set();
  const wrong = [];
  const walk = (node, path, block) => {
    if (!node || typeof node !== "object") return;
    const cell = node.t === "Cell" ? node.p.name : block;
    for (const name of Object.keys(node.p || {})) {
      const value = node.p[name];
      if (!FORMAT.test(name)) continue;
      if (typeof value === "string" && !FORMAT_NAMES.includes(value)) wrong.push({ block: cell, level: "fix", code: "format", text: `<${node.t}> has ${name}="${value}", which is no format, so its numbers show plain: use one of ${FORMAT_NAMES.join(", ")}, or a function (v) => …` });
      if (!value || typeof value !== "object" || !("__fn" in value)) continue;
      const key = `${scope}|${path}|${node.t}|${name}`;
      value.__key = key;
      seen.add(key);
      const known = formats.get(key);
      if (known) { Object.assign(known, { render, id: value.__fn }); ask(key, "text"); ask(key, "axis"); }
      else formats.set(key, { scope, block: cell, type: node.t, name, render, id: value.__fn, error: null, text: { values: new Set(), texts: new Map(), open: 0 }, axis: { values: new Set(), texts: new Map(), open: 0 } });
    }
    (node.c || []).forEach((child, index) => walk(child, `${path}/${child?.k ?? index}`, cell));
  };
  tree.forEach((node, index) => walk(node, node?.k ?? index, null));
  unknown.set(scope, wrong);
  for (const [key, format] of formats) if (format.scope === scope && !seen.has(key)) formats.delete(key);
};

export const receiveFormats = (scope, message) => {
  const format = formats.get(message.key);
  const list = format?.scope === scope ? format[message.part] : null;
  if (!list) return;
  list.open = Math.max(0, list.open - 1);
  const before = format.error;
  format.error = message.error ? String(message.error) : null;
  let changed = before !== format.error;
  (message.texts || []).forEach((text, index) => {
    const value = message.values[index];
    if (list.texts.get(value) === text) return;
    list.texts.set(value, String(text));
    changed = true;
  });
  if (changed && !list.quiet) version.value += 1;
};

const written = (format, part, values) => {
  // Read, so a component that draws with this format draws again when its texts come.
  void version.value;
  const own = formats.get(format.__key);
  if (!own) return num;
  const list = own[part];
  const want = (value) => {
    if (list.values.has(value)) return;
    list.values.add(value);
    if (list.values.size > MOST) { const oldest = list.values.values().next().value; list.values.delete(oldest); list.texts.delete(oldest); }
    if (!own.error) ask(format.__key, part);
  };
  list.quiet = values === HOVER;
  const numbers = (Array.isArray(values) ? values : []).filter((value) => typeof value === "number" && Number.isFinite(value));
  for (const value of numbers.slice(0, MOST)) want(value);
  return (value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return num(value);
    want(value);
    return list.texts.get(value) ?? num(value);
  };
};

// `values`: the numbers that the chart or the list shows. They decide the decimals of money once for all of them.
export const resolveFormat = (format, axis = false, values = null) => (format?.__key ? written(format, axis ? "axis" : "text", values) : named(format, axis, Array.isArray(values) ? values : null));

// Changes when texts arrive, for a chart that draws outside Vue.
export const formatsVersion = () => version.value;
export const formatsWaiting = () => [...formats.values()].some((format) => format.text.waiting || format.axis.waiting || format.text.open || format.axis.open);
// Formats that failed: a chart gives its format the number only, so one that reads the row cannot work there.
export const formatProblems = (scope) => [...(unknown.get(scope) || []), ...[...formats.values()].filter((format) => format.scope === scope && format.error).map((format) => ({ block: format.block, level: "fix", code: "format", text: `the ${format.name} function of <${format.type}> failed (${format.error}), so its numbers show without it: here it gets the number only, not the row, and must return a text; write (v) => …, or use a Table column, whose format also gets the row` }))];
