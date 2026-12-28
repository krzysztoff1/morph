// 800 launches, one dot each. Every scene is a function that gives each dot a place; scrolling picks the scene.
(() => {
  const D = window.LAUNCHES;
  const [DATE, PROVIDER, SITE, ROCKET, , , OK, NAME] = [0, 1, 2, 3, 4, 5, 6, 7];
  const rows = D.rows;
  const N = rows.length;
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  const tip = document.getElementById("tip");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const COLOURS = ["#ffffff", "#ff8a66", "#ffe14a", "#7fe3c4"];
  const REST = "#98a6ff";
  const colourOf = (row) => COLOURS[row[PROVIDER]] || REST;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = (iso) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));

  let W = 0, H = 0, small = false, land = null, landAlpha = 0;
  let scenes = {}, current = null, started = 0, running = false;
  const dots = rows.map((row, i) => ({ i, x: 0, y: 0, r: 0, a: 0, fx: 0, fy: 0, fr: 0, fa: 0, delay: ((i * 7919) % 100) / 100, colour: colourOf(row) }));

  // The free part of the screen in a text scene: right of the text, or above it on a phone.
  const area = () => small ? { x: 20, y: 76, w: W - 40, h: H * 0.42 } : { x: W * 0.45, y: H * 0.13, w: W * 0.5, h: H * 0.74 };

  // Push apart circles that touch. Small n, so the plain double loop is fast enough.
  const relax = (list, rounds, pull) => {
    for (let k = 0; k < rounds; k++) {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const dx = b.x - a.x || 0.01, dy = b.y - a.y || 0.01, need = a.space + b.space;
        if (Math.abs(dx) > need || Math.abs(dy) > need) continue;
        const d = Math.hypot(dx, dy);
        if (d >= need) continue;
        const push = (need - d) / d / 2;
        a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push;
      }
      if (pull) for (const c of list) pull(c);
    }
  };
  const countBy = (key) => { const m = new Map(); rows.forEach((row, i) => { const k = key(row); m.has(k) ? m.get(k).push(i) : m.set(k, [i]); }); return m; };

  const build = {
    map() {
      const w = small ? W * 1.5 : Math.min(W - 80, (H * 0.6) * 2.7);
      const scale = w / 360;
      const cx = small ? W / 2 + 14 * scale : W / 2, midY = small ? H * 0.43 : H * 0.62;
      const at = (lng, lat) => [cx + lng * scale, midY - (lat - 14) * scale];
      const r = Math.max(1.5, Math.min(3.3, scale * 0.78));
      land = document.createElement("canvas");
      const ratio = canvas.width / W;
      land.width = canvas.width; land.height = canvas.height;
      const c = land.getContext("2d");
      c.scale(ratio, ratio);
      c.fillStyle = "#6b7af0";
      for (const [lng, lat] of D.land) { const [x, y] = at(lng, lat); c.beginPath(); c.arc(x, y, Math.max(0.7, scale * 0.26), 0, 7); c.fill(); }
      const spots = rows.map((row, i) => {
        const [, lng, lat] = D.sites[row[SITE]];
        if (lng === null) return { i, x: -40, y: -40, space: 0 };
        const [x, y] = at(lng, lat);
        const spin = i * GOLDEN, out = Math.sqrt((i * 37) % 97) * r * 0.5;
        return { i, x: x + Math.cos(spin) * out, y: y + Math.sin(spin) * out, space: r * 1.12 };
      });
      relax(spots, 80);
      return { land: 1, dots: spots.map((s) => ({ x: s.x, y: s.y, r, a: s.x < 0 && s.space === 0 ? 0 : 1 })), labels: [] };
    },
    month() {
      const box = area();
      const months = [];
      for (let y = 2024, m = 6; y < 2027; m === 12 ? (y++, m = 1) : m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
      const step = box.w / months.length, rise = Math.min(step, (box.h - 30) / 41);
      const r = Math.min(rise * 0.43, step * 0.43), base = box.y + box.h - 28;
      const out = [], labels = [];
      months.forEach((month, m) => {
        const mine = rows.map((row, i) => i).filter((i) => rows[i][DATE].startsWith(month)).sort((a, b) => rows[a][PROVIDER] - rows[b][PROVIDER]);
        const x = box.x + step * (m + 0.5);
        mine.forEach((i, k) => { out[i] = { x, y: base - rise * (k + 0.5), r, a: 1 }; });
        if (month.endsWith("-01")) labels.push({ x, y: base + 20, text: month.slice(0, 4), align: "left" });
        if (month === "2025-12") labels.push({ x: x - step * 0.8, y: base - rise * 40, text: "41 in December 2025", align: "right", strong: true });
      });
      return { land: 0, dots: out, labels };
    },
    company() {
      const box = area();
      const names = small ? 4 : 8;
      const groups = countBy((row) => Math.min(row[PROVIDER], names));
      const total = box.w * box.h;
      const r = Math.min(6.4, Math.sqrt(total / N) * (small ? 0.29 : 0.27));
      const circles = [...groups].sort((a, b) => a[0] - b[0]).map(([p, list], k) => {
        const R = Math.sqrt(list.length) * r * 1.14 + r;
        const angle = k * 2.1;
        return { p, list, R, space: Math.max(R + (small ? 13 : 19), small ? 38 : 66), x: box.x + box.w * (k ? 0.66 : 0.3) + Math.cos(angle) * 60, y: box.y + box.h / 2 + Math.sin(angle) * 60 };
      });
      relax(circles, 900, (c) => {
        c.x += (box.x + box.w / 2 - c.x) * 0.02; c.y += (box.y + box.h / 2 - c.y) * 0.03;
        c.x = Math.min(Math.max(c.x, box.x + c.space), box.x + box.w - c.space);
        c.y = Math.min(Math.max(c.y, box.y + c.R), box.y + box.h - c.R - 34);
      });
      const out = [], labels = [];
      for (const c of circles) {
        c.list.forEach((i, k) => { const d = Math.sqrt(k + 0.5) * r * 1.14, t = k * GOLDEN; out[i] = { x: c.x + Math.cos(t) * d, y: c.y + Math.sin(t) * d, r: r * 0.92, a: 1 }; });
        const name = c.p === names ? "Others" : D.providers[c.p];
        labels.push({ x: c.x, y: c.y + c.R + (small ? 13 : 18), text: `${name} ${c.list.length}`, align: "center", strong: c.p < 3 });
      }
      return { land: 0, dots: out, labels };
    },
    failures() {
      const box = area();
      const failed = rows.map((row, i) => i).filter((i) => !rows[i][OK]);
      const lines = failed.length / 2, row = Math.min(box.h / lines, 54), top = box.y + (box.h - row * lines) / 2;
      const r = small ? 6 : 10;
      const out = rows.map((_, i) => ({ x: dots[i].x, y: H + 30 + (i % 9) * 8, r: 2, a: 0, fall: true })), labels = [];
      failed.forEach((i, k) => {
        const x = box.x + (k >= lines ? box.w / 2 : 0) + r, y = top + row * ((k % lines) + 0.5);
        out[i] = { x, y, r, a: 1 };
        labels.push({ x: x + r + 9, y: small ? y + 4 : y - 3, text: D.rockets[rows[i][ROCKET]], align: "left", strong: true });
        if (!small) labels.push({ x: x + r + 9, y: y + 15, text: day(rows[i][DATE]), align: "left" });
      });
      return { land: 0, dots: out, labels };
    },
    calendar() {
      const box = area();
      const half = 27, cell = Math.min(box.w / half, 32), blocks = Math.ceil(53 / half);
      const height = cell * 7, gap = small ? 44 : 72, tall = blocks * height + (blocks - 1) * gap;
      const top = box.y + (box.h - tall) / 2;
      const place = (iso) => {
        const date = new Date(`${iso}T00:00:00Z`), first = new Date("2026-01-01T00:00:00Z");
        const shift = (first.getUTCDay() + 6) % 7, n = Math.round((date - first) / 864e5) + shift;
        const week = Math.floor(n / 7), b = Math.floor(week / half);
        return { x: box.x + cell * ((week % half) + 0.5), y: top + b * (height + gap) + cell * ((n % 7) + 0.5) };
      };
      const perDay = new Map(), labels = [], marks = [];
      rows.forEach((row, i) => { if (row[DATE] >= "2026") perDay.set(row[DATE], [...(perDay.get(row[DATE]) || []), i]); });
      const out = rows.map((_, i) => ({ x: dots[i].x, y: -30 - (i % 9) * 8, r: 2, a: 0 }));
      for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 864e5) {
        const iso = new Date(t).toISOString().slice(0, 10), at = place(iso), list = perDay.get(iso) || [];
        if (!list.length) marks.push(at);
        const n = list.length, r = n < 2 ? cell * 0.4 : n < 5 ? cell * 0.22 : cell * 0.15, ring = n < 2 ? 0 : cell * 0.25;
        list.forEach((i, k) => { const turn = (k / n) * Math.PI * 2 - Math.PI / 4; out[i] = { x: at.x + Math.cos(turn) * ring, y: at.y + Math.sin(turn) * ring, r, a: 1 }; });
        if (iso.endsWith("-01") && (!small || Number(iso.slice(5, 7)) % 2)) labels.push({ x: at.x - cell / 2, y: top - 12 + (at.y > top + height + gap / 2 ? height + gap : 0), text: MONTHS[Number(iso.slice(5, 7)) - 1], align: "left" });
      }
      return { land: 0, dots: out, labels, marks, markSize: Math.max(1, cell * 0.09) };
    },
    logo() {
      const box = area();
      if (small) box.h = H * 0.3;
      const unit = Math.min(box.w, box.h) / 20, ox = box.x + box.w / 2 - 12 * unit, oy = box.y + box.h / 2 - 12 * unit;
      const ringCount = 132, disc = N - ringCount, out = [];
      const cx = ox + 14.5 * unit, cy = oy + 14.5 * unit, R = 6.5 * unit, r = R / Math.sqrt(disc) * 0.86;
      const order = rows.map((_, i) => i).sort((a, b) => rows[b][PROVIDER] - rows[a][PROVIDER]);
      // The square's outline, in two tracks, without the part that the circle covers.
      const spots = [];
      for (const inset of [-0.36, 0.36]) {
        const a = 3 + inset, s = 12 - inset * 2, k = 3.5 - inset, straight = s - 2 * k, arc = Math.PI * k / 2, side = straight + arc;
        for (let t = 0; t < side * 4; t += 0.05) {
          const q = Math.floor(t / side), u = t - q * side;
          let x, y;
          if (u < straight) { x = k + u; y = 0; } else { const g = (u - straight) / k; x = s - k + Math.sin(g) * k; y = k - Math.cos(g) * k; }
          for (let n = 0; n < q; n++) [x, y] = [s - y, x];
          const px = ox + (a + x) * unit, py = oy + (a + y) * unit;
          if (Math.hypot(px - cx, py - cy) > R + unit * 0.7) spots.push([px, py]);
        }
      }
      order.forEach((i, k) => {
        if (k < ringCount) { const [x, y] = spots[Math.floor((k / ringCount) * spots.length)]; out[i] = { x, y, r: r * 0.95, a: 0.8 }; }
        else { const n = k - ringCount, d = Math.sqrt((n + 0.5) / disc) * R, t = n * GOLDEN; out[i] = { x: cx + Math.cos(t) * d, y: cy + Math.sin(t) * d, r, a: 1 }; }
      });
      return { land: 0, dots: out, labels: [], white: true };
    },
  };

  const LENGTH = 950, SPREAD = 450;
  const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const go = (name, jump) => {
    current = name;
    const target = scenes[name] || (scenes[name] = build[name]());
    dots.forEach((dot, i) => { Object.assign(dot, { fx: dot.x, fy: dot.y, fr: dot.r, fa: dot.a, to: target.dots[i] }); if (target.dots[i].fall) dot.to = { ...target.dots[i], x: dot.x }; });
    go.landFrom = landAlpha;
    started = performance.now() - (jump || still.matches ? 9999 : 0);
    tip.hidden = true;
    if (!running) { running = true; requestAnimationFrame(draw); }
  };
  function draw(now) {
    const passed = now - started, target = scenes[current];
    const whole = Math.min(passed / (LENGTH + SPREAD), 1);
    ctx.clearRect(0, 0, W, H);
    landAlpha = go.landFrom + (target.land - go.landFrom) * whole;
    if (landAlpha > 0.01 && land) { ctx.globalAlpha = landAlpha; ctx.drawImage(land, 0, 0, W, H); }
    const late = Math.max(0, (whole - 0.6) / 0.4);
    if (target.marks) { ctx.globalAlpha = late * 0.55; ctx.fillStyle = "#98a6ff"; for (const m of target.marks) { ctx.beginPath(); ctx.arc(m.x, m.y, target.markSize, 0, 7); ctx.fill(); } }
    for (const dot of dots) {
      const t = ease(Math.min(Math.max((passed - dot.delay * SPREAD) / LENGTH, 0), 1));
      dot.x = dot.fx + (dot.to.x - dot.fx) * t; dot.y = dot.fy + (dot.to.y - dot.fy) * t;
      dot.r = dot.fr + (dot.to.r - dot.fr) * t; dot.a = dot.fa + (dot.to.a - dot.fa) * t;
      if (dot.a < 0.01) continue;
      ctx.globalAlpha = dot.a; ctx.fillStyle = dot.colour;
      ctx.beginPath(); ctx.arc(dot.x, dot.y, Math.max(dot.r, 0), 0, 7); ctx.fill();
      if (target.white) { ctx.globalAlpha = dot.a * whole; ctx.fillStyle = "#fff"; ctx.fill(); }
    }
    ctx.globalAlpha = late;
    for (const label of target.labels) {
      ctx.textAlign = label.align; ctx.fillStyle = label.strong ? "#fff" : "#d5daff";
      ctx.font = `${label.strong ? 600 : 450} ${small ? 12 : 15}px "Instrument Sans", sans-serif`;
      ctx.fillText(label.text, label.x, label.y);
    }
    ctx.globalAlpha = 1;
    if (whole < 1) requestAnimationFrame(draw); else running = false;
  }

  const sections = [...document.querySelectorAll("[data-scene]")];
  const pick = () => {
    let best = sections[0];
    for (const s of sections) if (s.getBoundingClientRect().top < H * 0.55) best = s;
    return best;
  };
  const follow = () => {
    const best = pick();
    sections.forEach((s) => s.classList.toggle("is-on", s === best));
    if (best.dataset.scene !== current) go(best.dataset.scene);
  };
  const size = () => {
    if (innerWidth === W && Math.abs(innerHeight - H) < 120 && W < 821) return; // a phone's address bar moved
    W = innerWidth; H = innerHeight; small = W <= 820;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = W * ratio; canvas.height = H * ratio;
    canvas.style.height = `${H}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    scenes = {};
    if (!land || current) scenes.map = build.map();
    const first = current === null;
    if (first) dots.forEach((dot, i) => { dot.x = W / 2 + Math.cos(i * GOLDEN) * Math.sqrt(i) * W * 0.024; dot.y = H * 0.6 + Math.sin(i * GOLDEN) * Math.sqrt(i) * W * 0.024; });
    current = null;
    const best = pick();
    sections.forEach((s) => s.classList.toggle("is-on", s === best));
    go(best.dataset.scene, !first);
  };

  // Point at a dot to read its row.
  addEventListener("pointermove", (event) => {
    if (running || event.target.closest?.(".sheet")) { tip.hidden = true; return; }
    let best = null, near = 14;
    for (const dot of dots) { if (dot.a < 0.5) continue; const d = Math.hypot(dot.x - event.clientX, dot.y - event.clientY) - dot.r; if (d < near) { near = d; best = dot; } }
    tip.hidden = !best;
    if (!best) return;
    const row = rows[best.i], title = document.createElement("b");
    title.textContent = row[NAME];
    tip.replaceChildren(title, `${D.rockets[row[ROCKET]]} from ${D.sites[row[SITE]][0]}, ${day(row[DATE])}${row[OK] ? "" : ". It failed."}`);
    tip.style.transform = `translate(${Math.min(best.x + 14, W - 280)}px, ${Math.min(best.y + 14, H - 90)}px)`;
  }, { passive: true });
  addEventListener("scroll", () => { tip.hidden = true; follow(); }, { passive: true });
  addEventListener("resize", size);
  size();
  document.fonts?.ready.then(() => { if (!running) go(current, true); });
})();
