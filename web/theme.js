// Theme: one reactive mode and the colours that canvas and chart code cannot read from CSS.
// Paper, lilac and night, as on the website. In charts, colour comes from the data (teams, compounds, value ramps).
import { reactive } from "/vendor/vue.js";

const LIGHT = {
  ink: "#26112F", ink2: "#574663", ink3: "#6F5F7A", faint: "#D5CADF",
  surface: "#FDFBFF", inset: "#F2ECFC", line: "rgba(38,17,47,0.08)", lineStrong: "rgba(38,17,47,0.16)", grid: "rgba(38,17,47,0.08)",
  tooltipBg: "rgba(38,17,47,0.97)", tooltipInk: "#FDFBFF", tooltipInk2: "#CBBBD6", tooltipLine: "rgba(38,17,47,0)", tooltipShadow: "0 8px 28px rgba(38,17,47,.22)",
  accent: "#0A7A47", positive: "#0A7A47", negative: "#C4242B", warning: "#A34B00",
  // Ten hues in one order for both modes. Neighbours stay apart for colour-blind readers (checked, not guessed).
  palette: ["#6D45DB", "#F2641A", "#C2337E", "#1B86C8", "#0E9F5E", "#B45CD6", "#B07C00", "#00929A", "#A5421F", "#3B49B8"],
  seq: ["#EFE8FF", "#D6C7FF", "#B59CFB", "#8F6CF0", "#6D45DB", "#432199"],
  coldWarm: ["#2C5FB8", "#6C9CE0", "#C0D5F5", "#F3F0F6", "#FBCDB2", "#F2843F", "#BF4708"],
  div: ["#0E9F5E", "#7CCBA4", "#DBEFE5", "#F3F0F6", "#F8DAE6", "#E38BB4", "#C2337E"],
  ramp: [[59, 73, 184], [27, 134, 200], [14, 159, 94], [214, 160, 20], [226, 74, 40]],
  globeBody: ["#FFFFFF", "#F0E9FF"], globeRim: "rgba(38,17,47,0.18)", globeHalo: "rgba(255,255,255,0.5)", land: "#A48BE6", point: "#26112F",
  track: ["rgba(38,17,47,0.06)", "rgba(38,17,47,0.13)"], cutout: "#FDFBFF",
};
const DARK = {
  ink: "#F7F4FF", ink2: "#C7B8D2", ink3: "#A493B1", faint: "#573D66",
  surface: "#26132F", inset: "#351D41", line: "rgba(247,244,255,0.08)", lineStrong: "rgba(247,244,255,0.17)", grid: "rgba(247,244,255,0.08)",
  tooltipBg: "rgba(253,251,255,0.98)", tooltipInk: "#26112F", tooltipInk2: "#6B5A76", tooltipLine: "rgba(247,244,255,0)", tooltipShadow: "0 8px 28px rgba(0,0,0,.45)",
  accent: "#3DDC94", positive: "#3DDC94", negative: "#FF7A78", warning: "#FFB347",
  palette: ["#9A7BFF", "#F0712C", "#E0589C", "#3A93D6", "#1FA968", "#C06BE6", "#BD9418", "#17A2A6", "#C9483A", "#5F6CF0"],
  seq: ["#35214A", "#4B2F78", "#6644B0", "#8562E6", "#A98FFF", "#D6C7FF"],
  coldWarm: ["#7DB0F5", "#4678C2", "#2F4673", "#3A2546", "#6E3A26", "#C9602A", "#FF9457"],
  div: ["#3DDC94", "#2B8A5F", "#25493F", "#3A2546", "#562A48", "#A54478", "#FF7DB6"],
  ramp: [[110, 122, 245], [70, 160, 225], [61, 200, 140], [235, 190, 70], [255, 120, 80]],
  globeBody: ["#3B2149", "#1D0D25"], globeRim: "rgba(247,244,255,0.2)", globeHalo: "rgba(154,123,255,0.1)", land: "#8B6FA0", point: "#F7F4FF",
  track: ["rgba(247,244,255,0.06)", "rgba(247,244,255,0.13)"], cutout: "#26132F",
};

const stored = (() => { try { return localStorage.getItem("morph-theme"); } catch { return null; } })();
export const theme = reactive({ mode: stored === "dark" ? "dark" : "light" });
// A tooltip is dark on the light theme and light on the dark one, so a series wears its colour of the other theme there.
export const flip = (color) => { const [own, other] = theme.mode === "dark" ? [DARK, LIGHT] : [LIGHT, DARK]; const at = own.palette.indexOf(color); return at < 0 ? color : other.palette[at]; };
export const colors = () => (theme.mode === "dark" ? DARK : LIGHT);
// The browser's own bar on a phone takes the colour of the page's ground.
const paintBar = () => { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = theme.mode === "dark" ? "#170A1D" : "#E9E2FA"; };
export const setTheme = (mode) => {
  theme.mode = mode === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme.mode;
  paintBar();
  try { localStorage.setItem("morph-theme", theme.mode); } catch { /* private mode */ }
};
document.documentElement.dataset.theme = theme.mode;
paintBar();

const toHsl = (hex) => {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
};
const toHex = (h, s, l) => {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map((value) => Math.round((value + m) * 255).toString(16).padStart(2, "0")).join("")}`;
};
// A colour from the data (a team colour) must stay readable on both backgrounds:
// too light on white is made darker, too dark on black is made lighter. The hue stays.
const cache = new Map();
export const tune = (color) => {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return color;
  const key = theme.mode + color;
  let tuned = cache.get(key);
  if (!tuned) {
    const [h, s, l] = toHsl(color);
    // Yellow and green read lighter than blue at the same lightness, so they get a lower cap.
    const cap = h > 40 && h < 190 ? 0.4 : 0.5;
    tuned = theme.mode === "light" ? (l > cap ? toHex(h, Math.min(s, 0.9), cap) : color) : (l < 0.52 ? toHex(h, s, 0.56) : color);
    cache.set(key, tuned);
  }
  return tuned;
};
