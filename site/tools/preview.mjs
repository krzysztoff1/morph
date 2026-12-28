import { deflateSync } from "node:zlib"; import { writeFileSync } from "node:fs";
const crcT = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(b.length + 8); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), b.length + 4); return o; };
export const png = (file, w, h, rgb) => { const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2; writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])); };
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export function draw(file, art, px = 8, light = [-0.45, 0.75, 0.5]) {
  const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)), ground = hex("#1fb873"), ink = hex("#26112f"), hi = hex("#cbb8ff");
  const w = art.cols * px, h = art.rows * px, rgb = new Uint8Array(w * h * 3);
  const l = Math.hypot(...light);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = Math.floor(x / px), j = Math.floor(y / px), at = j * art.cols + i; let c = ground;
    if (art.shade[at] && Math.hypot(x % px - px / 2 + 0.5, y % px - px / 2 + 0.5) < px * 0.46) {
      const nx = (art.nx[at] - 128) / 127, ny = (art.ny[at] - 128) / 127, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), m = art.mat[at];
      let t = Math.max(0, (nx * light[0] + ny * light[1] + nz * light[2]) / l); t = Math.pow(t, 2.2) * (art.shade[at] / 255);
      if (m === 2) t = t * 0.35; if (m === 6) t = t * 0.7 + 0.42; if (m === 4) t = 1; if (m === 5) t *= 0.25; if (m === 3) t = t * 0.8 + 0.25; if (m === 7) t = 1;
      c = t > (BAYER[(j % 4) * 4 + i % 4] + 0.5) / 16 ? hi : ink;
    }
    rgb.set(c, (y * w + x) * 3);
  }
  png(file, w, h, rgb);
}
