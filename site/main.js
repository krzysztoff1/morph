// Everything on this page is drawn on a grid of dots.
(async () => {
  const INK = "#26112f", LEAF = "#1fb873", LILAC = "#cbb8ff", PAPER = "#f7f4ff", SPARK = "#ff7a2f", BUTTER = "#ffe58a", SKY = "#a9e8ff";
  const SKINS = [LILAC, BUTTER, SKY, "#ffc2a3", PAPER];
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
  const bayer = (i, j) => BAYER[(j & 3) * 4 + (i & 3)];
  const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const TAU = Math.PI * 2, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const num = (n) => n.toLocaleString("en-US");

  // ---------- canvas helpers ----------
  const fit = (canvas) => {
    const w = canvas.clientWidth, h = canvas.clientHeight, ratio = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const c = canvas.getContext("2d"); c.setTransform(ratio, 0, 0, ratio, 0, 0); return { c, w, h };
  };
  // Dots of one colour go into one path, so a frame of ten thousand dots stays cheap.
  const inks = () => { const paths = new Map(); return { dot(colour, x, y, r) { let p = paths.get(colour); if (!p) paths.set(colour, p = new Path2D()); p.moveTo(x + r, y); p.arc(x, y, r, 0, TAU); }, fill(c) { for (const [colour, p] of paths) { c.fillStyle = colour; c.fill(p); } } }; };
  // Run draw(time) only while the element is on the screen. draw returns false when it can rest.
  const loop = (el, draw) => {
    let seen = false, id = 0;
    const step = (t) => { id = 0; if (seen && draw(t) !== false) id = requestAnimationFrame(step); };
    const wake = () => { if (seen && !id) id = requestAnimationFrame(step); };
    new IntersectionObserver(([e]) => { seen = e.isIntersecting; wake(); }, { rootMargin: "80px" }).observe(el);
    new ResizeObserver(wake).observe(el);
    return wake;
  };
  const once = (el, share, run) => { const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { o.disconnect(); run(); } }, { threshold: share }); o.observe(el); };
  const unpack = async (text) => new Uint8Array(await new Response(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());

  const creature = async (art) => {
    const raw = await unpack(art.data), n = art.cols * art.rows, cells = [];
    for (let at = 0; at < n; at++) if (raw[n * 2 + at]) { const nx = (raw[at] - 128) / 127, ny = (raw[n + at] - 128) / 127; cells.push({ i: at % art.cols, j: Math.floor(at / art.cols), nx, ny, nz: Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), shade: raw[n * 2 + at] / 255, m: raw[n * 3 + at] }); }
    return { ...art, cells };
  };
  const tone = (d, lx, ly, lz) => {
    let t = Math.max(0, d.nx * lx + d.ny * ly + d.nz * lz); t = t ** 2.2 * d.shade;
    return d.m === 2 ? t * 0.35 : d.m === 6 ? t * 0.7 + 0.42 : d.m === 4 ? 1 : d.m === 5 ? t * 0.25 : t;
  };
  // The eye is a turret: pale ring, dark ring, coloured iris, and a pupil that looks at (gx, gy).
  const eyeColour = (dx, dy, R, gx, gy, skin) => {
    const d = Math.hypot(dx, dy) / R; if (d > 1.12) return null;
    if (d > 0.93) return INK; if (d > 0.7) return skin; if (d > 0.62) return INK;
    return Math.hypot(dx - gx * R * 0.26, dy - gy * R * 0.26) / R < 0.27 ? INK : PAPER;
  };
  const BIG = await creature(window.ART.big), SMALL = await creature(window.ART.small);

  // ---------- dots that can be pushed ----------
  // Each dot hangs on a spring. A quick move of the pointer pushes the dots near it; they swing back.
  const springs = (n) => {
    const ox = new Float32Array(n), oy = new Float32Array(n), vx = new Float32Array(n), vy = new Float32Array(n); let awake = false, last = 0;
    return {
      ox, oy, get awake() { return awake; },
      // at(i) gives the rest place of dot i. (dx, dy) is the push; burst pushes away from the point.
      kick(at, x, y, dx, dy, R, burst = 0) {
        if (still.matches) return;
        for (let i = 0; i < n; i++) { const p = at(i), ex = p[0] + ox[i] - x, ey = p[1] + oy[i] - y; if (Math.abs(ex) > R || Math.abs(ey) > R) continue; const d = Math.hypot(ex, ey); if (d > R) continue; const f = (1 - d / R) ** 1.5; vx[i] += dx * f + (ex / (d || 1)) * burst * f; vy[i] += dy * f + (ey / (d || 1)) * burst * f; }
        awake = true;
      },
      step(t) {
        if (!awake) { last = t; return; }
        let steps = Math.min(4, Math.max(1, Math.round((t - last) / 16.7))); last = t;
        while (steps--) { let most = 0; for (let i = 0; i < n; i++) { vx[i] = (vx[i] - ox[i] * 0.075) * 0.87; vy[i] = (vy[i] - oy[i] * 0.075) * 0.87; ox[i] += vx[i]; oy[i] += vy[i]; most = Math.max(most, Math.abs(vx[i]) + Math.abs(vy[i]) + Math.abs(ox[i]) + Math.abs(oy[i])); } if (most < 0.08) { ox.fill(0); oy.fill(0); awake = false; break; } }
      },
    };
  };
  // Follows a pointer and gives its speed per frame, so a slow look does not move anything.
  const stir = (el, run) => { let px = 0, py = 0, pt = 0; el.addEventListener("pointermove", (e) => { const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, dt = e.timeStamp - pt; if (dt > 0 && dt < 120) { const k = 16 / Math.max(dt, 4), dx = clamp((x - px) * k, -46, 46), dy = clamp((y - py) * k, -46, 46); if (Math.hypot(dx, dy) > 7) run(x, y, dx * 0.2, dy * 0.2); } px = x; py = y; pt = e.timeStamp; }); };

  // Skin patterns: each one makes some places paler and some darker.
  const PATTERNS = [
    (d, t) => t,
    (d, t) => Math.hypot((d.i % 11) - 5, ((d.j + (Math.floor(d.i / 11) % 2) * 5) % 10) - 4.5) < 2.9 ? 0.95 : t * 0.45,
    (d, t) => (d.i + d.j * 0.8 + 60) % 13 < 5 ? t * 0.5 + 0.45 : t * 0.4,
    (d, t) => (Math.floor(d.i / 6) + Math.floor(d.j / 6)) % 2 ? t * 0.6 + 0.35 : t * 0.25,
    (d, t) => Math.sin(Math.hypot(d.i - 58, d.j - 26) * 0.75) > 0.1 ? t * 0.6 + 0.4 : t * 0.3,
  ];
  const plain = (d) => d.m === 1 || d.m === 2 || d.m === 6;
  const skinTone = (d, lx, ly, lz, pattern) => { if (!pattern || !plain(d)) return tone(d, lx, ly, lz); const t = Math.max(0, d.nx * lx + d.ny * ly + d.nz * lz) ** 2 * d.shade; return PATTERNS[pattern](d, t); };

  // ---------- hero: aim the tongue, catch flies ----------
  {
    const canvas = $("#hero"), tile = canvas.parentElement, score = $("#score"), body = springs(BIG.cells.length);
    let W = 0, H = 0, P = 7, ox = 0, oy = 0, ground = null, line = null;
    const light = { x: -0.45, y: 0.75 }, aim = { x: -0.45, y: 0.75 }, eye = { x: -1, y: 0 };
    const flies = [0, 1, 2].map((k) => ({ k, x: 0, y: 0, on: 0, born: -1e4, dodgeX: 0, dodgeY: 0, held: false }));
    const pointer = { x: null, y: null };
    let tongue = null, next = null, skin = 0, wave = null, caught = 0, blink = 2600, crumbs = [], played = false;
    const at = (i) => { const d = BIG.cells[i]; return [ox + (d.i + 0.5) * P, oy + (d.j + 0.5) * P]; };
    const mouth = () => [ox + BIG.mouth[0] * P, oy + BIG.mouth[1] * P + P];
    const zone = () => { const [mx, my] = mouth(), k = W < 760; return k ? { x: mx * 0.46, y: my - 6, w: mx * 0.3, h: 62 } : { x: mx * 0.47, y: my - H * 0.005, w: mx * 0.33, h: H * 0.105 }; };
    const layout = (c) => {
      const k = W < 760;
      P = k ? Math.max(3.9, Math.min(5.2, W / 88)) : Math.max(4.8, Math.min(W * 0.69 / BIG.cols, H * (H < 780 ? 0.5 : 0.565) / BIG.rows));
      ox = Math.round((k ? W * 0.29 : W - BIG.cols * P - W * 0.018) / P) * P; oy = Math.round((H - BIG.rows * P - (k ? 62 : H * 0.085)) / P) * P;
      // The chameleon walks on a line chart. The line passes under its feet.
      const foot = oy + (BIG.rows - 3.2) * P, col = (v) => ox + v * P, up = (v) => foot + v * P;
      line = [[-10, up(9)], [col(-46), up(7)], [col(-30), up(10)], [col(-14), up(3)], [col(17), up(-1)], [col(26), up(0)], [col(42), up(0.5)], [col(53), up(6)], [col(66), up(3)], [col(79), up(0)], [col(94), up(0)], [col(107), up(5.5)], [col(124), up(2.5)], [W + 60, up(-7)]];
      ground = document.createElement("canvas"); ground.width = c.canvas.width; ground.height = c.canvas.height;
      const g = ground.getContext("2d"); g.setTransform(c.getTransform()); const b = inks();
      const x0 = ox % P - P / 2, y0 = oy % P - P / 2;
      for (let j = 0, y = y0; y < H + P; j++, y += P) for (let i = 0, x = x0; x < W + P; i++, x += P) {
        const top = lineAt(x), d = (y - top) / P;
        if (d > -1.1 && d <= 1.1) b.dot(INK, x, y, P * 0.46);
        else if (d > 1.1) b.dot((1 - (y - top) / (H - top) * 0.55) > bayer(i, j) + 0.12 ? "#128a55" : "#1aa566", x, y, P * 0.42);
        else b.dot("#1aa566", x, y, Math.max(0.6, P * 0.11));
      }
      b.fill(g);
      for (const [x, y] of line.slice(1, -1)) { if (Math.abs(y - foot) < P * 1.01) continue; g.fillStyle = INK; g.beginPath(); g.arc(x, y, P * 2.1, 0, TAU); g.fill(); g.fillStyle = LILAC; g.beginPath(); g.arc(x, y, P * 1.15, 0, TAU); g.fill(); }
    };
    const lineAt = (x) => { for (let i = 1; i < line.length; i++) if (x <= line[i][0]) { const [a, b] = [line[i - 1], line[i]]; return mix(a[1], b[1], (x - a[0]) / (b[0] - a[0])); } return line.at(-1)[1]; };
    const change = (x, y, t) => { wave = { x, y, t, from: skin }; skin++; };
    const shoot = (x, y) => { if (tongue) { next = [x, y]; return; } const [mx, my] = mouth(); tongue = { x, y, mx, my, t: performance.now(), prey: [] }; wake(); };
    const say = () => { score.textContent = caught === 0 ? "" : caught < 5 ? `${caught} caught` : caught < 10 ? `${caught} caught. Still hungry` : caught === 10 ? "10 caught. Party skin!" : `${caught} caught. It will never be full`; };
    const PARTY = [LILAC, BUTTER, SKY, "#ffc2a3", PAPER];
    const paleOf = (n, d, t) => caught >= 10 && n === skin ? PARTY[Math.floor((d.i + d.j * 0.6 - (still.matches ? 0 : t / 55) + 1e6) / 9) % 5] : SKINS[n % SKINS.length];
    const wander = (f, t) => {
      const z = zone(), T = still.matches ? f.k * 900 : t, q = 1 + Math.min(caught, 12) * 0.035, a = f.k * 2.1;
      let x = z.x + Math.sin(T / 1300 * q + a) * z.w + Math.sin(T / 410 + a * 3) * z.w * 0.16, y = z.y + Math.cos(T / 1010 * q + a * 1.7) * z.h + Math.sin(T / 290 + a) * 7;
      if (pointer.x !== null) { const dx = x - pointer.x, dy = y - pointer.y, d = Math.hypot(dx, dy) || 1, shy = 74; if (d < shy) { f.dodgeX += (dx / d) * (shy - d) * 0.012; f.dodgeY += (dy / d) * (shy - d) * 0.012; } }
      f.dodgeX *= 0.94; f.dodgeY *= 0.94; x += f.dodgeX; y += f.dodgeY;
      f.on = clamp((t - f.born) / 400); f.x = clamp(x, 14, mouth()[0] - 26); f.y = y;
    };
    const draw = (t) => {
      const f = fit(canvas); if (f.w !== W || f.h !== H || !ground) { W = f.w; H = f.h; layout(f.c); }
      const c = f.c, b = inks(); c.clearRect(0, 0, W, H); c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(ground, 0, 0); c.restore();
      light.x += (aim.x - light.x) * 0.07; light.y += (aim.y - light.y) * 0.07; body.step(t);
      const l = Math.hypot(light.x, light.y, 0.5), lx = light.x / l, ly = light.y / l, lz = 0.5 / l, [mx, my] = mouth();
      for (const fly of flies) if (!fly.held) wander(fly, t);
      let reach = 0, tipX = mx, tipY = my;
      if (tongue) {
        const age = still.matches ? 9 : (t - tongue.t) / 1000, out = 0.13, hold = 0.19, back = 0.44;
        reach = age < out ? 1 - (1 - age / out) ** 3 : age < hold ? 1 : clamp(1 - ((age - hold) / (back - hold)) ** 2);
        tipX = mix(mx, tongue.x, reach); tipY = mix(my, tongue.y, reach);
        if (!tongue.hit && age >= out) { tongue.hit = true; // The tip is sticky, and so is the tongue on its way.
          const len2 = (tongue.x - mx) ** 2 + (tongue.y - my) ** 2 || 1, off = (q) => { const k = clamp(((q.x - mx) * (tongue.x - mx) + (q.y - my) * (tongue.y - my)) / len2); return Math.hypot(q.x - mix(mx, tongue.x, k), q.y - mix(my, tongue.y, k)); };
          for (const fly of flies) if (!fly.held && fly.on > 0.5 && (Math.hypot(fly.x - tongue.x, fly.y - tongue.y) < 52 || off(fly) < 22)) { fly.held = true; tongue.prey.push(fly); } }
        for (const fly of tongue.prey) { fly.x = tipX; fly.y = tipY; }
        if (age >= back) {
          if (tongue.prey.length) {
            caught += tongue.prey.length; say(); change(mx, my, t); body.kick(at, mx + P * 4, my, 0, 0, P * 30, 5.5);
            if (!still.matches) for (let n = 0; n < 12 * tongue.prey.length; n++) crumbs.push({ x: mx, y: my, vx: -Math.random() * 6 - 1, vy: Math.random() * -6 + 1, r: 2 + Math.random() * 3, t });
            for (const fly of tongue.prey) { fly.held = false; fly.born = t + 500; fly.on = 0; }
          }
          tongue = null; if (next) { const [x, y] = next; next = null; shoot(x, y); }
        }
      }
      // The eye follows the pointer, or else the nearest fly. It blinks now and then.
      const ex = ox + BIG.eye[0] * P, ey = oy + BIG.eye[1] * P, look = tongue ? { x: tipX, y: tipY } : pointer.x !== null ? pointer : flies.reduce((a, q) => (q.on > a.on || Math.hypot(q.x - ex, q.y - ey) < Math.hypot(a.x - ex, a.y - ey) ? q : a)), gd = Math.hypot(look.x - ex, look.y - ey) || 1;
      eye.x += ((look.x - ex) / gd - eye.x) * 0.2; eye.y += ((look.y - ey) / gd - eye.y) * 0.2;
      if (t > blink + 150) blink = t + 1800 + Math.random() * 3800; const shut = !still.matches && t > blink;
      const front = wave ? (still.matches ? 1e5 : (t - wave.t) * 1.5) : 0, breath = still.matches ? 0 : Math.sin(t / 900) * P * 0.16;
      BIG.cells.forEach((d, i) => {
        const x = ox + (d.i + 0.5) * P, y = oy + (d.j + 0.5) * P; let n = skin, edge = 0;
        if (wave) { const far = Math.hypot(x - wave.x, y - wave.y); if (far > front) n = wave.from; else if (far > front - 80) edge = 0.45; }
        const pale = paleOf(n, d, t), ring = shut ? null : eyeColour(d.i + 0.5 - BIG.eye[0], d.j + 0.5 - BIG.eye[1], BIG.eye[2], eye.x, eye.y, pale), lift = d.j < 44 && d.i < 112 ? breath * (1 - d.j / 44) : 0;
        b.dot(ring || (skinTone(d, lx, ly, lz, n % PATTERNS.length) + edge > bayer(d.i, d.j) ? pale : INK), x + body.ox[i], y + body.oy[i] + lift, P * 0.46);
      });
      if (wave && front > W * 1.3) wave = null;
      if (reach > 0) {
        const long = Math.hypot(tipX - mx, tipY - my), steps = Math.ceil(long / (P * 0.5)), done = new Set();
        for (let s = 0; s <= steps; s++) { const k = s / Math.max(1, steps), cx = mix(mx, tipX, k), cy = mix(my, tipY, k) + Math.sin(k * Math.PI) * long * 0.05, r = k > 0.94 ? 2.2 : 1.05;
          for (let a = -3; a <= 3; a++) for (let e = -3; e <= 3; e++) { const i = Math.floor((cx - ox) / P) + a, j = Math.floor((cy - oy) / P) + e, x = ox + (i + 0.5) * P, y = oy + (j + 0.5) * P; if (Math.hypot(x - cx, y - cy) < r * P && !done.has(i * 9999 + j)) { done.add(i * 9999 + j); b.dot(INK, x, y, P * 0.46); } } }
      }
      b.fill(c);
      const R = W < 760 ? 8 : Math.max(9, P * 1.6);
      for (const fly of flies) { if (fly.on <= 0) continue; const flap = still.matches ? 0.6 : 0.45 + Math.abs(Math.sin(t / 26 + fly.k)) * 0.55, r = R * fly.on;
        c.fillStyle = PAPER; for (const s of [-1, 1]) { c.beginPath(); c.ellipse(fly.x + s * r * 0.72, fly.y - r * 0.95, r * 0.62, r * 0.95 * flap, s * 0.6, 0, TAU); c.fill(); }
        c.fillStyle = SPARK; c.beginPath(); c.arc(fly.x, fly.y, r, 0, TAU); c.fill(); }
      crumbs = crumbs.filter((q) => t - q.t < 650); c.fillStyle = SPARK; for (const q of crumbs) { q.x += q.vx; q.y += q.vy; q.vy += 0.45; c.beginPath(); c.arc(q.x, q.y, q.r * (1 - (t - q.t) / 650), 0, TAU); c.fill(); }
      return !still.matches || !!tongue || !!wave || flies.some((q) => q.on < 1);
    };
    const wake = loop(canvas, draw);
    const place = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const busy = (e) => e.target.closest("a, button");
    tile.addEventListener("pointermove", (e) => { if (e.pointerType === "touch") return; const [x, y] = place(e); aim.x = clamp((x / W - 0.55) * 2.2, -1, 1); aim.y = clamp(0.95 - y / H * 0.9, 0.15, 0.95); pointer.x = busy(e) ? null : x; pointer.y = y; wake(); });
    stir(tile, (x, y, dx, dy) => body.kick(at, x, y, dx, dy, P * 9));
    tile.addEventListener("pointerleave", () => { pointer.x = null; aim.x = -0.45; aim.y = 0.75; wake(); });
    tile.addEventListener("click", (e) => { if (busy(e)) return; played = true; const [x, y] = place(e), [mx] = mouth(); if (x < mx - 10) shoot(x, y); else { change(x, y, performance.now()); body.kick(at, x, y, 0, 0, P * 16, 8); wake(); } });
    const feed = () => { const f = flies.filter((q) => !q.held && q.on > 0.5).sort((a, b) => b.x - a.x)[0]; if (f) shoot(f.x + f.dodgeX * 0, f.y); };
    $("#feed").addEventListener("click", () => { played = true; feed(); });
    // It eats once by itself, so the first screen already shows the idea.
    if (!still.matches) once(canvas, 0.6, () => setTimeout(() => { if (!played) feed(); }, 1700));
  }

  // ---------- the data ----------
  const { land, cols: LC, rows: LR } = window.FALLS;
  const falls = window.FALLS.falls.map(([name, year, mass, type, lat, lng, kind], i) => ({ i, name, year, mass, type, lat, lng, kind }));
  const N = falls.length;
  const cellOf = (f) => { let lng = f.lng; if (lng < -170) lng += 360; return [clamp(Math.floor((lng + 170) / 1.8), 0, LC - 1), clamp(Math.floor((78 - f.lat) / 1.5), 0, LR - 1)]; };
  // Every fall gets the free grid cell nearest to its place.
  const spots = (() => {
    const taken = new Set(), ring = []; for (let a = -14; a <= 14; a++) for (let b = -14; b <= 14; b++) ring.push([a, b, a * a + b * b]); ring.sort((p, q) => p[2] - q[2]);
    return falls.map((f) => { const [i, j] = cellOf(f); for (const [a, b] of ring) { const k = (i + a) + "," + (j + b); if (!taken.has(k)) { taken.add(k); return [i + a, j + b]; } } return [i, j]; });
  })();
  const kg = (m) => m === null ? "mass not recorded" : m >= 1000 ? `${num(+(m / 1000).toFixed(1))} t` : m >= 1 ? `${num(+m.toFixed(1))} kg` : `${num(Math.round(m * 1000))} g`;
  const KINDS = ["Stone", "Iron", "Stony-iron", "Stone from Mars", "Unknown"];

  // ---------- ask: the same 1,096 dots in every picture ----------
  {
    const canvas = $("#dots"), answer = $("#answer"), typed = $("#typed"), form = $("#composer"), push = springs(N), tip = $("#tip"), chips = $$("#chips button");
    const text = {
      creature: ["This chameleon is 1,096 meteorites.", "Every dot is one that people saw fall. Ask for something more useful."],
      map: ["Mostly Europe, India and the United States.", "Each dot sits at the free point nearest to its fall, so busy places spread out."],
      decades: ["The 1930s saw the most: 91.", `Each column is a decade. The first one holds the ${falls.filter((f) => f.year < 1800).length} falls before 1800, and the last one ends in 2013.`],
      kinds: ["Mostly stone. Iron is rare: 48 of 1,096.", "The orange dots are iron. Five of the stones came from Mars."],
      mass: ["Sikhote-Alin, 1947: 23 tonnes.", "Each dot is a ball with the volume of its mass, from light to heavy. 32 falls have no recorded mass and are left out."],
    };
    let words = "", W = 0, H = 0, scene = "creature", from = null, to = null, began = 0, hover = null, turn = 0;
    const small = () => W < 700;
    const build = {
      creature() {
        const p = Math.min((W * 0.86) / SMALL.cols, (H * 0.98) / SMALL.rows), x0 = (W - SMALL.cols * p) / 2, y0 = (H - SMALL.rows * p) / 2, l = Math.hypot(0.45, 0.75, 0.5);
        const list = [...SMALL.cells].sort((a, b) => a.i - b.i || a.j - b.j);
        return { dots: falls.map((f, k) => { const d = list[k], eye = eyeColour(d.i + 0.5 - SMALL.eye[0], d.j + 0.5 - SMALL.eye[1], SMALL.eye[2] * 1.35, -0.8, -0.3, PAPER); return { x: x0 + (d.i + 0.5) * p, y: y0 + (d.j + 0.5) * p, r: p * 0.45, colour: eye || (tone(d, -0.45 / l, 0.75 / l, 0.5 / l) > bayer(d.i, d.j) ? PAPER : INK) }; }), labels: [] };
      },
      map() {
        const p = Math.min(W * (small() ? 1 : 0.97) / LC, H / (LR - 4)), x0 = (W - LC * p) / 2, y0 = (H - LR * p) / 2 + p * 2;
        return { land: { p, x0, y0 }, dots: spots.map(([i, j]) => ({ x: x0 + (i + 0.5) * p, y: y0 + (j + 0.5) * p, r: p * (small() ? 0.62 : 0.52), colour: INK })), labels: [] };
      },
      decades() {
        const m = small() ? 20 : 44, cols = 23, wide = (W - 2 * m) / cols, base = H - 30, by = Array.from({ length: cols }, () => []);
        falls.forEach((f) => by[f.year < 1800 ? 0 : 1 + Math.floor((f.year - 1800) / 10)].push(f.i));
        const pitch = (a) => Math.min(wide * 0.84 / a, (base - 34) / Math.ceil(91 / a)), across = [1, 2, 3, 4, 5, 6].reduce((a, b) => pitch(b) > pitch(a) ? b : a), p = pitch(across), dots = [], labels = [], most = Math.max(...by.map((b) => b.length));
        by.forEach((list, k) => { const cx = m + wide * (k + 0.5), x0 = cx - (across * p) / 2; list.forEach((i, n) => { dots[i] = { x: x0 + (n % across + 0.5) * p, y: base - (Math.floor(n / across) + 0.5) * p, r: p * 0.45, colour: list.length === most ? SPARK : INK }; });
          const top = base - Math.ceil(list.length / across) * p - 9; if (list.length === most || !small()) labels.push({ x: cx, y: top, text: list.length, align: "center" });
          if (!small() || (k % 5 === 1)) labels.push({ x: cx, y: H - 7, text: k ? (k % 5 === 1 && (small() || k > 1) ? `${1790 + k * 10}s` : "") : "Before 1800", align: "center" }); });
        return { dots, labels };
      },
      kinds() {
        const groups = [0, 1, 2, 3, 4].map((k) => falls.filter((f) => f.kind === k)), p = small() ? Math.min(7.400, H / 47) : Math.min(H / 39, W / 95), dots = [], labels = [];
        const at = small() ? [[W * 0.36, H * 0.52], [W * 0.83, H * 0.2], [W * 0.83, H * 0.46], [W * 0.83, H * 0.67], [W * 0.83, H * 0.85]] : [[W * 0.33, H * 0.5], [W * 0.62, H * 0.42], [W * 0.745, H * 0.42], [W * 0.84, H * 0.42], [W * 0.925, H * 0.42]];
        groups.forEach((list, k) => { const R = Math.sqrt(list.length) * p * 0.54, big = k === 0 && !small() ? 1 : 1; list.forEach((f, n) => { const a = n * 2.39996, r = Math.sqrt(n + 0.5) * p * 0.54 * big; dots[f.i] = { x: at[k][0] + Math.cos(a) * r, y: at[k][1] + Math.sin(a) * r, r: p * 0.44, colour: k === 1 ? SPARK : INK }; });
          const y = k === 0 && !small() ? null : at[k][1] + R + 24; if (k === 0) { if (!small()) labels.push({ x: at[0][0] - R - 20, y: at[0][1], text: num(list.length), align: "right", big: 1 }, { x: at[0][0] - R - 20, y: at[0][1] + 24, text: "Stone", align: "right" }); }
          else if (small()) labels.push({ x: at[k][0], y: y - 4, text: `${KINDS[k] === "Stone from Mars" ? "From Mars" : KINDS[k]} ${list.length}`, align: "center" });
          else labels.push({ x: at[k][0], y: H * 0.42 + p * 5.500 + 30, text: num(list.length), align: "center", big: 1 }, { x: at[k][0], y: H * 0.42 + p * 5.500 + 54, text: KINDS[k], align: "center" }); });
        return { dots, labels };
      },
      mass() {
        const m = small() ? 14 : 60, right = small() ? 58 : 130, lo = Math.log10(0.01), hi = Math.log10(23000), k = small() ? 1.02 : Math.min(3.1, H / 175), dots = [], placed = [], mid = (H - 26) / 2;
        const size = (kgs) => Math.max(small() ? 1.100 : 1.500, k * Math.cbrt(kgs) * 0.86);
        const x = (kgs) => mix(m, W - right, clamp((Math.log10(kgs) - lo) / (hi - lo)));
        for (const f of [...falls].filter((f) => f.mass).sort((a, b) => b.mass - a.mass)) {
          // Move sideways a little before moving up or down: many masses are round numbers.
          const r = size(f.mass), home = x(f.mass), sway = small() ? 6 : 16; let cx = home, y = mid, free = false;
          for (let n = 0; n < 700 && !free; n++) { y = mid + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 1.5;
            for (const s of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]) { cx = Math.max(m, home + s * sway); free = !placed.some((q) => Math.abs(q.x - cx) < q.r + r + 0.7 && Math.hypot(q.x - cx, q.y - y) < q.r + r + 0.7); if (free) break; } }
          placed.push({ x: cx, y, r }); dots[f.i] = { x: cx, y, r, colour: f.mass === 23000 ? SPARK : INK };
        }
        falls.forEach((f) => { if (!f.mass) dots[f.i] = { x: m, y: mid, r: 0, colour: INK }; });
        const labels = [[0.01, "10 g"], [1, "1 kg"], [100, "100 kg"], [10000, "10 t"]].map(([v, t]) => ({ x: x(v), y: H - 7, text: t, align: v === 0.01 ? "left" : "center" }));
        if (!small()) for (const name of ["Jilin"]) { const d = dots[falls.find((f) => f.name === name).i]; labels.push({ x: d.x, y: d.y + d.r + 20, text: name, align: "center" }); }
        return { dots, labels };
      },
    };
    // Any other text: find the dot size at which the letters need close to 1,096 dots.
    build.words = () => {
      const parts = words.split(/\s+/), lines = [""], longest = small() ? 9 : 15;
      for (const part of parts) { if (lines.at(-1) && (lines.at(-1) + " " + part).length > longest) lines.push(part); else lines[lines.length - 1] = (lines.at(-1) + " " + part).trim(); }
      const pad = document.createElement("canvas"), g = pad.getContext("2d", { willReadFrequently: true }), font = '700 100px "Hedvig Sans", "Apple Color Emoji", sans-serif'; g.font = font;
      const wide = Math.max(...lines.map((l) => g.measureText(l).width), 40) + 16, high = lines.length * 104 + 24; pad.width = wide; pad.height = high;
      g.font = font; g.textAlign = "center"; g.lineWidth = 5; g.lineJoin = "round"; lines.forEach((l, i) => { g.fillText(l, wide / 2, 86 + i * 104); g.strokeText(l, wide / 2, 86 + i * 104); });
      const px = g.getImageData(0, 0, pad.width, pad.height).data, pick = (q) => { const out = []; for (let y = q / 2; y < high; y += q) for (let x = q / 2; x < wide; x += q) if (px[(Math.floor(y) * pad.width + Math.floor(x)) * 4 + 3] > 110) out.push([x, y]); return out; };
      let lo = 1.5, hi = 40, cells = []; for (let i = 0; i < 18; i++) { const q = (lo + hi) / 2, got = pick(q); if (got.length <= N) { hi = q; cells = got; } else lo = q; }
      const scale = Math.min(W * 0.92 / wide, (H - 40) / high), p = hi * scale, x0 = (W - wide * scale) / 2, y0 = (H - 30 - high * scale) / 2, rest = N - cells.length, base = y0 + high * scale + 14, order = [...cells].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      return { dots: falls.map((f, i) => i < order.length ? { x: x0 + order[i][0] * scale, y: y0 + order[i][1] * scale, r: Math.min(p * 0.46, 12), colour: INK } : { x: W / 2 + ((i - order.length) - (rest - 1) / 2) * Math.min(9, W * 0.8 / Math.max(rest, 1)), y: Math.min(base, H - 8), r: 2.6, colour: SPARK }), labels: [] };
    };
    const place = (t) => { const T = still.matches ? 9 : (t - began) / 1000; return to.dots.map((d, i) => { const a = from ? from[i] : d, k = ease(clamp((T - (i * 7919 % 100) / 100 * 0.45) / 0.85)), bend = Math.sin(k * Math.PI) * 26 * ((i * 31 % 17) / 8.5 - 1); return { x: mix(a.x, d.x, k) + bend, y: mix(a.y, d.y, k) + bend * 0.6, r: mix(a.r, d.r, k), colour: k > 0.5 ? d.colour : a.colour }; }); };
    const draw = (t) => {
      const f = fit(canvas), c = f.c; if (f.w !== W || f.h !== H || !to) { W = f.w; H = f.h; to = build[scene](); from = null; began = -1e6; }
      push.step(t); const age = still.matches ? 9 : (t - began) / 1000, now = place(t), b = inks(); now.forEach((d, i) => { d.x += push.ox[i]; d.y += push.oy[i]; }); c.clearRect(0, 0, W, H);
      if (to.land) { const { p, x0, y0 } = to.land, g = inks(); for (let j = 0; j < LR; j++) for (let i = 0; i < LC; i++) if (land[j][i] === "1") g.dot("#a48be6", x0 + (i + 0.5) * p, y0 + (j + 0.5) * p, p * 0.27); c.globalAlpha = clamp(age * 1.4); g.fill(c); c.globalAlpha = 1; }
      now.forEach((d) => { if (d.r > 0.05) b.dot(d.colour, d.x, d.y, d.r); }); b.fill(c);
      c.globalAlpha = clamp((age - 1) * 3); c.fillStyle = INK; for (const l of to.labels) { c.font = l.big ? '40px "Hedvig Serif"' : '15px "Hedvig Sans"'; c.textAlign = l.align; c.fillText(l.text, l.x, l.y); } c.globalAlpha = 1;
      if (hover !== null && age > 1.3) { const d = now[hover]; c.strokeStyle = SPARK; c.lineWidth = 3; c.beginPath(); c.arc(d.x, d.y, d.r + 4, 0, TAU); c.stroke(); }
      return age < 1.7 || push.awake;
    };
    const wake = loop(canvas, draw);
    const show = (name) => { const t = performance.now(); from = place(t); scene = name; to = build[name](); began = t; hover = null; tip.hidden = true; const [a, b] = name === "words" ? [`“${words}”, in 1,096 meteorites.`, "This page can draw only the four answers below, so it spelled your words. In Morph, Claude reads your data and builds the answer."] : text[name]; answer.innerHTML = `<b></b> <span></span>`; $("b", answer).textContent = a; $("span", answer).textContent = b; canvas.setAttribute("aria-label", `1,096 dots. ${a}`); wake(); };
    // A new question always wins over the one that is still being typed.
    const ask = async (button) => {
      if (!to) return; const mine = ++turn; chips.forEach((c) => c.setAttribute("aria-pressed", c === button));
      const line = button.textContent; if (!still.matches) for (let i = 1; i <= line.length; i++) { typed.value = line.slice(0, i); await wait(18); if (mine !== turn) return; } typed.value = line;
      await wait(still.matches ? 0 : 200); if (mine === turn) show(button.dataset.scene);
    };
    const KEYS = [["creature", /chameleon|animal|lizard/], ["map", /\b(where|map|country|countries|globe)\b/], ["decades", /\b(decades?|years?|when|century|centuries|count)\b/], ["mass", /\b(heavy|heaviest|big|biggest|mass|large|largest|weight|weigh)\b/], ["kinds", /\b(made|iron|stones?|types?|kinds?|materials?|mars)\b/]];
    typed.addEventListener("focus", () => { turn++; typed.select(); });
    typed.addEventListener("input", () => { turn++; });
    form.addEventListener("submit", (e) => {
      e.preventDefault(); turn++; const line = typed.value.trim().replace(/\s+/g, " "); if (!line || !to) { typed.focus(); return; }
      const hit = KEYS.find(([, k]) => k.test(line.toLowerCase())), name = hit ? hit[0] : "words"; if (!hit) words = line; chips.forEach((c) => c.setAttribute("aria-pressed", c.dataset.scene === name)); show(name); if (small()) typed.blur();
    });
    const restAt = (i) => [to.dots[i].x, to.dots[i].y];
    stir(canvas, (x, y, dx, dy) => { if (to) { push.kick(restAt, x, y, dx * 1.5, dy * 1.5, small() ? 46 : 78); hover = null; tip.hidden = true; wake(); } });
    canvas.addEventListener("click", (e) => { if (!to || (hover !== null && scene !== "creature" && scene !== "words")) return; const q = canvas.getBoundingClientRect(); push.kick(restAt, e.clientX - q.left, e.clientY - q.top, 0, 0, small() ? 110 : 190, 24); wake(); });
    chips.forEach((c) => { c.setAttribute("aria-pressed", "false"); c.addEventListener("click", () => ask(c)); });
    once($(".ask__stage"), 0.85, () => setTimeout(() => { if (turn === 0) ask(chips[0]); }, still.matches ? 1e9 : 2600));
    const over = (e) => {
      if (!to || performance.now() - began < 1400 || push.awake || scene === "creature" || scene === "words") return; const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null, near = 14; to.dots.forEach((d, i) => { if (!d.r) return; const far = Math.hypot(d.x - x, d.y - y) - d.r; if (far < near) { near = far; best = i; } });
      if (best !== hover) { hover = best; wake(); } tip.hidden = best === null; if (best === null) return;
      const f = falls[best], d = to.dots[best]; tip.innerHTML = `<b></b><span></span>`; $("b", tip).textContent = f.name; $("span", tip).textContent = `${f.year}, ${kg(f.mass)}, ${KINDS[f.kind].toLowerCase()}`;
      const tw = tip.offsetWidth, th = tip.offsetHeight; tip.style.left = `${clamp(d.x - tw / 2, 8, W - tw - 8)}px`; tip.style.top = `${d.y - d.r - th - 12 < 0 ? d.y + d.r + 12 : d.y - d.r - th - 12}px`;
    };
    canvas.addEventListener("pointermove", over); canvas.addEventListener("pointerdown", over); canvas.addEventListener("pointerleave", () => { hover = null; tip.hidden = true; wake(); });
    document.fonts.ready.then(wake);
  }

  // ---------- parts: four blocks, each with its own state ----------
  {
    const decades = Array.from({ length: 22 }, (_, k) => falls.filter((f) => Math.floor((f.year - 1800) / 10) === k).length);
    const fifties = [[1800, 1849], [1850, 1899], [1900, 1949], [1950, 1999], [2000, 2013]].map(([a, b]) => [a, b, falls.filter((f) => f.year >= a && f.year <= b).length]);
    const masses = falls.filter((f) => f.mass).map((f) => f.mass).sort((a, b) => a - b), median = (masses[masses.length / 2 - 1] + masses[masses.length / 2]) / 2, total = masses.reduce((a, b) => a + b, 0);
    const lattice = (w, h, p) => { const cols = Math.floor(w / p), rows = Math.floor(h / p); return { cols, rows, x: (i) => (w - cols * p) / 2 + (i + 0.5) * p, y: (j) => h - (rows - j - 0.5) * p }; };
    const label = (c, text, x, y, align = "center", colour = INK) => { c.font = '15px "Hedvig Sans"'; c.fillStyle = colour; c.textAlign = align; c.fillText(text, x, y); };
    const blocks = {
      replay: {
        mode: "all", modes: { all: ["Falls, year by year", "Every fall since 1800, playing", "Show all falls again"], iron: ["Iron falls, year by year", "Only iron meteorites, still playing", "Only the iron ones"] },
        year: 1800, last: 0, live: true,
        draw(c, w, h, k, t) {
          if (this.held) { /* the person holds the slider */ } else if (!still.matches) { this.year += Math.min(60, t - (this.last || t)) / 1000 * 14; if (this.year > 2030) this.year = 1800; } else if (!this.moved) this.year = 2013; this.last = t; if (!this.held) this.slider.value = Math.min(2013, this.year);
          const year = Math.min(2013, Math.floor(this.year)), p = Math.min(w / LC, h / (LR - 14)), x0 = (w - LC * p) / 2, y0 = 0, b = inks(), iron = this.mode === "iron";
          for (let j = 0; j < LR; j++) for (let i = 0; i < LC; i++) if (land[j][i] === "1") b.dot("#5b3a6b", x0 + (i + 0.5) * p, y0 + (j + 0.5) * p, p * 0.32); b.fill(c);
          const g = inks(); let n = 0; falls.forEach((f, i) => { if (f.year < 1800 || f.year > year || (iron && f.kind !== 1)) return; n++; const age = this.year - f.year, r = p * (iron ? 1.100 : 0.6) + p * 3 * clamp(1 - age / 7) ** 2; g.dot(age < 4 ? SPARK : LILAC, x0 + (spots[i][0] + 0.5) * p, y0 + (spots[i][1] + 0.5) * p, r); }); g.fill(c);
          this.big.textContent = year; label(c, `${num(n)} ${n === 1 ? "fall" : "falls"} so far`, w, h - 6, "right", PAPER);
        },
      },
      count: {
        mode: "decade", modes: { decade: ["Falls per decade", "One dot is about 2 falls. The 2010s end in 2013", "Per decade again"], line: ["Falls per decade, as a line", "The 2010s end in 2013", "Make it a line"], fifty: ["Falls per 50 years", "One dot is about 2 falls. The last bar ends in 2013", "Per 50 years"] },
        draw(c, w, h, k) {
          const b = inks(), base = h - 26;
          if (this.mode === "line") {
            const p = 7, g = lattice(w, base, p), max = 96, y = (v) => 14 + (1 - v / max) * (base - 14), x = (i) => 8 + i * (w - 16) / 21, at = (px) => { const v = clamp((px - 8) / (w - 16) * 21, 0, 21), i = Math.min(20, Math.floor(v)); return y(mix(decades[i], decades[i + 1], v - i)); };
            for (let j = 0; j < g.rows; j++) for (let i = 0; i < g.cols * k; i++) { const px = g.x(i), py = g.y(j), d = (py - at(px)) / p; if (Math.abs(d) < 1.150) b.dot(INK, px, py, p * 0.46); else if (d > 0) b.dot(LEAF, px, py, p * (0.44 - 0.3 * clamp((py - at(px)) / (base - at(px))))); }
            b.fill(c); if (k === 1) { c.fillStyle = SPARK; c.beginPath(); const q = this.hover ?? 13, left = q > 4; c.arc(x(q), y(decades[q]), 8, 0, TAU); c.fill(); label(c, `${decades[q]} in the ${1800 + q * 10}s`, x(q) + (left ? -16 : 16), y(decades[q]) - 4, left ? "right" : "left"); }
          } else {
            const list = this.mode === "fifty" ? fifties.map((f) => f[2]) : decades, max = Math.max(...list), wide = w / list.length, dots = list.map((v) => Math.round(v / 2)), across = this.mode === "fifty" ? Math.max(4, Math.ceil(Math.sqrt(Math.max(...dots) * wide / (base - 30)))) : 2, p = Math.min(wide * 0.86 / across, (base - 26) / Math.ceil(Math.max(...dots) / across));
            list.forEach((v, i) => { const x0 = wide * (i + 0.5) - across * p / 2; for (let n = 0; n < dots[i] * k; n++) b.dot((this.hover === undefined ? v === max : i === this.hover) ? SPARK : INK, x0 + (n % across + 0.5) * p, base - (Math.floor(n / across) + 0.5) * p, p * 0.45); }); b.fill(c);
            if (k === 1) list.forEach((v, i) => { if ((this.hover === undefined ? v === max : i === this.hover) || this.mode === "fifty") label(c, v, wide * (i + 0.5), base - Math.ceil(dots[i] / across) * p - 8); });
            if (this.mode === "fifty") fifties.forEach(([a], i) => label(c, a, wide * (i + 0.5), h - 4));
          }
          if (this.mode !== "fifty") [0, 5, 10, 15, 20].forEach((i) => label(c, `${1800 + i * 10}s`, this.mode === "line" ? clamp(8 + i * (w - 16) / 21, 20, w - 20) : clamp(w / 22 * (i + 0.5), 20, w), h - 4));
        },
      },
      rock: {
        mode: "most", modes: { most: ["The heaviest one", "Sikhote-Alin, 1947", "Show the heaviest"], median: ["The middle one", "Half are lighter. Drawn to the same scale", "Show the middle one"], total: ["All of them in one ball", `${num(masses.length)} falls with a recorded mass, same scale`, "Add them all up"] },
        size: { most: 0.74, median: 0.74 * Math.cbrt(median / 23000), total: 0.74 * Math.cbrt(total / 23000) }, now: 0.74,
        draw(c, w, h, k) {
          const v = { median, most: 23000, total }[this.mode], L = this.light || { x: -0.5, y: 0.66 }; this.big.textContent = v >= 1000 ? `${(v / 1000).toFixed(v === 23000 ? 0 : 1)} t` : `${v.toFixed(1)} kg`;
          this.now = mix(this.from ?? this.size[this.mode], this.size[this.mode], ease(k));
          const p = 7, g = lattice(w, h, p), R = h * 0.52 * this.now, cx = Math.max(R * 1.02, w * 0.28), cy = h * 0.5, b = inks();
          for (let j = 0; j < g.rows; j++) for (let i = 0; i < g.cols; i++) {
            const dx = g.x(i) - cx, dy = g.y(j) - cy, a = Math.atan2(dy, dx), edge = R * (1 + 0.05 * Math.sin(a * 3 + 1) + 0.035 * Math.sin(a * 7) + 0.02 * Math.sin(a * 13)), d = Math.hypot(dx, dy) / edge; if (d > 1) continue;
            let nx = dx / edge, ny = -dy / edge, nz = Math.sqrt(1 - d * d);
            for (const [u, q, s] of [[-0.35, -0.25, 0.26], [0.3, 0.12, 0.32], [-0.22, 0.45, 0.2], [0.25, -0.5, 0.18], [-0.62, 0.15, 0.13], [0.62, -0.18, 0.13]]) { const ex = dx / edge - u, ey = dy / edge - q, e = Math.hypot(ex, ey) / s; if (e < 1) { nx -= ex / s * 0.9 * e; ny += ey / s * 0.9 * e; } }
            const l = Math.hypot(nx, ny, nz), t = Math.max(0, (L.x * nx + L.y * ny + 0.56 * nz) / l) ** 1.8; b.dot(t > bayer(i, j) ? LILAC : INK, g.x(i), g.y(j), p * 0.46);
          } if (R < 12) b.dot(INK, cx, cy, Math.max(4, R)); b.fill(c);
        },
      },
      share: {
        mode: "hundred", modes: { hundred: ["What a hundred falls are made of", "One dot is 1% of the falls, rounded", "As a hundred dots"], bars: ["Falls by material", "Number of falls", "Count them instead"] },
        draw(c, w, h, k) {
          const n = [0, 1, 2].map((q) => falls.filter((f) => f.kind === q || (q === 0 && f.kind === 3)).length), colours = [INK, SPARK, PAPER], names = ["Stone", "Iron", "Stony-iron"], b = inks();
          if (this.mode === "hundred") {
            const cols = w < 520 ? 10 : 20, rows = Math.ceil(100 / cols), p = Math.min((h - 34) / rows, w / cols), pc = n.map((v) => Math.round(v / N * 100)); pc[0] = 100 - pc[1] - pc[2]; const top = Math.max(0, (h - 34 - rows * p) / 2);
            for (let i = 0; i < 100 * k; i++) b.dot(colours[i < pc[0] ? 0 : i < pc[0] + pc[1] ? 1 : 2], (Math.floor(i / rows) + 0.5) * p, top + (i % rows + 0.5) * p, p * 0.42); b.fill(c);
            let x = 0; names.forEach((s, q) => { c.fillStyle = colours[q]; c.beginPath(); c.arc(x + 7, h - 9, 7, 0, TAU); c.fill(); label(c, `${s} ${pc[q]}%`, x + 21, h - 4, "left"); x += c.measureText(`${s} ${pc[q]}%`).width + 44; });
          } else {
            const p = 9, room = w - 150; n.forEach((v, q) => { const y = h * (q + 0.5) / 3, long = Math.max(2, Math.round(v / n[0] * room / p)); for (let i = 0; i < long * k; i++) for (let j = -3; j <= 3; j++) b.dot(colours[q], (i + 0.5) * p, y + 10 + j * p, p * 0.45); label(c, names[q], 0, y - 30, "left"); if (k === 1) { c.font = '34px "Hedvig Serif"'; c.fillText(num(v), long * p + 14, y + 21); } }); b.fill(c);
          }
        },
      },
    };
    const names = Object.keys(blocks);
    const open = (name) => names.forEach((n) => { const b = blocks[n], on = n === name; b.el.classList.toggle("is-open", on); b.button.setAttribute("aria-expanded", on); b.foot.replaceChildren(...(on ? Object.entries(b.modes).filter(([m]) => m !== b.mode).map(([m, d]) => { const chip = document.createElement("button"); chip.type = "button"; chip.className = "chip"; chip.textContent = d[2]; chip.onclick = (e) => { e.stopPropagation(); set(n, m); }; return chip; }) : [document.createTextNode(b.note || "Use / to change this block")])); });
    const title = (b) => { const [a, s] = b.modes[b.mode]; $("h3", b.el).textContent = a; $(".block__top p", b.el).textContent = s; };
    const set = (name, mode) => {
      const b = blocks[name]; b.from = b.now; b.mode = mode; b.hover = undefined; b.began = performance.now(); title(b);
      names.forEach((n) => { blocks[n].note = n === name ? "Changed" : n === "replay" ? "Not touched, still playing" : "Not touched"; }); open(null); b.button.focus({ preventScroll: true }); b.wake();
    };
    for (const name of names) {
      const b = blocks[name], el = b.el = $(`[data-block="${name}"]`);
      el.innerHTML = `<div class="block__top"><div><h3></h3><p></p></div><button class="block__open" type="button" aria-expanded="false" aria-label="Change this block">/</button></div><div class="block__stage"><canvas aria-hidden="true"></canvas><span class="block__big"></span></div><div class="block__foot"></div>`;
      b.button = $(".block__open", el); b.foot = $(".block__foot", el); b.big = $(".block__big", el); title(b); b.began = 0;
      const canvas = $("canvas", el);
      b.wake = loop(canvas, (t) => { const { c, w, h } = fit(canvas); c.clearRect(0, 0, w, h); const k = still.matches ? 1 : clamp((t - b.began) / 700); b.draw(c, w, h, k, t); return k < 1 || (b.live && !still.matches); });
      if (name === "replay") {
        const s = b.slider = document.createElement("input"); Object.assign(s, { type: "range", min: 1800, max: 2013, step: 1, value: 1800, className: "scrub" }); s.setAttribute("aria-label", "Year"); b.foot.before(s);
        s.addEventListener("input", () => { b.year = Number(s.value); b.moved = true; b.wake(); }); s.addEventListener("pointerdown", () => { b.held = true; }); addEventListener("pointerup", () => { b.held = false; }); addEventListener("pointercancel", () => { b.held = false; }); s.addEventListener("click", (e) => e.stopPropagation());
      }
      if (name === "count") { canvas.addEventListener("pointermove", (e) => { const q = canvas.getBoundingClientRect(), n = b.mode === "fifty" ? 5 : 22, h = clamp(Math.floor((e.clientX - q.left) / q.width * n), 0, n - 1); if (h !== b.hover) { b.hover = h; b.wake(); } }); canvas.addEventListener("pointerleave", () => { b.hover = undefined; b.wake(); }); }
      if (name === "rock") { el.addEventListener("pointermove", (e) => { const q = canvas.getBoundingClientRect(), x = (e.clientX - q.left) / q.width - 0.28, y = 0.5 - (e.clientY - q.top) / q.height, d = Math.hypot(x, y) || 1; b.light = { x: x / d * 0.83, y: y / d * 0.83 }; b.wake(); }); el.addEventListener("pointerleave", () => { b.light = null; b.wake(); }); }
      el.addEventListener("click", () => open(el.classList.contains("is-open") ? null : name));
    }
    // The same key as in Morph: / opens the block under the pointer, or the one with the focus. Escape closes it.
    let under = null; names.forEach((n) => { blocks[n].el.addEventListener("pointerenter", () => { under = n; }); blocks[n].el.addEventListener("pointerleave", () => { if (under === n) under = null; }); });
    addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches("input:not([type=range]), textarea")) return;
      const name = names.find((n) => blocks[n].el.contains(document.activeElement)) ?? null, pick = under ?? name;
      if (e.key === "Escape" && names.some((n) => blocks[n].el.classList.contains("is-open"))) { open(null); if (name) blocks[name].button.focus(); }
      if (e.key === "/" && pick) { e.preventDefault(); open(pick); $(".chip", blocks[pick].foot).focus({ preventScroll: true }); }
    });
    open("count"); document.fonts.ready.then(() => names.forEach((n) => blocks[n].wake()));
  }

  // ---------- the small objects: they move when you point at them, and spin when you click ----------
  let audio = null;
  const ring = () => { try { audio ??= new AudioContext(); audio.resume(); const t = audio.currentTime; [[660, 0.09, 1.6], [1320, 0.05, 1.1], [1782, 0.035, 0.7], [2640, 0.02, 0.4]].forEach(([hz, loud, long]) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = hz; g.gain.setValueAtTime(loud, t); g.gain.exponentialRampToValueAtTime(0.0001, t + long); o.connect(g).connect(audio.destination); o.start(t); o.stop(t + long); }); } catch { /* no sound here */ } };
  for (const canvas of $$("[data-thing]")) {
    const { frames, size, things } = window.ART, raw = await unpack(things[canvas.dataset.thing]), dark = !!canvas.closest(".t-ink"), body = dark ? LILAC : INK, pale = dark ? "#5b3a6b" : canvas.closest(".t-lilac, .t-green") ? PAPER : LEAF;
    const tile = canvas.closest(".tile"); let at = 0, last = 0, turning = false, stop = false, fast = 0;
    const wake = loop(canvas, (t) => {
      const dt = Math.min(60, t - last); last = t; if (turning) { at += dt / 1000 * (13 + fast); fast = Math.max(0, fast - dt * 0.05); if (at >= frames) { at = stop ? 0 : at - frames; if (stop) turning = false; } }
      const { c, w } = fit(canvas), p = w / size, f = Math.floor(at) % frames * size * size, b = inks(); c.clearRect(0, 0, w, w);
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const v = raw[f + j * size + i]; if (!v) continue; const lit = (v - 1) / 16 > bayer(i, j); b.dot(v === 18 ? SPARK : (dark ? !lit : lit) ? pale : body, (i + 0.5) * p, (j + 0.5) * p, p * 0.46); }
      b.fill(c); return turning;
    });
    const go = (keep) => { if (still.matches) return; stop = !keep; if (!turning) { turning = true; last = performance.now(); } wake(); };
    tile.addEventListener("click", (e) => { if (e.target.closest("a")) return; fast = Math.min(110, fast + 70); go(e.pointerType === "mouse"); if (canvas.dataset.thing === "bell") ring(); });
    tile.addEventListener("pointerenter", (e) => go(e.pointerType !== "touch")); tile.addEventListener("pointerleave", () => { stop = true; }); once(canvas, 0.9, () => go(false));
  }

  // ---------- end: the same chameleon, close up ----------
  let cheer = () => {};
  {
    const canvas = $("#end"), tile = canvas.parentElement, body = springs(BIG.cells.length), look = { x: -1, y: 0.1, tx: -1, ty: 0.1 };
    let P = 13, ox = 0, oy = 0, skin = 1, wave = null, blink = 0;
    const at = (i) => { const d = BIG.cells[i]; return [ox + (d.i + 0.5) * P, oy + (d.j + 0.5) * P]; };
    const wake = loop(canvas, (t) => {
      const { c, w, h } = fit(canvas), k = w < 984, b = inks(), l = Math.hypot(0.45, 0.75, 0.5); c.clearRect(0, 0, w, h);
      P = k ? w / 58 : Math.min(Math.max(8, w / 105), h / 70); ox = k ? w * 0.06 : w * 0.5; oy = k ? h - Math.max(300, w * 0.5) : h - 64 - 57 * P; body.step(t);
      look.x += (look.tx - look.x) * 0.18; look.y += (look.ty - look.y) * 0.18;
      if (t > blink + 150) blink = t + 1800 + Math.random() * 3800; const shut = !still.matches && t > blink, front = wave ? (still.matches ? 1e5 : (t - wave.t) * 1.4) : 0;
      if (!k) for (let i = -Math.ceil(ox / P); i * P + ox < w + P; i++) for (let j = 56; oy + j * P < h + P; j++) b.dot(j < 58 ? INK : bayer(i, j) < 0.6 ? "#128a55" : "#1aa566", ox + (i + 0.5) * P, oy + (j + 0.5) * P, P * (j < 58 ? 0.46 : 0.42));
      BIG.cells.forEach((d, i) => { const x = ox + (d.i + 0.5) * P, y = oy + (d.j + 0.5) * P; if (x > w + P * 3 || y > h + P * 3) return; let n = skin, edge = 0;
        if (wave) { const far = Math.hypot(x - wave.x, y - wave.y); if (far > front) n = wave.from; else if (far > front - 90) edge = 0.45; }
        const pale = SKINS[n % SKINS.length], ring = shut ? null : eyeColour(d.i + 0.5 - BIG.eye[0], d.j + 0.5 - BIG.eye[1], BIG.eye[2], look.x, look.y, pale);
        b.dot(ring || (skinTone(d, -0.45 / l, 0.75 / l, 0.5 / l, (n + 4) % PATTERNS.length) + edge > bayer(d.i, d.j) ? pale : INK), x + body.ox[i], y + body.oy[i], P * 0.46); });
      b.fill(c); if (wave && front > w * 1.4) wave = null; return !still.matches;
    });
    const change = (x, y) => { wave = { x, y, t: performance.now(), from: skin }; skin++; body.kick(at, x, y, 0, 0, P * 18, 14); wake(); };
    const place = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    tile.addEventListener("pointermove", (e) => { const [x, y] = place(e), dx = x - ox - BIG.eye[0] * P, dy = y - oy - BIG.eye[1] * P, d = Math.hypot(dx, dy) || 1; look.tx = dx / d; look.ty = dy / d; wake(); });
    stir(tile, (x, y, dx, dy) => body.kick(at, x, y, dx * 1.3, dy * 1.3, P * 7));
    tile.addEventListener("click", (e) => { if (!e.target.closest("a, button, blockquote, p, h2")) change(...place(e)); });
    cheer = () => change(ox + BIG.mouth[0] * P, oy + BIG.mouth[1] * P);
  }

  // ---------- film and copy ----------
  const video = $("#video"), play = $("#play");
  play.addEventListener("click", () => { play.hidden = true; play.style.display = "none"; video.controls = true; video.play(); video.focus(); });
  const PROMPT = "Create a dashboard from sales.csv using morph (`bunx @krzysztoff1/morph`)";
  for (const button of $$("[data-copy]")) { const text = button.textContent; button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(PROMPT); button.textContent = "Copied. Paste it in Claude Code"; if (button.closest(".start")) cheer(); } catch { button.textContent = button.closest(".start") ? "Copy failed. Select the text above" : "Copy failed. The text is at the end of the page"; }
    setTimeout(() => { button.textContent = text; }, 2600); }); }
})();
