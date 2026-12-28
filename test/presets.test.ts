// A preset is held to the analyst's hierarchy, whatever the model returns.
import { expect, test } from "bun:test";
import { shapePreset } from "../src/presets";

test("a preset keeps at most 2 heroes, 5 supporting views and 4 detail views", () => {
  const preset = shapePreset({ title: "Weather", goal: "Compare cities.", kind: "time", question: "Which city is mildest?", hero: ["a", "b", "c"], support: ["1", "2", "3", "4", "5", "6", "7"], detail: ["x", "y", "z", "w", "v"] });
  expect(preset.hero).toEqual(["a", "b"]);
  expect(preset.support).toEqual(["1", "2", "3", "4", "5"]);
  expect(preset.detail).toEqual(["x", "y", "z", "w"]);
  expect(preset.blocks).toEqual([...preset.hero, ...preset.support, ...preset.detail]);
});

test("a plan with no hero takes its first supporting view as the hero", () => {
  const preset = shapePreset({ title: "Sales", goal: "g", kind: "nonsense", question: "q?", hero: [], support: ["Revenue trend", "Mix"], detail: [] });
  expect(preset.hero).toEqual(["Revenue trend"]);
  expect(preset.support).toEqual(["Mix"]);
  expect(preset.kind).toBe("overview");
});
