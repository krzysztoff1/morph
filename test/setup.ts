// Every test runs with its own Morph home, so no test reads or writes the person's ~/.morph.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "morph-test-home-"));
process.env.MORPH_HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

// The page's modules import each other as /assets/<file>, the path the server gives them. Tests read them from web/.
Bun.plugin({
  name: "morph-assets",
  setup(build) {
    build.onResolve({ filter: /^\/assets\// }, (args) => ({ path: join(import.meta.dir, "..", "web", args.path.slice("/assets/".length)) }));
    build.onResolve({ filter: /^\/vendor\/vue\.js$/ }, () => ({ path: Bun.resolveSync("vue/dist/vue.esm-bundler.js", import.meta.dir) }));
    build.onResolve({ filter: /^\/vendor\/echarts\.js$/ }, () => ({ path: Bun.resolveSync("echarts", import.meta.dir) }));
  },
});
