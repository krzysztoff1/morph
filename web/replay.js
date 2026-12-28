// RaceReplay: an animated lap-by-lap position chart with a live timing tower.
// The playhead lives here in the host, so playback runs at 60 fps without a round trip to the sandbox.
import { h, defineComponent, onMounted, onBeforeUnmount, ref, computed, watch, TransitionGroup } from "/vendor/vue.js";
import { deref } from "/assets/store.js";
import { cssColor, PALETTE } from "/assets/charts.js";
import { gap as formatGap } from "/assets/format.js";
import { theme, colors, tune } from "/assets/theme.js";

const MONO = "-apple-system, BlinkMacSystemFont, system-ui, Geist, sans-serif";
const COMPOUNDS = { SOFT: "#FF4D5E", MEDIUM: "#FFD23D", HARD: "#F2F4F7", INTERMEDIATE: "#43D675", WET: "#4DA3FF" };

export const fitCanvas = (canvas) => {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width, height };
};

// A long key ("max-verstappen") is shown as a short code ("VER"), so labels and the tower stay aligned.
const short = (name) => (name.length <= 4 ? name : name.split(/[\s_-]+/).pop().slice(0, 3).toUpperCase());

const build = (p) => {
  const rows = deref(p.data);
  const keys = { driver: p.driver || "driver", lap: typeof p.lap === "string" ? p.lap : "lap", position: p.position || "position", gap: p.gap || "gap", color: p.color || "color", compound: p.compound || "compound", pit: p.pit || "pit" };
  const drivers = new Map();
  let laps = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const lap = Number(row[keys.lap]);
    const position = Number(row[keys.position]);
    if (!Number.isFinite(lap) || !Number.isFinite(position) || lap < 0) continue;
    const name = String(row[keys.driver]);
    if (!drivers.has(name)) drivers.set(name, { name, color: cssColor(row[keys.color], PALETTE[drivers.size % PALETTE.length]), laps: [] });
    drivers.get(name).laps[lap] = { position, gap: row[keys.gap], compound: row[keys.compound], pit: Boolean(row[keys.pit]) };
    if (lap > laps) laps = lap;
  }
  const list = [...drivers.values()];
  for (const driver of list) {
    driver.first = driver.laps.findIndex(Boolean);
    driver.last = driver.laps.length - 1;
    // A lapped car completes fewer laps than the winner but is still classified.
    driver.lapsDown = laps - driver.last;
    driver.retired = driver.lapsDown > 3;
  }
  // Lapped finishers keep their order at the flag: fill their missing laps with the final position.
  const finishers = list.filter((driver) => !driver.retired).sort((a, b) => a.lapsDown - b.lapsDown || a.laps[a.last].position - b.laps[b.last].position);
  finishers.forEach((driver, index) => {
    const final = { ...driver.laps[driver.last], position: index + 1, gap: driver.lapsDown ? `+${driver.lapsDown} lap${driver.lapsDown > 1 ? "s" : ""}` : driver.laps[driver.last].gap, pit: false };
    if (driver.lapsDown) for (let lap = driver.last + 1; lap <= laps; lap += 1) driver.laps[lap] = final;
    if (driver.lapsDown) driver.last = laps;
  });
  const first = Math.min(...list.map((driver) => driver.first), laps);
  return { drivers: list, laps, first: Number.isFinite(first) ? first : 0, size: Math.max(...list.flatMap((driver) => driver.laps.filter(Boolean).map((lap) => lap.position)), 1) };
};

// Position of a driver at a fractional lap, or null after retirement.
const positionAt = (driver, t) => {
  if (t < driver.first || t > driver.last + 0.001) return null;
  const low = Math.floor(t);
  const a = driver.laps[low] || driver.laps[driver.first];
  const b = driver.laps[Math.min(low + 1, driver.last)] || a;
  const mix = t - low;
  const eased = mix * mix * (3 - 2 * mix);
  return a.position + (b.position - a.position) * eased;
};

export const RaceReplay = defineComponent({
  name: "UiRaceReplay",
  props: { node: Object, ctx: Object },
  setup(props) {
    const canvas = ref(null);
    const model = computed(() => (theme.mode, build(props.node.p)));
    const t = ref(0);
    const playing = ref(false);
    let frame = 0;
    let lastTime = 0;
    let lastLap = -1;
    let observer = null;

    const highlight = computed(() => {
      const value = props.node.p.highlight ?? props.node.p.selected;
      return new Set((Array.isArray(value) ? value : value ? [value] : []).map(String));
    });
    const lap = computed(() => Math.min(Math.floor(t.value + 0.0001), model.value.laps));
    const tower = computed(() => model.value.drivers
      .map((driver) => ({ driver, state: driver.laps[Math.min(lap.value, driver.last)] || driver.laps[driver.first], out: lap.value > driver.last }))
      .filter((entry) => entry.state)
      .sort((a, b) => (a.out - b.out) || (a.out ? b.driver.last - a.driver.last : a.state.position - b.state.position)));

    const draw = () => {
      if (!canvas.value) return;
      const { context, width, height } = fitCanvas(canvas.value);
      const { drivers, laps, first, size } = model.value;
      context.clearRect(0, 0, width, height);
      if (!drivers.length) return;
      const left = 30;
      const right = 46;
      const top = 14;
      const bottom = 26;
      const x = (value) => left + ((value - first) / Math.max(laps - first, 1)) * (width - left - right);
      const y = (value) => top + ((value - 1) / Math.max(size - 1, 1)) * (height - top - bottom);

      context.font = `11px ${MONO}`;
      context.textBaseline = "middle";
      for (let position = 1; position <= size; position += 1) {
        context.fillStyle = position % 5 === 0 || position === 1 ? colors().ink3 : colors().faint;
        context.textAlign = "right";
        context.fillText(`P${position}`, left - 10, y(position));
        context.strokeStyle = colors().grid;
        context.beginPath();
        context.moveTo(left, y(position));
        context.lineTo(width - right, y(position));
        context.stroke();
      }
      context.textAlign = "center";
      context.fillStyle = colors().ink3;
      const step = laps > 40 ? 10 : 5;
      for (let value = Math.ceil(first / step) * step; value <= laps; value += step) if (value > 0) context.fillText(String(value), x(value), height - 10);

      const now = t.value;
      const focus = highlight.value;
      const trace = (driver, until, alpha, lineWidth) => {
        context.beginPath();
        let started = false;
        const end = Math.min(until, driver.last);
        for (let value = driver.first; value <= end + 0.0001; value += 0.125) {
          const position = positionAt(driver, Math.min(value, end));
          if (position === null) break;
          if (started) context.lineTo(x(value), y(position));
          else context.moveTo(x(value), y(position));
          started = true;
        }
        context.globalAlpha = alpha;
        context.lineWidth = lineWidth;
        context.strokeStyle = driver.color;
        context.stroke();
        context.globalAlpha = 1;
      };
      context.lineJoin = "round";
      context.lineCap = "round";
      for (const driver of drivers) trace(driver, laps, 0.14, 1);
      for (const driver of drivers) {
        const dimmed = focus.size > 0 && !focus.has(driver.name);
        trace(driver, now, dimmed ? 0.3 : 0.95, dimmed ? 1.25 : 2.25);
      }
      for (const driver of drivers) {
        for (let value = driver.first; value <= Math.min(now, driver.last); value += 1) {
          if (!driver.laps[value]?.pit) continue;
          context.beginPath();
          context.arc(x(value), y(driver.laps[value].position), 3.5, 0, Math.PI * 2);
          context.fillStyle = colors().cutout;
          context.fill();
          context.lineWidth = 1.5;
          context.strokeStyle = driver.color;
          context.stroke();
        }
      }
      context.strokeStyle = colors().lineStrong;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(x(now), top - 6);
      context.lineTo(x(now), height - bottom + 6);
      context.stroke();
      context.textAlign = "left";
      context.font = `600 11px ${MONO}`;
      for (const driver of drivers) {
        const position = positionAt(driver, Math.min(now, driver.last));
        if (position === null || now > driver.last + 0.5) continue;
        const dimmed = focus.size > 0 && !focus.has(driver.name);
        context.beginPath();
        context.arc(x(now), y(position), dimmed ? 3 : 4.5, 0, Math.PI * 2);
        context.fillStyle = driver.color;
        context.globalAlpha = dimmed ? 0.5 : 1;
        context.fill();
        context.fillText(short(driver.name), x(now) + 9, y(position) + 0.5);
        context.globalAlpha = 1;
      }
    };

    const emitLap = () => {
      if (lap.value === lastLap) return;
      lastLap = lap.value;
      const handler = props.node.p.onLap;
      if (handler && typeof handler === "object" && "__fn" in handler) props.ctx.emit(handler.__fn, [lap.value]);
    };
    const tick = (time) => {
      if (!playing.value) return;
      const delta = Math.min((time - lastTime) / 1000, 0.1);
      lastTime = time;
      const { laps, first } = model.value;
      t.value = Math.min(t.value + delta * (Math.max(laps - first, 1) / (Number(props.node.p.seconds) || 52)), laps);
      if (t.value >= laps) playing.value = false;
      draw();
      emitLap();
      frame = requestAnimationFrame(tick);
    };
    const play = () => {
      if (playing.value) {
        playing.value = false;
        return;
      }
      if (t.value >= model.value.laps) t.value = model.value.first;
      playing.value = true;
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const seek = (value) => {
      t.value = Math.min(Math.max(Number(value), model.value.first), model.value.laps);
      draw();
      emitLap();
    };

    watch(model, (next, previous) => {
      if (!previous || previous.laps !== next.laps || previous.drivers.length !== next.drivers.length) t.value = Math.min(Math.max(t.value, next.first), next.laps) || next.laps;
      draw();
    });
    watch(() => props.node.p.at, (value) => {
      if (Number.isFinite(Number(value)) && !playing.value && Number(value) !== lap.value) seek(Number(value));
    });
    watch(highlight, draw);
    watch(() => theme.mode, () => requestAnimationFrame(draw));
    onMounted(() => {
      t.value = Number.isFinite(Number(props.node.p.at)) ? Number(props.node.p.at) : model.value.laps;
      lastLap = lap.value;
      observer = new ResizeObserver(draw);
      observer.observe(canvas.value);
      document.fonts?.ready.then(draw);
      draw();
      if (props.node.p.autoplay) { t.value = model.value.first; play(); }
    });
    onBeforeUnmount(() => {
      cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
    });

    return () => {
      const { laps, first } = model.value;
      const height = Number(props.node.p.height) || 400;
      return h("div", { class: "viz replay" }, [
        h("div", { class: "replay__main" }, [
          h("div", { class: "replay__stage", style: { height: `${height}px` } }, h("canvas", { ref: canvas })),
          h("ol", { class: "tower", style: { maxHeight: `${height}px` } }, h(TransitionGroup, { name: "tower", tag: null }, () => tower.value.map((entry, index) => h("li", {
            key: entry.driver.name, class: ["tower__row", entry.out && "is-out", highlight.value.has(entry.driver.name) && "is-focus", props.node.p.onSelect && "is-selectable"],
            onClick: () => { const handler = props.node.p.onSelect; if (handler && typeof handler === "object" && "__fn" in handler) props.ctx.emit(handler.__fn, [highlight.value.has(entry.driver.name) ? null : entry.driver.name]); },
          }, [
            h("span", { class: "tower__pos" }, entry.out ? "–" : index + 1),
            h("span", { class: "tower__bar", style: { background: entry.driver.color } }),
            h("span", { class: "tower__name", title: entry.driver.name }, short(entry.driver.name)),
            entry.state.compound ? h("span", { class: "tower__tyre", title: String(entry.state.compound), style: { borderColor: tune(COMPOUNDS[String(entry.state.compound).toUpperCase()] || "#6F7682") } }, String(entry.state.compound)[0]) : null,
            h("span", { class: "tower__gap" }, entry.out ? "OUT" : index === 0 ? "Leader" : typeof entry.state.gap === "number" ? formatGap(entry.state.gap, 1) : entry.state.gap ?? ""),
          ])))),
        ]),
        h("div", { class: "viz__controls" }, [
          h("button", { type: "button", class: "viz__play", "aria-label": playing.value ? "Pause" : "Play", onClick: play }, h("svg", { viewBox: "0 0 16 16", width: 14, height: 14 }, playing.value
            ? [h("rect", { x: 3, y: 2, width: 3.5, height: 12, rx: 1, fill: "currentColor" }), h("rect", { x: 9.5, y: 2, width: 3.5, height: 12, rx: 1, fill: "currentColor" })]
            : h("path", { d: "M4 2.5v11a.6.6 0 0 0 .92.5l8.5-5.5a.6.6 0 0 0 0-1L4.92 2a.6.6 0 0 0-.92.5Z", fill: "currentColor" }))),
          h("input", { class: "viz__scrub", type: "range", min: first, max: laps, step: 0.05, value: t.value, style: { "--share": `${((t.value - first) / Math.max(laps - first, 1)) * 100}%` }, "aria-label": "Lap", onInput: (event) => { playing.value = false; seek(event.target.value); } }),
          h("span", { class: "viz__readout" }, [h("b", `LAP ${lap.value}`), ` / ${laps}`]),
        ]),
      ]);
    };
  },
});
