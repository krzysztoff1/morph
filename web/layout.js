// The layout of a board, as pure functions (no Vue, so the tests can run them).
//
// A board reads like an analyst's report. The top section fills exactly one screen: the key numbers,
// one or two central charts that answer the board's question, and a few supporting views. Below it,
// a detail section that scrolls holds the blocks a person reads only after the top screen: full
// tables, breakdowns per entity, secondary analysis.
//
// The top section is a bento: each block has a weight (how much area it gets) and a preferred shape,
// and a treemap-style split turns order and weights into slots. The detail section is a grid of rows,
// each half a screen tall, with one full-width block or two half-width blocks per row.
//
// Units: the top section is COLUMNS by ROWS grid units. The detail section continues below it in the
// same units, so a slot with r >= ROWS sits below the fold.

export const COLUMNS = 60;
export const ROWS = 24;
const MIN_W = 12;
const MIN_H = 7;
export const GAP = 12;
// The smallest size in pixels at which a block can still be read.
const READABLE = { block: [280, 160], stats: [210, 84] };
// Area weight and the width-to-height shape each size asks for. The hero weight is a floor: the real
// weight comes from the share of the screen that a hero takes (see HERO_SHARE).
export const SIZES = { hero: [6, 1.7], wide: [3, 2.6], tall: [3, 0.85], normal: [2.4, 1.5], small: [1.4, 1.4], strip: [1.3, 3.6], banner: [2, 6], column: [3, 0.45], detail: [1, 1.6], detail_full: [1, 3.2] };
export const DETAIL = new Set(["detail", "detail_full"]);
// The share of the top section that each hero takes: one hero about a third, two heroes about a quarter
// each (half of the screen together), more heroes share less.
const HERO_SHARE = (count) => (count === 1 ? 1 / 3 : count === 2 ? 1 / 4 : 1 / (count + 2));
// A detail row is about half a screen tall.
const DETAIL_ROWS = ROWS / 2;

const isBand = (item) => item.size === "banner" || item.size === "column";

// Heroes get the weight that gives them their share of the area that the tiling splits (bands take
// their own strip first). With few blocks the floor wins, so a hero is never smaller than its neighbours.
const weighHeroes = (items) => {
  const heroes = items.filter((item) => item.size === "hero");
  if (!heroes.length) return items;
  const share = HERO_SHARE(heroes.length);
  const others = items.filter((item) => item.size !== "hero" && !isBand(item)).reduce((sum, item) => sum + item.weight, 0);
  const base = Math.max(SIZES.hero[0], (share * others) / Math.max(1 - share * heroes.length, 0.2));
  return items.map((item) => (item.size === "hero" ? { ...item, base, weight: base * item.scale } : item));
};

// Splits a rectangle of grid units between the blocks, in order. Each split puts about half of the
// weight on each side (the balanced cut, or one block more or less on either side), across or down. Every
// choice is tiled to the end and scored: a block far from the shape it asks for costs a little, a block
// below a readable size costs a lot. The cheapest tiling wins, so a crowded row never squeezes one block.
const leafCost = (item, box, unit) => {
  const width = box.w * unit.w - GAP;
  const height = box.h * unit.h - GAP;
  const [minW, minH] = item.stats ? READABLE.stats : READABLE.block;
  const cramped = (width < minW ? (minW - width) / minW : 0) + (height < minH ? (minH - height) / minH : 0);
  return Math.abs(Math.log(width / Math.max(height, 1) / item.shape)) * item.weight + cramped * 1000;
};
const solve = (items, rect, unit) => {
  if (items.length === 1) return { cost: leafCost(items[0], rect, unit), slots: [[items[0].name, rect]] };
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let balanced = 1;
  let best = Infinity;
  for (let index = 1, running = 0; index < items.length; index += 1) {
    running += items[index - 1].weight;
    if (Math.abs(running - total / 2) < best) { best = Math.abs(running - total / 2); balanced = index; }
  }
  let winner = null;
  for (const cut of new Set([balanced, balanced - 1, balanced + 1])) {
    if (cut < 1 || cut >= items.length) continue;
    const groups = [items.slice(0, cut), items.slice(cut)];
    const share = groups[0].reduce((sum, item) => sum + item.weight, 0) / total;
    const options = [];
    if (rect.w >= MIN_W * 2) {
      const w = Math.min(Math.max(Math.round(rect.w * share), MIN_W), rect.w - MIN_W);
      options.push([{ ...rect, w }, { ...rect, c: rect.c + w, w: rect.w - w }]);
    }
    if (rect.h >= MIN_H * 2) {
      const hgt = Math.min(Math.max(Math.round(rect.h * share), MIN_H), rect.h - MIN_H);
      options.push([{ ...rect, h: hgt }, { ...rect, r: rect.r + hgt, h: rect.h - hgt }]);
    }
    if (!options.length) options.push([{ ...rect, w: Math.ceil(rect.w / 2) }, { ...rect, c: rect.c + Math.ceil(rect.w / 2), w: Math.floor(rect.w / 2) }]);
    // A cut away from the balance costs a little, so it wins only when it reads better.
    const skew = cut === balanced ? 0 : 0.15 * total;
    for (const boxes of options) {
      const first = solve(groups[0], boxes[0], unit);
      const second = solve(groups[1], boxes[1], unit);
      const cost = first.cost + second.cost + skew;
      if (!winner || cost < winner.cost) winner = { cost, slots: [...first.slots, ...second.slots] };
    }
  }
  return winner;
};
const tile = (items, rect, unit, out) => { for (const [name, box] of solve(items, rect, unit).slots) out.set(name, box); };

// One screen: a banner takes a full-width band and a column a full-height band, at the side that its
// place in the order points to. The other blocks tile what is left.
const compose = (items, unit) => {
  const out = new Map();
  let rect = { c: 0, r: 0, w: COLUMNS, h: ROWS };
  const rest = [];
  items.forEach((item, index) => {
    const early = index < items.length / 2;
    const scaleBy = Math.sqrt(item.weight / SIZES[item.size][0]);
    if (item.size === "banner" && items.length > 2 && rect.h >= MIN_H * 3) {
      const hgt = Math.min(Math.max(Math.round((item.stats ? (item.stats <= 6 ? 4 : item.stats <= 12 ? 6 : 8) : 7) * scaleBy), 3), rect.h - MIN_H * 2);
      out.set(item.name, early ? { ...rect, h: hgt } : { ...rect, r: rect.r + rect.h - hgt, h: hgt });
      rect = early ? { ...rect, r: rect.r + hgt, h: rect.h - hgt } : { ...rect, h: rect.h - hgt };
    } else if (item.size === "column" && items.length > 2 && rect.w >= MIN_W * 3) {
      const w = Math.min(Math.max(Math.round(15 * scaleBy), 11), rect.w - MIN_W * 2);
      out.set(item.name, early ? { ...rect, w } : { ...rect, c: rect.c + rect.w - w, w });
      rect = early ? { ...rect, c: rect.c + w, w: rect.w - w } : { ...rect, w: rect.w - w };
    } else rest.push(item);
  });
  if (rest.length) tile(rest, rect, unit, out);
  return out;
};

const readable = (items, slots, unit) => items.every((item) => {
  const slot = slots.get(item.name);
  const [w, hgt] = item.stats ? READABLE.stats : READABLE.block;
  return slot.w * unit.w - GAP >= w && slot.h * unit.h - GAP >= hgt;
});

// The top screen with the sizes as given; when the person's own sizes squeeze a block below a readable
// size, those sizes are softened step by step. Null when the blocks do not fit at any strength.
const fitTop = (items, unit) => {
  for (const strength of [1, 0.7, 0.4, 0]) {
    const eased = weighHeroes(strength === 1 ? items : items.map((item) => ({ ...item, scale: item.scale ** strength, weight: item.base * item.scale ** strength })));
    const slots = compose(eased, unit);
    if (items.length < 2 || readable(eased, slots, unit)) return slots;
  }
  return null;
};

// Rows of equal cells, the key numbers first: the last resort on a very small screen.
const gridPack = (items, unit) => {
  const sorted = [...items.filter((item) => item.stats), ...items.filter((item) => !item.stats)];
  let best = null;
  for (let rows = 1; rows <= 6; rows += 1) {
    const columns = Math.ceil(sorted.length / rows);
    const w = (COLUMNS / columns) * unit.w - GAP;
    const hgt = (ROWS / rows) * unit.h - GAP;
    if (w < READABLE.block[0] || hgt < READABLE.block[1]) continue;
    const distance = Math.abs(Math.log(w / hgt / 1.5));
    if (!best || distance < best.distance) best = { rows, distance };
  }
  if (!best) return null;
  const slots = new Map();
  let index = 0;
  for (let row = 0; row < best.rows; row += 1) {
    const inRow = Math.floor(sorted.length / best.rows) + (row < sorted.length % best.rows ? 1 : 0);
    const top = Math.round((row * ROWS) / best.rows);
    const bottom = Math.round(((row + 1) * ROWS) / best.rows);
    for (let column = 0; column < inRow; column += 1, index += 1) {
      const left = Math.round((column * COLUMNS) / inRow);
      slots.set(sorted[index].name, { c: left, r: top, w: Math.round(((column + 1) * COLUMNS) / inRow) - left, h: bottom - top });
    }
  }
  return slots;
};

// The block that leaves the top screen first when the top does not fit: the last supporting block.
// The key numbers and the heroes stay as long as anything else can go.
const leastImportant = (items) => {
  for (let index = items.length - 1; index >= 0; index -= 1) if (items[index].size !== "hero" && !items[index].stats) return index;
  for (let index = items.length - 1; index >= 0; index -= 1) if (!items[index].stats) return index;
  return -1;
};

// Detail rows below the top screen: a full-width block takes a row; half-width blocks go in pairs, and
// a half-width block with no partner takes the full row, so no row is left half empty.
const packDetail = (items, start) => {
  const slots = new Map();
  let r = start;
  for (let index = 0; index < items.length;) {
    const item = items[index];
    const next = items[index + 1];
    if (item.size !== "detail_full" && next && next.size !== "detail_full") {
      slots.set(item.name, { c: 0, r, w: COLUMNS / 2, h: DETAIL_ROWS });
      slots.set(next.name, { c: COLUMNS / 2, r, w: COLUMNS / 2, h: DETAIL_ROWS });
      index += 2;
    } else {
      slots.set(item.name, { c: 0, r, w: COLUMNS, h: DETAIL_ROWS });
      index += 1;
    }
    r += DETAIL_ROWS;
  }
  return { slots, end: r };
};

// A block is far from its new place when the two share less than a third of the smaller one.
export const farFrom = (a, b) => {
  const shared = Math.max(0, Math.min(a.c + a.w, b.c + b.w) - Math.max(a.c, b.c)) * Math.max(0, Math.min(a.r + a.h, b.r + b.h) - Math.max(a.r, b.r));
  return shared < Math.min(a.w * a.h, b.w * b.h) / 3;
};

// While a first board is being written nobody knows its final layout: the model gives the order and the sizes last.
// Each block takes a place that the empty board already showed, in the order of arrival, and keeps it, so nothing on
// the screen moves until the board is complete. The key numbers have a place of their own, the first other block
// takes the large one, and blocks that find no free place wait below the top screen.
export const PLACES = [{ c: 0, r: 0, w: 35, h: 16 }, { c: 35, r: 0, w: 25, h: 6, stats: true }, { c: 35, r: 6, w: 25, h: 10 }, { c: 0, r: 16, w: 20, h: 8 }, { c: 20, r: 16, w: 20, h: 8 }, { c: 40, r: 16, w: 20, h: 8 }];
export const draft = (items, { divider = 0 } = {}) => {
  const free = [...PLACES];
  const slots = new Map();
  const below = [];
  for (const item of items) {
    const at = free.findIndex((place) => Boolean(place.stats) === Boolean(item.stats));
    if (at < 0) { below.push({ name: item.name, size: "detail" }); continue; }
    const { c, r, w, h } = free.splice(at, 1)[0];
    slots.set(item.name, { c, r, w, h, section: "top" });
  }
  const open = free.map(({ c, r, w, h }) => ({ c, r, w, h }));
  if (!below.length) return { slots, detail: null, open };
  const start = ROWS + divider;
  // Below the top every block is half as wide as the screen, also the last one: it would shrink when a partner comes.
  below.forEach((item, index) => slots.set(item.name, { c: (index % 2) * (COLUMNS / 2), r: start + Math.floor(index / 2) * DETAIL_ROWS, w: COLUMNS / 2, h: DETAIL_ROWS, section: "detail" }));
  return { slots, detail: { start, end: start + Math.ceil(below.length / 2) * DETAIL_ROWS }, open };
};

// items: [{ name, size, stats, base, scale, weight, shape }] in reading order; unit: pixels per grid unit.
// Returns the slot of each block ({ c, r, w, h, section: "top" | "detail" }), and where the detail
// section starts and ends in grid rows (detail is null when the board has no detail section).
export const arrange = (items, unit, { divider = 0 } = {}) => {
  let top = items.filter((item) => !DETAIL.has(item.size));
  const declared = items.filter((item) => DETAIL.has(item.size));
  const overflow = [];
  // A board with only detail blocks still has a top screen.
  if (!top.length && declared.length) top = [{ ...declared.shift(), size: "normal", shape: SIZES.normal[1] }];
  let slots = fitTop(top, unit);
  // The top does not fit: the least important block goes to the detail section, so the hierarchy of the
  // top screen stays intact instead of every block shrinking to the same small tile.
  while (!slots && top.length > 2) {
    const index = leastImportant(top);
    if (index < 0) break;
    overflow.unshift({ ...top[index], size: "detail" });
    top = top.filter((_, at) => at !== index);
    slots = fitTop(top, unit);
  }
  // A very small screen: equal tiles, then a plain grid, then the tiling as it is.
  if (!slots) {
    const equal = top.map((item) => ({ ...item, weight: item.stats ? 1 : 1.25, size: isBand(item) ? (item.stats ? "strip" : "normal") : item.size, shape: isBand(item) ? SIZES[item.stats ? "strip" : "normal"][1] : item.shape }));
    const packed = compose(equal, unit);
    slots = readable(equal, packed, unit) ? packed : gridPack(top, unit) || packed;
  }
  const out = new Map([...slots].map(([name, slot]) => [name, { ...slot, section: "top" }]));
  const below = [...overflow, ...declared];
  if (!below.length) return { slots: out, detail: null };
  const start = ROWS + divider;
  const packed = packDetail(below, start);
  for (const [name, slot] of packed.slots) out.set(name, { ...slot, section: "detail" });
  return { slots: out, detail: { start, end: packed.end } };
};
