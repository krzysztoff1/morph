import { len, clamp, mix, smin, ball, egg, limb } from "./sculpt.mjs";
// Materials: 1 skin, 2 band on the skin, 3 the eye ring, 4 mouth line, 5 far legs, 6 pale side stripe.
const tail = []; {
  const c = [2.42, -0.12], turns = 2.05, a0 = 2.35;
  for (let i = 0; i <= 84; i++) { const t = i / 84, a = a0 - t * turns * Math.PI * 2, r = mix(0.93, 0.13, Math.pow(t, 0.8)); tail.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, 0.03 * t, mix(0.215, 0.05, Math.pow(t, 0.7))]); }
}
export const EYE = [-1.98, 0.6, 0.2];
export const MOUTH = [-2.66, 0.2];
const near = [[[-0.82, -0.05, 0.3], [-1.22, -0.5, 0.42], [-0.9, -0.98, 0.42], 0.2, 0.125, 0.1], [[1.0, -0.05, 0.28], [0.52, -0.5, 0.42], [0.86, -0.98, 0.42], 0.25, 0.14, 0.105]];
const far = [[[-1.0, 0, -0.25], [-1.62, -0.36, -0.3], [-1.86, -0.92, -0.3], 0.17, 0.12, 0.09], [[0.9, -0.1, -0.25], [1.42, -0.52, -0.3], [1.5, -0.95, -0.3], 0.19, 0.13, 0.095]];
const leg = (p, [a, b, c, ra, rb, rc]) => {
  let d = smin(limb(p, a, b, ra, rb), limb(p, b, c, rb, rc), 0.08);
  d = smin(d, limb(p, c, [c[0] - 0.2, c[1] - 0.17, c[2] + 0.02], 0.105, 0.075), 0.05); // two mittens that hold the line
  return smin(d, limb(p, c, [c[0] + 0.19, c[1] - 0.17, c[2] + 0.02], 0.105, 0.075), 0.05);
};
const back = (x) => 0.36 + 0.735 * Math.sqrt(Math.max(0, 1 - ((x - 0.02) / 1.62) ** 2));
export function chameleon(p) {
  const [x, y, z] = p;
  let body = egg(p, [0.02, 0.27, 0], [1.4, 0.8, 0.44]);
  body = smin(body, egg(p, [-0.95, 0.2, 0], [0.62, 0.56, 0.36]), 0.25);
  body = smin(body, egg(p, [1.12, 0.18, 0], [0.62, 0.46, 0.33]), 0.25);
  for (let i = 0; i < 17; i++) { const cx = -1.02 + i * 0.142, top = back(cx) - 0.03; body = smin(body, limb(p, [cx, top - 0.1, 0], [cx + 0.035, top + 0.045, 0], 0.06, 0.02), 0.03); } // the crest
  let t = 9;
  for (let i = 1; i < tail.length; i++) { const a = tail[i - 1], b = tail[i]; if (Math.abs(x - a[0]) > 0.6 || Math.abs(y - a[1]) > 0.6) continue; t = Math.min(t, limb(p, a, b, a[3], b[3])); }
  if (t === 9) t = 0.3 + Math.max(0, len(x - 2.42, y + 0.12) - 1.25);
  body = smin(body, limb(p, [1.2, 0.26, 0], tail[0].slice(0, 3), 0.31, 0.215), 0.2);
  body = smin(body, t, 0.05);
  // Head: skull, snout, throat and the tall casque behind the eye.
  let head = egg(p, [-1.86, 0.42, 0], [0.56, 0.4, 0.31]);
  head = smin(head, limb(p, [-2.0, 0.42, 0], [-2.54, 0.27, 0], 0.3, 0.14), 0.16);
  head = smin(head, limb(p, [-1.8, 0.62, 0], [-1.22, 1.06, 0], 0.29, 0.13), 0.22);
  head = smin(head, limb(p, [-1.35, 0.35, 0], [-1.2, 0.98, 0], 0.3, 0.14), 0.24);
  head = smin(head, limb(p, [-1.55, 0.06, 0], [-2.4, 0.13, 0], 0.22, 0.1), 0.1);
  head = smin(head, limb(p, [-2.05, 0.82, 0.1], [-2.56, 0.42, 0.06], 0.05, 0.05), 0.09); // brow
  let skin = smin(body, head, 0.16), m = 1;
  for (const l of near) skin = smin(skin, leg(p, l), 0.09);
  const bands = Math.sin((x + 0.16 * Math.sin(y * 3.2)) * 7.6), side = Math.abs(y - 0.3 - 0.05 * Math.sin(x * 4));
  if (body < 0.02 && x > -1.1 && x < 1.5 && y > -0.35) m = side < 0.055 ? 6 : bands > 0.35 ? 2 : 1;
  if (x > 1.5 && t < 0.02) { const a = Math.atan2(y + 0.12, x - 2.42); m = Math.sin(a * 7) > 0.35 ? 2 : 1; }
  const lip = 0.185 + 0.05 * Math.sin((x + 2.7) * 2.6) - 0.05 * clamp(x + 1.75);
  if (head < 0.02 && x < -1.62 && x > -2.72 && Math.abs(y - lip) < 0.024) m = 4;
  const eye = ball(p, EYE, 0.27);
  let d = skin; if (eye < d) { d = eye; m = 3; }
  for (const l of far) { const f = leg(p, l); if (f < d) { d = f; m = 5; } }
  return [d, m];
}
