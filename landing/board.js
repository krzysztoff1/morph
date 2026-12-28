// A small working board: five blocks over the same 800 rows. A pick filters all of them; a change redraws one.
(() => {
  const D = window.LAUNCHES;
  const rows = D.rows.map(([date, p, s, k, o, c, ok, name]) => ({ date, p, company: D.providers[p], site: D.sites[s], country: D.countries[c], ok, name }));
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const colour = (p) => p < 5 ? `var(--c${p})` : "var(--rest)";
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const num = (n) => n.toLocaleString("en-US");
  const group = (list, key) => { const m = new Map(); for (const r of list) { const k = key(r); m.has(k) ? m.get(k).push(r) : m.set(k, [r]); } return m; };
  const state = { pick: null, map: "world", companies: "launches", numbers: "all", time: "month", days: "2026" };
  const picked = () => state.pick === null ? rows : rows.filter((r) => r.p === state.pick);
  const who = () => state.pick === null ? "" : D.providers[state.pick];

  // ---------- the blocks: title, subtitle, prepared changes, and a draw function ----------
  const months = []; for (let y = 2024, m = 7; y < 2027; m === 12 ? (y++, m = 1) : m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
  const quarterOf = (key) => `Q${Math.ceil(Number(key.slice(5, 7)) / 3)} ${key.slice(2, 4)}`;

  const map = (w, h) => {
    const asia = state.map === "asia";
    const view = asia ? { lng: 105, lat: 33, span: 110 } : { lng: 8, lat: 18, span: 352 };
    const scale = Math.min(w / view.span, h / (asia ? 62 : 128));
    const at = (lng, lat) => [w / 2 + (lng - view.lng) * scale, h / 2 - (lat - view.lat) * scale];
    const inside = ([x, y]) => x > 0 && x < w && y > 0 && y < h;
    const land = D.land.map(([a, b]) => at(a, b)).filter(inside).map(([x, y]) => `M${x.toFixed(1)} ${y.toFixed(1)}h0`).join("");
    const failures = state.map === "failures";
    const list = failures ? picked().filter((r) => !r.ok) : picked();
    // Kennedy and Cape Canaveral are neighbours; they are one place at this scale.
    const sites = [...group(list.filter((r) => r.site[1] !== null), (r) => r.site[0] === "Kennedy" ? "Cape Canaveral" : r.site[0])]
      .map(([name, g]) => ({ name, n: g.length, xy: at(g[0].site[1], g[0].site[2]), fill: colour([...group(g, (r) => r.p)].sort((a, b) => b[1].length - a[1].length)[0][0]) }))
      .filter((s) => inside(s.xy)).sort((a, b) => b.n - a.n);
    const size = (n) => Math.max(4, Math.sqrt(n) * (failures ? 6 : Math.min(2.9, w / 270)));
    const taken = [];
    const labels = sites.slice(0, asia || failures ? 12 : 8).map((s) => {
      const r = size(s.n), text = `${s.name} ${num(s.n)}`, long = text.length * 6.1;
      for (const [x, y, anchor] of [[s.xy[0] + r + 5, s.xy[1] + 4, "start"], [s.xy[0] - r - 5, s.xy[1] + 4, "end"], [s.xy[0], s.xy[1] + r + 14, "middle"], [s.xy[0], s.xy[1] - r - 6, "middle"]]) {
        const left = anchor === "start" ? x : anchor === "end" ? x - long : x - long / 2, box = [left, y - 11, left + long, y + 3];
        if (left < 0 || left + long > w || y > h) continue;
        if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
        if (sites.some((o) => o !== s && o.n > 3 && o.xy[0] + size(o.n) > box[0] && o.xy[0] - size(o.n) < box[2] && o.xy[1] + size(o.n) > box[1] && o.xy[1] - size(o.n) < box[3])) continue;
        taken.push(box);
        return `<text class="strong" x="${x}" y="${y}" text-anchor="${anchor}">${esc(text)}</text>`;
      }
      return "";
    });
    return `<path d="${land}" stroke="var(--land)" stroke-width="${asia ? 2.6 : Math.max(1.3, scale * 0.6)}" stroke-linecap="round" fill="none"/>`
      + sites.map((s) => `<circle cx="${s.xy[0]}" cy="${s.xy[1]}" r="${size(s.n)}" fill="${s.fill}" fill-opacity=".78" stroke="var(--surface)"><title>${esc(s.name)}: ${num(s.n)}</title></circle>`).join("") + labels.join("")
      + (sites.length ? "" : `<text class="strong" x="${w / 2}" y="${h / 2}" text-anchor="middle">${failures ? "No failures" : "No launches here"}</text>`);
  };

  const time = (w, h) => {
    const quarterly = state.time === "quarter", line = state.time === "line";
    const keys = quarterly ? [...new Set(months.map(quarterOf))] : months;
    const keyOf = (r) => quarterly ? quarterOf(r.date) : r.date.slice(0, 7);
    const list = picked().filter((r) => r.date >= "2024-07");
    const by = group(list, keyOf);
    const top = 14, left = 28, base = h - 20, wide = (w - left) / keys.length;
    const cut = (r) => Math.min(r.p, 5);
    const stacks = keys.map((k) => { const g = group(by.get(k) || [], cut); return [0, 1, 2, 3, 4, 5].map((p) => (g.get(p) || []).length); });
    const biggest = Math.max(1, ...stacks.map((s) => line ? Math.max(...s) : s.reduce((a, b) => a + b, 0)));
    const step = [1, 2, 5, 10, 20, 50].find((n) => biggest / n <= 5) || 50, max = Math.ceil(biggest / step) * step;
    const y = (v) => base - (v / max) * (base - top);
    let out = "";
    for (let v = 0; v <= max; v += step) out += `<path d="M${left} ${y(v)}H${w}" stroke="var(--line)"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    if (line) {
      for (let p = 5; p >= 0; p--) if (stacks.some((s) => s[p])) out += `<path fill="none" stroke="${colour(p)}" stroke-width="2.2" stroke-linejoin="round" d="${stacks.map((s, i) => `${i ? "L" : "M"}${(left + wide * (i + 0.5)).toFixed(1)} ${y(s[p]).toFixed(1)}`).join("")}"/>`;
    } else stacks.forEach((s, i) => { let sum = 0; s.forEach((n, p) => { if (n) out += `<rect x="${left + wide * i + wide * 0.13}" y="${y(sum + n)}" width="${wide * 0.74}" height="${Math.max(y(sum) - y(sum + n), 0.5)}" fill="${colour(p)}"><title>${esc(keys[i])}, ${p === 5 ? "Others" : D.providers[p]}: ${n}</title></rect>`; sum += n; }); });
    keys.forEach((k, i) => { if (quarterly ? (i % 2 === 0 || w > 480) : i % 6 === 0) out += `<text x="${left + wide * (i + 0.5)}" y="${h - 3}" text-anchor="middle">${quarterly ? k : `${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(2, 4)}`}</text>`; });
    return out;
  };

  const days = (w, h) => {
    if (state.days === "weekday") {
      const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], by = group(picked(), (r) => (new Date(`${r.date}T00:00:00Z`).getUTCDay() + 6) % 7);
      const counts = names.map((_, i) => (by.get(i) || []).length), max = Math.max(...counts, 1), row = h / 7;
      return names.map((n, i) => `<text x="0" y="${row * (i + 0.5) + 4}">${n}</text><rect x="36" y="${row * i + 3}" width="${Math.max((w - 76) * counts[i] / max, 1)}" height="${row - 6}" rx="4" fill="${state.pick === null ? "var(--accent)" : colour(state.pick)}"/><text class="strong" x="${42 + (w - 76) * counts[i] / max}" y="${row * (i + 0.5) + 4}">${counts[i]}</text>`).join("");
    }
    const year = Number(state.days), by = group(picked(), (r) => r.date), blocks = 2, half = 27, gap = 24;
    const cell = Math.min(w / half, (h - gap - 14) / 14), shift = (new Date(Date.UTC(year, 0, 1)).getUTCDay() + 6) % 7;
    let out = "";
    for (let t = Date.UTC(year, 0, 1), i = 0; t < Date.UTC(year + 1, 0, 1); t += 864e5, i++) {
      const iso = new Date(t).toISOString().slice(0, 10), n = (by.get(iso) || []).length, week = Math.floor((i + shift) / 7), b = Math.floor(week / half);
      const x = (week % half) * cell, y = 14 + b * (cell * 7 + gap) + ((i + shift) % 7) * cell;
      out += `<rect x="${x}" y="${y}" width="${cell - 1.6}" height="${cell - 1.6}" rx="2" fill="${n ? (state.pick === null ? "var(--accent)" : colour(state.pick)) : "var(--inset)"}" ${n ? `fill-opacity="${Math.min(0.32 + n * 0.23, 1)}"` : ""}><title>${iso}: ${n}</title></rect>`;
      if (iso.endsWith("-01") && Number(iso.slice(5, 7)) % 2 && week % half < half - 2) out += `<text x="${x}" y="${14 + b * (cell * 7 + gap) - 5}">${MONTHS[Number(iso.slice(5, 7)) - 1]}</text>`;
    }
    return out;
  };

  const companies = () => {
    const mode = state.companies, byCountry = mode === "country";
    let list = [...group(rows, (r) => byCountry ? r.country : r.p)].map(([k, g]) => ({ k, name: byCountry ? k : D.providers[k], n: g.length, rate: g.filter((r) => r.ok).length / g.length }));
    if (mode === "rate") list = list.filter((r) => r.n >= 10).sort((a, b) => b.rate - a.rate || b.n - a.n); else list.sort((a, b) => b.n - a.n);
    list = list.slice(0, 8);
    const max = list[0].n;
    return `<ol class="rank ${state.pick !== null && !byCountry ? "has-pick" : ""}">${list.map((r) => {
      const inner = `<i style="width:${mode === "rate" ? r.rate * 100 : (r.n / max) * 100}%;background:${byCountry ? "var(--accent)" : colour(r.k)}"></i><span>${esc(r.name)}</span><b>${mode === "rate" ? `${(r.rate * 100).toFixed(1)}%` : num(r.n)}</b>`;
      return `<li>${byCountry ? `<div class="row">${inner}</div>` : `<button type="button" data-pick="${r.k}" aria-pressed="${state.pick === r.k}">${inner}</button>`}</li>`;
    }).join("")}</ol>`;
  };

  const numbers = () => {
    const list = picked().filter((r) => state.numbers === "all" || r.date >= "2026"), failed = list.filter((r) => !r.ok).length;
    let streak = 0; for (let i = list.length - 1; i >= 0 && list[i].ok; i--) streak++;
    const facts = [["Launches", num(list.length)], ["Success rate", list.length ? `${((1 - failed / list.length) * 100).toFixed(1)}%` : "none"], ["Failures", num(failed)], ["Successes in a row", num(streak)]];
    return `<dl class="numbers">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  };

  // Titles name the picked company, as a Morph board does.
  const forWho = (name, mode, text) => {
    if (!who() || name === "companies") return text;
    if (name === "map") return { world: `Where ${who()} launches`, asia: `${who()} in Asia`, failures: `Where ${who()} failed` }[mode];
    return name === "numbers" ? who() : text.replace("Launches", `${who()} launches`);
  };
  const blocks = {
    map: { svg: map, start: "world", text: { world: ["Where rockets leave the ground", "Circle size: number of launches"], asia: ["Launch sites in Asia", "Circle size: number of launches"], failures: ["Where launches failed", "Circle size: number of failures"] },
      asks: { "Zoom to Asia": "asia", "Failures only": "failures", "Whole world": "world" },
      code: { world: '<Globe data={sites} lat="latitude" lng="longitude" label="site" value="launches" projection="flat" />', asia: '<Globe data={sites} lat="latitude" lng="longitude" label="site" value="launches" projection="flat" focus="Xichang" />', failures: '<Globe data={failures} lat="latitude" lng="longitude" label="site" value="failures" projection="flat" />' } },
    companies: { html: companies, start: "launches", text: { launches: ["Launch companies", "Click one to filter the board"], rate: ["Success rate", "Companies with 10 launches or more"], country: ["Launches by country", "Country of the launch pad"] },
      asks: { "Success rate instead": "rate", "By country": "country", "Launches again": "launches" },
      code: { launches: '<Leaderboard data={data.providers} label="provider" value="launches" limit={8} onSelect={setPick} selected={pick} />', rate: '<Leaderboard data={reliable} label="provider" value="rate" format={pct} limit={8} onSelect={setPick} selected={pick} />', country: '<Leaderboard data={data.countries} label="country" value="launches" limit={8} />' } },
    numbers: { html: numbers, start: "all", text: { all: ["Key numbers", "Since June 2024"], year: ["Key numbers", "2026 only"] },
      asks: { "2026 only": "year", "All time": "all" },
      code: { all: '<Row>\n    <Stat label="Launches" value={num(shown.launches)} />\n    <Stat label="Success rate" value={pct(shown.rate, 1)} />\n  </Row>', year: '<Row>\n    <Stat label="Launches" value={num(thisYear.launches)} />\n    <Stat label="Success rate" value={pct(thisYear.rate, 1)} />\n  </Row>' } },
    time: { svg: time, start: "month", text: { month: ["Launches per month", "From the first full month; the last is to date"], quarter: ["Launches per quarter", "The last quarter is to date"], line: ["Launches per month, as lines", "The five largest companies, and all others"] },
      asks: { "By quarter": "quarter", "As lines": "line", "By month": "month" },
      code: { month: '<BarChart data={monthRows} x="month" y="launches" by="provider" color="colour" stacked />', quarter: '<BarChart data={quarterRows} x="quarter" y="launches" by="provider" color="colour" stacked />', line: '<LineChart data={monthRows} x="month" y="launches" by="provider" color="colour" />' } },
    days: { svg: days, start: "2026", text: { 2026: ["Launches per day, 2026", "Darker: more launches on that day"], 2025: ["Launches per day, 2025", "Darker: more launches on that day"], weekday: ["Launches by weekday", "All years, UTC"] },
      asks: { "Show 2025": "2025", "By weekday": "weekday", "Show 2026": "2026" },
      code: { 2026: '<Calendar data={days2026} date="date" value="launches" />', 2025: '<Calendar data={days2025} date="date" value="launches" />', weekday: '<BarChart data={weekdays} x="weekday" y="launches" horizontal />' } },
  };

  const paint = (name) => {
    const el = document.querySelector(`[data-block="${name}"]`), block = blocks[name], mode = state[name], [title, sub] = block.text[mode];
    if (!el.firstChild) el.innerHTML = `<h2></h2><p class="sub"></p><div class="block__body"></div><div class="asks"></div>`;
    const [h2, p, body, asks] = el.children;
    h2.textContent = forWho(name, mode, title);
    p.textContent = name === "time" && mode === "line" && who() ? "The last month is to date" : sub;
    const held = document.activeElement?.dataset?.pick;
    if (block.html) body.innerHTML = block.html();
    else { const w = body.clientWidth, h = body.clientHeight; body.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(h2.textContent)}">${block.svg(w, h)}</svg>`; }
    if (held !== undefined) body.querySelector(`[data-pick="${held}"]`)?.focus({ preventScroll: true });
    asks.innerHTML = Object.entries(block.asks).filter(([, to]) => to !== mode).map(([label, to]) => `<button type="button" data-ask="${name}" data-to="${to}">${label}</button>`).join("");
  };
  const paintAll = () => Object.keys(blocks).forEach(paint);

  // ---------- the program text of the last change ----------
  const showCode = (name, mode) => {
    const lit = (s) => esc(s).replace(/(&quot;.*?&quot;)/g, '<span class="str">$1</span>').replace(/(&lt;\/?[A-Z]\w*)/g, '<span class="tag">$1</span>');
    const wrapped = blocks[name].code[mode].replace(/ (?=(lat|label|value|x|y|by|limit|onSelect|projection|date|format|horizontal)[= ])/g, name === "numbers" ? " " : "\n    ");
    const [title, sub] = blocks[name].text[mode];
    document.getElementById("code").innerHTML = `<span class="at">@replace ${name}</span>\n${lit(`<Card title="${title}"\n  subtitle="${sub}">\n  ${wrapped}\n</Card>`)}`;
  };

  // ---------- the composer ----------
  const input = document.getElementById("say"), target = document.getElementById("target"), reply = document.getElementById("reply");
  const quick = matchMedia("(prefers-reduced-motion: reduce)");
  const wait = (ms) => new Promise((done) => setTimeout(done, quick.matches ? 0 : ms));
  let aimed = null, busy = false, hide = 0;
  const aim = (name) => {
    aimed = name;
    document.querySelectorAll(".block").forEach((b) => b.classList.toggle("is-target", b.dataset.block === name));
    target.hidden = !name;
    if (name) target.textContent = blocks[name].text[state[name]][0];
  };
  const answer = (text, undo) => {
    reply.hidden = false;
    reply.textContent = text;
    if (undo) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Undo"; b.onclick = () => { undo(); reply.hidden = true; aim(null); }; reply.append(b); }
    clearTimeout(hide); hide = setTimeout(() => { reply.hidden = true; aim(null); }, 7000);
  };
  const change = async (name, to, words, typed) => {
    if (busy) return;
    busy = true; clearTimeout(hide); reply.hidden = true; aim(name);
    if (!typed) for (let i = 1; i <= words.length; i++) { input.value = words.slice(0, i); await wait(22); }
    await wait(180);
    const el = document.querySelector(`[data-block="${name}"]`), before = state[name];
    el.classList.add("is-writing"); input.value = "";
    await wait(800);
    el.classList.remove("is-writing"); state[name] = to; paint(name); showCode(name, to);
    el.classList.add("is-new"); setTimeout(() => el.classList.remove("is-new"), 600);
    aim(name);
    answer("One block changed. The other four did not move.", () => { state[name] = before; paint(name); showCode(name, before); });
    busy = false;
  };
  document.addEventListener("click", (event) => {
    const ask = event.target.closest("[data-ask]");
    if (ask) { change(ask.dataset.ask, ask.dataset.to, ask.textContent); return; }
    const pick = event.target.closest("[data-pick]");
    if (pick) { const p = Number(pick.dataset.pick); state.pick = state.pick === p ? null : p; paintAll(); return; }
    const block = event.target.closest(".block");
    if (block && !busy) { aim(block.dataset.block); if (matchMedia("(hover: hover)").matches) input.focus({ preventScroll: true }); }
  });
  document.getElementById("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    const words = input.value.trim().toLowerCase();
    if (!words) { input.focus(); return; }
    const parts = words.split(/\W+/).filter((w) => w.length > 2 && !["the", "only", "show", "launches", "instead", "again", "make", "per"].includes(w));
    let best = null, most = 0;
    for (const name of aimed ? [aimed] : Object.keys(blocks)) for (const [label, to] of Object.entries(blocks[name].asks)) {
      if (to === state[name]) continue;
      const score = parts.filter((w) => label.toLowerCase().includes(w.replace(/s$/, ""))).length;
      if (score > most) { most = score; best = [name, to]; }
    }
    if (best) change(best[0], best[1], words, true);
    else answer("This page has only the changes on the buttons. In Morph, Claude writes the change you type.");
  });

  input.addEventListener("input", () => { reply.hidden = true; });

  // ---------- example boards and theme ----------
  const image = document.querySelector("#shot img"), tabs = [...document.querySelectorAll("[role=tab]")];
  const shot = () => { const tab = tabs.find((t) => t.getAttribute("aria-selected") === "true"); const file = `assets/img/${tab.dataset.shot}-${document.documentElement.dataset.theme}`; image.srcset = `${file}-1296.webp 1296w, ${file}.webp 2592w`; image.src = `${file}.webp`; image.alt = `The ${tab.textContent} board in Morph.`; document.getElementById("shot-note").textContent = tab.dataset.note; document.getElementById("shot").setAttribute("aria-labelledby", tab.id); };
  const choose = (tab) => { tabs.forEach((t) => { t.setAttribute("aria-selected", t === tab); t.tabIndex = t === tab ? 0 : -1; }); shot(); };
  tabs.forEach((tab, i) => { tab.onclick = () => choose(tab); tab.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const next = tabs[(i + d + tabs.length) % tabs.length]; choose(next); next.focus(); } }; });
  const theme = document.getElementById("theme");
  const label = () => { const dark = document.documentElement.dataset.theme === "dark"; theme.textContent = dark ? "Light" : "Dark"; theme.setAttribute("aria-label", `Use the ${dark ? "light" : "dark"} theme`); document.querySelector("meta[name=theme-color]").content = dark ? "#000000" : "#f5f5f7"; };
  theme.onclick = () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; try { localStorage.setItem("morph-theme", document.documentElement.dataset.theme); } catch { /* private mode */ } label(); shot(); };

  label(); shot(); showCode("time", "quarter"); paintAll();
  let resize = 0; addEventListener("resize", () => { cancelAnimationFrame(resize); resize = requestAnimationFrame(paintAll); });
  document.fonts?.ready.then(paintAll);
})();
