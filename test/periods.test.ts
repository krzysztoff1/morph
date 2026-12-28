import { expect, test } from "bun:test";
import { countLike, fillPeriods, partialPeriods, timeAxis } from "../web/format.js";

const weeks = ["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-30", "2026-04-06"];

test("a week with no row becomes a 0 for a count", () => {
  const axis = timeAxis(weeks)!;
  expect(axis.unit).toBe("week");
  expect(axis.keys).toEqual(["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23", "2026-03-30", "2026-04-06"]);
  expect(fillPeriods(weeks, axis.keys, [4, 2, 7, 1, 3], countLike([4, 2, 7, 1, 3], "signups"))).toEqual([4, 2, 7, 0, 1, 3]);
});

test("a missing period of a measure that is not a count is a gap", () => {
  const months = ["2026-01-01", "2026-02-01", "2026-03-01", "2026-05-01"];
  const axis = timeAxis(months)!;
  expect(axis.unit).toBe("month");
  expect(fillPeriods(months, axis.keys, [1.5, 2.25, 3, 4])).toEqual([1.5, 2.25, 3, null, 4]);
  // Whole numbers with no count signal stay a gap too.
  expect(fillPeriods(months, axis.keys, [12, 9, 14, 11], countLike([12, 9, 14, 11], "avg_minutes"))).toEqual([12, 9, 14, null, 11]);
});

test("a count series fills every empty period, also a null inside its own rows", () => {
  const axis = timeAxis(weeks)!;
  expect(fillPeriods(weeks, axis.keys, [4, null, 7, 1, 3], true)).toEqual([4, 0, 7, 0, 1, 3]);
});

test("month text, timestamps at midnight and days keep their own form", () => {
  expect(timeAxis(["2026-01", "2026-02", "2026-04", "2026-05"])!.keys).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]);
  const days = timeAxis(["2026-03-01 00:00:00", "2026-03-02 00:00:00", "2026-03-03 00:00:00", "2026-03-05 00:00:00"])!;
  expect(days.unit).toBe("day");
  expect(days.keys[3]).toBe("2026-03-04 00:00:00");
});

test("no axis for categories that are not regular dates in order", () => {
  expect(timeAxis(["a", "b", "c"])).toBeNull();
  expect(timeAxis(["2026-03-09", "2026-03-02", "2026-03-16"])).toBeNull();
  expect(timeAxis(["2026-03-01", "2026-03-02"])).toBeNull();
  expect(timeAxis(["2026-03-01 10:15:00", "2026-03-02 10:15:00", "2026-03-03 10:15:00"])).toBeNull();
});

test("race days on Sundays a few weeks apart invent no weeks", () => {
  expect(timeAxis(["2026-03-08", "2026-03-15", "2026-03-29", "2026-04-12", "2026-05-03", "2026-05-24", "2026-06-07"])).toBeNull();
});

test("irregular days invent no days", () => {
  expect(timeAxis(["2026-03-01", "2026-03-04", "2026-03-11", "2026-03-12", "2026-03-30"])).toBeNull();
});

test("zero only with a count signal, never for a running total or a rank", () => {
  expect(countLike([3, 1, 4], "orders")).toBe(true);
  expect(countLike([3, 0, 4], "value")).toBe(true);
  expect(countLike([3, 1, 4], "value")).toBe(false);
  expect(countLike([0.5, 3], "count")).toBe(false);
  expect(countLike([null, null], "count")).toBe(false);
  // A running total never falls.
  expect(countLike([2, 5, 9, 14], "total_signups")).toBe(false);
  expect(countLike([1, 3, 2, 1], "rank")).toBe(false);
  expect(countLike([1, 3, 2, 0], "position")).toBe(false);
});

test("a first or last week that the data covers only in part is marked", () => {
  const axis = timeAxis(["2026-03-02", "2026-03-09", "2026-03-16"]);
  const partial = partialPeriods(axis, { min: "2026-03-05", max: "2026-03-18" });
  expect([...partial.keys()]).toEqual(["2026-03-02", "2026-03-16"]);
  expect(partialPeriods(axis, { min: "2026-03-02", max: "2026-03-22" }).size).toBe(0);
  const months = timeAxis(["2026-01-01", "2026-02-01", "2026-03-01"]);
  expect([...partialPeriods(months, { min: "2025-06-01", max: "2026-03-31" }).keys()]).toEqual([]);
  expect([...partialPeriods(months, { min: "2025-06-01", max: "2026-03-14" }).keys()]).toEqual(["2026-03-01"]);
});
