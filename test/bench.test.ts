// The benchmark's own arithmetic: a case with a trap must have a plain value that is wrong, and a clean one must not.
import { expect, test } from "bun:test";
import { CASES } from "../bench/cases";
import { isCorrect, readHeadline } from "../bench/run";

test("a plain query fails every trap case and passes every clean case", () => {
  expect(new Set(CASES.map((item) => item.id)).size).toBe(CASES.length);
  for (const item of CASES) expect([item.id, isCorrect(item.naive, item.truth)]).toEqual([item.id, item.group === "clean"]);
});

test("the headline is the last one given, with or without separators and marks", () => {
  expect(readHeadline("HEADLINE: 1\ntext\n**HEADLINE: 1,234.50**")).toBe(1234.5);
  expect(readHeadline("HEADLINE: -3")).toBe(-3);
  expect(readHeadline("HEADLINE: unavailable")).toBeNull();
});
