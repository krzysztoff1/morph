// Where Morph keeps its boards: one home for all projects, ~/.morph (or MORPH_HOME). A board is the unit:
// it has a name and its own data, so one board can mix a file, rows a client pushed and the output of
// recipes. Each board is one folder:
//   boards/<id>/data.duckdb   every table of the board
//   boards/<id>/board.json    name, pin, the program and its versions, layout, range, goal, audit
//   boards/<id>/rules.json    the person's corrections for this data
//   boards/<id>/schema.json   cached schema notes
//   shots/<id>/*.png          the last pictures of a board (morph shot), next to boards/
// The server's own files (port file, log, lock, Claude work folders) sit at the top of the home.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { HOME } from "./home";

export const BOARD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

// "lookup": a small table the person edits in the page (a category for each merchant), pushed with --editable.
export type Origin = { kind: "file" | "pushed" | "recipe" | "copy" | "lookup"; from: string; at: string; note?: string };
export type Meta = { id: string; name: string; pinned: boolean; created: string; opened: string; origins: Record<string, Origin> };
export type Saved = { meta: Meta; app: any | null; sessions: Record<string, any> };

export const slug = (text: string) => String(text).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "") || "board";
export const cleanName = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
const label = (id: string) => id.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());

export const createStore = (home = HOME) => {
  const root = join(home, "boards");
  const dir = (id: string) => join(root, id);
  const file = (id: string) => join(dir(id), "board.json");
  const data = (id: string) => join(dir(id), "data.duckdb");
  // A folder is a board when it holds a data file; ids are read from the disk each time, so a board that
  // another process added shows at once.
  const ids = () => (existsSync(root) ? readdirSync(root).filter((id) => BOARD_ID.test(id) && existsSync(data(id))) : []);
  const has = (id: string) => BOARD_ID.test(id) && existsSync(data(id));

  const fresh = (id: string, name?: string): Meta => {
    const at = new Date().toISOString();
    return { id, name: cleanName(name) || label(id), pinned: false, created: at, opened: at, origins: {} };
  };
  // board.json is small and read and written whole, synchronously, so two writers in this process never interleave.
  const read = (id: string): Saved => {
    let saved: any = null;
    try { saved = JSON.parse(readFileSync(file(id), "utf8")); } catch { /* a board with no state yet */ }
    const meta = { ...fresh(id), ...(saved?.meta ?? {}), id };
    if (!saved?.meta) meta.created = meta.opened = existsSync(data(id)) ? statSync(data(id)).mtime.toISOString() : meta.created;
    return { meta, app: saved?.app ?? null, sessions: saved?.sessions ?? {} };
  };
  const write = (id: string, change: Partial<Saved>) => {
    const next = { ...read(id), ...change };
    mkdirSync(dir(id), { recursive: true });
    const temp = `${file(id)}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(next));
    renameSync(temp, file(id));
    return next;
  };
  const meta = (id: string) => read(id).meta;
  const setMeta = (id: string, change: Partial<Meta>) => write(id, { meta: { ...meta(id), ...change, id } }).meta;
  const setOrigin = (id: string, table: string, origin: Omit<Origin, "at">) => {
    const current = meta(id);
    return setMeta(id, { origins: { ...current.origins, [table]: { ...origin, at: new Date().toISOString() } } });
  };

  // A free id for a name: the name's slug, then slug-2, slug-3…
  const freeId = (name: string) => {
    const base = slug(name);
    if (!existsSync(dir(base))) return base;
    for (let index = 2; ; index++) if (!existsSync(dir(`${base}-${index}`))) return `${base}-${index}`;
  };

  // A new board with an empty data file, so it opens before any table is in it.
  const create = async (name: string, id = freeId(name)) => {
    if (!BOARD_ID.test(id)) throw new Error("Board id: lower case letters, digits and -.");
    if (existsSync(dir(id))) throw new Error(`A board ${id} exists.`);
    mkdirSync(dir(id), { recursive: true });
    const instance = await DuckDBInstance.create(data(id));
    instance.closeSync?.();
    return write(id, { meta: fresh(id, name), app: null, sessions: {} }).meta;
  };

  // A deleted board is moved out of the way, not erased, so a slip can be undone by hand.
  const remove = (id: string) => {
    if (!has(id)) return false;
    const trash = join(home, "trash");
    mkdirSync(trash, { recursive: true });
    renameSync(dir(id), join(trash, `${id}-${Date.now()}`));
    // Its pictures (morph shot) can be made again, and must not outlive it.
    rmSync(join(home, "shots", id), { recursive: true, force: true });
    return true;
  };

  // The data of a new board is a copy of another board's file. This is the one place that decides how two
  // boards share data, so a later "shared data" option changes only this.
  const copyData = (from: string, to: string) => {
    copyFileSync(data(from), data(to));
    if (existsSync(`${data(from)}.wal`)) copyFileSync(`${data(from)}.wal`, `${data(to)}.wal`);
  };

  // Boards in the order the top bar shows them: pinned first, then the most recently opened.
  const list = () => ids().map(meta).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.opened.localeCompare(a.opened));

  return { home, root, dir, data, ids, has, read, write, meta, setMeta, setOrigin, freeId, create, remove, list, copyData };
};

export type Store = ReturnType<typeof createStore>;
