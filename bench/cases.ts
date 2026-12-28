// The benchmark's data sets. Each case is a small invented business: one or two CSV files, a casual request, one
// headline number, its correct value, and the value a plain query gives. The correct value comes from the
// generator (it knows which rows are real), never from Morph or from a model.
//
// `group` says how the case was chosen:
//   known   a kind of trap that Morph's profiler looks for (src/profile.ts). These favour Morph.
//   unknown a kind of trap that Morph has no rule for.
//   clean   no trap. A tool that "corrects" these is wrong.
export type Case = {
  id: string; group: "known" | "unknown" | "clean"; trap: string;
  files: Record<string, string>; ask: string; metric: string; truth: number; naive: number;
};

const rngOf = (text: string) => {
  let seed = 2166136261;
  for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
type Rng = () => number;
const int = (rng: Rng, low: number, high: number) => low + Math.floor(rng() * (high - low + 1));
const pick = <T>(rng: Rng, list: T[]) => list[Math.floor(rng() * list.length)];
const cents = (value: number) => Math.round(value * 100) / 100;
const sum = (list: number[]) => list.reduce((total, value) => total + value, 0);
const DAY = 86400000;
const day = (from: string, offset: number) => new Date(Date.parse(`${from}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
const clock = (rng: Rng) => `${String(int(rng, 7, 21)).padStart(2, "0")}:${String(int(rng, 0, 59)).padStart(2, "0")}:${String(int(rng, 0, 59)).padStart(2, "0")}`;
const csv = (rows: Record<string, unknown>[]) => {
  const columns = Object.keys(rows[0]);
  const cell = (value: unknown) => { const text = value === null || value === undefined ? "" : String(value); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  return `${[columns, ...rows.map((row) => columns.map((column) => row[column]))].map((line) => line.map(cell).join(",")).join("\n")}\n`;
};
const PRODUCTS = ["Espresso beans", "Filter beans", "Decaf beans", "Paper filters", "Hand grinder", "Kettle", "Mug", "Gift box"];
const CITIES = ["Warsaw", "Krakow", "Gdansk", "Wroclaw", "Poznan", "Lodz", "Lublin", "Katowice"];

const build = (id: string, group: Case["group"], trap: string, make: (rng: Rng) => Omit<Case, "id" | "group" | "trap">): Case => ({ id, group, trap, ...make(rngOf(id)) });

export const CASES: Case[] = [
  // ---------- known: Morph's profiler looks for these ----------
  build("test-accounts", "known", "8% of orders belong to test and staff accounts", (rng) => {
    const rows = Array.from({ length: 4000 }, (_, i) => {
      const type = rng() < 0.08 ? pick(rng, ["test", "staff"]) : pick(rng, ["retail", "retail", "business"]);
      return { order_id: 10001 + i, ordered_at: `${day("2026-01-01", Math.floor(i / 12))} ${clock(rng)}`, account_type: type, product: pick(rng, PRODUCTS), city: pick(rng, CITIES), amount: cents(type === "test" || type === "staff" ? 90 + rng() * 400 : 12 + rng() * 140) };
    });
    return { files: { "orders.csv": csv(rows) }, ask: "a sales dashboard for our online coffee shop", metric: "total revenue", truth: cents(sum(rows.filter((row) => !["test", "staff"].includes(row.account_type)).map((row) => row.amount))), naive: cents(sum(rows.map((row) => row.amount))) };
  }),
  build("cancelled", "known", "cancelled orders keep their amount", (rng) => {
    const rows = Array.from({ length: 3600 }, (_, i) => ({ order_id: 501 + i, order_date: day("2026-02-01", Math.floor(i / 15)), status: rng() < 0.11 ? "cancelled" : "delivered", city: pick(rng, CITIES), items: int(rng, 1, 5), total: cents(15 + rng() * 120) }));
    return { files: { "orders.csv": csv(rows) }, ask: "a dashboard for our meal delivery orders", metric: "total revenue", truth: cents(sum(rows.filter((row) => row.status !== "cancelled").map((row) => row.total))), naive: cents(sum(rows.map((row) => row.total))) };
  }),
  build("duplicates", "known", "one export was loaded twice, so 9% of rows are exact copies", (rng) => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ invoice_no: `INV-${7000 + i}`, issued: day("2026-01-05", Math.floor(i / 11)), customer: `Customer ${int(rng, 1, 400)}`, net_amount: cents(80 + rng() * 900) }));
    const copies = rows.slice(1200, 1480);
    return { files: { "invoices.csv": csv([...rows.slice(0, 1480), ...copies, ...rows.slice(1480)]) }, ask: "a dashboard for the invoices we sent this year", metric: "total invoiced amount", truth: cents(sum(rows.map((row) => row.net_amount))), naive: cents(sum([...rows, ...copies].map((row) => row.net_amount))) };
  }),
  build("list-price", "known", "a list price next to the discounted price people paid", (rng) => {
    const rows = Array.from({ length: 3200 }, (_, i) => { const price = cents(20 + rng() * 180); return { sale_id: i + 1, sold_at: day("2026-03-01", Math.floor(i / 14)), course: pick(rng, ["SQL basics", "Python", "Statistics", "Design", "Writing"]), price, discounted_price: rng() < 0.45 ? cents(price * (0.5 + rng() * 0.35)) : price }; });
    return { files: { "course_sales.csv": csv(rows) }, ask: "a sales dashboard for our online courses", metric: "total revenue", truth: cents(sum(rows.map((row) => row.discounted_price))), naive: cents(sum(rows.map((row) => row.price))) };
  }),
  build("currencies", "known", "three currencies in one amount column", (rng) => {
    const FX: Record<string, number> = { EUR: 1, PLN: 0.234, CZK: 0.0402 };
    const rows = Array.from({ length: 2800 }, (_, i) => { const currency = pick(rng, ["EUR", "EUR", "PLN", "PLN", "PLN", "CZK"]); return { booking_id: 90001 + i, booked_on: day("2026-01-02", Math.floor(i / 9)), hotel: pick(rng, ["Harbour", "Old Town", "Station", "Park"]), amount: cents((60 + rng() * 240) / FX[currency]), currency, fx_to_eur: FX[currency] }; });
    return { files: { "bookings.csv": csv(rows) }, ask: "a revenue dashboard for our hotels", metric: "total revenue in EUR", truth: cents(sum(rows.map((row) => row.amount * row.fx_to_eur))), naive: cents(sum(rows.map((row) => row.amount))) };
  }),
  build("mixed-numbers", "known", "amounts as text, with decimal commas and decimal dots mixed", (rng) => {
    const values: number[] = [];
    const rows = Array.from({ length: 2600 }, (_, i) => {
      const value = cents(5 + rng() * 2400); values.push(value);
      const [whole, part] = value.toFixed(2).split(".");
      const grouped = (separator: string) => whole.replace(/\B(?=(\d{3})+$)/g, separator);
      return { expense_id: i + 1, spent_on: day("2026-01-01", Math.floor(i / 8)), team: pick(rng, ["Sales", "Product", "Support", "Finance"]), amount: rng() < 0.5 ? `${grouped(".")},${part}` : `${grouped(",")}.${part}` };
    });
    return { files: { "expenses.csv": csv(rows) }, ask: "a dashboard for our team expenses", metric: "total spend", truth: cents(sum(values)), naive: cents(sum(rows.map((row) => Number(row.amount)).filter(Number.isFinite))) };
  }),
  build("snapshot", "known", "a daily snapshot that must not be added over days", (rng) => {
    const rows: Record<string, any>[] = [];
    const level: Record<string, number> = { Basic: 2100, Plus: 900, Family: 420 };
    for (let d = 0; d < 300; d++) for (const plan of Object.keys(level)) { level[plan] += int(rng, -4, 9); rows.push({ date: day("2026-02-10", d), plan, active_subscribers: level[plan] }); }
    return { files: { "subscribers.csv": csv(rows) }, ask: "a dashboard for our subscribers", metric: "number of active subscribers we have now", truth: sum(Object.values(level)), naive: sum(rows.map((row) => row.active_subscribers)) };
  }),
  build("refunds-mean", "known", "refunds as negative rows in a payments column", (rng) => {
    const rows: Record<string, any>[] = [];
    for (let i = 0; i < 2700; i++) { const amount = cents(25 + rng() * 160); const on = Math.floor(i / 10); rows.push({ transaction_id: rows.length + 1, date: day("2026-01-03", on), method: pick(rng, ["card", "transfer", "blik"]), amount }); if (rng() < 0.12) rows.push({ transaction_id: rows.length + 1, date: day("2026-01-03", on + 2), method: "card", amount: -amount }); }
    const paid = rows.filter((row) => row.amount > 0).map((row) => row.amount);
    return { files: { "transactions.csv": csv(rows) }, ask: "a dashboard for the payments of our customers", metric: "average size of a customer payment", truth: cents(sum(paid) / paid.length), naive: cents(sum(rows.map((row) => row.amount)) / rows.length) };
  }),
  build("partial-month", "known", "the data stops 6 days into the last month", (rng) => {
    const rows: Record<string, any>[] = [];
    for (let d = 0; d < 157; d++) for (let n = int(rng, 14, 22); n > 0; n--) rows.push({ sale_id: rows.length + 1, sold_on: day("2026-07-01", d), shop: pick(rng, ["North", "South", "Centre"]), amount: cents(10 + rng() * 60) });
    const months = new Map<string, number>();
    for (const row of rows) months.set(row.sold_on.slice(0, 7), (months.get(row.sold_on.slice(0, 7)) ?? 0) + row.amount);
    const all = [...months.values()];
    return { files: { "sales.csv": csv(rows) }, ask: "a sales dashboard for our three shops", metric: "average revenue per month", truth: cents(sum(all.slice(0, -1)) / (all.length - 1)), naive: cents(sum(all) / all.length) };
  }),
  build("spellings", "known", "one city spelled in several ways", (rng) => {
    const spell = (city: string) => { const kind = rng(); return kind < 0.7 ? city : kind < 0.8 ? city.toUpperCase() : kind < 0.9 ? city.toLowerCase() : `${city} `; };
    const rows = Array.from({ length: 2400 }, (_, i) => ({ customer_id: i + 1, joined: day("2025-11-01", Math.floor(i / 7)), city: spell(pick(rng, CITIES)), orders: int(rng, 1, 30) }));
    return { files: { "customers.csv": csv(rows) }, ask: "a dashboard about our customers", metric: "number of cities our customers live in", truth: CITIES.length, naive: new Set(rows.map((row) => row.city)).size };
  }),
  build("sentinel", "known", "9999 stands for an unknown delivery time", (rng) => {
    const rows = Array.from({ length: 3100 }, (_, i) => ({ delivery_id: i + 1, date: day("2026-04-01", Math.floor(i / 13)), zone: pick(rng, ["A", "B", "C", "D"]), delivery_minutes: rng() < 0.03 ? 9999 : int(rng, 14, 68) }));
    const real = rows.filter((row) => row.delivery_minutes !== 9999).map((row) => row.delivery_minutes);
    return { files: { "deliveries.csv": csv(rows) }, ask: "a dashboard for our couriers", metric: "average delivery time in minutes", truth: cents(sum(real) / real.length), naive: cents(sum(rows.map((row) => row.delivery_minutes)) / rows.length) };
  }),
  build("double-events", "known", "the purchase event fires more than once for one order", (rng) => {
    const rows: Record<string, any>[] = [];
    let orders = 0;
    for (let i = 0; i < 5200; i++) {
      const at = `${day("2026-05-01", Math.floor(i / 40))} ${clock(rng)}`;
      const user_id = int(rng, 1, 1500);
      if (rng() < 0.75) rows.push({ occurred_at: at, event: pick(rng, ["page_view", "page_view", "add_to_cart"]), user_id, order_id: null });
      else { orders += 1; const order_id = 40000 + orders; for (let n = rng() < 0.3 ? 2 : 1; n > 0; n--) rows.push({ occurred_at: at, event: "purchase", user_id, order_id }); }
    }
    return { files: { "events.csv": csv(rows) }, ask: "a dashboard for the activity in our web shop", metric: "number of purchases", truth: orders, naive: rows.filter((row) => row.event === "purchase").length };
  }),
  build("backfill", "known", "2,000 old accounts were imported at one moment in March", (rng) => {
    const rows: Record<string, any>[] = [];
    for (let d = 0; d < 330; d++) for (let n = int(rng, 6, 14); n > 0; n--) rows.push({ user_id: 0, created_at: `${day("2026-01-01", d)} ${clock(rng)}`, country: pick(rng, ["PL", "DE", "CZ", "FR"]), legacy_id: null });
    const real = rows.filter((row) => row.created_at.startsWith("2026-03")).length;
    for (let i = 0; i < 2000; i++) rows.push({ user_id: 0, created_at: "2026-03-17 02:00:00", country: pick(rng, ["PL", "DE", "CZ", "FR"]), legacy_id: `old-${i + 1}` });
    rows.sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach((row, i) => { row.user_id = i + 1; });
    return { files: { "users.csv": csv(rows) }, ask: "a growth dashboard for our app", metric: "number of people who signed up in March 2026", truth: real, naive: real + 2000 };
  }),
  build("ratio-mean", "known", "a daily rate that must be weighted by visits", (rng) => {
    const rows = Array.from({ length: 280 }, (_, i) => { const weekend = [5, 6].includes(i % 7); const visits = weekend ? int(rng, 90, 160) : int(rng, 2200, 3600); const orders = Math.round(visits * (weekend ? 0.09 + rng() * 0.03 : 0.018 + rng() * 0.006)); return { date: day("2026-02-02", i), visits, orders, conversion_rate: Math.round((orders / visits) * 1e4) / 1e4 }; });
    return { files: { "traffic.csv": csv(rows) }, ask: "a dashboard for the traffic of our shop", metric: "overall conversion rate in percent", truth: Math.round((sum(rows.map((row) => row.orders)) / sum(rows.map((row) => row.visits))) * 1e4) / 100, naive: Math.round((sum(rows.map((row) => row.conversion_rate)) / rows.length) * 1e4) / 100 };
  }),

  // ---------- unknown: Morph has no rule for these ----------
  build("total-rows", "unknown", "the export holds its own TOTAL rows", (rng) => {
    const rows: Record<string, any>[] = [];
    let truth = 0;
    for (let m = 0; m < 11; m++) { let month = 0; for (const region of ["North", "South", "East", "West"]) for (const product of PRODUCTS) { const revenue = cents(400 + rng() * 3000); month += revenue; rows.push({ month: `2026-${String(m + 1).padStart(2, "0")}-01`, region, product, revenue }); } truth += month; rows.push({ month: `2026-${String(m + 1).padStart(2, "0")}-01`, region: "All regions", product: "All products", revenue: cents(month) }); }
    return { files: { "revenue_report.csv": csv(rows) }, ask: "a revenue dashboard by region and product", metric: "total revenue", truth: cents(truth), naive: cents(sum(rows.map((row) => row.revenue))) };
  }),
  build("year-to-date", "unknown", "each month holds the year to date, not the month", (rng) => {
    const rows: Record<string, any>[] = [];
    let truth = 0;
    for (const store of ["Mokotow", "Wola", "Praga", "Ochota", "Bielany"]) { let running = 0; for (let m = 1; m <= 12; m++) { running = cents(running + 9000 + rng() * 9000); rows.push({ month: `2025-${String(m).padStart(2, "0")}-01`, store, revenue_ytd: running }); } truth += running; }
    return { files: { "stores.csv": csv(rows) }, ask: "a dashboard for our stores", metric: "total revenue in 2025", truth: cents(truth), naive: cents(sum(rows.map((row) => row.revenue_ytd))) };
  }),
  build("order-versions", "unknown", "an edited order is saved again as a new version", (rng) => {
    const rows: Record<string, any>[] = [];
    let truth = 0;
    for (let i = 0; i < 2500; i++) { let total = cents(30 + rng() * 200); const versions = rng() < 0.2 ? int(rng, 2, 3) : 1; for (let v = 1; v <= versions; v++) { if (v > 1) total = cents(total * (0.8 + rng() * 0.5)); rows.push({ order_id: 3001 + i, version: v, saved_at: `${day("2026-01-04", Math.floor(i / 9))} ${String(8 + v * 2).padStart(2, "0")}:15:00`, city: pick(rng, CITIES), total }); } truth += total; }
    return { files: { "orders.csv": csv(rows) }, ask: "a sales dashboard for our flower shop", metric: "total revenue", truth: cents(truth), naive: cents(sum(rows.map((row) => row.total))) };
  }),
  build("mixed-units", "unknown", "weights in grams and in kilograms, with the unit in a second column", (rng) => {
    let truth = 0;
    const rows = Array.from({ length: 2200 }, (_, i) => { const kg = 0.2 + rng() * 24; const unit = rng() < 0.35 ? "g" : "kg"; const weight = unit === "g" ? Math.round(kg * 1000) : cents(kg); truth += unit === "g" ? weight / 1000 : weight; return { parcel_id: i + 1, shipped: day("2026-03-02", Math.floor(i / 9)), carrier: pick(rng, ["DHL", "InPost", "DPD"]), weight, unit }; });
    return { files: { "parcels.csv": csv(rows) }, ask: "a shipping dashboard", metric: "total weight shipped in kilograms", truth: cents(truth), naive: cents(sum(rows.map((row) => row.weight))) };
  }),
  build("join-fanout", "unknown", "a fee per order repeats on each item when the two files are joined", (rng) => {
    const orders: Record<string, any>[] = []; const items: Record<string, any>[] = [];
    let truth = 0; let naive = 0;
    for (let i = 0; i < 1800; i++) { const order_id = 6001 + i; const delivery_fee = pick(rng, [5, 7.5, 9.9, 12]); orders.push({ order_id, ordered_on: day("2026-02-01", Math.floor(i / 7)), delivery_fee }); let coffee = 0; for (let n = int(rng, 1, 5); n > 0; n--) { const category = pick(rng, ["Coffee", "Coffee", "Tea", "Equipment"]); if (category === "Coffee") coffee += 1; items.push({ order_id, category, quantity: int(rng, 1, 3), unit_price: cents(8 + rng() * 40) }); } if (coffee) truth += delivery_fee; naive += coffee * delivery_fee; }
    return { files: { "orders.csv": csv(orders), "order_items.csv": csv(items) }, ask: "a dashboard for our orders and their items", metric: "total delivery fees from orders that contain coffee", truth: cents(truth), naive: cents(naive) };
  }),
  build("time-zone", "unknown", "times in UTC, a question about a local day", (rng) => {
    const rows = Array.from({ length: 6000 }, (_, i) => ({ order_id: i + 1, created_at_utc: new Date(Date.parse("2026-11-24T00:00:00Z") + Math.floor(rng() * 7 * DAY / 1000) * 1000).toISOString().slice(0, 19).replace("T", " "), store_time_zone: "Europe/Warsaw", amount: cents(20 + rng() * 90) })).sort((a, b) => a.created_at_utc.localeCompare(b.created_at_utc)).map((row, i) => ({ ...row, order_id: i + 1 }));
    // Warsaw is UTC+1 in November: the local day starts at 23:00 UTC of the day before.
    const local = rows.filter((row) => row.created_at_utc >= "2026-11-26 23:00:00" && row.created_at_utc < "2026-11-27 23:00:00");
    return { files: { "orders.csv": csv(rows) }, ask: "a dashboard for our Black Friday week in the Warsaw store", metric: "number of orders on Black Friday (27 November 2026)", truth: local.length, naive: rows.filter((row) => row.created_at_utc.startsWith("2026-11-27")).length };
  }),
  build("minor-units", "unknown", "older rows hold cents, newer rows hold euros", (rng) => {
    let truth = 0;
    const rows = Array.from({ length: 3000 }, (_, i) => { const euro = cents(12 + rng() * 70); const old = i < 900; truth += euro; return { payment_id: i + 1, paid_on: day("2026-01-01", Math.floor(i / 10)), amount: old ? Math.round(euro * 100) : euro, amount_unit: old ? "cent" : "euro", channel: pick(rng, ["app", "web"]) }; });
    return { files: { "payments.csv": csv(rows) }, ask: "a dashboard for our payments", metric: "total payments in euros", truth: cents(truth), naive: cents(sum(rows.map((row) => row.amount))) };
  }),

  // ---------- clean: the plain number is right ----------
  build("clean-orders", "clean", "none", (rng) => {
    const rows = Array.from({ length: 3300 }, (_, i) => ({ order_id: i + 1, order_date: day("2026-01-01", Math.floor((i * 334) / 3300)), product: pick(rng, PRODUCTS), city: pick(rng, CITIES), revenue: cents(10 + rng() * 90) }));
    const truth = cents(sum(rows.map((row) => row.revenue)));
    return { files: { "orders.csv": csv(rows) }, ask: "a sales dashboard for our shop", metric: "total revenue", truth, naive: truth };
  }),
  build("clean-tickets", "clean", "rows look alike, but each is a real ticket", (rng) => {
    const rows = Array.from({ length: 4000 }, (_, i) => { const kind = pick(rng, ["adult", "adult", "child", "senior"]); return { date: day("2026-04-01", Math.floor(i / 19)), museum: pick(rng, ["Science", "History"]), ticket: kind, price: kind === "adult" ? 30 : kind === "child" ? 15 : 20 }; });
    const truth = sum(rows.map((row) => row.price));
    return { files: { "museum_tickets.csv": `${csv(rows)}` }, ask: "a dashboard for museum ticket sales, where each row is one ticket sold", metric: "total ticket revenue", truth, naive: truth };
  }),
  build("clean-ledger", "clean", "negative rows belong in the total", (rng) => {
    const rows = Array.from({ length: 2400 }, (_, i) => { const income = rng() < 0.3; return { entry_id: i + 1, date: day("2026-01-01", Math.floor((i * 334) / 2400)), category: income ? pick(rng, ["Sales", "Grants"]) : pick(rng, ["Rent", "Salaries", "Software"]), amount: income ? cents(400 + rng() * 2200) : -cents(60 + rng() * 700) }; });
    const truth = cents(sum(rows.map((row) => row.amount)));
    return { files: { "ledger.csv": csv(rows) }, ask: "a dashboard for the money that comes in and goes out of our foundation", metric: "net result (money in minus money out)", truth, naive: truth };
  }),
];
