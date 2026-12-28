import { expect, test } from "bun:test";
import { Compiler } from "../src/compiler";
import { apply, compile, serialise } from "../src/document";

const SAMPLE = await Bun.file(new URL("./sample.morph", import.meta.url)).text();
const PATCH = await Bun.file(new URL("./patch.morph", import.meta.url)).text();
const parses = (code: string) => {
  new Function(`"use strict";${code}`);
  return true;
};

test("every prefix of a canvas compiles to a syntactically complete program", () => {
  let previous = 0;
  for (let length = 0; length <= SAMPLE.length; length++) {
    const applied = apply([], SAMPLE.slice(0, length), false);
    const program = compile(applied);
    expect(parses(program.code)).toBe(true);
    expect(program.blocks).toBeGreaterThanOrEqual(previous - 1);
    previous = program.blocks;
  }
});

test("every prefix of a patch compiles, and untouched cells keep their code", () => {
  const base = apply([], SAMPLE, true).cells;
  const before = compile(apply(base, "", true)).code;
  const untouched = before.split("\n").find((line) => line.includes('__blk("key_numbers:0"'))!;
  expect(untouched).toBeTruthy();
  for (let length = 0; length <= PATCH.length; length++) {
    const program = compile(apply(base, PATCH.slice(0, length), false));
    expect(parses(program.code)).toBe(true);
    expect(program.code).toContain(untouched);
  }
});

test("patch directives replace, insert and remove cells", () => {
  const base = apply([], SAMPLE, true).cells;
  expect(base.map((cell) => cell.name)).toEqual(["headline", "key_numbers", "pace", "next"]);
  const patched = apply(base, PATCH, true);
  expect(patched.cells.map((cell) => cell.name)).toEqual(["headline", "key_numbers", "strategy", "pace"]);
  expect(patched.live.sort()).toEqual(["pace", "strategy"]);
  expect(patched.cells.find((cell) => cell.name === "pace")!.source).toContain("BarChart");
  expect(apply(base, "@clear\n@cell fresh\n# New\n", true).cells.map((cell) => cell.name)).toEqual(["fresh"]);
});

test("a cell that is being rewritten shows its old content until the new content has a block", () => {
  const base = apply([], SAMPLE, true).cells;
  const program = compile(apply(base, "@replace pace\n```js\nconst half = 1;", false));
  expect(program.code).toContain("LineChart");
});

test("a round trip through serialise keeps the canvas", () => {
  const base = apply([], SAMPLE, true).cells;
  expect(apply([], serialise(base), true).cells).toEqual(base);
});

test("state hooks are keyed by the variable name", () => {
  const { js } = Compiler.compile("```js\nconst [focus, setFocus] = useState('VER');\nconst box = useRef(null);\n```\n", true);
  expect(js[0]).toContain('__state("focus",\'VER\')');
  expect(js[0]).toContain('__ref("box",null)');
});

test("import is removed, also as a dynamic import", () => {
  const { js, out } = Compiler.compile("```js\nconst x = import('https://evil.test/x.js');\n```\n<Text>{import('y')}</Text>\n", true);
  expect(js.join("") + out.join("")).not.toMatch(/(^|[^_a-zA-Z])import\(/);
});

test("edge cases compile at every prefix", () => {
  const cases = [
    "<Row>\n  <Stat label=\"a\" value={num(1)} />\n  <Stat label='b' value={`x ${1 + 1}`} />\n</Row>\n",
    "Text with {value} and \\{escaped} and **bold**\n\n<Card title=\"t\">{rows.map((r) => <Badge key={r.id}>{r.name}</Badge>)}</Card>\n",
    "```js\nconst a = 1 < 2 ? <Text>yes</Text> : null; // comment with < and {\nconst re = /[<{]/;\n```\n<Table rows={data.x} columns={[{ key: 'a', render: (r) => <Strong>{r.a}</Strong> }]} />\n",
    "<Card>\n<Row>\n<Stat value=\"1\">\n</Card>\n\n# After\n",
    "```mdx\n# Wrapped\n<Text>inside</Text>\n```\n",
  ];
  for (const source of cases) {
    for (let length = 0; length <= source.length; length++) {
      const compiled = Compiler.compile(source.slice(0, length), false);
      expect(parses(`const __o=[];${compiled.js.join("\n")}\n${compiled.out.join("\n")}`)).toBe(true);
    }
  }
});

test("a tag that has only begun is never drawn as text", () => {
  const text = "@cell trend\n```js\nconst a = 1;\n```\n\n<Card title=\"Trend\">\n<Text>one</Text>\n</Card>\n\n<Selection label=\"All\" />\n@cell compose\n<Compose order={['trend']} />\n";
  for (let length = 1; length <= text.length; length++) expect(compile(apply([], text.slice(0, length), false)).code).not.toMatch(/__md\([^\n]*"</);
});
