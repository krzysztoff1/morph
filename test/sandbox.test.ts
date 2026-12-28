// The sandbox runs the program of a board and gets the events of its controls (web/sandbox-runtime.js).
import { expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import * as dates from "../web/dates.js";

const SOURCE = await Bun.file(new URL("../web/sandbox-runtime.js", import.meta.url)).text();
const start = () => {
  const sent: any[] = [];
  const parent = { postMessage: (message: any) => sent.push(message) };
  let listen: (event: any) => void = () => {};
  const window: any = { parent, setTimeout, clearTimeout, addEventListener: (_: string, fn: any) => { listen = fn; } };
  new Function("window", "morphDates", SOURCE)(window, dates);
  const trees = () => sent.filter((message) => message.type === "tree");
  return { sent, send: (data: any) => listen({ source: parent, data }), last: () => trees().at(-1), wait: () => new Promise((resolve) => setTimeout(resolve, 20)) };
};
const ids = (value: any, out: number[] = []): number[] => {
  if (value && typeof value === "object") { if (typeof value.__fn === "number") out.push(value.__fn); else for (const item of Object.values(value)) ids(item, out); }
  return out;
};

test("an event runs the action of the board that was on the screen, also when the board was drawn again since", async () => {
  const box = start();
  // With a pick, one more button comes first, so every later action gets another number.
  box.send({ type: "program", seq: 1, code: `const [pick, setPick] = useState(null); const [done, setDone] = useState([]);
    return [pick ? h("Button", { label: "clear", onClick: () => setPick(null) }) : null, h("Button", { label: "pick", onClick: () => setPick("a") }), ...["a", "b", "c"].map((name) => h("Button", { label: name, onClick: () => setDone([...done, name]) })), h("Text", {}, "done:" + done.join())];` });
  await box.wait();
  const before = box.last();
  const [pick, a] = ids(before.tree);
  // One click, two events: the row, then the control in it. Both name the drawing that was clicked.
  box.send({ type: "event", id: pick, args: [], render: before.render });
  await box.wait();
  expect(box.last().render).toBeGreaterThan(before.render);
  box.send({ type: "event", id: a, args: [], render: before.render });
  await box.wait();
  expect(JSON.stringify(box.last().tree)).toContain("done:a");
});

test("a program can use both the map of places and the Map of JavaScript", async () => {
  const box = start();
  box.send({ type: "program", seq: 1, code: `const by = new Map([["a", 1]]); by.set("b", 2); return [h(Map, { zoom: 2 }), h("Text", {}, "size:" + by.size + (by instanceof Map))];` });
  await box.wait();
  const text = JSON.stringify(box.last().tree);
  expect(text).toContain('"t":"Map"');
  expect(text).toContain("size:2true");
});

const table = (box: any) => box.last().tree.find((node: any) => node.t === "TableView").p.rows.map((row: any[]) => row.map((cell) => cell.c.join("")));
test("a table column prints all its amounts with the same decimals, by name, by function and in JSX", async () => {
  const box = start();
  box.send({ type: "program", seq: 1, code: `const rows = [{ a: 2528.4, b: 12.5 }, { a: 526.72, b: 80 }];
    return [h(Board, { currency: "PLN" }), h(Table, { rows, columns: [{ key: "a", format: money }, { key: "a", format: (v, row) => money(v) + (row.b > 20 ? "!" : "") }, { key: "a", render: (row) => h(Strong, {}, money(row.a)) }, { key: "b", format: "money" }] })];` });
  await box.wait();
  const rows = box.last().tree.find((node: any) => node.t === "TableView").p.rows;
  expect(rows.map((row: any[]) => [row[0].c[0], row[1].c[0], row[2].c[0].c[0], row[3].c[0]])).toEqual([["2,528 zł", "2,528 zł", "2,528 zł", "12.50 zł"], ["527 zł", "527 zł!", "527 zł", "80.00 zł"]]);
  expect(table(box)).toHaveLength(2);
});

test("a chart's own format function runs in the sandbox: the host sends numbers and draws the texts", async () => {
  // @ts-expect-error: a plain browser module with no types.
  const { bindFormats, formatProblems, formatsWaiting, receiveFormats, resolveFormat, trackFormats } = await import("../web/formats.js");
  const box = start();
  bindFormats("b", box.send);
  const show = (code: string) => { box.send({ type: "program", seq: 1, code }); const { tree, render } = box.last(); trackFormats("b", tree, render); return tree.find((node: any) => node.t === "Cell").c[0].p; };
  const answer = async () => { await box.wait(); for (const message of box.sent.splice(0).filter((item: any) => item.type === "formatted")) receiveFormats("b", message); };
  const chart = (format: string) => `return [h(Board, { currency: "PLN" }), __cell("flow", 0, [h(Sankey, { data: [], format: ${format} })])];`;
  const props = show(chart("(v) => money(Math.round(v))"));
  expect(typeof props.format.__fn).toBe("number");
  const values = [2528.4, 526.72];
  // Until the texts come, plain numbers show.
  expect(values.map(resolveFormat(props.format, false, values))).toEqual(["2,528.4", "526.7"]);
  await answer();
  expect(values.map(resolveFormat(props.format, false, values))).toEqual(["2,528 zł", "527 zł"]);
  expect(formatsWaiting()).toBe(false);
  // The same board with other state: the old texts stay until the new ones come.
  const next = show(chart("(v) => money(v) + ' net'"));
  expect(resolveFormat(next.format, false, values)(526.72)).toBe("527 zł");
  await answer();
  expect(values.map(resolveFormat(next.format, false, values))).toEqual(["2,528 zł net", "527 zł net"]);
  expect(formatProblems("b")).toEqual([]);
  // A function that needs the row cannot work in a chart: it is reported, not hidden.
  const broken = show(chart("(v, row) => row.label"));
  resolveFormat(broken.format, false, values);
  await answer();
  expect(formatProblems("b")).toMatchObject([{ block: "flow", level: "fix" }]);
  expect(formatProblems("b")[0].text).toContain("the number only, not the row");
  show(chart('"currency"'));
  expect(formatProblems("b")[0].text).toContain('format="currency", which is no format');
});
