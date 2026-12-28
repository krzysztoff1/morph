// Downloads the raw Formula 1 data: f1db (all history, CSV) and OpenF1 (2026 timing + telemetry).
// Idempotent: a file that exists is not downloaded again.
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";

const RAW = new URL("../data/raw/", import.meta.url).pathname;
const OPENF1 = "https://api.openf1.org/v1";
const YEAR = 2026;
const TELEMETRY_CIRCUITS = ["Monte Carlo", "Silverstone", "Monza", "Yas Marina Circuit", "Suzuka", "Spa-Francorchamps"];
const TIMING = ["drivers", "laps", "stints", "pit", "position", "race_control", "weather", "session_result"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let last = 0;
const get = async (url: string): Promise<string> => {
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = last + 450 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetch(url);
    if (res.status === 429 || res.status >= 500) {
      await sleep(4000 * (attempt + 1));
      continue;
    }
    const text = await res.text();
    if (res.status === 404 || text.includes("No results found")) return "[]";
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return text;
  }
  throw new Error(`gave up: ${url}`);
};

const save = async (path: string, url: string) => {
  if (existsSync(path)) return;
  const text = await get(url);
  await Bun.write(path, text);
  console.log(path.replace(RAW, ""), (text.length / 1024).toFixed(0) + " kB");
};

await mkdir(RAW + "openf1", { recursive: true });

if (!existsSync(RAW + "f1db")) {
  await mkdir(RAW + "f1db", { recursive: true });
  const rel = await (await fetch("https://api.github.com/repos/f1db/f1db/releases/latest")).json();
  const asset = rel.assets.find((a: any) => a.name === "f1db-csv.zip");
  await Bun.write(RAW + "f1db.zip", await (await fetch(asset.browser_download_url)).arrayBuffer());
  await Bun.$`unzip -oq ${RAW}f1db.zip -d ${RAW}f1db`;
  console.log("f1db", rel.tag_name);
}

await save(RAW + "openf1/sessions.json", `${OPENF1}/sessions?year=${YEAR}`);
await save(RAW + "openf1/meetings.json", `${OPENF1}/meetings?year=${YEAR}`);
const sessions: any[] = await Bun.file(RAW + "openf1/sessions.json").json();
const races = sessions.filter((s) => s.session_name === "Race" && !s.is_cancelled);
const quali = sessions.filter((s) => s.session_name === "Qualifying" && !s.is_cancelled);

for (const s of [...races, ...quali]) {
  const endpoints = s.session_name === "Race" ? TIMING : ["drivers", "laps", "session_result"];
  for (const ep of endpoints) {
    await mkdir(`${RAW}openf1/${ep}`, { recursive: true });
    await save(`${RAW}openf1/${ep}/${s.session_key}.json`, `${OPENF1}/${ep}?session_key=${s.session_key}`);
  }
}

const telemetry = [...races, ...quali].filter((s) => TELEMETRY_CIRCUITS.includes(s.circuit_short_name));
for (const s of telemetry) {
  const drivers: any[] = await Bun.file(`${RAW}openf1/drivers/${s.session_key}.json`).json();
  for (const ep of ["location", "car_data"]) {
    await mkdir(`${RAW}openf1/${ep}`, { recursive: true });
    for (const d of drivers) {
      await save(
        `${RAW}openf1/${ep}/${s.session_key}_${d.driver_number}.json`,
        `${OPENF1}/${ep}?session_key=${s.session_key}&driver_number=${d.driver_number}`,
      );
    }
  }
}
console.log("done");
