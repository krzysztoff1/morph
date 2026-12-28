import { expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import { resolveFormat } from "../web/format.js";

test("the place of an axis tick is not read as the number of decimals", () => {
  const write = resolveFormat("pct", true) as (value: number, place: number) => string;
  expect([0, 0.3, 0.6, 0.9].map(write)).toEqual(["0%", "30%", "60%", "90%"]);
});

test("amounts that are read together get the same decimals", () => {
  const write = (values: number[]) => values.map(resolveFormat({ __fmt: "money", currency: "PLN" }, false, values) as (value: number) => string);
  expect(write([2528.4, 526.72])).toEqual(["2,528 zł", "527 zł"]);
  expect(write([526.72, 80])).toEqual(["526.72 zł", "80.00 zł"]);
  expect(write([526, 80])).toEqual(["526 zł", "80 zł"]);
  // An amount that would read as 0 keeps the decimals of all.
  expect(write([2528.4, 0.4])).toEqual(["2,528.40 zł", "0.40 zł"]);
  // One value in a text: as before.
  const alone = resolveFormat({ __fmt: "money", currency: "PLN" }) as (value: number) => string;
  expect([2528.4, 526.72].map(alone)).toEqual(["2,528 zł", "526.72 zł"]);
});
