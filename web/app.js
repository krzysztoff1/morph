// Host page. A data file becomes a live board. The model writes the program once; after that the
// person changes it by pointing at blocks, and every change is a patch to the program that runs.
import "/assets/token.js";
import { createApp, h, reactive, markRaw, nextTick, watchEffect, TransitionGroup, Transition, Teleport } from "/vendor/vue.js";
import { renderChildren, icon } from "/assets/render.js";
import { addBlobs, scopeTree, pruneBlobs, dropBlobs } from "/assets/store.js";
import { theme, setTheme, colors } from "/assets/theme.js";
import { Board, BoardHead, blocksOf, find } from "/assets/board.js";
import { emptyBlocks, scatteredNumbers } from "/assets/health.js";
import { chartChecks } from "/assets/lint.js";
import { drawnFindings, settled } from "/assets/drawn.js";
import { setDataSpan } from "/assets/charts.js";
import { num } from "/assets/format.js";
import { bindFormats, dropFormats, formatProblems, receiveFormats, trackFormats } from "/assets/formats.js";
import { listen } from "/assets/live.js";
import { viewport } from "/assets/viewport.js";
import * as swarm from "/assets/swarm.js";
import { Chameleon, catchAt } from "/assets/chameleon.js";
import { isTyping, pointedBlock } from "/assets/slash.js";
import { groupRecipes, markDifference, waitingRecipes } from "/assets/review.js";

// `morph shot` opens the page in a headless browser to take pictures: ?board=<id>&shot. That page only shows the board. It
// changes nothing, asks no model, and is not one of the tabs that the command line counts.
const SHOT = new URLSearchParams(location.search).has("shot");

const state = reactive({
  meta: null, boards: [], boardId: null, review: null, recipeOpen: null, editing: null, reports: {}, now: performance.now(), creating: false, newName: "", boardMenu: null, renaming: null, dataOpen: false,
  exporting: false, picker: null, ranging: null, showCode: false, toast: "", dragging: false, dragAt: { x: 0, y: 0 }, uploading: false, learning: false, typing: null, typed: "", inspect: null, suggest: null, define: null, rulesOpen: false, blockDrafts: {},
  // Small screens: the ⋯ menu of the bar, and the block whose action sheet is open.
  moreOpen: false, blockMenu: null,
  // The field that "/" opens on the block under the pointer: { block, text }.
  slash: null,
  // The chat under the board: the text being typed, the block it points at, the thread above it, the @ list.
  chat: { text: "", block: null, open: false, focus: false, hover: false, caret: 0, pick: 0, noMention: false },
});

const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const seconds = (ms) => `${(Math.max(ms, 0) / 1000).toFixed(1)} s`;
const plural = (count, one, many = `${one}s`) => `${count} ${Number(count) === 1 ? one : many}`;
const rowsText = (count) => `${compactNumber.format(count)} ${count === 1 ? "row" : "rows"}`;
const sourceMeta = (source) => `${plural(source.tables.length, "table")} · ${rowsText(source.tables.reduce((sum, table) => sum + table.rows, 0))}`;
const currentBoard = () => state.boards.find((source) => source.id === state.boardId) || null;
const currentReport = () => (state.creating ? null : state.reports[state.boardId] || null);

setInterval(() => { if (Object.values(state.reports).some((report) => report.busy)) state.now = performance.now(); }, 100);
// Charts mark a partial first or last week or month: the data on the board starts at the later of the data's
// first day and the board's range, and ends at the earlier of its last day and the range.
setDataSpan(() => {
  const dates = currentBoard()?.dates;
  const range = currentReport()?.range;
  if (!dates?.min || !dates?.max) return null;
  return { min: range?.from > dates.min ? range.from : dates.min, max: range?.to && range.to < dates.max ? range.to : dates.max };
});

// ---------- reports and their sandboxes ----------

const runtimes = new Map();

const createRuntime = (sourceId) => {
  runtimes.get(sourceId)?.sandbox.frame.remove();
  dropBlobs(sourceId);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.className = "sandbox-frame";
  frame.src = "/sandbox";
  const sandbox = { frame, ready: false, queue: [] };
  sandbox.send = (message) => {
    if (sandbox.ready) frame.contentWindow.postMessage(message, "*");
    else sandbox.queue.push(message);
  };
  document.body.appendChild(frame);
  runtimes.set(sourceId, { sandbox, seq: 0, turn: null, lastCode: null, boardId: sourceId });
  bindFormats(sourceId, sandbox.send);
  // What the server found as the currency of this data is the default for every money value on the board.
  sandbox.send({ type: "currency", code: state.boards.find((source) => source.id === sourceId)?.currency ?? null });
  return runtimes.get(sourceId);
};

const readLayout = (id) => { try { return JSON.parse(localStorage.getItem(`morph-layout-${id}`)) || {}; } catch { return {}; } };
const layoutTimers = new Map();
const saveLayout = (report, layout) => {
  report.layout = layout;
  try { localStorage.setItem(`morph-layout-${report.board}`, JSON.stringify(layout)); } catch { /* private mode */ }
  // The layout also goes to the server, a moment after the last change, so it is in the export and survives the browser.
  clearTimeout(layoutTimers.get(report.board));
  layoutTimers.set(report.board, setTimeout(() => {
    fetch("/api/layout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, layout }) }).catch(() => {});
  }, 500));
};

const newReport = (source) => {
  state.reports[source.id] = reactive({
    board: source.id, busy: false, phase: "", activity: [], tree: markRaw([]), suggestions: [], selection: null, versions: [], current: -1,
    stream: "", stats: null, error: "", started: 0, flash: false, settled: false, sources: markRaw({ queries: {}, cells: {} }),
    title: "", note: "", known: [], shown: [], compose: null, range: source.app?.range || null, actions: markRaw({}), layout: readLayout(source.id), target: null, adding: null, zoomed: null, audit: null, rules: [], asking: null,
    chat: [], queue: [], chatting: false,
  });
  createRuntime(source.id);
  loadRules(state.reports[source.id]);
  return state.reports[source.id];
};

// The composition is applied when the program is complete, so the board settles once, at the end.
const settledTree0 = (report, runtime, message) => !report.busy || runtime.turn?.finalSeq === message.seq;

window.addEventListener("message", (event) => {
  let runtime = null;
  for (const value of runtimes.values()) if (value.sandbox.frame.contentWindow === event.source) { runtime = value; break; }
  if (!runtime) return;
  const message = event.data || {};
  const report = state.reports[runtime.boardId];
  if (message.type === "ready") {
    runtime.sandbox.ready = true;
    runtime.sandbox.queue.splice(0).forEach((queued) => runtime.sandbox.frame.contentWindow.postMessage(queued, "*"));
  } else if (!report) {
    return;
  } else if (message.type === "tree") {
    const used = scopeTree(runtime.boardId, message.tree);
    addBlobs(runtime.boardId, message.blobs);
    trackFormats(runtime.boardId, message.tree, message.render);
    runtime.errors = message.errors;
    // Some parts of the program belong to the shell: the board title, the selection, the blocks worth
    // adding, and the actions of each block.
    const first = (type) => message.tree.map((node) => find(node, type)).find(Boolean);
    const selection = first("Selection");
    report.selection = selection && selection.p.value !== null && selection.p.value !== undefined && selection.p.value !== "" ? markRaw(selection.p) : null;
    const compose = first("Compose");
    if (compose && settledTree0(report, runtime, message)) report.compose = markRaw({ order: compose.p.order, size: compose.p.size });
    const board = first("Board");
    if (board) { report.title = String(board.p.title ?? ""); report.note = String(board.p.note ?? ""); }
    const settledTree = !report.busy || runtime.turn?.finalSeq === message.seq;
    const suggestions = first("Suggestions");
    if (suggestions && settledTree) report.suggestions = (Array.isArray(suggestions.p.items) ? suggestions.p.items : []).map(String).slice(0, 3);
    if (settledTree) report.actions = markRaw(Object.fromEntries(message.tree.filter((node) => node?.t === "Cell").map((node) => [node.p.name, (find(node, "Actions")?.p.items || []).map(String).slice(0, 3)])));
    // A block that the person just asked for lands next to the first block, where they can see it.
    if (report.adding || report.chatting) {
      const names = blocksOf(message.tree).map((node) => node.p.name);
      const fresh = names.filter((name) => !report.known.includes(name));
      if (fresh.length) {
        const order = (report.layout.order?.length ? report.layout.order : report.shown).filter((name) => !fresh.includes(name));
        order.splice(Math.min(1, order.length), 0, ...fresh);
        saveLayout(report, { ...report.layout, order });
        report.compose = report.compose ? markRaw({ ...report.compose, order: null }) : null;
        report.known = names;
      }
    } else if (settledTree) report.known = blocksOf(message.tree).map((node) => node.p.name);
    report.shown = [...document.querySelectorAll(".board .tile")].map((element) => element.dataset.cell);
    report.tree = markRaw(message.tree); runtime.render = message.render;
    pruneBlobs(runtime.boardId, used);
    if (runtime.boardId === state.boardId) { follow(runtime, report); morphBlocks(runtime, report, message); }
    if (runtime.rangeCheck) {
      const check = runtime.rangeCheck;
      runtime.rangeCheck = null;
      if (message.errors?.length) { toast(`This board cannot show ${check.label}: a block has no data there. The range was not applied.`); applyRange(report, check.previous, true); }
    }
    if (runtime.turn?.outside !== undefined && runtime.turn.finalSeq === message.seq) reportOutside(runtime, report, message);
    if (runtime.turn?.finalSeq === message.seq && message.errors?.length) repair(runtime, message.errors.map((error) => `cell block ${error.block}: ${error.message}`));
    else if (runtime.turn?.finalSeq === message.seq && !selfFix(runtime, report)) checkBoard(runtime, report);
  } else if (message.type === "formatted") {
    receiveFormats(runtime.boardId, message);
  } else if (message.type === "error" && runtime.rangeCheck) {
    const check = runtime.rangeCheck;
    runtime.rangeCheck = null;
    toast(`This board cannot show ${check.label}: a block has no data there. The range was not applied.`);
    applyRange(report, check.previous, true);
  } else if (message.type === "error") {
    if (runtime.turn?.finalSeq === message.seq) repair(runtime, [message.message]);
  } else if (message.type === "ask") {
    send(report, message.question);
  } else if (message.type === "toast") {
    toast(message.message);
  }
});

// During an edit the view goes to the cell that the model is writing, once per cell and turn.
const follow = (runtime, report) => {
  const turn = runtime.turn;
  if (!turn || !report.busy || !report.versions.length) return;
  const live = report.tree.find((node) => node.t === "Cell" && node.p.live === 2 && !turn.followed.has(node.p.name));
  if (!live) return;
  turn.followed.add(live.p.name);
  nextTick(() => {
    const element = document.querySelector(`.tile[data-cell="${CSS.escape(live.p.name)}"]`);
    const scroller = document.querySelector(".page__scroll");
    if (!element || !scroller) return;
    const box = element.getBoundingClientRect();
    if (box.top < 120 || box.top > window.innerHeight - 320) scroller.scrollTo({ top: scroller.scrollTop + box.top - 190, behavior: "smooth" });
  });
};

const tileOf = (name) => document.querySelector(`.board .tile[data-cell="${CSS.escape(name)}"]`);
// The blocks take their new form (swarm.js): a rewritten block when its turn is complete, a block of a new board as
// soon as it is written.
const morphBlocks = (runtime, report, message) => {
  const turn = runtime.turn;
  const complete = turn?.finalSeq === message.seq;
  nextTick(() => {
    if (turn?.loose && complete) { const name = turn.loose; turn.loose = null; swarm.form(tileOf(name)); }
    if (!turn?.poured) return;
    for (const cell of blocksOf(report.tree)) if (complete || cell.p.live !== 2) swarm.fill(tileOf(cell.p.name));
    if (complete) { turn.poured = false; setTimeout(swarm.poured, 120); }
  });
};

const toast = (message, wait = 4200) => {
  state.toast = String(message);
  setTimeout(() => { if (state.toast === String(message)) state.toast = ""; }, wait);
};

// ---------- writing the report ----------

const repair = (runtime, errors) => {
  const turn = runtime.turn;
  const report = state.reports[runtime.boardId];
  if (!turn || turn.repaired || !report || report.busy) return;
  turn.repaired = true;
  write(report, { question: turn.question, repair: `The canvas program failed in the browser:\n${errors.slice(0, 4).join("\n")}\n\nFix it with patch directives. Rewrite only the broken cells.` });
};

// The program checks its own result: a block that draws nothing goes back to the model once, with the
// reason (no rows, a column name that is not in the rows), and the model rewrites only those blocks.
const selfFix = (runtime, report) => {
  const turn = runtime.turn;
  if (!turn || turn.checked) return;
  turn.checked = true;
  // With a filter set, an empty block can be a true answer, so the check runs only on the unfiltered board.
  if (report.selection || report.range) return;
  const empty = emptyBlocks(blocksOf(report.tree));
  const scattered = scatteredNumbers(blocksOf(report.tree));
  // Charts that draw a wrong picture of their rows (a mark drawn twice, a negative part) are fixed in the same round.
  const charts = chartChecks(blocksOf(report.tree)).filter((item) => item.level === "fix" && !empty.some((entry) => entry.name === item.block));
  if (!empty.length && !scattered && !charts.length) return;
  turn.fixing = [...empty.map((item) => item.name), ...(scattered?.names || []), ...charts.map((item) => item.block)];
  turn.tidying = !empty.length;
  const wait = () => {
    if (report.busy) { setTimeout(wait, 120); return; }
    report.target = empty.length === 1 ? empty[0].name : null;
    const parts = [
      empty.length ? `These blocks draw nothing:\n${empty.map((item) => `- ${item.text}`).join("\n")}\nFix each of them and rewrite only those blocks. Use column names that exist in the rows, run a new query if the data for the block is missing, or replace the block with another view of the same subject that the data can fill.` : "",
      scattered ? scattered.text : "",
      charts.length ? `These blocks draw a wrong picture of their rows:\n${charts.map((item) => `- block "${item.block}": ${item.text}`).join("\n")}\nFix each of them and rewrite only those blocks.` : "",
    ].filter(Boolean);
    write(report, { question: turn.question, repair: `The board runs, but it needs these fixes. Use patch directives.\n\n${parts.join("\n\n")}` });
  };
  wait();
  return true;
};

// What the person sees on a block: its title, subtitle and the labels of its numbers. The audit reads these.
const viewOf = (cell) => {
  const card = find(cell, "Card");
  const labels = [];
  const walk = (node) => { if (!node || typeof node !== "object") return; if (node.t === "Stat" && node.p?.label !== undefined) labels.push(String(node.p.label)); (node.c || []).forEach(walk); };
  walk(cell);
  return { name: cell.p.name, title: String(card?.p?.title ?? ""), subtitle: String(card?.p?.subtitle ?? ""), numbers: labels.slice(0, 16) };
};

// After a turn that the person asked for, a second model call checks each block: does its query measure what
// its title says? Blocks that are wrong go back to the model once, then the board is checked once more.
// Not on a filtered board (a range or a selection changes the rows), and never in a loop.
const checkBoard = (runtime, report) => {
  const turn = runtime.turn;
  if (!turn?.audit || turn.audits >= 2 || report.selection || report.range) return;
  turn.audits = (turn.audits || 0) + 1;
  const wait = async () => {
    if (report.busy) { setTimeout(wait, 150); return; }
    if (runtime.turn !== turn || report.selection || report.range) return;
    const blocks = blocksOf(report.tree).map(viewOf);
    if (!blocks.length) return;
    report.auditing = true;
    try {
      const response = await fetch("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, blocks, checks: chartChecks(blocksOf(report.tree)) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Server error ${response.status}`);
      if (runtime.turn !== turn) return;
      report.audit = markRaw(body.audit);
    } catch (error) {
      console.warn("audit", error);
      return;
    } finally {
      report.auditing = false;
    }
    const wrong = Object.keys(report.audit.blocks).map((name) => [name, auditEntry(report, name)]).filter(([, entry]) => entry?.verdict === "wrong");
    if (!wrong.length || turn.auditFixed || report.busy) return;
    turn.auditFixed = true;
    turn.fixing = wrong.map(([name]) => name);
    turn.tidying = false;
    turn.auditing = true;
    turn.checked = true;
    report.target = wrong.length === 1 ? wrong[0][0] : null;
    write(report, { question: turn.question, repair: `A check of the board found blocks whose query does not measure what the title says:\n${wrong.map(([name, entry]) => `- ${name}: ${entry.problem} Fix: ${entry.fix}`).join("\n")}\n\nRewrite only these blocks with patch directives. Make the query measure what the title says, or make the title and subtitle say exactly what the query measures.` });
  };
  wait();
};
const repairPhase = (turn) => (turn?.auditing ? "Correcting what a block measures" : turn?.fixing ? (turn.tidying ? "Joining the numbers into one block" : "Fixing blocks that draw a wrong picture") : "Fixing");

// How many blocks stay readable on this screen: the first board is written with that many.

const write = async (report, { question = "", repair: repairText, goal, goalTitle, answers, message } = {}) => {
  const runtime = runtimes.get(report.board);
  const first = !report.versions.length;
  report.busy = true;
  report.error = "";
  report.asking = null;
  if (!repairText) state.chat.noMention = false;
  report.phase = repairText ? repairPhase(runtime.turn) : first ? "Reading the data" : "Reading the request";
  if (!repairText) {
    if (first || !question) report.zoomed = null;
    report.activity = [];
    report.progress = "";
    report.stream = "";
    report.stats = null;
    report.started = performance.now();
    report.flash = false;
    runtime.turn = { question, started: performance.now(), repaired: false, finalSeq: null, followed: new Set(), audit: true };
    if (report.target && report.board === state.boardId && swarm.loosen(tileOf(report.target), report.from)) runtime.turn.loose = report.target;
    report.from = null;
  } else {
    runtime.turn.finalSeq = null;
  }
  const base = report.current >= 0 && report.current !== report.versions.length - 1 ? report.current : undefined;
  let completed = false;
  try {
    const response = await fetch("/api/ask", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ board: report.board, question, base, repair: repairText, goal, goalTitle, answers, message }),
    });
    if (!response.ok || !response.body) throw new Error((await response.json().catch(() => ({}))).error || `Server error ${response.status}`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (!line.startsWith("data: ")) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === "done") completed = true;
        handle(runtime, report, event, question, Boolean(repairText), first);
      }
    }
    if (!completed && !report.error) report.error = "The connection closed before the report was complete.";
  } catch (error) {
    report.error = String(error?.message || error);
  }
  report.busy = false;
  // The server puts a failed change in the chat. When it could not (the connection broke, it refused the request), the page does.
  if (report.error && !repairText && !first && !runtime.turn?.replied) addEntry(report, { id: newId(), role: "morph", at: new Date().toISOString(), text: report.error, error: true });
  // No new program came (an answer, a question, an error): the block takes its old form again.
  if (runtime.turn?.loose && !runtime.turn.finalSeq) { swarm.form(tileOf(runtime.turn.loose)); runtime.turn.loose = null; }
  // The program came, but the page could not run it: the marks do not wait for ever.
  const { turn } = runtime;
  if (turn?.loose) setTimeout(() => { if (turn.loose) { swarm.form(tileOf(turn.loose)); turn.loose = null; } }, 2500);
  if (runtime.turn?.poured && !runtime.turn.finalSeq) { runtime.turn.poured = false; swarm.poured(); }
  report.phase = "";
  report.target = null;
  report.adding = null;
  report.chatting = false;
  // A message sent while Morph worked runs now, a moment later, so a repair of this turn can start first.
  setTimeout(() => drain(report), 500);
};

const handle = (runtime, report, event, question, isRepair, first) => {
  if (event.type === "query") {
    const existing = report.activity.find((item) => item.id === event.id);
    if (existing) Object.assign(existing, event);
    else report.activity.push({ ...event });
    report.progress = "";
    report.phase = "Querying the data";
  } else if (event.type === "progress") {
    report.progress = String(event.text || "");
  } else if (event.type === "data") {
    runtime.sandbox.send({ type: "data", data: event.data });
  } else if (event.type === "status") {
    report.phase = isRepair ? repairPhase(runtime.turn) : first ? "Writing the board" : report.adding ? "Writing the block" : report.target ? "Rewriting this block" : "Writing the change";
  } else if (event.type === "reset") {
    report.stream = "";
  } else if (event.type === "text") {
    report.stream += event.delta;
  } else if (event.type === "program") {
    report.progress = "";
    runtime.seq += 1;
    // The ring marks only the blocks that this request touches, from the first program of the turn.
    if (!first) report.flash = true;
    if (event.final) runtime.turn.finalSeq = runtime.seq;
    runtime.lastCode = event.code;
    runtime.sandbox.send({ type: "program", seq: runtime.seq, code: event.code });
  } else if (event.type === "ask") {
    // The model stopped to ask: the board waits for the answers (or "You choose"), then the same turn goes on.
    report.asking = reactive({ questions: event.questions || [], drafts: {} });
    report.progress = "";
    peek(report, true);
  } else if (event.type === "chat") {
    if (event.entry?.role === "morph" && runtime.turn) runtime.turn.replied = true;
    addEntry(report, event.entry);
  } else if (event.type === "done") {
    // A server that does not write the chat (an older one still running) sends no reply: the page writes one.
    const fallback = (entry) => { if (!isRepair && !first && runtime.turn && !runtime.turn.replied) { runtime.turn.replied = true; addEntry(report, { id: newId(), role: "morph", at: new Date().toISOString(), ...entry }); } };
    if (event.reply) fallback({ text: String(event.say || ""), reply: true });
    if (event.asked || event.reply || !runtime.lastCode) return;
    if (isRepair && report.versions.length) Object.assign(report.versions[report.versions.length - 1], { code: runtime.lastCode, hashes: event.hashes });
    else report.versions.push({ question: first ? "" : question, code: runtime.lastCode, patch: event.patch, hashes: event.hashes });
    report.current = report.versions.length - 1;
    if (event.sources) report.sources = markRaw(event.sources);
    report.stats = { total: performance.now() - runtime.turn.started, model: event.model, queries: report.activity.length, edit: !first };
    if (!first) setTimeout(() => { if (!report.busy) report.flash = false; }, 2600);
    fallback({ text: String(event.say || "") || "Board changed.", version: report.current });
    report.settled = true;
    setTimeout(() => { report.settled = false; }, 2800);
    const source = state.boards.find((item) => item.id === report.board);
    if (source && !source.app) source.app = { name: source.name };
  } else if (event.type === "error") {
    report.error = event.message;
  }
};

const travel = (report, index) => {
  if (report.busy || index === report.current || !report.versions[index]?.code) return;
  const runtime = runtimes.get(report.board);
  report.current = index;
  runtime.seq += 1;
  runtime.sandbox.send({ type: "program", seq: runtime.seq, code: report.versions[index].code });
};

// ---------- date range ----------

const dayText = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const rangeLabel = (range) => (range ? `${dayText.format(new Date(`${range.from}T12:00:00`))} – ${dayText.format(new Date(`${range.to}T12:00:00`))}` : "All time");
const shiftDay = (day, days) => { const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); };
// Ranges count back from the last day in the data, not from today, so "last 30 days" is never empty.
const rangePresets = (dates) => [
  { label: "All time", range: null },
  ...[["Last 7 days", 6], ["Last 30 days", 29], ["Last 90 days", 89], ["Last 12 months", 364]].map(([label, days]) => ({ label, range: { from: shiftDay(dates.max, -days) < dates.min ? dates.min : shiftDay(dates.max, -days), to: dates.max } })).filter((item) => item.range.from > dates.min),
  { label: `Year ${dates.max.slice(0, 4)}`, range: { from: `${dates.max.slice(0, 4)}-01-01` < dates.min ? dates.min : `${dates.max.slice(0, 4)}-01-01`, to: dates.max } },
];
// The board's range: the server runs every saved query again inside it. No model call.
const applyRange = async (report, range, silent = false) => {
  state.ranging = null;
  const runtime = runtimes.get(report.board);
  const previous = report.range;
  const response = await fetch("/api/range", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, range }) });
  const body = await response.json();
  if (!response.ok) { toast(body.error || "The date range was not applied."); return; }
  report.range = body.range;
  report.sources = markRaw(body.sources);
  if (body.audit !== undefined) report.audit = body.audit ? markRaw(body.audit) : null;
  // A range is the person's own filter, so its result never goes to the model for a repair. If the program
  // cannot run on the data of that range (a block needs a row that is not there), the range is taken back.
  runtime.turn = null;
  runtime.rangeCheck = silent ? null : { previous, label: rangeLabel(body.range) };
  runtime.sandbox.send({ type: "data", data: body.tables });
  if (!silent) toast(`${rangeLabel(body.range)}: ${plural(body.queries, "query", "queries")} ran again in ${body.ms} ms. No model call.`);
};
// A block's own range goes through the model: it gives the block its own query with those dates.
const applyBlockRange = (report, name, range) => {
  state.ranging = null;
  change(report, name, range
    ? `Give this block its own date range, from ${range.from} to ${range.to}: query its data again under a new name with range "own" and these dates in the SQL, and show the dates in the block's subtitle.`
    : `Remove this block's own date range: query its data again with range "board" and no dates in the SQL, and remove the dates from the subtitle.`);
};
const RangePop = (dates, current, onPick, ownBlock) => {
  const draft = state.ranging;
  return h("div", { class: "rangepop", role: "dialog", "aria-label": "Date range", onPointerdown: (event) => event.stopPropagation() }, [
    h("div", { class: "rangepop__list" }, rangePresets(dates).map((item) => h("button", { type: "button", class: ["rangepop__item", JSON.stringify(item.range) === JSON.stringify(current) && "is-active"], onClick: () => onPick(item.range) }, ownBlock && !item.range ? "Follow the board" : item.label))),
    h("form", { class: "rangepop__custom", onSubmit: (event) => { event.preventDefault(); if (draft.from && draft.to && draft.from <= draft.to) onPick({ from: draft.from, to: draft.to }); } }, [
      h("input", { type: "date", class: "rangepop__date", "aria-label": "From", min: dates.min, max: dates.max, value: draft.from, onInput: (event) => { draft.from = event.target.value; } }),
      h("span", "–"),
      h("input", { type: "date", class: "rangepop__date", "aria-label": "To", min: dates.min, max: dates.max, value: draft.to, onInput: (event) => { draft.to = event.target.value; } }),
      h("button", { type: "submit", class: "btn btn--primary btn--sm", disabled: !(draft.from && draft.to && draft.from <= draft.to) }, "Apply"),
    ]),
  ]);
};
const openRange = (target, current, dates) => { state.ranging = state.ranging?.target === target ? null : { target, from: current?.from || dates.min, to: current?.to || dates.max }; state.inspect = null; state.typing = null; };

// A change to one block: the request names the block, so the model rewrites only that block.
// Both go through the chat, so every change shows in the thread; a click while Morph works waits in the queue.
const change = (report, name, text) => {
  const request = String(text || "").trim();
  if (!request || !report) return;
  state.typing = null;
  state.typed = "";
  send(report, request, { block: name, request: `Change only the block "${name}": ${request}` });
};
const addBlock = (report, text) => {
  const request = String(text || "").trim();
  if (!request || !report) return;
  state.typing = null;
  state.typed = "";
  send(report, `Add a block: ${request}`, { request: `Add one block to the board: ${request}`, adding: request });
};
// Removing a block needs no model: the server compiles the program again without that cell.
const removeBlock = async (report, name) => {
  if (report.busy) return;
  if (report.zoomed === name) report.zoomed = null;
  const runtime = runtimes.get(report.board);
  if (state.chat.block === name) state.chat.block = null;
  const response = await fetch("/api/cells", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, remove: name }) });
  const body = await response.json();
  if (!response.ok) { toast(body.error || "The block was not removed."); return; }
  if (body.entry) addEntry(report, body.entry);
  report.versions = [...report.versions.slice(0, report.current + 1), { question: body.question, code: body.code, patch: body.patch, hashes: body.hashes }];
  report.current = report.versions.length - 1;
  report.sources = markRaw(body.sources);
  runtime.lastCode = body.code;
  runtime.seq += 1;
  runtime.sandbox.send({ type: "program", seq: runtime.seq, code: body.code });
};

// Loads a saved report (or its fresh data after a refresh) into the sandbox. No model call.
const load = async (source, keep = false) => {
  const report = keep && state.reports[source.id] ? state.reports[source.id] : newReport(source);
  const saved = await fetch(`/api/page?board=${encodeURIComponent(source.id)}`).then((response) => response.json());
  const runtime = runtimes.get(source.id);
  if (saved.pending?.length) report.asking = reactive({ questions: saved.pending, drafts: {} });
  if (Array.isArray(saved.chat)) report.chat = saved.chat;
  if (!runtime || !saved.versions?.length) return;
  report.versions = saved.versions;
  report.current = keep && report.current >= 0 ? Math.min(report.current, saved.versions.length - 1) : saved.versions.length - 1;
  report.sources = markRaw(saved.sources);
  if (saved.layout && (saved.layout.order?.length || saved.layout.weight)) report.layout = saved.layout;
  report.range = saved.range || null;
  report.audit = saved.audit ? markRaw(saved.audit) : null;
  runtime.lastCode = saved.versions[report.current].code;
  runtime.seq += 1;
  runtime.sandbox.send({ type: "data", data: saved.tables });
  runtime.sandbox.send({ type: "program", seq: runtime.seq, code: runtime.lastCode });
  // A saved board is checked once when it opens too, so a block that draws nothing gets fixed without a request.
  const checkKey = `morph-checked-${source.id}-${saved.versions.length}`;
  let checked = false;
  try { checked = Boolean(sessionStorage.getItem(checkKey)); sessionStorage.setItem(checkKey, "1"); } catch { /* private mode */ }
  runtime.turn = { question: "", started: performance.now(), repaired: false, finalSeq: runtime.seq, followed: new Set(), checked: checked || SHOT, repaired: SHOT };
};

// ---------- address bar ----------

// The address bar says what is on the screen, so a copied link tells Claude Code (or a person) exactly what to
// change: ?board=<id>&v=<version>&block=<cell>&view=<zoom|queries|definition|chat>&range=<from>..<to>.
// "v" is there only when an older version is on screen. Opening such a link shows that state again.
const fromUrl = (() => {
  const params = new URLSearchParams(location.search);
  const v = Number(params.get("v"));
  return params.get("board") ? { board: params.get("board"), v: Number.isInteger(v) && v > 0 ? v : null, block: params.get("block"), view: params.get("view") || "zoom", review: params.has("review") } : null;
})();
let restoring = fromUrl;
const urlBlock = (report) => {
  if (report.zoomed) return { block: report.zoomed, view: "zoom" };
  if (state.inspect) return { block: state.inspect, view: "queries" };
  if (state.define) return { block: state.define, view: "definition" };
  if (state.chat.block) return { block: state.chat.block, view: "chat" };
  return null;
};
watchEffect(() => {
  if (!state.meta) return;
  const report = currentReport();
  const id = state.creating ? null : state.boardId;
  // A link's version and block are shown once the board has run and has that block.
  if (restoring && report && restoring.board === id) {
    if (!report.versions.length || report.busy || !report.known.length) return;
    const { v, block, view } = restoring;
    restoring = null;
    if (v && v <= report.versions.length) travel(report, v - 1);
    if (block && report.known.includes(block)) {
      if (view === "queries") state.inspect = block;
      else if (view === "definition") state.define = block;
      else if (view === "chat") state.chat.block = block;
      else report.zoomed = block;
    }
    return;
  }
  if (restoring && state.boardId && restoring.board !== state.boardId) restoring = null;
  const params = new URLSearchParams();
  if (id) params.set("board", id);
  if (report && report.versions.length && report.current >= 0 && report.current < report.versions.length - 1) params.set("v", String(report.current + 1));
  const shown = report && urlBlock(report);
  if (shown) { params.set("block", shown.block); if (shown.view !== "zoom") params.set("view", shown.view); }
  if (report?.range?.from || report?.range?.to) params.set("range", `${report.range.from || ""}..${report.range.to || ""}`);
  const next = `${location.pathname}${params.size ? `?${params.toString().replace(/%2C/g, ",")}` : ""}${location.hash}`;
  if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, "", next);
});

// ---------- changes from outside the page ----------

// The morph command line writes and patches boards and pushes rows. The server sends each change here, and
// the page shows it without a reload. Such a change is not sent to the model for a check or a repair.
// The top bar keeps the order it had when the page opened (pinned first, then recent), so boards do not jump
// while the person clicks through them. A new board goes to the end of its group.
const ordered = (list) => [...list.filter((board) => board.pinned), ...list.filter((board) => !board.pinned)];
const refreshBoards = async () => {
  const meta = await fetch("/api/meta").then((response) => response.json()).catch(() => null);
  if (!meta) return;
  const known = state.boards.map((board) => board.id);
  const fresh = [...meta.boards].sort((a, b) => (known.indexOf(a.id) + 1 || 1e9) - (known.indexOf(b.id) + 1 || 1e9));
  state.boards = ordered(fresh.map((board) => ({ ...board, app: board.app || state.boards.find((item) => item.id === board.id)?.app || null })));
  for (const id of known) if (!meta.boards.some((board) => board.id === id)) forgetBoard(id);
};
// A board deleted here or elsewhere leaves the page: its sandbox, its report, and the screen if it was on it.
const forgetBoard = (id) => {
  runtimes.get(id)?.sandbox.frame.remove();
  runtimes.delete(id);
  dropBlobs(id);
  dropFormats(id);
  delete state.reports[id];
  state.boards = state.boards.filter((board) => board.id !== id);
  if (state.picker?.boardId === id) state.picker = null;
  if (state.boardId === id) {
    state.boardId = null;
    const next = state.boards[0];
    if (next) selectBoard(next);
  }
};
// Events are applied one after another, so a write and a patch right after it cannot race.
let outsideQueue = Promise.resolve();
const showOutside = async (event) => {
  let source = state.boards.find((item) => item.id === event.id);
  if (!source?.app) { await refreshBoards(); source = state.boards.find((item) => item.id === event.id); }
  if (!source) return;
  while (state.reports[source.id]?.busy) await new Promise((resolve) => setTimeout(resolve, 400));
  const report = state.reports[source.id];
  if (!report && state.boardId && state.boardId !== source.id) return;
  if (!report) {
    if (state.picker?.boardId === source.id) state.picker = null;
    state.boardId = source.id;
    state.creating = false;
  } else report.current = -1;
  await load(source, Boolean(report));
  const runtime = runtimes.get(source.id);
  // The board is audited like a model's board, but a wrong block is only reported (morph board get), never rewritten by the model.
  // New rows alone (a push or a recipe's run) are never sent to the audit: a timer must not cause model calls.
  if (runtime?.turn) Object.assign(runtime.turn, { checked: true, repaired: true, outside: event.version, audit: !event.data, auditFixed: true });
};
const finding = (item) => `block ${item.block}: ${item.level === "fix" ? "FIX" : "check"}: ${item.text}`;
// What the program says by itself: errors, blocks that draw nothing, charts that draw a wrong picture.
const programProblems = (report, errors = []) => [...errors.map((error) => `block ${error.block}: ${error.message}`), ...emptyBlocks(blocksOf(report.tree)).map((item) => item.text), ...chartChecks(blocksOf(report.tree)).map(finding)];
// What shows on the screen. Only the whole board on a large screen counts: a filter, a zoomed block, a phone or a page
// in the background shows something else than the board that was written. Then the answer is null.
const lookAt = async (report) => {
  const whole = () => !document.hidden && !viewport.compact && report.board === state.boardId && !state.creating && !state.picker && !report.zoomed && !report.selection && !report.range && !report.busy;
  if (!whole() || !(await settled()) || !whole()) return null;
  return { size: `${window.innerWidth}×${window.innerHeight}`, problems: [...formatProblems(report.board), ...drawnFindings(document.querySelector(".board"))].map(finding) };
};
// What the page found when it ran an outside change goes back to the server, so the command line can say it.
const reportOutside = async (runtime, report, message) => {
  const version = runtime.turn.outside;
  runtime.turn.outside = undefined;
  const problems = programProblems(report, message.errors);
  const look = await lookAt(report).catch((error) => { console.warn("look", error); return null; });
  fetch("/api/health", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, version, problems: [...problems, ...(look?.problems || [])], looked: look?.size ?? null }) }).catch(() => {});
};
const outside = {
  board: (event) => { outsideQueue = outsideQueue.then(() => showOutside(event)).catch(() => {}); },
  focus: async (event) => {
    let source = state.boards.find((item) => item.id === event.id);
    if (!source) { await refreshBoards(); source = state.boards.find((item) => item.id === event.id); }
    if (source) { if (state.picker?.boardId !== source.id) state.picker = null; selectBoard(source); }
  },
  boards: () => refreshBoards(),
  // `morph recipe review` asks for an answer here; when it is given in one tab, the dialog closes in the others.
  review: async (event) => {
    if (event.done) { if (state.review?.board === event.id && !state.review.busy) state.review = null; return; }
    await outside.focus(event);
    await refreshBoards();
    const source = state.boards.find((item) => item.id === event.id);
    if (source) openReview(source);
  },
  recipe: () => refreshBoards(),
  // An alert was crossed, a recipe failed, or a data check started to fail. The desktop shows the same notice.
  alert: (event) => { toast(event.id === state.boardId ? event.text : `${event.title.replace(/^Morph: /, "")}: ${event.text}`, 9000); refreshBoards(); },
  // New rows arrived, but the board's saved queries no longer run on them: the board still shows the old rows.
  stale: (event) => toast(`The data of ${state.boards.find((board) => board.id === event.id)?.name || event.id} changed, but this board's queries no longer run on it, so it shows the rows from before: ${event.error}`),
};
if (!SHOT) listen(outside);

// The two calls of `morph shot`. First: wait until the board has drawn, say what does not show, and fix the board's
// height, so that the window can grow to show the detail section with every block in the size it has on a screen.
if (SHOT) {
  window.morphShot = async () => {
    const started = performance.now();
    let report = null;
    const drawn = () => { report = currentReport(); return report?.versions.length && report.tree.length && document.querySelector(".board .tile"); };
    while (!drawn()) {
      if (performance.now() - started > 15000) return { error: report?.error || "the board drew no block" };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const done = await settled(12000);
    const board = document.querySelector(".board");
    const look = { size: `${window.innerWidth}×${window.innerHeight}`, problems: [...programProblems(report, runtimes.get(report.board).errors), ...[...formatProblems(report.board), ...drawnFindings(board)].map(finding)] };
    // A date range shows other rows than the board was written for, so what it hides is not the board's fault.
    if (done && !report.range) await fetch("/api/health", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, version: report.versions.length - 1, problems: look.problems, looked: look.size }) }).catch(() => {});
    Object.assign(board.style, { height: `${board.offsetHeight}px`, flex: "none" });
    await nextTick();
    return { problems: look.problems, settled: done, height: document.querySelector(".page__scroll").scrollHeight };
  };
  // Second, in the grown window: where the top section, the detail section or one block stand.
  window.morphShotBoxes = async (block) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await settled(4000);
    const EDGE = 2;
    const around = (elements) => {
      const boxes = elements.filter(Boolean).map((element) => element.getBoundingClientRect());
      const [left, top, right, bottom] = [Math.min(...boxes.map((box) => box.left)), Math.min(...boxes.map((box) => box.top)), Math.max(...boxes.map((box) => box.right)), Math.max(...boxes.map((box) => box.bottom))];
      const [x, y] = [Math.max(left - EDGE, 0), Math.max(top - EDGE, 0)];
      return { x, y, width: Math.min(right + EDGE, window.innerWidth) - x, height: bottom + EDGE - y };
    };
    const tiles = [...document.querySelectorAll(".board .tile")];
    if (block) { const tile = tiles.find((item) => item.dataset.cell === block); return tile ? { [block]: around([tile]) } : {}; }
    const detail = tiles.filter((tile) => tile.dataset.section === "detail");
    return { top: around([document.querySelector(".report__head"), ...tiles.filter((tile) => !detail.includes(tile))]), ...(detail.length ? { detail: around([document.querySelector(".board__divider"), ...detail]) } : {}) };
  };
}

// A new board starts with a choice: the model proposes boards with different goals for this data, the
// person picks one and can add a few words, and only then the board is written.
const openPicker = (source) => {
  // With a board on screen, the first choice is to do that board again with its own goal.
  // A board that was written with no goal is described by what is on it: its title and its blocks.
  const report = state.reports[source.id];
  const titles = report ? blocksOf(report.tree).map((cell) => String(find(cell, "Card")?.p.title ?? cell.p.name.replace(/_/g, " "))) : [];
  const current = report?.versions.length ? source.app?.goal || { title: report.title || source.name, text: `${report.title || source.name}. Keep the subject of the current board. Blocks to include: ${titles.join(", ")}.` } : null;
  state.picker = reactive({ boardId: source.id, presets: [], questions: [], drafts: {}, loading: true, error: "", chosen: current ? "current" : -1, refine: "", current, scan: 0, open: false, instant: false });
  const picker = state.picker;
  // While the model reads the data, a highlight moves through the real tables, one at a time.
  // The full pass takes about 12 s, whatever the number of tables.
  const started = performance.now();
  const count = Math.max(source.tables?.length || 0, 1);
  const ticker = setInterval(() => {
    if (!picker.loading || state.picker !== picker) return clearInterval(ticker);
    picker.scan += 1;
    followScan();
  }, Math.min(1100, Math.max(260, 12000 / count)));
  fetch(`/api/presets?board=${encodeURIComponent(source.id)}`).then((response) => response.json()).then((body) => {
    picker.presets = body.presets || [];
    picker.questions = body.questions || [];
    picker.error = body.error || "";
  }).catch((error) => { picker.error = String(error?.message || error); }).finally(() => {
    // An answer from the cache comes back before the reading view shows: go to the strip with no motion.
    picker.instant = performance.now() - started < 260;
    picker.loading = false;
  });
};
const followScan = () => nextTick(() => {
  const scroll = document.querySelector(".reading__scroll");
  const lit = scroll?.querySelector(".rtable.is-lit");
  if (!lit || scroll.scrollHeight <= scroll.clientHeight) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroll.scrollTo({ top: lit.offsetTop - (scroll.clientHeight - lit.offsetHeight) / 2, behavior: still ? "auto" : "smooth" });
});
const createBoard = async () => {
  const picker = state.picker;
  const source = state.boards.find((item) => item.id === picker?.boardId);
  if (!picker || !source) return;
  const again = picker.chosen === "current" ? picker.current : null;
  const preset = again ? null : picker.presets[picker.chosen];
  const extra = picker.refine.trim();
  if (!preset && !again && !extra) return;
  // Doing the current board again keeps its goal; the words the person adds now replace earlier added words.
  const kept = again ? again.text.replace(/\s*The person added: [\s\S]*$/, "") : "";
  const goal = [again ? kept : preset ? presetBrief(preset) : "", extra ? `The person added: ${extra}` : ""].filter(Boolean).join(" ");
  const goalTitle = again ? again.title : preset ? preset.title : "Your own goal";
  // Facts about the data that only the person knows: saved as rules before the first word of the board is written.
  // A question left open is "You choose": the recommended option, kept as an assumption.
  if (picker.questions.length) await sendAnswers(source.id, picker.questions.map((question) => ({ ...question, stage: "before" })), picker.questions.map((question) => answerOf(question, picker.drafts[question.id])));
  state.picker = null;
  try { localStorage.removeItem(`morph-layout-${source.id}`); } catch { /* private mode */ }
  if (source.app || state.reports[source.id]) await fetch(`/api/app?board=${encodeURIComponent(source.id)}`, { method: "DELETE" }).catch(() => {});
  source.app = null;
  write(newReport(source), { goal, goalTitle });
  source.app = { name: source.name, goal: goal ? { title: goalTitle, text: goal } : null };
};
const rebuild = (source) => openPicker(source);
// With the setting "start now", a dropped file becomes a board at once: Morph picks the goal itself.
const startNow = (source, at) => {
  swarm.sink(document.querySelector(".connect"), at);
  state.boardId = source.id;
  state.creating = false;
  state.picker = null;
  try { localStorage.setItem("morph-board", source.id); localStorage.removeItem(`morph-layout-${source.id}`); } catch { /* private mode */ }
  const report = newReport(source);
  write(report);
  source.app = { name: source.name };
  const turn = runtimes.get(source.id).turn;
  nextTick(() => {
    const page = document.querySelector(".canvas");
    const box = page?.getBoundingClientRect();
    if (page) turn.poured = swarm.pour(page, at || { x: box.left + box.width / 2, y: box.top + box.height / 2 }, source.tables.reduce((sum, table) => sum + table.rows, 0));
  });
};

const selectBoard = (source) => {
  state.boardId = source.id;
  state.creating = false;
  state.typing = null;
  state.inspect = null;
  state.dataOpen = false;
  try { localStorage.setItem("morph-board", source.id); } catch { /* private mode */ }
  if (!SHOT) fetch(`/api/boards/${encodeURIComponent(source.id)}/meta`, { method: "POST", body: JSON.stringify({ opened: true }) }).catch(() => {});
  if (state.reports[source.id]) return;
  state.picker = null;
  if (source.app) load(source);
  else if (source.tables?.length && !SHOT) openPicker(source);
  nextTick(() => document.querySelector(".page__scroll")?.scrollTo({ top: 0 }));
};

// A file goes into a board (`into`: its tables are added or replaced, its saved queries run again), or
// starts a new board. A file dropped on a board that came from a file of the same name updates that board.
// `at` is where the file was dropped; `from` is where the chameleon takes a file that was chosen in the dialog.
const upload = async (file, into = null, at = null, from = at) => {
  if (!file || state.uploading) return;
  const current = currentBoard();
  const target = into || (!state.creating && current && Object.values(current.origins || {}).some((origin) => origin.kind === "file" && origin.from === file.name) ? current.id : null);
  state.uploading = true;
  // Claude reads what Morph cannot: that takes longer, and the page says so.
  state.learning = !/\.(csv|tsv|json|jsonl|ndjson|parquet|pq|sqlite3?|db|duckdb)$/i.test(file.name);
  try {
    const form = new FormData();
    form.append("file", file);
    if (!target && state.newName.trim()) form.append("name", state.newName.trim());
    const bite = catchAt(from);
    const response = await fetch(`/api/upload${target ? `?board=${encodeURIComponent(target)}` : ""}`, { method: "POST", body: form });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Import failed");
    await bite;
    state.newName = "";
    const known = state.boards.some((source) => source.id === body.id);
    state.boards = known ? state.boards.map((source) => (source.id === body.id ? body : source)) : [...state.boards, body];
    const source = state.boards.find((item) => item.id === body.id);
    if (body.refreshed) {
      // New rows for a board that has a program: same layout, new numbers.
      state.boardId = source.id;
      const report = state.reports[source.id];
      if (report) report.flash = true;
      await load(source, Boolean(report));
      setTimeout(() => { const current = state.reports[source.id]; if (current && !current.busy) current.flash = false; }, 2600);
      toast(`Updated from ${file.name}: ${plural(body.refreshed.queries, "query", "queries")} ran again in ${body.refreshed.ms} ms. No model call.`);
    } else if (target && state.reports[source.id]?.versions.length) {
      toast(`${file.name} added to ${source.name}.`);
    } else {
      delete state.reports[source.id];
      if (state.meta?.start === "now") startNow(source, at);
      else selectBoard(source);
      if (body.note) toast(body.note, 9000);
    }
  } catch (error) {
    toast(String(error?.message || error));
  }
  state.uploading = false;
};

// ---------- boards: new, rename, pin, delete ----------

const newBoard = () => { state.creating = true; state.picker = null; state.boardMenu = null; state.newName = ""; };
// A new board on a copy of another board's data. It starts with the goal picker, like a new file.
const copyBoard = async (source) => {
  const name = state.newName.trim() || `${source.name} 2`;
  const response = await fetch("/api/boards", { method: "POST", body: JSON.stringify({ name, from: source.id }) });
  const body = await response.json();
  if (!response.ok) { toast(body.error || "The board was not made."); return; }
  state.newName = "";
  await refreshBoards();
  const made = state.boards.find((board) => board.id === body.id);
  if (made) selectBoard(made);
};
const setBoardMeta = async (source, change) => {
  const response = await fetch(`/api/boards/${encodeURIComponent(source.id)}/meta`, { method: "POST", body: JSON.stringify(change) });
  const body = await response.json();
  if (!response.ok) { toast(body.error || "The board was not changed."); return; }
  Object.assign(source, { name: body.name, pinned: body.pinned });
  state.boards = ordered(state.boards);
};
const renameBoard = (source) => {
  const name = state.renaming?.text.trim();
  state.renaming = null;
  if (name && name !== source.name) setBoardMeta(source, { name });
};
const deleteBoard = async (source) => {
  state.boardMenu = null;
  if (!window.confirm(`Delete the board "${source.name}" and its data? Its folder goes to the trash in Morph's home.`)) return;
  const response = await fetch(`/api/boards/${encodeURIComponent(source.id)}`, { method: "DELETE", body: "{}" });
  if (!response.ok) { toast((await response.json().catch(() => ({}))).error || "The board was not deleted."); return; }
  forgetBoard(source.id);
};

// ---------- view ----------

const hue = (text) => { let value = 7; for (const char of String(text)) value = (value * 31 + char.charCodeAt(0)) % 360; return value; };
// Each board has its own mark: nine dots, mirrored left to right, in two colours of the chart palette.
const Marble = (name, size = 22) => {
  const seed = hue(name) * 2654435761 % 4096, inks = colors().palette, main = inks[seed % 5], second = inks[(seed % 5 + 1 + (seed >> 3) % 3) % 6];
  const dots = [];
  for (let row = 0; row < 3; row += 1) for (let column = 0; column < 3; column += 1) {
    const bit = row * 2 + (column === 1 ? 1 : 0), on = row === 1 && column === 1 ? true : (seed >> bit) & 1;
    dots.push(h("circle", { cx: 2.4 + column * 3.6, cy: 2.4 + row * 3.6, r: on ? 1.65 : 0.7, fill: on ? (column === 1 ? second : main) : "currentColor", opacity: on ? 1 : 0.35 }));
  }
  return h("svg", { class: "marble", viewBox: "0 0 12 12", width: size, height: size, "aria-hidden": "true" }, dots);
};
const Loader = (label) => h("span", { class: "loader", role: "status", "aria-label": label || "Working" }, Array.from({ length: 9 }, (_, index) => h("i", { style: { animationDelay: `${((index % 3) + Math.floor(index / 3)) * 0.11}s` } })));
// The file is fetched, not linked: a plain link cannot send the token, so the server refuses it.
const exportBoard = async (report) => {
  if (state.exporting) return;
  state.exporting = true;
  try {
    const response = await fetch(`/api/export?board=${encodeURIComponent(report.board)}&version=${report.current}&theme=${theme.mode}&layout=${encodeURIComponent(JSON.stringify(report.layout))}`);
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Server error ${response.status}`);
    const url = URL.createObjectURL(await response.blob());
    const link = Object.assign(document.createElement("a"), { href: url, download: `${report.board}-report.html` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    toast(`The board was not exported: ${String(error?.message || error)}`);
  }
  state.exporting = false;
};
const SelectionChip = (report) => (report.selection ? h("button", { type: "button", class: "selection", title: "Clear the filter", onClick: () => { if (report.selection.onClear?.__fn !== undefined) runtimes.get(report.board)?.sandbox.send({ type: "event", id: report.selection.onClear.__fn, args: [], render: runtimes.get(report.board).render }); } }, [
  h("span", { class: "selection__label" }, String(report.selection.label ?? "Filter")), h("b", String(report.selection.value)), icon("close", 12),
]) : null);
// Undo and redo say what they take back: the words of the request that made the version.
const asked = (report, index) => { const text = report.versions[index]?.question; return text ? `: ${text.length > 60 ? `${text.slice(0, 60)}…` : text}` : ""; };
const History = (report) => h("div", { class: "history", role: "group", "aria-label": "Changes" }, [
  h("button", { type: "button", class: "history__step", disabled: report.busy || report.current <= 0, "aria-label": "Undo", title: `Undo${asked(report, report.current)} (⌘Z)`, onClick: () => travel(report, report.current - 1) }, icon("undo", 16)),
  h("button", { type: "button", class: "history__step", disabled: report.busy || report.current >= report.versions.length - 1, "aria-label": "Redo", title: `Redo${asked(report, report.current + 1)} (⇧⌘Z)`, onClick: () => travel(report, report.current + 1) }, icon("redo", 16)),
]);

// The bar has two ends. On the left, what you look at: the board's own title, which opens the list of boards.
// On the right, what you use while you read: undo, the period, export. Everything rarer is in one menu, in words.
const DATA_NEEDS = { stale: "A table shows old rows", alert: "An alert needs a look", waiting: "A recipe waits for you" };
const needText = (source, mark) => { const count = waitingRecipes(source).length; return mark === "waiting" && count > 1 ? `${count} recipes wait for you` : DATA_NEEDS[mark]; };
const openBoards = () => { const next = state.boardMenu ? null : { query: "", at: -1 }; closeSheets(); state.boardMenu = next; };
const openMore = () => { const next = !state.moreOpen; closeSheets(); state.moreOpen = next; };

const TopBar = () => {
  const report = currentReport();
  const ready = report && report.versions.length > 0;
  if (viewport.compact) return CompactBar(report, ready);
  const source = state.creating ? null : currentBoard();
  const mark = dataMark(source);
  const title = source ? report?.title || source.name : "Morph";
  // The board's name leads the second line when the title says something else, so the list and the bar can be matched.
  const about = source ? [report?.title && report.title !== source.name ? source.name : null, report?.title ? report.note : sourceMeta(source)].filter(Boolean) : [];
  return h("header", { class: "bar" }, [
    h("div", { class: "bar__left" }, [
      h("button", { type: "button", class: ["boardname", state.boardMenu && "is-active"], "aria-haspopup": "dialog", "aria-expanded": Boolean(state.boardMenu), title: "Boards (B)", onClick: openBoards }, [
        source ? Marble(source.id, 34) : null,
        h("span", { class: "boardname__text" }, [
          h("span", { class: "boardname__title" }, [h("span", { class: "boardname__words" }, title), h("span", { class: "boardname__open" }, icon("chevron", 14))]),
          about.length ? h("span", { class: "boardname__note", key: about.join() }, about.map((text, index) => h("span", { class: index === 0 && about.length > 1 ? "boardname__board" : null }, text))) : null,
        ]),
      ]),
      Object.values(state.reports).some((item) => item.busy && item.board !== state.boardId) ? h("span", { class: "bar__busy", title: "Morph writes another board" }, Loader("Writing another board")) : null,
      state.boardMenu ? h("div", { class: "menu menu--boards", role: "dialog", "aria-label": "Boards" }, BoardList(true)) : null,
    ]),
    h("div", { class: "bar__right" }, [
      report ? SelectionChip(report) : null,
      report && report.versions.length > 1 ? History(report) : null,
      ready && source?.dates?.min ? h("div", { class: "rangebox" }, [
        h("button", { type: "button", class: ["btn btn--quiet", (report.range || state.ranging?.target === "board") && "is-active"], disabled: report.busy, title: "The period that the whole board shows", onClick: () => openRange("board", report.range, source.dates) }, [icon("calendar", 15), rangeLabel(report.range)]),
        state.ranging?.target === "board" ? RangePop(source.dates, report.range, (range) => applyRange(report, range), false) : null,
      ]) : null,
      mark ? h("button", { type: "button", class: "btn btn--alert", onClick: () => { if (mark === "waiting") { openReview(source); return; } const next = !state.dataOpen; closeSheets(); state.dataOpen = next; } }, [icon("warning", 15), needText(source, mark)]) : null,
      ready ? (report.busy
        ? h("button", { type: "button", class: "btn btn--primary", disabled: true }, "Export")
        : h("button", { type: "button", class: "btn btn--primary", disabled: state.exporting, onClick: () => exportBoard(report), title: "One HTML file with the board and its data. It works offline." }, "Export")) : null,
      h("div", { class: "rangebox databox morebox" }, [
        h("button", { type: "button", class: ["iconbtn iconbtn--more", (state.moreOpen || state.dataOpen || state.rulesOpen) && "is-active"], "aria-label": "More", title: "More", "aria-haspopup": "dialog", "aria-expanded": state.moreOpen, onClick: openMore }, icon("more", 18)),
        state.moreOpen ? h("div", { class: "menu menu--more", role: "dialog", "aria-label": "More" }, MoreList(report, ready)) : null,
        state.dataOpen && source ? DataPop(source) : null,
        state.rulesOpen && report ? RulesPop(report) : null,
      ]),
    ]),
  ]);
};

// ---------- small screens: a compact bar, and sheets in place of popovers ----------

// On a small screen a popover is a sheet from the bottom edge. It is placed on <body>, so no parent (the
// blurred bar, a block with size containment) can clip it or pin it. A tap on the scrim closes it.
const closeSheets = () => {
  Object.assign(state, { moreOpen: false, blockMenu: null, dataOpen: false, rulesOpen: false, ranging: null, inspect: null, define: null, boardMenu: null, renaming: null });
  if (state.typing?.startsWith?.("fix:")) state.typing = null;
};
const Sheet = (label, content) => h(Teleport, { to: "body" }, h("div", { class: "sheet" }, [
  h("div", { class: "sheet__scrim", "aria-hidden": "true", onClick: closeSheets }),
  h("div", { class: "sheet__panel", role: "dialog", "aria-modal": "true", "aria-label": label }, [h("span", { class: "sheet__grip", "aria-hidden": "true" }), content]),
]));
const SheetItem = (iconName, label, onClick, { after = null, danger = false, disabled = false, meta = null } = {}) => h("button", { type: "button", class: ["sheetmenu__item", danger && "is-danger"], disabled, onClick }, [
  h("span", { class: "sheetmenu__icon" }, icon(iconName, 15)),
  h("span", { class: "sheetmenu__label" }, [label, meta ? h("small", meta) : null]),
  after,
]);

const CompactBar = (report, ready) => {
  const source = currentBoard();
  const mark = dataMark(source);
  const switching = Boolean(state.boardMenu);
  return h("header", { class: "bar bar--compact" }, [
    h("button", { type: "button", class: ["switcher", switching && "is-active"], "aria-haspopup": "dialog", "aria-expanded": switching, "aria-label": `Boards. Open: ${state.creating ? "New board" : source?.name || "none"}`, onClick: openBoards }, [
      state.creating || !source ? null : Marble(source.id, 20),
      h("span", { class: "switcher__name" }, state.creating ? "New board" : source?.name || "Morph"),
      Object.values(state.reports).some((item) => item.busy) ? Loader("Writing") : null,
      icon("chevron", 13),
    ]),
    h("div", { class: "bar__right" }, [
      report && ready && source?.dates?.min ? h("button", { type: "button", class: ["btn btn--range", report.range && "is-active"], disabled: report.busy, "aria-label": `Date range: ${rangeLabel(report.range)}`, onClick: () => openRange("board", report.range, source.dates) }, [icon("calendar", 14), h("span", { class: "btn__label" }, rangeLabel(report.range))]) : null,
      h("button", { type: "button", class: ["iconbtn iconbtn--more", state.moreOpen && "is-active"], "aria-label": mark ? "More (the data needs a look)" : "More", "aria-haspopup": "dialog", "aria-expanded": state.moreOpen, onClick: () => { state.moreOpen = !state.moreOpen; } }, [icon("more", 18), mark ? h("span", { class: ["databox__dot", "iconbtn__dot", `is-${mark}`], "aria-hidden": "true" }) : null]),
    ]),
    switching ? Sheet("Boards", BoardList(false)) : null,
    state.moreOpen ? Sheet("More", MoreList(report, ready)) : null,
    state.ranging?.target === "board" && report && source?.dates?.min ? Sheet("Date range of the board", RangePop(source.dates, report.range, (range) => applyRange(report, range), false)) : null,
    state.dataOpen && source ? Sheet("Data of this board", DataPop(source)) : null,
    state.rulesOpen && report ? Sheet("Rules for this data", RulesPop(report)) : null,
  ]);
};

// The boards, for the popover of the bar and for the sheet of a small screen: find, open, rename, pin, delete, make one.
const found = () => { const words = (state.boardMenu?.query || "").trim().toLowerCase(); return ordered(state.boards).filter((source) => !words || source.name.toLowerCase().includes(words)); };
const BoardList = (wide) => {
  const active = state.creating ? null : currentBoard(), menu = state.boardMenu, list = found();
  const go = (source) => { closeSheets(); if (state.creating || source.id !== state.boardId) selectBoard(source); };
  const move = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); menu.at = (menu.at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % Math.max(list.length, 1); nextTick(() => document.querySelector(".boardrow.is-near")?.scrollIntoView({ block: "nearest" })); }
    if (event.key === "Enter") { event.preventDefault(); const source = list[Math.max(menu.at, 0)]; if (source) go(source); }
  };
  return h("div", { class: "sheetmenu" }, [
    wide || state.boards.length > 7 ? h("label", { class: "boardfind" }, [icon("search", 15), h("input", { type: "text", value: menu.query, placeholder: `Find one of ${plural(state.boards.length, "board")}`, "aria-label": "Find a board", autocomplete: "off", spellcheck: "false", onInput: (event) => { menu.query = event.target.value; menu.at = menu.query ? 0 : -1; }, onKeydown: move, onVnodeMounted: (vnode) => { if (wide) vnode.el.focus(); } })]) : h("p", { class: "sheetmenu__title" }, "Boards"),
    h("div", { class: "sheetmenu__list" }, list.length ? list.map((source, index) => {
      const on = source.id === active?.id;
      if (state.renaming?.id === source.id) {
        return h("form", { class: "sheetmenu__item is-active", key: `${source.id}-name`, onSubmit: (event) => { event.preventDefault(); renameBoard(source); } }, [
          Marble(source.id, 24),
          h("input", { class: "sheetmenu__input", value: state.renaming.text, "aria-label": "Board name", maxlength: 60, autocomplete: "off", spellcheck: "false", enterkeyhint: "done", onInput: (event) => { state.renaming.text = event.target.value; }, onKeydown: (event) => { if (event.key === "Escape") { event.stopPropagation(); state.renaming = null; } }, onBlur: () => renameBoard(source), onVnodeMounted: (vnode) => { vnode.el.focus(); vnode.el.select(); } }),
        ]);
      }
      const tool = (name, label, action, danger) => h("button", { type: "button", class: ["boardrow__tool", danger && "is-danger"], "aria-label": `${label}: ${source.name}`, title: label, onClick: action }, icon(name, 14));
      return h("div", { class: ["boardrow", on && "is-active", index === menu.at && "is-near"], key: source.id }, [
        h("button", { type: "button", class: "sheetmenu__item", "aria-current": on ? "page" : undefined, onClick: () => go(source) }, [
          Marble(source.id, 24),
          h("span", { class: "sheetmenu__label" }, [source.name, h("small", source.tables?.length ? sourceMeta(source) : "No data yet")]),
          source.pinned ? h("span", { class: "tab__pin", "aria-label": "Pinned" }, icon("pin", 12)) : null,
          state.reports[source.id]?.busy ? Loader("Writing") : on ? h("span", { class: "sheetmenu__check" }, icon("check", 15)) : null,
        ]),
        wide ? h("span", { class: "boardrow__tools" }, [
          tool("pencil", "Rename", () => { state.renaming = { id: source.id, text: source.name }; }),
          tool("pin", source.pinned ? "Unpin" : "Pin to the top", () => setBoardMeta(source, { pinned: !source.pinned })),
          tool("trash", "Delete", () => { closeSheets(); deleteBoard(source); }, true),
        ]) : null,
      ]);
    }) : h("p", { class: "rulespop__note" }, "No board has that name.")),
    h("button", { type: "button", class: "newboard", onClick: () => { closeSheets(); newBoard(); } }, [icon("plus", 15), "New board"]),
    !wide && active ? h("div", { class: "sheetmenu__group" }, [
      h("p", { class: "sheetmenu__title" }, active.name),
      SheetItem("pencil", "Rename", () => { state.renaming = { id: active.id, text: active.name }; }),
      SheetItem("pin", active.pinned ? "Unpin" : "Pin to the top", () => setBoardMeta(active, { pinned: !active.pinned })),
      SheetItem("trash", "Delete board…", () => { closeSheets(); deleteBoard(active); }, { danger: true }),
    ]) : null,
  ]);
};

const MoreList = (report, ready) => {
  const source = state.creating ? null : currentBoard();
  const mark = dataMark(source);
  const then = (action) => () => { state.moreOpen = false; action(); };
  return h("div", { class: "sheetmenu" }, [
    viewport.compact && report && report.versions.length > 1 ? h("div", { class: "sheetmenu__version" }, [
      h("span", { class: "sheetmenu__label" }, ["Undo or redo", h("small", `Change ${report.current + 1} of ${report.versions.length}`)]),
      History(report),
    ]) : null,
    source ? SheetItem("database", "Data", then(() => { state.dataOpen = true; }), { meta: mark ? needText(source, mark) : source.tables?.length ? sourceMeta(source) : "No tables yet", after: mark ? h("span", { class: ["databox__dot", `is-${mark}`], "aria-hidden": "true" }) : null }) : null,
    report && ready && report.rules.length ? SheetItem("check", plural(report.rules.length, "rule"), then(() => { state.rulesOpen = true; }), { meta: "Definitions you set for this data" }) : null,
    viewport.compact && report ? (ready && !report.busy
      ? SheetItem("upload", "Export", then(() => exportBoard(report)), { meta: "One HTML file that works offline" })
      : SheetItem("upload", "Export", null, { disabled: true })) : null,
    report && ready && !report.busy && source ? SheetItem("refresh", "Start this board over", then(() => rebuild(source)), { meta: "Same data, another direction" }) : null,
    report ? SheetItem("code", state.showCode ? "Hide the program" : "Show the program", then(() => { state.showCode = !state.showCode; }), { meta: "What the model wrote" }) : null,
    source || report ? h("div", { class: "sheetmenu__sep", role: "separator" }) : null,
    SheetItem(theme.mode === "dark" ? "sun" : "moon", theme.mode === "dark" ? "Light theme" : "Dark theme", () => setTheme(theme.mode === "dark" ? "light" : "dark")),
  ]);
};

// ---------- the board's data: its tables and where each came from ----------
const ORIGINS = { file: "File", pushed: "Pushed", recipe: "Recipe", copy: "Copied", lookup: "Editable" };

// ---------- an editable lookup table: the person fixes a mapping (merchant → category) with no model ----------
const EDIT_ROWS = 2000;
const editTable = async (source, name) => {
  state.dataOpen = false;
  state.editing = { board: source.id, table: name, columns: [], numeric: [], rows: [], loading: true, saving: false, error: "" };
  try {
    const response = await fetch("/api/query", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: source.id, sql: `select * from "${name.replace(/"/g, '""')}"`, range: "own", limit: EDIT_ROWS }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The table did not load.");
    if (result.row_count > EDIT_ROWS) throw new Error(`${name} has ${result.row_count} rows: too many to edit here.`);
    // A column of numbers stays numbers when it is saved again.
    const numeric = result.columns.map((_, index) => result.rows.length > 0 && result.rows.every((row) => row[index] === null || typeof row[index] === "number"));
    Object.assign(state.editing, { columns: result.columns, numeric, rows: result.rows.map((row) => row.map((value) => (value === null || value === undefined ? "" : String(value)))), loading: false });
  } catch (error) {
    Object.assign(state.editing, { loading: false, error: String(error.message || error) });
  }
};
const saveTable = async () => {
  const editing = state.editing;
  if (!editing || editing.saving) return;
  const rows = editing.rows.filter((row) => row.some((value) => value.trim() !== "")).map((row) => Object.fromEntries(editing.columns.map((column, index) => {
    const text = row[index].trim();
    return [column, text === "" ? null : editing.numeric[index] && Number.isFinite(Number(text)) ? Number(text) : text];
  })));
  if (!rows.length) { editing.error = "A table needs at least one row."; return; }
  editing.saving = true;
  editing.error = "";
  try {
    const response = await fetch(`/api/data?board=${encodeURIComponent(editing.board)}&table=${encodeURIComponent(editing.table)}&format=json&editable=1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: JSON.stringify(rows) }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The table was not saved.");
    state.editing = null;
    toast(result.refreshed?.error ? `Saved, but the board's queries no longer run: ${result.refreshed.error}` : `Saved ${rowsText(result.rows)} in ${editing.table}${result.refreshed?.queries ? "; the board is up to date" : ""}.`);
  } catch (error) {
    editing.saving = false;
    editing.error = String(error.message || error);
  }
};
const EditDialog = () => {
  const editing = state.editing;
  const close = () => { state.editing = null; };
  const cell = (rowIndex, index) => h("input", {
    class: "tableedit__input", value: editing.rows[rowIndex][index], "aria-label": `${editing.columns[index]}, row ${rowIndex + 1}`, inputmode: editing.numeric[index] ? "decimal" : undefined,
    onInput: (event) => { editing.rows[rowIndex][index] = event.target.value; },
  });
  return h("div", { class: "modal", onPointerdown: (event) => { if (event.target === event.currentTarget) close(); } }, h("div", { class: "modal__box tableedit", role: "dialog", "aria-modal": "true", "aria-label": `Edit ${editing.table}` }, [
    h("h3", { class: "modal__title" }, `Edit ${editing.table}`),
    h("p", { class: "modal__text" }, "Change a value, add a row or remove one. Save replaces the table, and the board's queries run again with no model."),
    editing.loading ? Loader("Loading") : editing.columns.length ? h("div", { class: "tableedit__wrap" }, h("table", { class: "tableedit__table" }, [
      h("thead", h("tr", [...editing.columns.map((column) => h("th", column)), h("th", { "aria-label": "Remove" })])),
      h("tbody", editing.rows.map((row, rowIndex) => h("tr", { key: rowIndex }, [
        ...row.map((_, index) => h("td", cell(rowIndex, index))),
        h("td", h("button", { type: "button", class: "btn btn--sm btn--flat", "aria-label": `Remove row ${rowIndex + 1}`, onClick: () => editing.rows.splice(rowIndex, 1) }, icon("close", 12))),
      ]))),
    ])) : null,
    editing.error ? h("p", { class: "modal__text tableedit__error", role: "alert" }, editing.error) : null,
    h("div", { class: "modal__actions" }, [
      editing.columns.length ? h("button", { type: "button", class: "btn", style: { marginRight: "auto" }, onClick: () => editing.rows.push(editing.columns.map(() => "")) }, [icon("plus", 12), "Add a row"]) : null,
      h("button", { type: "button", class: "btn", onClick: close }, "Cancel"),
      h("button", { type: "button", class: "btn btn--primary", disabled: editing.loading || editing.saving || !editing.columns.length, onClick: saveTable }, editing.saving ? "Saving…" : "Save"),
    ]),
  ]));
};
const ago = (iso) => {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "just now";
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.round(minutes)} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 60 / 24)} d ago`;
};
// A recipe needs the person once. Approve sends the hash of exactly the command on the screen, so a command that
// changed since then is refused by the server.
const recipeCall = async (source, recipe, action, body = {}, quiet = false) => {
  const response = await fetch(`/api/boards/${encodeURIComponent(source.id)}/recipes/${encodeURIComponent(recipe.id)}${action ? `/${action}` : ""}`, { method: action ? "POST" : "DELETE", body: JSON.stringify(body) }).catch(() => null);
  const result = await response?.json().catch(() => ({})) ?? {};
  if (quiet) return Boolean(response?.ok);
  if (!response?.ok) toast(result.error || result.recipe?.lastError || "The recipe did not change.");
  await refreshBoards();
  return Boolean(response?.ok);
};
// Approval happens in Morph's own dialog, not window.confirm: the browser may cut a long text there. One dialog
// shows every recipe that waits, each command whole, written so hidden characters show as \xNN. It holds a copy of the
// recipes as they were when it opened: what the person reads never changes under their eyes, and never under a click.
let armTimer = 0;
const openReview = (source, only = null) => {
  const recipes = waitingRecipes(source).filter((recipe) => !only || recipe.id === only).map((recipe) => ({ ...recipe }));
  closeSheets();
  if (!recipes.length) { state.review = null; return; }
  const key = (list) => list.map((recipe) => `${recipe.id}:${recipe.hash}:${recipe.every}:${recipe.format}`).join();
  if (state.review?.board === source.id && key(state.review.recipes) === key(recipes)) return;
  // The command line can open this dialog while the person clicks elsewhere: that click must not approve.
  state.review = { board: source.id, name: source.name, recipes, off: {}, armed: false, busy: false };
  clearTimeout(armTimer);
  armTimer = setTimeout(() => { if (state.review) state.review.armed = true; }, 800);
};
// The command line (morph recipe review) waits for the answer, also when the answer is no.
const endReview = () => {
  const review = state.review;
  state.review = null;
  if (review) fetch(`/api/boards/${encodeURIComponent(review.board)}/recipes/review/done`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
};
const approveReviewed = async () => {
  const review = state.review;
  if (!review?.armed || review.busy) return;
  review.busy = true;
  const picked = review.recipes.filter((recipe) => !review.off[recipe.id]);
  const refused = [];
  for (const recipe of picked) if (!(await recipeCall({ id: review.board }, recipe, "approve", { hash: recipe.hash }, true))) refused.push(recipe.table);
  await refreshBoards();
  if (refused.length) toast(`Not approved: ${refused.join(", ")}. The command changed since it was shown, or the server did not answer. Review it again.`, 9000);
  else toast(`${plural(picked.length, "recipe")} approved. The first run starts now.`);
  if (state.review === review) endReview();
};
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const visible = (text) => [...String(text)].map((char) => (char === "\n" || char === "\t" || !HIDDEN.test(char) ? char : `\\u{${char.codePointAt(0).toString(16)}}`)).join("");
const recipeFacts = (recipe) => `every ${recipe.every} · ${recipe.format}, ${recipe.mode === "append" ? "adds to" : "replaces"} the table`;
const ReviewItem = (review, { recipe, own }, several, members) => h("div", { class: ["review__item", review.off[recipe.id] && "is-off"], key: recipe.id }, [
  h(several ? "label" : "div", { class: "review__head" }, [
    several ? h("input", { type: "checkbox", checked: !review.off[recipe.id], disabled: review.busy, onChange: (event) => { review.off[recipe.id] = !event.target.checked; } }) : null,
    h("span", { class: "review__words" }, [
      h("span", { class: "review__name" }, recipe.table),
      h("span", { class: "review__facts" }, `${recipeFacts(recipe)}${recipe.approval === "changed" ? " · changed since you approved it" : ""}`),
    ]),
  ]),
  members.length > 1
    ? own.length ? own.map(({ line, text }, at) => {
      const [before, different, after] = markDifference(text, members.filter((member) => member.recipe !== recipe).map((member) => member.own[at].text));
      return h("pre", { class: "modal__command", key: line }, [h("span", { class: "review__line" }, `line ${line}`), visible(before), different ? h("mark", { class: "review__mark" }, visible(different)) : null, visible(after)]);
    }) : h("p", { class: "review__facts" }, "Exactly the shared command.")
    : h("pre", { class: "modal__command" }, visible(recipe.command)),
]);
const ReviewDialog = () => {
  const review = state.review;
  const several = review.recipes.length > 1;
  const picked = review.recipes.filter((recipe) => !review.off[recipe.id]).length;
  const title = several ? `Approve ${review.recipes.length} recipes?` : `Approve the recipe for ${review.recipes[0].table}?`;
  return h("div", { class: "modal", onPointerdown: (event) => { if (event.target === event.currentTarget && !review.busy) endReview(); } }, h("div", { class: "modal__box review", role: "dialog", "aria-modal": "true", "aria-label": title }, [
    h("h3", { class: "modal__title" }, title),
    h("div", { class: "review__body", tabindex: 0, "aria-label": "Commands" }, [
    h("p", { class: "modal__text" }, `${several ? "These commands run" : "This command runs"} on a timer on this computer with your rights, until you remove the ${several ? "recipes" : "recipe"}. Read ${several ? "each one" : "all of it"} before you approve. Board: ${review.name}.`),
    groupRecipes(review.recipes).map((group, index) => h("section", { class: "review__group", key: index }, [
      group.members.length > 1 ? [
        h("div", { class: "modal__label" }, `The same in ${group.members.map((member) => member.recipe.table).join(", ")}`),
        h("pre", { class: "modal__command" }, group.lines.map((line, at) => [at ? "\n" : "", line === null ? h("span", { class: "review__gap" }, `line ${at + 1} differs: see each table below`) : visible(line)])),
      ] : null,
      group.members.map((member) => ReviewItem(review, member, several, group.members)),
      h("div", { class: "review__facts" }, `Runs in ${visible(group.cwd)}`),
    ])),
    ]),
    h("div", { class: "modal__actions review__actions" }, [
      h("button", { type: "button", class: "btn", disabled: review.busy, onClick: endReview, onVnodeMounted: (vnode) => vnode.el.focus({ preventScroll: true }) }, "Cancel"),
      h("button", { type: "button", class: "btn btn--primary", disabled: !review.armed || review.busy || !picked, onClick: approveReviewed }, review.busy ? "Approving…" : several ? `Approve ${picked} and run` : "Approve and run"),
    ]),
  ]));
};
const removeRecipe = (source, recipe) => {
  if (window.confirm(`Remove the recipe for ${recipe.table}? The table keeps its last rows.`)) recipeCall(source, recipe, "");
};
const APPROVAL = { unapproved: "Not approved yet: it does not run", changed: "Changed since its approval: it does not run" };
// An approved recipe is one quiet line; its command and buttons open on a click. One that waits or fails says so at once.
const RecipeView = (source, recipe) => {
  const key = `${source.id}/${recipe.id}`, waiting = recipe.approval !== "approved", open = state.recipeOpen === key;
  if (!waiting && !recipe.stale && !open) return null;
  return h("div", { class: ["recipe", waiting && "is-waiting", recipe.stale && "is-stale"] }, [
    waiting ? h("span", { class: "recipe__meta" }, APPROVAL[recipe.approval]) : null,
    open ? [
      h("pre", { class: "recipe__command" }, visible(recipe.command)),
      h("span", { class: "recipe__meta" }, `${recipe.format}, ${recipe.mode} · in ${recipe.cwd}`),
      waiting ? null : h("span", { class: "recipe__meta" }, `Approved in the ${recipe.approvedBy === "cli" ? "terminal" : "page"} ${ago(recipe.approvedAt)}`),
    ] : null,
    recipe.lastRun && (open || recipe.lastError) ? h("span", { class: ["recipe__meta", recipe.lastError && "recipe__error"] }, recipe.lastError ? `Last run failed ${ago(recipe.lastRun)}, so the table keeps its old rows: ${recipe.lastError}` : `Last run ${ago(recipe.lastRun)} · ${rowsText(recipe.rows ?? 0)}`) : null,
    h("div", { class: "recipe__actions" }, [
      waiting
        ? h("button", { type: "button", class: "btn btn--sm", onClick: () => openReview(source, recipe.id) }, "Review…")
        : h("button", { type: "button", class: "btn btn--sm", onClick: () => recipeCall(source, recipe, "run") }, "Run now"),
      h("button", { type: "button", class: "btn btn--sm", onClick: () => removeRecipe(source, recipe) }, "Remove"),
    ]),
  ]);
};
// An alert is added from the terminal or by Claude; the page shows its state and can remove it.
const removeAlert = async (source, alert) => {
  if (!window.confirm(`Remove the alert "${alert.name}"?`)) return;
  const response = await fetch(`/api/boards/${encodeURIComponent(source.id)}/alerts/${encodeURIComponent(alert.id)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" });
  if (!response.ok) toast((await response.json().catch(() => ({}))).error || "The alert was not removed.");
  await refreshBoards();
};
const AlertView = (source, alert) => h("div", { class: "datapop__item", key: `alert-${alert.id}` }, [
  h("span", { class: "datapop__name" }, [alert.name, alert.state !== "ok" ? h("span", { class: "datapop__stale" }, alert.state === "crossed" ? "crossed" : "broken") : null]),
  h("span", { class: "datapop__meta" }, alert.state === "broken" ? `Cannot be checked: ${alert.error}` : `Now ${num(alert.value)} · notice when ${alert.when} ${num(alert.limit)}`),
  h("div", { class: "recipe__actions" }, h("button", { type: "button", class: "btn btn--sm", onClick: () => removeAlert(source, alert) }, "Remove")),
]);
// A healthy board shows a plain button; a stale table, a crossed alert or a recipe that waits for approval adds one dot.
const dataMark = (source) => {
  const recipes = source?.recipes || [];
  return recipes.some((recipe) => recipe.stale) ? "stale" : (source?.alerts || []).some((alert) => alert.state !== "ok") ? "alert" : waitingRecipes(source).length ? "waiting" : null;
};
const DataPop = (source) => {
  const recipes = source.recipes || [];
  const names = [...(source.tables || []).map((table) => table.name), ...recipes.map((recipe) => recipe.table).filter((name) => !(source.tables || []).some((table) => table.name === name))];
  // Tables whose recipe waits come first, so nothing that needs the person is below the fold.
  const waiting = waitingRecipes(source);
  const waits = (name) => waiting.some((recipe) => recipe.table === name);
  names.sort((a, b) => Number(waits(b)) - Number(waits(a)));
  return h("div", { class: "rangepop datapop", role: "dialog", "aria-label": "Data of this board" }, [
      waiting.length ? h("div", { class: "datapop__waiting" }, [
        h("span", waiting.length > 1 ? `${waiting.length} recipes wait for you` : "A recipe waits for you"),
        h("button", { type: "button", class: "btn btn--sm btn--primary", onClick: () => openReview(source) }, waiting.length > 1 ? "Review all" : "Review"),
      ]) : null,
      names.length
        ? h("div", { class: "datapop__list" }, names.map((name) => {
          const table = (source.tables || []).find((item) => item.name === name);
          const origin = source.origins?.[name];
          const recipe = recipes.find((item) => item.table === name);
          return h("div", { class: "datapop__item", key: name }, [
            h("span", { class: "datapop__name" }, [recipe ? h("button", { type: "button", class: "datapop__open", "aria-expanded": state.recipeOpen === `${source.id}/${recipe.id}`, title: "Show the recipe", onClick: (event) => { const key = `${source.id}/${recipe.id}`; state.recipeOpen = state.recipeOpen === key ? null : key; const row = event.currentTarget.closest(".datapop__item"); nextTick(() => row.scrollIntoView({ block: "nearest" })); } }, [name, icon("chevron", 12)]) : name, recipe?.stale ? h("span", { class: "datapop__stale" }, "stale") : null]),
            h("span", { class: "datapop__meta" }, [table ? rowsText(table.rows) : "no rows yet", origin ? ` · ${ORIGINS[origin.kind] || origin.kind}${origin.from && !["pushed", "recipe"].includes(origin.kind) ? ` ${origin.from}` : ""} · ${ago(origin.at)}` : "", recipe ? ` · every ${recipe.every}` : ""]),
            origin?.note ? h("span", { class: "datapop__meta datapop__note" }, `Read by Claude: ${origin.note}`) : null,
            recipe ? RecipeView(source, recipe) : null,
            origin?.kind === "lookup" && table ? h("div", { class: "recipe__actions" }, h("button", { type: "button", class: "btn btn--sm", onClick: () => editTable(source, name) }, [icon("pencil", 12), "Edit"])) : null,
          ]);
        }))
        : h("p", { class: "rulespop__note" }, "No tables yet."),
      source.alerts?.length ? h("div", { class: "datapop__list" }, source.alerts.map((alert) => AlertView(source, alert))) : null,
      h("label", { class: ["datapop__add", state.uploading && "is-busy"] }, [
        h("input", { type: "file", hidden: true, onChange: (event) => { upload(event.target.files[0], source.id); event.target.value = ""; } }),
        state.uploading ? Loader("Importing") : icon("plus", 12), state.uploading ? (state.learning ? "Claude is working out this file…" : "Importing…") : "Add a file to this board",
      ]),
    ]);
};

// The status island floats under the bar: phase, the query that runs now, the time; then one line when the work is done.
const Island = (report) => {
  // A change from the chat shows its progress in the chat itself.
  if (report.busy && (report.target || report.adding || report.chatting)) return null;
  if (report.busy) {
    const last = report.activity[report.activity.length - 1];
    const done = report.activity.filter((item) => item.state === "done").length;
    // A query that runs now names itself; between queries, before the program starts, the model's own words show.
    const thinking = report.progress && (!last || last.state !== "running") ? report.progress : "";
    return h("div", { class: "island", role: "status", key: "busy" }, [
      Loader(report.phase), h("span", report.phase),
      last || thinking ? h("span", { class: "island__sep" }) : null,
      thinking ? h("span", { class: "island__step island__thought", key: "thought", title: thinking }, thinking)
        : last ? h("span", { class: "island__step", key: last.id }, `${last.title || last.name}${report.activity.length > 1 ? ` · ${done} of ${report.activity.length}` : ""}`) : null,
      h("span", { class: "island__time" }, seconds(state.now - report.started)),
    ]);
  }
  if (report.settled && report.stats) {
    return h("div", { class: "island", role: "status", key: "done" }, [
      h("span", { class: "island__check" }, icon("check", 11)),
      h("span", report.stats.edit ? "Board changed" : "Board written"),
      h("span", { class: "island__time" }, `${seconds(report.stats.total)} · ${plural(report.stats.queries, "query", "queries")}`),
    ]);
  }
  return null;
};

// What a block shows when you point at it: a handle to move it, the actions the model proposed for
// this block, a field for a few words, the queries behind it, and remove.
// ---------- audit entries ----------
// An audit entry holds for one version of one cell. The block on screen shows it only when the version on
// screen has that cell (same hash), so a rewritten block never wears the old verdict, also in an older version.
const auditEntry = (report, name) => {
  const entry = report.audit?.blocks?.[name];
  const hashes = report.versions[report.current]?.hashes;
  return entry && hashes && entry.hash === hashes[name] ? entry : null;
};
// A block that reads a result which stopped at the row limit says so by itself: no audit has to run first.
const CUT = "Made from part of the rows: a query stopped at the row limit";
const isCut = (report, name) => (report.sources.cells?.[name] || []).some((query) => report.sources.queries[query]?.truncated);
const CutMark = (name) => h("button", { type: "button", class: ["tilemark", "tilemark--warn"], title: `${CUT}. Ask for totals made in the query.`, onClick: () => { closeSheets(); state.define = null; state.typing = null; state.inspect = name; } }, [h("span", { class: "tilemark__dot", "aria-hidden": "true" }), h("span", { class: "tilemark__text" }, CUT)]);
const queryRows = (info) => `${rowsText(info.rows ?? 0)}${info.truncated ? ", cut at the limit" : ""} · ${info.ms ?? 0} ms`;
// The two numbers of a block were measured on the unfiltered board; with a range or a filter they are other data.
const shownGap = (report, entry) => (report.range || report.selection ? null : entry?.gap || null);

// ---------- questions: facts about the data that only the person knows ----------
// The same card asks before a board (with the goals), while it is written (the model stopped to ask) and after
// (a block whose number depends on the answer). Each answer becomes a rule of this board; "You choose" takes the
// recommended option and keeps it as an assumption, shown with the rules.
const draftOf = (drafts, question) => drafts[question.id] || (drafts[question.id] = reactive({ option: null, text: "", auto: false }));
const answerOf = (question, draft) => (draft?.text?.trim() ? { id: question.id, text: draft.text.trim() } : Number.isInteger(draft?.option) ? { id: question.id, option: draft.option } : { id: question.id, auto: true });
const answered = (draft) => Boolean(draft && (draft.text.trim() || Number.isInteger(draft.option) || draft.auto));
const ruleText = (question, answer) => (answer.text ? `${question.text} Answer: ${answer.text}` : question.options[answer.auto ? question.recommended : answer.option]?.rule || "");
const sendAnswers = async (board, questions, answers) => {
  const response = await fetch("/api/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board, questions, answers }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { toast(body.error || "The answers were not saved."); return null; }
  const report = state.reports[board];
  if (report && Array.isArray(body.rules)) report.rules = body.rules;
  return body.rules;
};
const Questions = (questions, drafts, { title, note, submit, submitLabel = "Continue", busy = false, compact = false } = {}) => {
  const all = questions.every((question) => answered(drafts[question.id]));
  return h("div", { class: ["asks", compact && "asks--compact"] }, [
    title ? h("div", { class: "asks__head" }, [h("strong", { class: "asks__title" }, title), note ? h("span", { class: "asks__note" }, note) : null]) : null,
    ...questions.map((question) => {
      const draft = draftOf(drafts, question);
      const pick = (index) => { draft.option = draft.option === index ? null : index; draft.text = ""; draft.auto = false; };
      const label = `ask-${question.id}`;
      return h("div", { class: "ask", key: question.id, role: "group", "aria-labelledby": label }, [
        h("p", { class: "ask__text", id: label }, question.text),
        question.why ? h("p", { class: "ask__why" }, question.why) : null,
        h("div", { class: "ask__options", role: "radiogroup", "aria-label": question.text }, [
          ...question.options.map((option, index) => h("button", { type: "button", role: "radio", "aria-checked": draft.option === index && !draft.text, class: ["ask__option", draft.option === index && !draft.text && "is-chosen"], onClick: () => pick(index) }, [
            h("span", { class: "ask__label" }, [option.label, index === question.recommended ? h("span", { class: "ask__tag" }, "Recommended") : null]),
            option.detail ? h("span", { class: "ask__detail" }, option.detail) : null,
          ])),
          h("button", { type: "button", role: "radio", "aria-checked": draft.auto && !draft.text, class: ["ask__option", "ask__option--auto", draft.auto && !draft.text && "is-chosen"], title: `Morph takes "${question.options[question.recommended]?.label}" and shows it as an assumption`, onClick: () => { draft.auto = !draft.auto; draft.option = null; draft.text = ""; } }, [h("span", { class: "ask__label" }, "You choose"), h("span", { class: "ask__detail" }, "Take the recommended one")]),
        ]),
        h("input", { class: "ask__input", type: "text", value: draft.text, placeholder: "Or answer in your own words…", "aria-label": `Your own answer: ${question.text}`, autocomplete: "off", spellcheck: "false", onInput: (event) => { draft.text = event.target.value; if (draft.text) { draft.option = null; draft.auto = false; } } }),
      ]);
    }),
    submit ? h("div", { class: "asks__foot" }, [
      h("button", { type: "button", class: "btn", disabled: busy, onClick: () => submit(true) }, all ? "Use my answers" : "You choose the rest"),
      h("button", { type: "button", class: "btn btn--primary", disabled: busy || !all, onClick: () => submit(false) }, submitLabel),
    ]) : null,
  ]);
};
// The board waits for these answers; they go back to the same turn, which then writes the board.
const resume = (report) => {
  const asking = report.asking;
  if (!asking || report.busy) return;
  const answers = asking.questions.map((question) => answerOf(question, asking.drafts[question.id]));
  const open = [...report.chat].reverse().find((entry) => entry.questions?.length && !entry.answers && !entry.skipped);
  if (open) open.answers = answers;
  report.chatting = report.versions.length > 0;
  write(report, { answers }).then(() => loadRules(report));
};
// A block whose number depends on a fact only the person knows: the answer becomes a rule and the block is written again.
const answerBlock = async (report, name, question) => {
  const draft = state.blockDrafts[question.id];
  const answer = answerOf(question, draft);
  state.define = null;
  if (!(await sendAnswers(report.board, [{ ...question, stage: "after" }], [answer]))) return;
  change(report, name, `The person answered a question about this block: ${ruleText(question, answer)} Rewrite the block so it follows this rule, and say the definition in its subtitle.`);
};

// ---------- rules: corrections the person made once, kept for this data ----------
const loadRules = async (report) => {
  const body = await fetch(`/api/rules?board=${encodeURIComponent(report.board)}`).then((response) => response.json()).catch(() => ({}));
  if (Array.isArray(body.rules)) report.rules = body.rules;
};
const saveRule = async (report, text, block) => {
  const response = await fetch("/api/rules", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: report.board, text, block }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { toast(body.error || "The rule was not saved."); return false; }
  report.rules = body.rules;
  return true;
};
const dropRule = async (report, id) => {
  const body = await fetch(`/api/rules?board=${encodeURIComponent(report.board)}&id=${encodeURIComponent(id)}`, { method: "DELETE" }).then((response) => response.json()).catch(() => ({}));
  if (Array.isArray(body.rules)) report.rules = body.rules;
};
// "This is wrong, the right definition is …": the correction is kept for every later board of this data, and
// this block is written again with it.
const correct = async (report, name, text) => {
  const rule = String(text || "").trim();
  if (!rule || report.busy) return;
  state.define = null;
  if (await saveRule(report, rule, name)) change(report, name, `The person corrected what this block measures: ${rule}. Rewrite the block so its query follows this definition, and say the definition in its subtitle.`);
};
const RulesPop = (report) => h("div", { class: "rangepop rulespop", role: "dialog", "aria-label": "Rules for this data" }, [
    h("p", { class: "rulespop__note" }, "Every board, change and check of this data follows these."),
    ...report.rules.map((rule) => h("div", { class: "rulespop__item", key: rule.id }, [
      h("span", [rule.assumed ? h("span", { class: "rulespop__tag", title: "You let Morph choose. Delete it to be asked again." }, "Morph chose") : null, rule.text]),
      h("button", { type: "button", class: "tilebar__icon", "aria-label": `Delete the rule: ${rule.text}`, title: "Delete", onClick: () => dropRule(report, rule.id) }, icon("close", 12)),
    ])),
  ]);

// Zoom is view state: one block fills the board until it is zoomed out. It is not saved with the layout.
const toggleZoom = (report, name) => { report.zoomed = report.zoomed === name ? null : name; state.ranging = null; };

// The hover bar holds its icons and a button for each suggested change. When the words do not fit across the
// block, they go into one Suggestions button with a list, so that no word is cut short.
const ICON_SPACE = 10 * 26 + 36;
const fitsActions = (actions, width) => !width || actions.reduce((sum, action) => sum + action.length * 7.2 + 20, 0) + ICON_SPACE <= width - 28;

// "/" on a block: one line, in the block, about this block only.
const pointer = { x: 0, y: 0 };
const openSlash = (block) => {
  closeSlash();
  closeSheets();
  state.inspect = null; state.define = null; state.suggest = null; state.ranging = null; state.typing = null;
  state.slash = { block, text: "" };
  const tile = tileOf(block);
  tile?.setAttribute("data-asking", "");
  // The field can be wider than a narrow block: it moves sideways to stay on the page.
  const box = tile?.getBoundingClientRect();
  const half = box ? slashWidth(box.width) / 2 : 0, middle = box ? box.left + box.width / 2 : 0;
  state.slash.shift = box ? Math.max(half + 14 - middle, 0) - Math.max(middle + half + 14 - window.innerWidth, 0) : 0;
};
const slashWidth = (block) => Math.min(Math.max(430, Math.min(520, block - 44)), window.innerWidth - 28);
const closeSlash = () => {
  document.querySelectorAll(".tile[data-asking]").forEach((element) => element.removeAttribute("data-asking"));
  state.slash = null;
};
const Slash = (report, name) => h("form", {
  class: "slash", key: "slash", style: { width: `${slashWidth(tileOf(name)?.offsetWidth || 0)}px`, marginLeft: `${state.slash?.shift || 0}px` }, onPointerdown: (event) => event.stopPropagation(),
  onSubmit: (event) => {
    event.preventDefault();
    const { text } = state.slash || {};
    if (!text?.trim()) return;
    const box = event.currentTarget.getBoundingClientRect();
    closeSlash();
    send(report, text, { block: name, quiet: true, from: { x: box.left + box.width / 2, y: box.top + box.height / 2, w: box.width, h: box.height } });
  },
}, [
  h("span", { class: "slash__key", "aria-hidden": "true" }, "/"),
  h("input", {
    class: "slash__input", type: "text", value: state.slash?.text ?? "", placeholder: "Turn this into…", "aria-label": `Change “${titleIn(report, name)}” in your own words`, autocomplete: "off", spellcheck: "false", maxlength: 600,
    onInput: (event) => { if (state.slash) state.slash.text = event.target.value; },
    onKeydown: (event) => { if (event.key === "Escape") { event.stopPropagation(); closeSlash(); } },
    onVnodeMounted: (vnode) => vnode.el.focus({ preventScroll: true }),
  }),
  h("button", { type: "submit", class: "slash__go", disabled: !state.slash?.text.trim(), "aria-label": report.busy ? "Queue this change" : "Change this block" }, icon("arrow", 16)),
]);
const blockChrome = (report) => { const chrome = blockTools(report); return (cell, options) => (options.stack ? chrome(cell, options) : [h(Transition, { name: "slash" }, () => (state.slash?.block === cell.p.name ? Slash(report, cell.p.name) : null)), chrome(cell, options)]); };
const blockTools = (report) => (cell, { startDrag, scale, move, stack, first, last, width }) => {
  const name = cell.p.name;
  if (report.busy && report.target === name) {
    return h("div", { class: "tile__status", role: "status" }, [Loader(report.phase), h("span", report.phase), h("span", { class: "tile__time" }, seconds(state.now - report.started))]);
  }
  if (!report.versions.length || report.busy) return null;
  if (stack) return stackChrome(report, cell, { scale, move, first, last });
  const actions = report.actions[name] || [];
  const queries = report.sources.cells?.[name] || [];
  const inspecting = state.inspect === name;
  const checked = auditEntry(report, name);
  const defining = state.define === name;
  const suggesting = state.suggest === name;
  const folded = actions.length > 0 && !fitsActions(actions, width);
  const bar = h("div", { class: ["tilebar", (inspecting || defining || suggesting || state.ranging?.target === name) && "is-open"] }, [
    report.zoomed === name ? null : h("button", { type: "button", class: "tilebar__grip", "aria-label": "Move this block", title: "Drag to move", onPointerdown: (event) => startDrag(event, name) }, icon("grip", 14)),
    ...(folded
      ? [h("button", { type: "button", class: ["tilebar__icon", suggesting && "is-active"], "aria-label": "Suggested changes", "aria-haspopup": "menu", "aria-expanded": suggesting, title: "Suggested changes", onClick: () => { state.suggest = suggesting ? null : name; state.inspect = null; state.define = null; state.typing = null; } }, icon("spark", 13))]
      : actions.map((action) => h("button", { type: "button", class: "tilebar__action", title: action, onClick: () => change(report, name, action) }, action))),
    folded && suggesting ? h("div", { class: "suggest", role: "menu", "aria-label": "Suggested changes" }, actions.map((action) => h("button", { type: "button", role: "menuitem", class: "suggest__item", onClick: () => { state.suggest = null; change(report, name, action); } }, [icon("spark", 11), h("span", action)]))) : null,
    h("button", { type: "button", class: ["tilebar__icon", state.chat.block === name && "is-active"], "aria-label": "Change this block in your own words", title: "Change in your own words (opens the chat)", onClick: () => { state.inspect = null; state.define = null; focusChat(name); } }, icon("pencil", 13)),
    h("button", { type: "button", class: "tilebar__icon", "aria-label": "Change this block here", title: "Change this block: point at it and press /", onClick: () => openSlash(name) }, h("kbd", { class: "tilebar__key" }, "/")),
    currentBoard()?.dates?.min && queries.length ? h("button", { type: "button", class: ["tilebar__icon", state.ranging?.target === name && "is-active"], "aria-label": "Date range of this block", title: "Date range of this block", onClick: () => openRange(name, null, currentBoard().dates) }, icon("calendar", 13)) : null,
    state.ranging?.target === name ? RangePop(currentBoard().dates, undefined, (range) => applyBlockRange(report, name, range), true) : null,
    report.zoomed === name ? null : h("button", { type: "button", class: "tilebar__icon", "aria-label": "Make this block smaller", title: "Smaller", onClick: () => scale(name, 0.72) }, icon("minus", 13)),
    report.zoomed === name ? null : h("button", { type: "button", class: "tilebar__icon", "aria-label": "Make this block larger", title: "Larger", onClick: () => scale(name, 1.4) }, icon("plus", 13)),
    h("button", { type: "button", class: ["tilebar__icon", report.zoomed === name && "is-active"], "aria-label": report.zoomed === name ? "Zoom out" : "Zoom in on this block", "aria-pressed": report.zoomed === name, title: report.zoomed === name ? "Zoom out (Esc)" : "Fill the board", onClick: () => toggleZoom(report, name) }, icon(report.zoomed === name ? "collapse" : "expand", 13)),
    checked || queries.length ? h("button", { type: "button", class: ["tilebar__icon", defining && "is-active"], "aria-label": "What this block measures", title: checked?.definition || "What this block measures", onClick: () => { state.define = defining ? null : name; state.inspect = null; state.typing = null; } }, icon("info", 13)) : null,
    queries.length ? h("button", { type: "button", class: ["tilebar__icon", inspecting && "is-active"], "aria-label": "Show the queries behind this block", title: "Queries behind this block", onClick: () => { state.inspect = inspecting ? null : name; state.define = null; state.typing = null; } }, icon("database", 13)) : null,
    h("button", { type: "button", class: "tilebar__icon", "aria-label": "Remove this block", title: "Remove", onClick: () => removeBlock(report, name) }, icon("close", 13)),
    inspecting ? h("div", { class: "proof", role: "dialog", "aria-label": "Queries behind this block" }, queries.map((query) => {
      const info = report.sources.queries[query] || {};
      return h("div", { class: "proof__item" }, [
        h("div", { class: "proof__head" }, [h("strong", info.title || query), h("span", queryRows(info))]),
        h("pre", { class: "proof__sql" }, String(info.sql || "").trim()),
      ]);
    })) : null,
    defining ? Definition(report, name, checked) : null,
  ]);
  // A block that the check marked shows what it measures at all times; a healthy block shows nothing extra.
  const mark = isCut(report, name) ? (inspecting ? null : CutMark(name)) : checked && checked.verdict !== "ok" && !defining
    ? h("button", { type: "button", class: ["tilemark", `tilemark--${checked.verdict}`], title: checked.problem || checked.definition, onClick: () => { state.define = name; state.inspect = null; state.typing = null; } }, [h("span", { class: "tilemark__dot", "aria-hidden": "true" }), h("span", { class: "tilemark__text" }, checked.question && !report.rules.some((rule) => rule.topic === checked.question.id) ? `Your answer needed: ${checked.question.text}` : shownGap(report, checked)?.differs ? `${num(checked.gap.base.value)} by ${checked.gap.base.label}, ${num(checked.gap.alt.value)} by ${checked.gap.alt.label}` : checked.definition)])
    : null;
  return mark ? [bar, mark] : bar;
};

// A block's title for its sheet: the card's own title, else its name in words.
const blockTitle = (cell) => {
  const title = find(cell, "Card")?.p.title;
  return typeof title === "string" && title.trim() ? title : String(cell.p.name).replace(/[-_]+/g, " ").replace(/^\w/, (char) => char.toUpperCase());
};
const QueryList = (report, queries) => h("div", { class: "proof", role: "dialog", "aria-label": "Queries behind this block" }, queries.map((query) => {
  const info = report.sources.queries[query] || {};
  return h("div", { class: "proof__item" }, [
    h("div", { class: "proof__head" }, [h("strong", info.title || query), h("span", queryRows(info))]),
    h("pre", { class: "proof__sql" }, String(info.sql || "").trim()),
  ]);
}));

// A block in the stack (small screens): one button opens a sheet with all that the hover bar holds on a
// large screen, with words next to the icons, and up and down in place of dragging.
const stackChrome = (report, cell, { scale, move, first, last }) => {
  const name = cell.p.name;
  const title = blockTitle(cell);
  const actions = report.actions[name] || [];
  const queries = report.sources.cells?.[name] || [];
  const checked = auditEntry(report, name);
  const dates = currentBoard()?.dates;
  const zoomed = report.zoomed === name;
  const then = (action) => () => { state.blockMenu = null; action(); };
  const trigger = h("button", { type: "button", class: ["tile__more", state.blockMenu === name && "is-active"], "aria-label": zoomed ? "Zoom out" : `Actions for ${title}`, "aria-haspopup": zoomed ? undefined : "dialog", onClick: () => { if (zoomed) toggleZoom(report, name); else { closeSheets(); state.blockMenu = name; } } }, icon(zoomed ? "collapse" : "more", zoomed ? 14 : 17));
  const mark = isCut(report, name) ? CutMark(name) : checked && checked.verdict !== "ok" && state.define !== name
    ? h("button", { type: "button", class: ["tilemark", `tilemark--${checked.verdict}`], onClick: () => { closeSheets(); state.define = name; } }, [h("span", { class: "tilemark__dot", "aria-hidden": "true" }), h("span", { class: "tilemark__text" }, checked.question && !report.rules.some((rule) => rule.topic === checked.question.id) ? `Your answer needed: ${checked.question.text}` : checked.definition)])
    : null;
  const menu = state.blockMenu === name ? Sheet(title, h("div", { class: "sheetmenu" }, [
    h("p", { class: "sheetmenu__title" }, title),
    actions.length ? h("div", { class: "sheetmenu__chips" }, actions.map((action) => h("button", { type: "button", class: "tray__item", onClick: then(() => change(report, name, action)) }, [icon("spark", 11), h("span", { class: "tray__text" }, action)]))) : null,
    SheetItem("pencil", "Change in your own words", then(() => focusChat(name)), { meta: "Opens the chat, pointed at this block" }),
    dates?.min && queries.length ? SheetItem("calendar", "Date range of this block", then(() => openRange(name, null, dates))) : null,
    SheetItem("expand", "Zoom in", then(() => toggleZoom(report, name))),
    checked || queries.length ? SheetItem("info", "What this block measures", then(() => { state.define = name; }), { meta: checked ? VERDICTS[checked.verdict] : null, after: checked ? h("span", { class: ["tilemark__dot", `define--${checked.verdict}`], "aria-hidden": "true" }) : null }) : null,
    queries.length ? SheetItem("database", "Queries behind this block", then(() => { state.inspect = name; }), { meta: plural(queries.length, "query", "queries") }) : null,
    h("div", { class: "sheetmenu__grid" }, [
      h("button", { type: "button", class: "sheetmenu__cell", disabled: first, onClick: () => move(name, -1) }, [icon("up", 15), "Up"]),
      h("button", { type: "button", class: "sheetmenu__cell", disabled: last, onClick: () => move(name, 1) }, [icon("down", 15), "Down"]),
      h("button", { type: "button", class: "sheetmenu__cell", onClick: () => scale(name, 0.72) }, [icon("minus", 15), "Smaller"]),
      h("button", { type: "button", class: "sheetmenu__cell", onClick: () => scale(name, 1.4) }, [icon("plus", 15), "Larger"]),
    ]),
    SheetItem("close", "Remove this block", then(() => removeBlock(report, name)), { danger: true }),
  ])) : null;
  const range = state.ranging?.target === name && dates?.min ? Sheet("Date range of this block", RangePop(dates, undefined, (picked) => applyBlockRange(report, name, picked), true)) : null;
  const proof = state.inspect === name ? Sheet("Queries behind this block", QueryList(report, queries)) : null;
  const define = state.define === name ? Sheet("What this block measures", Definition(report, name, checked)) : null;
  return [trigger, mark, menu, range, proof, define];
};

const VERDICTS = { ok: "Measures what the title says", warn: "Could mislead", wrong: "Likely measures something else" };
const Definition = (report, name, checked) => {
  const fixing = state.typing === `fix:${name}`;
  const gap = shownGap(report, checked);
  return h("div", { class: ["proof", "define", checked && `define--${checked.verdict}`], role: "dialog", "aria-label": "What this block measures" }, [
    h("div", { class: "define__verdict" }, [h("span", { class: "tilemark__dot", "aria-hidden": "true" }), checked ? VERDICTS[checked.verdict] || "" : report.auditing ? "Checking…" : "Not checked yet"]),
    checked ? h("p", { class: "define__text" }, checked.definition) : null,
    // The same number under both definitions, when the choice changes it.
    gap ? h("p", { class: ["define__gap", gap.differs && "is-different"] }, [h("b", num(gap.base.value)), ` by ${gap.base.label}`, h("span", " · "), h("b", num(gap.alt.value)), ` by ${gap.alt.label}`, gap.differs ? "" : " (the same)"]) : null,
    checked?.problem ? h("p", { class: "define__note" }, [h("strong", "Why: "), checked.problem]) : null,
    checked?.fix ? h("p", { class: "define__note" }, [h("strong", "Better: "), checked.fix]) : null,
    checked?.numbers?.length ? h("dl", { class: "define__numbers" }, checked.numbers.flatMap((item) => [h("dt", item.label), h("dd", item.definition)])) : null,
    checked?.lint?.length ? h("ul", { class: "define__checks" }, checked.lint.map((item) => h("li", item.text))) : null,
    checked?.question && !report.rules.some((rule) => rule.topic === checked.question.id) ? Questions([checked.question], state.blockDrafts, { compact: true, submit: () => answerBlock(report, name, checked.question), submitLabel: "Apply to this block", busy: report.busy }) : null,
    fixing
      ? h("form", { class: "define__fix", onSubmit: (event) => { event.preventDefault(); correct(report, name, state.typed); } }, [
        h("input", { class: "tilebar__input", type: "text", value: state.typed, placeholder: "The right definition is…", "aria-label": "The right definition", autocomplete: "off", spellcheck: "false", onInput: (event) => { state.typed = event.target.value; }, onKeydown: (event) => { if (event.key === "Escape") { event.stopPropagation(); state.typing = null; } }, onVnodeMounted: (vnode) => vnode.el.focus() }),
        h("kbd", "↵"),
      ])
      : h("button", { type: "button", class: "define__action", disabled: report.busy, onClick: () => { state.typing = `fix:${name}`; state.typed = ""; } }, "This is wrong…"),
  ]);
};

// ---------- the chat: one input for every change ----------
// The bar at the bottom is where the person talks to the board: change any block, add or remove blocks, or ask about
// the data. The chips next to it are one-click next steps for what is in focus. Above it, the thread keeps what was
// asked, what Morph replied and changed, the questions it stopped with, and the messages that wait their turn.
let chatField = null;
let peekTimer = null;
const newId = () => String(crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^a-z0-9]/gi, "").slice(0, 12);
const blockTitles = (report) => blocksOf(report.tree).map((cell) => ({ name: cell.p.name, title: String(find(cell, "Card")?.p.title || (find(cell, "Stat") ? "Key numbers" : cell.p.name.replace(/_/g, " "))) }));
const titleIn = (report, name, fallback) => blockTitles(report).find((block) => block.name === name)?.title || fallback || String(name).replace(/_/g, " ");
// A message that points at a block names it for the model; the words stay the person's own.
const requestOf = (report, text, block) => (block ? `The person points at the block "${block}" ("${titleIn(report, block)}"). Their request about that block: ${text}` : text);

const addEntry = (report, entry) => {
  if (!entry?.id) return;
  const index = report.chat.findIndex((item) => item.id === entry.id);
  if (index >= 0) report.chat[index] = entry;
  else report.chat.push(entry);
  // A change made with "/" shows itself on the block. An answer, a question or an error still opens the chat.
  if (entry.role === "morph" && (!report.quiet || entry.error || entry.reply || entry.questions?.length)) peek(report, Boolean(entry.questions?.length));
};
// The thread opens when Morph says something, and closes again a while later unless the person is in it.
const peek = (report, stay = false) => {
  if (report.board !== state.boardId) return;
  state.chat.open = true;
  clearTimeout(peekTimer);
  if (stay) return;
  const later = () => {
    const current = currentReport();
    if (state.chat.focus || state.chat.hover || current?.asking || current?.busy || current?.queue.length) { peekTimer = setTimeout(later, 2500); return; }
    state.chat.open = false;
  };
  peekTimer = setTimeout(later, 6000);
};
const focusChat = (block) => {
  if (block !== undefined) state.chat.block = block;
  state.chat.open = true;
  nextTick(() => chatField?.focus());
};
const grow = (element) => {
  if (!element) return;
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, 132)}px`;
};
// A short flash on a block that a reply names, after it scrolls into view.
const ping = (name) => {
  const element = document.querySelector(`.tile[data-cell="${CSS.escape(name)}"]`);
  if (!element) return;
  element.scrollIntoView({ block: "nearest", behavior: "smooth" });
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--spark").trim() || "#ff7a2f";
  element.animate([{ boxShadow: `0 0 0 0 ${accent}` }, { boxShadow: `0 0 0 3px ${accent}`, offset: 0.3 }, { boxShadow: "0 0 0 0 transparent" }], { duration: 1100, easing: "ease-out" });
};

// Sends a message, or queues it while Morph works. `request` is what the model reads when it differs from the words.
const send = (report, raw, { block = null, request, adding = null, quiet = false, from = null } = {}) => {
  const text = String(raw || "").trim();
  if (!text || !report) return false;
  // One open question: what the person types is its answer.
  if (report.asking && !report.busy && !request && !block && report.asking.questions.length === 1) {
    const question = report.asking.questions[0];
    report.asking.drafts[question.id] = reactive({ option: null, text, auto: false });
    resume(report);
    return true;
  }
  if (!report.versions.length) return false;
  const message = { id: newId(), text, block, request: request || requestOf(report, text, block), adding, quiet, from };
  if (report.busy) {
    report.queue.push(message);
    if (!quiet) peek(report, true);
    return true;
  }
  run(report, message);
  return true;
};
const run = (report, message) => {
  // A new message while questions wait: the person moved on, so the questions are dropped (the server does the same).
  if (report.asking) {
    const open = [...report.chat].reverse().find((entry) => entry.questions?.length && !entry.answers && !entry.skipped);
    if (open) open.skipped = true;
    report.asking = null;
  }
  report.chat.push({ id: message.id, role: "you", text: message.text, block: message.block, at: new Date().toISOString() });
  report.chatting = true;
  report.target = message.block && blockTitles(report).some((item) => item.name === message.block) ? message.block : null;
  report.adding = message.adding;
  report.quiet = message.quiet;
  report.from = message.from;
  if (!message.quiet) peek(report, true);
  write(report, { question: message.request, message: { id: message.id, text: message.text, block: message.block } });
};
const drain = (report) => {
  if (report.busy || report.asking || !report.queue.length) return;
  run(report, report.queue.shift());
};
// "Try again" on a failed change runs the same request once more, with no new message in the thread.
const retry = (report, entry) => {
  if (report.busy) return;
  const index = report.chat.indexOf(entry);
  const asked = report.chat.slice(0, index).reverse().find((item) => item.role === "you");
  const question = runtimes.get(report.board)?.turn?.question || (asked ? requestOf(report, asked.text, asked.block) : "");
  if (!question) return;
  report.chatting = true;
  report.target = asked?.block && blockTitles(report).some((item) => item.name === asked.block) ? asked.block : null;
  peek(report, true);
  write(report, { question });
};

const Avatar = (kind) => h("span", { class: ["msg__avatar", kind && `msg__avatar--${kind}`], "aria-hidden": "true" }, icon(kind === "error" ? "warning" : "spark", 12));
const BlockTag = (report, name) => h("span", { class: "blocktag" }, [icon("target", 11), titleIn(report, name)]);
const HOW = { added: "New", changed: "Changed", removed: "Removed" };

const Entry = (report, entry, { latest, last }) => {
  if (entry.role === "you") {
    return h("div", { class: "msg msg--you", key: entry.id }, [entry.block ? BlockTag(report, entry.block) : null, h("p", { class: "msg__text" }, entry.text)]);
  }
  if (entry.questions?.length) {
    const text = entry.skipped ? `Asked ${plural(entry.questions.length, "question")}; you moved on.` : entry.questions.map((question) => question.text).join(" ");
    return h("div", { class: "msg msg--morph msg--asked", key: entry.id }, [Avatar(), h("div", { class: "msg__body" }, h("p", { class: "msg__text msg__text--dim" }, text))]);
  }
  const changes = entry.changes || { added: [], changed: [], removed: [] };
  const touched = ["added", "changed", "removed"].flatMap((how) => (changes[how] || []).map((item) => ({ ...item, how })));
  const versioned = latest && Number.isInteger(entry.version) && !report.busy;
  const undo = versioned && entry.version > 0 && report.current === entry.version;
  const redo = versioned && report.current === entry.version - 1;
  const again = entry.error && last && !report.busy;
  return h("div", { class: ["msg", "msg--morph", entry.error && "msg--error"], key: entry.id }, [
    Avatar(entry.error ? "error" : null),
    h("div", { class: "msg__body" }, [
      h("p", { class: "msg__text" }, entry.text || "Done."),
      touched.length ? h("div", { class: "msg__changes" }, touched.slice(0, 10).map((item) => {
        const there = item.how !== "removed" && blockTitles(report).some((block) => block.name === item.name);
        return h("button", { type: "button", key: `${item.how}-${item.name}`, class: ["change", `change--${item.how}`], disabled: !there, title: there ? "Show this block" : undefined, onClick: () => ping(item.name) }, [h("span", { class: "change__how" }, HOW[item.how]), h("span", { class: "change__title" }, item.title && !item.title.includes("…") ? item.title : titleIn(report, item.name, item.title))]);
      })) : null,
      undo || redo || again ? h("div", { class: "msg__actions" }, [
        undo ? h("button", { type: "button", class: "msg__action", title: "Go back to the board before this change", onClick: () => travel(report, entry.version - 1) }, "Undo") : null,
        redo ? h("button", { type: "button", class: "msg__action", onClick: () => travel(report, entry.version) }, "Redo") : null,
        again ? h("button", { type: "button", class: "msg__action", onClick: () => retry(report, entry) }, "Try again") : null,
      ]) : null,
    ]),
  ]);
};

const Working = (report) => {
  const last = report.activity[report.activity.length - 1];
  const done = report.activity.filter((item) => item.state === "done").length;
  const step = report.progress && (!last || last.state !== "running") ? report.progress : last ? `${last.title || last.name}${report.activity.length > 1 ? ` · ${done} of ${report.activity.length}` : ""}` : "";
  return h("div", { class: "msg msg--morph msg--working", role: "status", key: "working" }, [
    h("span", { class: "msg__avatar", "aria-hidden": "true" }, Loader(report.phase)),
    h("div", { class: "msg__body" }, [
      h("p", { class: "msg__text" }, [h("strong", report.phase || "Reading the request"), h("span", { class: "msg__time" }, seconds(state.now - report.started))]),
      step ? h("p", { class: "msg__step", title: step }, step) : null,
    ]),
  ]);
};

const Thread = (report) => {
  const asking = report.asking && !report.busy ? report.asking : null;
  const items = report.chat.filter((entry) => !(asking && entry.questions?.length && !entry.answers && !entry.skipped));
  let latest = null;
  for (const entry of items) if (entry.role === "morph" && Number.isInteger(entry.version) && !entry.error) latest = entry;
  const lastEntry = items[items.length - 1];
  const working = report.busy && report.chatting;
  // The thread follows the newest entry, but a person who scrolled up to read is left there while Morph works.
  const signature = `${items.length}:${lastEntry?.id}:${working}:${Boolean(asking)}:${report.queue.length}`;
  const stick = (element) => {
    if (!element || element.dataset.signature === signature) return;
    element.dataset.signature = signature;
    nextTick(() => { element.scrollTop = element.scrollHeight; });
  };
  const data = asking?.questions.some((question) => question.kind !== "request");
  return h("div", { class: "thread", role: "log", "aria-label": "Chat with Morph", ref: stick }, [
    !items.length && !asking && !working && !report.queue.length ? h("div", { class: "thread__empty" }, [
      h("strong", "Talk to this board"),
      h("span", "Change any block, add or remove blocks, or ask a question about the data. Type @ to point at a block. Morph asks when a request is not clear."),
    ]) : null,
    ...items.map((entry) => Entry(report, entry, { latest: entry === latest, last: entry === lastEntry })),
    working ? Working(report) : null,
    asking ? h("div", { class: "msg msg--morph msg--ask", key: "ask" }, [Avatar(), h("div", { class: "msg__body" }, Questions(asking.questions, asking.drafts, {
      title: data ? (report.versions.length ? "Before I change this, I need to know" : "Before I write this board, I need to know") : "Which one do you mean?",
      note: data ? "The readings give different numbers. Your answers are kept as rules for this board." : "",
      submit: () => resume(report), submitLabel: "Continue", busy: report.busy, compact: true,
    }))]) : null,
    ...report.queue.map((message, index) => h("div", { class: "msg msg--you is-queued", key: message.id }, [
      h("span", { class: "msg__meta" }, [h("span", { class: "msg__tag" }, index === 0 ? "Next" : `In line · ${index + 1}`), message.block ? BlockTag(report, message.block) : null]),
      h("div", { class: "msg__row" }, [
        h("button", { type: "button", class: "msg__drop", "aria-label": `Remove from the queue: ${message.text}`, title: "Remove from the queue", onClick: () => report.queue.splice(index, 1) }, icon("close", 10)),
        h("p", { class: "msg__text" }, message.text),
      ]),
    ])),
  ]);
};

const Composer = (report) => {
  const chat = state.chat;
  const blocks = blockTitles(report);
  const target = blocks.find((block) => block.name === chat.block) || null;
  const noBoard = !report.versions.length;
  const asking = report.asking && !report.busy ? report.asking : null;
  const single = asking?.questions.length === 1 ? asking.questions[0] : null;
  // "@" before the cursor opens the list of blocks; the words after it filter by title or name.
  const before = chat.text.slice(0, chat.caret);
  const match = !chat.noMention && !noBoard ? before.match(/(?:^|\s)@([^\s@]*)$/) : null;
  const mentions = match ? blocks.filter((block) => `${block.title} ${block.name}`.toLowerCase().includes(match[1].toLowerCase())).slice(0, 8) : [];
  const picking = mentions.length > 0;
  const pick = Math.max(0, Math.min(chat.pick, mentions.length - 1));
  const choose = (block) => {
    const start = before.length - match[0].trimStart().length;
    chat.text = chat.text.slice(0, start) + chat.text.slice(chat.caret).replace(/^\s+/, "");
    chat.block = block.name;
    chat.pick = 0;
    chat.caret = start;
    nextTick(() => { chatField?.focus(); chatField?.setSelectionRange(start, start); grow(chatField); });
  };
  const answer = (draft) => { asking.drafts[single.id] = reactive({ option: null, text: "", auto: false, ...draft }); resume(report); };
  // Chips: the options of one open question; the actions of the block in focus; else the blocks worth adding.
  const chips = chat.text.trim() || picking || report.busy ? null
    : single ? { label: "Answer", items: [...single.options.map((option, index) => ({ label: option.label, icon: index === single.recommended ? "check" : null, run: () => answer({ option: index }) })), { label: "You choose", run: () => answer({ auto: true }) }] }
    : asking || noBoard ? null
    : target ? { label: "This block", items: (report.actions[target.name] || []).map((action) => ({ label: action, run: () => { chat.block = null; change(report, target.name, action); } })) }
    : { label: "Add", items: report.suggestions.map((text) => ({ label: text, icon: "plus", run: () => addBlock(report, text) })) };
  const submit = () => {
    if (picking) { choose(mentions[pick]); return; }
    if (!send(report, chat.text, { block: chat.block })) return;
    chat.text = "";
    chat.caret = 0;
    chat.block = null;
    nextTick(() => grow(chatField));
  };
  const caret = (event) => { chat.caret = event.target.selectionStart ?? chat.text.length; };
  const placeholder = noBoard ? (single ? "Answer in your own words…" : "Answer the questions above to write the board")
    : report.busy ? "Write the next message; it runs when this one is done…"
    : asking ? (single ? "Answer in your own words, or ask for something else…" : "Answer above, or ask for something else…")
    : target ? `What should change in “${target.title}”?`
    : window.innerWidth < 560 ? "Change or ask about the board…" : "Change the board, add a block, or ask about the data…";
  const lastSent = [...report.chat].reverse().find((entry) => entry.role === "you" && !entry.questions);
  return h("div", { class: ["composer", chat.focus && "is-focus", report.busy && "is-busy", chat.open && "is-open"], onMouseenter: () => { chat.hover = true; }, onMouseleave: () => { chat.hover = false; } }, [
    h("div", { class: "composer__main" }, [
      h(Transition, { name: "thread" }, () => (chat.open || (noBoard && asking) ? Thread(report) : null)),
      picking ? h("div", { class: "mentions", role: "listbox", id: "chat-mentions", "aria-label": "Point at a block" }, mentions.map((block, index) => h("button", {
        type: "button", role: "option", id: `chat-mention-${index}`, "aria-selected": index === pick, class: ["mentions__item", index === pick && "is-active"],
        onMousedown: (event) => { event.preventDefault(); choose(block); }, onMouseenter: () => { chat.pick = index; },
      }, [icon("target", 12), h("span", { class: "mentions__title" }, block.title), h("span", { class: "mentions__name" }, block.name)]))) : null,
      h("form", { class: "composer__bar", onSubmit: (event) => { event.preventDefault(); submit(); } }, [
        h("button", {
          type: "button", class: ["composer__toggle", chat.open && "is-active"], "aria-label": chat.open ? "Hide the chat" : "Show the chat", "aria-expanded": String(chat.open), title: chat.open ? "Hide the chat" : "Show the chat (/)",
          onClick: () => { clearTimeout(peekTimer); chat.open = !chat.open; },
        }, report.busy ? Loader(report.phase) : icon("spark", 14)),
        target ? h("span", { class: "composer__target", title: `This message is about “${target.title}”` }, [
          icon("target", 11), h("span", { class: "composer__targettext" }, target.title),
          h("button", { type: "button", class: "composer__untarget", "aria-label": `Stop pointing at ${target.title}`, onClick: () => { chat.block = null; chatField?.focus(); } }, icon("close", 9)),
        ]) : null,
        h("textarea", {
          ref: (element) => { chatField = element; }, class: "composer__input", rows: 1, value: chat.text, placeholder, disabled: noBoard && !single,
          "aria-label": "Message to Morph", "aria-autocomplete": "list", "aria-controls": picking ? "chat-mentions" : undefined, "aria-activedescendant": picking ? `chat-mention-${pick}` : undefined, autocomplete: "off", spellcheck: "true",
          onInput: (event) => { chat.text = event.target.value; caret(event); chat.noMention = false; chat.pick = 0; grow(event.target); },
          onKeyup: caret, onClick: caret,
          onFocus: () => { chat.focus = true; chat.open = true; clearTimeout(peekTimer); },
          onBlur: () => { chat.focus = false; },
          onKeydown: (event) => {
            if (event.isComposing) return;
            if (picking && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); chat.pick = (pick + (event.key === "ArrowDown" ? 1 : -1) + mentions.length) % mentions.length; return; }
            if (picking && (event.key === "Enter" || event.key === "Tab")) { event.preventDefault(); choose(mentions[pick]); return; }
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); return; }
            if (event.key === "Escape") {
              event.stopPropagation();
              if (picking) chat.noMention = true;
              else if (chat.block && !chat.text) chat.block = null;
              else { chat.open = false; event.target.blur(); }
              return;
            }
            if (event.key === "Backspace" && chat.block && event.target.selectionStart === 0 && event.target.selectionEnd === 0) { chat.block = null; return; }
            // ↑ in an empty field brings back the last message, to send it again or change it.
            if (event.key === "ArrowUp" && !chat.text && lastSent) { event.preventDefault(); chat.text = lastSent.text; chat.block = lastSent.block && blocks.some((block) => block.name === lastSent.block) ? lastSent.block : null; chat.caret = chat.text.length; nextTick(() => grow(chatField)); }
          },
        }),
        report.busy ? h("button", { type: "button", class: "composer__status", title: "Show what Morph is doing", onClick: () => { chat.open = true; } }, [h("span", { class: "composer__phase" }, report.phase || "Working"), h("span", { class: "composer__time" }, seconds(state.now - report.started))]) : null,
        h("button", { type: "submit", class: "composer__send", disabled: !chat.text.trim(), "aria-label": report.busy ? "Queue this message" : "Send", title: report.busy ? "Queue (↵)" : "Send (↵)" }, icon("arrow", 14)),
      ]),
    ]),
    // The row under the bar keeps its height when it has nothing to show, so the bar never moves.
    h("div", { class: ["composer__chips", !chips?.items.length && "is-empty"], role: "group", "aria-label": chips?.label || "Suggestions", "aria-hidden": chips?.items.length ? undefined : "true" }, chips?.items.length ? [
      h("span", { class: "composer__chipslabel" }, chips.label),
      ...chips.items.map((chip) => h("button", { type: "button", key: chip.label, class: "tray__item", title: chip.label, onClick: chip.run }, [chip.icon ? icon(chip.icon, 12) : null, h("span", { class: "tray__text" }, chip.label)])),
    ] : []),
  ]);
};

const Report = (report) => {
  const runtime = runtimes.get(report.board);
  const ctx = { emit: (id, args) => runtime?.sandbox.send({ type: "event", id, args, render: runtime.render }), ask: (question) => send(report, question) };
  const cells = blocksOf(report.tree);
  return h("section", { class: "page", key: report.board }, [
    h("div", { class: "page__scroll" }, h("div", { class: "canvas" }, [
      // A failed change says so in the chat, with its own "Try again"; only a first board that failed says it here.
      report.error && !report.versions.length ? h("div", { class: "notice", role: "alert" }, [
        h("div", [h("strong", report.versions.length ? "The change did not finish." : "The board did not finish."), h("span", report.error)]),
        h("button", { type: "button", class: "btn", onClick: () => write(report, report.versions.length ? { question: runtime?.turn?.question || "" } : {}) }, "Try again"),
      ]) : null,
      // In the app the bar holds the title. A phone's bar has no room for it, and a picture (morph shot) has no bar.
      viewport.compact || SHOT ? BoardHead(report.title, report.note, viewport.compact ? SelectionChip(report) : null) : null,
      state.chat.block ? h("style", `.tile[data-cell="${CSS.escape(state.chat.block)}"] { box-shadow: 0 0 0 2px var(--accent), 0 0 0 6px var(--accent-tint), var(--shadow-card); }`) : null,
      viewport.compact && !cells.length && report.busy ? h("div", { class: "skeleton" }, [h("i", { style: { gridArea: "1 / 1 / 9 / 36" } }), h("i", { style: { gridArea: "1 / 36 / 4 / 61" } }), h("i", { style: { gridArea: "4 / 36 / 9 / 61" } }), h("i", { style: { gridArea: "9 / 1 / 13 / 21" } }), h("i", { style: { gridArea: "9 / 21 / 13 / 41" } }), h("i", { style: { gridArea: "9 / 41 / 13 / 61" } })]) : null,
      h(Board, { cells, layout: report.layout, compose: report.compose, ctx, editable: !report.busy || Boolean(report.target || report.adding || report.chatting), flash: report.flash, writing: report.busy && !report.versions.length, chrome: blockChrome(report), zoomed: report.zoomed, zoom: (name) => toggleZoom(report, name), stack: viewport.compact, onLayout: (layout) => saveLayout(report, layout) }),
    ])),
  ]);
};

// What the model reads before it proposes boards: the real tables and columns of the source, names and
// types only. While it reads, a highlight moves through them; after, it is a one-line strip that opens again.
const FIELD_MARKS = { number: "#", text: "Aa", bool: "◐", other: "{ }" };
const Reading = (picker, source) => {
  const tables = source?.tables || [];
  if (!tables.length) return null;
  const reading = picker.loading;
  const lit = picker.scan % tables.length;
  const columns = tables.reduce((sum, table) => sum + (table.fields?.length ?? table.columns ?? 0), 0);
  const rows = tables.reduce((sum, table) => sum + table.rows, 0);
  const summary = [plural(tables.length, "table"), plural(columns, "column"), rowsText(rows)].join(" · ");
  const open = reading || picker.open;
  return h("div", { class: ["reading", reading ? "is-reading" : "is-done", open && "is-open", picker.instant && "is-instant"], "aria-busy": reading ? "true" : "false" }, [
    h("button", { type: "button", class: "reading__head", disabled: reading, "aria-expanded": open, onClick: () => { picker.instant = false; picker.open = !picker.open; } }, [
      h("span", { class: "reading__mark" }, reading ? h("i", { class: "reading__pulse" }) : icon("check", 12)),
      h("span", { class: "reading__summary" }, [h("strong", reading ? "Reading" : "Read"), ` ${summary}`]),
      reading
        ? h("span", { key: `now-${lit}`, class: "reading__now", "aria-hidden": "true" }, tables[lit].name)
        : h("span", { class: "reading__toggle" }, [open ? "Hide columns" : "Show columns", icon("arrow", 12)]),
    ]),
    h("div", { class: "reading__body" }, h("div", { class: ["reading__scroll", tables.length === 1 && "is-single"] }, tables.map((table, index) => {
      const on = reading && index === lit;
      return h("div", { key: table.name, class: ["rtable", on && "is-lit", (!reading || index < picker.scan) && "is-read"] }, [
        h("div", { class: "rtable__head" }, [h("span", { class: "rtable__name" }, table.name), h("span", { class: "rtable__rows" }, rowsText(table.rows))]),
        table.fields?.length
          ? h("div", { key: on ? `lit-${picker.scan}` : "still", class: "rtable__fields" }, table.fields.map((field, column) => h("span", { class: "rfield", style: { "--j": column }, title: `${field.name} (${field.kind})` }, [
            h("span", { class: ["rfield__kind", `is-${field.kind}`] }, field.kind === "date" ? icon("calendar", 11) : FIELD_MARKS[field.kind]),
            h("span", { class: "rfield__name" }, field.name),
          ])))
          : h("span", { class: "rtable__rows" }, plural(table.columns, "column")),
      ]);
    }))),
  ]);
};

const PRESET_ICONS = { overview: "grid", growth: "activity", ranking: "trophy", operations: "clock", quality: "target", places: "globe", time: "calendar", money: "chart" };
// The plan of a preset in the levels of the board: the central charts, the supporting views, the detail.
// An old preset (from a cache) has only a flat list of blocks.
const presetLevels = (preset) => (preset.hero?.length ? { hero: preset.hero, support: preset.support || [], detail: preset.detail || [] } : { hero: (preset.blocks || []).slice(0, 1), support: (preset.blocks || []).slice(1, 6), detail: [] });
const presetBrief = (preset) => {
  const { hero, support, detail } = presetLevels(preset);
  return [
    `${preset.title}. ${preset.goal}`,
    preset.question ? `The main question: ${preset.question}` : "",
    `Central ${hero.length > 1 ? "charts" : "chart"} (hero): ${hero.join("; ")}.`,
    support.length ? `Supporting views on the top screen: ${support.join("; ")}.` : "",
    detail.length ? `Detail section below the top screen: ${detail.join("; ")}.` : "",
  ].filter(Boolean).join(" ");
};
const PresetPlan = (preset) => {
  const { hero, support, detail } = presetLevels(preset);
  return h("span", { class: "preset__plan" }, [
    h("span", { class: "preset__blocks" }, [
      ...hero.map((block) => h("span", { class: "preset__block preset__block--hero" }, block)),
      ...support.map((block) => h("span", { class: "preset__block" }, block)),
      detail.length ? h("span", { class: "preset__block preset__block--more", title: `Detail: ${detail.join(", ")}` }, `+${detail.length} detail`) : null,
    ]),
  ]);
};
const Picker = (picker) => {
  const source = state.boards.find((item) => item.id === picker.boardId);
  const again = picker.chosen === "current";
  const chosen = again ? picker.current : picker.presets[picker.chosen];
  const hasBoard = Boolean(state.reports[picker.boardId]?.versions.length);
  return h("section", { class: "page page--center page--picker" }, h("form", { class: "picker", onSubmit: (event) => { event.preventDefault(); createBoard(); } }, [
    h("div", { class: "picker__head" }, [
      h("h2", { class: "picker__title" }, picker.current ? "Do this board again?" : "What do you want to know?"),
      h("p", { class: "picker__text" }, picker.current ? "Write the current board again from the start, with a change if you want one. Or take another direction." : picker.loading ? `Ask about ${source?.name || "this data"} in your own words, or wait a moment for four ideas.` : `Pick an idea for ${source?.name || "this data"}, or ask in your own words. Morph builds a live board that answers it.`),
    ]),
    Reading(picker, source),
    picker.current ? h("button", { type: "button", class: ["preset preset--current", again && "is-chosen"], "aria-pressed": again, onClick: () => { picker.chosen = again ? -1 : "current"; nextTick(() => document.querySelector(".picker__input")?.focus()); }, onDblclick: () => { picker.chosen = "current"; createBoard(); } }, [
      h("span", { class: "preset__icon" }, icon("refresh", 15)),
      h("span", { class: "preset__text" }, [
        h("span", { class: "preset__title" }, ["Current board", h("span", { class: "preset__tag" }, picker.current.title)]),
        h("span", { class: "preset__goal" }, picker.current.text ? picker.current.text.replace(/\s*Blocks to include:[\s\S]*$/, "") : "Write it again from the data, with a fresh layout and fresh blocks."),
      ]),
    ]) : null,
    picker.loading ? null : h("div", { class: "picker__grid" }, picker.presets.map((preset, index) => h("button", { key: preset.title, type: "button", class: ["preset", picker.chosen === index && "is-chosen"], "aria-pressed": picker.chosen === index, style: { animationDelay: `${index * 70}ms` }, onClick: () => { picker.chosen = picker.chosen === index ? -1 : index; nextTick(() => document.querySelector(".picker__input")?.focus()); }, onDblclick: () => { picker.chosen = index; createBoard(); } }, [
        h("span", { class: "preset__icon" }, icon(PRESET_ICONS[preset.kind] || "grid", 16)),
        h("span", { class: "preset__title" }, preset.title),
        h("span", { class: "preset__goal" }, preset.goal),
        PresetPlan(preset),
      ]))),
    picker.error ? h("p", { class: "picker__error" }, `The proposals did not load (${picker.error}). You can still ask your own question.`) : null,
    !picker.loading && picker.questions.length ? Questions(picker.questions, picker.drafts, { compact: true, title: `${picker.questions.length === 1 ? "One fact" : `${picker.questions.length} facts`} about this data that only you know`, note: "They change the numbers on any board. Leave one open and Morph takes the recommended answer." }) : null,
    h("div", { class: "picker__refine" }, [
      h("span", { class: "picker__icon" }, icon("pencil", 15)),
      h("input", { class: "picker__input", type: "text", value: picker.refine, autocomplete: "off", spellcheck: "false", "aria-label": chosen ? "Refine this board" : "Ask your own question", placeholder: again ? "Redo it, but… (optional: what to change this time)" : chosen ? `Refine "${chosen.title}": a period, a segment, a question… (optional)` : picker.loading ? "Ask a question about your data…" : "Or ask your own question…", onInput: (event) => { picker.refine = event.target.value; } }),
      hasBoard ? h("button", { type: "button", class: "btn", onClick: () => { state.picker = null; } }, "Cancel") : null,
      h("button", { type: "submit", class: "btn btn--primary", disabled: picker.chosen === -1 && !picker.refine.trim() }, [again ? "Redo board" : "Write board", h("kbd", "↵")]),
    ]),
  ]));
};

// A new board: drop a file, or start from the data of a board that exists. A board with no data yet
// (made from the command line) gets the same drop zone, and the file goes into it.
const Connect = (empty = null) => h("section", { class: "page start" }, h("div", { class: "start__inner" }, [
  h(Chameleon, { aim: state.dragging ? state.dragAt : null }),
  h("div", { class: "start__scroll" }, h("div", { class: "connect" }, [
    h("h2", { class: "connect__title" }, empty ? [`${empty.name} has no data yet.`, h("br"), "Drop a file to fill it."] : ["Drop a data file.", h("br"), "Get a live board."]),
    h("p", { class: "connect__text" }, "Morph reads your data and writes a board of live blocks. Then point at any block, press / and say what you want. Only that block changes."),
    h("label", { class: ["dropzone", state.uploading && "is-busy", state.dragging && "is-over"] }, [
      h("input", { type: "file", class: "dropzone__file", onChange: (event) => { const box = event.target.closest(".dropzone").getBoundingClientRect(); upload(event.target.files[0], empty?.id || null, null, { x: box.left + box.width * 0.5, y: box.top + box.height / 2 }); event.target.value = ""; } }),
      h("span", { class: "dropzone__icon" }, state.uploading ? Loader("Importing") : icon("upload", 20)),
      h("span", { class: "dropzone__text" }, [h("strong", state.uploading ? (state.learning ? "Claude is working out this file…" : "Reading your file…") : state.dragging ? "Let go. It is hungry." : viewport.touch ? "Choose a file" : "Drop a file here, or choose one"), h("span", state.uploading && state.learning ? "It writes a reader for it. This can take a minute." : "CSV, Excel, JSON, Parquet, SQLite, or any file with data in it")]),
    ]),
    empty ? null : h("input", { class: "connect__name", type: "text", value: state.newName, placeholder: "Name of the new board (optional)", "aria-label": "Name of the new board", maxlength: 60, autocomplete: "off", spellcheck: "false", onInput: (event) => { state.newName = event.target.value; } }),
    !empty && state.boards.some((source) => source.tables?.length) ? h("p", { class: "connect__or" }, "Or start a new board on a copy of a board's data") : null,
    empty ? null : h("div", { class: "connect__list" }, state.boards.filter((source) => source.tables?.length).map((source) => h("button", { type: "button", class: "source", onClick: () => copyBoard(source) }, [
      Marble(source.id, 30),
      h("span", { class: "source__text" }, [h("span", { class: "source__name" }, source.name), h("span", { class: "source__meta" }, sourceMeta(source))]),
      h("span", { class: "source__go" }, ["Copy", icon("arrow", 14)]),
    ]))),
  ])),
]));

const CodeDrawer = (report) => {
  const version = report.versions[report.current];
  const text = report.busy ? report.stream : version?.patch || report.stream || "";
  return h("aside", { class: "code" }, [
    h("div", { class: "code__head" }, [
      h("span", report.busy ? "Model output, live" : report.current > 0 ? `Patch for v${report.current + 1}` : "Model output"),
      h("span", { class: "code__meta" }, `${text.length.toLocaleString("en-US")} chars`),
      h("button", { type: "button", class: "iconbtn", "aria-label": "Close", onClick: () => { state.showCode = false; } }, icon("close", 13)),
    ]),
    h("pre", { class: "code__body", ref: (element) => { if (element && report.busy) element.scrollTop = element.scrollHeight; } }, text.split("\n").map((line) => h("div", { class: /^@(cell|replace|edit|insert|remove|clear)\b/.test(line) ? "is-directive" : null }, line || " "))),
  ]);
};

const App = {
  setup() {
    fetch("/api/meta").then((response) => response.json()).then((meta) => {
      state.meta = meta;
      state.boards = meta.boards;
      let last = null;
      try { last = localStorage.getItem("morph-board"); } catch { /* private mode */ }
      const preferred = meta.boards.find((source) => source.id === last) || meta.boards.find((source) => source.app);
      const asked = meta.boards.find((source) => source.id === fromUrl?.board);
      if (asked || preferred) selectBoard(asked || preferred);
      if (asked && fromUrl.review && !SHOT) openReview(asked);
    });
    let depth = 0;
    window.addEventListener("dragenter", (event) => { if (event.dataTransfer?.types.includes("Files")) { depth += 1; state.dragging = true; } });
    window.addEventListener("dragleave", () => { depth = Math.max(depth - 1, 0); if (!depth) state.dragging = false; });
    window.addEventListener("dragover", (event) => { event.preventDefault(); state.dragAt.x = event.clientX; state.dragAt.y = event.clientY; });
    window.addEventListener("drop", (event) => { event.preventDefault(); depth = 0; state.dragging = false; upload(event.dataTransfer?.files[0], null, { x: event.clientX, y: event.clientY }); });
    window.addEventListener("keydown", (event) => {
      // "/" or ⌘K puts the cursor in the chat from anywhere on the board.
      const typingSomewhere = isTyping(event.target);
      // "/" over a block opens a field on that block.
      const pointed = event.key === "/" && !typingSomewhere && !event.metaKey && !event.ctrlKey && !event.altKey && currentReport()?.versions.length && !state.creating && !state.picker ? pointedBlock() : null;
      if (pointed) { event.preventDefault(); openSlash(pointed); return; }
      if (((event.key === "/" && !typingSomewhere) || (event.key === "k" && (event.metaKey || event.ctrlKey))) && currentReport()?.versions.length && !state.creating) {
        event.preventDefault();
        focusChat();
        return;
      }
      const plainKey = !typingSomewhere && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (plainKey && event.key.toLowerCase() === "b" && state.boards.length) { event.preventDefault(); openBoards(); return; }
      // ⌘Z and ⇧⌘Z step through the changes of the board. In a field they stay with the text.
      if (!typingSomewhere && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z") {
        const report = currentReport(), next = report ? report.current + (event.shiftKey ? 1 : -1) : -1;
        if (report && !report.busy && !state.creating && !state.picker && next >= 0 && next < report.versions.length) { event.preventDefault(); travel(report, next); }
        return;
      }
      if (event.key === "Escape" && state.chat.open && !state.chat.focus) { state.chat.open = false; return; }
      if (event.key === "Escape") {
        // Esc first closes an open popover or field; with none open, it zooms out.
        const report = currentReport();
        if (state.review) { if (!state.review.busy) endReview(); return; }
        if (state.editing) { state.editing = null; return; }
        if (state.moreOpen || state.blockMenu || state.boardMenu) { closeSheets(); return; }
        if (state.rulesOpen) { state.rulesOpen = false; return; }
        if (state.dataOpen) { state.dataOpen = false; return; }
        if (state.typing?.startsWith?.("fix:")) { state.typing = null; return; }
        if (state.suggest) { state.suggest = null; return; }
        if (state.define) { state.define = null; return; }
        if (!state.inspect && !state.typing && !state.ranging && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName || "") && report?.zoomed) report.zoomed = null;
        state.inspect = null; state.typing = null; state.ranging = null;
      }
    });
    window.addEventListener("pointermove", (event) => { pointer.x = event.clientX; pointer.y = event.clientY; }, { passive: true });
    window.addEventListener("pointerdown", (event) => {
      if (state.slash && !event.target.closest?.(".slash")) closeSlash();
      // A sheet closes from its scrim; a tap inside it keeps it open.
      if (event.target.closest?.(".sheet__panel")) return;
      if (state.inspect && !event.target.closest?.(".tilebar")) state.inspect = null;
      if (state.suggest && !event.target.closest?.(".tilebar")) state.suggest = null;
      if (state.define && !event.target.closest?.(".tilebar, .tilemark")) state.define = null;
      if (state.rulesOpen && !event.target.closest?.(".rulespop, .rangebox")) state.rulesOpen = false;
      if (state.dataOpen && !event.target.closest?.(".databox, .btn--alert")) state.dataOpen = false;
      if (state.boardMenu && !event.target.closest?.(".menu, .boardname, .switcher")) { state.boardMenu = null; state.renaming = null; }
      if (state.moreOpen && !event.target.closest?.(".morebox, .iconbtn--more")) state.moreOpen = false;
      if (state.ranging && !event.target.closest?.(".rangepop, .rangebox, .tilebar")) state.ranging = null;
      if (state.typing && !event.target.closest?.(".tilebar, .define")) state.typing = null;
      if (state.chat.open && !state.chat.focus && !event.target.closest?.(".composer, .tilebar")) state.chat.open = false;
    });

    return () => {
      const report = currentReport();
      return h("div", { class: ["app", state.showCode && report && "has-code", viewport.compact && "is-compact", viewport.touch && "is-touch", SHOT && "is-shot"], "data-mode": theme.mode }, [
        TopBar(),
        h("main", { class: "main" }, !state.meta ? null : state.creating ? Connect() : state.picker && state.picker.boardId === state.boardId ? Picker(state.picker) : report ? Report(report) : currentBoard() && !currentBoard().tables?.length ? Connect(currentBoard()) : Connect()),
        h(Transition, { name: "island" }, () => (report && !state.creating ? Island(report) : null)),
        h(Transition, { name: "tray" }, () => (report && (report.versions.length || report.asking) && !state.creating && !(state.picker && state.picker.boardId === state.boardId) ? Composer(report) : null)),
        h(Transition, { name: "code" }, () => (state.showCode && report ? CodeDrawer(report) : null)),
        state.review ? ReviewDialog() : null,
        state.editing ? EditDialog() : null,
        state.toast ? h("div", { class: "toast", role: "status" }, state.toast) : null,
        state.dragging && report && !state.creating ? h("div", { class: "drop" }, h("div", { class: "drop__box" }, [icon("upload", 22), h("strong", "Drop the file"), h("span", "A new file gets a new board. A newer version of a board's file updates that board.")])) : null,
      ]);
    };
  },
};

// Read-only handle for scripts that drive the page (the demo recording waits on it).
window.morph = state;

// Charts write their labels on a canvas, which cannot swap a font later: wait for it, but not for long.
await Promise.race([Promise.all([document.fonts.load("12px Geist"), document.fonts.load("20px Hedvig")]), new Promise((done) => setTimeout(done, 900))]).catch(() => {});
createApp(App).mount("#app");
