// The board layout: the hierarchy of the top screen and the detail section below it.
import { describe, expect, test } from "bun:test";
// @ts-expect-error: a plain browser module with no types.
import { arrange, draft, farFrom, PLACES, COLUMNS, ROWS, SIZES } from "../web/layout.js";

type Slot = { c: number; r: number; w: number; h: number; section: "top" | "detail" };
type Plan = { slots: Map<string, Slot>; detail: { start: number; end: number } | null };

const item = (name: string, size: keyof typeof SIZES, stats = 0) => {
  const [weight, shape] = SIZES[size];
  return { name, size, stats, base: weight, scale: 1, weight, shape };
};
const screen = (width: number, height: number) => ({ w: width / COLUMNS, h: height / ROWS });
const share = (plan: Plan, name: string) => { const slot = plan.slots.get(name)!; return (slot.w * slot.h) / (COLUMNS * ROWS); };
const LAPTOP = screen(1560, 860);

describe("the top screen", () => {
  test("one hero takes about a third of the screen", () => {
    const plan: Plan = arrange([item("trend", "hero"), item("kpis", "strip", 4), item("a", "normal"), item("b", "normal"), item("c", "small"), item("d", "normal")], LAPTOP);
    expect(share(plan, "trend")).toBeGreaterThan(0.27);
    expect(share(plan, "trend")).toBeLessThan(0.42);
    expect(plan.detail).toBeNull();
  });

  test("two heroes take about a quarter each", () => {
    const plan: Plan = arrange([item("left", "hero"), item("right", "hero"), item("kpis", "strip", 4), item("a", "normal"), item("b", "normal"), item("c", "small")], LAPTOP);
    for (const name of ["left", "right"]) {
      expect(share(plan, name)).toBeGreaterThan(0.18);
      expect(share(plan, name)).toBeLessThan(0.33);
    }
  });

  test("the hero is the largest block, also with many supporting blocks", () => {
    const supporting = ["a", "b", "c", "d", "e"].map((name) => item(name, "normal"));
    const plan: Plan = arrange([item("trend", "hero"), item("kpis", "strip", 5), ...supporting], LAPTOP);
    for (const other of supporting) expect(share(plan, "trend")).toBeGreaterThan(share(plan, other.name) * 1.8);
  });

  test("every top block stays inside one screen", () => {
    const plan: Plan = arrange([item("kpis", "banner", 6), item("trend", "hero"), item("a", "normal"), item("b", "small"), item("rank", "column")], LAPTOP);
    for (const slot of plan.slots.values()) {
      expect(slot.section).toBe("top");
      expect(slot.c + slot.w).toBeLessThanOrEqual(COLUMNS);
      expect(slot.r + slot.h).toBeLessThanOrEqual(ROWS);
    }
  });
});

describe("the detail section", () => {
  test("detail blocks go below the top screen, two half-width blocks per row", () => {
    const plan: Plan = arrange([item("trend", "hero"), item("kpis", "strip", 4), item("a", "normal"), item("table", "detail_full"), item("dist", "detail"), item("cohort", "detail")], LAPTOP, { divider: 1 });
    const table = plan.slots.get("table")!;
    const dist = plan.slots.get("dist")!;
    const cohort = plan.slots.get("cohort")!;
    expect(plan.detail!.start).toBe(ROWS + 1);
    expect(table).toMatchObject({ section: "detail", c: 0, r: ROWS + 1, w: COLUMNS });
    expect(dist).toMatchObject({ section: "detail", c: 0, w: COLUMNS / 2, r: table.r + table.h });
    expect(cohort).toMatchObject({ section: "detail", c: COLUMNS / 2, w: COLUMNS / 2, r: dist.r });
    expect(plan.detail!.end).toBe(dist.r + dist.h);
  });

  test("a half-width block with no partner takes the full row", () => {
    const plan: Plan = arrange([item("trend", "hero"), item("a", "normal"), item("dist", "detail"), item("table", "detail_full")], LAPTOP);
    expect(plan.slots.get("dist")).toMatchObject({ c: 0, w: COLUMNS });
    expect(plan.slots.get("table")).toMatchObject({ c: 0, w: COLUMNS });
  });

  test("a board of only detail blocks still has a top screen", () => {
    const plan: Plan = arrange([item("table", "detail_full"), item("dist", "detail")], LAPTOP);
    expect(plan.slots.get("table")!.section).toBe("top");
    expect(plan.slots.get("dist")!.section).toBe("detail");
  });
});

describe("when the top does not fit", () => {
  test("the last supporting blocks move below the fold; the key numbers and the hero stay on top", () => {
    const supporting = Array.from({ length: 12 }, (_, index) => item(`s${index}`, "normal"));
    const plan: Plan = arrange([item("trend", "hero"), item("kpis", "strip", 4), ...supporting], screen(1100, 640));
    expect(plan.slots.get("trend")!.section).toBe("top");
    expect(plan.slots.get("kpis")!.section).toBe("top");
    const below = supporting.filter((block) => plan.slots.get(block.name)!.section === "detail").map((block) => block.name);
    expect(below.length).toBeGreaterThan(0);
    // The blocks that move keep their reading order, and they are the last ones.
    expect(below).toEqual(supporting.slice(supporting.length - below.length).map((block) => block.name));
    // Every block on the top screen stays readable (280 x 164 pixels, less the gap).
    const unit = screen(1100, 640);
    for (const [name, slot] of plan.slots) {
      if (slot.section !== "top" || name === "kpis") continue;
      expect(slot.w * unit.w - 12).toBeGreaterThanOrEqual(280);
      expect(slot.h * unit.h - 12).toBeGreaterThanOrEqual(164);
    }
  });

  test("declared detail blocks come after the blocks that overflowed", () => {
    const supporting = Array.from({ length: 12 }, (_, index) => item(`s${index}`, "normal"));
    const plan: Plan = arrange([item("trend", "hero"), ...supporting, item("table", "detail_full")], screen(1100, 640));
    const table = plan.slots.get("table")!;
    for (const block of supporting) {
      const slot = plan.slots.get(block.name)!;
      if (slot.section === "detail") expect(slot.r).toBeLessThan(table.r);
    }
  });
});

describe("a first board while it is written", () => {
  const arriving = [item("kpis", "strip", 4), item("trend", "hero"), ...["a", "b", "c", "d", "e", "f", "g"].map((name) => item(name, "normal"))];

  test("a block keeps its place when more blocks arrive", () => {
    const places = new Map<string, string>();
    for (let count = 1; count <= arriving.length; count++) for (const [name, slot] of draft(arriving.slice(0, count), { divider: 1 }).slots) {
      places.set(name, places.get(name) ?? JSON.stringify(slot));
      expect(JSON.stringify(slot)).toBe(places.get(name)!);
    }
    expect(places.size).toBe(arriving.length);
  });

  test("the key numbers and the first chart get their own places, whichever comes first", () => {
    for (const order of [arriving, [arriving[1], arriving[0], ...arriving.slice(2)]]) {
      const { slots } = draft(order);
      expect(slots.get("trend")).toMatchObject({ c: 0, r: 0, w: 35, h: 16 });
      expect(slots.get("kpis")).toMatchObject({ c: 35, r: 0, w: 25, h: 6 });
    }
  });

  test("the places fill the screen and the free ones are given back", () => {
    expect(PLACES.reduce((sum: number, place: Slot) => sum + place.w * place.h, 0)).toBe(COLUMNS * ROWS);
    expect(draft(arriving.slice(0, 2)).open.length).toBe(PLACES.length - 2);
    expect(draft(arriving).open.length).toBe(0);
  });

  test("a block is far from a place that it hardly shares", () => {
    const at = { c: 0, r: 0, w: 30, h: 12 };
    expect(farFrom(at, { c: 0, r: 0, w: 20, h: 16 })).toBe(false);
    expect(farFrom(at, { c: 30, r: 12, w: 30, h: 12 })).toBe(true);
  });
});

test("the top section keeps five blocks on a 1280 by 800 screen, with the title and the note above it", () => {
  // The board's box there: 800 px less the bar, the head and the chat field.
  const unit = { w: 1264 / COLUMNS, h: 615 / ROWS };
  const items = [item("numbers", "banner", 5), item("flow", "hero"), item("leaders", "tall"), item("bars", "normal"), item("pace", "wide"), item("list", "detail_full")];
  const { slots } = arrange(items, unit, { divider: 44 / unit.h });
  expect([...slots].filter(([, slot]: any) => slot.section === "top").map(([name]: any) => name).sort()).toEqual(["bars", "flow", "leaders", "numbers", "pace"]);
});
