// Timeline: lanes with segments on a shared numeric axis (stints, phases, shifts, releases).
import { h } from "/vendor/vue.js";
import { deref } from "/assets/store.js";
import { cssColor, PALETTE } from "/assets/charts.js";
import { resolveFormat } from "/assets/formats.js";

export const Timeline = (node, ctx, key) => {
  const p = node.p;
  const rows = (Array.isArray(deref(p.data)) ? deref(p.data) : []).filter((row) => row && Number.isFinite(Number(row[p.from])) && Number.isFinite(Number(row[p.to])));
  const laneKey = p.row || Object.keys(rows[0] || {}).find((name) => typeof rows[0][name] === "string");
  const format = resolveFormat(p.format, false, rows.flatMap((row) => [Number(row[p.from]), Number(row[p.to])]));
  const min = Math.min(...rows.map((row) => Number(row[p.from])));
  const max = Math.max(...rows.map((row) => Number(row[p.to])));
  const span = Math.max(max - min, 1e-9);
  const categories = [...new Set(rows.map((row) => String(row[p.by ?? p.label] ?? "")))];
  const colorOf = (row) => {
    const category = String(row[p.by ?? p.label] ?? "");
    return cssColor(p.colors?.[category] ?? (p.color ? row[p.color] : null), PALETTE[categories.indexOf(category) % PALETTE.length]);
  };
  const lanes = new Map();
  for (const row of rows) {
    const name = String(row[laneKey]);
    if (!lanes.has(name)) lanes.set(name, []);
    lanes.get(name).push(row);
  }
  const ticks = Array.from({ length: 6 }, (_, index) => min + (span * index) / 5);
  return h("div", { key, class: "timeline" }, [
    p.by || p.colors ? h("div", { class: "ui-legend" }, categories.filter(Boolean).map((category) => h("div", { class: "ui-legend__item" }, [
      h("span", { class: "ui-legend__dot", style: { background: colorOf({ [p.by ?? p.label]: category }) } }), h("span", { class: "ui-legend__label" }, category),
    ]))) : null,
    h("div", { class: "timeline__lanes" }, [...lanes].map(([name, segments]) => h("div", { key: name, class: ["timeline__lane", p.selected !== undefined && p.selected !== null && String(p.selected) !== name && "is-dim"] }, [
      h("span", { class: ["timeline__name", p.onSelect && "is-selectable", String(p.selected) === name && "is-selected"], onClick: () => { if (p.onSelect && typeof p.onSelect === "object" && "__fn" in p.onSelect) ctx.emit(p.onSelect.__fn, [String(p.selected) === name ? null : name]); } }, name),
      h("div", { class: "timeline__track" }, segments.map((row, index) => {
        const left = ((Number(row[p.from]) - min) / span) * 100;
        const width = ((Number(row[p.to]) - Number(row[p.from])) / span) * 100;
        const text = p.label ? String(row[p.label] ?? "") : "";
        return h("span", {
          key: index, class: "timeline__segment", title: `${name} · ${text} · ${format(Number(row[p.from]))}–${format(Number(row[p.to]))}`,
          style: { left: `${left}%`, width: `calc(${Math.max(width, 0.4)}% - 3px)`, background: colorOf(row) },
        }, width > 9 ? h("span", { class: "timeline__label" }, p.detail ? `${text} · ${row[p.detail]}` : text) : null);
      })),
    ]))),
    h("div", { class: "timeline__axis" }, [h("span"), h("div", ticks.map((tick) => h("span", format(Math.round(tick)))))]),
  ]);
};
