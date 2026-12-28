// Alerts: a notice when a number crosses its limit, when a recipe starts to fail, and when a data check starts to fail.
import { expect, test } from "bun:test";
import { checkAlert, makeAlert, newFindings, readValue, type Alert } from "../src/alerts";
import { notifyCommand } from "../src/notify";

const gives = (value: unknown) => async () => ({ columns: ["n"], rows: [[value]] });
const step = async (alert: Alert, value: unknown) => checkAlert(alert, gives(value) as any);

test("a notice comes once per crossing, and once when the number is back", async () => {
  let alert = makeAlert({ name: "Refund rate", when: "above", limit: 5, sql: "select 1" }, []);
  const said: (string | null)[] = [];
  for (const value of [4, 5, 5.5, 6, 3]) { const done = await step(alert, value); alert = done.alert; said.push(done.notice?.text ?? null); }
  expect(said).toEqual([null, null, "Refund rate is 5.5: above 5.", null, "Refund rate is 3: no longer above 5."]);
});

test("SQL that stops giving one number is reported, never read as zero", async () => {
  const alert = makeAlert({ name: "Orders", when: "below", limit: 10, sql: "select 1" }, []);
  expect((await step(alert, 20)).alert.state).toBe("ok");
  const broken = await step(alert, null);
  expect(broken.alert.state).toBe("broken");
  expect(broken.notice!.text).toContain("cannot be checked");
  expect((await step(broken.alert, 20)).notice!.text).toBe("Orders can be checked again: it is 20.");
  for (const rows of [[], [[1], [2]], [[""]], [["abc"]]]) expect(() => readValue({ rows })).toThrow();
});

test("an alert needs a name, one limit and SQL", () => {
  for (const input of [{ when: "above", limit: 1, sql: "select 1" }, { name: "a", limit: 1, sql: "select 1" }, { name: "a", when: "above", sql: "select 1" }, { name: "a", when: "above", limit: "", sql: "select 1" }, { name: "a", when: "above", limit: 1 }]) expect(() => makeAlert(input, [])).toThrow();
  expect(makeAlert({ name: "Low stock!", when: "below", limit: "-2.5", sql: "select 1;" }, [])).toMatchObject({ id: "low-stock", limit: -2.5, sql: "select 1" });
});

test("only a check that the block did not have before is news; a partial month is not", () => {
  const item = (block: string, code: string, text = code) => ({ block, query: "q", level: "warn" as const, code, text });
  expect(newFindings([item("a", "exclude", "8 rows")], [item("a", "exclude", "9 rows"), item("a", "currencies"), item("a", "currencies", "again"), item("b", "partial")]).map((entry) => `${entry.block}:${entry.code}`)).toEqual(["a:currencies"]);
});

test("the desktop command takes the text as an argument, with no control characters", () => {
  const text = 'x" & (do shell script "id")\n\u001b[31m';
  const command = notifyCommand({ title: "Morph", text }, "darwin")!;
  expect(command.at(-1)).toBe('x" & (do shell script "id") [31m');
  expect(command.filter((part) => part.includes("do shell script"))).toHaveLength(1);
  expect(notifyCommand({ title: "a", text: "b" }, "win32")).toBeNull();
});
