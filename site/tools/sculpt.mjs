// Small signed-distance sculptures, seen straight on and sampled to a grid of dots.
// Each dot keeps the direction of the surface, so the page can light it live.
export const len = (x, y, z = 0) => Math.sqrt(x * x + y * y + z * z);
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const ball = (p, c, r) => len(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;
export const egg = (p, c, r) => { const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2]; const k0 = len(x / r[0], y / r[1], z / r[2]), k1 = len(x / (r[0] * r[0]), y / (r[1] * r[1]), z / (r[2] * r[2])); return k1 ? k0 * (k0 - 1) / k1 : -Math.min(...r); };
// A line from a to b that goes from radius ra to rb.
export const limb = (p, a, b, ra, rb = ra) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]; const t = clamp((q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2])); return len(q[0] - d[0] * t, q[1] - d[1] * t, q[2] - d[2] * t) - mix(ra, rb, t); };
export const box = (p, c, b, r = 0) => { const x = Math.abs(p[0] - c[0]) - b[0] + r, y = Math.abs(p[1] - c[1]) - b[1] + r, z = Math.abs(p[2] - c[2]) - b[2] + r; return len(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0) - r; };
export const spinY = (p, a) => { const c = Math.cos(a), s = Math.sin(a); return [p[0] * c - p[2] * s, p[1], p[0] * s + p[2] * c]; };
export const tiltX = (p, a) => { const c = Math.cos(a), s = Math.sin(a); return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c]; };

// scene(p) gives [distance, material]. Returns planes nx, ny (0..255, 128 = none), shade (0 = empty) and mat.
export function sample(scene, { x0, y1, cell, cols, rows, depth = 3, steps = 120 }) {
  const n = cols * rows, nx = new Uint8Array(n).fill(128), ny = new Uint8Array(n).fill(128), shade = new Uint8Array(n), mat = new Uint8Array(n);
  const d = (x, y, z) => scene([x, y, z])[0];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = x0 + (i + 0.5) * cell, y = y1 - (j + 0.5) * cell; let z = depth, hit = null;
    for (let s = 0; s < steps && z > -depth; s++) { const [dist, m] = scene([x, y, z]); if (dist < 0.004) { hit = m; break; } z -= dist * 0.8; }
    if (hit === null) continue;
    const e = 0.012, gx = d(x + e, y, z) - d(x - e, y, z), gy = d(x, y + e, z) - d(x, y - e, z), gz = d(x, y, z + e) - d(x, y, z - e), l = len(gx, gy, gz) || 1;
    let ao = 0; for (let k = 1; k <= 4; k++) { const h = 0.05 * k; ao += (h - d(x + gx / l * h, y + gy / l * h, z + gz / l * h)) / 2 ** k / 0.05; }
    const at = j * cols + i;
    nx[at] = Math.round(128 + 127 * gx / l); ny[at] = Math.round(128 + 127 * gy / l); shade[at] = Math.round(1 + 254 * clamp(1 - ao * 0.55)); mat[at] = hit;
  }
  return { cols, rows, nx, ny, shade, mat };
}
