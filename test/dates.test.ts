import { expect, test } from "bun:test";
// @ts-expect-error: a plain browser script with no types.
import dates from "../web/dates.js";

const { isoDay, addDays, daysBetween, today } = dates;

test("days are ISO strings in and out, from a day, a timestamp or a Date", () => {
  expect(addDays("2026-12-10", 30)).toBe("2027-01-09");
  expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  expect(addDays(new Date(2026, 9, 25, 23, 30), 1)).toBe("2026-10-26");
  expect(addDays("2026-12-10 08:15:00", 0)).toBe("2026-12-10");
  expect(isoDay(new Date(2026, 11, 10))).toBe("2026-12-10");
  expect(isoDay("not a day")).toBe("–");
  expect(addDays("2026-12-10", Number.NaN)).toBe("–");
});

test("whole days between two days, across a change of clocks", () => {
  expect(daysBetween("2026-12-01", "2026-12-10")).toBe(9);
  expect(daysBetween("2026-12-10", "2026-12-01")).toBe(-9);
  expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
  expect(daysBetween("2026-10-24", new Date(2026, 9, 26))).toBe(2);
  expect(Number.isNaN(daysBetween("x", "2026-01-01"))).toBe(true);
  expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
