// Streaming compiler: model output (Markdown + JSX + fenced JS) -> JavaScript statements.
//
// It accepts any prefix of the model output. An open JSX element gets an implicit end tag as soon as
// its start tag is complete; unfinished expressions and unfinished JS blocks are withheld. The result
// is always syntactically complete, so the runtime can run it while the model still writes.

class Incomplete extends Error {}

type Attr = { name: string | null; code: string; spread: boolean };
type El = { kind: "el"; name: string | null; attrs: Attr[]; children: Node[] };
type Node = El | { kind: "text"; value: string } | { kind: "expr"; code: string };

export type Compiled = { js: string[]; out: string[]; blocks: number; pending: boolean };

const JS_LANGS = ["js", "javascript", "jsx", "ts", "tsx"];
const WRAPPER_LANGS = ["mdx", "md", "markdown"];
const KEYWORDS = new Set(["return", "typeof", "case", "do", "else", "void", "delete", "new", "await", "yield", "in", "of", "default"]);
const NAME = /[A-Za-z0-9_.$]/;
const WORD = /[A-Za-z0-9_$]/;

// State survives a rewrite of the program when the variable keeps its name, so hooks are keyed by
// the name they are bound to, not by call order.
const nameHooks = (js: string) =>
  js
    .replace(/\b(const|let|var)(\s*\[\s*)([A-Za-z_$][\w$]*)(\s*(?:,\s*[A-Za-z_$][\w$]*\s*)?\]\s*=\s*)useState\(/g, (_m, decl, open, name, rest) => `${decl}${open}${name}${rest}__state(${JSON.stringify(name)},`)
    .replace(/\b(const|let|var)(\s+)([A-Za-z_$][\w$]*)(\s*=\s*)useRef\(/g, (_m, decl, space, name, eq) => `${decl}${space}${name}${eq}__ref(${JSON.stringify(name)},`);

export class Compiler {
  private c: string;
  private n: number;
  private i = 0;
  private stack: (string | null)[] = [];
  private out: string[] = [];
  private js: string[] = [];
  private blocks = 0;
  private pending = false;
  private eofInElement = false;

  constructor(source: string, private final: boolean, private prefix = "") {
    this.c = source.replace(/\r\n/g, "\n");
    this.n = this.c.length;
  }

  static compile(source: string, final = false, prefix = ""): Compiled {
    const compiler = new Compiler(source, final, prefix);
    compiler.scanDocument();
    return { js: compiler.js, out: compiler.out, blocks: compiler.blocks, pending: compiler.pending };
  }

  // ---------- document level ----------

  private scanDocument() {
    let md = "";
    while (this.i < this.n) {
      const newline = this.c.indexOf("\n", this.i);
      const lineEnd = newline === -1 ? this.n : newline;
      const line = this.c.slice(this.i, lineEnd);
      // The document adds a line end after the last line, so blank text can follow it.
      const lastLine = this.c.slice(lineEnd).trim() === "";
      const fence = line.match(/^\s*```\s*([A-Za-z]*)\s*$/);

      if (fence) {
        this.flushMarkdown(md);
        md = "";
        if (!this.scanFence(fence[1].toLowerCase(), lineEnd)) break;
      } else if (/^\s*<(?:[A-Za-z]|>)/.test(line) && !(lastLine && !this.final && /^\s*<[A-Za-z]*$/.test(line))) {
        this.flushMarkdown(md);
        md = "";
        this.i += line.match(/^\s*/)![0].length;
        if (!this.scanJsxBlock()) break;
      } else {
        if (lastLine && !this.final && /^\s*(?:<[A-Za-z]*|`{1,3}[A-Za-z]*)$/.test(line)) {
          this.pending = true;
          break;
        }
        md += line + "\n";
        this.i = lineEnd + 1;
      }
    }
    this.flushMarkdown(md);
  }

  private key() {
    return JSON.stringify(`${this.prefix}${this.blocks++}`);
  }

  private flushMarkdown(text: string) {
    text = text.replace(/^\n+|\s+$/g, "");
    if (!text) return;
    const parts = this.markdownParts(text);
    if (!parts.length) return;
    const key = this.key();
    this.out.push(`try{__o.push(__md(${key},[${parts.join(",")}]))}catch(e){__err(${key},e)}`);
  }

  private sub<T>(text: string, run: () => T): T {
    const saved = [this.c, this.n, this.i] as const;
    this.c = text;
    this.n = text.length;
    this.i = 0;
    try {
      return run();
    } finally {
      [this.c, this.n, this.i] = saved;
      this.eofInElement = false;
    }
  }

  // Splits markdown text into literal parts and `{expression}` parts.
  private markdownParts(text: string): string[] {
    return this.sub(text, () => {
      const parts: string[] = [];
      let literal = "";
      while (this.i < this.n) {
        const ch = this.c[this.i];
        if (ch === "\\" && this.c[this.i + 1] === "{") {
          literal += "{";
          this.i += 2;
        } else if (ch === "{") {
          const start = this.i;
          this.i += 1;
          try {
            const code = this.scanJs(true);
            if (literal) parts.push(JSON.stringify(literal));
            literal = "";
            if (code.trim()) parts.push(`(${code})`);
          } catch (error) {
            if (!(error instanceof Incomplete)) throw error;
            if (this.final) literal += this.c.slice(start);
            else this.pending = true;
            this.i = this.n;
          }
        } else {
          literal += ch;
          this.i += 1;
        }
      }
      if (!(literal.trim() === "" && parts.length === 0)) parts.push(JSON.stringify(literal));
      return parts;
    });
  }

  // Returns false when the fence is not closed yet and the scan must stop.
  private scanFence(lang: string, lineEnd: number): boolean {
    const bodyStart = Math.min(lineEnd + 1, this.n);
    const close = this.findFenceClose(bodyStart);
    let body: string;
    let after: number;
    if (!close) {
      if (!this.final) {
        this.pending = true;
        return false;
      }
      body = this.c.slice(bodyStart);
      after = this.n;
    } else {
      body = this.c.slice(bodyStart, close[0]);
      after = close[1];
    }

    if (WRAPPER_LANGS.includes(lang) || (JS_LANGS.includes(lang) && body.trimStart().startsWith("<"))) {
      const nested = new Compiler(body, true, this.prefix);
      nested.blocks = this.blocks;
      nested.scanDocument();
      this.out.push(...nested.out);
      this.js.push(...nested.js);
      this.blocks = nested.blocks;
    } else if (JS_LANGS.includes(lang) || lang === "") {
      let code = body;
      try {
        code = this.sub(body, () => this.scanJs(false));
      } catch (error) {
        if (!(error instanceof Incomplete)) throw error;
      }
      this.js.push(`${nameHooks(code)}\n;`);
    } else {
      this.out.push(`__o.push(__md(${this.key()},[${JSON.stringify("```" + lang + "\n" + body + "```")}]));`);
    }
    this.i = after;
    return true;
  }

  private findFenceClose(from: number): [number, number] | null {
    let i = from;
    while (i < this.n) {
      const newline = this.c.indexOf("\n", i);
      const lineEnd = newline === -1 ? this.n : newline;
      if (/^\s*```\s*$/.test(this.c.slice(i, lineEnd))) return [i, Math.min(lineEnd + 1, this.n)];
      i = lineEnd + 1;
    }
    return null;
  }

  // Returns false when the end of input was reached inside the block.
  private scanJsxBlock(): boolean {
    const start = this.i;
    let node: El;
    try {
      node = this.parseElement();
    } catch (error) {
      if (!(error instanceof Incomplete)) throw error;
      this.i = this.n;
      this.pending = true;
      return false;
    }
    const key = this.key();
    this.out.push(`try{__o.push(__blk(${key},${this.gen(node)}))}catch(e){__err(${key},e)}`);
    if (this.eofInElement) this.pending = true;
    return this.i < this.n && this.i > start;
  }

  // ---------- JSX ----------

  private parseElement(): El {
    if (this.c[this.i] !== "<") throw new Incomplete();
    this.i += 1;
    const name = this.scanWhile(NAME);
    if (this.i >= this.n) throw new Incomplete();
    const element: El = { kind: "el", name: name || null, attrs: [], children: [] };
    if (this.parseAttributes(element)) return element;
    this.stack.push(element.name);
    this.parseChildren(element);
    this.stack.pop();
    return element;
  }

  // Returns true when the element is self-closing.
  private parseAttributes(element: El): boolean {
    for (;;) {
      this.skipSpace();
      if (this.i >= this.n) throw new Incomplete();
      const ch = this.c[this.i];
      if (ch === "/") {
        if (this.c[this.i + 1] === undefined) throw new Incomplete();
        this.i += 2;
        return true;
      } else if (ch === ">") {
        this.i += 1;
        return false;
      } else if (ch === "{") {
        this.i += 1;
        const code = this.scanJs(true).trim();
        element.attrs.push({ name: null, code: code.replace(/^\.\.\./, ""), spread: true });
      } else {
        const name = this.scanWhile(/[A-Za-z0-9_\-:]/);
        if (!name) {
          this.i += 1;
          continue;
        }
        if (this.i >= this.n) throw new Incomplete();
        element.attrs.push({ name, code: this.parseAttributeValue(), spread: false });
      }
    }
  }

  private parseAttributeValue(): string {
    this.skipSpace();
    if (this.c[this.i] !== "=") return "true";
    this.i += 1;
    this.skipSpace();
    if (this.i >= this.n) throw new Incomplete();
    const quote = this.c[this.i];
    if (quote === '"' || quote === "'") {
      const close = this.c.indexOf(quote, this.i + 1);
      if (close === -1) throw new Incomplete();
      const value = this.c.slice(this.i + 1, close);
      this.i = close + 1;
      return JSON.stringify(value);
    }
    if (quote === "{") {
      this.i += 1;
      return `(${this.scanJs(true)})`;
    }
    return JSON.stringify(this.scanWhile(/[^\s>\/]/));
  }

  private parseChildren(element: El) {
    for (;;) {
      if (this.i >= this.n) return this.eof();
      const ch = this.c[this.i];
      const next = this.c[this.i + 1];
      if (ch === "<" && next === undefined) {
        this.i = this.n;
        return this.eof();
      } else if (ch === "<" && next === "/") {
        if (this.closeTag(element)) return;
      } else if (ch === "<" && /[A-Za-z>]/.test(next)) {
        try {
          element.children.push(this.parseElement());
        } catch (error) {
          if (!(error instanceof Incomplete)) throw error;
          this.i = this.n;
          return this.eof();
        }
      } else if (ch === "{") {
        this.i += 1;
        let code: string;
        try {
          code = this.scanJs(true);
        } catch (error) {
          if (!(error instanceof Incomplete)) throw error;
          this.i = this.n;
          return this.eof();
        }
        if (code.trim()) element.children.push({ kind: "expr", code });
      } else {
        const text = this.jsxText(this.scanText());
        if (text) element.children.push({ kind: "text", value: text });
      }
    }
  }

  private eof() {
    this.eofInElement = true;
  }

  // Returns true when the current element is closed (by its own tag or by an ancestor's tag).
  private closeTag(element: El): boolean {
    const start = this.i;
    this.i += 2;
    const name = this.scanWhile(NAME);
    this.skipSpace();
    if (this.i >= this.n) {
      this.eof();
      return true;
    }
    if (this.c[this.i] === ">") this.i += 1;
    if (name === (element.name ?? "")) return true;
    if (this.stack.slice(0, -1).includes(name)) {
      this.i = start;
      return true;
    }
    return false;
  }

  private scanText(): string {
    const start = this.i;
    while (this.i < this.n) {
      const ch = this.c[this.i];
      if (ch === "{") break;
      if (ch === "<" && (this.c[this.i + 1] === undefined || /[A-Za-z\/>]/.test(this.c[this.i + 1]))) break;
      this.i += 1;
    }
    return this.c.slice(start, this.i);
  }

  private jsxText(raw: string): string {
    if (!raw.includes("\n")) return raw;
    const lines = raw.split("\n");
    const last = lines.length - 1;
    return lines
      .map((line, index) => {
        if (index !== 0) line = line.trimStart();
        if (index !== last) line = line.trimEnd();
        return line;
      })
      .filter((line) => line !== "")
      .join(" ");
  }

  private gen(node: Node): string {
    if (node.kind === "text") return JSON.stringify(node.value);
    if (node.kind === "expr") return `(${node.code})`;
    const type = node.name === null ? "__F" : /^[a-z]/.test(node.name) ? JSON.stringify(node.name) : node.name;
    const props = node.attrs.map((a) => (a.spread ? `...(${a.code})` : `${JSON.stringify(a.name)}:${a.code}`)).join(",");
    return `h(${type},{${props}}${node.children.map((child) => `,${this.gen(child)}`).join("")})`;
  }

  // ---------- JavaScript ----------

  // Copies JavaScript source, replacing nested JSX with h() calls. With untilBrace it stops at the
  // closing brace of an expression container and throws Incomplete at the end of input.
  private scanJs(untilBrace: boolean): string {
    let out = "";
    let depth = 0;
    let prev: "value" | "op" | "open" | null = null;
    for (;;) {
      const ch = this.c[this.i];
      if (ch === undefined) {
        if (untilBrace) throw new Incomplete();
        return out;
      }
      if (ch === '"' || ch === "'") {
        out += this.scanString(ch);
        prev = "value";
      } else if (ch === "`") {
        out += this.scanTemplate();
        prev = "value";
      } else if (ch === "/" && this.c[this.i + 1] === "/") {
        const stop = this.c.indexOf("\n", this.i);
        if (stop === -1 && untilBrace) throw new Incomplete();
        this.i = stop === -1 ? this.n : stop;
      } else if (ch === "/" && this.c[this.i + 1] === "*") {
        const stop = this.c.indexOf("*/", this.i + 2);
        if (stop === -1 && untilBrace) throw new Incomplete();
        this.i = stop === -1 ? this.n : stop + 2;
      } else if (ch === "{" || ch === "(" || ch === "[") {
        depth += 1;
        out += ch;
        this.i += 1;
        prev = "open";
      } else if (ch === "}" || ch === ")" || ch === "]") {
        if (depth === 0 && untilBrace && ch === "}") {
          this.i += 1;
          return out;
        }
        depth -= 1;
        out += ch;
        this.i += 1;
        prev = "value";
      } else if (ch === "<" && prev !== "value" && /[A-Za-z>]/.test(this.c[this.i + 1] ?? "")) {
        out += this.gen(this.parseElement());
        if (this.eofInElement && untilBrace) throw new Incomplete();
        prev = "value";
      } else if (/\s/.test(ch)) {
        out += ch;
        this.i += 1;
      } else if (WORD.test(ch)) {
        let word = this.scanWhile(WORD);
        // import() is syntax, so the runtime cannot shadow it. The compiler removes it from programs.
        if (word === "import") word = "__blocked_import";
        out += word;
        prev = KEYWORDS.has(word) ? "op" : "value";
      } else {
        out += ch;
        this.i += 1;
        prev = "op";
      }
    }
  }

  private scanString(quote: string): string {
    const start = this.i;
    this.i += 1;
    while (this.i < this.n) {
      const ch = this.c[this.i];
      if (ch === "\\") this.i += 2;
      else if (ch === quote) {
        this.i += 1;
        return this.c.slice(start, this.i);
      } else if (ch === "\n") break;
      else this.i += 1;
    }
    throw new Incomplete();
  }

  private scanTemplate(): string {
    let out = "`";
    this.i += 1;
    while (this.i < this.n) {
      const ch = this.c[this.i];
      if (ch === "\\") {
        out += ch + (this.c[this.i + 1] ?? "");
        this.i += 2;
      } else if (ch === "`") {
        this.i += 1;
        return out + "`";
      } else if (ch === "$" && this.c[this.i + 1] === "{") {
        this.i += 2;
        out += "${" + this.scanJs(true) + "}";
      } else {
        out += ch;
        this.i += 1;
      }
    }
    throw new Incomplete();
  }

  // ---------- helpers ----------

  private skipSpace() {
    while (this.i < this.n && /\s/.test(this.c[this.i])) this.i += 1;
  }

  private scanWhile(pattern: RegExp): string {
    const start = this.i;
    while (this.i < this.n && pattern.test(this.c[this.i])) this.i += 1;
    return this.c.slice(start, this.i);
  }
}
