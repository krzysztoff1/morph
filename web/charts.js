// Chart primitives on ECharts. One component renders every kind, so when the model changes a chart
// from one kind to another the same instance morphs instead of being replaced.
import { h, defineComponent, onMounted, onBeforeUnmount, ref, watch } from "/vendor/vue.js";
import * as echarts from "/vendor/echarts.js";
import { categoryFormatter, num, timeAxis, fillPeriods, partialPeriods, countLike, compact } from "/assets/format.js";
import { HOVER, formatsVersion, resolveFormat } from "/assets/formats.js";
import { deref } from "/assets/store.js";
import { theme, colors, tune, flip } from "/assets/theme.js";

// The palette follows the theme: index it at draw time.
export const PALETTE = new Proxy([], { get: (_, key) => (key === "length" ? colors().palette.length : colors().palette[key]) });
const MONO = "Geist, -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const SANS = "Geist, -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const axisLabel = () => ({ color: colors().ink3, fontSize: 11, fontFamily: MONO });
const splitLine = () => ({ lineStyle: { color: colors().grid } });
const tooltip = () => ({
  backgroundColor: colors().tooltipBg, borderColor: colors().tooltipLine, borderWidth: 1, borderRadius: 8, padding: [8, 10], confine: true,
  textStyle: { color: colors().tooltipInk, fontSize: 12, fontFamily: SANS }, extraCssText: `backdrop-filter:blur(8px);box-shadow:${colors().tooltipShadow};`,
});
const MORPH = { enabled: true, divideShape: "clone" };
// The first and last day of the data on the board (the host sets a getter), so a partial first or last week shows.
let spanOf = () => null;
export const setDataSpan = (getter) => { spanOf = typeof getter === "function" ? getter : () => getter; };
const ANIMATION = { animationDuration: 700, animationDurationUpdate: 600, animationEasing: "cubicOut", animationEasingUpdate: "cubicInOut" };

export const cssColor = (value, fallback) => {
  if (typeof value !== "string" || !value) return fallback;
  if (/^[0-9a-f]{6}$/i.test(value)) return tune(`#${value}`);
  return /^#[0-9a-f]{3,8}$/i.test(value) ? tune(value) : /^(rgb|hsl)a?\(/.test(value) ? value : fallback;
};
const fade = (color, alpha) => {
  const hex = cssColor(color, "#888888");
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  return `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`;
};
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
// Halftone: a bar is a light tint with a grid of dots in its colour, so its edge stays exact and the texture is Morph's own.
// The pattern is drawn at double size for sharp screens. Without a page (tests) the plain colour is used.
const CELL = 6;
const halftones = new Map();
export const halftone = (color, { tint = 0.5, dot = 0.43 } = {}) => {
  if (typeof document === "undefined" || typeof color !== "string") return color;
  const key = `${color}|${tint}|${dot}`;
  if (!halftones.has(key)) {
    if (halftones.size > 400) halftones.clear();
    const image = document.createElement("canvas"), size = CELL * 2;
    image.width = image.height = size;
    const paper = image.getContext?.("2d");
    if (!paper) return color;
    paper.fillStyle = color;
    paper.globalAlpha = tint; paper.fillRect(0, 0, size, size);
    paper.globalAlpha = 1; paper.beginPath(); paper.arc(size / 2, size / 2, size * dot, 0, Math.PI * 2); paper.fill();
    halftones.set(key, { image, repeat: "repeat", scaleX: 0.5, scaleY: 0.5, solid: color });
  }
  return halftones.get(key);
};
const rowsOf = (props) => {
  const data = deref(props.data);
  return Array.isArray(data) ? data.filter((row) => row && typeof row === "object") : [];
};
const firstKey = (rows, test, skip = []) => Object.keys(rows[0] || {}).find((key) => !skip.includes(key) && test(rows[0][key]));
const listOf = (value) => (Array.isArray(value) ? value.map(String) : value === undefined || value === null ? [] : [String(value)]);

// Series come from `series`/`y` (one per column) or from `by` (one per distinct value of a column).
// A chart stays readable only with a few series. With more than 12, the leaders (and the selected ones)
// keep their colour; the others become thin grey context lines, or one "Other" series in a bar chart.
const MAX_SERIES = 12;
const KEEP_SERIES = 8;
const MAX_GHOSTS = 90;
const seriesOf = (props, rows, xKey, categories, rest = "ghost") => {
  const highlight = listOf(props.highlight ?? props.selected);
  if (props.by) {
    const yKey = Array.isArray(props.y) ? props.y[0] : props.y || firstKey(rows, (value) => typeof value === "number", [xKey, props.by]);
    const groups = new Map();
    for (const row of rows) {
      const name = String(row[props.by]);
      if (!groups.has(name)) groups.set(name, { rows: new Map(), color: props.color ? row[props.color] : undefined });
      groups.get(name).rows.set(row[xKey], row[yKey]);
    }
    let entries = [...groups].map(([name, group]) => ({ name, color: group.color, values: categories.map((x) => group.rows.get(x) ?? null) }));
    let others = [];
    if (entries.length > MAX_SERIES) {
      const score = (entry) => (rest === "sum" ? entry.values.reduce((sum, value) => sum + (Number(value) || 0), 0) : [...entry.values].reverse().find((value) => typeof value === "number") ?? -Infinity);
      const ranked = [...entries].sort((a, b) => (props.inverse ? score(a) - score(b) : score(b) - score(a)));
      const keep = new Set([...ranked.slice(0, KEEP_SERIES).map((entry) => entry.name), ...highlight]);
      others = entries.filter((entry) => !keep.has(entry.name));
      entries = entries.filter((entry) => keep.has(entry.name));
    }
    const series = entries.map((entry, index) => {
      const base = cssColor(props.colors?.[entry.name] ?? entry.color, PALETTE[index % PALETTE.length]);
      const dimmed = highlight.length > 0 && !highlight.includes(entry.name);
      return { id: entry.name, label: entry.name, color: dimmed ? fade(base, 0.22) : base, dimmed, values: entry.values };
    });
    if (others.length && rest === "sum") series.push({ id: "__other", label: `${others.length} more`, color: colors().faint, other: true, values: categories.map((_, position) => others.reduce((sum, entry) => sum + (Number(entry.values[position]) || 0), 0)) });
    else if (others.length) {
      const step = Math.ceil(others.length / MAX_GHOSTS);
      others.filter((_, index) => index % step === 0).forEach((entry) => series.push({ id: entry.name, label: entry.name, color: colors().faint, ghost: true, values: entry.values }));
      series.hidden = others.length;
    }
    return series;
  }
  const list = Array.isArray(props.series) && props.series.length
    ? props.series.map((item) => (typeof item === "string" ? { key: item, label: item } : { key: item.key, label: item.label ?? item.key, color: item.color }))
    : (Array.isArray(props.y) ? props.y : [props.y || firstKey(rows, (value) => typeof value === "number", [xKey])]).filter(Boolean).map((key) => ({ key, label: key }));
  return list.map((item, index) => ({ id: item.key, label: item.label, color: cssColor(item.color, PALETTE[index % PALETTE.length]), values: rows.map((row) => row[item.key]) }));
};
// The dot next to a name in a tooltip: a bar's texture is an image, so its plain colour stands in.
const marker = (color) => `<span style="display:inline-block;width:8px;height:8px;margin-right:7px;border-radius:50%;background:${flip(color?.solid ?? (typeof color === "string" ? color : "currentColor"))}"></span>`;
const axisTooltip = (format, labelOf, single, skip) => (items) => {
  items = skip ? items.filter((item) => !skip.has(item.seriesName)) : items;
  // The dashed tail of a line repeats a point of the line itself: one row per name.
  items = items.filter((item) => !String(item.seriesId).endsWith("·tail") || !items.some((other) => other !== item && other.seriesName === item.seriesName && typeof (Array.isArray(other.value) ? other.value[1] : other.value) === "number"));
  if (!items.length) return "";
  const title = `<div style="color:${colors().tooltipInk2};margin-bottom:6px;font-family:${MONO};font-size:11px">${escapeHtml(labelOf(items[0].axisValue))}</div>`;
  const valueOf = (item) => (Array.isArray(item.value) ? item.value[1] : item.value);
  const lines = items.filter((item) => item.seriesId !== undefined && valueOf(item) !== null && valueOf(item) !== undefined && valueOf(item) !== "-").slice(0, 14).map((item) => {
    const name = single ? "" : `<span style="color:${colors().tooltipInk2}">${marker(item.color)}${escapeHtml(item.seriesName)}</span>&nbsp;&nbsp;`;
    return `<div style="display:flex;justify-content:space-between;gap:16px">${name}<b style="font-family:${MONO};font-weight:500">${escapeHtml(format(valueOf(item)))}</b></div>`;
  });
  return title + lines.join("");
};
const categoriesOf = (rows, xKey, grouped) => {
  const values = grouped ? [...new Set(rows.map((row) => row[xKey]))] : rows.map((row) => row[xKey]);
  if (grouped && values.every((value) => typeof value === "number")) values.sort((a, b) => a - b);
  return values;
};

// Too many bars are noise: named categories are cut to the largest ones, in their own order.
const topRows = (rows, xKey, yKey, limit) => {
  if (rows.length <= limit || rows.some((row) => typeof row[xKey] !== "string" || /^\d{4}(-\d{2})?(-\d{2})?/.test(row[xKey]))) return { rows, cut: 0 };
  const keep = new Set([...rows].sort((a, b) => Math.abs(Number(b[yKey]) || 0) - Math.abs(Number(a[yKey]) || 0)).slice(0, limit));
  return { rows: rows.filter((row) => keep.has(row)), cut: rows.length - limit };
};

// The net of each stack, which the tooltip of a diverging bar chart shows.
const netsOf = (props, series) => (props.stacked && series.length > 1 ? series[0].values.map((_, position) => series.reduce((total, item) => total + (Number(item.values[position]) || 0), 0)) : []);

const barOption = (props) => {
  const all = rowsOf(props);
  const xKey = props.x || firstKey(all, (value) => typeof value === "string") || Object.keys(all[0] || {})[0];
  const horizontal = Boolean(props.horizontal);
  const firstY = Array.isArray(props.y) ? props.y[0] : props.y || props.series?.[0]?.key || props.series?.[0] || firstKey(all, (value) => typeof value === "number", [xKey]);
  const { rows, cut } = props.by ? { rows: all, cut: 0 } : topRows(all, xKey, firstY, horizontal ? 10 : 24);
  const categories = categoriesOf(rows, xKey, Boolean(props.by));
  const series = seriesOf(props, rows, xKey, categories, "sum");
  const label = categoryFormatter(categories);
  const format = resolveFormat(props.format, false, [...series.flatMap((item) => item.values), ...netsOf(props, series)]);
  const single = series.length === 1;
  const highlight = listOf(props.highlight ?? props.selected);
  const category = {
    type: "category", data: categories, inverse: horizontal, axisLine: { show: false }, axisTick: { show: false },
    axisLabel: { ...axisLabel(), fontFamily: horizontal ? SANS : MONO, fontSize: horizontal ? 12 : 11, color: horizontal ? colors().ink2 : colors().ink3, formatter: label, interval: horizontal ? 0 : "auto", hideOverlap: true, width: horizontal ? 170 : undefined, overflow: "truncate" },
  };
  const value = { type: "value", axisLabel: { ...axisLabel(), formatter: resolveFormat(props.format, true), hideOverlap: true }, splitLine: splitLine(), splitNumber: 3, scale: Boolean(props.scale) };
  const radius = horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0];
  // A negative bar grows the other way, so its rounded end is the other end. Stacked bars stack each sign on
  // its own side of the axis (a refund below, spending above), and the tooltip adds the net.
  const flipped = horizontal ? [3, 0, 0, 3] : [0, 0, 3, 3];
  // A first or last period that the data covers only in part (or one the program marks) is drawn faded and hatched.
  const partial = markedPartial(props, rows, xKey, partialPeriods(timeAxis(categories.map(String)), spanOf()));
  const diverging = Boolean(props.stacked) && series.some((item) => item.values.some((value) => Number(value) < 0));
  const tip = axisTooltip(format, label, single);
  return {
    height: props.height || (horizontal ? Math.max(180, categories.length * 30 + 36) : 280),
    legend: single ? (cut ? [{ label: `Largest ${rows.length} of ${rows.length + cut}`, color: "transparent" }] : []) : series.map((item) => ({ label: item.label, color: item.color })),
    select: (params) => (props.by && props.select !== "x" ? (params.seriesId === "__other" ? null : params.seriesName) : categories[params.dataIndex]),
    option: {
      ...ANIMATION,
      // ECharts draws a decal (the hatch of a partial bar) only with its aria decals on; every other bar has none.
      aria: partial.size ? { enabled: true, decal: { show: true } } : undefined,
      tooltip: { ...tooltip(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: colors().grid } }, formatter: partialNote(diverging ? (items) => `${tip(items)}<div style="display:flex;justify-content:space-between;gap:16px;margin-top:4px;border-top:1px solid ${colors().grid};padding-top:4px"><span style="color:${colors().tooltipInk2}">Net</span><b style="font-family:${MONO};font-weight:500">${escapeHtml(format(items.reduce((total, item) => total + (Number(item.value) || 0), 0)))}</b></div>` : tip, partial) },
      grid: { left: 4, right: horizontal ? 64 : 12, top: 14, bottom: 4, containLabel: true },
      xAxis: horizontal ? value : category,
      yAxis: horizontal ? category : value,
      series: series.map((item, index) => ({
        id: item.id, name: item.label, type: "bar", stack: props.stacked ? "total" : undefined, stackStrategy: "samesign", barMaxWidth: horizontal ? 18 : 36, universalTransition: MORPH,
        label: horizontal && single ? { show: true, position: "right", color: colors().ink2, fontSize: 11, fontFamily: MONO, formatter: (entry) => format(entry.value) } : undefined,
        data: item.values.map((entry, position) => {
          const row = rows[position];
          const own = single && props.color && !props.by ? cssColor(row?.[props.color], null) : null;
          const dimmed = single && highlight.length > 0 && !highlight.includes(String(categories[position]));
          const color = own || item.color;
          return { value: entry, groupId: String(categories[position]), itemStyle: { ...(partial.has(String(categories[position])) ? partialBar(color) : partial.size ? { decal: { symbol: "none" } } : {}), color: dimmed ? halftone(color, { tint: 0.24, dot: 0.27 }) : halftone(color), borderRadius: diverging || (props.stacked && index < series.length - 1) ? 0 : Number(entry) < 0 ? flipped : radius } };
        }),
      })),
    },
  };
};

const lineOption = (props) => {
  const all = rowsOf(props);
  const xKey = props.x || Object.keys(all[0] || {})[0];
  // Dates go in date order, so the union of the series' dates is an increasing axis.
  const dated = all.length > 2 && all.every((row) => typeof row[xKey] === "string" && /^\d{4}-\d{2}/.test(row[xKey]));
  const rows = dated ? [...all].sort((a, b) => (a[xKey] < b[xKey] ? -1 : a[xKey] > b[xKey] ? 1 : 0)) : all;
  const given = categoriesOf(rows, xKey, Boolean(props.by));
  const found = seriesOf(props, rows, xKey, given);
  // On a regular date axis, a period with no row is a 0 for a count and a gap for anything else. With `by`,
  // all series share one decision, so a period that one series lacks reads the same as in the others.
  const periods = timeAxis(given);
  const categories = periods ? periods.keys : given;
  const yKey = Array.isArray(props.y) ? props.y[0] : props.y || firstKey(rows, (value) => typeof value === "number", [xKey, props.by]);
  const shared = props.by ? countLike(found.flatMap((item) => item.values), yKey) : null;
  const series = periods ? Object.assign(found.map((item) => ({ ...item, values: fillPeriods(given, periods.keys, item.values, shared ?? (countLike(item.values, item.id) || countLike(item.values, item.label))) })), { hidden: found.hidden }) : found;
  const partial = markedPartial(props, rows, xKey, partialPeriods(periods, spanOf()));
  const label = categoryFormatter(categories);
  const format = resolveFormat(props.format, false, series.flatMap((item) => item.values));
  const single = series.length === 1;
  const named = series.filter((item) => !item.ghost);
  const marks = (Array.isArray(props.marks) ? props.marks : []).filter((mark) => mark && mark.x !== undefined);
  const bands = (Array.isArray(props.bands) ? props.bands : []).filter((band) => band && band.from !== undefined);
  const dense = categories.length > 40;
  // With many lines, only the leaders (by their last value) and the highlighted ones get an end label.
  const lastOf = (item) => { for (let index = item.values.length - 1; index >= 0; index -= 1) if (typeof item.values[index] === "number") return item.values[index]; return -Infinity; };
  const leaders = new Set([...named].sort((a, b) => (props.inverse ? lastOf(a) - lastOf(b) : lastOf(b) - lastOf(a))).slice(0, 8).map((item) => item.id));
  const marked = listOf(props.highlight ?? props.selected);
  // A long numeric x (distance, time) gets a true number axis, so the ticks are round and evenly spaced.
  const linear = dense && categories.every((value) => typeof value === "number");
  const xAxis = linear
    ? { type: "value", min: categories[0], max: categories[categories.length - 1], axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { ...axisLabel(), formatter: !props.formatX && categories.every((value) => Number.isInteger(value) && value >= 1800 && value <= 2200) ? String : resolveFormat(props.formatX, true), hideOverlap: true } }
    : { type: "category", data: categories, boundaryGap: false, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { ...axisLabel(), formatter: label, hideOverlap: true } };
  // A first or last period that is not complete must not read as a rise or a fall: the line to it is dashed and pale.
  const ends = props.stacked || linear ? [] : [0, categories.length - 1].filter((at) => categories.length > 2 && partial.has(categories[at]));
  const cut = (item) => (item.ghost ? item.values : item.values.map((value, at) => (ends.includes(at) ? null : value)));
  const tails = ends.length ? series.filter((item) => !item.ghost).map((item) => ({
    id: `${item.id}·tail`, name: item.label, type: "line", showSymbol: false, connectNulls: false, z: 2, animation: false, emphasis: { disabled: true },
    data: item.values.map((value, at) => (ends.some((end) => at === end || at === end + (end === 0 ? 1 : -1)) ? value : null)),
    lineStyle: { width: 1.75, type: [4, 4], color: item.color, opacity: 0.6 }, itemStyle: { color: item.color },
  })) : [];
  const mark = (value) => (linear ? Number(value) : String(nearestCategory(categories, value)));
  return {
    height: props.height || 300,
    legend: single || named.length > 12 ? [] : [...named.map((item) => ({ label: item.label, color: item.color })), ...(series.hidden ? [{ label: `${series.hidden} more`, color: colors().faint }] : [])],
    select: (params) => (props.by ? params.seriesName : categories[params.dataIndex]),
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), trigger: "axis", order: props.inverse ? "valueAsc" : "valueDesc", axisPointer: { type: "line", lineStyle: { color: colors().lineStrong } }, formatter: partialNote(axisTooltip(format, label, single, new Set(series.filter((item) => item.ghost).map((item) => item.label))), partial) },
      grid: { left: 4, right: named.length > 4 ? Math.min(Math.max(...named.map((item) => String(item.label).length), 3) * 6.6 + 14, 120) : 16, top: marks.length ? 28 : 14, bottom: 4, containLabel: true },
      xAxis,
      yAxis: { type: "value", inverse: Boolean(props.inverse), min: props.inverse ? 1 : undefined, axisLabel: { ...axisLabel(), formatter: resolveFormat(props.format, true), hideOverlap: true }, splitLine: splitLine(), splitNumber: 4, scale: props.scale !== false },
      series: [...series.map((item, index) => ({
        id: item.id, name: item.label, type: "line", data: linear ? item.values.map((value, position) => [categories[position], value]).filter((pair) => pair[1] !== null && pair[1] !== undefined) : cut(item), showSymbol: !dense && categories.length <= 16, symbolSize: 6, connectNulls: !periods,
        smooth: props.smooth ? 0.3 : false, step: props.step ? "end" : false, universalTransition: MORPH, triggerLineEvent: true, labelLayout: { moveOverlap: "shiftY" }, stack: props.stacked && !item.ghost ? "total" : undefined, z: item.ghost ? 0 : item.dimmed ? 1 : 3,
        silent: Boolean(item.ghost), tooltip: item.ghost ? { show: false } : undefined, emphasis: item.ghost ? { disabled: true } : undefined,
        lineStyle: { width: item.ghost ? 0.8 : item.dimmed ? 1.25 : single ? 2.5 : 2, color: item.color, opacity: item.ghost ? 0.55 : 1 }, itemStyle: { color: item.color },
        endLabel: named.length > 4 ? { show: !item.ghost && (marked.length ? marked.includes(item.id) : leaders.has(item.id)), formatter: item.label, color: item.color, fontFamily: MONO, fontSize: 11, fontWeight: 600, distance: 6 } : undefined,
        areaStyle: props.stacked && !item.ghost ? { color: halftone(item.color, { tint: 0.22, dot: 0.34 }), opacity: 0.9 } : props.area || (single && props.area !== false && !props.inverse) ? { color: halftone(item.color, { tint: 0, dot: 0.13 }), opacity: 0.75 } : undefined,
        markLine: index === 0 && marks.length ? {
          symbol: "none", silent: true, lineStyle: { color: colors().ink3, type: "dashed", width: 1 },
          label: { color: colors().ink2, fontSize: 11, fontFamily: SANS, formatter: (mark) => mark.name },
          data: marks.map((item) => ({ xAxis: mark(item.x), name: String(item.label ?? "") })),
        } : undefined,
        // A partial first or last period gets a hollow point; the tooltip says why.
        markPoint: partial.size && !item.ghost ? {
          silent: true, symbol: "circle", symbolSize: 7, animation: false, label: { show: false },
          itemStyle: { color: colors().surface, borderColor: item.color, borderWidth: 1.5 },
          data: categories.map((category, position) => [category, item.values[position]]).filter(([category, value]) => partial.has(category) && typeof value === "number").map(([category, value]) => ({ coord: [String(category), stackedAt(series, index, categories.indexOf(category), props.stacked) ?? value] })),
        } : undefined,
        markArea: index === 0 && bands.length ? {
          silent: true, itemStyle: { color: fade(colors().warning, 0.1) }, label: { color: colors().warning, fontSize: 10, fontFamily: MONO, position: "insideTop" },
          data: bands.map((band) => [{ xAxis: mark(band.from), name: String(band.label ?? "") }, { xAxis: mark(band.to ?? band.from) }]),
        } : undefined,
      })), ...tails],
    },
  };
};

// Periods the program marks as partial itself: `partial="is_partial"` (a column that is true on those rows) or
// `partial={["2026-09-01"]}` (the x values). They join the first and last period the host finds by itself.
const markedPartial = (props, rows, xKey, found) => {
  const marked = new Map(found);
  const given = Array.isArray(props.partial) ? props.partial.map(String) : typeof props.partial === "string" ? rows.filter((row) => Boolean(row[props.partial])).map((row) => String(row[xKey])) : [];
  for (const value of given) if (!marked.has(value)) marked.set(value, "Partial period: it does not hold every day");
  return marked;
};
// A partial period's bar: faded and hatched, so it does not read as a drop.
const partialBar = (color) => ({ opacity: 0.55, decal: { symbol: "rect", symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: -Math.PI / 4, color: "rgba(255,255,255,0.55)" } });

const partialNote = (formatter, partial) => (items) => {
  const text = formatter(items);
  const note = items.length ? partial.get(items[0].axisValue) : null;
  return text && note ? `${text}<div style="color:${colors().tooltipInk2};margin-top:6px;font-size:11px">${escapeHtml(note)}</div>` : text;
};
// The top of a stacked series at one position, so the hollow point sits on its line.
const stackedAt = (series, index, position, stacked) => {
  if (!stacked) return null;
  return series.slice(0, index + 1).filter((item) => !item.ghost).reduce((sum, item) => sum + (Number(item.values[position]) || 0), 0);
};
const nearestCategory = (categories, target) => {
  if (categories.includes(target)) return target;
  const numeric = categories.every((value) => typeof value === "number");
  const later = categories.find((value) => (numeric ? value >= Number(target) : String(value) >= String(target)));
  return later ?? categories[categories.length - 1];
};

// 0.001, 1, 1,000: a power of ten says itself, whatever the format of the values.
const powerLabel = (value) => (value >= 1 ? compact(value) : String(Number(value.toPrecision(1))));
// The median of y along x: the rows in x order, cut in groups of equal width. A group with few rows says nothing.
export const medianLine = (rows, x, y, groups = 28) => {
  const values = rows.filter((row) => typeof row[x] === "number" && typeof row[y] === "number");
  if (!values.length) return [];
  const low = values.reduce((least, row) => Math.min(least, row[x]), Infinity), high = values.reduce((most, row) => Math.max(most, row[x]), -Infinity);
  const boxes = Array.from({ length: groups }, () => []);
  for (const row of values) boxes[Math.min(Math.floor(((row[x] - low) / Math.max(high - low, 1e-9)) * groups), groups - 1)].push(row[y]);
  return boxes.flatMap((box, index) => (box.length < 8 ? [] : [[low + ((index + 0.5) * (high - low)) / groups, box.sort((a, b) => a - b)[box.length >> 1]]]));
};

// Thousands of points in one drawing per series, and on top a few points with their names: the picked ones, else the extremes.
const cloudSeries = (series, { rows, xKey, yKey, labelKey, picked, named, whole, aside }) => {
  const size = Math.min(Math.max(330 / Math.sqrt(rows.length), 2), 4);
  const nameOf = (row, item) => String(labelKey ? row[labelKey] : item.name);
  const point = (row, index, item) => ({ value: whole ? [row[xKey] + aside(index), row[yKey], row[xKey]] : [row[xKey], row[yKey]], name: nameOf(row, item) });
  const called = (row, item) => (picked.length ? picked.includes(nameOf(row, item)) : named.has(row));
  return [
    ...series.map((item) => ({ id: item.name || "points", name: item.name, type: "scatter", large: true, largeThreshold: 1, progressive: 0, symbolSize: size, itemStyle: { color: fade(item.color, picked.length ? 0.14 : 0.62) }, data: item.rows.map((row, index) => point(row, index, item)) })),
    ...(labelKey ? series.map((item) => ({ id: `${item.name}·named`, name: item.name, type: "scatter", symbolSize: 7, z: 6, itemStyle: { color: item.color, borderColor: colors().surface, borderWidth: 1 }, labelLayout: { hideOverlap: true }, label: { show: true, position: "top", distance: 5, color: colors().ink, fontSize: 11, fontWeight: 500, fontFamily: SANS, formatter: "{b}", textBorderColor: colors().surface, textBorderWidth: 3 }, data: item.rows.flatMap((row, index) => (called(row, item) ? [point(row, index, item)] : [])) })) : []),
  ];
};

const scatterOption = (props) => {
  let rows = rowsOf(props);
  const numeric = Object.keys(rows[0] || {}).filter((key) => typeof rows[0][key] === "number");
  const xKey = props.x || numeric[0];
  const yKey = props.y || numeric.find((key) => key !== xKey);
  // On a logarithmic axis zero and less have no place.
  rows = rows.filter((row) => (!props.logX || row[xKey] > 0) && (!props.logY || row[yKey] > 0));
  // Thousands of points are a cloud: small, see-through dots with no outline, drawn without an animation.
  const cloud = rows.length > 2000;
  // Whole years are written 1970, not 1,970.
  const years = rows.length > 0 && rows.every((row) => Number.isInteger(row[xKey]) && row[xKey] >= 800 && row[xKey] <= 2200);
  // Whole numbers in a cloud would stand in stripes: each dot moves by less than half a step to the side. The tooltip gives the real value.
  const whole = cloud && rows.every((row) => Number.isInteger(row[xKey]));
  const aside = (index) => { const value = Math.sin(index * 127.1 + 311.7) * 43758.5453; return (value - Math.floor(value) - 0.5) * 0.9; };
  const formatX = resolveFormat(props.formatX, false, cloud ? HOVER : rows.map((row) => row[xKey]));
  // In a cloud the texts of the points are asked for one by one, when the person points at them.
  const formatY = resolveFormat(props.format ?? props.formatY, false, cloud ? HOVER : rows.map((row) => row[yKey]));
  const groups = new Map();
  for (const row of rows) {
    const name = props.by ? String(row[props.by]) : "";
    if (!groups.has(name)) groups.set(name, { color: props.color ? row[props.color] : undefined, rows: [] });
    groups.get(name).rows.push(row);
  }
  const labelKey = props.label || firstKey(rows, (value) => typeof value === "string", [props.by, props.color].filter(Boolean));
  // With many points only the extremes get a label, so the chart stays readable. In a cloud only the high ones: the last ones are a crowd.
  const rank = (key) => (cloud && key === xKey ? [] : [...rows].sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0)).slice(0, 6));
  const named = new Set(rows.length <= 28 ? rows : [...rank(yKey), ...rank(xKey)]);
  const picked = listOf(props.highlight ?? props.selected);
  const sizes = props.size ? rows.map((row) => Number(row[props.size]) || 0) : [];
  const maxSize = Math.max(...sizes, 1);
  const series = [...groups].map(([name, group], index) => ({ name, color: cssColor(props.colors?.[name] ?? group.color, PALETTE[index % PALETTE.length]), rows: group.rows }));
  const axis = (key, format, log) => ({ type: log ? "log" : "value", scale: true, name: props.labels?.[key] ?? key, nameLocation: "middle", nameGap: 28, nameTextStyle: { ...axisLabel() }, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { ...axisLabel(), formatter: log ? powerLabel : format, hideOverlap: true, ...(cloud && key === xKey ? { showMinLabel: false, showMaxLabel: false } : {}) }, splitLine: splitLine() });
  const middle = props.median ? medianLine(rows, xKey, yKey) : [];
  return {
    cloud,
    height: props.height || 320,
    legend: series.length > 1 && series.length <= 12 ? series.map((item) => ({ label: item.name, color: item.color })) : [],
    select: (params) => params.data?.name,
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), trigger: "item", formatter: (item) => `<div style="color:${colors().tooltipInk2};margin-bottom:4px">${escapeHtml(item.name || item.seriesName)}</div><b style="font-family:${MONO};font-weight:500">${escapeHtml(years ? String(item.value[2] ?? item.value[0]) : formatX(item.value[2] ?? item.value[0]))} · ${escapeHtml(formatY(item.value[1]))}</b>` },
      grid: { left: 24, right: 20, top: 14, bottom: 30, containLabel: true },
      ...(cloud ? { animation: false } : {}),
      xAxis: { ...axis(xKey, years ? (value) => String(value) : resolveFormat(props.formatX, true), props.logX), ...(cloud && !props.logX ? { min: (value) => (whole ? Math.round(value.min) : value.min), max: (value) => (whole ? Math.round(value.max) : value.max) } : {}) },
      yAxis: { ...axis(yKey, resolveFormat(props.format ?? props.formatY, true), props.logY), nameGap: 44, inverse: Boolean(props.inverse) },
      series: [...(cloud ? cloudSeries(series, { rows, xKey, yKey, labelKey, picked, named, whole, aside }) : series.map((item) => ({
        id: item.name || "points", name: item.name, type: "scatter", universalTransition: MORPH,
        itemStyle: { color: fade(item.color, 0.85), borderColor: item.color, borderWidth: 1 },
        labelLayout: { hideOverlap: true },
        label: { show: false, position: "top", distance: 6, color: colors().ink2, fontSize: 10, fontFamily: MONO, formatter: "{b}" },
        data: item.rows.map((row) => ({
          value: [row[xKey], row[yKey]], name: labelKey ? String(row[labelKey]) : item.name, groupId: labelKey ? String(row[labelKey]) : undefined,
          itemStyle: picked.length && !picked.includes(String(labelKey ? row[labelKey] : item.name)) ? { opacity: 0.18 } : undefined,
          label: labelKey && (picked.length ? picked.includes(String(row[labelKey])) : named.has(row)) ? { show: true } : undefined,
          symbolSize: props.size ? 6 + 22 * Math.sqrt((Number(row[props.size]) || 0) / maxSize) : rows.length > 400 ? 4 : 9,
        })),
      }))), ...(middle.length > 1 ? [{ id: "median", name: "Median", type: "line", smooth: 0.3, smoothMonotone: "x", symbol: "none", silent: true, z: 5, data: middle, lineStyle: { color: colors().ink, width: 2.5, shadowColor: colors().surface, shadowBlur: 6 }, itemStyle: { color: colors().ink } }] : [])],
    },
  };
};

const donutOption = (props) => {
  const rows = rowsOf(props);
  const labelKey = props.label || firstKey(rows, (value) => typeof value === "string") || Object.keys(rows[0] || {})[0];
  const valueKey = props.value || firstKey(rows, (value) => typeof value === "number", [labelKey]);
  const total = rows.reduce((sum, row) => sum + (Number(row[valueKey]) || 0), 0);
  let items = rows.map((row, index) => ({ label: String(row[labelKey]), value: Number(row[valueKey]) || 0, color: cssColor(props.color ? row[props.color] : null, PALETTE[index % PALETTE.length]) }));
  if (items.length > 6) {
    const ranked = [...items].sort((a, b) => b.value - a.value);
    const tail = ranked.slice(5);
    items = [...ranked.slice(0, 5), { label: `${tail.length} more`, value: tail.reduce((sum, item) => sum + item.value, 0), color: colors().faint }];
  }
  const format = resolveFormat(props.format, false, items.map((item) => item.value));
  return {
    height: props.height || 220,
    legend: items.map((item) => ({ label: item.label, color: item.color, value: `${format(item.value)} · ${total ? Math.round((item.value / total) * 100) : 0}%` })),
    legendSide: true,
    select: (params) => params.name,
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), trigger: "item", formatter: (item) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(item.name)}</div><b>${escapeHtml(format(item.value))}</b> · ${Math.round(item.percent)}%` },
      series: [{
        id: valueKey, type: "pie", radius: ["62%", "90%"], avoidLabelOverlap: false, label: { show: false }, emphasis: { scale: true, scaleSize: 4 }, universalTransition: MORPH,
        itemStyle: { borderColor: colors().surface, borderWidth: 3, borderRadius: 5 },
        data: items.map((item) => ({ name: item.label, value: item.value, groupId: item.label, itemStyle: { color: item.color, opacity: listOf(props.selected).length && !listOf(props.selected).includes(item.label) ? 0.25 : 1 } })),
      }],
    },
  };
};

const heatmapOption = (props) => {
  const rows = rowsOf(props);
  const keys = Object.keys(rows[0] || {});
  const xKey = props.x || keys[0];
  const yKey = props.y || keys[1];
  const valueKey = props.value || firstKey(rows, (value) => typeof value === "number", [xKey, yKey]);
  const allXs = [...new Set(rows.map((row) => row[xKey]))];
  let ys = [...new Set(rows.map((row) => row[yKey]))];
  if (allXs.every((value) => typeof value === "number")) allXs.sort((a, b) => a - b);
  // A cell must be wide enough to see. More than 60 columns (a day per column for a year) are joined
  // into about 52 bins, each with the mean of its cells. More than 16 rows keep the 16 with the largest totals.
  const bin = allXs.length > 60 ? Math.ceil(allXs.length / 53) : 1;
  const xs = allXs.filter((_, index) => index % bin === 0);
  const binOf = new Map(allXs.map((value, index) => [value, xs[Math.floor(index / bin)]]));
  if (ys.length > 16) {
    const totals = new Map();
    for (const row of rows) totals.set(row[yKey], (totals.get(row[yKey]) || 0) + Math.abs(Number(row[valueKey]) || 0));
    const keep = new Set([...totals].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([name]) => name));
    ys = ys.filter((name) => keep.has(name));
  }
  const sums = new Map();
  for (const row of rows) {
    const value = Number(row[valueKey]);
    if (!Number.isFinite(value) || row[valueKey] === null || !ys.includes(row[yKey])) continue;
    const key = `${xs.indexOf(binOf.get(row[xKey]))}|${ys.indexOf(row[yKey])}`;
    const entry = sums.get(key) || [0, 0];
    sums.set(key, [entry[0] + value, entry[1] + 1]);
  }
  const cells = [...sums].map(([key, [total, n]]) => { const [x, y] = key.split("|").map(Number); return [x, y, total / n]; });
  const values = cells.map((cell) => cell[2]);
  const format = resolveFormat(props.format, false, values);
  const xLabel = categoryFormatter(xs);
  // The colour scale spans the 4th to 96th percentile, so one outlier does not flatten the rest.
  const ordered = [...values].sort((a, b) => a - b);
  const low = ordered[Math.floor(ordered.length * 0.04)] ?? 0;
  const high = ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * 0.96))] ?? 1;
  // Values on both sides of zero (temperature, change) get a cold-to-warm scale around zero.
  const signedScale = !props.invert && low < 0 && high > 0;
  const ramp = props.invert ? colors().div : signedScale ? colors().coldWarm : colors().seq;
  const edge = Math.max(Math.abs(low), Math.abs(high));
  return {
    height: props.height || Math.max(180, ys.length * (ys.length > 14 ? 20 : 32) + 40),
    legend: [],
    select: (params) => ys[params.value?.[1]],
    option: {
      tooltip: { ...tooltip(), formatter: (item) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(ys[item.value[1]])} · ${escapeHtml(xLabel(xs[item.value[0]]))}${bin > 1 ? ` · mean of ${bin}` : ""}</div><b style="font-family:${MONO}">${escapeHtml(format(item.value[2]))}</b>` },
      grid: { left: 4, right: 8, top: 8, bottom: 4, containLabel: true },
      xAxis: { type: "category", data: xs, position: "top", axisLine: { show: false }, axisTick: { show: false }, axisLabel: { ...axisLabel(), formatter: xLabel, hideOverlap: true }, splitArea: { show: false } },
      yAxis: { type: "category", data: ys, inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { ...axisLabel(), fontFamily: SANS, color: colors().ink2, width: 150, overflow: "truncate" } },
      visualMap: { show: false, min: signedScale ? -edge : props.invert ? low : Math.min(low, 0), max: signedScale ? edge : high > low ? high : low + 1, inRange: { color: ramp } },
      series: [{
        type: "heatmap", data: cells.map((cell) => {
          const share = (cell[2] - low) / Math.max(high - low, 1e-9);
          const strong = props.invert || signedScale ? Math.abs(share - 0.5) > 0.36 : (theme.mode === "light" ? share > 0.6 : share < 0.75);
          return { value: cell, label: { color: strong ? (theme.mode === "light" || props.invert || signedScale ? "#FFFFFF" : colors().ink) : (theme.mode === "light" ? colors().ink : "#0E1014") } };
        }),
        label: { show: xs.length <= 12 && ys.length <= 14, color: colors().ink, fontSize: 11, fontFamily: MONO, formatter: (item) => format(item.value[2]) },
        itemStyle: { borderColor: colors().surface, borderWidth: xs.length > 30 ? 0.5 : 2, borderRadius: xs.length > 30 ? 0 : 4 }, emphasis: { itemStyle: { borderColor: colors().ink, borderWidth: 1 } },
      }],
    },
  };
};

// Histogram: the host counts the values into bins, so one number per entity becomes a readable shape.
const histogramOption = (props) => {
  const rows = rowsOf(props);
  const key = props.value || props.x || firstKey(rows, (value) => typeof value === "number");
  const values = rows.map((row) => Number(row[key])).filter(Number.isFinite);
  const bins = Math.min(Math.max(Number(props.bins) || 12, 4), 30);
  const low = Math.min(...values, 0 + (values.length ? Infinity : 0));
  const high = Math.max(...values, values.length ? -Infinity : 1);
  const width = (high - low) / bins || 1;
  const counts = Array.from({ length: bins }, () => 0);
  const format = resolveFormat(props.format, false, values.length ? Array.from({ length: bins + 1 }, (_, index) => low + index * width) : []);
  for (const value of values) counts[Math.min(Math.floor((value - low) / width), bins - 1)] += 1;
  const labels = counts.map((_, index) => format(low + index * width));
  return {
    height: props.height || 260,
    legend: [],
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: colors().grid } }, formatter: (items) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(format(low + items[0].dataIndex * width))} – ${escapeHtml(format(low + (items[0].dataIndex + 1) * width))}</div><b>${num(items[0].value)}</b>` },
      grid: { left: 4, right: 10, top: 12, bottom: 4, containLabel: true },
      xAxis: { type: "category", data: labels, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { ...axisLabel(), hideOverlap: true } },
      yAxis: { type: "value", axisLabel: { ...axisLabel() }, splitLine: splitLine(), splitNumber: 3 },
      series: [{ id: "bins", type: "bar", barCategoryGap: "8%", universalTransition: MORPH, data: counts, itemStyle: { color: halftone(colors().palette[0]), borderRadius: [3, 3, 0, 0] } }],
    },
  };
};

// Calendar: one cell per day, in weeks. For a value per day over months or a year.
const calendarOption = (props) => {
  const rows = rowsOf(props);
  const dateKey = props.date || props.x || firstKey(rows, (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value));
  const valueKey = props.value || props.y || firstKey(rows, (value) => typeof value === "number");
  let cells = rows.filter((row) => row[dateKey] && Number.isFinite(Number(row[valueKey])) && row[valueKey] !== null).map((row) => [String(row[dateKey]).slice(0, 10), Number(row[valueKey])]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (cells.length > 371) cells = cells.slice(-371);
  const format = resolveFormat(props.format, false, cells.map((cell) => cell[1]));
  const ordered = cells.map((cell) => cell[1]).sort((a, b) => a - b);
  const low = ordered[Math.floor(ordered.length * 0.03)] ?? 0;
  const high = ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * 0.97))] ?? 1;
  const signedScale = low < 0 && high > 0;
  const edge = Math.max(Math.abs(low), Math.abs(high));
  return {
    height: props.height || 200,
    legend: [],
    option: {
      tooltip: { ...tooltip(), formatter: (item) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(categoryFormatter([item.value[0]])(item.value[0]))}</div><b>${escapeHtml(format(item.value[1]))}</b>` },
      visualMap: { show: false, min: signedScale ? -edge : Math.min(low, 0), max: signedScale ? edge : high > low ? high : low + 1, inRange: { color: props.invert ? colors().div : signedScale ? colors().coldWarm : colors().seq } },
      calendar: {
        top: 22, left: 30, right: 4, bottom: 2, range: cells.length ? [cells[0][0], cells[cells.length - 1][0]] : new Date().getFullYear(), cellSize: ["auto", "auto"],
        splitLine: { show: false }, itemStyle: { color: colors().inset, borderColor: colors().surface, borderWidth: 2 }, yearLabel: { show: false },
        dayLabel: { firstDay: 1, nameMap: ["S", "M", "T", "W", "T", "F", "S"], color: colors().ink3, fontSize: 10, fontFamily: SANS },
        monthLabel: { color: colors().ink3, fontSize: 11, fontFamily: SANS },
      },
      series: [{ type: "heatmap", coordinateSystem: "calendar", data: cells, itemStyle: { borderRadius: 2 } }],
    },
  };
};

// Treemap: parts of a whole when there are many parts.
const treemapOption = (props) => {
  const rows = rowsOf(props);
  const labelKey = props.label || firstKey(rows, (value) => typeof value === "string") || Object.keys(rows[0] || {})[0];
  const valueKey = props.value || firstKey(rows, (value) => typeof value === "number", [labelKey]);
  const format = resolveFormat(props.format, false, rows.map((row) => row[valueKey]));
  const picked = listOf(props.selected);
  const items = rows.map((row) => ({ name: String(row[labelKey]), value: Math.max(Number(row[valueKey]) || 0, 0), own: cssColor(props.color ? row[props.color] : null, null) })).sort((a, b) => b.value - a.value).slice(0, 30);
  const top = items[0]?.value || 1;
  const ramp = colors().seq;
  return {
    height: props.height || 280,
    legend: [],
    select: (params) => params.name,
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), formatter: (item) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(item.name)}</div><b>${escapeHtml(format(item.value))}</b>` },
      series: [{
        type: "treemap", left: 0, right: 0, top: 0, bottom: 0, roam: false, nodeClick: false, breadcrumb: { show: false }, universalTransition: MORPH,
        itemStyle: { borderColor: colors().surface, borderWidth: 0, gapWidth: 3, borderRadius: 6 },
        label: { fontFamily: SANS, fontSize: 12, lineHeight: 16, formatter: (item) => `{name|${item.name}}\n${format(item.value)}`, rich: { name: { fontWeight: 600, fontSize: 12.5 } } },
        data: items.map((item) => {
          const step = Math.min(Math.floor(Math.sqrt(item.value / top) * (ramp.length - 1) + 0.5), ramp.length - 1);
          const dark = theme.mode === "light" ? step >= 3 : step < 4;
          return { name: item.name, value: item.value, itemStyle: { color: item.own || ramp[step], opacity: picked.length && !picked.includes(item.name) ? 0.35 : 1 }, label: { color: item.own || dark ? "#FFFFFF" : theme.mode === "light" ? colors().ink : "#0E1014" } };
        }),
      }],
    },
  };
};

// Funnel: ordered steps with the share that reaches each step.
const funnelOption = (props) => {
  const rows = rowsOf(props).slice(0, 8);
  const labelKey = props.label || firstKey(rows, (value) => typeof value === "string") || Object.keys(rows[0] || {})[0];
  const valueKey = props.value || firstKey(rows, (value) => typeof value === "number", [labelKey]);
  const format = resolveFormat(props.format, false, rows.map((row) => row[valueKey]));
  const first = Number(rows[0]?.[valueKey]) || 1;
  const ramp = [...colors().seq].reverse();
  return {
    height: props.height || 260,
    legend: [],
    select: (params) => params.name,
    option: {
      ...ANIMATION,
      tooltip: { ...tooltip(), formatter: (item) => `<div style="color:${colors().tooltipInk2}">${escapeHtml(item.name)}</div><b>${escapeHtml(format(item.value))}</b> · ${Math.round((item.value / first) * 100)}% of the first step` },
      series: [{
        type: "funnel", left: 0, right: 0, top: 2, bottom: 2, sort: "none", gap: 4, minSize: "22%", universalTransition: MORPH,
        label: { position: "inside", fontFamily: SANS, fontSize: 12, formatter: (item) => `{name|${item.name}}  ${format(item.value)} · ${Math.round((item.value / first) * 100)}%`, rich: { name: { fontWeight: 600 } } },
        itemStyle: { borderWidth: 0, borderRadius: 6 },
        data: rows.map((row, index) => {
          const step = Math.min(index, ramp.length - 1);
          const dark = theme.mode === "light" ? step <= 2 : step >= 2;
          return { name: String(row[labelKey]), value: Number(row[valueKey]) || 0, itemStyle: { color: ramp[step] }, label: { color: dark ? "#FFFFFF" : theme.mode === "light" ? colors().ink : "#0E1014" } };
        }),
      }],
    },
  };
};

// Sankey: money or people flowing from sources to targets ("income → groceries"), one row per link. A row's
// target can be another row's source, so flows of several steps work. Same-named nodes are one node.
export const sankeyLinks = (rows, sourceKey, targetKey, valueKey) => {
  const sums = new Map();
  for (const row of rows) {
    const value = Number(row[valueKey]);
    const source = row[sourceKey];
    const target = row[targetKey];
    if (!Number.isFinite(value) || value <= 0 || source === null || source === undefined || target === null || target === undefined || String(source) === String(target)) continue;
    const key = JSON.stringify([String(source), String(target)]);
    sums.set(key, (sums.get(key) || 0) + value);
  }
  return [...sums].map(([key, value]) => { const [source, target] = JSON.parse(key); return { source, target, value }; });
};
// One line of a node's label. Nodes stand at least this far apart, so no label hides another.
const SANKEY_LINE = 16;
// When the last column has more nodes than labels fit, its smallest nodes become one node with their total. A person's
// own category may be called "All other", so the name is one that no node has. `keep` are nodes that never fold.
export const foldSankey = (links, most, keep = []) => {
  const names = new Set(links.flatMap((link) => [link.source, link.target]));
  const sources = new Set(links.map((link) => link.source));
  const totals = new Map();
  for (const link of links) if (!sources.has(link.target)) totals.set(link.target, (totals.get(link.target) || 0) + link.value);
  if (totals.size <= most) return { links, folded: null };
  const free = [...totals].filter(([name]) => !keep.includes(name)).sort((a, b) => a[1] - b[1]);
  const inside = free.slice(0, totals.size - most + 1);
  if (inside.length < 2) return { links, folded: null };
  let name = "All other";
  for (let count = 0; names.has(name); count += 1) name = `All other (${inside.length} small${count ? `, ${count + 1}` : ""})`;
  const small = new Set(inside.map(([own]) => own));
  const joined = sankeyLinks(links.map((link) => (small.has(link.target) ? { ...link, target: name } : link)), "source", "target", "value");
  return { links: joined, folded: { name, items: inside.reverse().map(([own, value]) => ({ name: own, value })) } };
};
// The width of a text as the canvas draws it.
const widthOf = (text, font) => echarts.format.getTextRect(String(text), font).width;
const sankeyOption = (props, size) => {
  const rows = rowsOf(props);
  const strings = Object.keys(rows[0] || {}).filter((key) => typeof rows[0][key] === "string");
  const sourceKey = props.source || strings[0];
  const targetKey = props.target || strings.find((key) => key !== sourceKey);
  const valueKey = props.value || firstKey(rows, (value) => typeof value === "number", [sourceKey, targetKey]);
  const all = sankeyLinks(rows, sourceKey, targetKey, valueKey);
  const everyName = [...new Set(all.flatMap((link) => [link.source, link.target]))];
  const picked = listOf(props.highlight ?? props.selected);
  const height = props.height || Math.max(240, Math.min(everyName.length * 26, 520));
  const [boxWidth, boxHeight] = [size?.width || 640, size?.height || height];
  // The gaps between the nodes take at most half of the height, so the flows keep the other half.
  const { links, folded } = foldSankey(all, Math.max(3, Math.floor((boxHeight * 0.5) / SANKEY_LINE) + 1), picked);
  const names = [...new Set(links.flatMap((link) => [link.source, link.target]))];
  const own = new Map(props.color ? rows.map((row) => [String(row[targetKey]), cssColor(row[props.color], null)]) : []);
  // A node's colour comes from its place among all nodes, so it stays when a larger or smaller block folds others.
  const colorOf = new Map(names.map((name) => [name, name === folded?.name ? colors().faint : cssColor(props.colors?.[name], null) || own.get(name) || PALETTE[everyName.indexOf(name) % PALETTE.length]]));
  // A node's total: what flows into it, or out of it for a first node.
  const into = new Map();
  const out = new Map();
  for (const link of links) { into.set(link.target, (into.get(link.target) || 0) + link.value); out.set(link.source, (out.get(link.source) || 0) + link.value); }
  const totalOf = (name) => Math.max(into.get(name) || 0, out.get(name) || 0);
  const format = resolveFormat(props.format, false, [...names.map(totalOf), ...links.map((link) => link.value), ...(folded?.items || []).map((item) => item.value)]);
  const touches = (link) => !picked.length || picked.includes(link.source) || picked.includes(link.target);
  // The right margin holds the longest label of the last column. It takes at most half of the chart: past that the
  // name is shortened, never its number, and the tooltip has the whole name.
  const ends = names.filter((name) => !out.has(name));
  const nameFont = `600 12px ${SANS}`;
  const roomFor = (name) => widthOf(name, nameFont) + widthOf(`  ${format(totalOf(name))}`, `12px ${SANS}`) + 12;
  const right = Math.ceil(Math.min(Math.max(...ends.map(roomFor), 40), boxWidth / 2));
  const shortName = (name) => {
    if (out.has(name) || roomFor(name) <= right) return name;
    let text = name;
    while (text.length > 3 && roomFor(name) - widthOf(name, nameFont) + widthOf(`${text}…`, nameFont) > right) text = text.slice(0, -1).trimEnd();
    return `${text}…`;
  };
  const LISTED = 12;
  const foldedList = folded ? folded.items.slice(0, LISTED).map((item) => `<div style="display:flex;justify-content:space-between;gap:16px"><span style="color:${colors().ink2}">${escapeHtml(item.name)}</span><b style="font-family:${MONO};font-weight:500">${escapeHtml(format(item.value))}</b></div>`).join("") + (folded.items.length > LISTED ? `<div style="color:${colors().ink3}">and ${folded.items.length - LISTED} more</div>` : "") : "";
  const listed = (name) => (name === folded?.name ? `<div style="margin-top:6px;border-top:1px solid ${colors().grid};padding-top:6px">${foldedList}</div>` : "");
  return {
    height,
    legend: [],
    // "All other" is no category of the data, so a click on it picks nothing.
    select: (params) => { const name = params.dataType === "edge" ? params.data?.target : params.name; return name === folded?.name ? null : name; },
    option: {
      ...ANIMATION,
      tooltip: {
        ...tooltip(), trigger: "item",
        formatter: (item) => item.dataType === "edge"
          ? `<div style="color:${colors().tooltipInk2}">${escapeHtml(item.data.source)} → ${escapeHtml(item.data.target)}</div><b style="font-family:${MONO};font-weight:500">${escapeHtml(format(item.data.value))}</b>${out.get(item.data.source) ? ` · ${Math.round((item.data.value / out.get(item.data.source)) * 100)}% of ${escapeHtml(item.data.source)}` : ""}${listed(item.data.target)}`
          : `<div style="color:${colors().tooltipInk2}">${escapeHtml(item.name)}</div><b style="font-family:${MONO};font-weight:500">${escapeHtml(format(totalOf(item.name)))}</b>${listed(item.name)}`,
      },
      series: [{
        type: "sankey", left: 2, right, top: 8, bottom: 8, nodeGap: Math.min(SANKEY_LINE, Math.max(4, (boxHeight * 0.5) / Math.max(names.length - 1, 1), (boxHeight * 0.5) / Math.max(ends.length - 1, 1))), labelLayout: { hideOverlap: true }, nodeWidth: 12, draggable: false, layoutIterations: 32, emphasis: { focus: "adjacency" },
        label: { color: colors().ink2, fontFamily: SANS, fontSize: 12, lineHeight: 14, minMargin: 0, formatter: (item) => `{name|${shortName(item.name)}}  ${format(totalOf(item.name))}`, rich: { name: { color: colors().ink, fontWeight: 600, lineHeight: 14 } } },
        lineStyle: { color: "gradient", curveness: 0.5 },
        data: names.map((name) => ({ name, itemStyle: { color: colorOf.get(name), borderWidth: 0, opacity: !picked.length || picked.includes(name) || links.some((link) => touches(link) && (link.source === name || link.target === name)) ? 1 : 0.3 } })),
        links: links.map((link) => ({ ...link, lineStyle: { opacity: touches(link) ? (picked.length ? 0.55 : 0.32) : 0.06 } })),
      }],
    },
  };
};

const BUILDERS = { Sankey: sankeyOption, BarChart: barOption, LineChart: lineOption, Scatter: scatterOption, Donut: donutOption, Heatmap: heatmapOption, Histogram: histogramOption, Calendar: calendarOption, Treemap: treemapOption, Funnel: funnelOption };

// The option of one chart, for a check outside the page (tests render it with ECharts on the server).
// `size` is the box it is drawn in ({ width, height }).
export const chartOption = (kind, spec, size) => BUILDERS[kind](spec, size);

// ECharts leaves out a rise of a line that is under 2 px. On a step chart the next flat part then starts too low and
// draws as a slope. On those lines every rise counts.
export const exactSteps = (chart) => {
  for (const line of chart.getZr().storage.getDisplayList(true)) {
    if (!/^ec-poly/.test(line.type) || !line.segmentIgnoreThreshold) continue;
    line.segmentIgnoreThreshold = 0;
    line.path = null;
    line.dirtyShape();
  }
};

// The charts on the page, by their element, for the look at the drawn page (drawn.js). `idle`: nothing left to draw.
export const liveCharts = new Map();

export const Chart = defineComponent({
  name: "UiChart",
  props: { kind: { type: String, required: true }, spec: { type: Object, required: true }, ctx: { type: Object, default: null } },
  setup(props) {
    const element = ref(null);
    const built = ref({ height: 280, legend: [] });
    // The dots come in once; later drawings of the same chart are just there.
    const swept = ref(false);
    let chart = null;
    let observer = null;
    let select = null;
    // A click on a mark reports its value to the program; a click on the selected mark clears it.
    const onClick = (params) => {
      const handler = props.spec.onSelect;
      if (!select || !handler || typeof handler !== "object" || !("__fn" in handler)) return;
      const value = select(params);
      if (value === undefined || value === null) return;
      const current = listOf(props.spec.selected);
      props.ctx?.emit(handler.__fn, [current.includes(String(value)) ? null : value]);
    };

    const apply = () => {
      let next;
      try {
        next = BUILDERS[props.kind](props.spec, element.value ? { width: element.value.clientWidth, height: element.value.clientHeight } : undefined);
      } catch (error) {
        return;
      }
      // A chart with nothing to draw says so, in place of a blank card.
      // A sankey's nodes carry no value of their own: its links are its marks.
      const marks = (next.option.series || []).reduce((sum, series) => sum + (series.links || series.data || []).filter((value) => value !== null && value !== undefined && !(typeof value === "object" && !Array.isArray(value) && (value.value === null || value.value === undefined))).length, 0);
      built.value = { height: next.height, legend: next.legend, legendSide: next.legendSide, cloud: Boolean(next.cloud), empty: marks === 0 };
      select = next.select;
      // Under the marks of a morph (swarm.js) the chart draws its end state at once: the marks are the motion.
      const covered = Boolean(element.value?.closest('[data-pouring], [data-swarm="loose"], [data-swarm="form"]'));
      if (covered) next.option.animation = false;
      if (!chart) return;
      const live = liveCharts.get(element.value);
      if (live) Object.assign(live, { idle: false, kind: props.kind });
      chart.setOption(next.option, { notMerge: true, lazyUpdate: !covered });
    };

    onMounted(() => {
      apply();
      chart = echarts.init(element.value, null, { renderer: "canvas" });
      const live = { chart, kind: props.kind, idle: false };
      liveCharts.set(element.value, live);
      chart.on("finished", () => { live.idle = true; });
      chart.on("click", onClick);
      chart.on("rendered", () => { if (props.spec.step) exactSteps(chart); });
      observer = new ResizeObserver(() => {
        if (!chart) return;
        chart.resize();
        // A flow is laid out for its box: how many labels fit, and how wide the longest is.
        if (props.kind === "Sankey") apply();
      });
      observer.observe(element.value);
      apply();
    });
    onBeforeUnmount(() => {
      if (observer) observer.disconnect();
      for (const [node, live] of liveCharts) if (live.chart === chart) liveCharts.delete(node);
      if (chart) chart.dispose();
    });
    // A format that the program wrote itself gets its texts a moment later: then the chart draws again with them.
    watch(() => { const spec = JSON.stringify(props.spec); return `${theme.mode}:${props.kind}:${JSON.stringify(spanOf())}:${spec.includes('"__key"') ? formatsVersion() : ""}:${spec}`; }, apply);

    return () => h("div", { class: ["ui-chart", built.value.legendSide && "ui-chart--side", props.spec.onSelect && "is-selectable"] }, [
      !built.value.legendSide && built.value.legend.length ? legend(built.value.legend) : null,
      h("div", { ref: element, class: ["ui-chart__canvas", built.value.cloud && !swept.value && "is-cloud"], onAnimationend: () => { swept.value = true; }, style: { height: `${built.value.height}px` } }),
      built.value.empty ? h("div", { class: "ui-chart__empty" }, "Nothing to show for this view") : null,
      built.value.legendSide ? legend(built.value.legend, true) : null,
    ]);
  },
});

const legend = (items, withValues = false) => h("div", { class: ["ui-legend", withValues && "ui-legend--list"] }, items.map((item) => h("div", { class: "ui-legend__item" }, [
  h("span", { class: "ui-legend__dot", style: { background: item.color } }),
  h("span", { class: "ui-legend__label" }, item.label),
  withValues ? h("span", { class: "ui-legend__value" }, item.value) : null,
])));

let sparkSeq = 0;
export const Sparkline = (values, tone = "positive") => {
  const points = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (points.length < 2) return null;
  const low = Math.min(...points);
  const span = Math.max(...points) - low || 1;
  const path = points.map((value, index) => `${index ? "L" : "M"}${((index / (points.length - 1)) * 100).toFixed(2)},${(30 - ((value - low) / span) * 26).toFixed(2)}`).join(" ");
  const id = `spark-${tone}-${sparkSeq++ % 64}`;
  const color = tone === "negative" ? colors().negative : colors().ink2;
  return h("svg", { class: "ui-spark", viewBox: "0 0 100 32", preserveAspectRatio: "none", "aria-hidden": "true" }, [
    h("defs", h("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 }, [h("stop", { offset: "0%", "stop-color": color, "stop-opacity": 0.35 }), h("stop", { offset: "100%", "stop-color": color, "stop-opacity": 0 })])),
    h("path", { d: `${path} L100,32 L0,32 Z`, fill: `url(#${id})` }),
    h("path", { d: path, fill: "none", stroke: color, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke", "stroke-linejoin": "round" }),
  ]);
};
