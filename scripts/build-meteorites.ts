// Builds sample/meteorites-demo.duckdb, the board of the film: every meteorite with a known place and year, up to 2013.
// Data: "Meteorite Landings", The Meteoritical Society by way of NASA's open data, from the copy in tidytuesday
// (2019-06-11). The download is checked against a hash, so every build has the same rows.
//   bun run sample:meteorites [file.csv]
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

const SOURCE = "https://raw.githubusercontent.com/rfordatascience/tidytuesday/main/data/2019/2019-06-11/meteorites.csv";
const SHA256 = "dea9a2f630c660d0d9d53cfbcb49eecb376bfe756199013c007d8846a540856b";
const OUT = new URL("../sample/meteorites-demo.duckdb", import.meta.url).pathname;

const bytes = process.argv[2] ? await Bun.file(process.argv[2]).arrayBuffer() : await (await fetch(SOURCE)).arrayBuffer();
const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
if (hash !== SHA256) throw new Error(`The source file changed: sha256 ${hash}`);
const raw = join(tmpdir(), `morph-meteorites-${process.pid}.csv`);
await Bun.write(raw, bytes);

for (const path of [OUT, `${OUT}.wal`]) rmSync(path, { force: true });
const instance = await DuckDBInstance.create(OUT);
const db = await instance.connect();
try {
  // Left out: no place, no year, the place 0,0, and years or places that cannot be right.
  await db.run(`CREATE TABLE meteorites AS
    SELECT name, year, round(mass / 1000, 4) AS mass_kg, fall = 'Fell' AS seen_falling, class AS type, round(lat, 3) AS latitude, round(long, 3) AS longitude
    FROM read_csv('${raw.replace(/'/g, "''")}', header = true, nullstr = ['', 'NA'],
      types = {'year': 'INTEGER', 'mass': 'DOUBLE', 'lat': 'DOUBLE', 'long': 'DOUBLE'})
    WHERE lat IS NOT NULL AND long IS NOT NULL AND year BETWEEN 860 AND 2013 AND NOT (lat = 0 AND long = 0) AND abs(long) <= 180
    ORDER BY year, name`);
  const notes: Record<string, string> = {
    year: "the year it was seen falling, or the year it was found",
    mass_kg: "recovered mass in kilograms; empty when unknown",
    seen_falling: "true: people saw it fall. false: found later",
    type: "class of the meteorite, e.g. L6, Iron, IIIAB (an iron group is written Iron, ...), Lunar, Martian (shergottite)",
    latitude: "223 Yamato meteorites from Antarctica have the wrong latitude 0 in the source",
  };
  await db.run("COMMENT ON TABLE meteorites IS 'Meteorites with a known place and year, up to 2013. Source: The Meteoritical Society, by way of NASA'");
  for (const [column, note] of Object.entries(notes)) await db.run(`COMMENT ON COLUMN meteorites.${column} IS '${note.replace(/'/g, "''")}'`);
  await db.run("CHECKPOINT");
  console.log((await db.runAndReadAll("SELECT count(*) AS rows, count(*) FILTER (seen_falling) AS seen_falling FROM meteorites")).getRowObjects());
} finally {
  db.closeSync();
  instance.closeSync?.();
  rmSync(raw, { force: true });
}
console.log(`${OUT} ready (${(Bun.file(OUT).size / 1e6).toFixed(1)} MB)`);
