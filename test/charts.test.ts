// Chart options built as the page builds them, and drawn by ECharts on the server (SVG), so a chart that
// ECharts refuses fails here.
import { afterAll, beforeAll, expect, test } from "bun:test";

let chartOption: (kind: string, spec: unknown) => any;
let draw: (kind: string, spec: unknown) => string;
beforeAll(async () => {
  // The page's modules touch the document for the theme; a bare stand-in is enough to build options.
  Object.assign(globalThis, { document: { documentElement: { dataset: {} }, querySelector: () => null, createElement: () => ({ setAttribute() {}, style: {} }) }, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  // @ts-expect-error: a plain browser module with no types.
  ({ chartOption } = await import("../web/charts.js"));
  const echarts = await import("echarts");
  echarts.setPlatformAPI({ measureText: (text: string) => ({ width: String(text).length * 6.6 }) });
  draw = (kind, spec) => {
    const built = chartOption(kind, spec);
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 640, height: built.height });
    chart.setOption({ ...built.option, animation: false });
    const svg = chart.renderToSVGString();
    chart.dispose();
    return svg;
  };
});

afterAll(() => { for (const name of ["document", "localStorage", "matchMedia"]) delete (globalThis as any)[name]; });

const flow = [
  { from: "Income", to: "Spending", amount: 6000 },
  { from: "Spending", to: "Groceries", amount: 2500 },
  { from: "Spending", to: "Groceries", amount: 500 },
  { from: "Spending", to: "Eating out", amount: 1500 },
  { from: "Income", to: "To Revolut", amount: 2000 },
  { from: "Income", to: "Left over", amount: 1200 },
  { from: "Income", to: "Nothing", amount: 0 },
];

test("a sankey adds up links with the same ends, leaves out empty ones, and draws every step", () => {
  const built = chartOption("Sankey", { data: flow, source: "from", target: "to", value: "amount" });
  const series = built.option.series[0];
  expect(series.type).toBe("sankey");
  expect(series.links.find((link: any) => link.target === "Groceries").value).toBe(3000);
  expect(series.data.map((node: any) => node.name)).not.toContain("Nothing");
  expect(built.select({ dataType: "edge", data: { target: "Groceries" } })).toBe("Groceries");
  expect(built.select({ dataType: "node", name: "Income" })).toBe("Income");
  const svg = draw("Sankey", { data: flow, source: "from", target: "to", value: "amount" });
  for (const name of ["Income", "Spending", "Groceries", "Left over"]) expect(svg).toContain(name);
});

test("a picked node dims the links that do not touch it", () => {
  const series = chartOption("Sankey", { data: flow, source: "from", target: "to", value: "amount", selected: "Left over" }).option.series[0];
  const opacity = (target: string) => series.links.find((link: any) => link.target === target).lineStyle.opacity;
  expect(opacity("Left over")).toBeGreaterThan(opacity("Groceries"));
});

test("a stacked bar chart stacks each sign on its side of the axis and rounds the far end of a negative bar", () => {
  const rows = [
    { cycle: "Sep", category: "Shopping", spent: 120 },
    { cycle: "Oct", category: "Shopping", spent: -219.99 },
    { cycle: "Sep", category: "Groceries", spent: 300 },
    { cycle: "Oct", category: "Groceries", spent: 340 },
  ];
  const built = chartOption("BarChart", { data: rows, x: "cycle", y: "spent", by: "category", stacked: true });
  expect(built.option.series.every((series: any) => series.stackStrategy === "samesign")).toBe(true);
  expect(built.option.tooltip.formatter([{ axisValue: "Oct", seriesName: "Shopping", seriesId: "Shopping", marker: "", value: -219.99 }, { axisValue: "Oct", seriesName: "Groceries", seriesId: "Groceries", marker: "", value: 340 }])).toContain("Net");
  expect(draw("BarChart", { data: rows, x: "cycle", y: "spent", by: "category", stacked: true })).toContain("<svg");
  const single = chartOption("BarChart", { data: [{ m: "a", v: 3 }, { m: "b", v: -2 }], x: "m", y: "v" });
  expect(single.option.series[0].data[1].itemStyle.borderRadius).toEqual([0, 0, 3, 3]);
});

test("a table column and a leaderboard draw a trend per row as a small line", async () => {
  // @ts-expect-error: a plain browser module with no types.
  const { renderChildren } = await import("../web/render.js");
  const { createSSRApp, h } = await import("vue");
  const { renderToString } = await import("vue/server-renderer");
  const html = (node: unknown) => renderToString(createSSRApp({ render: () => h("div", renderChildren([node], { emit() {} })) }));
  const leader = await html({ t: "Leaderboard", p: { data: [{ category: "Groceries", total: 3000, trend: [900, 1100, 1000] }, { category: "Transport", total: 800, trend: [] }], label: "category", value: "total", spark: "trend" }, c: [] });
  expect(leader).toContain("ui-leader--spark");
  expect(leader.match(/class="ui-spark"/g)?.length).toBe(1);
  // The rows as the sandbox sends a Table: a spark cell carries its points in `s`.
  const table = await html({ t: "TableView", p: { columns: [{ label: "Category", align: "left" }, { label: "Trend", spark: true }], rows: [[{ v: "Groceries", c: ["Groceries"] }, { v: 1000, c: [], s: [900, 1100, 1000] }]] }, c: [] });
  expect(table).toContain("ui-table__spark");
  expect(table).toContain("<path");
});

test("a partial period: the program marks it, and its bar is faded and hatched with a note in the tooltip", () => {
  const rows = [
    { cycle: "2026-09-24", spent: 634, open: false },
    { cycle: "2026-10-09", spent: 4334, open: false },
    { cycle: "2026-11-09", spent: 3389, open: false },
    { cycle: "2026-12-10", spent: 86, open: true },
  ];
  const built = chartOption("BarChart", { data: rows, x: "cycle", y: "spent", partial: "open" });
  const bars = built.option.series[0].data;
  expect(bars[3].itemStyle.opacity).toBe(0.55);
  expect(bars[3].itemStyle.decal.dashArrayY).toBeTruthy();
  expect(bars[1].itemStyle.decal).toEqual({ symbol: "none" });
  expect(built.option.aria.decal.show).toBe(true);
  expect(built.option.tooltip.formatter([{ axisValue: "2026-12-10", seriesName: "spent", seriesId: "spent", marker: "", value: 86 }])).toContain("Partial period");
  expect(chartOption("BarChart", { data: rows, x: "cycle", y: "spent", partial: ["2026-09-24"] }).option.series[0].data[0].itemStyle.opacity).toBe(0.55);
  expect(chartOption("BarChart", { data: rows, x: "cycle", y: "spent" }).option.aria).toBeUndefined();
  const line = chartOption("LineChart", { data: rows, x: "cycle", y: "spent", partial: "open" });
  expect(line.option.series[0].markPoint.data.length).toBe(1);
});

test("a scatter of thousands of records: logarithmic axis, small dots, the median through the cloud", () => {
  const rows = Array.from({ length: 6000 }, (_, index) => ({ year: 1900 + (index % 100), kg: index % 100 < 50 ? 5 : 0.01, name: `m${index}` }));
  const { option } = chartOption("Scatter", { data: [...rows, { year: 1950, kg: 0, name: "no mass" }], x: "year", y: "kg", logY: true, median: true });
  expect(option.yAxis.type).toBe("log");
  expect(option.xAxis.type).toBe("value");
  const dots = option.series[0], median = option.series.at(-1);
  expect(dots.large).toBe(true);
  expect([1970].map(option.xAxis.axisLabel.formatter)).toEqual(["1970"]);
  // Moved aside by less than half a year; the real year stays with the dot.
  expect(Math.abs(dots.data[7].value[0] - dots.data[7].value[2])).toBeLessThan(0.5);
  expect(dots.data.length).toBe(6000);
  expect(dots.symbolSize).toBeLessThanOrEqual(4.3);
  expect(median.id).toBe("median");
  expect(median.data[0][1]).toBe(5);
  expect(median.data.at(-1)[1]).toBe(0.01);
  expect([0.001, 1, 10000].map(option.yAxis.axisLabel.formatter)).toEqual(["0.001", "1", "10K"]);
  expect(draw("Scatter", { data: rows, x: "year", y: "kg", logY: true, median: true })).toContain("<svg");
});
