// morph shot: which browser it uses, and what it says without one. Taking a picture needs a browser, so it is not run here.
import { expect, test } from "bun:test";
import { findBrowser, noBrowser } from "../cli/shot";

const none = () => null;
test("an installed browser is found, and MORPH_CHROME wins, also when it is wrong", () => {
  const edge = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
  expect(findBrowser({}, "darwin", ((path: string) => path === edge) as any, none)).toBe(edge);
  expect(findBrowser({}, "linux", (() => false) as any, (name) => (name === "chromium" ? "/usr/bin/chromium" : null))).toBe("/usr/bin/chromium");
  expect(findBrowser({ MORPH_CHROME: "/opt/chrome" }, "linux", (() => true) as any, none)).toBe("/opt/chrome");
  expect(findBrowser({ MORPH_CHROME: "/opt/gone" }, "darwin", ((path: string) => path === edge) as any, none)).toBeNull();
  expect(findBrowser({}, "linux", (() => false) as any, none)).toBeNull();
});

test("without a browser it says what to do", () => {
  const text = noBrowser({}, "http://127.0.0.1:4800/?board=x");
  for (const part of ["Install one", "MORPH_CHROME", "http://127.0.0.1:4800/?board=x"]) expect(text).toContain(part);
  expect(noBrowser({ MORPH_CHROME: "/opt/gone" }, "")).toContain("/opt/gone, which does not exist");
});
