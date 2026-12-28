// The page's check of what each chart is given (web/lint.js), on the rows it draws.
import { expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import { chartChecks } from "../web/lint.js";

const block = (t: string, p: Record<string, unknown>) => ({ t: "Cell", p: { name: "b" }, c: [{ t: "Card", p: {}, c: [{ t, p, c: [] }] }] });
const codes = (t: string, p: Record<string, unknown>) => chartChecks([block(t, p)]).map((item: any) => `${item.level}:${item.code}`);

const cycles = [
  { cycle: "Sep", category: "Shopping", spent: 120 },
  { cycle: "Oct", category: "Shopping", spent: -219.99 },
  { cycle: "Oct", category: "Groceries", spent: 340 },
];

test("a stacked bar chart may hold a negative part: it is drawn below the axis", () => {
  expect(codes("BarChart", { data: cycles, x: "cycle", y: "spent", by: "category", stacked: true })).toEqual([]);
});

test("a donut, a treemap or a stacked area with a negative part is sent back, with the way out", () => {
  const rows = [{ category: "Shopping", spent: -219.99 }, { category: "Groceries", spent: 340 }];
  const [donut] = chartChecks([block("Donut", { data: rows, label: "category", value: "spent" })]);
  expect(donut.code).toBe("negative_part");
  expect(donut.text).toContain("Shopping");
  expect(donut.text).toContain("<BarChart stacked>");
  expect(codes("Treemap", { data: rows, label: "category", value: "spent" })).toEqual(["fix:negative_part"]);
  expect(chartChecks([block("AreaChart", { data: cycles, x: "cycle", y: "spent", by: "category" })])[0].text).toContain("stacked areas cannot go below zero");
});

test("a sankey with a loop or a negative link goes back; a flow of several steps passes", () => {
  const flow = [
    { from: "Income", to: "Spending", amount: 6000 },
    { from: "Spending", to: "Groceries", amount: 2500 },
    { from: "Spending", to: "Eating out", amount: 1500 },
    { from: "Income", to: "Revolut", amount: 2000 },
    { from: "Income", to: "Left over", amount: 1200 },
  ];
  const props = { source: "from", target: "to", value: "amount" };
  expect(codes("Sankey", { data: flow, ...props })).toEqual([]);
  const loop = chartChecks([block("Sankey", { data: [...flow, { from: "Groceries", to: "Income", amount: 10 }], ...props })]);
  expect(loop[0].code).toBe("sankey_loop");
  expect(loop[0].text).toContain("Income → Spending → Groceries → Income");
  expect(codes("Sankey", { data: [...flow, { from: "Income", to: "Refunds", amount: -219.99 }], ...props })).toEqual(["fix:negative_part"]);
  expect(codes("Sankey", { data: [...flow, { from: "Income", to: "Income", amount: 5 }], ...props })).toEqual(["warn:sankey_self"]);
});
