// Writes web/land.json: an even grid of points that lie on land, for the dotted globe.
import { feature } from "topojson-client";
import { geoContains } from "d3-geo";
import world from "world-atlas/land-110m.json";

const land = feature(world as any, (world as any).objects.land);
const STEP = 1.5;
const points: [number, number][] = [];
for (let lat = -58; lat <= 84; lat += STEP) {
  const count = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / STEP));
  for (let index = 0; index < count; index++) {
    const lng = -180 + (360 * index) / count;
    if (geoContains(land as any, [lng, lat])) points.push([Math.round(lng * 10) / 10, Math.round(lat * 10) / 10]);
  }
}
await Bun.write(new URL("../web/land.json", import.meta.url).pathname, JSON.stringify(points));
console.log(points.length, "land points");
