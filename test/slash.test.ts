// "/" on a block and the morph (web/slash.js, web/swarm.js): the parts that need no browser. The browser part, "/" on
// each kind of block, is not part of this repository.
import { afterAll, beforeAll, expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import { isTyping, pointedBlock } from "../web/slash.js";

let marksIn: any, pair: any, standsOut: any;
beforeAll(async () => {
  // The theme touches the document when it loads; a bare stand-in is enough here.
  Object.assign(globalThis, { document: { documentElement: { dataset: {} }, querySelector: () => null, createElement: () => ({ setAttribute() {}, style: {} }) }, localStorage: { getItem: () => null, setItem() {} } });
  // @ts-expect-error: a plain browser module with no types.
  ({ marksIn, pair, standsOut } = await import("../web/swarm.js"));
});
afterAll(() => { for (const name of ["document", "localStorage"]) delete (globalThis as any)[name]; });

test("/ is typed in a text field, and is a command after a click on a slider, a switch or a button", () => {
  for (const target of [{ tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "INPUT", type: "text" }, { tagName: "INPUT", type: "search" }, { tagName: "INPUT" }, { tagName: "DIV", isContentEditable: true }]) expect(isTyping(target)).toBe(true);
  for (const target of [{ tagName: "INPUT", type: "range" }, { tagName: "INPUT", type: "checkbox" }, { tagName: "BUTTON" }, { tagName: "CANVAS" }, { tagName: "BODY" }, null]) expect(isTyping(target)).toBe(false);
});

test("the pointed block is the hovered one; a block behind a zoomed one is not pointed at", () => {
  const tile = (cell: string, inert = false) => ({ dataset: { cell }, hasAttribute: (name: string) => name === "inert" && inert });
  expect(pointedBlock({ querySelectorAll: () => [tile("trend")] })).toBe("trend");
  expect(pointedBlock({ querySelectorAll: () => [tile("zoomed"), tile("behind", true)] })).toBe("zoomed");
  expect(pointedBlock({ querySelectorAll: () => [] })).toBeNull();
});

test("a filled area is read as cells that touch, a thin line as small marks, and the card's own grey as nothing", () => {
  const width = 24, height = 12, pixels = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, color: number[]) => pixels.set(color, (y * width + x) * 4);
  for (let y = 0; y < 12; y += 1) for (let x = 0; x < 12; x += 1) paint(x, y, [41, 151, 255, 255]);
  for (let x = 12; x < 24; x += 1) paint(x, 3, [255, 149, 92, 255]);
  const marks = marksIn(pixels, width, height, 6, 28);
  expect(marks).toHaveLength(6);
  expect(marks.filter((mark: any) => mark.h >= 6)).toHaveLength(4);
  const line = marks.filter((mark: any) => mark.h < 6);
  expect(line.every((mark: any) => mark.y === 3.5 && mark.c[0] === 255)).toBe(true);
  expect(standsOut(28, 28, 30, 255, 28.7)).toBe(false);
  expect(standsOut(110, 110, 115, 255, 28.7)).toBe(true);
});

test("each mark of the new block gets a particle, and no old mark is lost", () => {
  const list = (count: number) => Array.from({ length: count }, (_, index) => ({ x: (index * 37) % 101, y: (index * 11) % 53, index }));
  for (const [from, to] of [[5, 40], [40, 5], [12, 12], [1, 900]]) {
    const pairs = pair(list(from), list(to));
    expect(pairs).toHaveLength(Math.max(from, to));
    expect(new Set(pairs.map((item: any) => item[0].index)).size).toBe(from);
    expect(new Set(pairs.map((item: any) => item[1].index)).size).toBe(to);
    expect(pairs.filter((item: any) => !item[2])).toHaveLength(from);
  }
  expect(pair([], list(3))).toEqual([]);
});
