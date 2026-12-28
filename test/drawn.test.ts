// The look at a drawn chart (web/drawn.js), on charts that ECharts draws on the server. The text of the blocks needs a
// browser; morph shot and an open page run that part.
import { afterAll, beforeAll, expect, test } from "bun:test";

let look: (kind: string, spec: unknown, size: { width: number; height: number }) => { level: string; code: string; text: string }[];
beforeAll(async () => {
  Object.assign(globalThis, { document: { documentElement: { dataset: {} }, querySelector: () => null, createElement: () => ({ setAttribute() {}, style: {} }) }, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  // @ts-expect-error: a plain browser module with no types.
  const { chartOption } = await import("../web/charts.js");
  // @ts-expect-error: a plain browser module with no types.
  const { chartFindings } = await import("../web/drawn.js");
  const echarts = await import("echarts");
  echarts.setPlatformAPI({ measureText: (text: string) => ({ width: String(text).length * 6.6 }) });
  look = (kind, spec, size) => {
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, ...size });
    chart.setOption({ ...chartOption(kind, spec, size).option, animation: false });
    const found = chartFindings(kind, chart);
    chart.dispose();
    return found;
  };
});
afterAll(() => { for (const name of ["document", "localStorage", "matchMedia"]) delete (globalThis as any)[name]; });

const NAMES = ["Groceries", "Housing & utilities", "Eating out", "Subscriptions & digital games", "Health", "Clothes", "Transport", "Other", "Books", "Pets"];
const rows = NAMES.map((name, index) => ({ name, spent: 3000 / (index + 1) }));

test("bars without their names are reported with the fix, and horizontal bars show them all", () => {
  const [found, ...rest] = look("BarChart", { data: rows, x: "name", y: "spent" }, { width: 300, height: 220 });
  expect(rest).toEqual([]);
  expect(found).toMatchObject({ level: "fix", code: "axis_names" });
  expect(found.text).toMatch(/shows \d of 10 names on its x axis \(missing ".*" and \d more\).*add horizontal/);
  expect(look("BarChart", { data: rows, x: "name", y: "spent", horizontal: true }, { width: 420, height: 320 })).toEqual([]);
});

test("dates, days, months and hours that an axis thins out are no finding", () => {
  const size = { width: 260, height: 200 };
  const over = (x: unknown[]) => look("BarChart", { data: x.map((value, index) => ({ x: value, y: index + 1 })), x: "x", y: "y" }, size);
  expect(over(Array.from({ length: 24 }, (_, index) => new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10)))).toEqual([]);
  expect(over(Array.from({ length: 31 }, (_, index) => index + 1))).toEqual([]);
  expect(over(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"])).toEqual([]);
  expect(over(Array.from({ length: 24 }, (_, index) => `${index}:00`))).toEqual([]);
});

test("a sankey that shows every label is clean; a middle step with no room for its labels is reported", () => {
  const flow = rows.map((row) => ({ from: "Income", to: row.name, amount: row.spent }));
  const spec = { source: "from", target: "to", value: "amount" };
  expect(look("Sankey", { ...spec, data: flow }, { width: 600, height: 420 })).toEqual([]);
  // Folded, and still clean.
  expect(look("Sankey", { ...spec, data: flow }, { width: 600, height: 180 })).toEqual([]);
  const steps = Array.from({ length: 30 }, (_, index) => [{ from: "In", to: `Step ${index}`, amount: 1 }, { from: `Step ${index}`, to: "Out", amount: 1 }]).flat();
  expect(look("Sankey", { ...spec, data: steps }, { width: 600, height: 200 }).map((item) => [item.level, item.code])).toContainEqual(["fix", "node_names"]);
  // A name that is shortened to keep its number is only a check.
  const long = look("Sankey", { ...spec, data: [{ from: "In", to: "A very long category name that goes on and on", amount: 5 }] }, { width: 260, height: 200 });
  expect(long.map((item) => [item.level, item.code])).toEqual([["warn", "node_names_short"]]);
});
