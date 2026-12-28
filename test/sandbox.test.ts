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
  return { send: (data: any) => listen({ source: parent, data }), last: () => trees().at(-1), wait: () => new Promise((resolve) => setTimeout(resolve, 20)) };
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
