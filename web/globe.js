// Globe: a dotted 3D earth on a 2D canvas (orthographic projection, no WebGL). It turns by itself,
// can be dragged, and flies to the focused point. Points glow and a route joins them in row order.
import { h, defineComponent, onMounted, onBeforeUnmount, ref, computed, watch } from "/vendor/vue.js";
import { deref } from "/assets/store.js";
import { cssColor } from "/assets/charts.js";
import { fitCanvas } from "/assets/replay.js";
import { theme, colors } from "/assets/theme.js";

const MONO = "Geist, -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const RAD = Math.PI / 180;
let land = null;
// An exported report carries the land points in the file; the app fetches them.
const loadLand = () => (land ??= (window.__morphLand ? Promise.resolve(window.__morphLand) : fetch("/assets/land.json").then((response) => response.json())).then((pairs) => {
  const points = new Float32Array(pairs.length * 3);
  pairs.forEach(([lng, lat], index) => points.set(vector(lat, lng), index * 3));
  return points;
}));

// The radius of a point in pixels. Few points can be large. Among many, only the high values are; when they all have
// the same value nothing stands out, and when one place holds nearly everything the rest must still be seen, so they get smaller with their number and the land stays in sight.
export const pointSize = (count, share, even = false) => (count <= 250 ? 2.4 + 4.6 * Math.sqrt(share) : even ? Math.min(Math.max(70 / Math.sqrt(count), 1.1), 3.4) : Math.min(Math.max(80 / Math.sqrt(count), 0.9), 2.2) + 6.4 * share ** 2.2);

const vector = (lat, lng) => {
  const phi = lat * RAD;
  const lambda = lng * RAD;
  return [Math.cos(phi) * Math.sin(lambda), Math.sin(phi), Math.cos(phi) * Math.cos(lambda)];
};
// Rotation: first around the vertical axis (lng), then tilt (lat). Returns the view-space vector.
const rotate = (v, rotLng, rotLat) => {
  const cosL = Math.cos(-rotLng * RAD);
  const sinL = Math.sin(-rotLng * RAD);
  const x = v[0] * cosL + v[2] * sinL;
  const z1 = -v[0] * sinL + v[2] * cosL;
  const cosP = Math.cos(rotLat * RAD);
  const sinP = Math.sin(rotLat * RAD);
  return [x, v[1] * cosP - z1 * sinP, v[1] * sinP + z1 * cosP];
};
const slerp = (a, b, mix) => {
  const dot = Math.min(Math.max(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1), 1);
  const omega = Math.acos(dot);
  if (omega < 1e-4) return a;
  const left = Math.sin((1 - mix) * omega) / Math.sin(omega);
  const right = Math.sin(mix * omega) / Math.sin(omega);
  return [a[0] * left + b[0] * right, a[1] * left + b[1] * right, a[2] * left + b[2] * right];
};

// Points with a value and no colour of their own take a colour from the value ramp.
const heat = (share, tone) => {
  const scaled = Math.min(Math.max(share, 0), 1) ** 1.6 * (tone.ramp.length - 1);
  const index = Math.min(Math.floor(scaled), tone.ramp.length - 2);
  const mix = scaled - index;
  return `rgb(${[0, 1, 2].map((channel) => Math.round(tone.ramp[index][channel] + (tone.ramp[index + 1][channel] - tone.ramp[index][channel]) * mix)).join(",")})`;
};

const build = (p) => {
  const rows = deref(p.data ?? p.points);
  const first = (Array.isArray(rows) && rows[0]) || {};
  const keys = {
    lat: p.lat || ["latitude", "lat"].find((key) => key in first) || "lat",
    lng: p.lng || ["longitude", "lng", "lon", "long"].find((key) => key in first) || "lng",
    label: p.label, value: p.value, color: p.color,
  };
  const points = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const lat = Number(row[keys.lat]);
    const lng = Number(row[keys.lng]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    points.push({ lat, lng, v: vector(lat, lng), label: keys.label ? String(row[keys.label] ?? "") : "", value: keys.value ? Number(row[keys.value]) || 0 : 1, color: cssColor(keys.color ? row[keys.color] : null, null) });
  }
  const max = Math.max(...points.map((point) => point.value), 1);
  const labelFloor = [...points].sort((a, b) => b.value - a.value)[Math.min(9, points.length - 1)]?.value ?? 0;
  // Large points are drawn last, so they stay on top of the small ones.
  if (!p.route) points.sort((a, b) => a.value - b.value);
  return { points, max, labelFloor, route: Boolean(p.route), valued: Boolean(keys.value) };
};

export const Globe = defineComponent({
  name: "UiGlobe",
  props: { node: Object, ctx: Object },
  setup(props) {
    const canvas = ref(null);
    const model = computed(() => (theme.mode, build(props.node.p)));
    const hovered = ref(null);
    let dots = null;
    const loading = ref(true);
    let rotLng = 10;
    let rotLat = 18;
    let target = null;
    let drag = null;
    let idleUntil = 0;
    let frame = 0;
    let lastTime = 0;
    let clock = 0;
    let screen = [];
    // Map options that the person can change on the map itself: globe or flat map, zoom, labels.
    const span = computed(() => {
      const list = model.value.points;
      if (!list.length) return { lng: 360, lat: 180, midLng: 0, midLat: 0 };
      const lats = list.map((point) => point.lat);
      const lngs = list.map((point) => point.lng);
      return { lng: Math.max(...lngs) - Math.min(...lngs), lat: Math.max(...lats) - Math.min(...lats), midLng: (Math.max(...lngs) + Math.min(...lngs)) / 2, midLat: (Math.max(...lats) + Math.min(...lats)) / 2 };
    });
    const wanted = () => (["globe", "flat"].includes(props.node.p.projection) ? props.node.p.projection : span.value.lng < 90 && span.value.lat < 60 ? "flat" : "globe");
    const view = ref(wanted());
    const zoom = ref(Number(props.node.p.zoom) > 0 ? Number(props.node.p.zoom) : 1);
    const labels = ref(props.node.p.labels !== false);
    const centre = { lng: span.value.midLng, lat: span.value.midLat };
    let flatScale = 1;

    const focusPoint = () => {
      const focus = props.node.p.focus;
      if (focus === undefined || focus === null || focus === "") return null;
      return model.value.points.find((point) => point.label === String(focus)) ?? null;
    };

    const draw = (time) => {
      frame = requestAnimationFrame(draw);
      if (!canvas.value) return;
      const delta = Math.min((time - lastTime) / 1000 || 0, 0.1);
      lastTime = time;
      clock += delta;
      if (target) {
        const dLng = ((target.lng - rotLng + 540) % 360) - 180;
        const dLat = Math.min(Math.max(target.lat, -55), 55) * 0.75 - rotLat;
        rotLng += dLng * Math.min(delta * 3.2, 1);
        rotLat += dLat * Math.min(delta * 3.2, 1);
        if (Math.abs(dLng) < 0.05 && Math.abs(dLat) < 0.05) { target = null; idleUntil = time + 3500; }
      } else if (!drag && time > idleUntil && props.node.p.spin !== false && !canvas.value.closest('[data-swarm="loose"], [data-swarm="form"]')) {
        rotLng += delta * 5;
      }

      const { context, width, height } = fitCanvas(canvas.value);
      context.clearRect(0, 0, width, height);
      const flat = view.value === "flat";
      const radius = Math.max((Math.min(width, height) / 2 - 26) * (flat ? 1 : zoom.value), 1);
      const cx = width / 2;
      const cy = height / 2;
      const tone = colors();
      const dark = theme.mode === "dark";
      // The flat map fits the points with a margin; the zoom multiplies that fit.
      const squeeze = Math.max(Math.cos(centre.lat * RAD), 0.3);
      flatScale = Math.min(width / (Math.max(span.value.lng, 8) * squeeze), height / Math.max(span.value.lat, 6)) * 0.62 * zoom.value;
      // One projection for land, routes and points: [x, y, depth 0..1, outside the disc].
      const toScreen = (vec, lift = 1) => {
        if (!flat) {
          const v = rotate(lift === 1 ? vec : [vec[0] * lift, vec[1] * lift, vec[2] * lift], rotLng, rotLat);
          return [cx + v[0] * radius, cy - v[1] * radius, v[2], v[0] * v[0] + v[1] * v[1] > 1];
        }
        const lat = Math.asin(Math.min(Math.max(vec[1], -1), 1)) / RAD;
        const lng = Math.atan2(vec[0], vec[2]) / RAD;
        const x = cx + ((((lng - centre.lng + 540) % 360) - 180) * squeeze) * flatScale;
        const y = cy - (lat - centre.lat) * flatScale;
        return [x, y, x > -20 && x < width + 20 && y > -20 && y < height + 20 ? 1 : 0, false];
      };

      if (!flat) {
        const halo = context.createRadialGradient(cx, cy, radius * 0.92, cx, cy, radius + 25);
        halo.addColorStop(0, tone.globeHalo);
        halo.addColorStop(1, tone.globeHalo.replace(/[\d.]+\)$/, "0)"));
        context.fillStyle = halo;
        context.fillRect(0, 0, width, height);
        const body = context.createRadialGradient(cx - radius * 0.35, cy - radius * 0.4, radius * 0.1, cx, cy, radius);
        body.addColorStop(0, tone.globeBody[0]);
        body.addColorStop(1, tone.globeBody[1]);
        context.beginPath();
        context.arc(cx, cy, radius, 0, Math.PI * 2);
        context.fillStyle = body;
        context.fill();
        context.strokeStyle = tone.globeRim;
        context.lineWidth = 1;
        context.stroke();
      }

      if (dots) {
        const size = flat ? Math.min(Math.max(flatScale * 0.34, 1.4), 7) : Math.max(radius / 115, 1.2);
        for (let index = 0; index < dots.length; index += 3) {
          const v = toScreen([dots[index], dots[index + 1], dots[index + 2]]);
          if (v[2] <= 0.02) continue;
          context.globalAlpha = flat ? 0.34 : 0.25 + 0.6 * v[2];
          context.fillStyle = tone.land;
          if (flat) { context.beginPath(); context.arc(v[0], v[1], size / 2, 0, Math.PI * 2); context.fill(); } else context.fillRect(v[0] - size / 2, v[1] - size / 2, size, size);
        }
        context.globalAlpha = 1;
      }

      const { points, max, route } = model.value;
      if (route && points.length > 1) {
        context.lineWidth = 1.4;
        context.lineCap = "round";
        for (let index = 0; index < points.length - 1; index += 1) {
          const a = points[index].v;
          const b = points[index + 1].v;
          const angle = Math.acos(Math.min(Math.max(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1), 1));
          const steps = Math.max(8, Math.round(angle * 28));
          const pulse = (clock * 0.22 - index * 0.06) % 1;
          let previous = null;
          for (let step = 0; step <= steps; step += 1) {
            const mix = step / steps;
            const lift = 1 + Math.sin(Math.PI * mix) * Math.min(angle * 0.16, 0.22);
            const m = slerp(a, b, mix);
            const v = toScreen(m, flat ? 1 : lift);
            const current = v[2] > 0 || v[3] ? [v[0], v[1]] : null;
            if (previous && current) {
              const near = Math.abs(((mix - pulse + 1.5) % 1) - 0.5);
              context.globalAlpha = 0.22 + 0.78 * Math.max(0, 1 - near * 9);
              context.strokeStyle = tone.accent;
              context.beginPath();
              context.moveTo(previous[0], previous[1]);
              context.lineTo(current[0], current[1]);
              context.stroke();
            }
            previous = current;
          }
        }
        context.globalAlpha = 1;
      }

      screen = [];
      const many = points.length > 250;
      const even = many && points.every((point) => point.value === points[0].value);
      const labelFloor = model.value.labelFloor;
      const focus = focusPoint();
      context.font = `500 11px ${MONO}`;
      context.textBaseline = "middle";
      const labelled = [];
      for (const point of points) {
        const v = toScreen(point.v);
        if (v[2] <= 0.04) continue;
        const x = v[0];
        const y = v[1];
        const size = pointSize(points.length, point.value / max, even);
        const active = point === focus || point === hovered.value;
        screen.push({ point, x, y, size: size + 5 });
        if (active) {
          const wave = (clock * 0.9) % 1;
          context.beginPath();
          context.arc(x, y, size + 4 + wave * 16, 0, Math.PI * 2);
          context.globalAlpha = 0.7 * (1 - wave);
          context.strokeStyle = point.color ?? tone.accent;
          context.lineWidth = 1.5;
          context.stroke();
          context.globalAlpha = 1;
        }
        const fill = point.color ?? (model.value.valued ? heat(point.value / max, tone) : tone.accent);
        if (dark) { context.shadowColor = fill; context.shadowBlur = active ? 18 : many && size < 4 ? 0 : 8; }
        context.beginPath();
        context.arc(x, y, active ? size + 1.5 : size, 0, Math.PI * 2);
        context.fillStyle = fill;
        context.globalAlpha = (many ? 0.62 : 0.6) + 0.38 * v[2];
        context.fill();
        context.globalAlpha = 1;
        context.shadowBlur = 0;
        if (!many || size > 3.5) { context.lineWidth = 1; context.strokeStyle = tone.cutout; context.stroke(); }
        if (point.label && (labels.value || active) && (active || (v[2] > 0.55 && (!many || point.value >= labelFloor)))) labelled.push({ point, x, y, size, active });
      }
      const placed = [];
      labelled.sort((a, b) => (b.active - a.active) || b.point.value - a.point.value);
      for (const item of labelled) {
        const box = { x: item.x + item.size + 6, y: item.y - 7, w: context.measureText(item.point.label).width, h: 14 };
        if (!item.active && (placed.length >= 14 || placed.some((other) => box.x < other.x + other.w + 6 && box.x + box.w + 6 > other.x && box.y < other.y + other.h && box.y + box.h > other.y))) continue;
        placed.push(box);
        context.lineWidth = 3;
        context.lineJoin = "round";
        context.strokeStyle = tone.cutout;
        context.globalAlpha = 0.85;
        context.strokeText(item.point.label, box.x, item.y);
        context.globalAlpha = 1;
        context.fillStyle = item.active ? tone.ink : tone.ink2;
        context.fillText(item.point.label, box.x, item.y);
      }
    };

    const hit = (event) => {
      const rect = canvas.value.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      let best = null;
      for (const item of screen) {
        const distance = Math.hypot(item.x - x, item.y - y);
        if (distance <= item.size + 4 && (!best || distance < best.distance)) best = { ...item, distance };
      }
      return best?.point ?? null;
    };
    const onDown = (event) => {
      drag = { x: event.clientX, y: event.clientY, moved: false };
      target = null;
      canvas.value.setPointerCapture(event.pointerId);
    };
    const onMove = (event) => {
      if (drag) {
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (view.value === "flat") {
          centre.lng -= dx / (flatScale * Math.max(Math.cos(centre.lat * RAD), 0.3));
          centre.lat = Math.min(Math.max(centre.lat + dy / flatScale, -85), 85);
        } else {
          rotLng -= (dx * 0.35) / zoom.value;
          rotLat = Math.min(Math.max(rotLat + (dy * 0.3) / zoom.value, -70), 70);
        }
        drag.x = event.clientX;
        drag.y = event.clientY;
      } else {
        hovered.value = hit(event);
      }
    };
    const onUp = (event) => {
      const moved = drag?.moved;
      drag = null;
      idleUntil = performance.now() + 4000;
      if (moved) return;
      const point = hit(event);
      const handler = props.node.p.onSelect;
      if (point && handler && typeof handler === "object" && "__fn" in handler) props.ctx.emit(handler.__fn, [point.label]);
      if (point) { target = point; if (view.value === "flat") Object.assign(centre, { lng: point.lng, lat: point.lat }); }
    };
    const zoomBy = (factor) => { zoom.value = Math.min(Math.max(zoom.value * factor, 0.5), 14); };
    const onWheel = (event) => { event.preventDefault(); zoomBy(Math.exp(-event.deltaY * 0.0016)); };
    const setView = (next) => { view.value = next; zoom.value = 1; Object.assign(centre, { lng: span.value.midLng, lat: span.value.midLat }); };

    watch(() => props.node.p.focus, () => { target = focusPoint() ?? target; });
    watch(model, () => { target = focusPoint() ?? target; });
    watch(() => props.node.p.projection, () => setView(wanted()));
    watch(() => props.node.p.focus, () => { const point = focusPoint(); if (point && view.value === "flat") Object.assign(centre, { lng: point.lng, lat: point.lat }); });
    onMounted(() => {
      loadLand().then((points) => { dots = points; }).catch(() => {}).finally(() => { loading.value = false; });
      // It opens on the side of the largest point; the points are in order of value.
      const start = focusPoint() ?? (model.value.valued ? model.value.points[model.value.points.length - 1] : model.value.points[0]);
      if (start) { rotLng = start.lng - (model.value.valued ? 14 : 50); rotLat = 16; }
      target = focusPoint();
      frame = requestAnimationFrame(draw);
    });
    onBeforeUnmount(() => cancelAnimationFrame(frame));

    return () => h("div", { class: "viz globe", "data-loading": loading.value ? "" : null, style: { height: `${Number(props.node.p.height) || 460}px` } }, [
      h("canvas", { ref: canvas, class: hovered.value ? "is-hover" : null, onPointerdown: onDown, onPointermove: onMove, onPointerup: onUp, onWheel, onPointerleave: () => { hovered.value = null; } }),
      h("div", { class: "mapbar" }, [
        h("div", { class: "mapbar__group", role: "group", "aria-label": "Projection" }, [["globe", "Globe"], ["flat", "Map"]].map(([value, text]) => h("button", { type: "button", class: ["mapbar__btn", view.value === value && "is-active"], "aria-pressed": view.value === value, onClick: () => setView(value) }, text))),
        h("div", { class: "mapbar__group", role: "group", "aria-label": "Zoom" }, [
          h("button", { type: "button", class: "mapbar__btn mapbar__btn--icon", "aria-label": "Zoom out", onClick: () => zoomBy(1 / 1.5) }, "−"),
          h("button", { type: "button", class: "mapbar__btn mapbar__btn--icon", "aria-label": "Zoom in", onClick: () => zoomBy(1.5) }, "+"),
        ]),
        h("button", { type: "button", class: ["mapbar__btn mapbar__btn--solo", labels.value && "is-active"], "aria-pressed": labels.value, title: "Labels", onClick: () => { labels.value = !labels.value; } }, "Aa"),
      ]),
      // The scale explains colours from low to high, so not colours that the program gave.
      model.value.valued && !model.value.points.some((point) => point.color) ? h("div", { class: "trackmap__scale" }, [h("span", "low"), h("span", { class: "trackmap__ramp" }), h("span", "high")]) : null,
    ]);
  },
});
