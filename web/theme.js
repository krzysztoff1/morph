// Theme: one reactive mode and the colours that canvas and chart code cannot read from CSS.
// Chrome is neutral. Colour on screen comes from the data (teams, compounds, value ramps).
import { reactive } from "/vendor/vue.js";

const LIGHT = {
  ink: "#1D1D1F", ink2: "#6E6E73", ink3: "#A1A1A6", faint: "#D2D2D7",
  surface: "#FFFFFF", inset: "#F5F5F7", line: "rgba(17,20,28,0.07)", lineStrong: "rgba(17,20,28,0.14)", grid: "rgba(17,20,28,0.06)",
  tooltipBg: "rgba(255,255,255,0.97)", tooltipLine: "rgba(17,20,28,0.1)", tooltipShadow: "0 8px 28px rgba(17,20,28,.12),0 0 0 1px rgba(17,20,28,.04)",
  accent: "#0071E3", positive: "#1A8F4C", negative: "#D70015", warning: "#B25000",
  palette: ["#0071E3", "#E8672C", "#12A078", "#8457E0", "#DB3F78", "#0D9BAE", "#C7930A", "#69748A", "#A8501A", "#4A4FD8"],
  seq: ["#E6EEFF", "#BDD2FF", "#8DB1FB", "#5589F2", "#2462DB", "#123C99"],
  coldWarm: ["#1F4FB5", "#5B8DEE", "#B9D0FA", "#F3F3F5", "#F9C3B0", "#EE7A55", "#C7381C"],
  div: ["#12A078", "#7BCDB2", "#DCEFE8", "#F4F5F7", "#F7DADF", "#EC8C9C", "#D8344F"],
  ramp: [[47, 107, 235], [13, 155, 174], [18, 160, 120], [224, 160, 20], [216, 52, 79]],
  globeBody: ["#FFFFFF", "#ECEEF2"], globeRim: "rgba(17,20,28,0.12)", globeHalo: "rgba(17,20,28,0.05)", land: "#8E95A3", point: "#1F2125",
  track: ["rgba(17,20,28,0.05)", "rgba(17,20,28,0.1)"], cutout: "#FFFFFF",
};
const DARK = {
  ink: "#F5F5F7", ink2: "#A1A1A6", ink3: "#6E6E73", faint: "#48484A",
  surface: "#1C1C1E", inset: "#2C2C2E", line: "rgba(255,255,255,0.07)", lineStrong: "rgba(255,255,255,0.14)", grid: "rgba(255,255,255,0.06)",
  tooltipBg: "rgba(22,24,27,0.97)", tooltipLine: "rgba(255,255,255,0.12)", tooltipShadow: "0 8px 28px rgba(0,0,0,.4)",
  accent: "#2997FF", positive: "#30D158", negative: "#FF453A", warning: "#FF9F0A",
  palette: ["#2997FF", "#FF955C", "#3FCB98", "#A98BFF", "#FF6F9F", "#3CC8D6", "#F2C744", "#94A0B4", "#E69A4C", "#8B8FFF"],
  seq: ["#22252B", "#263556", "#2F4C8C", "#3F6CCB", "#5B9BFF", "#B4D0FF"],
  coldWarm: ["#6FA0FF", "#3F6CCB", "#2A3F6E", "#2C2C2E", "#6B3A2C", "#C8603F", "#FF8A66"],
  div: ["#3FCB98", "#2C7F65", "#23413A", "#24272C", "#4A2A33", "#A8445A", "#FF6B81"],
  ramp: [[91, 135, 255], [60, 200, 214], [63, 203, 152], [242, 199, 68], [255, 107, 129]],
  globeBody: ["#2A2D33", "#17191C"], globeRim: "rgba(255,255,255,0.12)", globeHalo: "rgba(255,255,255,0.05)", land: "#8B93A1", point: "#F1F2F4",
  track: ["rgba(255,255,255,0.05)", "rgba(255,255,255,0.11)"], cutout: "#1C1C1E",
};

const stored = (() => { try { return localStorage.getItem("morph-theme"); } catch { return null; } })();
export const theme = reactive({ mode: stored === "dark" ? "dark" : "light" });
export const colors = () => (theme.mode === "dark" ? DARK : LIGHT);
// The browser's own bar on a phone takes the colour of the page's ground.
const paintBar = () => { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = theme.mode === "dark" ? "#000000" : "#f5f5f7"; };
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
