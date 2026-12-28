// The five small objects on the page. y is up, the light comes from the upper left.
import { len, clamp, smin, ball, egg, limb, box, spinY, tiltX } from "./sculpt.mjs";
const drum = (p, c, r, h, e = 0.04) => { const a = len(p[0] - c[0], p[2] - c[2]) - r + e, b = Math.abs(p[1] - c[1]) - h + e; return Math.min(Math.max(a, b), 0) + len(Math.max(a, 0), Math.max(b, 0)) - e; };
const ring = (p, c, R, r) => len(len(p[0] - c[0], p[1] - c[1]) - R, p[2] - c[2]) - r;
const pick = (...list) => list.reduce((a, b) => (b[0] < a[0] ? b : a));
const seen = (p, a, tilt = 0.42) => spinY(tiltX(p, -tilt), a);

// A stack of three data drums. They turn, and lift apart a little.
export const drums = (a) => (p0) => { const gap = 0.64 + Math.max(0, Math.sin(a)) * 0.1, parts = [];
  for (const k of [1, 0, -1]) { const p = seen([p0[0], p0[1] + 0.02, p0[2]], a + k * 0.5, 0.46), h = k * gap; parts.push([drum(p, [0, h, 0], 0.86, 0.25, 0.05), p[1] > h + 0.235 && len(p[0], p[2]) < 0.72 ? 4 : 1]);
    for (let q = 0; q < 4; q++) parts.push([ball(p, [Math.cos(q * 1.571 + 1.25) * 0.85, h, Math.sin(q * 1.571 + 1.25) * 0.85], 0.1), 7]); }
  return pick(...parts); };
// An hourglass that turns over.
export const glass = (a) => (p0) => { const q = tiltX(p0, -0.24), c = Math.cos(a), s = Math.sin(a), p = [q[0] * c - q[1] * s, q[0] * s + q[1] * c, q[2]];
  const y = Math.abs(p[1]), r = 0.1 + 0.55 * Math.sqrt(clamp((y - 0.02) / 0.75)) * (y > 0.6 ? 1 - (y - 0.6) * 0.5 : 1);
  const bulb = Math.max(len(p[0], p[2]) - r, y - 0.92) * 0.6; const posts = [0, 1, 2].map((k) => { const t = k * 2.094 + 0.5; return limb(p, [Math.cos(t) * 0.72, -0.95, Math.sin(t) * 0.72], [Math.cos(t) * 0.72, 0.95, Math.sin(t) * 0.72], 0.055); });
  const sand = p[1] < 0 ? p[1] < -0.38 : p[1] < 0.42;
  return pick([bulb, sand ? 7 : 2], [drum(p, [0, 1.02, 0], 0.86, 0.1, 0.05), 1], [drum(p, [0, -1.02, 0], 0.86, 0.1, 0.05), 1], [Math.min(...posts), 1]); };
// A bell that swings.
export const bell = (a) => (p0) => { const q = tiltX(p0, 0.3), w = Math.sin(a) * 0.38, c = Math.cos(w), s = Math.sin(w), y0 = 0.95, px = q[0], py = q[1] - y0, p = [px * c - py * s, px * s + py * c + y0, q[2]];
  const y = p[1], r = y > 0.35 ? 0.52 * Math.sqrt(clamp(1 - ((y - 0.35) / 0.5) ** 2)) : 0.52 + 0.38 * clamp((0.35 - y) / 0.95) ** 2.4;
  let shell = Math.max(len(p[0], p[2]) - r, y - 0.85, -0.62 - y) * 0.6; shell = smin(shell, len(len(p[0], p[2]) - 0.9, y + 0.62) - 0.09, 0.08);
  const lag = Math.sin(a - 0.7) * 0.32;
  return pick([shell, Math.abs(y + 0.3) < 0.05 ? 6 : 1], [ring(p, [0, 0.97, 0], 0.15, 0.06), 1], [ball(p, [lag, -0.86, 0], 0.2), 7]); };
// An envelope with a round seal.
export const letter = (a) => (p0) => { const p = spinY(tiltX(p0, 0.18), Math.sin(a) * 0.75), front = p[2] > 0;
  const body = box(p, [0, 0, 0], [1.15, 0.78, 0.13], 0.07), fold = Math.abs(p[1] - (-0.12 + Math.abs(p[0]) * 0.76)), under = p[1] < -0.12 ? Math.abs(p[1] - (-0.16 - (Math.abs(p[0]) - 0.1) * 0.62)) : 1;
  return pick([body, front && (fold < 0.05 || (under < 0.035 && Math.abs(p[0]) > 0.2)) ? 4 : p[1] > -0.12 + Math.abs(p[0]) * 0.76 ? 1 : 2], [Math.max(len(p[0], p[1] + 0.1) - 0.27, Math.abs(p[2] - 0.13) - 0.09), 7]); };
// A small house with a keyhole.
export const house = (a) => (p0) => { const p = seen(p0, Math.sin(a) * 0.7 + 0.45, 0.32);
  const walls = box(p, [0, -0.42, 0], [0.78, 0.6, 0.68], 0.05), roof = Math.max((Math.abs(p[0]) * 0.68 + (p[1] - 0.92) * 0.73), 0.1 - p[1], Math.abs(p[2]) - 0.82), chimney = box(p, [0.5, 0.7, -0.2], [0.13, 0.36, 0.13], 0.03);
  const hole = p[2] > 0.6 && (len(p[0], p[1] + 0.3) < 0.18 || (Math.abs(p[0]) < 0.075 + (-0.3 - p[1]) * 0.12 && p[1] < -0.3 && p[1] > -0.76));
  const win = p[0] > 0.7 && len(p[2], p[1] + 0.35) < 0.22;
  return pick([walls, hole || win ? 7 : 2], [roof, 1], [chimney, 1]); };
