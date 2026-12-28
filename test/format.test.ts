import { expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import { resolveFormat } from "../web/format.js";

test("the place of an axis tick is not read as the number of decimals", () => {
  const write = resolveFormat("pct", true) as (value: number, place: number) => string;
  expect([0, 0.3, 0.6, 0.9].map(write)).toEqual(["0%", "30%", "60%", "90%"]);
});
