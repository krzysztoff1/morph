// Rules, views and lookup tables of one board on the data of another (src/like.ts): what is mapped, what is left out.
import { expect, test } from "bun:test";
import { mapTables, mapViews, namesIn, renameTables } from "../src/like";

const table = (name: string, fields: string) => ({ name, fields: fields.split(" ").map((field) => { const [column, kind = "text"] = field.split(":"); return { name: column, kind }; }) });
const BANK = "paid_on:date shop amount:number";

test("a table is mapped by its columns, and the notes say why one is not", () => {
  expect([...mapTables([table("sep", BANK)], [table("oct", "shop amount:number paid_on:date"), table("notes", "text")]).map]).toEqual([["sep", "oct"]]);
  const none = mapTables([table("sep", BANK)], [table("oct", "paid_on:date shop value:number")]);
  expect(none.map.size).toBe(0);
  expect(none.notes[0]).toBe("table sep: no table has the same columns (oct lacks amount and also has value)");
  expect(mapTables([table("sep", BANK)], [table("oct", "paid_on:date shop amount")]).notes[0]).toContain("amount was number, now text");
  // Two that fit are not one that fits.
  expect(mapTables([table("sep", BANK)], [table("oct", BANK), table("nov", BANK)])).toMatchObject({ notes: ["table sep: oct and nov both have its columns, so it is not clear which one replaces it"] });
  expect(mapTables([table("sep", BANK)], [table("oct", BANK), table("sep", BANK)]).map.get("sep")).toBe("sep");
  // sep union aug on one new table would count each row twice.
  const twice = mapTables([table("aug", BANK), table("sep", BANK)], [table("oct", BANK)]);
  expect(twice.map.size).toBe(0);
  expect(twice.notes).toHaveLength(2);
});

test("only names change in the SQL: not texts, comments or longer names", () => {
  const map = new Map([["sep", "oct 2"]]);
  expect(renameTables(`select SEP.shop, 'sep' as x, sep_total from "sep" -- sep\n/* sep */ join seps using (id)`, map)).toBe(`select "oct 2".shop, 'sep' as x, sep_total from "oct 2" -- sep\n/* sep */ join seps using (id)`);
  expect([...namesIn("select 'a' from \"B c\" -- d")]).toEqual(["select", "from", "b c"]);
  expect(renameTables("select * from sprzedaż_wrz", new Map([["sprzedaż_wrz", "x"]]))).toBe('select * from "x"');
});

test("a view that cannot be mapped or run is left out with all that read it", async () => {
  const view = (name: string, sql: string) => ({ name, sql, at: "" });
  const info = (name: string, columns: string, rows = 5, error?: string) => ({ name, sql: "", columns: columns.split(" ").map((column) => ({ name: column, type: "X" })), rows, ...(error ? { error } : {}) });
  const views = [view("spend", "select shop from sep where d > '2026-09-10'"), view("other", "select a from lost"), view("top", "select a from other"), view("named", "select shop from shop"), view("fails", "select shop from sep, sep s"), view("star", "select * from sep"), view("empty", "select shop from sep where shop = 'x'")];
  const answers: Record<string, any> = { spend: info("spend", "shop"), fails: info("fails", "", 0, "Binder Error"), star: info("star", "shop extra"), empty: info("empty", "shop", 0) };
  const { kept, notes } = await mapViews({
    views, before: views.map((item) => info(item.name, item.name === "star" ? "shop amount" : item.name === "fails" ? "" : ["other", "top"].includes(item.name) ? "a" : "shop")),
    old: [table("sep", BANK), table("lost", "a b"), table("shop", "id shop")], carried: [], map: new Map([["sep", "oct"], ["shop", "shops"]]), taken: ["oct", "shops"], own: [],
    describe: async (list) => list.map((item) => answers[item.name]),
  });
  expect(kept.map((item) => [item.name, item.sql])).toEqual([["spend", `select shop from "oct" where d > '2026-09-10'`], ["empty", `select shop from "oct" where shop = 'x'`]]);
  const text = notes.join("\n");
  for (const part of ["view other was not copied: it reads lost", "view top was not copied: it reads the view other", "view named was not copied: shop is the name of a table and of a column", "view fails was not copied: it does not run", "view star was not copied: it would give other columns", "view empty gives no rows", "view spend holds fixed dates (2026-09-10)"]) expect(text).toContain(part);
});
