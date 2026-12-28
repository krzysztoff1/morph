// A new file on what the person already taught Morph: the rules, the board views and the editable lookup tables of
// another board, without its data. Views name the table of the old file, and a new file gets a new table name, so the
// name is mapped when the columns are the same. A view that cannot be mapped, or that does not run on the new data, is
// left out and named, never copied broken.
import { VIEW_NAME, type View, type ViewInfo } from "./views";

type Table = { name: string; fields: { name: string; kind: string }[] };

const columns = (table: Table) => table.fields.map((field) => field.name.toLowerCase());
export const sameColumns = (a: Table, b: Table) => { const [left, right] = [new Set(columns(a)), new Set(columns(b))]; return left.size === right.size && [...left].every((name) => right.has(name)); };

// Which new table stands for each old one. A note says why one has none.
export const mapTables = (old: Table[], fresh: Table[]) => {
  const map = new Map<string, string>();
  const notes: string[] = [];
  for (const table of old) {
    const twins = fresh.filter((item) => sameColumns(table, item));
    const chosen = twins.find((item) => item.name === table.name) ?? (twins.length === 1 ? twins[0] : null);
    if (chosen) {
      // Two old tables on one new one: a view that adds the two up would count each new row twice.
      const rivals = old.filter((item) => item !== table && sameColumns(item, table));
      if (rivals.length && chosen.name !== table.name) { notes.push(`table ${table.name}: ${rivals.map((item) => item.name).join(", ")} on the old board has the same columns, so it is not clear which of them ${chosen.name} replaces`); continue; }
      map.set(table.name, chosen.name);
      const other = table.fields.flatMap((field) => { const twin = chosen.fields.find((item) => item.name.toLowerCase() === field.name.toLowerCase())!; return twin.kind === field.kind ? [] : [`${field.name} was ${field.kind}, now ${twin.kind}`]; });
      if (other.length) notes.push(`table ${chosen.name} has the columns of ${table.name}, but other types: ${other.join("; ")}`);
      continue;
    }
    if (twins.length) { notes.push(`table ${table.name}: ${twins.map((item) => item.name).join(" and ")} both have its columns, so it is not clear which one replaces it`); continue; }
    const have = new Set(columns(table));
    const near = [...fresh].sort((a, b) => columns(b).filter((name) => have.has(name)).length - columns(a).filter((name) => have.has(name)).length)[0];
    const missing = near ? table.fields.filter((field) => !columns(near).includes(field.name.toLowerCase())).map((field) => field.name) : [];
    const extra = near ? near.fields.filter((field) => !have.has(field.name.toLowerCase())).map((field) => field.name) : [];
    notes.push(`table ${table.name}: no table has the same columns${near && missing.length < table.fields.length ? ` (${near.name}${missing.length ? ` lacks ${missing.join(", ")}` : ""}${missing.length && extra.length ? " and" : ""}${extra.length ? ` also has ${extra.join(", ")}` : ""})` : ""}`);
  }
  return { map, notes };
};

// The parts of a query that can name a table: words and "quoted names", outside texts and comments.
const PART = /'(?:[^']|'')*'|"((?:[^"]|"")*)"|--[^\n]*|\/\*[\s\S]*?\*\/|\$\$[\s\S]*?\$\$|[\p{L}_][\p{L}\p{N}_$]*/gu;
const nameOf = (part: string, quoted: string | undefined) => (quoted !== undefined ? quoted.replace(/""/g, '"') : /^['$/-]/.test(part) ? null : part)?.toLowerCase() ?? null;
export const namesIn = (sql: string) => new Set([...sql.matchAll(PART)].map((match) => nameOf(match[0], match[1])).filter((name): name is string => name !== null));
export const renameTables = (sql: string, map: Map<string, string>) => {
  const names = new Map([...map].map(([from, to]) => [from.toLowerCase(), to]));
  return sql.replace(PART, (part, quoted) => { const to = names.get(nameOf(part, quoted) ?? ""); return to === undefined ? part : `"${to.replace(/"/g, '""')}"`; });
};

// The old views as the new board can have them, each tried on the new data in its place.
//   carried: tables with the same name on both boards (the lookup tables).
//   describe: runs views on the new board, as describeViews does.
export const mapViews = async (options: { views: View[]; before: ViewInfo[]; old: Table[]; carried: string[]; map: Map<string, string>; taken: string[]; own: View[]; describe: (views: View[]) => Promise<ViewInfo[]> }) => {
  const { views, before, old, carried, map, taken, own, describe } = options;
  const kept: View[] = [];
  const notes: string[] = [];
  const lost = new Set<string>();
  const fields = new Set(old.flatMap(columns));
  for (const view of views) {
    const leave = (why: string) => { lost.add(view.name); notes.push(`view ${view.name} was not copied: ${why}`); };
    const was = before.find((item) => item.name === view.name);
    if (was?.error) { leave("it does not run on the old board"); continue; }
    if (own.some((item) => item.name === view.name) || taken.includes(view.name) || !VIEW_NAME.test(view.name)) { leave("the board has something with that name"); continue; }
    const read = namesIn(view.sql);
    const gone = views.map((item) => item.name).filter((name) => lost.has(name) && read.has(name));
    if (gone.length) { leave(`it reads the view ${gone.join(", ")}`); continue; }
    // A name that is also a column counts as a table only after FROM or JOIN. One that this misses does not run below.
    const isRead = (name: string) => read.has(name.toLowerCase()) && (!fields.has(name.toLowerCase()) || new RegExp(`\\b(from|join)\\s+"?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(view.sql));
    const tables = old.map((table) => table.name).filter((name) => isRead(name) && !carried.includes(name));
    const unmapped = tables.filter((name) => !map.has(name));
    if (unmapped.length) { leave(`it reads ${unmapped.join(", ")}, which has no table here`); continue; }
    const changed = new Map(tables.filter((name) => map.get(name) !== name).map((name) => [name, map.get(name)!]));
    // A column with the name of the table: a new name for the one would hit the other.
    const unclear = [...changed.keys()].filter((name) => fields.has(name.toLowerCase()));
    if (unclear.length) { leave(`${unclear.join(", ")} is the name of a table and of a column, so its SQL cannot be changed safely`); continue; }
    const next = { ...view, sql: renameTables(view.sql, changed), at: new Date().toISOString() };
    const now = (await describe([...own, ...kept, next])).at(-1)!;
    if (now.error) { leave(`it does not run on the new data: ${now.error}`); continue; }
    const names = (info?: ViewInfo) => info?.columns.map((column) => column.name).join(", ");
    if (names(was) !== names(now)) { leave(`it would give other columns here (${names(now)}; before: ${names(was)})`); continue; }
    kept.push(next);
    if (now.rows === 0 && was?.rows) notes.push(`view ${view.name} gives no rows on the new data`);
    const days = [...new Set(view.sql.match(/\b(?:19|20)\d\d-[01]\d(?:-[0-3]\d)?\b/g) ?? [])];
    if (days.length) notes.push(`view ${view.name} holds fixed dates (${days.slice(0, 4).join(", ")}): check that they fit the new data`);
  }
  return { kept, notes };
};
