// Host renderer: turns the serialised tree from the sandbox into real components.
// Model code never reaches this file. It only receives data: node type, props and children.
import { h, defineComponent, ref, computed, watch, onMounted, onBeforeUnmount } from "/vendor/vue.js";
import { markdown, inline } from "/assets/markdown.js";
import { Chart, Sparkline, cssColor } from "/assets/charts.js";
import { signed } from "/assets/format.js";
import { resolveFormat } from "/assets/formats.js";
import { deref } from "/assets/store.js";
import { RaceReplay } from "/assets/replay.js";
import { TrackMap } from "/assets/trackmap.js";
import { Globe } from "/assets/globe.js";
import { Timeline } from "/assets/timeline.js";

const ICONS = {
  spark: "M8 1.5l1.6 4.9L14.5 8l-4.9 1.6L8 14.5l-1.6-4.9L1.5 8l4.9-1.6L8 1.5Z",
  chevron: "M4 6l4 4 4-4",
  left: "M10 3.5 5.5 8l4.5 4.5",
  right: "M6 3.5 10.5 8 6 12.5",
  info: "M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4ZM8 7.4v3.4M8 5v.1",
  warning: "M8 5.5v3.4M8 11v.2",
  arrow: "M3 8h10M9 4l4 4-4 4",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  close: "M4 4l8 8M12 4l-8 8",
  expand: "M9.5 2.5h4v4M13.5 2.5 9.2 6.8M6.5 13.5h-4v-4M2.5 13.5l4.3-4.3",
  collapse: "M13.5 2.5 9.2 6.8M9.2 3.6v3.2h3.2M2.5 13.5l4.3-4.3M6.8 12.4V9.2H3.6",
  check: "M3 8.5l3.2 3.2L13 4.8",
  undo: "M5.8 3 2.8 6l3 3M2.8 6h6.4a3.7 3.7 0 0 1 0 7.4H6",
  redo: "M10.2 3l3 3-3 3M13.2 6H6.8a3.7 3.7 0 0 0 0 7.4H10",
  search: "M7 11.6a4.6 4.6 0 1 0 0-9.2 4.6 4.6 0 0 0 0 9.2ZM10.4 10.4l3.2 3.2",
  trash: "M2.8 4.4h10.4M6.2 4.2V2.8h3.6v1.4M4.2 4.6l.6 8.6h6.4l.6-8.6M6.8 7v3.8M9.2 7v3.8",
  pencil: "M10.6 2.6l2.8 2.8-7.8 7.8-3.3.5.5-3.3 7.8-7.8ZM9 4.2 11.8 7",
  code: "M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5",
  sun: "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6ZM8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9",
  moon: "M13.2 9.4A5.6 5.6 0 0 1 6.6 2.8a5.6 5.6 0 1 0 6.6 6.6Z",
  refresh: "M13.2 8a5.2 5.2 0 0 1-9.3 3.2M2.8 8a5.2 5.2 0 0 1 9.3-3.2M12.4 2.3v2.7H9.7M3.6 13.7V11h2.7",
  database: "M2.8 4.2C2.8 3 5.1 2 8 2s5.2 1 5.2 2.2S10.9 6.4 8 6.4 2.8 5.4 2.8 4.2ZM2.8 4.2v7.6C2.8 13 5.1 14 8 14s5.2-1 5.2-2.2V4.2M2.8 8c0 1.2 2.3 2.2 5.2 2.2s5.2-1 5.2-2.2",
  upload: "M8 10.5V2.5M4.8 5.5 8 2.3l3.2 3.2M2.5 10.5v2.3c0 .4.3.7.7.7h9.6c.4 0 .7-.3.7-.7v-2.3",
  home: "M2.5 7.2 8 2.5l5.5 4.7V13a.5.5 0 0 1-.5.5H9.8V9.6H6.2v3.9H3a.5.5 0 0 1-.5-.5V7.2Z",
  flag: "M3.5 14V2.5M3.5 3h8.5l-1.7 2.75L12 8.5H3.5",
  map: "M1.8 4.2 6 2.5l4 1.7 4.2-1.7v9.3L10 13.5l-4-1.7-4.2 1.7V4.2ZM6 2.5v9.3M10 4.2v9.3",
  globe: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8ZM1.8 8h12.4M8 1.8c1.7 1.7 2.5 3.8 2.5 6.2S9.7 12.5 8 14.2C6.3 12.5 5.5 10.4 5.5 8S6.3 3.5 8 1.8Z",
  chart: "M2.5 13.5v-4M6.2 13.5v-8M9.8 13.5V8M13.5 13.5v-11",
  table: "M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 6.5v6",
  users: "M6 7.2a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6ZM1.8 13.2c.3-2.2 2-3.6 4.2-3.6s3.9 1.4 4.2 3.6M10.6 2.9a2.3 2.3 0 0 1 0 4.2M11.8 9.8c1.3.5 2.2 1.7 2.4 3.4",
  clock: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8ZM8 4.6V8l2.3 1.5",
  trophy: "M5 2.5h6v3.8a3 3 0 0 1-6 0V2.5ZM5 3.6H2.8c0 2 .8 3.2 2.4 3.4M11 3.6h2.2c0 2-.8 3.2-2.4 3.4M8 9.3v2.4M5.6 13.5h4.8",
  layers: "M8 2.2 14 5.4 8 8.6 2 5.4 8 2.2ZM2 8.4l6 3.2 6-3.2M2 11.2l6 3.2 6-3.2",
  activity: "M1.8 8h2.7l1.8-4.8 3.2 9.6 1.9-4.8h2.8",
  calendar: "M2.5 4h11v9.5h-11zM2.5 7h11M5.3 2.3v3M10.7 2.3v3",
  zap: "M8.8 1.8 3.2 9h4l-.8 5.2L12.8 7h-4l.8-5.2Z",
  compass: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8ZM10.5 5.5 9.2 9.2 5.5 10.5l1.3-3.7 3.7-1.3Z",
  target: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8ZM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM8 7.9v.2",
  list: "M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.2M2.5 8h.2M2.5 12h.2",
  save: "M3 2.5h8l2.5 2.5v8a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5ZM5 2.5v3h5v-3M5 13.5V9.5h6v4",
  grip: "M6 4h.2M6 8h.2M6 12h.2M10 4h.2M10 8h.2M10 12h.2",
  grid: "M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5H9z",
  pin: "M6 2.5h4l-.6 4 2.1 2.2H4.5L6.6 6.5 6 2.5ZM8 8.7v4.8",
  more: "M3.5 8h.2M8 8h.2M12.5 8h.2",
  up: "M8 13V3M4 7l4-4 4 4",
  down: "M8 3v10M4 9l4 4 4-4",
};
export const icon = (name, size = 16) => h("svg", { class: "icon", width: size, height: size, viewBox: "0 0 16 16", fill: name === "spark" ? "currentColor" : "none", stroke: name === "spark" ? "none" : "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, h("path", { d: ICONS[name] || ICONS.info }));

const TONES = ["positive", "negative", "warning", "info", "neutral", "primary", "muted"];
const tone = (value, fallback = null) => (TONES.includes(value) ? value : fallback);
const scalar = (value) => (value === null || value === undefined ? "" : typeof value === "object" ? "" : String(value));
// A click on a control inside a row is for the control, not for the row.
const onControl = (event) => Boolean(event?.target?.closest?.("label, button, input, select, textarea, a"));
const fire = (ctx, handler, ...args) => { if (handler && typeof handler === "object" && "__fn" in handler) ctx.emit(handler.__fn, args); };
const gap = (value) => (Number.isFinite(Number(value)) ? { gap: `${Math.min(Math.max(Number(value), 0), 8) * 8}px` } : null);
const optionsOf = (options) => (Array.isArray(options) ? options : []).map((option) => (option && typeof option === "object" ? { value: option.value, label: scalar(option.label ?? option.value) } : { value: option, label: scalar(option) }));

export const renderChildren = (children, ctx) => (children || []).flatMap((child, index) => renderNode(child, ctx, index));

const renderNode = (node, ctx, index) => {
  if (typeof node === "string") return inline(node);
  const render = REGISTRY[node.t] || REGISTRY.Box;
  return render(node, ctx, node.k ?? `i${index}`);
};

const box = (className) => (node, ctx, key) => h("div", { key, class: className, style: gap(node.p.gap) }, renderChildren(node.c, ctx));
const text = (tag, className) => (node, ctx, key) => h(tag, { key, class: className }, renderChildren(node.c, ctx));

// A value that changes rolls to its new number, so a filter click reads as one change and not as a redraw.
const NUMBER = /^([^\d+\-−]*)([+\-−]?[\d,]*\.?\d+)(.*)$/s;
const parseValue = (text) => {
  const match = String(text).match(NUMBER);
  if (!match) return null;
  const raw = match[2].replace(/,/g, "").replace("−", "-");
  const value = Number(raw);
  return Number.isFinite(value) ? { pre: match[1], post: match[3], value, decimals: (raw.split(".")[1] || "").length, grouped: match[2].includes(","), plus: match[2].startsWith("+"), minus: match[2].includes("−") ? "−" : "-" } : null;
};
const Rolling = defineComponent({
  name: "UiRolling",
  props: { text: { type: String, default: "" } },
  setup(props) {
    const shown = ref(props.text);
    const swap = ref(0);
    let frame = 0;
    watch(() => props.text, (next, previous) => {
      cancelAnimationFrame(frame);
      const from = parseValue(previous);
      const to = parseValue(next);
      if (!from || !to || from.pre !== to.pre || from.post !== to.post) { shown.value = next; swap.value += 1; return; }
      const write = (value) => {
        const [whole, fraction] = Math.abs(value).toFixed(to.decimals).split(".");
        return `${to.pre}${value < 0 ? to.minus : to.plus ? "+" : ""}${to.grouped ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole}${fraction ? `.${fraction}` : ""}${to.post}`;
      };
      const started = performance.now();
      const step = (now) => {
        const t = Math.min((now - started) / 560, 1);
        shown.value = t < 1 ? write(from.value + (to.value - from.value) * (1 - (1 - t) ** 4)) : next;
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    onBeforeUnmount(() => cancelAnimationFrame(frame));
    return () => h("span", { class: "roll", key: swap.value }, shown.value);
  },
});

const Stat = (node, ctx, key) => {
  const p = node.p;
  const delta = typeof p.delta === "number" && Number.isFinite(p.delta) ? p.delta : null;
  const good = delta === null ? null : (p.invert ? delta <= 0 : delta >= 0);
  return h("div", { key, class: ["ui-stat", tone(p.tone) && `ui-stat--${p.tone}`] }, [
    h("div", { class: "ui-stat__label" }, scalar(p.label)),
    h("div", { class: "ui-stat__value" }, [h(Rolling, { text: scalar(p.value) }), p.suffix ? h("span", { class: "ui-stat__suffix" }, scalar(p.suffix)) : null]),
    p.spark ? Sparkline(deref(p.spark), good === false ? "negative" : "positive") : null,
    delta !== null || p.hint ? h("div", { class: "ui-stat__foot" }, [
      delta !== null ? h("span", { class: ["ui-badge", `ui-badge--${good ? "positive" : "negative"}`] }, [
        h("span", { class: ["ui-arrow", delta < 0 && "ui-arrow--down"] }), signed(delta, Math.abs(delta) < 0.1 ? 1 : 0),
      ]) : null,
      p.deltaLabel || p.hint ? h("span", { class: "ui-stat__hint" }, scalar(p.deltaLabel || p.hint)) : null,
    ]) : null,
  ]);
};

// Key numbers: any count of them, in the grid that fits the block best. The grid looks at its own
// size, so 4 numbers in a wide block stand in a row and 12 numbers in a tall block stand in 3 columns.
const StatGrid = defineComponent({
  name: "UiStatGrid",
  props: { node: Object, ctx: Object },
  setup(props) {
    const element = ref(null);
    const size = ref({ width: 600, height: 200 });
    let observer = null;
    onMounted(() => {
      observer = new ResizeObserver(([entry]) => { size.value = { width: entry.contentRect.width, height: entry.contentRect.height }; });
      observer.observe(element.value);
    });
    onBeforeUnmount(() => observer?.disconnect());
    return () => {
      const count = Math.max(props.node.c.length, 1);
      // The column count whose cells come closest to a 2:1 shape.
      let columns = 1;
      let best = Infinity;
      for (let option = 1; option <= count; option += 1) {
        const rows = Math.ceil(count / option);
        const shape = (size.value.width / option) / Math.max(size.value.height / rows, 1);
        const distance = Math.abs(Math.log(shape / 2)) + (option * rows - count) * 0.15;
        if (distance < best && size.value.width / option >= 108) { best = distance; columns = option; }
      }
      // The last stat takes the cells that the last row leaves empty, so no grey hole shows.
      const fill = columns * Math.ceil(count / columns) - count + 1;
      return h("div", { ref: element, class: "ui-statgrid", style: { "--columns": columns, "--fill": fill } }, renderChildren(props.node.c, props.ctx));
    };
  },
});
const onlyStats = (node) => node.c.length > 0 && node.c.every((child) => typeof child === "object" && child.t === "Stat");

const Card = (node, ctx, key) => h("section", { key, class: ["ui-card", tone(node.p.tone) && `ui-card--${node.p.tone}`] }, [
  node.p.title || node.p.subtitle ? h("header", { class: "ui-card__head" }, [
    node.p.title ? h("h3", { class: "ui-card__title" }, inline(scalar(node.p.title))) : null,
    node.p.subtitle ? h("p", { class: "ui-card__subtitle" }, inline(scalar(node.p.subtitle))) : null,
  ]) : null,
  h("div", { class: "ui-card__body" }, renderChildren(node.c, ctx)),
]);

const CALLOUT_ICONS = { info: "info", positive: "spark", warning: "warning", negative: "warning" };
const Callout = (node, ctx, key) => {
  const kind = ["positive", "warning", "negative"].includes(node.p.tone) ? node.p.tone : "info";
  return h("aside", { key, class: ["ui-callout", `ui-callout--${kind}`] }, [
    h("span", { class: "ui-callout__icon" }, icon(CALLOUT_ICONS[kind], 16)),
    h("div", { class: "ui-callout__body" }, [
      node.p.title ? h("div", { class: "ui-callout__title" }, inline(scalar(node.p.title))) : null,
      h("div", { class: "ui-callout__text" }, renderChildren(node.c, ctx)),
    ]),
  ]);
};

const Button = (node, ctx, key) => h("button", {
  key, type: "button", disabled: Boolean(node.p.disabled),
  class: ["ui-btn", `ui-btn--${["secondary", "flat"].includes(node.p.variant) ? node.p.variant : "primary"}`],
  onClick: () => fire(ctx, node.p.onClick),
}, renderChildren(node.c, ctx));

const Slider = (node, ctx, key) => {
  const p = node.p;
  const share = p.max > p.min ? ((p.value - p.min) / (p.max - p.min)) * 100 : 0;
  return h("label", { key, class: "ui-slider" }, [
    h("span", { class: "ui-slider__head" }, [h("span", { class: "ui-field__label" }, scalar(p.label)), h("span", { class: "ui-slider__value" }, scalar(p.display))]),
    h("input", {
      type: "range", min: p.min, max: p.max, step: p.step, value: p.value, style: { "--share": `${share}%` },
      onInput: (event) => fire(ctx, p.onChange, Number(event.target.value)),
    }),
    h("span", { class: "ui-slider__range" }, [h("span", scalar(p.minLabel)), h("span", scalar(p.maxLabel))]),
  ]);
};

const Segmented = (node, ctx, key) => h("div", { key, class: "ui-field" }, [
  node.p.label ? h("span", { class: "ui-field__label" }, scalar(node.p.label)) : null,
  h("div", { class: "ui-segmented", role: "tablist" }, optionsOf(node.p.options).map((option) => h("button", {
    type: "button", role: "tab", "aria-selected": option.value === node.p.value,
    class: ["ui-segmented__item", option.value === node.p.value && "is-selected"],
    onClick: () => fire(ctx, node.p.onChange, option.value),
  }, option.label))),
]);

const Select = (node, ctx, key) => {
  const options = optionsOf(node.p.options);
  return h("label", { key, class: "ui-field" }, [
    node.p.label ? h("span", { class: "ui-field__label" }, scalar(node.p.label)) : null,
    h("span", { class: "ui-select" }, [
      h("select", {
        value: options.findIndex((option) => option.value === node.p.value),
        onChange: (event) => fire(ctx, node.p.onChange, options[Number(event.target.value)]?.value),
      }, options.map((option, index) => h("option", { value: index, selected: option.value === node.p.value }, option.label))),
      icon("chevron", 14),
    ]),
  ]);
};

const Toggle = (node, ctx, key) => h("label", { key, class: "ui-toggle" }, [
  // The program decides if it is on. The browser flips the box by itself, also when the row then shows another record, so it is set at every drawing.
  h("input", { type: "checkbox", ref: (element) => { if (element) element.checked = Boolean(node.p.checked ?? node.p.value); }, onChange: (event) => fire(ctx, node.p.onChange, event.target.checked) }),
  h("span", { class: "ui-toggle__track" }, h("span", { class: "ui-toggle__thumb" })),
  h("span", { class: "ui-toggle__label" }, scalar(node.p.label)),
]);

const NumberInput = (node, ctx, key) => h("label", { key, class: "ui-field" }, [
  node.p.label ? h("span", { class: "ui-field__label" }, scalar(node.p.label)) : null,
  h("span", { class: "ui-input" }, [
    h("input", {
      type: "number", inputmode: "decimal", min: node.p.min, max: node.p.max, step: node.p.step, value: node.p.value,
      onInput: (event) => { if (event.target.value !== "" && Number.isFinite(Number(event.target.value))) fire(ctx, node.p.onChange, Number(event.target.value)); },
    }),
    node.p.suffix ? h("span", { class: "ui-input__suffix" }, scalar(node.p.suffix)) : null,
  ]),
]);

const Progress = (node, ctx, key) => {
  const value = Math.min(Math.max(Number(node.p.value) || 0, 0), 1);
  return h("div", { key, class: "ui-progress" }, [
    node.p.label ? h("div", { class: "ui-progress__head" }, [h("span", scalar(node.p.label)), h("span", `${Math.round(value * 100)}%`)]) : null,
    h("div", { class: "ui-progress__track" }, h("div", { class: ["ui-progress__fill", tone(node.p.tone) && `ui-progress__fill--${node.p.tone}`], style: { width: `${value * 100}%` } })),
  ]);
};

const Tabs = defineComponent({
  name: "UiTabs",
  props: { node: Object, ctx: Object },
  setup(props) {
    const active = ref(0);
    return () => {
      const tabs = props.node.c.filter((child) => typeof child === "object");
      const index = Math.min(active.value, Math.max(tabs.length - 1, 0));
      return h("div", { class: "ui-tabs" }, [
        h("div", { class: "ui-tabs__bar", role: "tablist" }, tabs.map((tab, tabIndex) => h("button", {
          type: "button", role: "tab", "aria-selected": tabIndex === index, class: ["ui-tabs__tab", tabIndex === index && "is-active"],
          onClick: () => { active.value = tabIndex; },
        }, scalar(tab.p.label ?? tab.p.title ?? `Tab ${tabIndex + 1}`)))),
        tabs[index] ? h("div", { class: "ui-col", key: index }, renderChildren(tabs[index].c, props.ctx)) : null,
      ]);
    };
  },
});

const TableView = defineComponent({
  name: "UiTable",
  props: { node: Object, ctx: Object },
  setup(props) {
    const sort = ref(null);
    const expanded = ref(false);
    const limit = computed(() => (Number(props.node.p.limit) > 0 ? Number(props.node.p.limit) : 8));
    return () => {
      const columns = props.node.p.columns || [];
      const keys = props.node.p.keys;
      const selectable = Boolean(props.node.p.onSelect && Array.isArray(keys));
      let rows = (props.node.p.rows || []).map((row, index) => Object.assign([...row], { key: keys?.[index] }));
      if (sort.value) {
        const { column, direction } = sort.value;
        rows = rows.slice().sort((left, right) => {
          const a = left[column]?.v;
          const b = right[column]?.v;
          if (a === null || a === undefined) return 1;
          if (b === null || b === undefined) return -1;
          return direction * (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en"));
        });
      }
      const maxima = columns.map((column, index) => (column.bar ? Math.max(...rows.map((row) => Math.abs(Number(row[index]?.v) || 0)), 0) : 0));
      const visible = expanded.value ? rows : rows.slice(0, limit.value);
      const toggle = (index) => {
        sort.value = sort.value?.column === index ? (sort.value.direction === -1 ? { column: index, direction: 1 } : null) : { column: index, direction: -1 };
      };
      return h("div", { class: "ui-table-wrap" }, [
        h("table", { class: "ui-table" }, [
          h("thead", h("tr", columns.map((column, index) => h("th", {
            class: [column.align === "right" && "is-right", sort.value?.column === index && "is-sorted"], style: column.width ? { width: scalar(column.width) } : null,
          }, h("button", { type: "button", class: "ui-table__sort", onClick: () => toggle(index) }, [
            scalar(column.label), sort.value?.column === index ? h("span", { class: ["ui-arrow", sort.value.direction === -1 && "ui-arrow--down"] }) : null,
          ]))))),
          h("tbody", visible.map((row, rowIndex) => h("tr", {
            key: rowIndex, class: [selectable && "is-selectable", selectable && row.key !== undefined && String(row.key) === String(props.node.p.selected) && "is-selected"],
            onClick: selectable ? (event) => onControl(event) || fire(props.ctx, props.node.p.onSelect, String(row.key) === String(props.node.p.selected) ? null : row.key) : undefined,
          }, row.map((cell, index) => (columns[index]?.spark
            ? h("td", { class: "ui-table__sparkcell" }, h("span", { class: "ui-table__spark" }, Sparkline(cell.s)))
            : columns[index]?.bar && maxima[index]
            ? h("td", h("span", { class: "ui-table__barcell" }, [
              h("span", { class: "ui-table__track" }, h("span", { class: "ui-table__bar", style: { width: `${(Math.abs(Number(cell.v) || 0) / maxima[index]) * 100}%` } })),
              h("span", { class: "ui-table__barvalue" }, renderChildren(cell.c, props.ctx)),
            ]))
            : h("td", { class: columns[index]?.align === "right" && "is-right" }, h("span", { class: "ui-table__cell" }, [cell.color ? h("span", { class: "ui-table__chip", style: { background: /^[0-9a-f]{6}$/i.test(cell.color) ? `#${cell.color}` : cell.color } }) : null, ...renderChildren(cell.c, props.ctx)]))))))),
        ]),
        rows.length > limit.value ? h("button", { type: "button", class: "ui-link", onClick: () => { expanded.value = !expanded.value; } },
          expanded.value ? "Show less" : `Show all ${rows.length}`) : null,
        rows.length === 0 ? h("div", { class: "ui-empty" }, "No rows") : null,
      ]);
    };
  },
});

// The current cross-filter. The shell shows it in the top bar; inside the canvas it draws nothing.
const Selection = () => null;
// The board title and the actions of a block also belong to the shell.
const Board = () => null;
const Actions = () => null;
const Compose = () => null;

// Suggested edits are shown by the shell in the edit bar, not inside the page.
const Suggestions = () => null;

// Leaderboard: a ranked list with a bar behind each value. It reads better than a table in a narrow block.
const Leaderboard = (node, ctx, key) => {
  const p = node.p;
  const rows = (Array.isArray(deref(p.data)) ? deref(p.data) : []).filter((row) => row && typeof row === "object");
  const labelKey = p.label || Object.keys(rows[0] || {}).find((name) => typeof rows[0][name] === "string");
  const valueKey = p.value || Object.keys(rows[0] || {}).find((name) => typeof rows[0][name] === "number");
  const selectKey = p.selectKey || labelKey;
  const shown = rows.slice(0, Math.min(Math.max(Number(p.limit) || 10, 1), 50));
  const format = resolveFormat(p.format, false, shown.map((row) => row[valueKey]));
  const subFormat = resolveFormat(p.subFormat, false, p.sub ? shown.map((row) => row[p.sub]) : null);
  const top = Math.max(...shown.map((row) => Math.abs(Number(row[valueKey]) || 0)), 1e-9);
  const selectable = Boolean(p.onSelect);
  return h("ol", { key, class: ["ui-leader", p.spark && "ui-leader--spark"] }, shown.map((row, index) => {
    const id = row[selectKey];
    const picked = p.selected !== undefined && p.selected !== null && String(p.selected) === String(id);
    return h("li", { key: String(id ?? index), class: ["ui-leader__row", selectable && "is-selectable", picked && "is-selected", p.selected !== undefined && p.selected !== null && !picked && "is-dim"], onClick: selectable ? () => fire(ctx, p.onSelect, picked ? null : id) : undefined }, [
      h("span", { class: "ui-leader__bar", style: { width: `${(Math.abs(Number(row[valueKey]) || 0) / top) * 100}%`, background: p.color && typeof row[p.color] === "string" ? cssColor(row[p.color], null) : null } }),
      h("span", { class: "ui-leader__rank" }, index + 1),
      h("span", { class: "ui-leader__text" }, [h("span", { class: "ui-leader__label" }, scalar(row[labelKey])), p.sub && row[p.sub] !== undefined && row[p.sub] !== null ? h("span", { class: "ui-leader__sub" }, typeof row[p.sub] === "number" ? subFormat(row[p.sub]) : scalar(row[p.sub])) : null]),
      p.spark ? h("span", { class: "ui-leader__spark" }, Sparkline(deref(row[p.spark]))) : null,
      h("span", { class: "ui-leader__value" }, format(row[valueKey])),
    ]);
  }));
};

// Feed: the latest events as a list, each with a title, a line of detail, and a value or a badge.
const Feed = (node, ctx, key) => {
  const p = node.p;
  const rows = (Array.isArray(deref(p.data)) ? deref(p.data) : []).filter((row) => row && typeof row === "object").slice(0, Math.min(Math.max(Number(p.limit) || 8, 1), 40));
  const format = resolveFormat(p.format, false, p.value ? rows.map((row) => row[p.value]) : null);
  return h("ul", { key, class: "ui-feed" }, rows.map((row, index) => h("li", { key: index, class: "ui-feed__row" }, [
    h("span", { class: "ui-feed__dot", style: p.color && typeof row[p.color] === "string" ? { background: cssColor(row[p.color], null) } : null }),
    h("span", { class: "ui-feed__text" }, [h("span", { class: "ui-feed__title" }, scalar(row[p.title])), p.meta ? h("span", { class: "ui-feed__meta" }, scalar(row[p.meta])) : null]),
    p.badge && row[p.badge] !== undefined && row[p.badge] !== null ? h("span", { class: "ui-badge" }, scalar(row[p.badge])) : null,
    p.value ? h("span", { class: "ui-feed__value" }, typeof row[p.value] === "number" ? format(row[p.value]) : scalar(row[p.value])) : null,
  ])));
};

// Ring: one share of a whole (a rate, a goal) as a ring with the number in the middle.
const Ring = (node, ctx, key) => {
  const p = node.p;
  const share = Math.min(Math.max(Number(p.value) || 0, 0), 1);
  const length = 2 * Math.PI * 42;
  return h("div", { key, class: ["ui-ring", tone(p.tone) && `ui-ring--${p.tone}`] }, [
    h("svg", { viewBox: "0 0 100 100", class: "ui-ring__svg", "aria-hidden": "true" }, [
      h("circle", { cx: 50, cy: 50, r: 42, class: "ui-ring__track" }),
      h("circle", { cx: 50, cy: 50, r: 42, class: "ui-ring__fill", "stroke-dasharray": `${length * share} ${length}`, transform: "rotate(-90 50 50)" }),
    ]),
    h("div", { class: "ui-ring__text" }, [h("div", { class: "ui-ring__value" }, h(Rolling, { text: scalar(p.display ?? `${Math.round(share * 100)}%`) })), p.label ? h("div", { class: "ui-ring__label" }, scalar(p.label)) : null]),
  ]);
};

const component = (type) => (node, ctx, key) => h(type, { key, node, ctx });
const chart = (kind) => (node, ctx, key) => h(Chart, { key, kind, spec: node.p, ctx });

const REGISTRY = {
  Box: box("ui-col"),
  Col: box("ui-col"),
  Row: (node, ctx, key) => (onlyStats(node) ? h(StatGrid, { key, node, ctx }) : box("ui-row")(node, ctx, key)),
  Inline: box("ui-inline"),
  Grid: (node, ctx, key) => onlyStats(node) ? h(StatGrid, { key, node, ctx }) : h("div", { key, class: "ui-grid", style: { "--cols": Math.min(Math.max(Number(node.p.cols) || 3, 1), 6), ...gap(node.p.gap) } }, renderChildren(node.c, ctx)),
  Card,
  Callout,
  Stat,
  Text: (node, ctx, key) => h("p", { key, class: ["ui-text", ["sm", "lg"].includes(node.p.size) && `ui-text--${node.p.size}`, tone(node.p.tone) && `ui-tone--${node.p.tone}`, node.p.weight === "bold" && "ui-text--bold"] }, renderChildren(node.c, ctx)),
  Strong: text("strong", null),
  Em: text("em", null),
  Muted: text("p", "ui-text ui-text--sm ui-tone--muted"),
  Heading: (node, ctx, key) => h(`h${Math.min(Math.max(Number(node.p.level) || 3, 2), 4)}`, { key, class: `md-h md-h${Math.min(Math.max(Number(node.p.level) || 3, 2), 4)}` }, renderChildren(node.c, ctx)),
  Break: (node, ctx, key) => h("br", { key }),
  Divider: (node, ctx, key) => h("hr", { key, class: "ui-divider" }),
  Spacer: (node, ctx, key) => h("div", { key, class: "ui-spacer" }),
  Badge: (node, ctx, key) => h("span", { key, class: ["ui-badge", `ui-badge--${tone(node.p.tone, "neutral")}`] }, renderChildren(node.c, ctx)),
  List: (node, ctx, key) => h(node.p.ordered ? "ol" : "ul", { key, class: "md-list" }, renderChildren(node.c, ctx)),
  Item: text("li", null),
  Button,
  SliderView: Slider,
  Segmented,
  Select,
  Toggle,
  NumberInput,
  Progress,
  Tabs: component(Tabs),
  Tab: box("ui-col"),
  TableView: component(TableView),
  Cell: (node, ctx, key) => h("section", { key, class: ["cell", node.p.live === 2 && "is-writing", node.p.live === 1 && "is-touched"], "data-cell": node.p.name }, [...renderChildren(node.c, ctx), ctx.tools ? ctx.tools(node.p.name) : null]),
  RaceReplay: component(RaceReplay),
  TrackMap: component(TrackMap),
  Globe: component(Globe),
  Map: component(Globe),
  Scatter: chart("Scatter"),
  Timeline,
  Suggestions,
  Selection,
  Board,
  Actions,
  Compose,
  BarChart: chart("BarChart"),
  LineChart: chart("LineChart"),
  Donut: chart("Donut"),
  Heatmap: chart("Heatmap"),
  Histogram: chart("Histogram"),
  Calendar: chart("Calendar"),
  Treemap: chart("Treemap"),
  Sankey: chart("Sankey"),
  Funnel: chart("Funnel"),
  AreaChart: (node, ctx, key) => h(Chart, { key, kind: "LineChart", spec: { ...node.p, area: true, stacked: node.p.stacked !== false && Boolean(node.p.by || node.p.series) }, ctx }),
  Leaderboard,
  Feed,
  Ring,
  Sparkline: (node, ctx, key) => h("div", { key, class: "ui-spark-wrap" }, Sparkline(deref(node.p.values ?? node.p.data))),
  Markdown: (node, ctx, key) => h("div", { key, class: "ui-md" }, markdown(scalar(node.p.text))),
};
