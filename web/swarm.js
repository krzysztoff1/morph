// The morph. When a block is rewritten, what it draws comes apart into small marks (the pixels of its charts, its
// bars, its lines of text), the marks circle while the model writes, and then each one flies to its place in the new
// block. A new board starts the same way: one dot per row of the file pours out of the place where it was dropped.
// Nothing here knows about chart types: marks are read from the canvases and the elements that are on the screen, so
// every block type can become every other. The real block is under the marks the whole time, hidden, and it shows
// when they have landed. With "reduce motion" on, none of this runs.
import { colors } from "/assets/theme.js";

export const MAX_MARKS = 2600;
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- reading marks ----------

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const parse = (text) => { const found = String(text).match(/rgba?\(([^)]+)\)/); if (!found) return null; const [r, g, b, a = 1] = found[1].split(/[ ,/]+/).map(Number); return a > 0 ? [r, g, b, a] : null; };

// A pixel counts when it stands out from the card: it has a colour, or it is much lighter or darker.
export const standsOut = (r, g, b, a, ground) => a > 60 && (Math.max(r, g, b) - Math.min(r, g, b) > 28 || Math.abs((r + g + b) / 3 - ground) * (a / 255) > 26);

// Reads one picture (width x height, RGBA) in square cells. A cell with drawn pixels becomes one mark in the middle of
// those pixels, in the colour of the strongest one: their own rectangle when they fill it (a bar), else a square as
// large as they are together.
export const marksIn = (pixels, width, height, cell, ground) => {
  const marks = [];
  for (let top = 0; top < height; top += cell) for (let left = 0; left < width; left += cell) {
    let count = 0, sx = 0, sy = 0, best = -1, at = 0, x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    for (let y = top; y < Math.min(top + cell, height); y += 1) for (let x = left; x < Math.min(left + cell, width); x += 1) {
      const i = (y * width + x) * 4;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3];
      if (!standsOut(r, g, b, a, ground)) continue;
      count += 1; sx += x + 0.5; sy += y + 0.5;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const weight = a * (1 + Math.max(r, g, b) - Math.min(r, g, b));
      if (weight > best) { best = weight; at = i; }
    }
    if (!count) continue;
    const w = x1 - x0 + 1, h = y1 - y0 + 1, full = count >= w * h * 0.8 && Math.min(w, h) > 1, size = Math.max(Math.sqrt(count), 1.6);
    marks.push({ ...(full ? { x: x0 + w / 2, y: y0 + h / 2, w: w + 0.4, h: h + 0.4 } : { x: sx / count, y: sy / count, w: size, h: size }), c: [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3] / 255] });
  }
  return marks;
};

const scratch = () => { const canvas = document.createElement("canvas"); return canvas.getContext("2d", { willReadFrequently: true }); };
let reader = null;

const canvasMarks = (canvas, box, cell, ground) => {
  const rect = canvas.getBoundingClientRect();
  const scale = canvas.offsetWidth ? rect.width / canvas.offsetWidth : 1;
  const width = Math.round(canvas.offsetWidth), height = Math.round(canvas.offsetHeight);
  if (width < 2 || height < 2 || !canvas.width) return [];
  reader ??= scratch();
  reader.canvas.width = width; reader.canvas.height = height;
  reader.drawImage(canvas, 0, 0, width, height);
  const { data } = reader.getImageData(0, 0, width, height);
  return marksIn(data, width, height, cell, ground).map((mark) => ({ ...mark, x: rect.left - box.left + mark.x * scale, y: rect.top - box.top + mark.y * scale }));
};

// Large text (a title, a key number) is drawn again and read like a chart, so its marks keep the shape of the letters.
const glyphMarks = (text, rect, style, size, box, ground) => {
  const width = Math.min(Math.ceil(rect.width), 1600), height = Math.ceil(rect.height);
  if (width < 2 || height < 2) return [];
  reader ??= scratch();
  reader.canvas.width = width; reader.canvas.height = height;
  reader.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  reader.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
  reader.fillStyle = style.color;
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = reader.measureText(text);
  reader.fillText(text, 0, (height - up - down) / 2 + up);
  const { data } = reader.getImageData(0, 0, width, height);
  return marksIn(data, width, height, Math.max(2, Math.round(size / 10)), ground).map((mark) => ({ ...mark, x: rect.left - box.left + mark.x, y: rect.top - box.top + mark.y }));
};

// Lines of text, filled shapes and drawn paths of a block that are not on a canvas.
const elementMarks = (root, box, cell, ground) => {
  const marks = [];
  const fill = (rect, color, height, step) => {
    const left = Math.max(rect.left, box.left), right = Math.min(rect.right, box.right), y = (rect.top + rect.bottom) / 2;
    if (y < box.top || y > box.bottom) return;
    for (let x = left; x < right; x += step) marks.push({ x: x + Math.min(step, right - x) / 2 - box.left, y: y - box.top, w: Math.min(step * 0.72, right - x), h: height, c: color });
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.currentNode; node; node = walker.nextNode()) {
    // What a chart keeps next to its canvas is a tooltip.
    if ((node.nodeType === 3 ? node.parentElement : node)?.closest(".ui-chart__canvas")) continue;
    if (node.nodeType === 3) {
      if (!node.data.trim() || !node.parentElement || node.parentElement.closest("svg")) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const style = getComputedStyle(node.parentElement);
      const color = parse(style.color), size = parseFloat(style.fontSize) || 13;
      const lines = range.getClientRects();
      if (color && size >= 17 && lines.length === 1 && lines[0].top < box.bottom) marks.push(...glyphMarks(node.data.trim(), lines[0], style, size, box, ground).filter((mark) => mark.x < box.width));
      else if (color) for (const rect of lines) fill(rect, color, size * 0.42, Math.max(size * 0.5, 5));
    } else if (node.tagName === "path" && node.getTotalLength) {
      const stroke = parse(getComputedStyle(node).stroke), matrix = node.getScreenCTM();
      const length = stroke && matrix ? node.getTotalLength() : 0;
      for (let step = 0; length && step <= 22; step += 1) { const point = node.getPointAtLength((length * step) / 22).matrixTransform(matrix); marks.push({ x: point.x - box.left, y: point.y - box.top, w: 2.4, h: 2.4, c: stroke }); }
    } else if (node !== root && node.childElementCount === 0) {
      const style = getComputedStyle(node), color = parse(style.backgroundColor), rect = node.getBoundingClientRect();
      if (!color || rect.width < 3 || rect.height < 3) continue;
      const alpha = color[3] * Number(style.opacity || 1);
      if (alpha < 0.05) continue;
      const rows = Math.max(Math.round(rect.height / (cell * 1.6)), 1), tall = rect.height / rows;
      for (let row = 0; row < rows; row += 1) fill({ left: rect.left, right: rect.right, top: rect.top + row * tall, bottom: rect.top + (row + 1) * tall }, [color[0], color[1], color[2], alpha], tall * 0.94, cell * 1.6);
    }
  }
  return marks;
};

const groundOf = () => { const surface = rgb(colors().surface); return (surface[0] + surface[1] + surface[2]) / 3; };

// All marks of a block, in pixels from its top left corner. The cells grow until the count is one that can be drawn.
export const capture = (tile, limit = MAX_MARKS) => {
  const body = tile.querySelector(".tile__body");
  if (!body) return [];
  const box = tile.getBoundingClientRect();
  const ground = groundOf();
  const canvases = [...body.querySelectorAll("canvas")];
  let marks = [];
  for (let cell = 6; cell <= 24; cell += 2) {
    marks = [...canvases.flatMap((canvas) => canvasMarks(canvas, box, cell, ground)), ...elementMarks(body, box, cell, ground)];
    if (marks.length <= limit) return marks;
  }
  return marks.filter((_, index) => index % Math.ceil(marks.length / limit) === 0);
};

// ---------- pairing ----------

// Both sides go left to right, with a little of the height mixed in, so neighbours travel together. The longer side
// decides the count: a mark splits into several, or several join in one.
const along = (list) => list.map((item) => [item.x + item.y * 0.31, item]).sort((a, b) => a[0] - b[0]).map((pair) => pair[1]);
export const pair = (from, to) => {
  const a = along(from), b = along(to), count = Math.max(a.length, b.length);
  if (!a.length || !b.length) return [];
  return Array.from({ length: count }, (_, index) => [a[Math.floor((index * a.length) / count)], b[Math.floor((index * b.length) / count)], a.length < count && index > 0 && Math.floor((index * a.length) / count) === Math.floor(((index - 1) * a.length) / count)]);
};

// ---------- moving ----------

let canvas = null, context = null, frame = 0, before = 0, clock = 0;
const groups = new Map();
const noise = (seed) => { const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return value - Math.floor(value); };

const particle = (x, y, w, h, c, index) => ({
  x, y, vx: 0, vy: 0, w, h, r: c[0], g: c[1], b: c[2], a: c[3], wait: 0, to: null, delay: 0,
  // Its own orbit: how far out, how fast, how large as a dot.
  far: Math.sqrt(0.02 + 0.98 * noise(index + 1)), turn: 0.75 + 0.5 * noise(index + 77), dot: 2 + 2.4 * noise(index + 9) ** 2, angle: noise(index + 5) * Math.PI * 2,
});

// Marks circle in a tilted disc that fills the block; the ones near the middle go round faster.
const circle = (p, box, dt) => {
  p.angle += (dt * 1.5 * p.turn) / (0.35 + p.far);
  const u = Math.cos(p.angle) * p.far, v = Math.sin(p.angle) * p.far;
  p.goalX = box.left + box.width / 2 + (u * 0.98 - v * 0.17) * Math.min(box.width * 0.43, box.height * 0.72);
  p.goalY = box.top + box.height / 2 + (u * 0.2 + v * 0.98) * box.height * 0.38;
};
const spring = (p, k, damping, dt) => {
  const drag = 2 * Math.sqrt(k) * damping;
  p.vx += ((p.goalX - p.x) * k - p.vx * drag) * dt; p.vy += ((p.goalY - p.y) * k - p.vy * drag) * dt;
  p.x += p.vx * dt; p.y += p.vy * dt;
};
const near = (value, goal, rate, dt) => value + (goal - value) * (1 - Math.exp(-rate * dt));

const LAND = 1.1;
const step = (group, dt) => {
  group.age += dt;
  const box = group.tile.getBoundingClientRect();
  if (group.state === "form") follow(group, box);
  for (const p of group.parts) {
    if (group.state === "loose") {
      if (group.age < p.wait) { if (p.covered && group.age < 0.22) { p.a = 0; continue; } p.x = box.left + p.home.x; p.y = box.top + p.home.y; p.a = near(p.a, p.home.c[3], 7, dt); continue; }
      const since = group.age - p.wait;
      circle(p, box, dt);
      spring(p, 5 + 26 * Math.min(since / 0.9, 1), 0.72, dt);
      p.w = near(p.w, p.dot, 7, dt); p.h = near(p.h, p.dot, 7, dt); p.a = near(p.a, Math.max(p.a, 0.82), 4, dt);
    } else if (group.state === "form") {
      if (group.age < p.delay) { circle(p, box, dt); spring(p, 24, 0.72, dt); continue; }
      const to = p.to;
      p.goalX = box.left + to.x; p.goalY = box.top + to.y;
      const since = group.age - p.delay;
      spring(p, 40 + 170 * Math.min(since / 0.45, 1), 0.8, dt);
      const rate = 3 + 11 * Math.min(since / 0.5, 1);
      p.w = near(p.w, to.w, rate, dt); p.h = near(p.h, to.h, rate, dt);
      p.r = near(p.r, to.c[0], rate * 0.8, dt); p.g = near(p.g, to.c[1], rate * 0.8, dt); p.b = near(p.b, to.c[2], rate * 0.8, dt); p.a = near(p.a, to.c[3], rate * 0.8, dt);
    } else {
      p.goalX = group.at ? group.at.x : box.left + box.width / 2; p.goalY = group.at ? group.at.y : box.top + box.height / 2;
      spring(p, group.at ? 150 * (0.5 + p.turn * 0.6) : 30, 1, dt); p.w = near(p.w, 0, 6, dt); p.h = near(p.h, 0, 6, dt);
    }
  }
  // The block shows as soon as its marks have landed, not at a set time.
  if (group.state === "form" && !group.shown && group.age > 0.5) {
    let away = 0;
    for (const p of group.parts) if (group.age < p.delay || Math.abs(p.x - box.left - p.to.x) + Math.abs(p.y - box.top - p.to.y) > 2.5) away += 1;
    if (away <= group.parts.length * 0.03 || group.age > group.last + LAND) show(group);
  }
  if (group.shown) group.fade = Math.max(0, group.fade - dt / 0.3);
  if (group.state === "gone") group.fade = Math.max(0, group.fade - dt / 0.5);
};

// The block can move or change its size while its marks land (the board makes room for another block). Then its marks
// are read again, and each particle turns to the new place of the same mark.
const follow = (group, box) => {
  if (Math.abs(box.width - group.box.width) < 1.5 && Math.abs(box.height - group.box.height) < 1.5) return;
  if (group.age - group.read < 0.12) return;
  group.read = group.age; group.box = { width: box.width, height: box.height };
  const marks = along(capture(group.tile));
  if (!marks.length) return;
  group.parts.forEach((p, index) => { p.to = marks[Math.floor((index * marks.length) / group.parts.length)]; });
  group.last = Math.max(group.last, group.age - LAND * 0.45);
};

const show = (group) => {
  group.shown = true;
  group.tile.dataset.swarm = "done";
};

const draw = () => {
  const ratio = window.devicePixelRatio || 1, width = window.innerWidth, height = window.innerHeight;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  for (const group of groups.values()) for (const p of group.parts) {
    const alpha = p.a * group.fade;
    if (alpha < 0.01 || p.w < 0.2) continue;
    context.globalAlpha = Math.min(alpha, 1);
    context.fillStyle = `rgb(${p.r | 0},${p.g | 0},${p.b | 0})`;
    // A dot while it travels, a square corner once it fills a cell of the chart.
    const speed = Math.min(Math.hypot(p.vx, p.vy) / 90, 1), round = Math.min(p.w, p.h) * 0.5 * (group.state === "form" ? speed : 1);
    if (round < 0.5 || (group.state === "loose" && group.age < p.wait)) context.fillRect(p.x - p.w / 2, p.y - p.h / 2, p.w, p.h);
    else { context.beginPath(); context.roundRect(p.x - p.w / 2, p.y - p.h / 2, p.w, p.h, round); context.fill(); }
  }
  context.globalAlpha = 1;
};

const tick = (now) => {
  const dt = Math.min((now - before) / 1000 || 1 / 60, 0.1);
  before = now; clock += dt;
  const steps = Math.ceil(dt / (1 / 90));
  for (const [key, group] of groups) {
    if (!group.tile.isConnected && group.state !== "gone") { groups.delete(key); continue; }
    for (let index = 0; index < steps; index += 1) step(group, dt / steps);
    if (group.fade <= 0) groups.delete(key);
  }
  draw();
  if (groups.size) frame = requestAnimationFrame(tick);
  else { frame = 0; canvas.remove(); canvas = null; }
};
const wake = () => {
  if (!canvas) {
    canvas = document.createElement("canvas"); canvas.className = "swarm"; canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas); context = canvas.getContext("2d");
  }
  if (!frame) { before = performance.now(); frame = requestAnimationFrame(tick); }
};

// ---------- what the page calls ----------

const POUR = "\u0000pour";
const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
// Two frames, so the block has drawn itself; longer (at most a second) for one that still loads a part of its picture.
const drawn = async (tile) => { await next(); await next(); for (let wait = 0; wait < 60 && tile?.querySelector("[data-loading]"); wait += 1) await next(); if (tile?.querySelector(".globe")) await next(); };

// The block comes apart, from the given point outwards.
export const loosen = (tile, from = null) => {
  if (reduced() || !tile) return false;
  const name = tile.dataset.cell, box = tile.getBoundingClientRect();
  const marks = capture(tile, 1800);
  // Under the "/" field the block is dimmed: its marks start from there, not brighter.
  const shade = Number(getComputedStyle(tile.querySelector(".ui-card__body, .ui-statgrid") || tile).opacity) || 1;
  if (!marks.length) return false;
  const start = from ? { x: from.x - box.left, y: from.y - box.top } : { x: box.width / 2, y: box.height / 2 };
  const reach = Math.hypot(box.width, box.height);
  const parts = marks.map((mark, index) => {
    const p = particle(box.left + mark.x, box.top + mark.y, mark.w, mark.h, [mark.c[0], mark.c[1], mark.c[2], mark.c[3] * shade], index);
    p.home = mark; p.wait = (Math.hypot(mark.x - start.x, mark.y - start.y) / reach) * 0.42 + noise(index + 31) * 0.05;
    // Nothing is drawn over the words of the field while it closes.
    p.covered = Boolean(from?.w) && Math.abs(p.x - from.x) < from.w / 2 && Math.abs(p.y - from.y) < from.h / 2;
    if (p.covered) { p.a = 0; p.wait = Math.max(p.wait, 0.24); }
    // It joins the disc on the side where it already is.
    p.angle = Math.atan2((mark.y - box.height / 2) / box.height, (mark.x - box.width / 2) / box.width);
    return p;
  });
  groups.set(name, { tile, state: "loose", age: 0, parts, fade: 1 });
  tile.dataset.swarm = "loose";
  wake();
  // At once, not in the next frame: the block is hidden from here on.
  draw();
  return true;
};

const formFrom = (tile, sources) => {
  const box = tile.getBoundingClientRect();
  const pairs = pair(sources.map((p) => ({ x: p.x, y: p.y, p })), capture(tile));
  if (!pairs.length) { tile.dataset.swarm = "done"; return null; }
  const parts = pairs.map(([source, to, split], index) => {
    const p = split ? { ...source.p, vx: source.p.vx + (noise(index) - 0.5) * 60, vy: source.p.vy + (noise(index + 3) - 0.5) * 60 } : source.p;
    p.to = to; p.delay = (to.x / Math.max(box.width, 1)) * 0.3 + noise(index + 13) * 0.1;
    return p;
  });
  return { tile, state: "form", age: 0, read: 0, last: 0.4, box: { width: box.width, height: box.height }, parts, fade: 1, shown: false };
};

// The loose marks of a block fly to where the block now draws. Two frames later, so the new block has drawn itself.
export const form = async (tile) => {
  const name = tile?.dataset.cell, group = groups.get(name);
  if (!group || group.state !== "loose") return;
  group.landing = true; tile.dataset.swarm = "form";
  await drawn(tile);
  if (groups.get(name) !== group) return;
  const formed = tile.isConnected ? formFrom(tile, group.parts) : null;
  if (formed) groups.set(name, formed); else groups.delete(name);
};
export const isLoose = (name) => groups.get(name)?.state === "loose" && !groups.get(name).landing;

// The words of the start page fall into the place where the file was dropped.
export const sink = (page, at) => {
  if (reduced() || !page || !at) return;
  const box = page.getBoundingClientRect(), stays = page.parentElement?.closest(".main") || document.body;
  const parts = elementMarks(page, box, 6, groundOf()).slice(0, 1600).map((mark, index) => particle(box.left + mark.x, box.top + mark.y, mark.w, mark.h, mark.c, index));
  groups.set("\u0000sink", { tile: stays, state: "gone", age: 0, parts, fade: 1, at });
  wake(); draw();
};

// A new board: one dot per row (at most 1,400) pours out of the drop point into the empty board.
export const pour = (board, from, rows) => {
  if (reduced() || !board) return false;
  const tone = colors(), inks = [tone.palette[0], tone.palette[0], tone.palette[0], tone.palette[2], tone.palette[3], tone.palette[1], tone.ink2].map(rgb);
  const parts = Array.from({ length: Math.min(Math.max(rows, 120), 1400) }, (_, index) => {
    const [r, g, b] = inks[Math.floor(noise(index + 41) * inks.length)], way = noise(index + 2) * Math.PI * 2, push = 200 + 900 * noise(index + 3);
    const p = particle(from.x, from.y, 1, 1, [r, g, b, 0.95], index);
    p.angle = way; p.vx = Math.cos(way) * push; p.vy = Math.sin(way) * push; p.home = { x: 0, y: 0 }; p.dot = 3 + 5 * noise(index + 9) ** 2;
    return p;
  });
  document.documentElement.dataset.pouring = "";
  groups.set(POUR, { tile: board, state: "loose", age: 0, parts, fade: 1 });
  wake();
  return true;
};
export const isPouring = () => groups.get(POUR)?.state === "loose";

// A block of the new board is written: some of the dots become it.
export const fill = async (tile, share = 0.16) => {
  if (!isPouring() || !tile || tile.dataset.swarm) return;
  tile.dataset.swarm = "form";
  await drawn(tile);
  const pool = groups.get(POUR);
  if (!pool || !tile.isConnected) { tile.dataset.swarm = "done"; return; }
  const some = pool.parts.filter((_, index) => noise(index + clock * 100) < share);
  const formed = formFrom(tile, (some.length > 20 ? some : pool.parts).map((p) => ({ ...p })));
  if (formed) groups.set(tile.dataset.cell, formed);
  if (some.length < pool.parts.length - 60) { const used = new Set(some); pool.parts = pool.parts.filter((p) => !used.has(p)); }
};
// The board is complete: the dots that are left go out.
export const poured = () => {
  delete document.documentElement.dataset.pouring;
  const pool = groups.get(POUR);
  if (pool) pool.state = "gone";
};
