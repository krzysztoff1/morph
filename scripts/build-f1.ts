// Builds data/f1.duckdb from the raw downloads: all Formula 1 history since 1950 (f1db) and
// lap-by-lap timing plus car telemetry for the 2026 season (OpenF1).
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

const RAW = new URL("../data/raw/", import.meta.url).pathname;
const OUT = new URL("../data/f1.duckdb", import.meta.url).pathname;
const TMP = `${OUT}.build`;
const csv = (name: string) => `read_csv('${RAW}f1db/f1db-${name}.csv', nullstr = '')`;
const json = (name: string) => `read_json('${RAW}openf1/${name}/*.json', union_by_name = true, maximum_object_size = 268435456)`;
const has = (name: string) => existsSync(`${RAW}openf1/${name}`) && readdirSync(`${RAW}openf1/${name}`).length > 0;

for (const path of [TMP, `${TMP}.wal`]) if (existsSync(path)) rmSync(path);
const instance = await DuckDBInstance.create(TMP);
const db = await instance.connect();
const run = async (sql: string) => {
  try {
    await db.run(sql);
  } catch (error) {
    console.error(sql.slice(0, 300));
    throw error;
  }
};

// ---------- history (1950 to today) ----------

await run(`CREATE TABLE drivers AS SELECT id AS driver_id, name, abbreviation AS code, nationalityCountryId AS nationality, dateOfBirth AS born,
  totalChampionshipWins AS titles, totalRaceStarts AS starts, totalRaceWins AS wins, totalPodiums AS podiums, totalPolePositions AS poles,
  totalFastestLaps AS fastest_laps, totalPoints AS points FROM ${csv("drivers")}`);
await run(`CREATE TABLE constructors AS SELECT id AS constructor_id, name, countryId AS country, totalChampionshipWins AS titles,
  totalRaceStarts AS starts, totalRaceWins AS wins, totalPodiums AS podiums, totalPolePositions AS poles FROM ${csv("constructors")}`);
await run(`CREATE TABLE circuits AS SELECT id AS circuit_id, name, fullName AS full_name, lower(type) AS type, placeName AS place, countryId AS country,
  latitude, longitude, length AS length_km, turns, totalRacesHeld AS races_held FROM ${csv("circuits")}`);
await run(`CREATE TABLE races AS SELECT r.id AS race_id, r.year, r.round, r.date, g.name AS grand_prix, r.circuitId AS circuit_id, r.laps, r.distance AS distance_km
  FROM ${csv("races")} r JOIN ${csv("grands-prix")} g ON g.id = r.grandPrixId ORDER BY r.id`);
await run(`CREATE TABLE results AS SELECT raceId AS race_id, year, round, driverId AS driver_id, constructorId AS constructor_id, positionNumber AS position,
  positionText AS position_text, gridPositionNumber AS grid, laps, timeMillis / 1000.0 AS time_s, gap, points, reasonRetired AS retired_reason,
  coalesce(polePosition, false) AS pole, coalesce(fastestLap, false) AS fastest_lap, pitStops AS pit_stops FROM ${csv("races-race-results")} ORDER BY raceId, positionDisplayOrder`);
await run(`CREATE TABLE qualifying AS SELECT raceId AS race_id, year, round, driverId AS driver_id, constructorId AS constructor_id, positionNumber AS position,
  timeMillis / 1000.0 AS time_s, q1Millis / 1000.0 AS q1_s, q2Millis / 1000.0 AS q2_s, q3Millis / 1000.0 AS q3_s FROM ${csv("races-qualifying-results")} ORDER BY raceId, positionDisplayOrder`);
await run(`CREATE TABLE pit_stops AS SELECT raceId AS race_id, year, round, driverId AS driver_id, constructorId AS constructor_id, stop, lap,
  timeMillis / 1000.0 AS duration_s FROM ${csv("races-pit-stops")} ORDER BY raceId, lap`);
await run(`CREATE TABLE driver_standings AS SELECT year, positionNumber AS position, driverId AS driver_id, points, coalesce(championshipWon, false) AS champion
  FROM ${csv("seasons-driver-standings")} ORDER BY year, positionDisplayOrder`);
await run(`CREATE TABLE constructor_standings AS SELECT year, positionNumber AS position, constructorId AS constructor_id, points, coalesce(championshipWon, false) AS champion
  FROM ${csv("seasons-constructor-standings")} ORDER BY year, positionDisplayOrder`);
await run(`CREATE TABLE championship_progress AS SELECT raceId AS race_id, year, round, driverId AS driver_id, positionNumber AS position, points
  FROM ${csv("races-driver-standings")} ORDER BY raceId, positionDisplayOrder`);

// ---------- 2026: sessions, drivers ----------

await run(`CREATE TEMP TABLE sess AS SELECT s.session_key, s.meeting_key, s.session_name, s.date_start::TIMESTAMPTZ AS started_at, r.race_id, r.round, r.grand_prix
  FROM read_json('${RAW}openf1/sessions.json') s
  JOIN (SELECT meeting_key, max(date_start::TIMESTAMPTZ::DATE) AS race_day FROM read_json('${RAW}openf1/sessions.json') WHERE session_name = 'Race' GROUP BY 1) m USING (meeting_key)
  JOIN races r ON r.year = 2026 AND r.date = m.race_day
  WHERE s.session_name IN ('Race', 'Qualifying') AND NOT coalesce(s.is_cancelled, false)`);
await run(`CREATE TEMP TABLE sd AS SELECT DISTINCT ON (d.session_key, d.driver_number) d.session_key, d.driver_number, d.name_acronym AS code, d.team_name AS team,
  '#' || coalesce(d.team_colour, '8A909C') AS team_colour, f.driver_id
  FROM ${json("drivers")} d
  LEFT JOIN (SELECT dr.driver_id, dr.code FROM drivers dr JOIN ${csv("seasons-drivers")} sdr ON sdr.driverId = dr.driver_id AND sdr.year = 2026) f ON f.code = d.name_acronym`);
await run(`CREATE TABLE entries AS SELECT DISTINCT ON (code) sd.driver_id, sd.code, sd.driver_number AS number, dr.name, sd.team, sd.team_colour
  FROM sd JOIN sess USING (session_key) LEFT JOIN drivers dr USING (driver_id) WHERE sess.session_name = 'Race' ORDER BY code, sess.round DESC`);

// ---------- 2026: laps ----------

await run(`CREATE TEMP TABLE raw_laps AS SELECT session_key, driver_number, lap_number AS lap, date_start::TIMESTAMPTZ AS started_at, lap_duration AS lap_time_s,
  duration_sector_1 AS sector1_s, duration_sector_2 AS sector2_s, duration_sector_3 AS sector3_s, st_speed AS speed_trap_kmh, coalesce(is_pit_out_lap, false) AS pit_out
  FROM ${json("laps")}`);
await run(`CREATE TEMP TABLE timed AS SELECT l.*, coalesce(lead(l.started_at) OVER w, l.started_at + to_microseconds((l.lap_time_s * 1e6)::BIGINT)) AS ended_at
  FROM raw_laps l WINDOW w AS (PARTITION BY session_key, driver_number ORDER BY lap)`);
await run(`CREATE TEMP TABLE raw_stints AS SELECT session_key, driver_number, stint_number AS stint, compound, lap_start, lap_end, tyre_age_at_start FROM ${json("stints")}`);
await run(`CREATE TABLE laps AS
  WITH ranked AS (
    SELECT t.*, rank() OVER (PARTITION BY t.session_key, t.lap ORDER BY t.ended_at) AS position,
      epoch(t.ended_at - min(t.ended_at) OVER (PARTITION BY t.session_key, t.lap)) AS gap_to_leader_s
    FROM timed t WHERE t.ended_at IS NOT NULL
  )
  SELECT s.race_id, s.round, s.grand_prix, sd.driver_id, sd.code, sd.team, sd.team_colour, r.lap, round(r.lap_time_s, 3) AS lap_time_s,
    r.sector1_s, r.sector2_s, r.sector3_s, r.speed_trap_kmh, r.position::INTEGER AS position, round(r.gap_to_leader_s, 3) AS gap_to_leader_s,
    st.compound, (st.tyre_age_at_start + r.lap - st.lap_start)::INTEGER AS tyre_age, r.pit_out,
    coalesce(lead(r.pit_out) OVER (PARTITION BY r.session_key, r.driver_number ORDER BY r.lap), false) AS pit_in
  FROM ranked r JOIN sess s USING (session_key) JOIN sd USING (session_key, driver_number)
  LEFT JOIN raw_stints st ON st.session_key = r.session_key AND st.driver_number = r.driver_number AND r.lap BETWEEN st.lap_start AND st.lap_end
  WHERE s.session_name = 'Race'
  UNION ALL
  SELECT s.race_id, s.round, s.grand_prix, sd.driver_id, sd.code, sd.team, sd.team_colour, 0, NULL, NULL, NULL, NULL, NULL, res.grid, NULL, st.compound, st.tyre_age_at_start, false, false
  FROM sess s JOIN sd USING (session_key) JOIN results res ON res.race_id = s.race_id AND res.driver_id = sd.driver_id
  LEFT JOIN raw_stints st ON st.session_key = s.session_key AND st.driver_number = sd.driver_number AND st.stint = 1
  WHERE s.session_name = 'Race' AND res.grid IS NOT NULL
  ORDER BY 1, 8, 14`);
await run(`CREATE TABLE qualifying_laps AS SELECT s.race_id, s.round, s.grand_prix, sd.driver_id, sd.code, sd.team, sd.team_colour, r.lap, round(r.lap_time_s, 3) AS lap_time_s,
  r.sector1_s, r.sector2_s, r.sector3_s, r.speed_trap_kmh, r.pit_out
  FROM raw_laps r JOIN sess s USING (session_key) JOIN sd USING (session_key, driver_number) WHERE s.session_name = 'Qualifying' AND r.lap_time_s IS NOT NULL ORDER BY 1, 5, 8`);
await run(`CREATE TABLE stints AS SELECT s.race_id, s.round, s.grand_prix, sd.driver_id, sd.code, sd.team_colour, st.stint, st.compound, st.lap_start, st.lap_end,
  st.lap_end - st.lap_start + 1 AS laps, st.tyre_age_at_start
  FROM raw_stints st JOIN sess s USING (session_key) JOIN sd USING (session_key, driver_number) WHERE s.session_name = 'Race' ORDER BY 1, 5, 7`);
await run(`CREATE TABLE race_control AS SELECT s.race_id, s.round, s.grand_prix, rc.lap_number AS lap, rc.date::TIMESTAMPTZ AS at, rc.category, rc.flag, rc.message
  FROM ${json("race_control")} rc JOIN sess s USING (session_key) WHERE s.session_name = 'Race' ORDER BY 1, 5`);
await run(`CREATE TABLE weather AS SELECT s.race_id, s.round, s.grand_prix, round(epoch(w.date::TIMESTAMPTZ - s.started_at) / 60)::INTEGER AS minute,
  w.air_temperature AS air_temp_c, w.track_temperature AS track_temp_c, w.humidity, w.rainfall > 0 AS raining, w.wind_speed
  FROM ${json("weather")} w JOIN sess s USING (session_key) WHERE s.session_name = 'Race' ORDER BY 1, 4`);

// ---------- 2026: telemetry ----------

if (has("location") && has("car_data")) {
  await run(`CREATE TEMP TABLE loc AS SELECT session_key, driver_number, date::TIMESTAMPTZ AS at, x, y FROM ${json("location")} WHERE NOT (x = 0 AND y = 0)`);
  await run(`CREATE TEMP TABLE car AS SELECT session_key, driver_number, date::TIMESTAMPTZ AS at, speed, throttle, brake, n_gear AS gear, rpm FROM ${json("car_data")}`);
  await run(`CREATE TABLE telemetry AS
    WITH joined AS (
      SELECT loc.session_key, loc.driver_number, loc.at, loc.x, loc.y, car.speed, car.throttle, car.brake, car.gear, car.rpm, l.lap, l.started_at,
        coalesce(epoch(loc.at - lag(loc.at) OVER (PARTITION BY loc.session_key, loc.driver_number, l.lap ORDER BY loc.at)), 0) AS dt
      FROM loc ASOF JOIN car ON loc.session_key = car.session_key AND loc.driver_number = car.driver_number AND loc.at >= car.at
      ASOF JOIN (SELECT * FROM timed WHERE started_at IS NOT NULL) l ON loc.session_key = l.session_key AND loc.driver_number = l.driver_number AND loc.at >= l.started_at
      WHERE loc.at < coalesce(l.ended_at, l.started_at + INTERVAL 150 SECOND)
    )
    SELECT lower(s.session_name) AS session, s.race_id, s.round, s.grand_prix, sd.driver_id, sd.code, sd.team_colour, j.lap,
      round(epoch(j.at - j.started_at), 2) AS t, j.x, j.y, j.speed, j.throttle, j.brake > 0 AS braking, j.gear, j.rpm,
      round(sum(j.speed / 3.6 * j.dt) OVER (PARTITION BY j.session_key, j.driver_number, j.lap ORDER BY j.at))::INTEGER AS distance_m
    FROM joined j JOIN sess s USING (session_key) JOIN sd USING (session_key, driver_number)
    WHERE epoch(j.at - j.started_at) < 400
    ORDER BY s.race_id, 1, sd.code, j.lap, 9`);
}

// A session whose position feed has gaps at the source is left out: a broken map is worse than no map.
if (has("location") && has("car_data")) {
  await run(`DELETE FROM telemetry WHERE session = 'race' AND race_id IN (
    SELECT t.race_id FROM (SELECT race_id, max(lap) AS seen FROM telemetry WHERE session = 'race' GROUP BY 1) t
    JOIN (SELECT race_id, max(lap) AS total FROM laps GROUP BY 1) l USING (race_id) WHERE t.seen < 0.8 * l.total)`);
}

// ---------- notes for the model, stored in the database ----------

const comment = async (target: string, text: string) => run(`COMMENT ON ${target} IS '${text.replace(/'/g, "''")}'`);
await comment("TABLE drivers", "Every driver since 1950, with career totals. driver_id is a readable slug.");
await comment("TABLE races", "Every championship race since 1950. One row per race; race_id joins to results, qualifying, pit_stops, laps, telemetry.");
await comment("TABLE results", "Race results since 1950. position is NULL when the driver did not finish (see position_text, retired_reason).");
await comment("TABLE championship_progress", "Driver championship standings after each round, since 1950. Use it for title-fight charts.");
await comment("TABLE pit_stops", "Pit stops since 1994. duration_s is the total time in the pit lane.");
await comment("TABLE entries", "The 2026 grid: driver code (3 letters), team and team colour. Use team_colour to colour charts.");
await comment("TABLE laps", "2026 only: every race lap of every driver. lap 0 is the starting grid. position and gap_to_leader_s are at the end of the lap.");
await comment("COLUMN laps.code", "3-letter driver code, e.g. VER. Use it as the label in charts and replays.");
await comment("COLUMN laps.pit_in", "true on the lap that ends in the pit lane");
await comment("TABLE qualifying_laps", "2026 only: every timed qualifying lap. The fastest lap of a driver is min(lap_time_s).");
await comment("TABLE stints", "2026 only: tyre stints per driver and race. Show them with Timeline.");
await comment("COLUMN stints.compound", "usual colours: SOFT #FF4D5E, MEDIUM #FFD23D, HARD #F2F4F7, INTERMEDIATE #43D675, WET #4DA3FF");
await comment("TABLE race_control", "2026 only: race director messages (flags, safety car, penalties).");
await comment("TABLE weather", "2026 only: weather during the race, about one row per minute.");
const tables = (await db.runAndReadAll("SELECT table_name FROM duckdb_tables() WHERE table_name = 'telemetry'")).getRows();
if (tables.length) {
  const rounds = (await db.runAndReadAll("SELECT round, grand_prix, string_agg(DISTINCT session, ' + ' ORDER BY session) FROM telemetry GROUP BY 1, 2 ORDER BY 1")).getRows().map(([round, name, sessions]) => `${name} (round ${round}: ${sessions})`).join(", ");
  await comment("TABLE telemetry", `2026 car telemetry, about 4 samples per second, ONLY for these Grands Prix: ${rounds}. Each row says which sessions it has (see the session column); check with a query before you promise a map. Always filter by race_id (or round), session, code and lap; one lap of one car is about 350 rows.`);
  await comment("COLUMN telemetry.session", "race or qualifying");
  await comment("COLUMN telemetry.t", "seconds since the start of this lap");
  await comment("COLUMN telemetry.x", "car position on the circuit (x, y in 1/10 m). Plot with TrackMap.");
  await comment("COLUMN telemetry.speed", "km/h");
  await comment("COLUMN telemetry.distance_m", "metres driven since the start of this lap");
}

await run("CHECKPOINT");
const summary = await db.runAndReadAll("SELECT table_name, estimated_size FROM duckdb_tables() ORDER BY 1");
console.table(summary.getRows().map(([name, rows]) => ({ table: name, rows: Number(rows) })));
db.closeSync();
instance.closeSync?.();
for (const path of [OUT, `${OUT}.wal`, OUT.replace(".duckdb", ".schema.json")]) if (existsSync(path)) rmSync(path);
renameSync(TMP, OUT);
console.log("data/f1.duckdb ready");
