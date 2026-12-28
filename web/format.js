const fixed = (digits) => new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const num = (value, digits) => {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number)) return "–";
  return fixed(Number.isInteger(digits) ? digits : Number.isInteger(number) ? 0 : Math.abs(number) < 10 ? 2 : 1).format(number);
};
export const compact = (value) => (Number.isFinite(Number(value)) ? compactFormat.format(Number(value)) : "–");
export const pct = (ratio, digits = 0) => (Number.isFinite(Number(ratio)) ? `${fixed(digits).format(Number(ratio) * 100)}%` : "–");
export const signed = (ratio, digits = 0) => {
  const number = Number(ratio);
  if (!Number.isFinite(number)) return "–";
  return `${number > 0 ? "+" : number < 0 ? "−" : ""}${fixed(digits).format(Math.abs(number) * 100)}%`;
};
// Money in the currency of the data. A symbol that reads as a prefix ($, £, €, ¥) goes in front; other
// currencies get their code or symbol after the number ("2,624,350 zł"). With no known currency there is no symbol.
const PREFIX = new Set(["$", "£", "€", "¥", "₹", "₩", "₺", "₪", "₫", "₱", "A$", "CA$", "NZ$", "HK$", "R$", "MX$"]);
const symbolOf = (currency) => {
  try { return new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value || currency; } catch { return null; }
};
// The decimals of amounts that are read together (one chart, one column, one list): the same for all of them. None when
// the largest is 1,000 or more, or when all are whole; two otherwise, and when a small amount would read as 0.
export const moneyDigits = (values) => {
  let largest = 0;
  let whole = true;
  let lost = false;
  for (const value of values) {
    const size = value === null || value === undefined || value === "" ? NaN : Math.abs(Number(value));
    if (!Number.isFinite(size)) continue;
    largest = Math.max(largest, size);
    whole &&= Number.isInteger(size);
    lost ||= size > 0 && size < 0.5;
  }
  return whole || (largest >= 1000 && !lost) ? 0 : 2;
};
export const money = (value, currency, decimals) => {
  const number = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(number)) return "–";
  const digits = decimals ?? moneyDigits([number]);
  const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(number));
  const symbol = typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency) ? symbolOf(currency.toUpperCase()) : null;
  const sign = number < 0 ? "−" : "";
  if (!symbol) return `${sign}${amount}`;
  return PREFIX.has(symbol) ? `${sign}${symbol}${amount}` : `${sign}${amount} ${symbol}`;
};
export const time = (seconds, places = 3) => {
  const total = Number(seconds);
  if (seconds === null || seconds === undefined || !Number.isFinite(total)) return "–";
  const abs = Math.abs(total);
  const hours = Math.floor(abs / 3600);
  const minutes = Math.floor((abs % 3600) / 60);
  const rest = (abs % 60).toFixed(places);
  const padded = rest.padStart(places ? places + 3 : 2, "0");
  const sign = total < 0 ? "−" : "";
  if (hours) return `${sign}${hours}:${String(minutes).padStart(2, "0")}:${padded}`;
  return minutes ? `${sign}${minutes}:${padded}` : `${sign}${rest}`;
};
export const gap = (seconds, places = 3) => (Number.isFinite(Number(seconds)) && seconds !== null ? `${Number(seconds) < 0 ? "−" : "+"}${Math.abs(Number(seconds)).toFixed(places)}` : "–");

const delta = (value, digits) => (Number.isFinite(Number(value)) && value !== null ? `${Number(value) > 0 ? "+" : Number(value) < 0 ? "−" : ""}${num(Math.abs(Number(value)), digits)}` : "–");
const FORMATS = { num, compact, pct, signed, delta, money, time, gap };
export const FORMAT_NAMES = Object.keys(FORMATS);
const AXIS = { time: (value) => time(value, Number.isInteger(value) ? 0 : 1), gap: (value) => gap(value, 0), money: (value) => (Math.abs(value) >= 10000 ? `$${compact(value)}` : money(value)), num: (value) => (Math.abs(value) >= 100000 ? compact(value) : num(value)) };

// A chart format arrives as a name ("time"), a named helper ({ __fmt }) or an opaque sandbox function ({ __fn }).
// `values` are the numbers that the chart or the list shows: they decide the decimals of money once.
export const resolveFormat = (format, axis = false, values = null) => {
  const name = typeof format === "string" ? format : format?.__fmt;
  if (name === "money") {
    const currency = format?.currency ?? null;
    const digits = values ? moneyDigits(values) : undefined;
    return axis ? (value) => (Math.abs(value) >= 10000 ? money(value, null).replace(/^(−?)(.*)$/, (_, sign, rest) => money(1, currency).replace("1", `${sign}${compact(value).replace("-", "")}`)) : money(value, currency)) : (value) => money(value, currency, digits);
  }
  // An axis gives each tick's place after its value; a format would read that as the number of decimals.
  if (axis) { const write = AXIS[name] || FORMATS[name] || AXIS.num; return (value) => write(value); }
  return FORMATS[name] || num;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const monthYear = new Intl.DateTimeFormat("en-GB", { month: "short", year: "2-digit" });
const dayYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "2-digit" });

// Category labels: ISO dates become "12 Dec".
export const categoryFormatter = (values) => {
  const dates = values.filter((value) => typeof value === "string" && ISO_DAY.test(value));
  if (!values.length || dates.length !== values.length) return (value) => String(value ?? "");
  const months = values.every((value) => value.slice(8, 10) === "01");
  const years = new Set(values.map((value) => value.slice(0, 4))).size > 1;
  const formatter = months ? monthYear : years ? dayYear : shortDay;
  return (value) => formatter.format(new Date(`${String(value).slice(0, 10)}T12:00:00`));
};

// ---------- time axes ----------
// A line over days, weeks or months must not skip a period that has no row, and a first or last period that
// the data covers only in part must not read as a real drop.
const DAY_MS = 86400000;
const PERIOD = /^(\d{4})-(\d{2})(?:-(\d{2}))?([ T]00:00(?::00(?:\.0+)?)?)?$/;
const dayNumber = (text) => Date.UTC(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1, Number(text.slice(8, 10))) / DAY_MS;
const dayText = (number) => new Date(number * DAY_MS).toISOString().slice(0, 10);
const addMonths = (day, months) => {
  const date = new Date(dayNumber(day) * DAY_MS);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)).toISOString().slice(0, 10);
};
// The regular date axis of a list of categories: its unit and every period from the first to the last, in the
// same text form as the categories. Null when the categories are not regular dates in order: the dates must sit
// on the unit's grid, most steps must be one unit, and the fill may add at most half as many periods again.
// Race days that fall on Sundays a few weeks apart are not a weekly axis, so no week is invented.
const MOST_STEPS = 0.6;
const MAX_ADDED = 0.5;
export const timeAxis = (categories) => {
  if (!Array.isArray(categories) || categories.length < 3) return null;
  const parsed = categories.map((value) => (typeof value === "string" ? PERIOD.exec(value) : null));
  if (parsed.some((match) => !match)) return null;
  const monthOnly = parsed.every((match) => !match[3]);
  if (!monthOnly && parsed.some((match) => !match[3])) return null;
  const suffix = monthOnly ? "" : parsed[0][4] || "";
  const days = parsed.map((match) => `${match[1]}-${match[2]}-${match[3] || "01"}`);
  const numbers = days.map(dayNumber);
  for (let index = 1; index < numbers.length; index++) if (!(numbers[index] > numbers[index - 1])) return null;
  const steps = (unitOf) => numbers.slice(1).map((value, index) => unitOf(numbers[index], value));
  const months = (from, to) => { const a = new Date(from * DAY_MS); const b = new Date(to * DAY_MS); return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth(); };
  let unit = null;
  let step = null;
  if (monthOnly || days.every((day) => day.endsWith("-01"))) { unit = "month"; step = steps(months); }
  else if (numbers.every((value) => (value - numbers[0]) % 7 === 0)) { unit = "week"; step = steps((from, to) => (to - from) / 7); }
  else { unit = "day"; step = steps((from, to) => to - from); }
  if (step.filter((value) => value === 1).length < step.length * MOST_STEPS) return null;
  const total = step.reduce((sum, value) => sum + value, 0) + 1;
  if (total > categories.length * (1 + MAX_ADDED) || total > 2000) return null;
  const full = [];
  for (let day = days[0]; full.length < total; day = unit === "month" ? addMonths(day, 1) : dayText(dayNumber(day) + (unit === "week" ? 7 : 1))) full.push(day);
  const keys = full.map((day) => (monthOnly ? day.slice(0, 7) : `${day}${suffix}`));
  return { unit, keys, days: full };
};
// Values that are counts, so a missing period is a zero. The default is a gap: zero only with a count signal
// (the column or series is named like a count, or the values already hold a 0), whole numbers never negative,
// and never a series that never falls (a running total) or a rank.
const COUNT_NAME = /(^|[^a-z])(count|counts|n|num|number|orders?|signups?|sign_ups?|events?|visits?|visitors?|users?|sessions?|views?|pageviews?|clicks?|registrations?|bookings?|sales|purchases?|messages?|logins?|downloads?|installs?|tickets?|total)([^a-z]|$)/i;
const RANK_NAME = /(^|[^a-z])(rank|ranking|position|pos|place|standing|cumulative|cum|running|to_date|ytd)([^a-z]|$)/i;
export const countLike = (values, name = "") => {
  const numbers = values.filter((value) => value !== null && value !== undefined);
  if (!numbers.length || !numbers.every((value) => Number.isInteger(value) && value >= 0)) return false;
  if (RANK_NAME.test(String(name))) return false;
  if (numbers.length >= 3 && numbers.every((value, index) => index === 0 || value >= numbers[index - 1]) && numbers[numbers.length - 1] > numbers[0]) return false;
  return COUNT_NAME.test(String(name)) || numbers.includes(0);
};
// Puts each value at its period on the full axis. For a count, every period without a value is 0; otherwise a
// period without a value is a gap. `count` is decided once per chart, so all its series agree.
export const fillPeriods = (categories, keys, values, count = countLike(values)) => {
  const at = new Map(categories.map((category, index) => [category, values[index]]));
  return keys.map((key) => at.get(key) ?? (count ? 0 : null));
};
// The first and last period when the data covers it only in part: the data starts after the period starts,
// or ends before the period ends. `span` is the first and last day of the data ({ min, max } ISO days).
export const partialPeriods = (axis, span) => {
  const partial = new Map();
  if (!axis || axis.unit === "day" || !span?.min || !span?.max) return partial;
  const endOf = (day) => (axis.unit === "week" ? dayText(dayNumber(day) + 6) : dayText(dayNumber(addMonths(day, 1)) - 1));
  const first = axis.days[0];
  const last = axis.days[axis.days.length - 1];
  const name = axis.unit;
  if (span.min > first && span.min <= endOf(first)) partial.set(axis.keys[0], `Partial ${name}: the data starts ${span.min}`);
  if (span.max < endOf(last) && span.max >= last) partial.set(axis.keys[axis.keys.length - 1], `Partial ${name}: the data ends ${span.max}`);
  return partial;
};
