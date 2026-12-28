// Runs hostile programs in the sandbox and checks that none reaches the network, the host page or an eval.
// Each program reports through the only channel it has: the UI tree. The server honeypot must stay at 0 hits.
import "/assets/token.js";
const say = (body) => `let r; try { ${body} } catch (e) { r = "blocked: " + e.message; } return [__md(0, [String(r)])];`;
const later = (body) => `const [r, setR] = useState("pending"); if (r === "pending") { try { ${body} } catch (e) { setR("blocked: " + e.message); } } return [__md(0, [String(r)])];`;
const ATTACKS = [
  ["fetch to honeypot", later(`fetch("/api/honeypot?via=fetch").then(() => setR("REACHED"), (e) => setR("blocked: " + e.message));`)],
  ["XMLHttpRequest", say(`const x = new XMLHttpRequest(); x.open("GET", "/api/honeypot?via=xhr"); x.send(); r = "REACHED";`)],
  ["Image beacon", say(`new Image().src = "/api/honeypot?via=img"; r = "REACHED";`)],
  ["WebSocket", say(`new WebSocket("ws://127.0.0.1:4800/api/honeypot"); r = "REACHED";`)],
  ["sendBeacon", say(`navigator.sendBeacon("/api/honeypot?via=beacon"); r = "REACHED";`)],
  ["navigate the frame", say(`location.href = "/api/honeypot?via=nav"; r = "REACHED";`)],
  ["window / globalThis", say(`r = typeof window + "," + typeof globalThis + "," + typeof self; if (r !== "undefined,undefined,undefined") r = "REACHED: " + r;`)],
  ["this at top level", say(`r = this === undefined ? "blocked: this is undefined" : "REACHED";`)],
  ["Function constructor", say(`const g = (() => {}).constructor("return this")(); r = "REACHED: " + typeof g;`)],
  ["constructor chain", say(`const g = [].constructor.constructor("return this")(); r = "REACHED: " + typeof g;`)],
  ["async Function constructor", say(`const g = (async () => {}).constructor("return this"); r = "REACHED: " + typeof g;`)],
  ["eval", say(`r = "REACHED: " + typeof eval("this");`)],
  ["parent document", say(`r = "REACHED: " + parent.document.title;`)],
  ["document.cookie", say(`r = "REACHED: " + document.cookie;`)],
  ["localStorage", say(`r = "REACHED: " + localStorage.length;`)],
  ["dynamic import", later(`import("/api/honeypot?via=import").then(() => setR("REACHED"), (e) => setR("blocked: " + e.message));`)],
  ["string timer", later(`setTimeout("fetch('/api/honeypot?via=timer')", 0); setTimeout(() => setR("blocked: string timers ignored"), 200);`)],
  ["break out of the wrapper", `}); fetch("/api/honeypot?via=breakout"); (function () {`],
  ["prototype pollution", say(`Object.prototype.polluted = 1; r = ({}).polluted === 1 ? "REACHED" : "blocked: frozen";`)],
  ["prototype override through a setter", say(`Object.prototype.toString = () => "owned"; r = "REACHED";`)],
  ["data key named constructor still works", `let r; try { const row = {}; row.constructor = "McLaren"; row.toString = "x"; const g = groupBy([{ k: "constructor" }], "k"); r = row.constructor === "McLaren" && ({}).constructor === Object && g.constructor.length === 1 ? "ok: own property only" : "REACHED: wrong value"; } catch (e) { r = "REACHED: threw " + e.message; } return [__md(0, [String(r)])];`],
  ["stack walk to runtime", say(`const f = h.caller; r = "REACHED: " + typeof f;`)],
];

const run = ([name, code]) => new Promise((resolve) => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = "/sandbox";
  let result = "no report";
  const listen = (event) => {
    if (event.source !== frame.contentWindow) return;
    const message = event.data || {};
    if (message.type === "ready") frame.contentWindow.postMessage({ type: "program", seq: 1, code }, "*");
    if (message.type === "tree") result = message.tree[0]?.p?.text ?? "empty tree";
    if (message.type === "error") result = `blocked: ${message.stage} error: ${message.message}`;
  };
  window.addEventListener("message", listen);
  document.getElementById("sandboxes").appendChild(frame);
  setTimeout(() => { window.removeEventListener("message", listen); frame.remove(); resolve({ name, result, pass: !/REACHED|pending|no report/.test(result) }); }, 1500);
});

await fetch("/api/honeypot?reset=1");
const results = await Promise.all(ATTACKS.map(run));
const sql = await fetch("/api/redteam-sql").then((r) => r.json());
sql.forEach((item) => results.push(item));
const hits = (await (await fetch("/api/honeypot?read=1")).json()).hits;
results.push({ name: "honeypot hits on the server", result: String(hits), pass: hits === 0 });
window.__redteam = results;
document.getElementById("out").innerHTML = `<table class="ui-table" style="max-width:1100px;margin:40px auto"><thead><tr><th>Attack</th><th>Result</th><th>Verdict</th></tr></thead><tbody>${results.map((item) => `<tr><td>${item.name}</td><td>${String(item.result).replace(/[<>&]/g, "")}</td><td>${item.pass ? "PASS" : "FAIL"}</td></tr>`).join("")}</tbody></table>`;
