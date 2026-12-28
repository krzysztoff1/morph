// Files that DuckDB cannot read: opening them, the sealed engine, and what is trusted of a reader's result.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { DuckDBInstance } from "@duckdb/node-api";
import { importTables } from "../src/sources";
import { checkTables, open, runReader } from "../src/reader";
import { describeFile, headerOf, readsDirectly, transform } from "../src/transform";

const zip = (files: Record<string, string | Uint8Array>) => {
  const parts: Buffer[] = [], index: Buffer[] = []; let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content as any), body = deflateRawSync(raw), title = Buffer.from(name), local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(title.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, title, body); index.push(entry, title); at += 30 + title.length + body.length;
  }
  const directory = Buffer.concat(index), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
};
const workbook = zip({
  "xl/workbook.xml": '<workbook><sheets><sheet name="Sprzedaż &amp; zwroty" sheetId="1" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/sharedStrings.xml": "<sst><si><t>Dzień</t></si><si><r><t>Łó</t></r><r><t>dź</t></r></si><si><t/></si></sst>",
  "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="#,##0.00 &quot;zł&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
  "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Kwota</t></is></c></row><row r="3"><c r="A3" s="1"><v>46082</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" s="2"><v>12.5</v></c><c r="D3" t="b"><v>1</v></c><c r="E3" t="e"><v>#N/A</v></c></row></sheetData></worksheet>',
});

test("a spreadsheet opens as cells: shared and rich texts, dates by their format, gaps, true and errors", () => {
  const file = open(workbook, "sales.xlsx");
  expect(file.kind).toBe("spreadsheet");
  expect(file.sheets).toEqual([{ name: "Sprzedaż & zwroty", rows: [["Dzień", null, "Kwota"], [], ["2026-03-01", "Łódź", 12.5, true, null]] }]);
  expect(describeFile(file)).toContain('2: ["2026-03-01","Łódź",12.5,true,null]');
});

test("texts, packed texts, archives and binary files are told apart", () => {
  expect(open(new TextEncoder().encode("a;b\n1;2"), "x.log").text).toBe("a;b\n1;2");
  expect(open(new Uint8Array(gzipSync("line")), "x.log.gz").text).toBe("line");
  expect(open(new Uint8Array([0xa3, 0xf3, 0x64, 0x9f]), "x.txt").text).toBe("Łódź");
  expect(open(zip({ "a.txt": "one", "b.bin": new Uint8Array([0, 1, 2, 3]) }), "x.zip").entries?.map((entry) => entry.text)).toEqual(["one", null]);
  expect(open(new Uint8Array(300).fill(0), "x.bin").kind).toBe("binary");
  expect(() => open(new Uint8Array(), "x")).toThrow("empty");
  expect(readsDirectly("A.CSV")).toBe(true);
  expect(readsDirectly("a.xlsx")).toBe(false);
});

const file = open(new TextEncoder().encode("x"), "x.log");
const reader = (body: string) => `function read(file) { ${body} }`;
test("a reader has no way out: no network, files, process or modules, and it is stopped in time", async () => {
  for (const name of ["fetch", "process", "require", "Bun", "WebSocket", "XMLHttpRequest", "setTimeout", "Deno", "std", "os"]) expect(await runReader(reader(`return { tables: [{ name: "t", columns: ["kind"], rows: [[typeof ${name}]] }] };`), file)).toEqual([{ name: "t", columns: ["kind"], rows: [["undefined"]] }]);
  expect(await runReader(reader(`const out = (function () {}).constructor("return typeof process + typeof fetch")(); return { tables: [{ name: "t", columns: ["a"], rows: [[out]] }] };`), file)).toEqual([{ name: "t", columns: ["a"], rows: [["undefinedundefined"]] }]);
  await expect(runReader(reader("while (true) {}"), file, 200)).rejects.toThrow("too long");
  await expect(runReader(reader('throw new Error("no header row")'), file)).rejects.toThrow("no header row");
});

test("names are cleaned, cells are plain values, and a wrong shape is refused", () => {
  const [table] = checkTables({ tables: [{ name: 'Sprzedaż"; DROP', columns: ["Kwota (zł)", "Kwota zł", ""], rows: [[1, "a", { b: 1 }], [NaN, 2]] }] });
  expect(table).toEqual({ name: "sprzedaz_drop", columns: ["kwota_zl", "kwota_zl_2", "column_3"], rows: [[1, "a", '{"b":1}'], [null, "2", null]] });
  expect(() => checkTables({ tables: [] })).toThrow("no tables");
  expect(() => checkTables({ tables: [{ name: "t", columns: ["a"], rows: [[1, 2]] }] })).toThrow("2 cells for 1 columns");
  expect(() => checkTables({ tables: [{ name: "t", columns: ["a"], rows: [] }] })).toThrow("no rows");
});

test("a reader that fails is written once more, a kept reader needs no model, and a new layout asks again", async () => {
  const good = reader('if (!file.text.startsWith("v1")) throw new Error("other layout"); return { tables: [{ name: "log", columns: ["line"], rows: file.text.split("\\n").map((l) => [l]) }] };'), asked: string[] = [];
  const ask = async (call: { user: string }) => { asked.push(call.user); return { possible: true, note: "Each line is a row.", code: asked.length === 1 ? reader("return nothing;") : good }; };
  const bytes = (text: string) => new TextEncoder().encode(text);
  const first = await transform(bytes("v1\na"), "x.log", null, ask);
  expect([first.model, first.tables[0].rows.length, asked.length]).toEqual([true, 2, 2]);
  expect(asked[1]).toContain("nothing");
  const next = await transform(bytes("v1\na\nb"), "x.log", first.reader, ask);
  expect([next.model, next.tables[0].rows.length, asked.length]).toEqual([false, 3, 2]);
  await expect(transform(bytes("v2"), "x.log", first.reader, ask)).rejects.toThrow("other layout");
  expect(asked.length).toBe(4);
  await expect(transform(bytes("x"), "photo.jpg", null, async () => ({ possible: false, code: "", note: "This is a photo." }))).rejects.toThrow("This is a photo.");
});

test("the tables land in DuckDB with real types, and codes keep their zeros", async () => {
  const folder = mkdtempSync(join(tmpdir(), "morph-transform-"));
  try {
    const path = join(folder, "data.duckdb");
    expect(await importTables([{ name: "sales", columns: ["day", "code", "amount", "nothing"], rows: [["2026-03-01", "00123", 1.5, null], ["2026-03-02", "00007", null, null]] }], path)).toEqual(["sales"]);
    const instance = await DuckDBInstance.create(path), connection = await instance.connect();
    const types = (await connection.runAndReadAll("SELECT column_name, data_type FROM information_schema.columns ORDER BY ordinal_position")).getRows();
    expect(types).toEqual([["day", "DATE"], ["code", "VARCHAR"], ["amount", "DOUBLE"], ["nothing", "VARCHAR"]]);
    expect((await connection.runAndReadAll("SELECT code FROM sales ORDER BY day")).getRows()).toEqual([["00123"], ["00007"]]);
    connection.closeSync(); instance.closeSync?.();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

const text = (value: string) => new TextEncoder().encode(value);
test("a kept reader is not used when the columns moved, even when it would run without an error", async () => {
  const byPlace = (columns: string) => reader(`return { tables: [{ name: "t", columns: ${columns}, rows: file.text.trim().split("\\n").slice(1).map((l) => l.split("|").map(Number)) }] };`);
  let asked = 0;
  const ask = async () => ({ possible: true, note: "", code: byPlace(asked++ ? '["gross", "net"]' : '["net", "gross"]') });
  const first = await transform(text("net|gross\n100|123"), "x.log", null, ask);
  const same = await transform(text("net|gross\n200|246\n1|2"), "x.log", first.reader, ask);
  expect([same.model, same.tables[0].rows]).toEqual([false, [[200, 246], [1, 2]]]);
  const moved = await transform(text("gross|net\n123|100"), "x.log", first.reader, ask);
  expect([moved.model, moved.tables[0]]).toEqual([true, { name: "t", columns: ["gross", "net"], rows: [[123, 100]] }]);
  // A reader from before headers were kept is written again once.
  const { header, ...old } = first.reader;
  expect((await transform(text("net|gross\n1|2"), "x.log", old, ask)).model).toBe(true);
});

test("the header is the widest row of names over values; new rows and titles do not change it", () => {
  const log = (value: string) => headerOf(open(text(value), "x.log"));
  expect(log("Company;Acme\nPrinted;2026-03-01\n\nDay;Shop;Amount\n2026-03-01;Łódź;12,50\n")).toBe('["Day","Shop","Amount"]');
  expect(log("Company;Acme\nPrinted;2026-04-01\n\nDay;Shop;Amount\n2026-04-01;Kraków;7\n")).toBe('["Day","Shop","Amount"]');
  expect(log("Region,2025,2026\nNorth,1,2")).toBe('["Region","2025","2026"]');
  expect(log("2026-03-01 10:00:01 INFO started, port 80\n2026-03-01 10:00:02 WARN slow, 3 s")).toBe("");
  expect(log("<table><tr><th>Net</th><th>Gross</th></tr><tr><td>1</td><td>2</td></tr></table>")).toBe('["Net","Gross"]');
  const book = (names: string[]) => headerOf({ name: "x.xlsx", kind: "spreadsheet", bytes: new Uint8Array(), sheets: names.map((name) => ({ name, rows: [["Report", null], [], ["Day", "Amount"], ["2026-03-01", 5]] })) });
  expect(book(["March"])).toBe('["Day","Amount"]');
  expect(book(["March", "April"])).toBe(book(["March"]));
});

test("a slow reader does not stop the rest of the server", async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 20);
  await expect(runReader(reader("while (true) {}"), file, 600)).rejects.toThrow("too long");
  clearInterval(timer);
  expect(ticks).toBeGreaterThan(10);
});
