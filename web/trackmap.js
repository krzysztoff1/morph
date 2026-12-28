// TrackMap: telemetry drawn on the circuit. The outline comes from the car positions themselves.
// With a time column the cars move; with a value column the line is coloured by that value.
import { h, defineComponent, onMounted, onBeforeUnmount, ref, computed, watch } from "/vendor/vue.js";
import { deref } from "/assets/store.js";
import { cssColor, PALETTE } from "/assets/charts.js";
import { fitCanvas } from "/assets/replay.js";
import { time as formatTime } from "/assets/format.js";
import { resolveFormat } from "/assets/formats.js";
import { theme, colors } from "/assets/theme.js";

const MONO = "Geist, -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const ramp = (share) => {
  const RAMP = colors().ramp;
  const scaled = Math.min(Math.max(share, 0), 1) * (RAMP.length - 1);
  const index = Math.min(Math.floor(scaled), RAMP.length - 2);
  const mix = scaled - index;
  const channel = (position) => Math.round(RAMP[index][position] + (RAMP[index + 1][position] - RAMP[index][position]) * mix);
  return `rgb(${channel(0)},${channel(1)},${channel(2)})`;
};

const build = (p) => {
  const rows = deref(p.data);
  const keys = { x: p.x || "x", y: p.y || "y", by: p.by, t: p.t, value: p.value, color: p.color };
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const x = Number(row[keys.x]);
    const y = Number(row[keys.y]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) continue;
    const name = keys.by ? String(row[keys.by]) : "";
    if (!groups.has(name)) groups.set(name, { name, color: cssColor(p.colors?.[name] ?? (keys.color ? row[keys.color] : null), PALETTE[groups.size % PALETTE.length]), points: [] });
    const group = groups.get(name);
    let t = keys.t ? Number(row[keys.t]) : group.points.length;
    // A time column that restarts on each lap is joined into one continuous clock per car.
    if (keys.t && group.raw !== undefined && t < group.raw - 5) group.offset = (group.offset || 0) + group.raw;
    group.raw = t;
    t += group.offset || 0;
    group.points.push({ x, y, t, v: keys.value ? Number(row[keys.value]) : NaN });
  }
  const list = [...groups.values()];
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity; let minV = Infinity; let maxV = -Infinity; let minT = Infinity; let maxT = -Infinity;
  for (const group of list) {
    group.points.sort((a, b) => a.t - b.t);
    for (const point of group.points) {
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.y > maxY) maxY = point.y;
      if (Number.isFinite(point.v)) { if (point.v < minV) minV = point.v; if (point.v > maxV) maxV = point.v; }
      if (point.t < minT) minT = point.t;
      if (point.t > maxT) maxT = point.t;
    }
  }
  const longest = list.reduce((best, group) => (!best || group.points.length > best.points.length ? group : best), null);
  // The outline is one lap of the longest trace: stop when the car comes back near its first point.
  let outline = longest;
  if (longest && longest.points.length > 120) {
    const start = longest.points[40];
    const near = ((maxX - minX) ** 2 + (maxY - minY) ** 2) * 0.0004;
    const end = longest.points.findIndex((point, index) => index > 160 && (point.x - start.x) ** 2 + (point.y - start.y) ** 2 < near);
    if (end > 0) outline = { ...longest, points: longest.points.slice(40, end + 2) };
  }
  // Two cars with a value: mark for each part of the lap which car has the higher value there.
  let duel = null;
  if (list.length === 2 && keys.value && maxV > minV) {
    const [a, b] = list;
    if (a.color.toLowerCase() === b.color.toLowerCase()) b.color = colors().ink;
    let cursor = 0;
    const lead = a.points.map((point, index) => {
      const guess = Math.round((index / a.points.length) * b.points.length);
      let bestIndex = cursor;
      let bestDistance = Infinity;
      for (let other = Math.max(0, guess - 45); other < Math.min(b.points.length, guess + 45); other += 1) {
        const distance = (b.points[other].x - point.x) ** 2 + (b.points[other].y - point.y) ** 2;
        if (distance < bestDistance) { bestDistance = distance; bestIndex = other; }
      }
      cursor = bestIndex;
      return point.v >= b.points[bestIndex].v ? 0 : 1;
    });
    // Smooth single-sample flips so the map reads as sectors, not noise.
    for (let pass = 0; pass < 2; pass += 1) for (let index = 2; index < lead.length - 2; index += 1) {
      const votes = lead[index - 2] + lead[index - 1] + lead[index] + lead[index + 1] + lead[index + 2];
      lead[index] = votes >= 3 ? 1 : 0;
    }
    duel = { lead, share: lead.filter((value) => value === 0).length / Math.max(lead.length, 1) };
  }
  return { groups: list, outline, duel, bounds: { minX, maxX, minY, maxY }, minV, maxV, minT, maxT, animated: Boolean(keys.t) && maxT > minT, valued: Boolean(keys.value) && maxV > minV };
};

// Index of the last point at or before time t.
const locate = (points, t) => {
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (points[middle].t <= t) low = middle;
    else high = middle - 1;
  }
  return low;
};
const sample = (points, t) => {
  if (!points.length) return null;
  if (t <= points[0].t) return points[0];
  const index = locate(points, t);
  const a = points[index];
  const b = points[index + 1];
  if (!b) return a;
  const mix = (t - a.t) / Math.max(b.t - a.t, 1e-6);
  return { x: a.x + (b.x - a.x) * mix, y: a.y + (b.y - a.y) * mix, v: Number.isFinite(a.v) && Number.isFinite(b.v) ? a.v + (b.v - a.v) * mix : a.v, t };
};

export const TrackMap = defineComponent({
  name: "UiTrackMap",
  props: { node: Object, ctx: Object },
  setup(props) {
    const canvas = ref(null);
    const model = computed(() => (theme.mode, build(props.node.p)));
    const now = ref(0);
    const playing = ref(false);
    const readout = ref([]);
    let frame = 0;
    let lastTime = 0;
    let observer = null;

    const draw = () => {
      if (!canvas.value) return;
      const { context, width, height } = fitCanvas(canvas.value);
      const { groups, outline, duel, bounds, animated, valued, minV, maxV } = model.value;
      context.clearRect(0, 0, width, height);
      if (!outline) return;
      const pad = 34;
      const spanX = Math.max(bounds.maxX - bounds.minX, 1);
      const spanY = Math.max(bounds.maxY - bounds.minY, 1);
      const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
      const offsetX = (width - spanX * scale) / 2;
      const offsetY = (height - spanY * scale) / 2;
      const px = (point) => offsetX + (point.x - bounds.minX) * scale;
      const py = (point) => height - offsetY - (point.y - bounds.minY) * scale;
      const path = (points, from = 0, to = points.length - 1) => {
        context.beginPath();
        for (let index = from; index <= to; index += 1) {
          if (index === from) context.moveTo(px(points[index]), py(points[index]));
          else context.lineTo(px(points[index]), py(points[index]));
        }
      };
      context.lineJoin = "round";
      context.lineCap = "round";

      path(outline.points);
      context.strokeStyle = colors().track[0];
      context.lineWidth = 15;
      context.stroke();
      context.strokeStyle = colors().track[1];
      context.lineWidth = 7;
      context.stroke();

      const single = groups.length === 1;
      if (duel) {
        const points = groups[0].points;
        context.lineWidth = 5;
        for (let index = 1; index < points.length; index += 1) {
          context.beginPath();
          context.moveTo(px(points[index - 1]), py(points[index - 1]));
          context.lineTo(px(points[index]), py(points[index]));
          context.strokeStyle = groups[duel.lead[index]].color;
          context.globalAlpha = 0.9;
          context.stroke();
        }
        context.globalAlpha = 1;
      } else if (valued && (single || !animated)) {
        const lead = groups[0];
        const until = animated ? locate(lead.points, now.value) : lead.points.length - 1;
        context.lineWidth = 4;
        for (let index = 1; index <= until; index += 1) {
          context.beginPath();
          context.moveTo(px(lead.points[index - 1]), py(lead.points[index - 1]));
          context.lineTo(px(lead.points[index]), py(lead.points[index]));
          context.strokeStyle = ramp((lead.points[index].v - minV) / (maxV - minV));
          context.stroke();
        }
      }

      const cars = [];
      if (animated) {
        for (const group of groups) {
          const head = sample(group.points, now.value);
          if (!head || now.value > group.points[group.points.length - 1].t + 2) continue;
          const tailStart = locate(group.points, now.value - (single ? 1.2 : 2.6));
          const headIndex = locate(group.points, now.value);
          if (!(valued && single) && !duel) {
            const steps = Math.max(headIndex - tailStart, 1);
            for (let index = tailStart + 1; index <= headIndex; index += 1) {
              context.beginPath();
              context.moveTo(px(group.points[index - 1]), py(group.points[index - 1]));
              context.lineTo(px(group.points[index]), py(group.points[index]));
              context.globalAlpha = 0.85 * ((index - tailStart) / steps);
              context.strokeStyle = group.color;
              context.lineWidth = 3;
              context.stroke();
            }
            context.globalAlpha = 1;
          }
          cars.push({ group, head });
        }
        context.font = `600 11px ${MONO}`;
        context.textBaseline = "middle";
        cars.forEach(({ group, head }, order) => {
          context.beginPath();
          context.arc(px(head), py(head), single ? 6 : 5, 0, Math.PI * 2);
          context.fillStyle = group.color;
          context.fill();
          context.lineWidth = 1.5;
          context.strokeStyle = colors().cutout;
          context.stroke();
          if (duel) {
            context.strokeStyle = colors().cutout;
            context.lineWidth = 3;
            context.beginPath();
            context.arc(px(head), py(head), 7.5, 0, Math.PI * 2);
            context.stroke();
          }
          if (group.name && groups.length <= 6) {
            context.fillStyle = colors().ink;
            context.textAlign = order % 2 ? "right" : "left";
            context.fillText(group.name, px(head) + (order % 2 ? -11 : 11), py(head) + (order % 2 ? 11 : -11));
          }
        });
        context.textAlign = "left";
      } else if (!valued) {
        for (const group of groups) {
          path(group.points);
          context.strokeStyle = group.color;
          context.lineWidth = 2.5;
          context.stroke();
        }
      }
      readout.value = cars.map(({ group, head }) => ({ name: group.name, color: group.color, value: head.v }));
    };

    const duration = () => Math.max(model.value.maxT - model.value.minT, 0.001);
    const tick = (time) => {
      if (!playing.value) return;
      const delta = Math.min((time - lastTime) / 1000, 0.1);
      lastTime = time;
      const speed = Number(props.node.p.speed) || Math.max(duration() / 24, 1);
      now.value += delta * speed;
      if (now.value >= model.value.maxT) now.value = props.node.p.loop === false ? model.value.maxT : model.value.minT;
      if (now.value >= model.value.maxT && props.node.p.loop === false) playing.value = false;
      draw();
      frame = requestAnimationFrame(tick);
    };
    const play = () => {
      playing.value = !playing.value;
      if (!playing.value) return;
      if (now.value >= model.value.maxT) now.value = model.value.minT;
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    };

    watch(model, (next) => {
      if (!(now.value >= next.minT && now.value <= next.maxT)) now.value = next.minT;
      draw();
    });
    onMounted(() => {
      now.value = model.value.minT;
      observer = new ResizeObserver(draw);
      observer.observe(canvas.value);
      document.fonts?.ready.then(draw);
      draw();
      if (model.value.animated && props.node.p.autoplay !== false) play();
    });
    onBeforeUnmount(() => {
      cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
    });

    return () => {
      const { animated, valued, duel, minV, maxV, minT, maxT, groups } = model.value;
      const format = resolveFormat(props.node.p.format);
      const unit = props.node.p.unit ? ` ${props.node.p.unit}` : "";
      return h("div", { class: "viz trackmap" }, [
        h("div", { class: "trackmap__stage", style: { height: `${Number(props.node.p.height) || 440}px` } }, [
          h("canvas", { ref: canvas }),
          duel ? h("div", { class: "trackmap__scale" }, groups.map((group, index) => h("span", { class: "trackmap__duel" }, [
            h("i", { style: { background: group.color } }), `${group.name} faster on ${Math.round((index === 0 ? duel.share : 1 - duel.share) * 100)}% of the lap`,
          ]))) : valued ? h("div", { class: "trackmap__scale" }, [
            h("span", `${format(minV)}${unit}`),
            h("span", { class: "trackmap__ramp" }),
            h("span", `${format(maxV)}${unit}`),
          ]) : null,
          animated && readout.value.length && groups.length <= 6 ? h("ul", { class: "trackmap__cars" }, readout.value.map((car) => h("li", { key: car.name }, [
            h("span", { class: "tower__bar", style: { background: car.color } }),
            h("span", { class: "tower__name" }, car.name || "Car"),
            Number.isFinite(car.value) ? h("span", { class: "tower__gap" }, `${format(Math.round(car.value))}${unit}`) : null,
          ]))) : null,
        ]),
        animated ? h("div", { class: "viz__controls" }, [
          h("button", { type: "button", class: "viz__play", "aria-label": playing.value ? "Pause" : "Play", onClick: play }, h("svg", { viewBox: "0 0 16 16", width: 14, height: 14 }, playing.value
            ? [h("rect", { x: 3, y: 2, width: 3.5, height: 12, rx: 1, fill: "currentColor" }), h("rect", { x: 9.5, y: 2, width: 3.5, height: 12, rx: 1, fill: "currentColor" })]
            : h("path", { d: "M4 2.5v11a.6.6 0 0 0 .92.5l8.5-5.5a.6.6 0 0 0 0-1L4.92 2a.6.6 0 0 0-.92.5Z", fill: "currentColor" }))),
          h("input", { class: "viz__scrub", type: "range", min: minT, max: maxT, step: 0.02, value: now.value, style: { "--share": `${((now.value - minT) / duration()) * 100}%` }, "aria-label": "Time", onInput: (event) => { playing.value = false; now.value = Number(event.target.value); draw(); } }),
          h("span", { class: "viz__readout" }, [h("b", formatTime(now.value - minT, 1)), ` / ${formatTime(duration(), 1)}`]),
        ]) : null,
      ]);
    };
  },
});
