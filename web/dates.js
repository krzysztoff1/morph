// Date helpers for board programs. The sandbox gets this file inlined before its runtime; the tests read it as a
// module. Days are ISO strings ("2026-12-10"), the form the rows hold: a helper takes an ISO day, a timestamp
// or a Date, and gives back an ISO day, so its result can go straight into a filter, a mark or date().
const morphDates = (() => {
  const DAY = 86400000;
  // The calendar day of a value, as a UTC midnight time. A Date counts by its local day, as the person sees it.
  const dayOf = (value) => {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
    if (typeof value === "number") return Number.isFinite(value) ? dayOf(new Date(value)) : null;
    const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(value ?? ""));
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3] ?? 1)) : null;
  };
  const text = (time) => new Date(time).toISOString().slice(0, 10);
  // "2026-12-10" from a Date, a timestamp or a day; "–" when it is no date.
  const isoDay = (value) => {
    const day = dayOf(value);
    return day === null ? "–" : text(day);
  };
  // The day n days after (or before, with a negative n) a day.
  const addDays = (value, days) => {
    const day = dayOf(value);
    const count = Number(days);
    return day === null || !Number.isFinite(count) ? "–" : text(day + Math.round(count) * DAY);
  };
  // Whole days from a to b: daysBetween("2026-12-01", "2026-12-10") is 9. Negative when b is earlier.
  const daysBetween = (from, to) => {
    const [a, b] = [dayOf(from), dayOf(to)];
    return a === null || b === null ? NaN : Math.round((b - a) / DAY);
  };
  // Today, as the person's calendar has it.
  const today = () => text(dayOf(new Date()));
  return { dayOf, isoDay, addDays, daysBetween, today };
})();
if (typeof module !== "undefined") module.exports = morphDates;
