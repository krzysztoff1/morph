// Bakes assets/art.js (the creature and the objects) and assets/falls.js (the data).
// Run it from the repository root: bun site/tools/build.mjs
import { deflateRawSync } from "node:zlib";
import { writeFileSync, readFileSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";
import { geoContains } from "d3-geo";
import { feature } from "topojson-client";
import { sample } from "./sculpt.mjs";
import { chameleon, EYE, MOUTH } from "./chameleon.mjs";
import * as objects from "./objects.mjs";

const out = new URL("../assets/", import.meta.url);
const pack = (bytes) => deflateRawSync(Buffer.from(bytes), { level: 9 }).toString("base64");
const X0 = -2.85, Y1 = 1.44, W = 6.35, H = 2.72;
const creature = (cell) => sample(chameleon, { x0: X0, y1: Y1, cell, cols: Math.ceil(W / cell), rows: Math.ceil(H / cell) });

const db = await (await DuckDBInstance.create("sample/meteorites-demo.duckdb", { access_mode: "READ_ONLY" })).connect();
const falls = (await db.runAndReadAll("select name, year, mass_kg, type, latitude, longitude from meteorites where seen_falling order by year, name")).getRowObjectsJson();
const kind = (t) => /^iron/i.test(t) ? 1 : /mesosiderite|pallasite/i.test(t) ? 2 : /martian/i.test(t) ? 3 : /unknown/i.test(t) ? 4 : 0;

// A creature with exactly one dot for each fall.
let lo = 0.05, hi = 0.14, small = null;
for (let i = 0; i < 26; i++) { const cell = (lo + hi) / 2, art = creature(cell), n = art.shade.filter(Boolean).length; if (n >= falls.length) { small = { cell, art, n }; lo = cell; } else hi = cell; }
let extra = small.n - falls.length;
for (let i = small.art.shade.length - 1; i >= 0 && extra > 0; i--) if (small.art.shade[i] && small.art.mat[i] === 5) { small.art.shade[i] = 0; extra--; }

const art = (a, cell) => ({ cols: a.cols, rows: a.rows, eye: [(EYE[0] - X0) / cell, (Y1 - EYE[1]) / cell, 0.27 / cell], mouth: [(MOUTH[0] - X0) / cell, (Y1 - MOUTH[1]) / cell], data: pack([...a.nx, ...a.ny, ...a.shade, ...a.mat]) });
const FRAMES = 24, SIZE = 60, L = [-0.45, 0.75, 0.5].map((v) => v / Math.hypot(0.45, 0.75, 0.5));
const things = {};
for (const [name, make] of Object.entries(objects)) {
  const bytes = [];
  for (let f = 0; f < FRAMES; f++) {
    const s = sample(make((f / FRAMES) * Math.PI * 2), { x0: -1.42, y1: 1.42, cell: 2.84 / SIZE, cols: SIZE, rows: SIZE });
    for (let i = 0; i < SIZE * SIZE; i++) {
      if (!s.shade[i]) { bytes.push(0); continue; }
      const nx = (s.nx[i] - 128) / 127, ny = (s.ny[i] - 128) / 127, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), m = s.mat[i];
      let t = Math.pow(Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]), 2) * (s.shade[i] / 255);
      if (m === 2) t *= 0.55; if (m === 4) t = 1;
      bytes.push(m === 7 ? 18 : m === 6 ? 17 : 1 + Math.round(Math.min(1, t) * 16)); // 1..17 tone, 18 spark
    }
  }
  things[name] = pack(bytes);
}
const big = 0.046;
writeFileSync(new URL("art.js", out), `// Made by tools/build.mjs. Do not edit.\nwindow.ART=${JSON.stringify({ big: art(creature(big), big), small: art(small.art, small.cell), things, frames: FRAMES, size: SIZE })};\n`);

writeFileSync(new URL("../../web/chameleon-art.js", import.meta.url), `// The chameleon as dots: for each cell the direction of its surface, its shade and its material (deflate, base64).\n// Made by site/tools/build.mjs from a small sculpture (site/tools/chameleon.mjs).\nexport const ART = ${JSON.stringify(art(creature(big), big))};\n`);

// Land as a bitmap: one cell is 1.8 by 1.5 degrees.
const world = JSON.parse(readFileSync("node_modules/world-atlas/land-110m.json", "utf8")), land = feature(world, world.objects.land);
const cols = 200, rows = 90, rowsOut = [];
for (let j = 0; j < rows; j++) { let s = ""; for (let i = 0; i < cols; i++) { let lng = -170 + (i + 0.5) * 1.8; if (lng > 180) lng -= 360; s += geoContains(land, [lng, 78 - (j + 0.5) * 1.5]) ? 1 : 0; } rowsOut.push(s); }
writeFileSync(new URL("falls.js", out), `// Meteorites that people saw fall, from sample/meteorites-demo.duckdb. Made by tools/build.mjs.\n// falls: [name, year, mass in kg, type, latitude, longitude, kind]; kind: 0 stone, 1 iron, 2 stony-iron, 3 stone from Mars, 4 unknown.\nwindow.FALLS=${JSON.stringify({ cols, rows, land: rowsOut, falls: falls.map((f) => [f.name, f.year, f.mass_kg, f.type, +f.latitude.toFixed(2), +f.longitude.toFixed(2), kind(f.type)]) })};\n`);
const by = [0, 0, 0, 0, 0]; falls.forEach((f) => by[kind(f.type)]++);
console.log({ falls: falls.length, by, small: small.n, total: falls.reduce((a, f) => a + (f.mass_kg || 0), 0) });
