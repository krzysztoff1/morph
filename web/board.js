// The board reads like an analyst's report. The top section is a bento that fills one screen exactly:
// the key numbers, one or two central charts and a few supporting views. Below it, a detail section that
// scrolls holds the tables and breakdowns read after the top (layout.js does the arithmetic). At the end
// of a generation the model looks at the whole board and gives the order and the sizes (<Compose>); the
// person can swap two blocks by dragging (also between the top and the detail section) and resize a
// block by its edges. A block never gets smaller than a readable size: when the top does not fit, its
// least important blocks move to the detail section. Blocks are placed by position and size, so a change
// of slot animates, and moving a block never remounts it: a chart or a replay inside keeps running.
// On a small screen the board is a stack instead: one column in the same order, which scrolls. Each block
// gets a height that suits what it draws, and the same elements move from bento to stack, so nothing remounts.
import { h, defineComponent, reactive, ref, shallowRef, computed, watch, nextTick, onMounted, onBeforeUnmount, TransitionGroup } from "/vendor/vue.js";
import { renderChildren } from "/assets/render.js";
import { arrange, draft, farFrom, COLUMNS, ROWS, SIZES, DETAIL } from "/assets/layout.js";

const SHELL = new Set(["Board", "Selection", "Suggestions", "Actions", "Compose"]);

export const find = (node, type) => {
  if (!node || typeof node !== "object") return null;
  if (node.t === type) return node;
  for (const child of node.c || []) { const found = find(child, type); if (found) return found; }
  return null;
};
const count = (node, type) => (!node || typeof node !== "object" ? 0 : (node.t === type ? 1 : 0) + (node.c || []).reduce((sum, child) => sum + count(child, type), 0));
// A cell is a block when it draws something. Cells that only feed the shell stay off the grid.
const draws = (node) => (typeof node === "string" ? node.trim() !== "" : !SHELL.has(node.t) && (node.t !== "Cell" || (node.c || []).some(draws)));
export const blocksOf = (tree) => tree.filter((node) => typeof node === "object" && node.t === "Cell" && draws(node));

// What a block draws decides its height in the stack: a chart needs a set height, a list or text takes its own.
const VISUAL = ["BarChart", "LineChart", "AreaChart", "Donut", "Heatmap", "Histogram", "Calendar", "Treemap", "Sankey", "Funnel", "Scatter", "Ring"];
const stackKind = (cell) => {
  if (isHero(cell)) return "hero";
  if (isStats(cell)) return "stats";
  if (find(cell, "Donut")) return "donut";
  return VISUAL.some((type) => find(cell, type)) ? "visual" : "flow";
};
// Heights are in small-viewport units (svh), so the browser's bar sliding in and out never moves the blocks.
const STACK_HEIGHT = { hero: "clamp(340px, 68svh, 620px)", visual: "clamp(280px, 48svh, 440px)", donut: "clamp(320px, 56svh, 480px)", flow: "75svh" };
const STAT_ROW = 84;
const stackStyle = (cell, width, scaleBy) => {
  const kind = stackKind(cell);
  const factor = Math.min(Math.max(Math.sqrt(scaleBy), 0.6), 1.8);
  if (kind === "stats") {
    const stats = count(cell, "Stat");
    const columns = Math.min(stats, width >= 560 ? 3 : 2);
    return { kind, style: { height: `${Math.round(Math.ceil(stats / Math.max(columns, 1)) * STAT_ROW * factor)}px` } };
  }
  if (kind === "flow") return { kind, style: { "--stack-max": `calc(${STACK_HEIGHT.flow} * ${factor})` } };
  return { kind, style: { height: `calc(${STACK_HEIGHT[kind]} * ${factor})` } };
};

const isHero = (cell) => Boolean(find(cell, "RaceReplay") || find(cell, "TrackMap") || find(cell, "Globe") || find(cell, "Map"));
const isStats = (cell) => Boolean(find(cell, "Stat") || find(cell, "StatGrid")) && !find(cell, "Card") && !find(cell, "BarChart") && !find(cell, "LineChart");
// Without a composition from the model, the host guesses a size from what the block holds.
const guess = (cell, first) => {
  if (isHero(cell)) return "hero";
  if (isStats(cell)) return count(cell, "Stat") > 8 ? "normal" : count(cell, "Stat") > 4 ? "small" : "strip";
  if (find(cell, "Timeline") || find(cell, "LineChart") || find(cell, "Heatmap")) return first ? "hero" : "wide";
  if (find(cell, "TableView")) return "tall";
  return first ? "hero" : "normal";
};

// Order: the person's own order first, then the model's composition, then a default with the main visual first.
export const ordered = (cells, layout, compose) => {
  const wanted = layout?.order?.length ? layout.order : Array.isArray(compose?.order) ? compose.order.map(String) : null;
  if (!wanted) {
    const hero = cells.find(isHero) || cells.find((cell) => !isStats(cell));
    const stats = cells.find(isStats);
    return [hero, stats, ...cells.filter((cell) => cell !== hero && cell !== stats)].filter(Boolean);
  }
  const rank = new Map(wanted.map((name, index) => [name, index]));
  let last = -1;
  return cells.map((cell, index) => {
    const known = rank.get(cell.p.name);
    last = known ?? last + 0.001;
    return { cell, key: known ?? last, index };
  }).sort((a, b) => a.key - b.key || a.index - b.index).map((item) => item.cell);
};

// The board's title and its one-sentence finding, above the blocks. The top section fills what is left of the screen.
export const BoardHead = (title, note, after = null) => (title || note || after ? h("header", { class: "report__head" }, [
  title ? h("h1", { class: "report__title" }, title) : null,
  note ? h("p", { class: "report__note", key: note }, note) : null,
  after,
]) : null);

export const Board = defineComponent({
  name: "MorphBoard",
  props: { cells: { type: Array, required: true }, layout: { type: Object, default: () => ({}) }, compose: { type: Object, default: null }, ctx: { type: Object, required: true }, editable: Boolean, flash: Boolean, writing: Boolean, chrome: { type: Function, default: null }, zoomed: { type: String, default: null }, zoom: { type: Function, default: null }, stack: Boolean },
  emits: ["layout"],
  setup(props, { emit }) {
    const drag = reactive({ name: null, x: 0, y: 0, resizing: null });
    const size = ref({ width: 1560, height: 860 });
    let root = null;
    let grab = null;
    let observer = null;
    const elementOf = (name) => root?.querySelector(`.tile[data-cell="${CSS.escape(name)}"]`);
    const list = computed(() => ordered(props.cells, props.layout, props.compose));
    // The size of a block: the person's own choice (a block dragged into or out of the detail section),
    // then the model's composition, then a guess from what the block draws.
    const sizeOf = (cell, index) => {
      const hint = String(props.layout?.size?.[cell.p.name] ?? props.compose?.size?.[cell.p.name] ?? "");
      return SIZES[hint] ? hint : guess(cell, index === 0);
    };
    const plan = computed(() => {
      const items = list.value.map((cell, index) => {
        const kind = sizeOf(cell, index);
        const [weight, shape] = SIZES[kind];
        const scaleBy = Number(props.layout?.weight?.[cell.p.name]) || 1;
        return { name: cell.p.name, size: kind, stats: isStats(cell) ? count(cell, "Stat") : 0, base: weight, scale: scaleBy, weight: weight * scaleBy, shape };
      });
      if (props.writing) return draft(props.cells.map((cell) => ({ name: cell.p.name, stats: isStats(cell) ? count(cell, "Stat") : 0 })), { divider: 44 / Math.max(size.value.height / ROWS, 1) });
      const unit = { w: size.value.width / COLUMNS, h: size.value.height / ROWS };
      // The label between the top screen and the detail section takes about 44 pixels.
      return arrange(items, unit, { divider: 44 / Math.max(unit.h, 1) });
    });
    // What is on the screen. When blocks come, go or get their final order, a block with a new home far away does not fly
    // over the others: it fades out, and comes back in its new place while the near ones slide to theirs.
    const shown = shallowRef(null);
    const hops = ref(new Set());
    const leaving = ref(false);
    // On a finished board a new block waits until the others have made room for it.
    const room = ref(false);
    const LEAVE = 110, ARRIVE = 760;
    let timer = 0;
    let roomTimer = 0;
    let shape = "";
    const settle = () => {
      leaving.value = false;
      shown.value = plan.value;
      timer = setTimeout(() => { timer = 0; hops.value = new Set(); }, ARRIVE);
    };
    const arrangeTo = (next) => {
      const before = shape;
      shape = JSON.stringify([props.writing, props.cells.map((cell) => cell.p.name), props.compose]);
      if (shape !== before && before && !props.writing && shown.value?.slots.size) { room.value = true; clearTimeout(roomTimer); roomTimer = setTimeout(() => { room.value = false; }, 1200); }
      if (leaving.value) return;
      // A drag, a resized block or a resized window follows the hand at once.
      const calm = props.stack || !shown.value || shape === before || drag.name || drag.resizing || props.zoomed || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const far = calm ? [] : [...next.slots].filter(([name, slot]) => shown.value.slots.has(name) && farFrom(shown.value.slots.get(name), slot) && !elementOf(name)?.dataset.swarm?.match(/loose|form/)).map(([name]) => name);
      if (!far.length) { shown.value = next; return; }
      clearTimeout(timer);
      hops.value = new Set(far);
      leaving.value = true;
      timer = setTimeout(settle, LEAVE);
    };
    // The end of a first board and the order that its author gives arrive one after the other. The blocks move once, for both.
    let wrote = props.writing;
    let ending = 0;
    watch(plan, (next) => {
      if (wrote && !props.writing && shown.value) { wrote = false; ending = setTimeout(() => { ending = 0; arrangeTo(plan.value); }, 90); return; }
      wrote = props.writing;
      if (!ending) arrangeTo(next);
    }, { immediate: true });
    onMounted(() => {
      observer = new ResizeObserver(([entry]) => { size.value = { width: entry.contentRect.width, height: entry.contentRect.height }; });
      if (root) observer.observe(root);
    });
    onBeforeUnmount(() => { observer?.disconnect(); clearTimeout(timer); clearTimeout(roomTimer); clearTimeout(ending); });
    const scrollTo = (name) => nextTick(() => elementOf(name)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    // The view follows the block that the model is writing, when that block is below the fold. A first board stays at its top.
    watch(() => props.cells.find((cell) => cell.p.live === 2)?.p.name, (name) => { if (name && !props.writing) scrollTo(name); });
    // A zoomed block takes the board's own box, which is the top screen: scroll up to it.
    watch(() => props.zoomed, (name) => { if (name && !props.stack) root?.closest(".page__scroll")?.scrollTo({ top: 0, behavior: "smooth" }); });

    const commit = (patch) => emit("layout", { order: list.value.map((cell) => cell.p.name), weight: { ...(props.layout.weight || {}) }, ...(props.layout.size ? { size: { ...props.layout.size } } : {}), ...patch });
    // Larger or smaller: the block's weight changes and the whole board is tiled again.
    const scale = (name, factor) => {
      const current = Number(props.layout?.weight?.[name]) || 1;
      commit({ weight: { ...(props.layout.weight || {}), [name]: Math.min(Math.max(current * factor, 0.35), 4) } });
    };
    // Up or down one place: the stack's way to reorder, where a finger scrolls instead of dragging.
    const move = (name, by) => {
      const names = list.value.map((cell) => cell.p.name);
      const from = names.indexOf(name);
      const to = from + by;
      if (from < 0 || to < 0 || to >= names.length) return;
      [names[from], names[to]] = [names[to], names[from]];
      commit({ order: names });
      nextTick(() => elementOf(name)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    };
    // Resize by dragging an edge or the corner: the block's share of the board follows the pointer, and
    // the other blocks give way, so the board always stays full.
    const startResize = (event, name, axis) => {
      const element = elementOf(name);
      if (!element || !props.editable || props.stack) return;
      event.preventDefault();
      event.stopPropagation();
      const start = { x: event.clientX, y: event.clientY, w: element.offsetWidth, h: element.offsetHeight, weight: Number(props.layout?.weight?.[name]) || 1 };
      let last = 0;
      const move = (next) => {
        if (performance.now() - last < 40) return;
        last = performance.now();
        const w = Math.max(start.w + (axis !== "y" ? next.clientX - start.x : 0), 80);
        const hgt = Math.max(start.h + (axis !== "x" ? next.clientY - start.y : 0), 60);
        commit({ weight: { ...(props.layout.weight || {}), [name]: Math.min(Math.max(start.weight * ((w * hgt) / (start.w * start.h)) ** 1.25, 0.25), 6) } });
      };
      drag.resizing = name;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", () => { window.removeEventListener("pointermove", move); drag.resizing = null; }, { once: true });
    };

    const place = (event) => {
      const element = elementOf(drag.name);
      if (!element || !grab) return;
      const box = root.getBoundingClientRect();
      drag.x = event.clientX - box.left - element.offsetLeft - grab.dx * element.offsetWidth;
      drag.y = event.clientY - box.top - element.offsetTop - grab.dy;
    };
    const onMove = (event) => {
      if (!drag.name) return;
      grab.last = event;
      place(event);
      const target = document.elementsFromPoint(event.clientX, event.clientY).map((element) => element.closest?.(".tile")).find((item) => item && item.dataset.cell !== drag.name && root.contains(item));
      if (!target || performance.now() < grab.quiet) return;
      const names = list.value.map((cell) => cell.p.name);
      const from = names.indexOf(drag.name);
      const to = names.indexOf(target.dataset.cell);
      if (from < 0 || to < 0) return;
      // The two blocks swap slots: order and weight both change hands, so each takes the other's place and size.
      [names[from], names[to]] = [names[to], names[from]];
      const weight = { ...(props.layout.weight || {}) };
      const sizes = { ...(props.layout.size || {}) };
      const a = plan.value.slots.get(drag.name);
      const b = plan.value.slots.get(target.dataset.cell);
      if (a.section !== b.section) {
        // Between the top screen and the detail section, the blocks also swap their size names: the
        // block that comes up takes the place in the hierarchy of the block that goes down.
        const cells = list.value;
        const sizeByName = (name) => sizeOf(cells.find((cell) => cell.p.name === name), cells.findIndex((cell) => cell.p.name === name));
        const [sizeA, sizeB] = [sizeByName(drag.name), sizeByName(target.dataset.cell)];
        sizes[drag.name] = sizeB;
        sizes[target.dataset.cell] = sizeA;
        // A block that ended below the fold only because the top was full has no detail size of its own.
        if (b.section === "detail" && !DETAIL.has(sizes[drag.name])) sizes[drag.name] = "detail";
        if (a.section === "detail" && !DETAIL.has(sizes[target.dataset.cell])) sizes[target.dataset.cell] = "detail";
      } else {
        const ratio = (b.w * b.h) / (a.w * a.h);
        weight[drag.name] = (Number(weight[drag.name]) || 1) * ratio;
        weight[target.dataset.cell] = (Number(weight[target.dataset.cell]) || 1) / ratio;
      }
      grab.quiet = performance.now() + 520;
      emit("layout", { order: names, weight, ...(Object.keys(sizes).length ? { size: sizes } : {}) });
      nextTick(() => grab && place(grab.last));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      drag.name = null;
      grab = null;
    };
    const startDrag = (event, name) => {
      const element = elementOf(name);
      if (!element || !props.editable || props.stack) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      // The grab point is kept as a share of the width, because the block changes size when it changes slot.
      grab = { dx: (event.clientX - box.left) / box.width, dy: Math.min(event.clientY - box.top, 40), quiet: 0, last: event };
      Object.assign(drag, { name, x: 0, y: 0 });
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp, { once: true });
    };

    return () => {
      const { slots, detail, open = [] } = props.stack ? { slots: new Map(), detail: null } : shown.value;
      const percent = (value, of) => `${(value / of) * 100}%`;
      // A zoomed block takes the whole board, above the others, in the same element: nothing remounts.
      const zoomed = props.zoomed && list.value.some((cell) => cell.p.name === props.zoomed) && (props.stack || slots.has(props.zoomed)) ? props.zoomed : null;
      const names = list.value.map((cell) => cell.p.name);
      return h("div", { class: ["board", props.stack && "is-stack", zoomed && "is-zooming", props.flash && "is-flash", room.value && "is-making-room", drag.name && "is-dragging is-shaping", drag.resizing && "is-resizing is-shaping"], ref: (element) => { if (element && element !== root) { root = element; observer?.observe(root); } } }, [
        // The places that still wait for a block, while a first board is written.
        ...open.map((slot) => h("div", { key: `place-${slot.c}-${slot.r}`, class: "board__place", "aria-hidden": "true", style: { left: percent(slot.c, COLUMNS), top: percent(slot.r, ROWS), width: percent(slot.w, COLUMNS), height: percent(slot.h, ROWS) } })),
        h(TransitionGroup, { name: "tile", tag: null, appear: true }, () => list.value.map((cell, index) => {
          const name = cell.p.name;
          const isZoomed = zoomed === name;
          const behind = Boolean(zoomed) && !isZoomed;
          const where = { first: index === 0, last: index === names.length - 1 };
          if (props.stack) {
            const { kind, style } = stackStyle(cell, size.value.width, Number(props.layout?.weight?.[name]) || 1);
            return h("section", {
              key: name, "data-cell": name, inert: behind ? "" : null,
              class: ["tile", `tile--${kind}`, cell.p.live === 2 && "is-writing", cell.p.live === 1 && "is-touched", isZoomed && "is-zoomed", behind && "is-behind"],
              style: isZoomed ? null : style,
            }, [
              h("div", { class: "tile__body" }, renderChildren(cell.c, props.ctx)),
              props.chrome ? props.chrome(cell, { startDrag, scale, move, stack: true, ...where }) : null,
            ]);
          }
          const held = !slots.has(name);
          const slot = slots.get(name) || plan.value.slots.get(name) || { c: 0, r: 0, w: COLUMNS, h: ROWS, section: "top" };
          const dragging = drag.name === name;
          const below = slot.section === "detail";
          return h("section", {
            key: name, "data-cell": name, "data-section": slot.section, inert: behind ? "" : null,
            class: ["tile", cell.p.live === 2 && "is-writing", cell.p.live === 1 && "is-touched", dragging && "is-dragged", held && "is-held", hops.value.has(name) && (leaving.value ? "is-leaving" : "is-arriving"), drag.resizing === name && "is-resized", below && "is-detail", isZoomed && "is-zoomed", behind && "is-behind"],
            style: isZoomed
              ? { left: "0%", top: "0%", width: "100%", height: "100%" }
              : { left: percent(slot.c, COLUMNS), top: percent(slot.r, ROWS), width: percent(slot.w, COLUMNS), height: percent(slot.h, ROWS), translate: dragging ? `${drag.x}px ${drag.y}px` : null, "--turn": Math.min(index, 8) },
            onDblclick: props.zoom ? (event) => { if (event.target.closest?.(".ui-card__head, .tilebar__grip")) props.zoom(name); } : undefined,
          }, [
            h("div", { class: "tile__body" }, renderChildren(cell.c, props.ctx)),
            props.chrome ? props.chrome(cell, { startDrag, scale, move, stack: false, width: isZoomed ? size.value.width : (slot.w * size.value.width) / COLUMNS, ...where }) : null,
            // A detail row has a set height, so only the blocks of the top screen resize.
            ...(props.editable && !zoomed && !below ? ["x", "y", "xy"].map((axis) => h("span", { class: `tile__resize tile__resize--${axis}`, title: "Drag to resize", onPointerdown: (event) => startResize(event, name, axis) })) : []),
          ]);
        })),
        // The detail section: a quiet label under the top screen, and a spacer under the last row so the
        // page scrolls past it with the same margin as the top.
        detail && !zoomed ? h("div", { class: "board__divider", style: { top: percent(ROWS, ROWS), height: percent(detail.start - ROWS, ROWS) } }, h("span", "Detail")) : null,
        detail ? h("div", { class: "board__end", "aria-hidden": "true", style: { top: percent(detail.end, ROWS) } }) : null,
      ]);
    };
  },
});
