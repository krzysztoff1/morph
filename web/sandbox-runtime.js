// Runs inside the sandboxed iframe. Executes the model-written program and sends a serialisable
// UI tree to the host. It never touches the DOM and has no network access.
(() => {
  "use strict";

  const parentWindow = window.parent;
  const post = (message) => parentWindow.postMessage(message, "*");
  const RealFunction = Function;
  const defer = (fn) => Promise.resolve().then(fn);
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);

  // ---------- lockdown ----------

  const ALLOWED_GLOBALS = new Set([
    "undefined", "NaN", "Infinity", "Math", "JSON", "Intl", "Date", "Array", "Object", "Number", "String", "Boolean",
    "Map", "Set", "Promise", "Symbol", "Error", "TypeError", "RangeError", "RegExp", "BigInt", "parseInt", "parseFloat",
    "isNaN", "isFinite", "eval", "arguments",
  ]);

  const shadowNames = (() => {
    const names = new Set();
    for (let scope = window; scope; scope = Object.getPrototypeOf(scope)) {
      for (const name of Object.getOwnPropertyNames(scope)) {
        if (/^[A-Za-z_$][\w$]*$/.test(name) && !ALLOWED_GLOBALS.has(name)) names.add(name);
      }
    }
    ["window", "self", "globalThis", "top", "parent", "frames", "document", "location", "navigator", "fetch", "open",
      "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "Function", "Reflect", "Proxy", "importScripts",
      "localStorage", "sessionStorage", "indexedDB", "setTimeout", "setInterval", "queueMicrotask",
      "requestAnimationFrame", "postMessage", "console", "Image", "Audio"].forEach((name) => names.add(name));
    return names;
  })();

  const neuter = (fn) => {
    try {
      Object.defineProperty(Object.getPrototypeOf(fn), "constructor", { value: undefined, writable: false, configurable: false });
    } catch (error) { /* already locked */ }
  };
  neuter(function () {});
  neuter(async function () {});
  neuter(function* () {});
  neuter(async function* () {});
  window.eval = undefined;
  // A frozen prototype makes `row.constructor = "McLaren"` throw in strict mode, because the inherited
  // property is read-only. Each such property becomes an accessor whose setter writes on the object
  // itself, so data with keys like "constructor" or "toString" works and the prototype stays locked.
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, name);
    if (!descriptor || !("value" in descriptor) || name === "__proto__") continue;
    const original = descriptor.value;
    Object.defineProperty(Object.prototype, name, {
      configurable: false, enumerable: false,
      get() { return original; },
      set(value) {
        if (this === Object.prototype || this === null || this === undefined) throw new TypeError("Object.prototype is locked");
        Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true });
      },
    });
  }
  [Object, Array, String, Number, Boolean, Promise, Map, Set, Date, RegExp, Symbol, Error].forEach((ctor) => {
    Object.freeze(ctor.prototype);
  });
  Object.freeze(RealFunction.prototype);

  // ---------- formatting helpers ----------

  const numberFormats = [0, 1, 2, 3, 4].map((digits) => new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  // Helpers are often passed as callbacks (rows.map(num), format: num), so a non-numeric second argument means "default".
  const fixed = (digits, fallback = 0) => numberFormats[Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : fallback];
  const toNumber = (value) => (typeof value === "number" ? value : value === null || value === undefined || value === "" ? NaN : Number(value));
  const num = (value, digits) => {
    const number = toNumber(value);
    if (!Number.isFinite(number)) return "–";
    return fixed(digits, Number.isInteger(number) ? 0 : Math.abs(number) < 10 ? 2 : 1).format(number);
  };
  const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const compact = (value) => (Number.isFinite(toNumber(value)) ? compactFormat.format(toNumber(value)) : "–");
  const pct = (ratio, digits) => (Number.isFinite(toNumber(ratio)) ? `${fixed(digits).format(toNumber(ratio) * 100)}%` : "–");
  const signed = (ratio, digits) => {
    const number = toNumber(ratio);
    if (!Number.isFinite(number)) return "–";
    return `${number > 0 ? "+" : number < 0 ? "−" : ""}${fixed(digits).format(Math.abs(number) * 100)}%`;
  };
  // Money in the currency of the data. A symbol that reads as a prefix ($, £, €, ¥) goes in front; other
  // currencies get their code or symbol after the number ("2,624,350 zł"). With no known currency there is no symbol.
  const PREFIX = new Set(["$", "£", "€", "¥", "₹", "₩", "₺", "₪", "₫", "₱", "A$", "CA$", "NZ$", "HK$", "R$", "MX$"]);
  const symbolOf = (currency) => {
    try { return new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value || currency; } catch { return null; }
  };
  // The decimals of amounts that are read together, as in web/format.js (moneyDigits).
  const moneyDigits = (sizes) => {
    const largest = sizes.reduce((most, size) => Math.max(most, size), 0);
    return sizes.every(Number.isInteger) || (largest >= 1000 && !sizes.some((size) => size > 0 && size < 0.5)) ? 0 : 2;
  };
  // Runs `write` for a whole column or list: once to see which amounts it prints, then again with one number of
  // decimals for all of them. Outside it, money() decides by the one value it gets.
  let amounts = null;
  let decimals = null;
  const together = (write) => {
    const outer = [amounts, decimals];
    [amounts, decimals] = [[], null];
    try {
      const first = write();
      if (new Set(amounts.map((size) => moneyDigits([size]))).size < 2) return first;
      [amounts, decimals] = [null, moneyDigits(amounts)];
      return write();
    } finally { [amounts, decimals] = outer; }
  };
  const moneyIn = (value, currency) => {
    const number = Number(value);
    if (value === null || value === undefined || value === "" || !Number.isFinite(number)) return "–";
    amounts?.push(Math.abs(number));
    const digits = decimals ?? moneyDigits([Math.abs(number)]);
    const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(number));
    const symbol = typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency) ? symbolOf(currency.toUpperCase()) : null;
    const sign = number < 0 ? "−" : "";
    if (!symbol) return `${sign}${amount}`;
    return PREFIX.has(symbol) ? `${sign}${symbol}${amount}` : `${sign}${amount} ${symbol}`;
  };
  // <Board currency="PLN"> sets the currency of the data once; money() and format={money} then use it.
  // The currency comes from <Board currency>, or else from what the host found in the data itself.
  let sourceCurrency = null;
  let boardCurrency = null;
  const money = (value, currency) => moneyIn(value, typeof currency === "string" ? currency : boardCurrency);
  // Seconds -> "1:23.456" (lap time) or "23.456".
  const time = (seconds, digits) => {
    const total = toNumber(seconds);
    if (!Number.isFinite(total)) return "–";
    const places = Number.isInteger(digits) && digits >= 0 && digits <= 3 ? digits : 3;
    const sign = total < 0 ? "−" : "";
    const abs = Math.abs(total);
    const hours = Math.floor(abs / 3600);
    const minutes = Math.floor((abs % 3600) / 60);
    const rest = (abs % 60).toFixed(places);
    const padded = rest.padStart(places ? places + 3 : 2, "0");
    if (hours) return `${sign}${hours}:${String(minutes).padStart(2, "0")}:${padded}`;
    return minutes ? `${sign}${minutes}:${padded}` : `${sign}${rest}`;
  };
  // Seconds -> "+1.234" (gap to a reference).
  const gap = (seconds, digits) => {
    const number = toNumber(seconds);
    if (!Number.isFinite(number)) return "–";
    return `${number < 0 ? "−" : "+"}${Math.abs(number).toFixed(Number.isInteger(digits) && digits >= 0 && digits <= 3 ? digits : 3)}`;
  };
  const toDate = (value) => (value instanceof Date ? value : new Date(typeof value === "string" && value.length === 10 ? `${value}T12:00:00` : value));
  const dateFormats = {
    short: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }),
    long: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    weekday: new Intl.DateTimeFormat("en-GB", { weekday: "long" }),
    month: new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }),
    year: new Intl.DateTimeFormat("en-GB", { year: "numeric" }),
  };
  // Day arithmetic (web/dates.js, inlined before this file): ISO days in, ISO days out.
  const { isoDay, addDays, daysBetween, today } = morphDates;
  const date = (value, style) => {
    if (style === "iso") return isoDay(value);
    const parsed = toDate(value);
    return Number.isNaN(parsed.getTime()) ? "–" : (dateFormats[typeof style === "string" ? style : "short"] || dateFormats.short).format(parsed);
  };
  const pick = (key) => (typeof key === "function" ? key : (row) => row?.[key]);
  const sum = (rows, key) => (rows || []).reduce((total, row) => total + (toNumber(key ? pick(key)(row) : row) || 0), 0);
  const avg = (rows, key) => {
    const values = (rows || []).map((row) => toNumber(key ? pick(key)(row) : row)).filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
  };
  const median = (rows, key) => {
    const values = (rows || []).map((row) => toNumber(key ? pick(key)(row) : row)).filter(Number.isFinite).sort((a, b) => a - b);
    if (!values.length) return 0;
    const middle = values.length >> 1;
    return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  };
  const best = (rows, key, sign) => (rows || []).reduce((winner, row) => {
    const value = toNumber(pick(key)(row));
    if (!Number.isFinite(value)) return winner;
    return winner === undefined || sign * value > sign * toNumber(pick(key)(winner)) ? row : winner;
  }, undefined);
  const maxBy = (rows, key) => best(rows, key, 1);
  const minBy = (rows, key) => best(rows, key, -1);
  const sortBy = (rows, key, direction = "asc") => {
    const factor = direction === "desc" ? -1 : 1;
    return [...(rows || [])].sort((a, b) => {
      const left = pick(key)(a);
      const right = pick(key)(b);
      if (typeof left === "string" || typeof right === "string") return factor * String(left).localeCompare(String(right), "en");
      return factor * (toNumber(left) - toNumber(right));
    });
  };
  const groupBy = (rows, key) => (rows || []).reduce((groups, row) => {
    const name = pick(key)(row);
    if (!Object.hasOwn(groups, name)) groups[name] = [];
    groups[name].push(row);
    return groups;
  }, {});
  const uniq = (rows, key) => [...new Set((rows || []).map((row) => (key ? pick(key)(row) : row)))];
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const range = (count, start = 0) => Array.from({ length: Math.max(0, count) }, (_, index) => start + index);
  // A signed count or difference ("+47", "−3.2"), not a percentage.
  const delta = (value, digits) => {
    const number = toNumber(value);
    if (number === null || !Number.isFinite(number)) return "–";
    return `${number > 0 ? "+" : number < 0 ? "−" : ""}${num(Math.abs(number), digits)}`;
  };
  const FORMATTERS = { num, compact, pct, signed, delta, money, time, gap, date };
  const NAMED_FORMATS = new Map(Object.entries(FORMATTERS).map(([name, fn]) => [fn, name]));

  // ---------- nodes ----------

  const Fragment = Symbol("Fragment");
  // A bare integer in the range of calendar years, printed with no explicit format, is a year: no thousands separator.
  const auto = (value) => (Number.isInteger(value) && value >= 1900 && value <= 2100 ? String(value) : num(value));
  const flatten = (children, out = []) => {
    for (const child of children) {
      if (Array.isArray(child)) flatten(child, out);
      else if (child === null || child === undefined || child === false || child === true) continue;
      else if (typeof child === "number") out.push(auto(child));
      else if (typeof child === "string") { if (child !== "") out.push(child); } else if (child && child.t === Fragment) flatten(child.c, out);
      else if (child && typeof child === "object" && typeof child.t === "string") out.push(child);
      else out.push(String(child));
    }
    return out;
  };

  // A large array crosses to the host once. After that the tree carries only its id, so a render
  // while the user drags a control does not copy the data again.
  const BIG = 150;
  const bigIds = new WeakMap();
  const inlineArrays = new WeakSet();
  let bigSeq = 0;
  let sentBlobs = new Set();
  let usedBlobs = new Set();
  let newBlobs = {};
  let handlers = [];
  // An event names the render that drew its control. One click can send two events, and the first one can already have
  // drawn the board again: by its number alone the second would then run the action of another row.
  const drawn = new Map();
  let renders = 0;
  const plain = (value, depth = 0) => {
    if (value === null || typeof value !== "object") return typeof value === "function" ? null : typeof value === "bigint" ? Number(value) : value;
    if (depth > 4) return null;
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map((item) => plain(item, depth + 1));
    const out = {};
    for (const key of Object.keys(value)) out[key] = plain(value[key], depth + 1);
    return out;
  };
  const serialise = (value, depth = 0) => {
    if (typeof value === "function") {
      if (NAMED_FORMATS.has(value) && value !== date) return NAMED_FORMATS.get(value) === "money" ? { __fmt: "money", currency: boardCurrency } : { __fmt: NAMED_FORMATS.get(value) };
      handlers.push(value);
      return { __fn: handlers.length - 1 };
    }
    if (value === null || typeof value !== "object") return typeof value === "bigint" ? Number(value) : value;
    if (depth > 8) return null;
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) {
      if (value.length >= BIG && depth <= 1 && !inlineArrays.has(value)) {
        let id = bigIds.get(value);
        if (!id) {
          id = ++bigSeq;
          bigIds.set(value, id);
          newBlobs[id] = plain(value);
        } else if (!sentBlobs.has(id) && !(id in newBlobs)) {
          // The host drops a blob when a tree no longer uses it, so it is sent again when it comes back.
          newBlobs[id] = plain(value);
        }
        usedBlobs.add(id);
        return { __big: id };
      }
      return value.map((item) => serialise(item, depth + 1));
    }
    if (typeof value.t === "string" && "c" in value) return serialiseNode(value);
    const out = {};
    for (const key of Object.keys(value)) out[key] = serialise(value[key], depth + 1);
    return out;
  };
  const serialiseNode = (node) => {
    if (typeof node === "string") return node;
    const props = {};
    for (const key of Object.keys(node.p)) props[key] = /format[xy]?$/i.test(key) && node.p[key] === "money" ? { __fmt: "money", currency: boardCurrency } : serialise(node.p[key]);
    return { t: node.t, k: node.k, p: props, c: node.c.map(serialiseNode) };
  };

  const HTML_ALIASES = { div: "Box", section: "Box", span: "Text", p: "Text", b: "Strong", strong: "Strong", i: "Em", em: "Em", small: "Muted", br: "Break", hr: "Divider", ul: "List", ol: "List", li: "Item", h1: "Heading", h2: "Heading", h3: "Heading", h4: "Heading" };

  const h = (type, props, ...children) => {
    const { key, children: propChildren, ...rest } = props || {};
    const kids = children.length ? children : propChildren === undefined ? [] : [propChildren];
    if (type === Fragment) return { t: Fragment, k: key, p: {}, c: flatten(kids) };
    if (typeof type === "function") {
      if (type.primitive) return { t: type.primitive, k: key, p: rest, c: flatten(kids) };
      const flat = flatten(kids);
      const result = type({ ...rest, children: flat.length === 1 ? flat[0] : flat });
      const nodes = flatten([result]);
      if (nodes.length === 1 && typeof nodes[0] === "object") return key === undefined ? nodes[0] : { ...nodes[0], k: key };
      return { t: Fragment, k: key, p: {}, c: nodes };
    }
    if (typeof type === "string") {
      const level = /^h[1-4]$/.test(type) ? { level: Number(type[1]) } : {};
      return { t: HTML_ALIASES[type] || "Box", k: key, p: { ...level, ...rest, ...(type === "ol" ? { ordered: true } : {}) }, c: flatten(kids) };
    }
    throw new TypeError("Unknown component");
  };

  const PRIMITIVES = ["Box", "Row", "Inline", "Col", "Grid", "Card", "Text", "Strong", "Em", "Muted", "Heading", "Break", "Divider", "Spacer",
    "Badge", "Stat", "Callout", "List", "Item", "Button", "Select", "Segmented", "Toggle", "NumberInput", "Tabs", "Tab",
    "Progress", "BarChart", "LineChart", "Scatter", "Donut", "Heatmap", "Sparkline", "Suggestions", "SliderView", "TableView", "Markdown",
    "RaceReplay", "TrackMap", "Globe", "Timeline", "Selection", "Board", "Actions", "Compose", "AreaChart", "Histogram", "Calendar", "Treemap", "Funnel", "Leaderboard", "Feed", "Ring", "Map", "Sankey"];
  const components = {};
  PRIMITIVES.forEach((name) => {
    const component = () => null;
    component.primitive = name;
    components[name] = component;
  });
  // The map of places has the name of a part of JavaScript. A program that writes `new Map(rows)` means that one.
  const place = function (...args) { return new.target ? new Map(...args) : null; };
  place.primitive = "Map";
  place.prototype = Map.prototype;
  if (Map.groupBy) place.groupBy = (...args) => Map.groupBy(...args);
  components.Map = place;

  const cellValue = (column, row) => (typeof column.value === "function" ? column.value(row) : row?.[column.key]);
  const formatCell = (column, value, row) => {
    if (typeof column.render === "function") return column.render(row, value);
    const format = typeof column.format === "string" ? FORMATTERS[column.format] : column.format;
    if (typeof format === "function") return format(value, row);
    if (value === null || value === undefined) return "–";
    if (typeof value === "number") return /year|season/i.test(String(column.key ?? column.label ?? "")) ? String(value) : num(value);
    if (typeof value === "boolean") return value ? "yes" : "no";
    return String(value);
  };
  const numericColumn = (column, rows) => {
    if (column.align) return column.align === "right";
    return rows.slice(0, 20).every((row) => { const value = cellValue(column, row); return value === null || value === undefined || typeof value === "number"; });
  };
  const keyList = (list, key) => { const keys = list.map((row) => row?.[key] ?? null); inlineArrays.add(keys); return keys; };
  components.Board = ({ children, ...rest }) => {
    boardCurrency = typeof rest.currency === "string" && /^[A-Za-z]{3}$/.test(rest.currency) ? rest.currency.toUpperCase() : sourceCurrency;
    return { t: "Board", k: undefined, p: rest, c: [] };
  };
  components.Table = ({ rows, columns, children, selectKey, ...rest }) => {
    const list = (Array.isArray(rows) ? rows : []).slice(0, 400);
    const cols = (Array.isArray(columns) && columns.length ? columns : Object.keys(list[0] || {}).map((key) => ({ key, label: key })))
      .map((column) => (typeof column === "string" ? { key: column, label: column } : column));
    const cellOf = (column, row) => {
      const value = cellValue(column, row);
      // A spark column holds an array of numbers per row and draws it as a small line; it sorts by its last value.
      if (column.spark) {
        const points = (Array.isArray(value) ? value : []).map(toNumber).filter(Number.isFinite).slice(-120);
        return { v: points.length ? points[points.length - 1] : null, c: [], s: points };
      }
      return { v: typeof value === "number" || typeof value === "string" ? value : null, c: flatten([formatCell(column, value, row)]), color: column.color ? row?.[column.color] : undefined };
    };
    // Column by column, so all amounts of a column get the same decimals.
    const byColumn = cols.map((column) => together(() => list.map((row) => cellOf(column, row))));
    const tableRows = list.map((_, index) => byColumn.map((cells) => cells[index]));
    inlineArrays.add(tableRows);
    return {
      t: "TableView",
      k: undefined,
      p: {
        ...rest,
        keys: selectKey ? keyList(list, selectKey) : undefined,
        columns: cols.map((column) => ({ label: column.label ?? column.key, align: numericColumn(column, list) ? "right" : column.align || "left", width: column.width, bar: column.bar, color: column.color, spark: Boolean(column.spark) })),
        rows: tableRows,
      },
      c: [],
    };
  };

  const display = (format, value) => {
    const formatter = typeof format === "string" ? FORMATTERS[format] : format;
    return typeof formatter === "function" ? String(formatter(value)) : num(value);
  };
  components.Slider = ({ format, value, min = 0, max = 100, step = 1, children, ...rest }) => {
    const current = clamp(toNumber(value) || 0, min, max);
    return { t: "SliderView", k: undefined, p: { ...rest, value: current, min, max, step, display: display(format, current), minLabel: display(format, min), maxLabel: display(format, max) }, c: [] };
  };

  // ---------- hooks ----------
  // State is keyed by the variable name (the compiler adds it), so it survives when the model
  // rewrites the program around it. Memo slots are positional and are dropped on every new program.

  const states = new Map();
  let memos = [];
  let hookIndex = 0;
  let renderQueued = false;
  const scheduleRender = () => {
    if (renderQueued) return;
    renderQueued = true;
    defer(() => { renderQueued = false; render(); });
  };
  const stateSlot = (key, initial) => {
    let slot = states.get(key);
    if (!slot) {
      slot = { value: typeof initial === "function" ? initial() : initial };
      slot.set = (next) => {
        const value = typeof next === "function" ? next(slot.value) : next;
        if (Object.is(value, slot.value)) return;
        slot.value = value;
        scheduleRender();
      };
      states.set(key, slot);
    }
    return slot;
  };
  const __state = (name, initial) => { const slot = stateSlot(`s:${name}`, initial); return [slot.value, slot.set]; };
  const useState = (initial) => { const slot = stateSlot(`#${hookIndex++}`, initial); return [slot.value, slot.set]; };
  const __ref = (name, initial) => {
    if (!states.has(`r:${name}`)) states.set(`r:${name}`, { current: initial });
    return states.get(`r:${name}`);
  };
  const useRef = (initial) => __ref(`#${hookIndex++}`, initial);
  const sameDeps = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => Object.is(item, right[index]));
  let memoIndex = 0;
  const useMemo = (compute, deps) => {
    const index = memoIndex++;
    const slot = memos[index];
    if (slot && sameDeps(slot.deps, deps)) return slot.value;
    const value = compute();
    memos[index] = { value, deps };
    return value;
  };
  const useCallback = (fn) => fn;

  // ---------- host bridge ----------

  const host = Object.freeze({
    ask: (question) => { post({ type: "ask", question: String(question) }); },
    toast: (message) => { post({ type: "toast", message: String(message) }); },
  });
  const safeConsole = Object.freeze({ log: () => {}, warn: () => {}, error: () => {}, info: () => {} });
  const timeout = (fn, ms) => (typeof fn === "function" ? realSetTimeout(fn, Math.min(Number(ms) || 0, 10000)) : 0);

  // ---------- program ----------

  const data = {};
  let program = null;
  let seq = 0;
  let blockErrors = [];

  const api = {
    h, __F: Fragment, Fragment, useState, useMemo, useRef, useCallback, __state, __ref, data, host,
    num, compact, pct, signed, delta, money, time, gap, date, isoDay, addDays, daysBetween, today, sum, avg, median, maxBy, minBy, sortBy, groupBy, uniq, clamp, range,
    console: safeConsole, setTimeout: timeout, clearTimeout: realClearTimeout,
    __md: (key, parts) => ({ t: "Markdown", k: key, p: { text: parts.map((part) => (typeof part === "string" ? part : part === null || part === undefined ? "" : typeof part === "number" ? auto(part) : String(part))).join("") }, c: [] }),
    __blk: (key, node) => {
      const nodes = flatten([node]);
      return nodes.length === 1 && typeof nodes[0] === "object" ? { ...nodes[0], k: key } : { t: "Box", k: key, p: {}, c: nodes };
    },
    __cell: (name, live, nodes) => ({ t: "Cell", k: name, p: { name, live }, c: flatten(nodes) }),
    __err: (key, error) => { blockErrors.push({ block: key, message: String(error?.message || error) }); },
    ...components,
  };
  const apiNames = Object.keys(api);
  const apiValues = apiNames.map((name) => api[name]);
  const shadowList = [...shadowNames].filter((name) => !apiNames.includes(name));
  const shadowValues = shadowList.map(() => undefined);

  // The program runs in its own block, so a name it declares (even `window`) only hides a shadowed parameter.
  const load = (code) => new RealFunction(...shadowList, ...apiNames, `"use strict";\n{\n${code}\n}`);

  const render = () => {
    if (!program) return;
    hookIndex = 0;
    memoIndex = 0;
    blockErrors = [];
    const previousHandlers = handlers;
    handlers = [];
    newBlobs = {};
    usedBlobs = new Set();
    const currencyAtStart = boardCurrency;
    try {
      const output = program.apply(undefined, [...shadowValues, ...apiValues]);
      const tree = flatten([output]).map(serialiseNode);
      renders += 1;
      drawn.set(renders, handlers);
      drawn.delete(renders - 12);
      post({ type: "tree", seq, render: renders, tree, blobs: newBlobs, errors: blockErrors });
      sentBlobs = usedBlobs;
      // The board's currency is known only after <Board> ran. Values formatted before that get one more pass.
      if (boardCurrency !== currencyAtStart) render();
    } catch (error) {
      handlers = previousHandlers;
      post({ type: "error", stage: "run", seq, message: String(error?.message || error) });
    }
  };

  window.addEventListener("message", (event) => {
    if (event.source !== parentWindow) return;
    const message = event.data || {};
    if (message.type === "program") {
      try {
        const next = load(message.code);
        program = next;
        seq = message.seq;
        memos = [];
        render();
      } catch (error) {
        post({ type: "error", stage: "compile", seq: message.seq, message: String(error?.message || error) });
      }
    } else if (message.type === "currency") {
      sourceCurrency = typeof message.code === "string" && /^[A-Za-z]{3}$/.test(message.code) ? message.code.toUpperCase() : null;
      boardCurrency = sourceCurrency;
      memos = [];
      render();
    } else if (message.type === "data") {
      for (const name of Object.keys(message.data)) {
        const { columns, rows } = message.data[name];
        data[name] = rows.map((row) => {
          const object = {};
          for (let index = 0; index < columns.length; index += 1) object[columns[index]] = row[index];
          return object;
        });
      }
      memos = [];
      render();
    } else if (message.type === "format") {
      // A format that the program wrote itself runs here: the host sends numbers and gets texts back (web/formats.js).
      const write = drawn.get(message.render)?.[message.id];
      const reply = { type: "formatted", key: message.key, part: message.part, values: message.values };
      if (typeof write !== "function") { post({ ...reply, texts: [] }); return; }
      try {
        const texts = together(() => message.values.map((value) => {
          const text = write(value);
          if (typeof text !== "string" && typeof text !== "number") throw new TypeError(`it returned ${text === null ? "null" : typeof text}, not a text`);
          return String(text).slice(0, 200);
        }));
        post({ ...reply, texts });
      } catch (error) {
        post({ ...reply, error: String(error?.message || error).slice(0, 200) });
      }
    } else if (message.type === "event") {
      const handler = (message.render === undefined ? handlers : drawn.get(message.render))?.[message.id];
      if (typeof handler !== "function") return;
      try {
        handler(...(message.args || []));
      } catch (error) {
        post({ type: "error", stage: "event", seq, message: String(error?.message || error) });
      }
    }
  });

  post({ type: "ready" });
})();
