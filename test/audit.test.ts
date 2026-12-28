import { expect, test } from "bun:test";
import type { Session } from "../src/agent";
import { auditBoard, auditInput, currentAudit, refreshGaps, tablesIn, type JsonCall } from "../src/audit";
import type { Trap } from "../src/profile";

const session = (): Session => ({
  id: "s", source: "shop", responseId: null, versions: [],
  cells: [
    { name: "board", source: "<Board title=\"Shop\" />" },
    { name: "revenue", source: "<Card title=\"Revenue\"><Stat label=\"Revenue\" value={data.revenue[0]?.total} /></Card>" },
    { name: "adoption", source: "<Card title=\"Adoption rate\"><BarChart data={data.features} /></Card>" },
  ],
  tables: new Map([
    ["revenue", { columns: ["total"], rows: [[26793]], sql: "SELECT sum(price_cents) / 100 AS total FROM orders WHERE status = 'paid'", title: "Revenue", ms: 3 }],
    ["features", { columns: ["feature", "n"], rows: [["gallery", 905], ["notes", 890]], sql: "SELECT 'gallery' AS feature, count(*) FILTER (WHERE enable_gallery) AS n FROM profiles", title: "Features", ms: 2 }],
  ]),
});
const traps: Trap[] = [
  { table: "orders", column: "price_cents", kind: "sibling", sibling: "discounted_price_cents", note: "`discounted_price_cents` is filled on 7% of rows" },
  { table: "profiles", column: "enable_gallery", kind: "default", note: "99% true: likely a default, not a sign of use" },
  { table: "users", column: "demo", kind: "default", note: "not read by any block" },
];
const views = [
  { name: "revenue", title: "Revenue", subtitle: "", numbers: ["Revenue"] },
  { name: "adoption", title: "Adoption rate", subtitle: "", numbers: [] },
];
const answer = (names: string[]) => ({
  blocks: names.map((name) => ({
    name, verdict: name === "adoption" ? "wrong" : "warn", definition: `definition of ${name}`, problem: "p", fix: "f", numbers: [],
    alternative: name === "revenue" ? { query: "revenue", label: "paid price", sql: "SELECT sum(coalesce(discounted_price_cents, price_cents)) / 100 AS total FROM orders" } : null,
  })).concat([{ name: "ghost", verdict: "ok", definition: "x", problem: "", fix: "", numbers: [], alternative: null } as any]),
});

test("the tables a query reads", () => {
  expect(tablesIn("SELECT * FROM orders o JOIN \"profiles\" p ON true", ["orders", "profiles", "users", "order"])).toEqual(["orders", "profiles"]);
});

test("the audit input holds titles, SQL, first rows and only the trap notes of tables that are read", () => {
  const text = auditInput(session(), views, traps, ["orders", "profiles", "users"], ["Revenue uses the discounted price."]);
  expect(text).toContain("## block adoption");
  expect(text).toContain("title: Adoption rate");
  expect(text).toContain("SELECT sum(price_cents)");
  expect(text).toContain("26793");
  expect(text).toContain("orders.price_cents: `discounted_price_cents`");
  expect(text).toContain("profiles.enable_gallery: 99% true");
  expect(text).not.toContain("users.demo");
  expect(text).toContain("Revenue uses the discounted price.");
});

test("only changed blocks go to the model, and an unchanged block keeps its audit", async () => {
  const board = session();
  const calls: string[][] = [];
  const call = async ({ user }: JsonCall) => {
    const names = [...user.matchAll(/## block (\w+)/g)].map((match) => match[1]);
    calls.push(names);
    return answer(names) as any;
  };
  const first = await auditBoard(board, views, traps, ["orders", "profiles"], [], false, call);
  expect(Object.keys(first.blocks).sort()).toEqual(["adoption", "revenue"]);
  expect(first.blocks.adoption.verdict).toBe("wrong");
  expect(first.blocks.revenue.alternative?.label).toBe("paid price");
  // Nothing changed: no model call.
  await auditBoard(board, views, traps, ["orders", "profiles"], [], false, call);
  expect(calls.length).toBe(1);
  // One cell changes: only that block is audited again.
  board.cells[2] = { name: "adoption", source: "<Card title=\"Profiles with the gallery on\"><BarChart data={data.features} /></Card>" };
  expect(Object.keys(currentAudit(board)!.blocks)).toEqual(["revenue"]);
  await auditBoard(board, views, traps, ["orders", "profiles"], [], false, call);
  expect(calls[1]).toEqual(["adoption"]);
  expect(Object.keys(currentAudit(board)!.blocks).sort()).toEqual(["adoption", "revenue"]);
});

test("a cell that changes while the model reads it keeps no old verdict", async () => {
  const board = session();
  const call = async ({ user }: JsonCall) => {
    // A turn rewrites the block while the audit waits for the model.
    board.cells = board.cells.map((cell) => (cell.name === "adoption" ? { name: "adoption", source: "<Card title=\"Profiles with the gallery on\" />" } : cell));
    return answer([...user.matchAll(/## block (\w+)/g)].map((match) => match[1])) as any;
  };
  const audit = await auditBoard(board, views, traps, ["orders", "profiles"], [], false, call);
  expect(Object.keys(audit.blocks)).toEqual(["revenue"]);
  // The next audit asks about the changed block again.
  const asked: string[][] = [];
  await auditBoard(board, views, traps, ["orders", "profiles"], [], false, async ({ user }: JsonCall) => {
    const names = [...user.matchAll(/## block (\w+)/g)].map((match) => match[1]);
    asked.push(names);
    return answer(names) as any;
  });
  expect(asked).toEqual([["adoption"]]);
});

test("an older audit never replaces a newer one", async () => {
  const board = session();
  let release: () => void = () => {};
  const slow = (async () => auditBoard(board, views, traps, [], [], true, async ({ user }: JsonCall) => {
    await new Promise<void>((resolve) => { release = resolve; });
    return { blocks: [...user.matchAll(/## block (\w+)/g)].map((match) => ({ name: match[1], verdict: "wrong", definition: "old", problem: "p", fix: "f", numbers: [], alternative: null })) } as any;
  }))();
  await Bun.sleep(1);
  await auditBoard(board, views, traps, [], [], true, async ({ user }: JsonCall) => answer([...user.matchAll(/## block (\w+)/g)].map((match) => match[1])) as any);
  release();
  await slow;
  expect(currentAudit(board)!.blocks.revenue.definition).toBe("definition of revenue");
});

test("a gap holds only for the rows it was measured on, and is measured again on new rows", async () => {
  const board = session();
  const trap: Trap = { table: "orders", column: "price_cents", kind: "sibling", sibling: "discounted_price_cents", note: "" };
  let paid = 26243.5;
  const run = async () => ({ columns: ["total"], rows: [[paid]] });
  await auditBoard(board, views, [trap], ["orders", "profiles"], [], false, async ({ user }: JsonCall) => answer([...user.matchAll(/## block (\w+)/g)].map((match) => match[1])) as any, run);
  expect(currentAudit(board)!.blocks.revenue.gap).toMatchObject({ base: { value: 26793 }, alt: { value: 26243.5 } });
  // New rows (a range, a refreshed file): the old gap no longer holds.
  board.tables.set("revenue", { ...board.tables.get("revenue")!, rows: [[1000]] });
  expect(currentAudit(board)!.blocks.revenue.gap).toBeNull();
  paid = 950;
  await refreshGaps(board, [trap], ["orders", "profiles"], run);
  expect(currentAudit(board)!.blocks.revenue.gap).toMatchObject({ base: { value: 1000 }, alt: { value: 950 }, differs: true });
});
