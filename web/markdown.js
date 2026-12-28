// Markdown to Vue vnodes. It builds elements only, never HTML strings, so model text cannot inject markup.
import { h } from "/vendor/vue.js";

const INLINE = /(\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|`([^`]+?)`|\[([^\]]+?)\]\([^)]*\))/g;

export const inline = (text) => {
  const out = [];
  let last = 0;
  for (const match of String(text).matchAll(INLINE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[2] || match[3]) out.push(h("strong", inline(match[2] || match[3])));
    else if (match[4]) out.push(h("em", inline(match[4])));
    else if (match[5]) out.push(h("code", { class: "md-code" }, match[5]));
    else if (match[6]) out.push(match[6]);
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
};

const splitRow = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

const table = (lines) => {
  const [head, , ...body] = lines;
  return h("div", { class: "ui-table-wrap" }, h("table", { class: "ui-table" }, [
    h("thead", h("tr", splitRow(head).map((cell) => h("th", inline(cell))))),
    h("tbody", body.map((line) => h("tr", splitRow(line).map((cell) => h("td", inline(cell)))))),
  ]));
};

export const markdown = (text) => {
  const lines = String(text).split("\n");
  const blocks = [];
  let index = 0;
  const take = (test) => {
    const taken = [];
    while (index < lines.length && test(lines[index])) taken.push(lines[index++]);
    return taken;
  };

  while (index < lines.length) {
    const line = lines[index];
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (!line.trim()) {
      index += 1;
    } else if (heading) {
      blocks.push(h(`h${heading[1].length}`, { class: `md-h md-h${heading[1].length}` }, inline(heading[2])));
      index += 1;
    } else if (/^\s*```/.test(line)) {
      index += 1;
      const code = take((item) => !/^\s*```/.test(item));
      index += 1;
      blocks.push(h("pre", { class: "md-pre" }, code.join("\n")));
    } else if (/^\s*([-*]{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(h("hr", { class: "ui-divider" }));
      index += 1;
    } else if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[index + 1] || "")) {
      blocks.push(table(take((item) => /^\s*\|/.test(item))));
    } else if (/^\s*[-*•]\s+/.test(line)) {
      blocks.push(h("ul", { class: "md-list" }, take((item) => /^\s*[-*•]\s+/.test(item)).map((item) => h("li", inline(item.replace(/^\s*[-*•]\s+/, ""))))));
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      blocks.push(h("ol", { class: "md-list" }, take((item) => /^\s*\d+[.)]\s+/.test(item)).map((item) => h("li", inline(item.replace(/^\s*\d+[.)]\s+/, ""))))));
    } else if (/^\s*>\s?/.test(line)) {
      blocks.push(h("blockquote", { class: "md-quote" }, inline(take((item) => /^\s*>\s?/.test(item)).map((item) => item.replace(/^\s*>\s?/, "")).join(" "))));
    } else {
      const paragraph = take((item) => item.trim() && !/^(#{1,4}\s|\s*```|\s*[-*•]\s+|\s*\d+[.)]\s+|\s*>|\s*\|)/.test(item));
      if (paragraph.length) blocks.push(h("p", { class: "md-p" }, inline(paragraph.join(" "))));
      else index += 1;
    }
  }
  return blocks;
};
