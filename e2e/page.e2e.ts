// The page in a real browser, on the ready-made demo board. Run it with: bun run test:page
// (once: bunx playwright install chromium-headless-shell). It has its own name, so a plain bun test leaves it out.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { startMorph } from "./server";

let morph: Awaited<ReturnType<typeof startMorph>>;
let browser: Browser;
let page: Page;
const card = (title: string) => page.locator(".ui-card", { hasText: title }).first();
const say = async (text: string) => { await page.locator(".composer textarea").fill(text); await page.keyboard.press("Enter"); };

beforeAll(async () => {
  [morph, browser] = await Promise.all([startMorph(), chromium.launch()]);
  await morph.morph(["demo", "--no-ai"]);
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6_000);
  await page.goto(`${morph.url}/?board=saas-demo`);
}, 60_000);
afterAll(async () => { await browser?.close(); await morph?.stop(); });

test("the demo board draws its blocks", async () => {
  await card("Revenue per country").waitFor();
  await card("Revenue per month").locator("canvas, svg").first().waitFor();
}, 30_000);

test("a change that fails says so, keeps the board, survives a reload and can be tried again", async () => {
  morph.says(null);
  await say("Show the countries as bars");
  const failed = page.locator(".msg--error");
  await failed.getByText("the model is away").waitFor();
  expect(await card("Revenue per country").isVisible()).toBe(true);
  // The board is written a moment after the turn.
  await page.waitForTimeout(800);
  await page.reload();
  await card("Revenue per country").waitFor();
  await page.keyboard.press("/");
  await failed.getByText("the model is away").waitFor();
  morph.says('@replace countries\n<Card title="Countries as bars">\n  <BarChart data={data.countries} x="country" y="revenue" />\n</Card>\n');
  await page.getByRole("button", { name: "Try again" }).click();
  await card("Countries as bars").waitFor();
  expect(await card("Revenue per month").isVisible()).toBe(true);
}, 40_000);

test("a request that the server never answers also ends with an error in the chat", async () => {
  await page.route("**/api/ask", (route) => route.abort());
  await say("Top 5 only");
  await page.locator(".msg--error").last().getByRole("button", { name: "Try again" }).waitFor();
  await page.unroute("**/api/ask");
}, 30_000);

test("a browser that once turned saving off no longer empties the boards", async () => {
  await page.evaluate(() => localStorage.setItem("morph-save", "off"));
  await page.reload();
  await card("Countries as bars").waitFor();
  expect(JSON.parse(await morph.morph(["board", "get", "saas-demo", "--json"])).version).toBeGreaterThan(0);
}, 30_000);

test("the exported file opens without the server", async () => {
  await page.reload();
  await card("Countries as bars").waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export" }).click()]);
  const path = join(morph.home, "export.html");
  await download.saveAs(path);
  const file = await browser.newPage();
  await file.goto(`file://${path}`);
  await file.locator(".ui-card", { hasText: "Countries as bars" }).first().waitFor({ timeout: 15_000 });
  await file.close();
}, 40_000);

test("a block made from a result that was cut at the row limit is marked, until the rows fit", async () => {
  const rows = (count: number) => JSON.stringify(Array.from({ length: count }, (_, id) => ({ id, amount: 1 })));
  await morph.morph(["data", "push", "many", "sales"], rows(40_001));
  await morph.morph(["query", "many", "select * from sales", "--name", "sales"]);
  await morph.morph(["board", "write", "many"], '@cell total\n<Card title="All sales">\n  <Table rows={data.sales} limit={5} />\n</Card>\n');
  await page.goto(`${morph.url}/?board=many`);
  await card("All sales").waitFor();
  const mark = page.locator(".tilemark", { hasText: "Made from part of the rows" });
  await mark.waitFor();
  await morph.morph(["data", "push", "many", "sales"], rows(40_002));
  await page.waitForTimeout(500);
  expect(await mark.isVisible()).toBe(true);
  await morph.morph(["data", "push", "many", "sales"], rows(10));
  await mark.waitFor({ state: "detached" });
}, 60_000);

test("morph recipe review: one dialog for all waiting recipes, and the command line gets the answer", async () => {
  const command = (table: string) => `set -eu\ncat <<'CSV'\nname\n${table}\nCSV`;
  const add = (table: string, text = command(table)) => morph.morph(["recipe", "add", "many", table, "--every", "1h", "--format", "csv", "--", text]);
  const review = (wait = "20") => morph.morph(["recipe", "review", "many", "--json", "--wait", wait]).then((out) => JSON.parse(out), (error) => String(error));
  const waits = async () => JSON.parse(await morph.morph(["recipe", "list", "many", "--json"])).filter((item: any) => item.approval !== "approved").map((item: any) => item.id);
  for (const table of ["orders", "plans", "users"]) await add(table);
  const dialog = page.locator(".modal__box");
  const approve = dialog.getByRole("button", { name: /^Approve/ });

  // No: nothing is approved, and the command ends at once.
  let answer = review();
  await dialog.waitFor();
  expect(await approve.isDisabled()).toBe(true);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await answer).toContain('"declined"');
  expect(await waits()).toEqual(["orders", "plans", "users"]);

  // Yes to two of three. The shared lines show once.
  answer = review();
  await dialog.waitFor();
  expect(await dialog.locator("pre", { hasText: "set -eu" }).count()).toBe(1);
  await dialog.getByRole("checkbox").nth(2).uncheck();
  await dialog.getByRole("button", { name: "Approve 2 and run" }).click();
  expect(await answer).toContain('"declined"');
  expect(await waits()).toEqual(["users"]);

  // A command that changes while the dialog is open is not approved by the click.
  answer = review();
  await dialog.waitFor();
  await add("users", "echo changed");
  await page.waitForTimeout(1000);
  expect(await dialog.textContent()).not.toContain("echo changed");
  await approve.click();
  await answer;
  expect(await waits()).toEqual(["users"]);

  // The link that opens when no page is open shows the dialog too, and a yes ends the command with success.
  await add("users");
  await page.goto(`${morph.url}/?board=many&review`);
  await dialog.waitFor();
  answer = review();
  await approve.click();
  expect((await answer).status).toBe("approved");
  expect(await waits()).toEqual([]);
}, 60_000);
