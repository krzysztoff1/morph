// Looks for traps in the data before the model writes anything: columns whose plain sum or count gives a
// confident but wrong number. Deterministic SQL, no domain knowledge. Each trap is a short note that goes
// next to its column in the schema notes, and is kept as data for the audit and the sensitivity check.
import type { Database } from "./db";

export type TrapKind =
  | "default" | "sibling" | "backfill" | "template" | "event"
  // The shape of a measure: numbers kept as text, both signs in one column, a few huge values, a level that must not be summed.
  | "text_number" | "signed" | "skew" | "level" | "sentinel"
  // Time: a first or last period that the data covers only in part, rows with no date, two dates that disagree.
  | "partial" | "undated" | "dates"
  // Rows and labels: exact copies, one category spelled several ways, several fields in one text column, several currencies.
  | "duplicate" | "variants" | "fields" | "currency" | "date_format"
  // Rows that usually do not count: test, demo, staff, cancelled, pending.
  | "exclude";
// `cast` is the SQL that reads a column as a number when the column holds numbers as text.
// `role`: what sort of level a column is (a snapshot may be added across things on one date, a measurement or a ratio
// never). `first`/`last`: the days a partial period trap measured, so a check can find a partial bucket in rows.
export type Trap = { table: string; column: string; kind: TrapKind; note: string; sibling?: string; share?: number; cast?: string; role?: "snapshot" | "ratio" | "measurement" | "unit_price"; first?: string; last?: string; values?: string[]; dayEnds?: string };

type Column = { name: string; type: string };
type Run = (sql: string) => Promise<unknown[][]>;

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const pct = (ratio: number) => `${ratio < 0.01 ? "<1" : ratio > 0.99 && ratio < 1 ? ">99" : Math.round(ratio * 100)}%`;
const count = (value: number) => value.toLocaleString("en-US");
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|DECIMAL|FLOAT|DOUBLE|REAL)/i;
const KEY = /(^id$|_id$|_ids$|^sort|_order$|position|_count$|^count$|year|month|day|week|number|^n$|rank|_no$)/i;
// A second version of a measure: price and discounted_price, amount and net_amount.
// Adjectives only: `discount_amount` is the size of a discount, not the price after it.
const MODIFIER = /^(discounted|net|final|paid|actual|adjusted|effective|overridden|corrected|charged|reduced)$/i;
const BEFORE = /^(list|gross|full|original|regular|base|catalog|catalogue)$/i;
// Free text that one person writes; when it repeats a lot, the rows come from a template.
const WRITTEN = /(^|_)(title|label|description|body|content|subject|question|task|step|item|summary|message)(_|$)/i;
// A switch that is mostly off is only worth a note when it is a setting; a rare true flag (pole, champion) is a fact.
const SETTING = /^(enable|enabled|show|allow|use|notify|opt|auto|send|display|hide|is_public|public)(_|$)/i;
const EVENT_NAME = /^(event|event_name|name|action|event_type)$/i;
const EVENT_COUNT = /^(events|count|n|cnt|total|event_count|occurrences|hits)$/i;

// A value that is a level at one moment, not an amount that adds up: summed over days or rows it means nothing.
// English and a few common other words (saldo, stan, temperatura), whole name parts only.
const LEVEL = /(^|_)(balance|balances|saldo|stan|stock|inventory|on_hand|level|mrr|arr|headcount|seats|temperature|temp|temp_c|temp_f|tmax|tmin|tavg|humidity|pressure|rate|ratio|pct|percent|percentage|share|avg|average|mean|median|score|rating|stars|nps|bpm|elevation|altitude|wind|speed|temperatura|wilgotnosc|cisnienie|kurs)(_|$)/i;
// A column of an amount can hold both signs as a convention (money in and out). These names hold a signed value by nature.
const NATURALLY_SIGNED = /(^|_)(temp|temperature|tmin|tmax|tavg|lat|latitude|lon|lng|longitude|delta|change|diff|difference|growth|gap|offset|elevation|altitude|variance|pnl|profit|margin|net|balance|saldo|score|sentiment|x|y|z|coord|minute|minutes|second|seconds|hour|hours|time|t|ms|offset_s)(_|$)/i;
const CURRENCY_NAME = /^(currency|currency_code|curr|ccy|waluta|devise|wahrung|moneda|valuta)$/i;
const SENTINELS = [-1, -9, -99, -999, -9999, 999, 9999, 99999, 999999];
const DATE_TYPE = /^(TIMESTAMP|DATE)/i;
// A flag that marks rows that usually do not count, and labels of a status that usually do not count.
const EXCLUDE_FLAG = /(^|_)(test|testing|demo|internal|sandbox|fake|dummy|sample|support_agent|staff|employee|admin|bot|spam|deleted|archived|void|voided|cancelled|canceled|excluded|exclude|hidden|duplicate)(_|$)/i;
const INCLUDE_FLAG = /^(included?_in|count_in|counts?_as|is_billable|billable)(_|$)/i;
const SKIP_STATUS = /^(test|testing|demo|cancel+ed|void(ed)?|refunded|chargeback|pending|failed|draft|deleted|abandoned|expired|waiting[ _a-z]*|unpaid|trash|spam|duplicate|internal|sandbox|blokada|anulowan[ay]|w rozliczeniu|oczekuj[a-z]*)$/i;
const QUIET_DATE = /updated|modified|synced|deleted|loaded|ingested|imported|_etl/i;
// A date that is a property of a thing (a birthday), not of an event: no trend runs over it.
const PROPERTY_DATE = /(^|_)(born|birth|birthday|dob|date_of_birth|founded|expires|expiry|valid_until|due)(_|$)/i;

// Thresholds, kept conservative so a healthy table gives no note.
export const LIMITS = {
  defaultShare: 0.95, minRows: 20, siblingNulls: 0.5, siblingGap: 0.01, backfillRows: 30, backfillShare: 0.1, templateRows: 1000, templateRatio: 0.05, templateDistinct: 10, eventRatio: 2, eventFacts: 20,
  // Text that is a number in at least this share of filled rows.
  textNumber: 0.95,
  // Both signs: each side holds at least this share of the rows, and at least `signedRows` rows.
  signedShare: 0.03, signedRows: 2,
  // Skew: the mean of the absolute values is this many times the median, on at least `skewRows` rows.
  skewRatio: 3, skewRows: 30,
  // A period is partial when the data misses more than this many of its days at the start or the end.
  partialDays: 3, partialSpan: 45,
  // Rows with no date: the date column is filled on at least this share, and at least one row has none.
  undatedFill: 0.8,
  // Two dates disagree on at least this share of rows.
  datesShare: 0.05,
  // Exact copies: at least this many rows and this share.
  duplicateRows: 3, duplicateShare: 0.005,
  // A sentinel value fills at least this share of a column.
  sentinelShare: 0.02,
  // Text with "Label: value" in at least this share of filled rows.
  fieldsShare: 0.8,
  // Labels per column read for spelling variants.
  variantsDistinct: 300,
};

// The SQL that reads a text column of numbers as a number, row by row: a comma followed by one or two digits at the
// end is a decimal comma (12,50 → 12.5); otherwise commas group thousands (1,200.50). Spaces, currency signs and a
// currency word at the end go; a typographic minus becomes a minus.
export const castText = (column: string) => castExpression(quote(column));
// The same cast of any text expression; the host's SQL macro morph_num(x) is this cast (src/views.ts).
export const castExpression = (expression: string) => {
  const v = `regexp_replace(replace(trim(${expression}), '−', '-'), '[\\s\u00a0$€£]|[A-Za-złńśćżźąęó]+\\.?$', '', 'g')`;
  return `CASE WHEN regexp_matches(${v}, ',[0-9]{1,2}$') THEN TRY_CAST(replace(replace(${v}, '.', ''), ',', '.') AS DOUBLE) ELSE TRY_CAST(replace(${v}, ',', '') AS DOUBLE) END`;
};
// What a number in text looks like: a sign, digits with optional groups, a decimal part, an optional currency.
const NUMBER_TEXT = `'^\\s*[+\\-−]?\\s*[$€£]?\\s*[0-9][0-9\\s\u00a0.,]*\\s*([A-Za-zł]{1,4}|[$€£%])?\\s*$'`;
const money = (value: number) => Math.abs(value) >= 100 ? Math.round(value).toLocaleString("en-US") : (Math.round(value * 100) / 100).toLocaleString("en-US");
const monthName = (date: Date) => date.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const iso = (date: Date) => date.toISOString().slice(0, 10);
// The day that a "the last day (…) stops at" sentence names.
const stamp = (sentence: string) => /\((\d{4}-\d{2}-\d{2})\)/.exec(sentence)?.[1] ?? "";

// The check for one table: a single aggregate over all its columns, then one query per timestamp column.
const tableTraps = async (run: Run, table: string, columns: Column[]): Promise<Trap[]> => {
  const traps: Trap[] = [];
  const t = quote(table);
  const bools = columns.filter((column) => /^BOOL/i.test(column.type));
  const numbers = columns.filter((column) => NUMERIC.test(column.type) && !KEY.test(column.name));
  const texts = columns.filter((column) => /^VARCHAR/i.test(column.type) && WRITTEN.test(column.name));
  // Name pairs of a measure and its sibling: the sibling holds every word of the base, plus one or two modifier words.
  const pairs: [Column, Column][] = [];
  for (const base of numbers) {
    // list_price pairs with discounted_price: the word for "before the discount" is not part of the measure.
    const words = base.name.toLowerCase().split("_").filter((word, _, all) => all.length === 1 || !BEFORE.test(word));
    for (const other of numbers) {
      const extra = other.name.toLowerCase().split("_");
      const added = extra.filter((word) => !words.includes(word));
      if (other !== base && added.length && added.length <= 2 && added.every((word) => MODIFIER.test(word)) && words.every((word) => extra.includes(word))) pairs.push([base, other]);
    }
  }
  const parts = [
    "count(*)",
    ...bools.flatMap((column) => [`count(${quote(column.name)})`, `count(*) FILTER (WHERE ${quote(column.name)})`]),
    ...numbers.map((column) => `count(${quote(column.name)})`),
    ...texts.flatMap((column) => [`approx_count_distinct(${quote(column.name)})`, `avg(length(${quote(column.name)}))`]),
    // A price after a discount is at most the price: rows where both are set, and rows where the sibling is not larger.
    ...pairs.flatMap(([base, other]) => [`count(*) FILTER (WHERE ${quote(base.name)} IS NOT NULL AND ${quote(other.name)} IS NOT NULL)`, `count(*) FILTER (WHERE ${quote(other.name)} <= ${quote(base.name)})`,
      `1 - sum(${quote(other.name)}) FILTER (WHERE ${quote(base.name)} IS NOT NULL) / nullif(sum(${quote(base.name)}) FILTER (WHERE ${quote(other.name)} IS NOT NULL), 0)`]),
  ];
  const [values] = await run(`SELECT ${parts.join(", ")} FROM ${t}`);
  const row = (values ?? []).map(Number);
  const rows = row[0] ?? 0;
  if (!rows) return traps;
  let at = 1;
  for (const column of bools) {
    const filled = row[at++];
    const yes = row[at++];
    if (filled < LIMITS.minRows) continue;
    const share = yes / filled;
    const major = share >= 0.5 ? share : 1 - share;
    if (major > LIMITS.defaultShare && (share >= 0.5 || SETTING.test(column.name))) traps.push({ table, column: column.name, kind: "default", share: major, note: share >= 0.5 ? `${pct(major)} true: likely a default, not a sign of use` : `${pct(major)} false: the default is off; true marks the few who switched it on` });
  }
  const filledOf = new Map<string, number>();
  for (const column of numbers) filledOf.set(column.name, row[at++]);
  const textAt = at;
  at += texts.length * 2;
  for (const [base, other] of pairs) {
    const both = row[at++];
    const notLarger = row[at++];
    const lower = row[at++];
    if (!both || notLarger < both * 0.8) continue;
    const own = filledOf.get(base.name)! / rows;
    const share = filledOf.get(other.name)! / rows;
    if (own < 0.8 || share === 0) continue;
    // Filled on most rows: two prices side by side. It matters only when the totals differ.
    if (share > 1 - LIMITS.siblingNulls) {
      if (lower >= LIMITS.siblingGap) traps.push({ table, column: base.name, kind: "sibling", sibling: other.name, share, note: `\`${other.name}\` is ${pct(lower)} lower in total: revenue is usually what people paid (${other.name}); a total of ${base.name} must say that it is before discounts` });
      continue;
    }
    traps.push({ table, column: base.name, kind: "sibling", sibling: other.name, share, note: `\`${other.name}\` is filled on ${pct(share)} of rows; the real value is probably coalesce(${other.name}, ${base.name})` });
  }
  if (rows >= LIMITS.templateRows) {
    let textIndex = textAt;
    for (const column of texts) {
      const distinct = row[textIndex++];
      const length = row[textIndex++];
      if (length >= 10 && distinct >= LIMITS.templateDistinct && distinct / rows < LIMITS.templateRatio) {
        traps.push({ table, column: column.name, kind: "template", share: distinct / rows, note: `only ~${count(distinct)} distinct values in ${count(rows)} rows: rows look copied from a template, so a row count is not activity` });
      }
    }
  }
  const stamps = columns.filter((column) => /^TIMESTAMP/i.test(column.type) && !/updated|modified|synced/i.test(column.name));
  await Promise.all(stamps.map(async (column) => {
    const c = quote(column.name);
    const [top] = await run(`SELECT CAST(date_trunc('minute', ${c}) AS VARCHAR), count(*), (SELECT count(${c}) FROM ${t}) FROM ${t} WHERE ${c} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 1`);
    if (!top) return;
    const [minute, hits, filled] = [String(top[0]), Number(top[1]), Number(top[2])];
    const share = hits / filled;
    if (hits >= LIMITS.backfillRows && share >= LIMITS.backfillShare) {
      traps.push({ table, column: column.name, kind: "backfill", share, note: `${count(hits)} of ${count(filled)} values (${pct(share)}) fall in one minute (${minute.slice(0, 16)}): a backfill, not a timeline` });
    }
  }));
  return traps;
};

// The shape of the data, the second pass over one table. Each check is a fact that changes what a correct chart is:
// a sum of text is no sum, a sum of a signed column is a net, a mean of a skewed one is pulled by a few rows, a level
// summed over time is nonsense, a partial month looks like a drop, rows with no date leave a trend but stay in totals.
// The first and last day of each date column that a time view can run over: "table.column" → days.
export type Ranges = Record<string, { first: string; last: string }>;
const shapeTraps = async (run: Run, table: string, columns: Column[], ranges: Ranges = {}): Promise<Trap[]> => {
  const traps: Trap[] = [];
  const t = quote(table);
  const add = (column: string, kind: TrapKind, note: string, extra: Partial<Trap> = {}) => traps.push({ table, column, kind, note, ...extra });
  const texts = columns.filter((column) => /^VARCHAR/i.test(column.type)).slice(0, 40);
  const [[total = 0] = []] = await run(`SELECT count(*) FROM ${t}`);
  const rows = Number(total);
  if (rows < 1) return traps;

  // Text columns: numbers kept as text, "Label: value" fields, currency codes, labels that differ only in case or spaces.
  type TextFact = { filled: number; numbers: number; comma: number; fields: number; distinct: number; folded: number; codes: number; stamps: number; isoDates: number; slash: number; dotted: number; named: number; firstMax: number; secondMax: number };
  const textFacts = new Map<string, TextFact>();
  if (texts.length) {
    const parts = texts.flatMap((column) => {
      const c = quote(column.name);
      return [
        `count(nullif(trim(${c}), ''))`,
        // Long digit strings are identifiers (an account number, a phone), not amounts.
        `count(*) FILTER (WHERE regexp_matches(${c}, ${NUMBER_TEXT}) AND length(regexp_replace(${c}, '[^0-9]', '', 'g')) BETWEEN 1 AND 12 AND NOT regexp_full_match(trim(${c}), '0[0-9]+'))`,
        `count(*) FILTER (WHERE regexp_matches(${c}, ',[0-9]{1,2}\\s*([A-Za-zł]{1,4})?\\s*$'))`,
        `count(*) FILTER (WHERE regexp_matches(${c}, '^[^:/]{2,30}:\\s'))`,
        rows <= 2_000_000 ? `count(DISTINCT ${c})` : "0",
        rows <= 2_000_000 ? `count(DISTINCT lower(trim(${c})))` : "0",
        `count(*) FILTER (WHERE regexp_full_match(${c}, '[A-Z]{3}'))`,
        `count(*) FILTER (WHERE regexp_matches(${c}, '^\\d{4}-\\d{2}-\\d{2}') AND TRY_CAST(${c} AS TIMESTAMP) IS NOT NULL)`,
        // Date formats: ISO, day/month with slashes (either order), dotted, with a month name; and the largest first and second part of a slash date.
        `count(*) FILTER (WHERE regexp_full_match(trim(${c}), '\\d{4}-\\d{1,2}-\\d{1,2}([ T].*)?'))`,
        `count(*) FILTER (WHERE regexp_full_match(trim(${c}), '\\d{1,2}/\\d{1,2}/\\d{2,4}'))`,
        `count(*) FILTER (WHERE regexp_full_match(trim(${c}), '\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}'))`,
        `count(*) FILTER (WHERE regexp_full_match(trim(${c}), '(\\d{1,2} [A-Za-z]{3,9}\\.? \\d{4}|[A-Za-z]{3,9}\\.? \\d{1,2},? \\d{4})'))`,
        `coalesce(max(TRY_CAST(regexp_extract(trim(${c}), '^(\\d{1,2})/\\d{1,2}/', 1) AS INTEGER)), 0)`,
        `coalesce(max(TRY_CAST(regexp_extract(trim(${c}), '^\\d{1,2}/(\\d{1,2})/', 1) AS INTEGER)), 0)`,
      ];
    });
    const [values = []] = await run(`SELECT ${parts.join(", ")} FROM ${t}`);
    texts.forEach((column, index) => {
      const [filled, numbers, comma, fields, distinct, folded, codes, stamps, isoDates, slash, dotted, named, firstMax, secondMax] = values.slice(index * 14, index * 14 + 14).map(Number);
      textFacts.set(column.name, { filled, numbers, comma, fields, distinct, folded, codes, stamps, isoDates, slash, dotted, named, firstMax, secondMax });
    });
  }

  // The measures: numeric columns that are not keys or periods, and text columns that hold numbers.
  type Measure = { name: string; sql: string; text: boolean };
  const measures: Measure[] = columns.filter((column) => NUMERIC.test(column.type) && !KEY.test(column.name)).map((column) => ({ name: column.name, sql: quote(column.name), text: false }));
  for (const column of texts) {
    const fact = textFacts.get(column.name)!;
    if (fact.filled < Math.min(LIMITS.minRows, rows) || fact.numbers / fact.filled < LIMITS.textNumber || KEY.test(column.name)) continue;
    const cast = castText(column.name);
    measures.push({ name: column.name, sql: cast, text: true });
    const mixed = fact.comma > 0 && fact.comma < fact.filled ? ` (${count(fact.comma)} rows use a decimal comma, the rest a dot: a cast that knows only one style turns the others into NULL or into numbers 100 times too large)` : "";
    add(column.name, "text_number", `numbers stored as text${mixed}; read them with morph_num(${quote(column.name)}), the host's SQL macro that reads '+100.40', '-1 299,00 zł' and '1,299.00' alike (NULL for text that is no number)`, { cast });
  }
  const measureFacts = new Map<string, number[]>();
  if (measures.length) {
    const parts = measures.slice(0, 40).flatMap(({ sql: m }) => [
      `count(${m})`, `count(*) FILTER (WHERE ${m} < 0)`, `count(*) FILTER (WHERE ${m} > 0)`,
      `coalesce(sum(${m}) FILTER (WHERE ${m} > 0), 0)`, `coalesce(sum(${m}) FILTER (WHERE ${m} < 0), 0)`,
      `median(abs(${m}))`, `avg(abs(${m}))`, `max(abs(${m}))`,
      `count(DISTINCT ${m})`,
      ...SENTINELS.map((value) => `count(*) FILTER (WHERE ${m} = ${value})`),
      `min(${m}) FILTER (WHERE ${m} NOT IN (${SENTINELS.join(", ")}))`, `max(${m}) FILTER (WHERE ${m} NOT IN (${SENTINELS.join(", ")}))`,
    ]);
    const [values = []] = await run(`SELECT ${parts.join(", ")} FROM ${t}`);
    const width = 9 + SENTINELS.length + 2;
    measures.slice(0, 40).forEach((measure, index) => measureFacts.set(measure.name, values.slice(index * width, index * width + width).map((value) => (value === null ? NaN : Number(value)))));
  }
  for (const measure of measures.slice(0, 40)) {
    const facts = measureFacts.get(measure.name);
    if (!facts) continue;
    const [filled, negative, positive, inflow, outflow, median, mean, largest, distinct] = facts;
    if (!filled) continue;
    // A price per unit next to a quantity: revenue is the sum of quantity times price, and an average price is weighted by quantity.
    const quantity = columns.find((column) => /^(qty|quantity|units|amount_units|count|pieces|ilosc|ilość)$/i.test(column.name) && NUMERIC.test(column.type));
    if (quantity && /(^|_)(unit_price|price_per_unit|price_each|unit_cost|price|cena)(_|$)/i.test(measure.name) && !/(total|line|sum|amount|revenue|wartosc)/i.test(measure.name)) {
      add(measure.name, "level", `a price per unit, next to ${quantity.name}: revenue is SUM(${quantity.name} * ${measure.name}), never SUM(${measure.name}); an average price is SUM(${quantity.name} * ${measure.name}) / SUM(${quantity.name})`, { role: "unit_price" });
      continue;
    }
    const level = LEVEL.exec(measure.name);
    // A level: a snapshot, a measurement or a ratio. Summing it over rows or days gives a number with no meaning.
    if (level) {
      const word = level[2].toLowerCase();
      const role = /^(balance|balances|saldo|stan|stock|inventory|on_hand|level|mrr|arr|headcount|seats)$/.test(word) ? "snapshot" : /^(rate|ratio|pct|percent|percentage|share|avg|average|mean|median|score|rating|stars|nps|kurs)$/.test(word) ? "ratio" : "measurement";
      const note = /^(balance|balances|saldo|stan|stock|inventory|on_hand|level|mrr|arr|headcount|seats)$/.test(word)
        ? "a level at one moment (a snapshot), not a flow: add it across things only on one date (all accounts today), never over days or months; per period take the last value, and count only the rows that are live on that date"
        : /^(rate|ratio|pct|percent|percentage|share|avg|average|mean|median|score|rating|stars|nps|kurs)$/.test(word)
          ? "a ratio or an average already: never SUM it; a plain AVG of it weights every row the same, so recompute it from its counts or weight it by its base"
          : "a measurement: never SUM it; show the mean, min or max per period";
      add(measure.name, "level", note, { role });
    }
    // Both signs in an amount: money in and money out, gains and losses. A sum is the net; a mean or a rank mixes both.
    if (!level && !NATURALLY_SIGNED.test(measure.name) && negative >= LIMITS.signedRows && positive >= LIMITS.signedRows && negative / filled >= LIMITS.signedShare && positive / filled >= LIMITS.signedShare) {
      add(measure.name, "signed", `both signs: ${count(positive)} rows positive (sum +${money(inflow)}), ${count(negative)} negative (sum −${money(-outflow)}); a SUM is the net. Show the positive and the negative side as two measures, and never average or rank across both signs`, { share: negative / filled });
    }
    // A few very large values: the mean says little about a typical row.
    if (filled >= LIMITS.skewRows && median > 0 && distinct > 10 && mean / median >= LIMITS.skewRatio) {
      add(measure.name, "skew", `skewed: the median${negative ? " size" : ""} is ${money(median)}, the mean ${money(mean)}, the largest ${money(largest)}; a mean or a total is set by a few large rows. Use the median for a typical value, and a histogram or the top rows for the spread`, { share: mean / median });
    }
    // A code for "unknown" or "none" in a number: -1, 999, 9999. It pulls every sum and mean.
    SENTINELS.forEach((value, index) => {
      const hits = facts[9 + index];
      const [low, high] = [facts[9 + SENTINELS.length], facts[10 + SENTINELS.length]];
      const outside = value < 0 ? low >= 0 : high < value / 5;
      if (hits / filled >= LIMITS.sentinelShare && hits >= 3 && outside) add(measure.name, "sentinel", `${count(hits)} rows hold ${value}, far outside the other values (${money(low)} … ${money(high)}): likely a code for "unknown"; leave those rows out of sums and means`, { share: hits / filled });
    });
  }

  // Text columns: currency codes, several fields in one column, labels spelled several ways.
  for (const column of texts) {
    const fact = textFacts.get(column.name)!;
    if (!fact.filled) continue;
    const c = quote(column.name);
    if ((CURRENCY_NAME.test(column.name) || (fact.codes === fact.filled && fact.distinct <= 20 && /cur|ccy|wal/i.test(column.name))) && fact.distinct > 1) {
      const found = await run(`SELECT ${c}, count(*) FROM ${t} WHERE ${c} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 6`);
      add(column.name, "currency", `${fact.distinct} currencies (${found.map(([code, n]) => `${code} ${count(Number(n))}`).join(", ")}): never add amounts across currencies; group by ${column.name}, or show one currency and say so`);
    }
    if (fact.fields / fact.filled >= LIMITS.fieldsShare && fact.filled >= Math.min(LIMITS.minRows, rows)) {
      const labels = await run(`SELECT regexp_extract(${c}, '^([^:/]{2,30}):', 1) AS label, count(*) FROM ${t} WHERE regexp_matches(${c}, '^[^:/]{2,30}:\\s') GROUP BY 1 ORDER BY 2 DESC LIMIT 6`);
      const list = labels.map(([label, n]) => `'${String(label).trim()}:' ${count(Number(n))}`).join(", ");
      add(column.name, "fields", labels.length > 1
        ? `holds several fields, each value starts with its label (${list}): one row's "${String(labels[0][0]).trim()}" is not another row's; read one field with regexp_extract(${column.name}, '^${String(labels[0][0]).trim()}:\\s*(.*)', 1)`
        : `every value starts with the label '${String(labels[0]?.[0] ?? "").trim()}:'; strip it before you show or group the values`);
    }
    if (fact.distinct > 1 && fact.distinct <= LIMITS.variantsDistinct && fact.folded < fact.distinct) {
      const groups = await run(`SELECT list(DISTINCT ${c}) FROM ${t} WHERE ${c} IS NOT NULL GROUP BY lower(trim(${c})) HAVING count(DISTINCT ${c}) > 1 LIMIT 3`);
      const sample = groups.map(([values]) => (values as unknown[]).slice(0, 3).map((value) => `'${String(value)}'`).join(" / ")).join("; ");
      add(column.name, "variants", `${fact.distinct - fact.folded} labels differ only in case or spaces (${sample}): group by lower(trim(${column.name})) so one thing is one bar`);
    }
    // Dates written in several ways. A slash date is month first when its second part goes above 12 and its first never does.
    const formats = ([["ISO (2026-03-01)", fact.isoDates, "%Y-%m-%d"], ["with slashes", fact.slash, ""], ["dotted (01.03.2026)", fact.dotted, "%d.%m.%Y"], ["with a month name", fact.named, "%d %b %Y"]] as [string, number, string][]).filter(([, n]) => n > 0);
    const dated = formats.reduce((sum, [, n]) => sum + n, 0);
    if (formats.length >= 2 && dated / fact.filled >= 0.8) {
      const monthFirst = fact.secondMax > 12 && fact.firstMax <= 12;
      const dayFirst = fact.firstMax > 12 && fact.secondMax <= 12;
      const slashFormat = monthFirst ? "%m/%d/%Y" : dayFirst ? "%d/%m/%Y" : null;
      const order = fact.slash ? (slashFormat ? `; the slash dates are ${monthFirst ? "month first (MM/DD/YYYY): their second part goes up to " + fact.secondMax : "day first (DD/MM/YYYY): their first part goes up to " + fact.firstMax}` : "; the slash dates never go above 12 in either part, so their order cannot be read from the data: ask the person") : "";
      const parse = `coalesce(${formats.map(([, , format]) => format).filter(Boolean).concat(slashFormat ? [slashFormat] : []).map((format) => `try_strptime(trim(${column.name}), '${format}')`).join(", ")})`;
      add(column.name, "date_format", `dates written in ${formats.length} ways (${formats.map(([name, n]) => `${name} ${count(n)}`).join(", ")})${order}. Parse every format, or rows drop out of time views: ${parse}`);
    }
  }

  // A currency sign inside the amount text that disagrees with the currency column, or fills it where it is empty.
  const currencyColumn = texts.find((column) => CURRENCY_NAME.test(column.name));
  for (const measure of measures.filter((item) => item.text)) {
    if (!currencyColumn) break;
    const m = quote(measure.name);
    const sign = `CASE WHEN ${m} LIKE '%$%' OR ${m} ILIKE '%usd%' THEN 'USD' WHEN ${m} ILIKE '%zł%' OR ${m} ILIKE '%pln%' THEN 'PLN' WHEN ${m} LIKE '%€%' OR ${m} ILIKE '%eur%' THEN 'EUR' WHEN ${m} LIKE '%£%' OR ${m} ILIKE '%gbp%' THEN 'GBP' END`;
    const [[signed, conflict, fills] = []] = await run(`SELECT count(*) FILTER (WHERE s IS NOT NULL), count(*) FILTER (WHERE s IS NOT NULL AND c IS NOT NULL AND s <> upper(trim(c))), count(*) FILTER (WHERE s IS NOT NULL AND (c IS NULL OR trim(c) = '')) FROM (SELECT ${sign} AS s, ${quote(currencyColumn.name)} AS c FROM ${t})`);
    if (Number(conflict) >= 3 || Number(fills) >= 3) add(measure.name, "currency", `${count(Number(signed))} values carry their own currency sign; it disagrees with ${currencyColumn.name} on ${count(Number(conflict))} rows${Number(fills) ? ` and is the only currency on ${count(Number(fills))} rows where ${currencyColumn.name} is empty` : ""}. Decide which one wins before any sum by currency`);
  }

  // Flags and statuses that mark rows which usually do not count: test, demo, staff, cancelled, pending.
  for (const column of columns.filter((item) => /^BOOL/i.test(item.type) && (EXCLUDE_FLAG.test(item.name) || INCLUDE_FLAG.test(item.name)))) {
    const c = quote(column.name);
    const [[yes, no] = []] = await run(`SELECT count(*) FILTER (WHERE ${c}), count(*) FILTER (WHERE NOT ${c}) FROM ${t}`);
    const include = INCLUDE_FLAG.test(column.name);
    const out = include ? Number(no) : Number(yes);
    if (out > 0 && out < rows) add(column.name, "exclude", include
      ? `${count(out)} rows have ${column.name} = false: they are not meant to count; leave them out of sums and counts unless the person says otherwise`
      : `${count(out)} rows (${pct(out / rows)}) have ${column.name} = true: test, demo, staff or removed rows usually do not count; leave them out of sums and counts unless the person says otherwise`, { share: out / rows, values: [include ? "false" : "true"] });
  }
  const statusColumns = texts.filter((column) => { const fact = textFacts.get(column.name)!; return fact.distinct >= 2 && fact.distinct <= 30; }).slice(0, 12);
  if (statusColumns.length) {
    const found = await run(statusColumns.map((column, index) => `SELECT ${index} AS i, CAST(${quote(column.name)} AS VARCHAR) AS v, count(*) AS n FROM ${t} WHERE ${quote(column.name)} IS NOT NULL GROUP BY 2`).join(" UNION ALL "));
    statusColumns.forEach((column, index) => {
      const skip = found.filter(([i, value]) => Number(i) === index && SKIP_STATUS.test(String(value).trim()));
      if (!skip.length) return;
      const n = skip.reduce((sum, [, , hits]) => sum + Number(hits), 0);
      add(column.name, "exclude", `values that usually do not count as done: ${skip.map(([, value, hits]) => `'${value}' ${count(Number(hits))}`).join(", ")} (${pct(n / rows)} of rows). Decide which values count (sold, paid, active) and filter the others out, or say that they are in`, { share: n / rows, values: skip.map(([, value]) => String(value)) });
    });
  }

  // Dates: the period the data covers, rows with no date, and two dates on one row that disagree.
  // Dates kept as text are read through a cast, and get the same checks.
  const textDates = texts.filter((column) => { const fact = textFacts.get(column.name)!; return fact.filled > 0 && fact.stamps / fact.filled >= LIMITS.textNumber; });
  for (const column of textDates) add(column.name, "text_number", `dates stored as text; read them with TRY_CAST(${quote(column.name)} AS TIMESTAMP)`, { cast: `TRY_CAST(${quote(column.name)} AS TIMESTAMP)` });
  const dateSql = new Map<string, string>(textDates.map((column) => [column.name, `TRY_CAST(${quote(column.name)} AS TIMESTAMP)`]));
  const dates = [...columns.filter((column) => DATE_TYPE.test(column.type)), ...textDates].filter((column) => !QUIET_DATE.test(column.name)).slice(0, 4);
  const d = (column: Column) => dateSql.get(column.name) ?? quote(column.name);
  if (dates.length) {
    const parts = dates.flatMap((column) => [`count(${d(column)})`, `CAST(min(${d(column)}) AS DATE)`, `CAST(max(${d(column)}) AS DATE)`, `count(*) FILTER (WHERE day(${d(column)}) <> 1)`]);
    const pairs: [Column, Column][] = [];
    for (let i = 0; i < dates.length; i++) for (let j = i + 1; j < dates.length; j++) pairs.push([dates[i], dates[j]]);
    for (const [a, b] of pairs) {
      const [x, y] = [`CAST(${d(a)} AS DATE)`, `CAST(${d(b)} AS DATE)`];
      parts.push(`count(*) FILTER (WHERE ${x} IS NOT NULL AND ${y} IS NOT NULL)`, `count(*) FILTER (WHERE ${x} <> ${y})`, `max(abs(date_diff('day', ${x}, ${y})))`);
    }
    const [values = []] = await run(`SELECT ${parts.join(", ")} FROM ${t}`);
    const filledOf = new Map<string, number>();
    for (const [index, column] of dates.entries()) {
      const [filled, low, high, notFirst] = [Number(values[index * 4]), values[index * 4 + 1], values[index * 4 + 2], Number(values[index * 4 + 3])];
      // A column of months (every value on the 1st) holds whole months: none of them is partial.
      const monthly = filled > 2 && notFirst === 0;
      filledOf.set(column.name, filled);
      if (!filled || low === null || high === null) continue;
      const [first, last] = [new Date(`${String(low).slice(0, 10)}T00:00:00Z`), new Date(`${String(high).slice(0, 10)}T00:00:00Z`)];
      const span = Math.round((last.getTime() - first.getTime()) / 86400000) + 1;
      if (!PROPERTY_DATE.test(column.name) && !monthly) ranges[`${table}.${column.name}`] = { first: iso(first), last: iso(last) };
      // The first and the last month: a month that the data covers only in part looks like a rise or a drop.
      // The last day of a timestamp: it stops in the middle of the day when its last row comes hours before the time
      // at which a day usually ends. A trend by day then shows a drop on that day.
      let dayEnds = "";
      if (!monthly && !PROPERTY_DATE.test(column.name) && (/^TIMESTAMP/i.test(column.type) || dateSql.has(column.name))) {
        const [[lastAt, typical, days] = []] = await run(`WITH d AS (SELECT CAST(${d(column)} AS DATE) AS day, max(${d(column)}) AS last_at FROM ${t} WHERE ${d(column)} IS NOT NULL GROUP BY 1)
          SELECT CAST((SELECT max(last_at) FROM d) AS VARCHAR), (SELECT median(epoch(last_at) - epoch(CAST(day AS TIMESTAMP))) FROM (SELECT * FROM d ORDER BY day DESC LIMIT 61 OFFSET 1)), (SELECT count(*) FROM d)`);
        const stamp = String(lastAt ?? "");
        const seconds = (Number(stamp.slice(11, 13)) * 3600) + (Number(stamp.slice(14, 16)) * 60);
        if (Number(days) >= 7 && Number(typical) >= 4 * 3600 && seconds < Number(typical) - 2 * 3600) {
          const usual = `${String(Math.floor(Number(typical) / 3600)).padStart(2, "0")}:${String(Math.floor((Number(typical) % 3600) / 60)).padStart(2, "0")}`;
          dayEnds = `the last day (${stamp.slice(0, 10)}) stops at ${stamp.slice(11, 16)}, while a day usually runs to about ${usual}: that day is partial`;
        }
      }
      const partialParts: string[] = dayEnds ? [dayEnds] : [];
      if (span >= LIMITS.partialSpan && filled / rows >= LIMITS.undatedFill && !PROPERTY_DATE.test(column.name) && !monthly) {
        const parts: string[] = partialParts;
        if (span <= 730) {
          const startMissing = first.getUTCDate() - 1;
          const firstDays = daysIn(first.getUTCFullYear(), first.getUTCMonth());
          const lastDays = daysIn(last.getUTCFullYear(), last.getUTCMonth());
          if (startMissing > LIMITS.partialDays) parts.push(`${monthName(first)} ${first.getUTCFullYear()} holds only ${firstDays - startMissing} of its ${firstDays} days`);
          if (lastDays - last.getUTCDate() > LIMITS.partialDays) parts.push(`${monthName(last)} ${last.getUTCFullYear()} holds only ${last.getUTCDate()} of its ${lastDays} days`);
        } else {
          // Over years, the last year is the one that looks like a drop.
          const yearStart = Date.UTC(last.getUTCFullYear(), 0, 1);
          const held = Math.round((last.getTime() - yearStart) / 86400000) + 1;
          const length = daysIn(last.getUTCFullYear(), 1) === 29 ? 366 : 365;
          if (held < length * 0.9) parts.push(`${last.getUTCFullYear()} holds only ${held} of its ${length} days (to ${iso(last)})`);
        }
        if (parts.length) add(column.name, "partial", `the data runs ${iso(first)} … ${iso(last)}: ${parts.join(", and ")}. A total for a partial period looks like a drop: leave it out of a trend or a period-on-period change, mark it as partial, or compare per day`, { first: iso(first), last: iso(last), ...(dayEnds ? { dayEnds: stamp(dayEnds) } : {}) });
      } else if (dayEnds) add(column.name, "partial", `${dayEnds}. Leave that day out of a daily trend, or mark it as partial`, { first: iso(first), last: iso(last), dayEnds: stamp(dayEnds) });
      // Rows with no date: a trend over this column leaves them out, a total keeps them.
      const missing = rows - filled;
      if (missing > 0 && filled / rows >= LIMITS.undatedFill) {
        const sample = await run(`SELECT * FROM ${t} WHERE ${d(column)} IS NULL LIMIT 50`);
        let because = "";
        for (const [index, other] of columns.entries()) {
          if (!/^VARCHAR/i.test(other.type) || other.name === column.name) continue;
          const seen = new Set(sample.map((row) => row[index]));
          const only = [...seen][0];
          if (seen.size !== 1 || only === null || only === undefined) continue;
          const [[withValue]] = await run(`SELECT count(*) FROM ${t} WHERE ${quote(other.name)} = '${String(only).replace(/'/g, "''")}'`);
          if (Number(withValue) === missing) { because = `; they are exactly the rows with ${other.name} = '${String(only).slice(0, 40)}'`; break; }
        }
        add(column.name, "undated", `${count(missing)} of ${count(rows)} rows have no ${column.name}${because}. A trend over ${column.name} leaves them out while a total counts them: decide whether they belong (pending, cancelled, not yet booked) and say it`, { share: missing / rows });
      }
    }
    pairs.forEach(([a, b], index) => {
      const at = dates.length * 4 + index * 3;
      const [both, differ, most] = [Number(values[at]), Number(values[at + 1]), Number(values[at + 2])];
      if (both >= Math.min(LIMITS.minRows, rows) && differ / both >= LIMITS.datesShare && (filledOf.get(a.name) ?? 0) / rows >= LIMITS.undatedFill && (filledOf.get(b.name) ?? 0) / rows >= LIMITS.undatedFill) {
        add(a.name, "dates", `differs from ${b.name} on ${pct(differ / both)} of rows (by up to ${count(most)} days): the two dates put rows in different days or months, so pick one for every time view and name it`, { sibling: b.name, share: differ / both });
      }
    });
  }

  // Exact copies of a row: a count or a sum counts them twice.
  if (rows <= 1_000_000 && columns.every((column) => !/\[\]|STRUCT|MAP|UNION/i.test(column.type))) {
    const [[copies]] = await run(`SELECT coalesce(sum(n - 1), 0) FROM (SELECT ${columns.map((column) => quote(column.name)).join(", ")}, count(*) AS n FROM ${t} GROUP BY ALL HAVING count(*) > 1)`);
    const extra = Number(copies);
    if (extra >= LIMITS.duplicateRows && extra / rows >= LIMITS.duplicateShare) add(columns[0].name, "duplicate", `${count(extra)} rows are exact copies of another row (${pct(extra / rows)}): a count or a sum counts them more than once; check whether they are real repeats before you count rows`, { share: extra / rows });
  }
  return traps;
};

// An event table counts something that a fact table also holds: `onboarding_completed` events against rows with
// `onboarding_completed_at`. Far more events than facts means the event fires more than once per thing.
const eventTraps = async (run: Run, tables: Map<string, Column[]>): Promise<Trap[]> => {
  const facts = new Map<string, { table: string; column: string }>();
  for (const [table, columns] of tables) {
    for (const column of columns) {
      const stem = /^(.+)_at$/i.exec(column.name)?.[1];
      if (stem && /^(TIMESTAMP|DATE)/i.test(column.type) && !/^(created|updated|deleted)$/i.test(stem) && !facts.has(stem.toLowerCase())) facts.set(stem.toLowerCase(), { table, column: column.name });
    }
  }
  if (!facts.size) return [];
  const traps: Trap[] = [];
  const stems = [...facts.keys()].map((stem) => `'${stem.replace(/'/g, "''")}'`).join(", ");
  await Promise.all([...tables].filter(([table]) => /event/i.test(table)).map(async ([table, columns]) => {
    const name = columns.find((column) => EVENT_NAME.test(column.name) && /^VARCHAR/i.test(column.type));
    if (!name) return;
    const amount = columns.find((column) => EVENT_COUNT.test(column.name) && NUMERIC.test(column.type));
    const total = amount ? `sum(${quote(amount.name)})` : "count(*)";
    const found = await run(`SELECT lower(${quote(name.name)}), ${total} FROM ${quote(table)} WHERE lower(${quote(name.name)}) IN (${stems}) GROUP BY 1`);
    for (const [event, events] of found) {
      const fact = facts.get(String(event))!;
      const [[filled]] = await run(`SELECT count(${quote(fact.column)}) FROM ${quote(fact.table)}`);
      const [many, few] = [Number(events), Number(filled)];
      if (few >= LIMITS.eventFacts && many >= few * LIMITS.eventRatio) {
        traps.push({ table, column: name.name, kind: "event", share: many / few, note: `event '${event}' counts ${count(many)} times, but only ${count(few)} rows have ${fact.table}.${fact.column}: the event fires more than once; count ${fact.table}.${fact.column} for how many did it` });
      }
    }
  }));
  return traps;
};

// Runs tasks with at most `width` at a time, and starts none after the deadline.
const pool = async <T>(tasks: (() => Promise<T>)[], width: number, deadline: number) => {
  const out: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, async () => {
    while (next < tasks.length && performance.now() < deadline) out.push(await tasks[next++]());
  }));
  return out;
};

// Every check is on its own: one that fails or runs late is skipped, it never breaks source open. `complete` is
// false when the budget ran out, so the caller does not keep a partial profile for good.
export type Profile = { traps: Trap[]; complete: boolean; ranges: Ranges };
export const profile = async (db: Database, budgetMs = 6000): Promise<Profile> => {
  const run: Run = async (sql) => (await db.query(sql, 1000)).rows;
  const safe = async <T>(task: () => Promise<T[]>): Promise<T[]> => { try { return await task(); } catch (error) { if (process.env.MORPH_DEBUG_PROFILE) console.warn("[profile]", (error as Error).message.slice(0, 300)); return []; } };
  let columns: string[][] = [];
  try {
    columns = (await db.query("SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c JOIN duckdb_tables() t ON t.table_name = c.table_name AND t.schema_name = 'main' WHERE c.table_schema = 'main' ORDER BY c.table_name, c.ordinal_position", 20000)).rows as string[][];
  } catch { return { traps: [], complete: false, ranges: {} }; }
  const tables = new Map<string, Column[]>();
  for (const [table, name, type] of columns) tables.set(table, [...(tables.get(table) ?? []), { name, type }]);
  const traps: Trap[] = [];
  const deadline = performance.now() + budgetMs;
  let started = 0;
  // The first pass on every table comes first, so a large source that runs out of time still has the older checks.
  const first = [...tables].map(([table, list]) => () => { started += 1; return safe(() => tableTraps(run, table, list)).then((found) => { traps.push(...found); }); });
  const ranges: Ranges = {};
  const second = [...tables].map(([table, list]) => () => { started += 1; return safe(() => shapeTraps(run, table, list, ranges)).then((found) => { traps.push(...found); }); });
  const tasks = [...first, ...second];
  const work = Promise.all([pool(tasks, 6, deadline), safe(() => eventTraps(run, tables)).then((found) => { traps.push(...found); })]).then(() => started === tasks.length);
  let timer: Timer | undefined;
  const complete = await Promise.race([work, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), budgetMs); })]);
  clearTimeout(timer);
  return { ranges, traps: [...traps].sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column) || a.kind.localeCompare(b.kind)), complete };
};

// The notes for one column, as they go into the schema notes.
export const notesFor = (traps: Trap[]) => {
  const map = new Map<string, string[]>();
  for (const trap of traps) {
    const key = `${trap.table}.${trap.column}`;
    map.set(key, [...(map.get(key) ?? []), trap.note]);
  }
  return map;
};
