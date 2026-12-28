import { expect, test } from "bun:test";

test("many points of the same value stay small, so they do not hide the globe", async () => {
  // The module touches the document for the theme; a bare stand-in is enough.
  Object.assign(globalThis, { document: { documentElement: { dataset: {} }, querySelector: () => null, createElement: () => ({ setAttribute() {}, style: {} }) }, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  // @ts-expect-error: a plain browser module with no types.
  const { pointSize } = await import("../web/globe.js");
  expect(pointSize(100, 1, false)).toBe(7);
  expect(pointSize(2400, 1, false)).toBeGreaterThan(7);
  // One place holds nearly everything: the others can still be seen.
  expect(pointSize(2000, 0.001, false)).toBeGreaterThan(1.5);
  expect(pointSize(1096, 1, true)).toBeLessThan(2.5);
  expect(pointSize(30000, 1, true)).toBe(1.1);
});
