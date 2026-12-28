-- The view and the saved queries of the ready-made meteorites board (morph demo meteorites --no-ai).

-- view: places
SELECT *,
  CASE WHEN latitude < -60 OR (latitude = 0 AND name LIKE 'Yamato%') THEN 'Antarctica'
    WHEN latitude BETWEEN 15 AND 35 AND longitude BETWEEN -18 AND 60 THEN 'Sahara and Arabia'
    ELSE 'Everywhere else' END AS region,
  type ILIKE 'iron%' OR type ILIKE 'relict iron%' AS iron
FROM meteorites

-- name: facts | Key numbers
SELECT count(*) AS total,
  count(*) FILTER (WHERE region = 'Antarctica') / count(*) AS antarctica,
  count(*) FILTER (WHERE seen_falling) AS falls,
  count(*) FILTER (WHERE seen_falling AND iron) / count(*) FILTER (WHERE seen_falling) AS iron_falls,
  median(mass_kg) FILTER (WHERE mass_kg > 0) * 1000 AS median_g
FROM places

-- name: regions | Meteorites per region
SELECT region, count(*) AS meteorites FROM places GROUP BY region ORDER BY meteorites DESC

-- name: globe | One point per 2-degree cell, named after its heaviest meteorite
SELECT arg_max(name, coalesce(mass_kg, 0)) AS name, round(avg(latitude), 2) AS latitude, round(avg(longitude), 2) AS longitude, region,
  CASE region WHEN 'Antarctica' THEN '#6D45DB' WHEN 'Sahara and Arabia' THEN '#F2641A' ELSE '#0E9F5E' END AS colour, count(*) AS meteorites
FROM places
WHERE latitude <> 0
GROUP BY region, floor(latitude / 2), floor(longitude / 2)
ORDER BY meteorites DESC, name

-- name: decades | Meteorites per decade and region since 1900
SELECT (year // 10 * 10) || 's' AS decade, region, CASE region WHEN 'Antarctica' THEN '#6D45DB' WHEN 'Sahara and Arabia' THEN '#F2641A' ELSE '#0E9F5E' END AS colour, count(*) AS meteorites
FROM places
WHERE year >= 1900
GROUP BY ALL
ORDER BY decade, region

-- name: iron | Share of iron per 20 years, found and seen falling
SELECT CAST(year // 20 * 20 AS VARCHAR) AS years,
  CASE WHEN seen_falling THEN 'Seen falling' ELSE 'Found later' END AS how, count(*) FILTER (WHERE iron) / count(*) AS share
FROM places
WHERE year >= 1840
GROUP BY ALL
HAVING count(*) >= 20
ORDER BY years, how

-- name: heaviest | The heaviest 200
SELECT name, year, region, type, mass_kg / 1000 AS tonnes, seen_falling
FROM places
WHERE mass_kg > 0
ORDER BY mass_kg DESC, name
LIMIT 200
