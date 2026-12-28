// Builds sample/saas-demo.duckdb, the default demo: two years of an invented software company, "Lumen", with the
// traps that real exports hold. A plain sum of the price column is far from the money that came in, and the demo
// board shows each step between the two. The numbers are seeded, so every build gives the same file.
//   bun run sample:saas
import { rmSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

const OUT = new URL("../sample/saas-demo.duckdb", import.meta.url).pathname;
const START = Date.UTC(2025, 0, 1);
const LAST = Date.UTC(2026, 11, 9);
const DAY = 86400000;

let seed = 20261221;
const rng = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (low: number, high: number) => low + Math.floor(rng() * (high - low + 1));
const pick = <T>(list: T[]) => list[Math.floor(rng() * list.length)];
const weighted = <T>(list: [T, number][]) => { let at = rng() * list.reduce((sum, [, weight]) => sum + weight, 0); for (const [value, weight] of list) if ((at -= weight) < 0) return value; return list[0][0]; };
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

const PLANS: Record<string, number> = { Starter: 49, Team: 199, Business: 690 };
const FIRST = ["Amber", "Birch", "Cedar", "Copper", "Coral", "Dune", "Ember", "Fern", "Flint", "Harbour", "Heron", "Iron", "Kite", "Lark", "Linden", "Maple", "Moss", "Oak", "Pine", "Raven", "Reed", "Slate", "Tide", "Willow"];
const SECOND = ["Works", "Labs", "Studio", "Foods", "Freight", "Clinics", "Books", "Travel", "Energy", "Supply", "Press", "Homes"];

type Customer = { id: number; name: string; country: string; plan: string; at: number; end: number; test: boolean; discount: number };
const customers: Customer[] = [];
const names = new Set<string>();
for (let time = START - 200 * DAY; time <= LAST; time += DAY) {
  // Sign-ups grow slowly over the two years.
  const chance = 0.45 + ((time - START) / (LAST - START)) * 0.5;
  if (rng() > chance) continue;
  const test = rng() < 0.045;
  let name = "";
  do { name = test ? `Lumen test ${int(100, 999)}` : `${pick(FIRST)} ${pick(SECOND)}${rng() < 0.4 ? ` ${pick(["GmbH", "Ltd", "SA", "BV"])}` : ""}`; } while (names.has(name));
  names.add(name);
  const plan = test ? "Business" : weighted([["Starter", 5], ["Team", 4], ["Business", 1.6]] as [string, number][]);
  const months = rng() < 0.45 ? int(3, 20) : 99;
  customers.push({ id: customers.length + 1, name, country: weighted([["Germany", 5], ["Poland", 4], ["France", 3], ["Netherlands", 2], ["Spain", 2]] as [string, number][]), plan, at: time, end: time + months * 30.4 * DAY, test, discount: rng() < 0.32 ? pick([0.1, 0.2, 0.3]) : 0 });
}

const invoices: { id: number; customer: number; on: string; plan: string; list: number; paid: number; status: string }[] = [];
for (let month = START; month <= LAST; month = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1)) {
  for (const customer of customers) {
    const on = month + Math.min(new Date(customer.at).getUTCDate() - 1, 27) * DAY;
    if (on < customer.at || on > customer.end || on > LAST) continue;
    const list = PLANS[customer.plan];
    invoices.push({ id: 0, customer: customer.id, on: iso(on), plan: customer.plan, list, paid: Math.round(list * (1 - customer.discount) * 100) / 100, status: rng() < 0.055 ? "void" : "paid" });
  }
}
invoices.sort((a, b) => a.on.localeCompare(b.on) || a.customer - b.customer).forEach((invoice, index) => { invoice.id = 20001 + index; });
// One export of March 2026 was loaded twice.
const twice = invoices.filter((invoice) => invoice.on.startsWith("2026-03"));

rmSync(OUT, { force: true });
rmSync(`${OUT}.wal`, { force: true });
const instance = await DuckDBInstance.create(OUT);
const db = await instance.connect();
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
await db.run("CREATE TABLE customers (customer_id INTEGER, name VARCHAR, country VARCHAR, plan VARCHAR, signed_up DATE, is_test BOOLEAN)");
await db.run(`INSERT INTO customers VALUES ${customers.map((item) => `(${item.id}, ${quote(item.name)}, '${item.country}', '${item.plan}', '${iso(item.at)}', ${item.test})`).join(",")}`);
await db.run("CREATE TABLE invoices (invoice_id INTEGER, customer_id INTEGER, issued_on DATE, plan VARCHAR, list_price_eur DOUBLE, discounted_price_eur DOUBLE, status VARCHAR)");
await db.run(`INSERT INTO invoices VALUES ${[...invoices, ...twice].map((item) => `(${item.id}, ${item.customer}, '${item.on}', '${item.plan}', ${item.list}, ${item.paid}, '${item.status}')`).join(",")}`);
await db.run("CHECKPOINT");
const [[plain, real]] = (await db.runAndReadAll("SELECT sum(list_price_eur), (SELECT sum(discounted_price_eur) FROM (SELECT DISTINCT * FROM invoices) JOIN customers USING (customer_id) WHERE status = 'paid' AND NOT is_test) FROM invoices")).getRows();
db.closeSync();
instance.closeSync?.();
rmSync(`${OUT}.wal`, { force: true });
console.log(`${OUT}: ${customers.length} customers, ${invoices.length + twice.length} invoice rows, ${(Bun.file(OUT).size / 1e6).toFixed(1)} MB\nplain sum ${plain}, money that came in ${real}`);
