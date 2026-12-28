import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, slug } from "../src/boards";

const dir = mkdtempSync(join(tmpdir(), "morph-boards-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a board id is a slug of its name, and a taken id gets a number", async () => {
  expect(slug("Formula 1 — Seasons!")).toBe("formula-1-seasons");
  const store = createStore(join(dir, "home"));
  const one = await store.create("Sales");
  const two = await store.create("Sales");
  expect([one.id, two.id]).toEqual(["sales", "sales-2"]);
  expect(store.has("sales")).toBe(true);
  store.setMeta("sales-2", { pinned: true });
  expect(store.list().map((meta) => meta.id)).toEqual(["sales-2", "sales"]);
  // Meta and the program live in one file; a write of one keeps the other.
  store.write("sales", { app: { name: "x", pages: [] } });
  store.setMeta("sales", { name: "Renamed" });
  expect(store.read("sales")).toMatchObject({ meta: { name: "Renamed" }, app: { name: "x" } });
  expect(store.remove("sales")).toBe(true);
  expect(store.has("sales")).toBe(false);
});
