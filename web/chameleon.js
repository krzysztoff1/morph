// The chameleon of the start page. It walks on a line chart, looks at the pointer or at the file that is dragged in,
// and catches a dropped file with its tongue. Everything is drawn on one grid of dots. With "reduce motion" on it stands still.
import { h, defineComponent, onMounted, onBeforeUnmount, ref, watch } from "/vendor/vue.js";
import { ART } from "/assets/chameleon-art.js";
import { theme } from "/assets/theme.js";

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((value) => (value + 0.5) / 16);
const bayer = (i, j) => BAYER[(j & 3) * 4 + (i & 3)];
const LOOKS = {
  light: { body: "#26112F", line: "#26112F", node: "#CBB8FF", ground: "#1AA566", hill: ["#128A55", "#1AA566"], eye: "#FDFBFF", fly: "#FF7A2F", wing: "#FDFBFF", skins: ["#CBB8FF", "#FFE58A", "#A9E8FF", "#FFC2A3", "#FDFBFF"] },
  dark: { body: "#573768", line: "#6E4883", node: "#1FB873", ground: "#3A2047", hill: ["#472A56", "#341B40"], eye: "#FDFBFF", fly: "#FF7A2F", wing: "#FDFBFF", skins: ["#3DDC94", "#FFE58A", "#A9E8FF", "#CBB8FF", "#FF9E6B"] },
};
const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const mix = (a, b, t) => a + (b - a) * t;
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let cells = null;
const unpack = async () => {
  if (cells) return cells;
  const bytes = Uint8Array.from(atob(ART.data), (char) => char.charCodeAt(0));
  const raw = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  const count = ART.cols * ART.rows, out = [], light = [-0.45, 0.75, 0.5].map((value) => value / Math.hypot(0.45, 0.75, 0.5));
  for (let at = 0; at < count; at += 1) {
    if (!raw[count * 2 + at]) continue;
    const nx = (raw[at] - 128) / 127, ny = (raw[count + at] - 128) / 127, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), i = at % ART.cols, j = Math.floor(at / ART.cols), material = raw[count * 3 + at];
    let tone = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]) ** 2.2 * (raw[count * 2 + at] / 255);
    tone = material === 2 ? tone * 0.35 : material === 6 ? tone * 0.7 + 0.42 : material === 4 ? 1 : material === 5 ? tone * 0.25 : tone;
    out.push({ i, j, tone, on: tone > bayer(i, j), ex: i + 0.5 - ART.eye[0], ey: j + 0.5 - ART.eye[1] });
  }
  return (cells = out);
};

let live = null;
// The file at a point of the window is eaten; resolves when the tongue is back. With no chameleon on the screen it resolves at once.
export const catchAt = (point) => (live && point && !reduced() ? live(point) : Promise.resolve());

export const Chameleon = defineComponent({
  name: "Chameleon",
  props: { aim: Object },
  setup(props) {
    const canvas = ref(null);
    let frame = 0, observer = null, art = null, W = 0, H = 0, P = 6, ox = 0, oy = 0, backdrop = null, painted = "", line = [];
    let pointer = null, tongue = null, wave = null, skin = 0, blink = 2200, crumbs = [];
    const eye = { x: -1, y: 0 };
    const flies = [0, 1].map((k) => ({ k, x: 0, y: 0, on: 0, born: -1e4, held: false }));
    const mouth = () => [ox + ART.mouth[0] * P, oy + ART.mouth[1] * P + P];
    const lineAt = (x) => { for (let at = 1; at < line.length; at += 1) if (x <= line[at][0]) { const [a, b] = [line[at - 1], line[at]]; return mix(a[1], b[1], (x - a[0]) / (b[0] - a[0])); } return line.at(-1)[1]; };
    // Dots of one colour go into one path, so a frame of thousands of dots stays cheap.
    const inks = () => { const paths = new Map(); return { dot(colour, x, y, r) { let path = paths.get(colour); if (!path) paths.set(colour, (path = new Path2D())); path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); }, fill(context) { for (const [colour, path] of paths) { context.fillStyle = colour; context.fill(path); } } }; };
    const layout = (context, look) => {
      const small = W < 900;
      P = small ? clamp(W / 92, 3.8, 6) : clamp(Math.min((W - 640) / ART.cols, (H * 0.62) / ART.rows), 3.2, 8.5);
      ox = Math.round((small ? W * 0.3 : W - ART.cols * P - 26) / P) * P;
      oy = Math.round((H - ART.rows * P - (small ? 34 : H * 0.08)) / P) * P;
      const foot = oy + (ART.rows - 3.2) * P, at = (i, j) => [ox + i * P, foot + j * P];
      line = [[-10, foot + 8 * P], at(-60, 5), at(-38, 8), at(-16, 3), at(17, -1), at(26, 0), at(42, 0.5), at(53, 6), at(66, 3), at(79, 0), at(94, 0), at(107, 5.5), at(124, 2.5), [W + 60, foot - 7 * P]].filter((point, index, all) => index === 0 || point[0] > all[0][0]);
      backdrop = document.createElement("canvas"); backdrop.width = context.canvas.width; backdrop.height = context.canvas.height;
      const paper = backdrop.getContext("2d"); paper.setTransform(context.getTransform());
      const ink = inks(), x0 = (ox % P) - P / 2, y0 = (oy % P) - P / 2;
      for (let j = 0, y = y0; y < H + P; j += 1, y += P) for (let i = 0, x = x0; x < W + P; i += 1, x += P) {
        const top = lineAt(x), far = (y - top) / P;
        if (Math.abs(far) <= 1.1) ink.dot(look.line, x, y, P * 0.46);
        else if (far > 0) ink.dot(look.hill[1 - ((y - top) / (H - top)) * 0.55 > bayer(i, j) + 0.12 ? 0 : 1], x, y, P * 0.42);
        else ink.dot(look.ground, x, y, Math.max(0.6, P * 0.11));
      }
      ink.fill(paper);
      for (const [x, y] of line.slice(1, -1)) { if (Math.abs(y - foot) < P * 1.01) continue; paper.fillStyle = look.line; paper.beginPath(); paper.arc(x, y, P * 2.1, 0, 7); paper.fill(); paper.fillStyle = look.node; paper.beginPath(); paper.arc(x, y, P * 1.15, 0, 7); paper.fill(); }
    };
    const draw = (time) => {
      frame = 0;
      const element = canvas.value;
      if (!element || !art) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2), width = element.clientWidth, height = element.clientHeight, look = LOOKS[theme.mode] || LOOKS.light, context = element.getContext("2d"), still = reduced();
      if (width < 40 || height < 40) return;
      if (width !== W || height !== H || painted !== theme.mode + ratio) { W = width; H = height; painted = theme.mode + ratio; element.width = Math.round(W * ratio); element.height = Math.round(H * ratio); context.setTransform(ratio, 0, 0, ratio, 0, 0); layout(context, look); }
      context.clearRect(0, 0, W, H); context.drawImage(backdrop, 0, 0, W, H);
      const ink = inks(), [mx, my] = mouth();
      for (const fly of flies) {
        if (fly.held) continue;
        const t = still ? fly.k * 900 : time, wide = W >= 900, reach = wide ? 90 : Math.min(mx * 0.3, 60);
        fly.on = clamp((time - fly.born) / 400);
        // On a wide page they fly in the free space above the head, on a phone in front of the mouth.
        fly.x = clamp((wide ? mx + 10 : mx - reach * 1.4) + Math.sin(t / 1300 + fly.k * 2.4) * reach, 14, wide ? W - 20 : mx - 24);
        fly.y = (wide ? oy - H * 0.13 : my - 26) + Math.cos(t / 1010 + fly.k * 3.1) * (wide ? H * 0.09 : 24) + Math.sin(t / 290 + fly.k) * 6;
      }
      let reach = 0, tipX = mx, tipY = my;
      if (tongue) {
        const age = (time - tongue.time) / 1000, out = 0.15, hold = 0.22, back = 0.52;
        reach = age < out ? 1 - (1 - clamp(age / out)) ** 3 : age < hold ? 1 : clamp(1 - ((age - hold) / (back - hold)) ** 2);
        tipX = mix(mx, tongue.x, reach); tipY = mix(my, tongue.y, reach);
        if (!tongue.hit && age >= out) { tongue.hit = true; for (const fly of flies) if (!fly.held && fly.on > 0.5 && Math.hypot(fly.x - tongue.x, fly.y - tongue.y) < 48) { fly.held = true; tongue.prey.push(fly); } }
        for (const fly of tongue.prey) { fly.x = tipX; fly.y = tipY; }
        if (age >= back) {
          if (tongue.prey.length || tongue.file) { wave = { x: mx, y: my, time, from: skin }; skin += 1; for (let index = 0; index < 14; index += 1) crumbs.push({ x: mx, y: my, vx: -Math.random() * 6 - 1, vy: Math.random() * -6 + 1, r: 2 + Math.random() * 3, time }); }
          for (const fly of tongue.prey) { fly.held = false; fly.born = time + 600; fly.on = 0; }
          tongue.done(); tongue = null;
        }
      }
      const ex = ox + ART.eye[0] * P, ey = oy + ART.eye[1] * P, watched = tongue ? { x: tipX, y: tipY } : props.aim ? { x: props.aim.x - element.getBoundingClientRect().left, y: props.aim.y - element.getBoundingClientRect().top } : pointer || flies[0], away = Math.hypot(watched.x - ex, watched.y - ey) || 1;
      eye.x += ((watched.x - ex) / away - eye.x) * 0.2; eye.y += ((watched.y - ey) / away - eye.y) * 0.2;
      if (time > blink + 150) blink = time + 1800 + Math.random() * 3800;
      const shut = !still && time > blink, front = wave ? (time - wave.time) * 1.5 : 0, breath = still ? 0 : Math.sin(time / 900) * P * 0.16, R = ART.eye[2];
      for (const cell of art) {
        const x = ox + (cell.i + 0.5) * P, y = oy + (cell.j + 0.5) * P;
        if (x > W + P) continue;
        let tone = skin, flash = 0;
        if (wave) { const far = Math.hypot(x - wave.x, y - wave.y); if (far > front) tone = wave.from; else if (far > front - 80) flash = 0.45; }
        const pale = look.skins[tone % look.skins.length], d = Math.hypot(cell.ex, cell.ey) / R;
        let colour = cell.on || (flash && cell.tone + flash > bayer(cell.i, cell.j)) ? pale : look.body;
        if (!shut && d <= 1.12) colour = d > 0.93 ? look.body : d > 0.7 ? pale : d > 0.62 ? look.body : Math.hypot(cell.ex - eye.x * R * 0.26, cell.ey - eye.y * R * 0.26) / R < 0.27 ? "#26112F" : look.eye;
        ink.dot(colour, x, y + (cell.j < 44 && cell.i < 112 ? breath * (1 - cell.j / 44) : 0), P * 0.46);
      }
      if (wave && front > W * 1.3) wave = null;
      if (reach > 0) {
        const long = Math.hypot(tipX - mx, tipY - my), steps = Math.ceil(long / (P * 0.5)), done = new Set();
        for (let step = 0; step <= steps; step += 1) {
          const k = step / Math.max(1, steps), cx = mix(mx, tipX, k), cy = mix(my, tipY, k) + Math.sin(k * Math.PI) * long * 0.05, r = k > 0.94 ? 2.2 : 1.05;
          for (let a = -3; a <= 3; a += 1) for (let b = -3; b <= 3; b += 1) { const i = Math.floor((cx - ox) / P) + a, j = Math.floor((cy - oy) / P) + b, x = ox + (i + 0.5) * P, y = oy + (j + 0.5) * P, id = i * 9999 + j; if (Math.hypot(x - cx, y - cy) < r * P && !done.has(id)) { done.add(id); ink.dot(look.line, x, y, P * 0.46); } }
        }
      }
      ink.fill(context);
      // The caught file: a small sheet that shrinks on its way to the mouth.
      if (tongue?.file && tongue.hit) { const size = 26 * (0.35 + 0.65 * reach); context.fillStyle = look.eye; context.beginPath(); context.roundRect(tipX - size * 0.4, tipY - size * 0.5, size * 0.8, size, 3); context.fill(); context.fillStyle = "#26112F"; for (let row = 0; row < 3; row += 1) context.fillRect(tipX - size * 0.24, tipY - size * 0.26 + row * size * 0.22, size * 0.48, size * 0.08); }
      const size = clamp(P * 1.6, 7, 12);
      for (const fly of flies) {
        if (fly.on <= 0) continue;
        const flap = still ? 0.6 : 0.45 + Math.abs(Math.sin(time / 26 + fly.k)) * 0.55, r = size * fly.on;
        context.fillStyle = look.wing; for (const side of [-1, 1]) { context.beginPath(); context.ellipse(fly.x + side * r * 0.72, fly.y - r * 0.95, r * 0.62, r * 0.95 * flap, side * 0.6, 0, 7); context.fill(); }
        context.fillStyle = look.fly; context.beginPath(); context.arc(fly.x, fly.y, r, 0, 7); context.fill();
      }
      crumbs = crumbs.filter((crumb) => time - crumb.time < 650); context.fillStyle = look.fly;
      for (const crumb of crumbs) { crumb.x += crumb.vx; crumb.y += crumb.vy; crumb.vy += 0.45; context.beginPath(); context.arc(crumb.x, crumb.y, crumb.r * (1 - (time - crumb.time) / 650), 0, 7); context.fill(); }
      if (!still) wake();
    };
    const wake = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const local = (point) => { const box = canvas.value.getBoundingClientRect(); return [point.x - box.left, point.y - box.top]; };
    const shoot = (point, file) => new Promise((done) => {
      if (!art || !canvas.value || (tongue && !file)) { done(); return; }
      tongue?.done();
      const [x, y] = local(point);
      tongue = { x, y, time: performance.now(), prey: [], file, done }; wake();
      // The page can be hidden or closed in the middle of a bite; the upload never waits longer than this.
      setTimeout(done, 1200);
    });
    const move = (event) => { if (event.pointerType === "touch" || !canvas.value) return; const [x, y] = local({ x: event.clientX, y: event.clientY }); pointer = { x, y }; };
    const click = (event) => { if (reduced() || event.target.closest?.("button, a, input, label") || !canvas.value?.parentElement.contains(event.target)) return; shoot({ x: event.clientX, y: event.clientY }, false); };
    onMounted(async () => {
      art = await unpack();
      if (!canvas.value) return;
      observer = new ResizeObserver(wake); observer.observe(canvas.value);
      window.addEventListener("pointermove", move, { passive: true }); window.addEventListener("click", click);
      live = (point) => shoot(point, true);
      wake();
    });
    watch(() => theme.mode, wake);
    onBeforeUnmount(() => { cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener("pointermove", move); window.removeEventListener("click", click); tongue?.done(); live = null; });
    return () => h("canvas", { ref: canvas, class: "start__art", "aria-hidden": "true" });
  },
});
