// Viewer for an exported report. The file holds the program, its data and this renderer, and works with no server.
import { createApp, h, reactive, markRaw } from "/vendor/vue.js";
import { icon } from "/assets/render.js";
import { addBlobs, scopeTree, pruneBlobs } from "/assets/store.js";
import { Board, BoardHead, blocksOf, find } from "/assets/board.js";
import { bindFormats, receiveFormats, trackFormats } from "/assets/formats.js";
import { theme, setTheme } from "/assets/theme.js";
import { setDataSpan } from "/assets/charts.js";

const payload = JSON.parse(document.getElementById("morph-data").textContent);
if (payload.land) window.__morphLand = payload.land;
setTheme(payload.theme);
setDataSpan(payload.dates?.min ? payload.dates : null);
const state = reactive({ tree: markRaw([]), selection: null, title: "", note: "", compose: null, error: "", checks: false });

const frame = document.createElement("iframe");
frame.setAttribute("sandbox", "allow-scripts");
frame.setAttribute("aria-hidden", "true");
frame.className = "sandbox-frame";
frame.srcdoc = payload.sandbox;
document.body.appendChild(frame);
const send = (message) => frame.contentWindow.postMessage(message, "*");
bindFormats("x", send);
window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow) return;
  const message = event.data || {};
  if (message.type === "ready") {
    send({ type: "currency", code: payload.currency ?? null });
    send({ type: "data", data: payload.tables });
    send({ type: "program", seq: 1, code: payload.code });
  } else if (message.type === "tree") {
    const used = scopeTree("x", message.tree);
    addBlobs("x", message.blobs);
    trackFormats("x", message.tree, message.render);
    const selection = message.tree.map((node) => find(node, "Selection")).find(Boolean);
    state.selection = selection && selection.p.value !== null && selection.p.value !== undefined && selection.p.value !== "" ? selection.p : null;
    const board = message.tree.map((node) => find(node, "Board")).find(Boolean);
    if (board) Object.assign(state, { title: String(board.p.title ?? ""), note: String(board.p.note ?? "") });
    const compose = message.tree.map((node) => find(node, "Compose")).find(Boolean);
    if (compose) state.compose = markRaw({ order: compose.p.order, size: compose.p.size });
    state.tree = markRaw(message.tree); render = message.render;
    pruneBlobs("x", used);
  } else if (message.type === "formatted") {
    receiveFormats("x", message);
  } else if (message.type === "error") {
    state.error = message.message;
  }
});

let render;
const ctx = { emit: (id, args) => send({ type: "event", id, args, render }), ask: () => {} };
const long = (value) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(value);
const day = long(new Date(payload.exported));
// The last day in the data: a reader sees how old the numbers are, which is not the day the file was made.
const until = payload.dates?.max ? long(new Date(`${String(payload.dates.max).slice(0, 10)}T12:00:00`)) : null;

// What Morph checked before the file was made: the reader gets the open points with the board.
const checks = payload.checks || [];
const open = checks.filter((item) => item.verdict !== "ok");
const VERDICTS = { ok: "No problem found", warn: "Could mislead", wrong: "Likely measures something else" };
const Checks = () => h("div", { class: "rangebox checks" }, [
  h("button", { type: "button", class: ["btn", state.checks && "is-active"], "aria-expanded": state.checks, onClick: () => { state.checks = !state.checks; } }, [h("span", { class: ["checks__dot", open.length && "is-open"], "aria-hidden": "true" }), open.length ? `${open.length} of ${checks.length} blocks to read with care` : `${checks.length} blocks checked`]),
  state.checks ? h("div", { class: "rangepop checks__pop", role: "dialog", "aria-label": "Checks of this board" }, [
    h("p", { class: "checks__intro" }, "Morph tested the numbers of each block against known traps in the data. Where noted, a model also compared the block with its title."),
    h("ul", { class: "checks__list" }, [...open, ...checks.filter((item) => item.verdict === "ok")].map((item) => h("li", { class: "checks__item", key: item.name }, [
      h("span", { class: "checks__head" }, [h("span", { class: ["checks__dot", item.verdict !== "ok" && "is-open"], "aria-hidden": "true" }), h("strong", item.title), h("span", { class: "checks__verdict" }, VERDICTS[item.verdict])]),
      item.text ? h("span", { class: "checks__text" }, item.text) : null,
      h("span", { class: "checks__by" }, item.audited ? "Data rules and title check" : "Data rules only"),
    ]))),
    h("p", { class: "checks__made" }, ["Made with ", h("a", { href: "https://github.com/krzysztoff1/morph", target: "_blank", rel: "noopener noreferrer" }, "Morph"), ", which runs on the author's computer."]),
  ]) : null,
]);
window.addEventListener("keydown", (event) => { if (event.key === "Escape") state.checks = false; });
window.addEventListener("pointerdown", (event) => { if (state.checks && !event.target.closest?.(".checks")) state.checks = false; });

await Promise.race([Promise.all([document.fonts.load("12px Geist"), document.fonts.load("20px Hedvig")]), new Promise((done) => setTimeout(done, 900))]).catch(() => {});
createApp({
  render: () => h("div", { class: "app" }, [
    h("header", { class: "bar bar--file" }, [
      h("div", { class: "bar__left" }, [h("span", { class: "bar__title" }, payload.source), h("span", { class: "bar__meta" }, until ? `Data to ${until} · saved ${day}` : `Saved ${day}`)]),
      h("div", { class: "bar__right" }, [
        checks.length ? Checks() : null,
        state.selection ? h("button", { type: "button", class: "selection", onClick: () => { if (state.selection.onClear?.__fn !== undefined) ctx.emit(state.selection.onClear.__fn, []); } }, [h("span", { class: "selection__label" }, String(state.selection.label ?? "Filter")), h("b", String(state.selection.value)), icon("close", 12)]) : null,
        h("button", { type: "button", class: "iconbtn", "aria-label": "Switch theme", onClick: () => setTheme(theme.mode === "dark" ? "light" : "dark") }, icon(theme.mode === "dark" ? "sun" : "moon", 15)),
      ]),
    ]),
    h("main", { class: "main" }, h("div", { class: "page__scroll" }, h("div", { class: "canvas", "data-mode": theme.mode }, [
      state.error ? h("div", { class: "notice" }, h("div", [h("strong", "This report did not load."), h("span", state.error)])) : null,
      BoardHead(state.title, state.note),
      h(Board, { cells: blocksOf(state.tree), layout: payload.layout || {}, compose: state.compose, ctx }),
    ]))),
  ]),
}).mount("#app");
